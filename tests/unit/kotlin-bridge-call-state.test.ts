// Les appels DIFFÉRÉS du pont (scan QR, permission réseau local) restent
// actifs jusqu'à leur réponse réelle : un abandon, une déconnexion ou une
// fermeture de WebView peuvent encore les atteindre, et leur réponse tardive
// ne part pas. La décision vit dans `app/BridgeCall.kt`, PURE et EXÉCUTÉE ;
// outillage absent = SKIP BRUYANT.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parityToolchain, ROOT, type ParityLink } from "./fixtures/kotlin-harness";

const DRIVER = join(ROOT, "agents", "runtime", "kotlin-parity", "BridgeCallStateMain.kt");

const skip = parityToolchain.skipReason !== null;

let link: ParityLink | null = null;
if (!skip) {
  link = await parityToolchain.openParityLink(DRIVER);
}

interface Answer {
  result: boolean | string[];
  active: number;
}

async function op(name: string, id = "", except?: string): Promise<Answer> {
  return JSON.parse(await link!.ask({ op: name, id, except })) as Answer;
}

describe("état des appels du pont : différé et abandon", () => {
  test.skipIf(skip)("un identifiant déjà en vol n'est jamais fusionné avec un second", async () => {
    expect((await op("begin", "r1")).result).toBe(true);
    expect((await op("begin", "r1")).result).toBe(false);
    expect((await op("begin", "r1")).active).toBe(1);
    // Le premier appel reste le seul propriétaire de l'identifiant.
    expect((await op("finish", "r1")).result).toBe(false);
    expect((await op("isActive", "r1")).result).toBe(false);
  });

  test.skipIf(skip)("un appel différé survit à sa sortie de fil et reste annulable", async () => {
    expect((await op("begin", "scan")).result).toBe(true);
    // Le worker rend la main : l'appel reste actif pour la réponse système.
    expect((await op("defer", "scan")).result).toBe(true);
    expect((await op("isActive", "scan")).result).toBe(true);
    // Bridge.cancel vise encore l'appel différé.
    expect((await op("cancel", "scan")).result).toBe(true);
    expect((await op("isCancelled", "scan")).result).toBe(true);
    // La réponse tardive est marquée « abandonnée » : elle ne part pas.
    expect((await op("finish", "scan")).result).toBe(true);
    expect((await op("isActive", "scan")).result).toBe(false);
  });

  test.skipIf(skip)("une réponse différée non abandonnée est livrée puis oubliée", async () => {
    expect((await op("begin", "scan2")).result).toBe(true);
    expect((await op("defer", "scan2")).result).toBe(true);
    // finish=false = l'appel n'était pas abandonné : la réponse peut partir.
    expect((await op("finish", "scan2")).result).toBe(false);
    expect((await op("isCancelled", "scan2")).result).toBe(false);
    expect((await op("isActive", "scan2")).result).toBe(false);
  });

  test.skipIf(skip)("la déconnexion abandonne tout sauf l'appel de logout", async () => {
    expect((await op("begin", "logout")).result).toBe(true);
    expect((await op("begin", "lecture")).result).toBe(true);
    expect((await op("begin", "scan")).result).toBe(true);
    const all = await op("cancelAll", "", "logout");
    expect(all.result).toEqual(["lecture", "scan"]);
    // L'appel de logout peut encore répondre ; les autres sont abandonnés.
    expect((await op("finish", "logout")).result).toBe(false);
    expect((await op("finish", "lecture")).result).toBe(true);
    expect((await op("finish", "scan")).result).toBe(true);
  });
});
