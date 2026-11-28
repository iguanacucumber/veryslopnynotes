// #1224 — coût de traitement d'une réponse PRONOTE : parsing, taille UTF-8
// de la mémo et corps HTTP. La mesure est le nombre d'OCTETS ALLOUÉS par le
// fil (stable d'une machine à l'autre) ; les durées sont affichées pour la
// revue, jamais assertées (la charge de la machine les fait varier).
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parityToolchain, ROOT, type ParityLink } from "./fixtures/kotlin-harness";

const DRIVER = join(ROOT, "agents", "runtime", "kotlin-parity", "PronoteParityMain.kt");

const skip = parityToolchain.skipReason !== null;

let link: ParityLink | null = null;
if (!skip) link = await parityToolchain.openParityLink(DRIVER);

/** Réponse `PageCahierDeTexte` réaliste : texte accentué, une échappée sur 40. */
function fixture(): string {
  const lessons = Array.from({ length: 1200 }, (_, i) => ({
    N: i,
    G: 3 + (i % 5),
    Date: `2026-11-${String(10 + (i % 18)).padStart(2, "0")}`,
    Matiere: { N: i % 12, L: "Mathématiques" },
    Prof: "Mme Élodie Durand",
    Contenu:
      i % 40 === 0
        ? `Chapitre ${i % 9} : "exercices" 12 à 18, relire la leçon.`
        : `Chapitre ${i % 9} : exercices 12 à 18, relire la leçon. Noté sur 20.`,
    A_faire: {
      N: i,
      TAF: [0, 1, 2].map((j) => ({
        N: i * 10 + j,
        Contenu: `Faire les exercices p. ${40 + j} et réviser la fiche méthode.`,
        DonneLe: `2026-11-${String(10 + (i % 18)).padStart(2, "0")} 08:00`,
        PourLe: `2026-11-${String(11 + (i % 18)).padStart(2, "0")} 08:00`,
        Fait: j === 1,
        PJ: [],
      })),
    },
    Note: { V: i % 3 === 0 ? 12.5 : i % 3 === 1 ? 15 : 8.75, Sur: 20, Coef: i % 4 === 0 ? 0.5 : 1 },
  }));
  return JSON.stringify({
    dataSec: { data: { ListeCours: lessons } },
    Erreur: null,
    session: 7,
    id: "PageCahierDeTexte",
  });
}

const TEXT = fixture();
const BODY = Buffer.from(TEXT, "utf8");
const GZ = Bun.gzipSync(BODY);
const SUM = BODY.reduce((acc, b) => acc + b, 0);

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/plain") {
      return new Response(BODY, { headers: { "content-type": "application/json" } });
    }
    if (path === "/gzip") {
      return new Response(GZ, {
        headers: { "content-type": "application/json", "content-encoding": "gzip" },
      });
    }
    return new Response("?", { status: 404 });
  },
});

const BASE = `http://127.0.0.1:${server.port}`;

afterAll(() => {
  link?.close();
  server.stop(true);
});

interface JsonBench {
  supported: boolean;
  parseBytes: number;
  parseNs: number;
  sizeBytes: number;
  sizeNs: number;
  stringifyBytes: number;
  stringifyNs: number;
  size: number;
  utf8: number;
}

interface HttpBench {
  supported: boolean;
  bytes: number;
  ns: number;
  textLength: number;
}

async function jsonBench(): Promise<JsonBench> {
  return JSON.parse(await link!.ask({ op: "jsonBench", text: TEXT, iterations: 5 })) as JsonBench;
}

async function httpBench(path: string): Promise<HttpBench> {
  const sid = (JSON.parse(await link!.ask({ op: "httpNew", headers: {} })) as { sid: number }).sid;
  return JSON.parse(
    await link!.ask({ op: "httpBench", sid, url: `${BASE}${path}`, iterations: 5 }),
  ) as HttpBench;
}

describe("coût de traitement d'une réponse PRONOTE (#1224)", () => {
  test.skipIf(skip)("le parsing ne recopie plus les chaînes sans échappée", async () => {
    const r = await jsonBench();
    expect(r.supported).toBe(true);
    // Fixture de 840 Kio : 11,9 Mo alloués avant, 8,0 Mo après. La borne
    // laisse la marge du JIT tout en refusant le retour au StringBuilder.
    expect(r.parseBytes).toBeLessThan(10_500_000);
    expect(r.size).toBe(BODY.byteLength);
    expect(r.utf8).toBe(BODY.byteLength);
    console.log(`#1224 parse: ${r.parseBytes} o (~${(r.parseNs / 1e6).toFixed(1)} ms)`);
  });

  test.skipIf(skip)("la taille UTF-8 de la mémo ne matérialise plus les entiers", async () => {
    const r = await jsonBench();
    expect(r.supported).toBe(true);
    // 2,56 Mo avant, 1,44 Mo après pour la même fixture.
    expect(r.sizeBytes).toBeLessThan(2_000_000);
    expect(r.size).toBe(r.utf8);
    console.log(`#1224 utf8Size: ${r.sizeBytes} o (~${(r.sizeNs / 1e6).toFixed(1)} ms)`);
  });

  test.skipIf(skip)("le corps HTTP est pré-dimensionné, gzip compris", async () => {
    for (const path of ["/plain", "/gzip"] as const) {
      const r = await httpBench(path);
      expect(r.supported).toBe(true);
      expect(r.textLength).toBe(TEXT.length);
      // 4,69 Mo (clair) / 4,76 Mo (gzip) avant, ~3,46 Mo après.
      expect(r.bytes).toBeLessThan(4_200_000);
      console.log(`#1224 GET ${path}: ${r.bytes} o (~${(r.ns / 1e6).toFixed(1)} ms)`);
    }
  });

  test.skipIf(skip)("le décompresseur gzip lit par blocs de 8 Kio", async () => {
    const r = JSON.parse(
      await link!.ask({ op: "gzipReads", b64: Buffer.from(GZ).toString("base64") }),
    ) as { bytes: number; reads: number; sum: number };
    expect(r.bytes).toBe(BODY.byteLength);
    expect(r.sum).toBe(SUM);
    // 512 octets (défaut GZIPInputStream) : ~56 lectures pour 28 Kio ; 8 Kio : ~10.
    expect(r.reads).toBeLessThan(20);
    console.log(`#1224 gzip: ${r.reads} lectures`);
  });
});
