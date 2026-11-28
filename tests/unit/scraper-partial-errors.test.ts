// Scrapes partiels : une page demandée absente du sommaire n'est JAMAIS
// remplacée par la couverture, et les échecs ont des codes stables et
// distincts (page absente, manuel absent, réseau, amont, redirections,
// contenu vide). Fakes synthétiques : Playwright mocké, DNS injecté, fetch
// stubé ; aucun réseau réel.
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createApp } from "../../server/infrastructure/http";
import {
  MAX_HTML_BYTES,
  ScrapeManualsError,
  scrapeManuals,
} from "../../server/infrastructure/manuals-scrape";
import type { HostResolver } from "../../server/infrastructure/ssrf";
import { MANUALS_SCRAPE_PATH, WEB_SCRAPE_PATH } from "../../shared/contracts/api";

const CONFIG = { platform: "editeur-fake" };
const PUBLIC_URL = "https://manuels.example.invalid/manuels/maths";
const PUBLIC_IP = "93.184.216.34";
const JSON_HEADERS = { "content-type": "application/json" };

function fakeResolver(table: Record<string, readonly string[]>): HostResolver {
  return async (host: string) => {
    const found = table[host];
    if (!found) throw new Error(`ENOTFOUND ${host}`);
    return found;
  };
}

const PUBLIC_RESOLVER = fakeResolver({ "manuels.example.invalid": [PUBLIC_IP] });

interface FakeState {
  launched: number;
  browserClosed: number;
  contextClosed: number;
  status: number;
  headers: Record<string, string>;
  finalUrl: string;
  gotoFails: boolean;
  gotoTimeout: boolean;
  html: string;
  title: string;
  contentCalls: number;
}

function fakeState(overrides: Partial<FakeState> = {}): FakeState {
  return {
    launched: 0,
    browserClosed: 0,
    contextClosed: 0,
    status: 200,
    headers: {},
    finalUrl: PUBLIC_URL,
    gotoFails: false,
    gotoTimeout: false,
    html: "<html><body><h1>Fractions</h1><p>Texte lisible.</p></body></html>",
    title: "Manuel de maths",
    contentCalls: 0,
    ...overrides,
  };
}

let state: FakeState = fakeState();
let fetchSpy: { mockRestore: () => void } | null = null;

mock.module("playwright", () => ({
  chromium: {
    launch: async () => {
      state.launched += 1;
      return {
        newContext: async () => ({
          route: async () => {},
          on: () => {},
          routeWebSocket: async () => {},
          newPage: async () => ({
            url: () => state.finalUrl,
            title: async () => state.title,
            evaluate: async (_fn: unknown, max: number) => {
              state.contentCalls += 1;
              return state.html.length > max ? state.html.slice(0, max + 1) : state.html;
            },
            goto: async () => {
              if (state.gotoFails) throw new Error("net::ERR_CONNECTION_REFUSED");
              if (state.gotoTimeout) {
                throw Object.assign(new Error("page.goto: Timeout 30000ms exceeded."), {
                  name: "TimeoutError",
                });
              }
              return {
                status: () => state.status,
                ok: () => state.status < 400,
                headers: () => state.headers,
              };
            },
          }),
          storageState: async () => {},
          close: async () => {
            state.contextClosed += 1;
          },
        }),
        close: async () => {
          state.browserClosed += 1;
        },
      };
    },
  },
}));

function stubFetch(
  handler: (url: string, init?: { signal?: AbortSignal }) => Response | Promise<Response> = () =>
    new Response("ok", { status: 200 }),
): void {
  fetchSpy?.mockRestore();
  const spy = spyOn(globalThis, "fetch");
  spy.mockImplementation((async (input: unknown, init?: { signal?: AbortSignal }) => {
    const url = typeof input === "string" ? input : String((input as { url?: string })?.url ?? "");
    return await handler(url, init);
  }) as unknown as typeof fetch);
  fetchSpy = spy;
}

afterEach(() => {
  fetchSpy?.mockRestore();
  fetchSpy = null;
  state = fakeState();
});

async function refusal(promise: Promise<unknown>): Promise<ScrapeManualsError> {
  try {
    await promise;
  } catch (err) {
    return err as ScrapeManualsError;
  }
  throw new Error("le scrape aurait dû être refusé");
}

function summaryHtml(pages: readonly number[]): string {
  const state = {
    elements: pages.map((page) => ({
      type: "Page",
      element: { page, nbPages: 1, slug: `page/${page}01` },
    })),
  };
  return `<html><body><script id="id-initial-state">window.__PRELOADED_STATE__ = ${JSON.stringify(state)};</script><p>Sommaire</p></body></html>`;
}

function manualOpts(extra: Record<string, unknown> = {}) {
  return {
    startUrl: PUBLIC_URL,
    resolveHost: PUBLIC_RESOLVER,
    useSession: false,
    ...extra,
  };
}

function post(path: string, body: unknown): Request {
  return new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

describe("page demandée : jamais la couverture à sa place", () => {
  test("page absente d'un sommaire lisible = page_not_found, sans lancer Chromium", async () => {
    stubFetch(() => new Response(summaryHtml([10]), { status: 200 }));
    const err = await refusal(
      scrapeManuals(CONFIG, manualOpts({ page: 192 })),
    );
    expect(err.reason).toBe("page_not_found");
    // Aucun document partiel : la couverture n'est pas renvoyée en page 1.
    expect(err.message).not.toContain(PUBLIC_URL);
    expect(state.launched).toBe(0);
    expect(state.contentCalls).toBe(0);
  });

  test("sommaire illisible + page demandée = page_not_found, pas un repli silencieux", async () => {
    stubFetch(() => new Response("<html><body>Accueil</body></html>", { status: 200 }));
    const err = await refusal(scrapeManuals(CONFIG, manualOpts({ page: 192 })));
    expect(err.reason).toBe("page_not_found");
    expect(state.launched).toBe(0);
  });

  test("manuel absent (sommaire 404) = manual_not_found, code distinct", async () => {
    stubFetch(() => new Response(null, { status: 404 }));
    const err = await refusal(scrapeManuals(CONFIG, manualOpts({ page: 192 })));
    expect(err.reason).toBe("manual_not_found");
    expect(err.message).not.toContain(PUBLIC_URL);
    expect(state.launched).toBe(0);
  });

  test("sommaire en erreur 5xx = upstream_error, pas un « scrape impossible » muet", async () => {
    stubFetch(() => new Response(null, { status: 503 }));
    const err = await refusal(scrapeManuals(CONFIG, manualOpts({ page: 192 })));
    expect(err.reason).toBe("upstream_error");
    expect(state.launched).toBe(0);
  });

  test("réseau coupé pendant la lecture du sommaire = network", async () => {
    stubFetch(() => {
      throw new Error("ECONNREFUSED");
    });
    const err = await refusal(scrapeManuals(CONFIG, manualOpts({ page: 192 })));
    expect(err.reason).toBe("network");
    expect(state.launched).toBe(0);
  });

  test("un abandon du client coupe la sonde de redirection AVANT Chromium", async () => {
    let seenSignal: AbortSignal | undefined;
    let started: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      started = resolve;
    });
    stubFetch((_url, init) => {
      seenSignal = init?.signal;
      started();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    });
    const controller = new AbortController();
    const pending = refusal(
      scrapeManuals(CONFIG, manualOpts({ signal: controller.signal })),
    );
    await reached;
    expect(seenSignal?.aborted).toBe(false);
    controller.abort();
    const err = await pending;
    expect(err).toBeInstanceOf(ScrapeManualsError);
    expect(seenSignal?.aborted).toBe(true);
    // Le signal de l'appelant atteint bien la sonde (pas seulement le délai).
    expect(state.launched).toBe(0);
  });

  test("un délai typé pendant le sommaire garde timeout (504), jamais generic", async () => {
    let started: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      started = resolve;
    });
    stubFetch((_url, init) => {
      started();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    });
    const controller = new AbortController();
    const pending = refusal(
      scrapeManuals(CONFIG, manualOpts({ page: 192, signal: controller.signal })),
    );
    await reached;
    controller.abort(new ScrapeManualsError("scrape timeout 30000ms", "timeout"));
    // Le motif de l'échéance n'est pas requalifié en « scrape impossible ».
    expect((await pending).reason).toBe("timeout");
    expect(state.launched).toBe(0);
  });
});

describe("page cible : statut HTTP et transport", () => {
  test("404/410 de la page = page_not_found (jamais une page d'erreur ingérée)", async () => {
    for (const status of [404, 410]) {
      stubFetch();
      state = fakeState({ status });
      const err = await refusal(scrapeManuals(CONFIG, manualOpts()));
      expect(err.reason).toBe("page_not_found");
      expect(err.message).not.toContain(PUBLIC_URL);
      // Le navigateur et son contexte sont refermés même en échec.
      expect(state.browserClosed).toBe(1);
      expect(state.contextClosed).toBe(1);
      expect(state.contentCalls).toBe(0);
    }
  });

  test("500 de la page = upstream_error, pas page_not_found", async () => {
    stubFetch();
    state = fakeState({ status: 500 });
    const err = await refusal(scrapeManuals(CONFIG, manualOpts()));
    expect(err.reason).toBe("upstream_error");
    expect(state.browserClosed).toBe(1);
    expect(state.contextClosed).toBe(1);
  });

  test("navigation impossible (connexion refusée) = network", async () => {
    stubFetch();
    state = fakeState({ gotoFails: true });
    const err = await refusal(scrapeManuals(CONFIG, manualOpts()));
    expect(err.reason).toBe("network");
    expect(err.message).not.toContain(PUBLIC_URL);
    expect(state.browserClosed).toBe(1);
    expect(state.contextClosed).toBe(1);
  });

  test("délai de navigation Playwright = timeout (504), pas network", async () => {
    stubFetch();
    state = fakeState({ gotoTimeout: true });
    const err = await refusal(scrapeManuals(CONFIG, manualOpts()));
    expect(err.reason).toBe("timeout");
    expect(state.browserClosed).toBe(1);
    expect(state.contextClosed).toBe(1);
  });

  test("page sans texte = empty_content, jamais 200 docs: [] pour un manuel", async () => {
    stubFetch();
    state = fakeState({ html: "<html><body><script>x()</script></body></html>" });
    const err = await refusal(scrapeManuals(CONFIG, manualOpts()));
    expect(err.reason).toBe("empty_content");
    expect(state.browserClosed).toBe(1);
    expect(state.contextClosed).toBe(1);
  });

  test("page annoncée trop volumineuse = too_large (413), pas generic (502)", async () => {
    stubFetch();
    state = fakeState({ headers: { "content-length": String(MAX_HTML_BYTES + 1) } });
    const err = await refusal(scrapeManuals(CONFIG, manualOpts()));
    expect(err.reason).toBe("too_large");
    expect(state.contentCalls).toBe(0);
    expect(state.browserClosed).toBe(1);
    expect(state.contextClosed).toBe(1);
  });
});

describe("route HTTP : codes stables et distincts", () => {
  const URL = "https://manuels.example.invalid/manuels/maths";
  const WEB_URL = "https://page.example.invalid/article";

  test("chaque motif de scrape a SON code, jamais un 502 générique", async () => {
    const cases = [
      ["page_not_found", 502, "page_not_found"],
      ["manual_not_found", 502, "manual_not_found"],
      ["upstream_error", 502, "upstream_error"],
      ["network", 502, "network"],
      ["too_many_redirects", 502, "too_many_redirects"],
      ["empty_content", 502, "empty_content"],
      ["login_required", 502, "login_required"],
      ["unresolved_host", 502, "unresolved_host"],
      ["private_host", 403, "private_host"],
      ["timeout", 504, "timeout"],
      ["too_large", 413, "too_large"],
      ["not_text", 415, "not_text"],
    ] as const;
    for (const [reason, status, code] of cases) {
      const app = createApp({
        scrape: async () => {
          throw new ScrapeManualsError(`refus interne ${URL}`, reason);
        },
      });
      const res = await app.handler(
        post(MANUALS_SCRAPE_PATH, { platform: CONFIG.platform, startUrl: URL }),
      );
      expect({ reason, status: res.status }).toEqual({ reason, status });
      const json = (await res.json()) as { error?: { code?: string; message?: string } };
      expect(json.error?.code).toBe(code);
      // Le message public ne recopie ni l'URL du manuel ni le message interne.
      expect(json.error?.message).not.toContain(URL);
    }
  });

  test("un TimeoutError Playwright hors échéance HTTP reste 504", async () => {
    const app = createApp({
      scrape: async () => {
        throw Object.assign(new Error("page.goto: Timeout 30000ms exceeded."), {
          name: "TimeoutError",
        });
      },
    });
    const res = await app.handler(
      post(MANUALS_SCRAPE_PATH, { platform: CONFIG.platform, startUrl: PUBLIC_URL }),
    );
    expect(res.status).toBe(504);
    expect((await res.json()) as unknown).toMatchObject({ error: { code: "timeout" } });
  });

  test("une erreur du navigateur qui suit le délai reste 504, jamais 502/500", async () => {
    const app = createApp({
      timeoutMs: 20,
      scrape: async (_config, opts) => {
        await new Promise<void>((resolve) => {
          opts.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        // Chromium remonte souvent « Target closed » APRÈS l'abandon : le
        // motif tardif ne doit pas écraser le délai déjà tranché.
        throw new ScrapeManualsError("Target closed", "network");
      },
    });
    const res = await app.handler(
      post(MANUALS_SCRAPE_PATH, { platform: CONFIG.platform, startUrl: PUBLIC_URL }),
    );
    expect(res.status).toBe(504);
    expect((await res.json()) as unknown).toMatchObject({ error: { code: "timeout" } });
  });

  test("une liste de documents vide n'est jamais un 200 pour un manuel", async () => {
    const app = createApp({ scrape: async () => [] });
    const res = await app.handler(
      post(MANUALS_SCRAPE_PATH, { platform: CONFIG.platform, startUrl: PUBLIC_URL }),
    );
    expect(res.status).toBe(502);
    expect((await res.json()) as unknown).toMatchObject({ error: { code: "empty_content" } });
    // La page web garde son contrat explicite : liste vide = aucune source.
    const web = createApp({ scrapeWeb: async () => [] });
    const webRes = await web.handler(post(WEB_SCRAPE_PATH, { url: WEB_URL }));
    expect(webRes.status).toBe(200);
    expect(await webRes.json()).toEqual({ docs: [] });
  });

  test("la page web reçoit les mêmes codes réseau/amont/redirections", async () => {
    for (const [reason, code] of [
      ["network", "network"],
      ["upstream_error", "upstream_error"],
      ["too_many_redirects", "too_many_redirects"],
    ] as const) {
      const app = createApp({
        scrapeWeb: async () => {
          throw new ScrapeManualsError("refus", reason);
        },
      });
      const res = await app.handler(post(WEB_SCRAPE_PATH, { url: WEB_URL }));
      expect(res.status).toBe(502);
      expect((await res.json()) as unknown).toMatchObject({ error: { code } });
    }
  });
});
