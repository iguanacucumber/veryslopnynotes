// Transport épinglé de la garde SSRF (#362/#419) : la connexion doit partir
// vers l'ADRESSE validée, jamais vers une seconde résolution DNS. Un test de
// comportement sur un serveur LOCAL (aucun réseau externe).
import { afterAll, describe, expect, test } from "bun:test";
import { fetchPinned, resolvePublicHost, type HostResolver } from "../../server/infrastructure/ssrf";

interface Seen {
  method: string;
  url: string;
  host: string | null;
  acceptEncoding: string | null;
  testHeader: string | null;
}

const seen: Seen[] = [];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    seen.push({
      method: req.method,
      url: req.url,
      host: req.headers.get("host"),
      acceptEncoding: req.headers.get("accept-encoding"),
      testHeader: req.headers.get("x-test"),
    });
    if (url.pathname === "/empty") return new Response(null, { status: 204 });
    return new Response("corps-épinglé", { status: 200 });
  },
});

afterAll(() => {
  server.stop(true);
});

/** Hôte NON résoluble : seule l'adresse épinglée peut faire aboutir la requête. */
function pinnedUrl(path: string): URL {
  return new URL("http://pinned.example.invalid:" + server.port + path);
}

describe("fetchPinned — la connexion part vers l'adresse validée", () => {
  test("le nom d'origine ne résout pas ; l'adresse épinglée reçoit la requête", async () => {
    const res = await fetchPinned(pinnedUrl("/pinned?x=1"), ["127.0.0.1"]);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("corps-épinglé");
    const last = seen.at(-1)!;
    expect(last.method).toBe("GET");
    expect(last.url).toBe("http://pinned.example.invalid:" + server.port + "/pinned?x=1");
    // Host et routage virtuel gardent le NOM d'origine, pas l'IP épinglée.
    expect(last.host).toBe("pinned.example.invalid:" + server.port);
    // La sonde ne décode rien : pas de compression demandée.
    expect(last.acceptEncoding).toBe("identity");
  });

  test("méthode et en-têtes de l'appelant sont transmis", async () => {
    const res = await fetchPinned(pinnedUrl("/echo"), ["127.0.0.1"], {
      method: "POST",
      headers: { "x-test": "oui" },
    });
    expect(res.status).toBe(200);
    const last = seen.at(-1)!;
    expect(last.method).toBe("POST");
    expect(last.testHeader).toBe("oui");
  });

  test("204 : pas de corps, pas de flux ouvert", async () => {
    const res = await fetchPinned(pinnedUrl("/empty"), ["127.0.0.1"]);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });
});

describe("resolvePublicHost — une annulation reste une annulation", () => {
  const never: HostResolver = () => new Promise<readonly string[]>(() => {});

  test("le signal déjà annulé rejette avec sa raison, sans résolution", async () => {
    const controller = new AbortController();
    const reason = new Error("délai de scrape dépassé");
    controller.abort(reason);
    await expect(resolvePublicHost("lent.example.invalid", never, controller.signal)).rejects.toBe(reason);
  });

  test("une résolution en cours est coupée par le signal (pas un hôte introuvable)", async () => {
    const controller = new AbortController();
    const reason = new Error("délai de scrape dépassé");
    const pending = resolvePublicHost("lent.example.invalid", never, controller.signal);
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });
});
