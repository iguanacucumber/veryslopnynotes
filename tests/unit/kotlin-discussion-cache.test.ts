// Cache mémoire des fils de messagerie : il ne sert une entrée que dans la
// session qui l'a lue, et jamais au-delà de son TTL. Une fuite ici afficherait
// les discussions d'un compte précédent (I16). Le VRAI Kotlin est exécuté.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parityToolchain, ROOT, type ParityLink } from "./fixtures/kotlin-harness";

const DRIVER = join(ROOT, "agents", "runtime", "kotlin-parity", "DiscussionListCacheParityMain.kt");
const skip = parityToolchain.skipReason !== null;

let link: ParityLink | null = null;
if (!skip) link = await parityToolchain.openParityLink(DRIVER);

interface View {
  found: boolean;
  ids: string[];
}

async function ask<T>(op: unknown): Promise<T> {
  return JSON.parse(await link!.ask(op)) as T;
}

async function reset(): Promise<number> {
  await ask({ op: "clear" });
  return (await ask<{ epoch: number }>({ op: "bump" })).epoch;
}

async function put(ids: string[], epoch: number, now: number): Promise<boolean> {
  return (await ask<{ written: boolean }>({ op: "put", ids, epoch, now })).written;
}

async function get(epoch: number, now: number): Promise<View> {
  return ask<View>({ op: "get", epoch, now });
}

describe("cache des fils — jamais une entrée d'une autre session (I16)", () => {
  test.skipIf(skip)("une entrée fraîche est servie dans sa session", async () => {
    const epoch = await reset();
    expect(await put(["d1", "d2"], epoch, 1_000)).toBe(true);
    expect(await get(epoch, 2_000)).toEqual({ found: true, ids: ["d1", "d2"] });
  });

  test.skipIf(skip)("après une déconnexion, l'ancienne liste n'est ni lue ni réécrite", async () => {
    const epoch = await reset();
    expect(await put(["compte-a"], epoch, 1_000)).toBe(true);

    // La purge de session incrémente l'époque : l'entrée appartient au passé.
    const next = (await ask<{ epoch: number }>({ op: "bump" })).epoch;
    expect(next).not.toBe(epoch);
    expect(await get(epoch, 1_000)).toEqual({ found: false, ids: [] });

    // Une lecture commencée AVANT la purge ne peut pas republier son résultat.
    expect(await put(["compte-a"], epoch, 1_100)).toBe(false);
    expect(await get(next, 1_100)).toEqual({ found: false, ids: [] });

    // Le nouveau compte peut remplir le cache ; il ne voit que SES fils.
    expect(await put(["compte-b"], next, 1_200)).toBe(true);
    expect(await get(next, 1_200)).toEqual({ found: true, ids: ["compte-b"] });
  });

  test.skipIf(skip)("le TTL est strict et une horloge reculée périme l'entrée", async () => {
    const epoch = await reset();
    expect(await put(["d1"], epoch, 10_000)).toBe(true);
    // 60 s pile : encore frais.
    expect(await get(epoch, 70_000)).toEqual({ found: true, ids: ["d1"] });
    // Une milliseconde au-delà : périmé et oublié.
    expect(await get(epoch, 70_001)).toEqual({ found: false, ids: [] });

    expect(await put(["d2"], epoch, 10_000)).toBe(true);
    // Horloge reculée : la marque « future » ne reste pas fraîche pour toujours.
    expect(await get(epoch, 9_999)).toEqual({ found: false, ids: [] });
  });

  test.skipIf(skip)("une liste vide n'est jamais servie comme une liste", async () => {
    const epoch = await reset();
    expect(await put([], epoch, 1_000)).toBe(true);
    expect(await get(epoch, 1_000)).toEqual({ found: false, ids: [] });
  });

  test.skipIf(skip)("clear() efface l'entrée de la session courante", async () => {
    const epoch = await reset();
    expect(await put(["d1"], epoch, 1_000)).toBe(true);
    await ask({ op: "clear" });
    expect(await get(epoch, 1_000)).toEqual({ found: false, ids: [] });
  });
});
