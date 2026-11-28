// #1239 — coût du démarrage hors-ligne : les quatre ressources de l'accueil
// lues dans le cache (grades, assignments, timetable, capabilities), puis une
// écriture qui balaie les budgets de tout le cache. La mesure est le nombre
// d'OCTETS ALLOUÉS par le fil (stable d'une machine à l'autre) ; les durées
// sont affichées pour la revue, jamais assertées.
// Outillage absent = SKIP BRUYANT ; échec de compilation = défaut.
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parityToolchain, ROOT, type ParityLink } from "./fixtures/kotlin-harness";

const DRIVER = join(ROOT, "agents", "runtime", "kotlin-parity", "CacheStartupParityMain.kt");

const skip = parityToolchain.skipReason !== null;

let link: ParityLink | null = null;
if (!skip) link = await parityToolchain.openParityLink(DRIVER);

afterAll(async () => {
  if (!link) return;
  try {
    await link.ask({ op: "cleanup" });
  } catch {
    // le pilote est déjà mort : rien à nettoyer.
  }
});

async function ask(op: unknown): Promise<any> {
  return JSON.parse(await link!.ask(op));
}

interface Bench {
  supported: boolean;
  allocBytes: number;
  ns: number;
  checksum: number;
  iterations: number;
}

describe("démarrage hors-ligne : lecture du cache (#1239)", () => {
  test.skipIf(skip)("quatre ressources lues en une fois restent sous le budget d'allocation", async () => {
    const seeded = await ask({ op: "seedStartup" });
    expect(seeded.entries).toBe(4);
    const bench = (await ask({ op: "benchStartup", iterations: 10, warmup: 2 })) as Bench;
    // Hors HotSpot, aucune mesure : jamais un faux vert.
    expect(bench.supported).toBe(true);
    expect(bench.checksum).not.toBe(0);
    // Avant #1239 : 3 416 755 o (readText + substring + toByteArray de contrôle).
    // Après : 1 318 288 o. La borne garde la marge du JIT, refuse le retour aux
    // trois copies du payload.
    expect(bench.allocBytes).toBeLessThan(1_800_000);
    console.log(
      `#1239 démarrage: ${bench.allocBytes} o, ${(bench.ns / 1e6).toFixed(2)} ms par lecture des 4 ressources`,
    );
  });

  test.skipIf(skip)("une écriture ne relit pas tout le cache pour tenir ses budgets", async () => {
    const seeded = await ask({ op: "seedBudget" });
    expect(seeded.entries).toBe(36);
    const bench = (await ask({ op: "benchSave", iterations: 10, warmup: 2 })) as Bench;
    expect(bench.supported).toBe(true);
    expect(bench.checksum).not.toBe(0);
    // Avant : 15 432 777 o (tout le cache décodé à chaque écriture). Après :
    // 299 196 o (en-têtes seuls). La borne refuse le retour au balayage complet.
    expect(bench.allocBytes).toBeLessThan(800_000);
    console.log(
      `#1239 écriture (36 entrées): ${bench.allocBytes} o, ${(bench.ns / 1e6).toFixed(2)} ms`,
    );
  });
});
