// Contrat du pont côté web (#371).
//
// Deux fautes se sontompées : le timeout JS (30 s) était PLUS COURT que
// l'attente native (40 s pour `llm.askHomework`), donc la réponse native
// arrivait après l'abandon et se perdait ; et l'abandon ne informait pas le
// natif, qui continuait de tourner en gardant le verrou d'appairage.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { call, pendingCount } from "../../web/src/bridge/client";
import {
  BRIDGE_TIMEOUTS,
  DEFAULT_TIMEOUT_MS,
  MAX_NATIVE_WAIT_MS,
  MAX_PARALLEL_READS,
  NATIVE_WAIT_MS,
  PHOTO_TIMEOUT_MS,
  type AppVersion,
  type SessionStatus,
} from "../../web/src/bridge/types";
import { readBridgeSource } from "../unit/fixtures/bridge-source";

const ROOT = join(import.meta.dir, "..", "..");
const HTTP = join(ROOT, "android/pronote/src/main/java/fr/veryslopnynotes/pronote/HttpSession.kt");

interface NativeCall {
  requestId: string;
  method: string;
  params: Record<string, unknown>;
}

const nativeCalls: NativeCall[] = [];

/** Faux pont natif : enregistre les appels, ne répond jamais tout seul. */
function stubNative(): void {
  nativeCalls.length = 0;
  const g = globalThis as unknown as {
    VSN?: { call: (requestId: string, method: string, paramsJson: string) => void };
  };
  g.VSN = {
    call(requestId: string, method: string, paramsJson: string) {
      nativeCalls.push({ requestId, method, params: JSON.parse(paramsJson) as Record<string, unknown> });
    },
  };
  // Le client parle à `window` : on lui donne le global (timers compris).
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: globalThis,
    writable: true,
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "VSN");
  // Un test qui simule un rechargement réinstalle ses callbacks : ne laisse
  // pas ceux de la page précédente aux tests suivants.
  for (const name of ["__vsnResolve", "__vsnReject", "__vsnProgress"]) {
    Reflect.deleteProperty(globalThis, name);
  }
});

describe("pont : délais", () => {
  test("le timeout JS par défaut dépasse le plafond d'attente natif", () => {
    // Le plafond natif est lu dans le Kotlin : le miroir TS ne peut pas
    // mentir sans que le test ne le voie.
    const kotlin = readBridgeSource();
    const constants = new Map<string, number>();
    for (const m of kotlin.matchAll(/const\s+val\s+(\w+)\s*=\s*([\d_]+)L?/g)) {
      constants.set(m[1]!, Number(m[2]!.replace(/_/g, "")));
    }
    const expr = /const\s+val\s+MAX_NATIVE_WAIT_MS\s*=\s*([^\n]+)/.exec(kotlin)?.[1] ?? "";
    let native = 0;
    for (const term of expr.split("+").map((t) => t.trim()).filter(Boolean)) {
      native += constants.get(term) ?? Number(term);
    }
    expect(native).toBe(MAX_NATIVE_WAIT_MS);
    expect(native).toBe(
      NATIVE_WAIT_MS.default +
        NATIVE_WAIT_MS.manual +
        NATIVE_WAIT_MS.attachment +
        NATIVE_WAIT_MS.llm,
    );
    // Strictement au-dessus : sinon la réponse native arrive après l'abandon
    // et se perd (plus d'entrée dans `pending`).
    expect(DEFAULT_TIMEOUT_MS).toBeGreaterThan(MAX_NATIVE_WAIT_MS);
  });

  test("le budget JS réel de llm.askHomework dépasse le plafond natif", () => {
    // Le budget appliqué est celui de la méthode, à défaut le timeout global :
    // aucun nombre recopié ici, donc un budget par méthode ajouté plus tard ne
    // peut pas passer sous le plafond sans que ce test le voie.
    const budget = BRIDGE_TIMEOUTS["llm.askHomework"] ?? DEFAULT_TIMEOUT_MS;
    expect(budget).toBeGreaterThan(0);
    // 115 s (natif) < 120 s (JS) : la marge couvre l'abandon, pas une égalité.
    expect(budget).toBeGreaterThan(MAX_NATIVE_WAIT_MS);
  });

  test("aucun timeout par méthode ne passe sous son plafond natif", () => {
    // Le scan QR est le SEUL geste sans échéance : l'utilisateur cadre le
    // code, le natif répond toujours (résultat, annulation, échec).
    expect(BRIDGE_TIMEOUTS["pairing.scanQr"]).toBe(0);
    for (const [method, timeout] of Object.entries(BRIDGE_TIMEOUTS)) {
      if (timeout === 0) {
        expect(method).toBe("pairing.scanQr");
        continue;
      }
      expect(timeout).toBeGreaterThan(0);
      expect(timeout).toBeGreaterThanOrEqual(MAX_NATIVE_WAIT_MS);
      expect(method in BRIDGE_TIMEOUTS).toBe(true);
    }
  });

  test("les appels photo ont une échéance FINIE, au-dessus du plafond natif", () => {
    // Le cadrage est borné côté natif par AWAIT_PHOTO_MS ; un 0 côté JS
    // laissait la promesse pendante pour toujours si le natif se taisait.
    for (const method of ["lessons.addPhoto", "llm.solvePhoto", "exercises.help"] as const) {
      expect(BRIDGE_TIMEOUTS[method]).toBe(PHOTO_TIMEOUT_MS);
      expect(PHOTO_TIMEOUT_MS).toBeGreaterThan(0);
      // PLUS que la photo et tout le pipeline qui peut la suivre.
      expect(PHOTO_TIMEOUT_MS).toBeGreaterThan(NATIVE_WAIT_MS.photo + MAX_NATIVE_WAIT_MS);
    }
  });
});

describe("pont : progression", () => {
  test("une étape réelle est livrée au bon appel, puis oubliée", async () => {
    stubNative();
    const seen: Array<{ phase: string; sources?: number; chars?: number }> = [];
    const promise = call("llm.askHomework", { assignmentId: "a1" }, undefined, undefined, (progress) => {
      seen.push(progress);
    });
    const requestId = nativeCalls[0]!.requestId;
    const g = globalThis as unknown as {
      __vsnProgress?: (requestId: string, progressJson: string) => void;
      __vsnResolve?: (requestId: string, resultJson: string) => void;
    };
    g.__vsnProgress?.(requestId, JSON.stringify({ phase: "model", sources: 3 }));
    g.__vsnProgress?.(requestId, "pas du json");
    g.__vsnProgress?.("r-inconnu", JSON.stringify({ phase: "verify" }));
    expect(seen).toEqual([{ phase: "model", sources: 3, chars: undefined }]);
    g.__vsnResolve?.(requestId, '{"ok":true}');
    await promise;
    // Après règlement, une étape tardive ne rappelle plus l'écran fermé.
    g.__vsnProgress?.(requestId, JSON.stringify({ phase: "done" }));
    expect(seen).toHaveLength(1);
  });

  test("des compteurs négatifs ou infinis sont ignorés", async () => {
    stubNative();
    const seen: Array<{ phase: string; sources?: number; chars?: number }> = [];
    const promise = call("llm.askHomework", { assignmentId: "a1" }, undefined, undefined, (progress) => {
      seen.push(progress);
    });
    const requestId = nativeCalls[0]!.requestId;
    const g = globalThis as unknown as {
      __vsnProgress?: (requestId: string, progressJson: string) => void;
      __vsnResolve?: (requestId: string, resultJson: string) => void;
    };
    // JSON.parse("1e999") donne Infinity : le compteur n'est pas affichable.
    g.__vsnProgress?.(requestId, '{"phase":"model","sources":1e999,"chars":-4}');
    g.__vsnProgress?.(requestId, JSON.stringify({ phase: "verify", sources: 2.9 }));
    expect(seen).toEqual([
      { phase: "model", sources: undefined, chars: undefined },
      { phase: "verify", sources: 2, chars: undefined },
    ]);
    g.__vsnResolve?.(requestId, '{"ok":true}');
    await promise;
  });
});

// #1259 : `location.reload()` crée un document NEUF dans la MÊME WebView.
// Le pont natif survit : les identifiants de l'ancienne page ne doivent
// jamais régler une promesse de la nouvelle (mauvais résultat, I25).
describe("pont : document rechargé", () => {
  type Client = typeof import("../../web/src/bridge/client");

  /** Un module = un document : les globales sont neuves à chaque chargement. */
  function freshClient(tag: string): Promise<Client> {
    return import(`../../web/src/bridge/client.ts?doc=${tag}`) as Promise<Client>;
  }

  test("une réponse de l'ancienne page ne règle pas un appel de la nouvelle", async () => {
    stubNative();
    const before = await freshClient("before");
    // Appel encore EN VOL au moment du rechargement : aucune échéance ne le
    // règle, comme une lecture lente du natif.
    const oldPromise = before.call("resources.load", { key: "grades" }, 0);
    void oldPromise.catch(() => {});
    const oldId = nativeCalls[0]!.requestId;

    // Rechargement : callbacks neufs, pont natif inchangé.
    for (const name of ["__vsnResolve", "__vsnReject", "__vsnProgress"]) {
      Reflect.deleteProperty(globalThis, name);
    }
    const after = await freshClient("after");
    const fresh = after.call("app.ready", {}, 5_000);
    const newId = nativeCalls.find((c) => c.method === "app.ready")!.requestId;
    expect(newId).not.toBe(oldId);

    const g = globalThis as unknown as {
      __vsnResolve?: (requestId: string, resultJson: string) => void;
    };
    // La réponse native de l'ANCIENNE page arrive : aucun `pending` ne la
    // connaît, elle ne doit pas régler l'appel `app.ready` de la nouvelle.
    g.__vsnResolve?.(oldId, JSON.stringify({ payload: "ancienne page" }));
    expect(after.pendingCount()).toBe(1);

    g.__vsnResolve?.(newId, JSON.stringify({ ok: true, demo: false }));
    await expect(fresh).resolves.toEqual({ ok: true, demo: false });
    expect(after.pendingCount()).toBe(0);
  });
});

describe("pont : identité", () => {
  test("app.version rend version, code, empreinte et build debug", async () => {
    stubNative();
    const identity: AppVersion = {
      version: "1.4.2",
      versionCode: 1_004_002,
      fingerprint:
        "3A:8B:12:CD:45:EF:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89",
      debug: false,
    };
    const promise = call<AppVersion>("app.version");
    expect(nativeCalls[0]!.method).toBe("app.version");
    const g = globalThis as unknown as {
      __vsnResolve?: (requestId: string, resultJson: string) => void;
    };
    g.__vsnResolve?.(nativeCalls[0]!.requestId, JSON.stringify(identity));
    expect(await promise).toEqual(identity);
  });
});

describe("pont : abandon", () => {
  test("un abandon libère l'entrée pending et prévient le natif", async () => {
    stubNative();
    const promise = call("resources.load", { key: "grades" }, 20);
    expect(pendingCount()).toBe(1);
    await expect(promise).rejects.toThrow("le téléphone n'a pas répondu");
    // L'entrée `pending` est nettoyée : la réponse tardive sera ignorée.
    expect(pendingCount()).toBe(0);
    // Le natif est prévenu : l'appel abandonné ne continue pas en silence.
    const cancel = nativeCalls.find((c) => c.method === "bridge.cancel");
    expect(cancel).toBeDefined();
    expect(cancel!.params["requestId"]).toBe(nativeCalls[0]!.requestId);
  });

  test("une réponse tardive ne casse rien", async () => {
    stubNative();
    const promise = call("resources.load", { key: "grades" }, 20);
    const requestId = nativeCalls[0]!.requestId;
    await expect(promise).rejects.toThrow("le téléphone n'a pas répondu");
    // Le natif répond après l'abandon : ni exception, ni fuite, ni double
    // règlement de la promesse.
    const g = globalThis as unknown as {
      __vsnResolve?: (requestId: string, resultJson: string) => void;
      __vsnReject?: (requestId: string, errorJson: string) => void;
    };
    expect(() => g.__vsnResolve?.(requestId, JSON.stringify({ payload: "trop tard" }))).not.toThrow();
    expect(() => g.__vsnReject?.(requestId, JSON.stringify({ code: "unknown", message: "trop tard" }))).not.toThrow();
    expect(pendingCount()).toBe(0);
    // Un appel suivant fonctionne toujours.
    const next = call("resources.cached", { key: "grades" }, 20);
    expect(pendingCount()).toBe(1);
    await expect(next).rejects.toThrow("le téléphone n'a pas répondu");
    expect(pendingCount()).toBe(0);
  });
});

// #394 : un rejet natif doit TOUJOURS régler la promesse. C'est le filet
// côté JS : même si le natif répond mal (ou pas du tout), la requête ne doit
// pas rester en attente — l'UI doit pouvoir afficher un message.
describe("pont : un rejet natif règle la promesse", () => {
  /** Le pont factice répond par un rejet. */
  function rejetNatif(code: string, message: string): void {
    const g = globalThis as unknown as {
      __vsnReject?: (requestId: string, errorJson: string) => void;
    };
    g.__vsnReject?.(nativeCalls[0]!.requestId, JSON.stringify({ code, message }));
  }

  test("un rejet natif rejette la promesse et libère l'entrée pending", async () => {
    stubNative();
    const promise = call("resources.load", { key: "grades" });
    expect(pendingCount()).toBe(1);
    rejetNatif("unknown", "Erreur native.");
    await expect(promise).rejects.toThrow("Erreur native.");
    expect(pendingCount()).toBe(0);
  });

  // #539 : le scan QR n'a PAS de timeout JS (0) : une promesse qui ne
  // recevrait JAMAIS de réponse pendrait POUR TOUJOURS. Le natif répond
  // toujours (identifiant mal formé ou pont fermé = rejet borné) — ici on
  // vérifie que la réponse native règle bien la promesse, rejet compris.
  test("une méthode SANS timeout se règle quand le natif répond", async () => {
    stubNative();
    const promise = call("pairing.scanQr", {}, 0);
    expect(pendingCount()).toBe(1);
    rejetNatif("bad_request", "Identifiant d'appel invalide.");
    await expect(promise).rejects.toThrow("Identifiant d'appel invalide.");
    expect(pendingCount()).toBe(0);
  });

  test("les codes que l'UI traite portent un message NON VIDE", async () => {
    // `unavailable` et `unknown` sont les deux chemins d'erreur du pont : le
    // message doit être affichable (l'UI n'affiche pas un diagnostic vide).
    for (const code of ["unavailable", "unknown"]) {
      stubNative();
      const promise = call("resources.load", { key: "grades" });
      rejetNatif(code, code === "unavailable" ? "Mémoire insuffisante sur l'appareil." : "Erreur native.");
      const erreur = (await promise.catch((e: unknown) => e)) as { code: string; message: string };
      expect(erreur.code).toBe(code);
      expect(erreur.message.trim()).not.toBe("");
    }
  });

  test("un rejet natif illisible retombe sur un message non vide", async () => {
    // Un rejet que le natif n'a pas pu construire ne doit pas laisser
    // l'interface sans message.
    stubNative();
    const promise = call("resources.load", { key: "grades" });
    const g = globalThis as unknown as {
      __vsnReject?: (requestId: string, errorJson: string) => void;
    };
    g.__vsnReject?.(nativeCalls[0]!.requestId, "{pas du json");
    const erreur = (await promise.catch((e: unknown) => e)) as { code: string; message: string };
    expect(erreur.code).toBe("unknown");
    expect(erreur.message.trim()).not.toBe("");
    expect(pendingCount()).toBe(0);
  });

  test("un code inconnu devient `unknown`", async () => {
    stubNative();
    const promise = call("resources.load", { key: "grades" });
    const g = globalThis as unknown as {
      __vsnReject?: (requestId: string, errorJson: string) => void;
    };
    g.__vsnReject?.(nativeCalls[0]!.requestId, JSON.stringify({ code: "autre", message: "Erreur native." }));
    const erreur = (await promise.catch((e: unknown) => e)) as { code: string; message: string };
    expect(erreur.code).toBe("unknown");
    expect(erreur.message).toBe("Erreur native.");
  });

  test("un code connu sans phrase garde son code et un message de repli", async () => {
    // `auth_required` ramène à l'appairage : le perdre en `unknown` prive
    // l'UI de la seule action possible.
    stubNative();
    const promise = call("resources.load", { key: "grades" });
    const g = globalThis as unknown as {
      __vsnReject?: (requestId: string, errorJson: string) => void;
    };
    g.__vsnReject?.(nativeCalls[0]!.requestId, JSON.stringify({ code: "auth_required" }));
    const erreur = (await promise.catch((e: unknown) => e)) as { code: string; message: string };
    expect(erreur.code).toBe("auth_required");
    expect(erreur.message.trim()).not.toBe("");
  });
});

// #393 : l'accueil déclenche CINQ lectures en parallèle (`HomeScreen`). Le natif
// les sérialise (une seule file locale) et son délai d'appel ne couvre QUE le
// travail : en parallèle, la N-ième lecture attend son tour et son délai expire
// AVANT lui — « Lecture indisponible. », puis « le téléphone n'a pas répondu »
// côté JS. Le JS sérialise donc les lectures : une seule en vol, chaque
// lecture part sur une file vide.
describe("pont : les lectures ne saturent pas le pont (#393)", () => {
  /** Faux pont qui suit les appels EN VOL et laisse le test les résoudre. */
  function stubConcurrent(): {
    inflight: () => number;
    resolve: (id: string) => void;
    resolveAll: () => void;
  } {
    const enVol = new Set<string>();
    nativeCalls.length = 0;
    const g = globalThis as unknown as {
      VSN?: { call: (requestId: string, method: string, paramsJson: string) => void };
    };
    g.VSN = {
      call(requestId: string, method: string, paramsJson: string) {
        enVol.add(requestId);
        nativeCalls.push({ requestId, method, params: JSON.parse(paramsJson) as Record<string, unknown> });
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: globalThis,
      writable: true,
    });
    const resolve = (id: string) => {
      enVol.delete(id);
      const w = globalThis as unknown as {
        __vsnResolve?: (requestId: string, resultJson: string) => void;
      };
      w.__vsnResolve?.(id, JSON.stringify({ payload: "{}", fetchedAt: 0, stale: false, error: null }));
    };
    return {
      inflight: () => enVol.size,
      resolve,
      // Un test qui échoue ne doit pas laisser la file de lectures OCCUPÉE :
      // les tests suivants partiraient en retard (et échoueraient aussi).
      resolveAll: () => {
        for (const id of [...enVol]) resolve(id);
      },
    };
  }

  /** Un tour de boucle : laisse les microtâches (départs) s'exécuter. */
  function tick(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  test("cinq lectures de l'accueil : une seule en vol, les cinq aboutissent", async () => {
    const pont = stubConcurrent();
    const cles = ["grades", "assignments", "timetable", "alerts", "capabilities"];
    const lectures = cles.map((key) => call("resources.load", { key }));
    try {
      // Une seule lecture est partie : les quatre autres attendent leur tour
      // (parties en parallèle, leur délai natif expirerait avant leur travail).
      await tick();
      let parties = nativeCalls.filter((c) => c.method === "resources.load");
      expect(parties).toHaveLength(1);
      expect(pont.inflight()).toBe(1);
      // Chacune part à son tour, et UNE SEULE reste en vol.
      for (let i = 0; i < cles.length; i++) {
        pont.resolve(parties[i]!.requestId);
        await tick();
        parties = nativeCalls.filter((c) => c.method === "resources.load");
        expect(parties).toHaveLength(Math.min(i + 2, cles.length));
        expect(pont.inflight()).toBeLessThanOrEqual(1);
      }
      const resultats = await Promise.all(lectures);
      expect(resultats).toHaveLength(5);
      expect(pendingCount()).toBe(0);
    } finally {
      pont.resolveAll();
    }
  });

  test("le bouton retour ne fait pas la queue des lectures", async () => {
    const pont = stubConcurrent();
    const lecture = call("resources.load", { key: "grades" });
    try {
      await tick();
      // Le retour part TOUT DE SUITE : il n'attend pas la lecture en vol.
      const retour = call("app.backState", { available: true });
      await tick();
      expect(nativeCalls.map((c) => c.method)).toEqual(["resources.load", "app.backState"]);
      // …et la lecture n'est pas bloquée par le retour.
      pont.resolve(nativeCalls[0]!.requestId);
      pont.resolve(nativeCalls[1]!.requestId);
      await lecture;
      await retour;
    } finally {
      pont.resolveAll();
    }
  });

  test("une lecture au signal déjà avorté ne part pas vers le natif", async () => {
    stubConcurrent();
    const controller = new AbortController();
    controller.abort();
    await expect(
      call("resources.load", { key: "grades" }, undefined, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(nativeCalls.filter((c) => c.method === "resources.load")).toHaveLength(0);
    expect(pendingCount()).toBe(0);
  });

  test("une lecture abandonnée en file ne part jamais et rend son emplacement", async () => {
    const pont = stubConcurrent();
    const premiere = call("resources.load", { key: "grades" });
    const controller = new AbortController();
    const seconde = call("resources.load", { key: "assignments" }, undefined, controller.signal);
    void seconde.catch(() => {});
    const suivante = new AbortController();
    try {
      await tick();
      expect(nativeCalls.filter((c) => c.method === "resources.load")).toHaveLength(1);
      controller.abort();
      await expect(seconde).rejects.toMatchObject({ name: "AbortError" });
      // L'attente est retirée de la file : rien ne part après l'abandon.
      await tick();
      expect(nativeCalls.filter((c) => c.method === "resources.load")).toHaveLength(1);
      pont.resolve(nativeCalls[0]!.requestId);
      await premiere;
      await tick();
      // L'attente abandonnée ne se réveille pas au retour de l'emplacement.
      expect(nativeCalls.filter((c) => c.method === "resources.load")).toHaveLength(1);
      // L'emplacement n'a pas été consommé : la lecture suivante part.
      const troisieme = call("resources.load", { key: "timetable" }, undefined, suivante.signal);
      void troisieme.catch(() => {});
      await tick();
      const lectures = nativeCalls.filter((c) => c.method === "resources.load");
      expect(lectures).toHaveLength(2);
      pont.resolve(lectures[1]!.requestId);
      await troisieme;
      expect(pendingCount()).toBe(0);
    } finally {
      suivante.abort();
      controller.abort();
      pont.resolveAll();
    }
  });

  test("une lecture déjà partie n'est pas annulée par le signal", async () => {
    const pont = stubConcurrent();
    const controller = new AbortController();
    const lecture = call("resources.load", { key: "grades" }, undefined, controller.signal);
    try {
      await tick();
      expect(nativeCalls.filter((c) => c.method === "resources.load")).toHaveLength(1);
      controller.abort();
      expect(nativeCalls.some((c) => c.method === "bridge.cancel")).toBe(false);
      pont.resolve(nativeCalls[0]!.requestId);
      await expect(lecture).resolves.toMatchObject({ payload: "{}" });
    } finally {
      pont.resolveAll();
    }
  });

  test("le nombre de lectures en vol tient dans le délai natif", () => {
    // Le budget d'une lecture = l'échéance TOTALE de la requête HTTP (lue dans
    // le Kotlin de production) ; le délai natif d'un appel = le miroir de
    // `VsnBridge`. Les lectures en file s'additionnent : la N-ième attend
    // (N-1) lectures avant son travail, son délai doit couvrir le tout.
    const http = readFileSync(HTTP, "utf8");
    const budget = Number(/DEFAULT_REQUEST_DEADLINE_MS\s*=\s*([\d_]+)/.exec(http)?.[1]?.replace(/_/g, ""));
    expect(budget).toBeGreaterThan(0);
    expect(MAX_PARALLEL_READS * budget).toBeLessThanOrEqual(NATIVE_WAIT_MS.default);
    // Et le JS attend plus longtemps que le plafond natif (#371).
    expect(DEFAULT_TIMEOUT_MS).toBeGreaterThan(MAX_NATIVE_WAIT_MS);
  });
});

// #423 : le pont factice est un artefact de DÉVELOPPEMENT. En production il
// n'est pas embarqué : un pont absent doit échouer bruyamment, jamais servir
// une école fictive (faux profil, fausses notes, session « restored »).
describe("pont : le factice n'existe qu'en développement", () => {
  /** Fenêtre SANS pont natif : le client ne doit rien inventer. */
  function stubSansPont(): void {
    const g = globalThis as unknown as { VSN?: unknown };
    Reflect.deleteProperty(g, "VSN");
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: globalThis,
      writable: true,
    });
  }

  /** Bascule le mode dev (`import.meta.env.DEV`) le temps du test. */
  async function enModeDev<T>(valeur: boolean, action: () => Promise<T>): Promise<T> {
    const precedent = process.env["DEV"];
    process.env["DEV"] = valeur ? "true" : "";
    try {
      return await action();
    } finally {
      if (precedent === undefined) Reflect.deleteProperty(process.env, "DEV");
      else process.env["DEV"] = precedent;
    }
  }

  test("hors mode dev : un pont absent échoue au lieu de renvoyer des données fictives", async () => {
    stubSansPont();
    await enModeDev(false, async () => {
      // Le factice aurait répondu `{state:"restored"}` : c'est exactement ce
      // qu'on ne veut plus voir en production.
      await expect(call("session.restore")).rejects.toThrow("pont natif indisponible");
      await expect(call("resources.load", { key: "grades" })).rejects.toThrow(
        "pont natif indisponible",
      );
    });
  });

  test("en mode dev : le pont factice répond (Chromium sans téléphone)", async () => {
    stubSansPont();
    await enModeDev(true, async () => {
      const status = await call<SessionStatus>("session.restore");
      expect(status.state).toBe("restored");
    });
  });

  test("un pont natif présent ne retombe JAMAIS sur le factice", async () => {
    // Le natif gagne toujours : une méthode absente de l'allowlist est
    // refusée par le Kotlin (« Méthode inconnue. »), jamais servie en faux.
    stubNative();
    await enModeDev(true, async () => {
      await expect(call("session.restore", {}, 30)).rejects.toThrow(
        "le téléphone n'a pas répondu",
      );
      expect(nativeCalls[0]?.method).toBe("session.restore");
    });
  });
});
