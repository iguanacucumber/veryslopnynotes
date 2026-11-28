// Durcissement des réponses HTTP : en-têtes communs, méthodes/Allow/HEAD,
// corps refusé annulé et budget TOTAL (attente en file comprise). Aucun
// réseau externe : handlers directs et fakes.
import { describe, expect, spyOn, test } from "bun:test";
import {
  DRAIN_TIMEOUT_MS,
  SERVER_IDLE_TIMEOUT_SECONDS,
  createApp,
  internalErrorResponse,
  start,
} from "../../server/infrastructure/http";
import { SCRAPE_TIMEOUT_MS } from "../../server/infrastructure/http-handlers";
import { SECURITY_HEADERS } from "../../server/infrastructure/http-request";
import { MANUALS_SCRAPE_PATH, MAX_SCRAPE_BODY_BYTES } from "../../shared/contracts/api";

const TOKEN = "jeton-public-de-test-0123456789";
const FAKE_DOC = {
  id: "scrape-1",
  platform: "editeur-fake",
  title: "Maths-Fake 6e",
  subject: "Maths-Fake",
  page: 1,
  excerpt: "Extrait synthétique.",
};
const BODY = { platform: "editeur-fake", startUrl: "https://manuels.example.invalid/6e/maths" };

const url = (path: string) => `http://127.0.0.1${path}`;

function post(path: string, body: unknown = BODY, token?: string): Request {
  return new Request(url(path), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function app(overrides: Parameters<typeof createApp>[0] = {}) {
  return createApp({
    scrape: async () => [FAKE_DOC],
    scrapeWeb: async () => [{ title: "Page factice", excerpt: "Texte." }],
    readiness: () => ({ jar: true, browser: true }),
    ...overrides,
  });
}

function expectSecured(res: Response): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    expect({ name, value: res.headers.get(name) }).toEqual({ name, value });
  }
}

/** Corps jamais fermé : seul `discardBody` peut appeler `cancel`. */
function streamBody(text = "{}"): { body: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
    },
    cancel() {
      cancelled = true;
    },
  });
  return { body, cancelled: () => cancelled };
}

async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("condition non atteinte");
}

describe("en-têtes communs à toute réponse", () => {
  test("succès, refus et sonde indisponible portent les mêmes en-têtes", async () => {
    const manual = await app().handler(post(MANUALS_SCRAPE_PATH));
    expect(manual.status).toBe(200);
    expectSecured(manual);

    const health = await app().handler(new Request(url("/v1/health")));
    expect(health.status).toBe(200);
    expectSecured(health);

    const notReady = await app({ readiness: () => ({ jar: true, browser: false }) }).handler(
      new Request(url("/v1/ready")),
    );
    expect(notReady.status).toBe(503);
    expectSecured(notReady);

    const wrongType = await app().handler(
      new Request(url(MANUALS_SCRAPE_PATH), {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "{}",
      }),
    );
    expect(wrongType.status).toBe(415);
    expectSecured(wrongType);

    const unknown = await app().handler(new Request(url("/v1/inconnue")));
    expect(unknown.status).toBe(404);
    expectSecured(unknown);

    const authenticated = app({ token: TOKEN });
    const unauthorized = await authenticated.handler(new Request(url("/v1/health")));
    expect(unauthorized.status).toBe(401);
    expectSecured(unauthorized);

    const limited = app({
      token: TOKEN,
      rateLimit: { burst: 0, refillPerSecond: 0, maxQueue: 0, now: () => 0 },
    });
    const quota = await limited.handler(post(MANUALS_SCRAPE_PATH, BODY, TOKEN));
    expect(quota.status).toBe(429);
    expectSecured(quota);
  });

  test("une exception hors handler = 500 typé, jamais un faux 413", async () => {
    const res = internalErrorResponse();
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("internal");
    expectSecured(res);
  });

  test("une réponse de scrape sous session n'est jamais cachable", async () => {
    const res = await app().handler(post(MANUALS_SCRAPE_PATH));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });
});

describe("méthodes : Allow complet, OPTIONS, HEAD sans corps", () => {
  test("OPTIONS répond 204 avec les méthodes réellement servies", async () => {
    const route = app();
    const health = await route.handler(new Request(url("/v1/health"), { method: "OPTIONS" }));
    expect(health.status).toBe(204);
    expect(health.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
    expect(await health.text()).toBe("");

    const manual = await route.handler(
      new Request(url(MANUALS_SCRAPE_PATH), { method: "OPTIONS" }),
    );
    expect(manual.status).toBe(204);
    expect(manual.headers.get("allow")).toBe("POST, OPTIONS");
    expect(await manual.text()).toBe("");

    const unknown = await route.handler(new Request(url("/v1/inconnue"), { method: "OPTIONS" }));
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("allow")).toBeNull();
  });

  test("HEAD sur une route POST = 405 sans corps, Allow annonce HEAD sur GET", async () => {
    const route = app();
    const head = await route.handler(
      new Request(url(MANUALS_SCRAPE_PATH), { method: "HEAD" }),
    );
    expect(head.status).toBe(405);
    expect(head.headers.get("allow")).toBe("POST, OPTIONS");
    expect(await head.text()).toBe("");

    const put = await route.handler(new Request(url("/v1/ready"), { method: "PUT" }));
    expect(put.status).toBe(405);
    expect(put.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
  });

  test("404/405 ne reflètent ni le chemin ni la méthode demandés", async () => {
    const route = app();
    const unknown = await route.handler(
      new Request(url("/v1/%2e%2e/http://10.0.0.1/interne"), { method: "GET" }),
    );
    expect(unknown.status).toBe(404);
    const unknownBody = await unknown.text();
    expect(unknownBody).not.toContain("10.0.0.1");
    expect(unknownBody).not.toContain("%2e%2e");

    const badMethod = await route.handler(
      new Request(url(MANUALS_SCRAPE_PATH), { method: "TRACE" }),
    );
    expect(badMethod.status).toBe(405);
    const badMethodBody = await badMethod.text();
    expect(badMethodBody).not.toContain("TRACE");
    expect(badMethodBody).not.toContain(MANUALS_SCRAPE_PATH);
  });
});

describe("corps maximal", () => {
  test("le transport refuse au-delà de 16 Kio avant le handler (413 vide)", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const server = start({ PORT: "0", HOST: "127.0.0.1" });
    try {
      const body = JSON.stringify({
        platform: "editeur-fake",
        startUrl: "https://manuels.example.invalid/6e/maths",
        pad: "a".repeat(MAX_SCRAPE_BODY_BYTES),
      });
      expect(body.length).toBeGreaterThan(MAX_SCRAPE_BODY_BYTES);
      const res = await fetch(`http://127.0.0.1:${server.port}${MANUALS_SCRAPE_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(res.status).toBe(413);
      // Corps vide = refus du TRANSPORT ; le 413 du handler porte un JSON.
      expect(await res.text()).toBe("");
    } finally {
      server.stop(true);
      log.mockRestore();
      warn.mockRestore();
    }
  });
});

describe("corps refusé : annulé sans être lu", () => {
  test("401, 404, 405 et OPTIONS annulent le flux en cours", async () => {
    const cases: Array<{
      app: ReturnType<typeof app>;
      init: RequestInit;
      path: string;
      status: number;
    }> = [
      {
        app: app({ token: TOKEN }),
        path: "/v1/health",
        status: 401,
        init: { method: "POST", headers: { "content-type": "application/json" } },
      },
      {
        app: app(),
        path: "/v1/inconnue",
        status: 404,
        init: { method: "POST", headers: { "content-type": "application/json" } },
      },
      {
        app: app(),
        path: "/v1/health",
        status: 405,
        init: { method: "POST", headers: { "content-type": "application/json" } },
      },
      {
        app: app(),
        path: "/v1/health",
        status: 204,
        init: { method: "OPTIONS", headers: { "content-type": "application/json" } },
      },
    ];
    for (const entry of cases) {
      const stream = streamBody();
      const req = new Request(url(entry.path), {
        ...entry.init,
        body: stream.body,
        duplex: "half",
      } as RequestInit);
      const res = await entry.app.handler(req);
      expect({
        path: entry.path,
        method: entry.init.method,
        status: res.status,
        cancelled: stream.cancelled(),
      }).toEqual({
        path: entry.path,
        method: entry.init.method,
        status: entry.status,
        cancelled: true,
      });
    }
  });
});

describe("budget total : l'attente en file compte dans les 30 s", () => {
  test("une requête qui attend l'échéance répond 504, sans lancer de scrape", async () => {
    let started = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const route = app({
      token: TOKEN,
      timeoutMs: 250,
      rateLimit: { burst: 10, refillPerSecond: 0, maxQueue: 2, now: () => 0 },
      scrape: async () => {
        started += 1;
        await gate;
        return [FAKE_DOC];
      },
    });

    const first = route.handler(post(MANUALS_SCRAPE_PATH, BODY, TOKEN));
    const second = route.handler(post(MANUALS_SCRAPE_PATH, BODY, TOKEN));
    await until(() => started === 2);
    // Les deux slots sont tenus : la troisième requête attend la file.
    const queued = route.handler(post(MANUALS_SCRAPE_PATH, BODY, TOKEN));
    const queuedRes = await queued;
    expect(queuedRes.status).toBe(504);
    expect(((await queuedRes.json()) as { error: { code: string } }).error.code).toBe("timeout");
    expect(started).toBe(2);

    release();
    const finished = await Promise.all([first, second]);
    expect(finished.map((res) => res.status)).toEqual([504, 504]);
    expect(started).toBe(2);
  });

  test("l'inactivité du transport dépasse le scrape et le drain", () => {
    expect(SERVER_IDLE_TIMEOUT_SECONDS * 1000).toBeGreaterThan(SCRAPE_TIMEOUT_MS);
    expect(SERVER_IDLE_TIMEOUT_SECONDS * 1000).toBeGreaterThan(DRAIN_TIMEOUT_MS);
  });
});
