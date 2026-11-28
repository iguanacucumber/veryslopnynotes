// Dépôt du cahier de cours : fusion, limites, refus d'époque et pannes de
// stockage. Le VRAI Kotlin est exécuté avec un faux stockage en mémoire ; une
// régression ici perdrait les notes de l'élève ou en écrirait d'un autre compte.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parityToolchain, ROOT, type ParityLink } from "./fixtures/kotlin-harness";

const DRIVER = join(
  ROOT,
  "agents",
  "runtime",
  "kotlin-parity",
  "LessonNotesRepositoryParityMain.kt",
);
const skip = parityToolchain.skipReason !== null;

let link: ParityLink | null = null;
if (!skip) link = await parityToolchain.openParityLink(DRIVER);

interface Note {
  id: string;
  subject: string;
  title: string;
  text: string;
  createdAt: string;
}

async function ask<T>(op: unknown, allowError = false): Promise<T> {
  return JSON.parse(await link!.ask(op, { allowError })) as T;
}

function note(id: string, subject: string, title = "Titre", text = "Contenu"): Note {
  return { id, subject, title, text, createdAt: "2026-10-19T08:00:00Z" };
}

async function reset(seed: Note[] = []): Promise<void> {
  await ask({ op: "reset", seed });
}

async function save(fields: Record<string, string>): Promise<string> {
  return (await ask<{ result: string }>({ op: "save", ...fields })).result;
}

async function notes(): Promise<Note[]> {
  return (await ask<{ notes: Note[] }>({ op: "notes" })).notes;
}

describe("cahier de cours — dépôt : créer et mettre à jour", () => {
  test.skipIf(skip)("une note neuve est écrite, nettoyée et relue", async () => {
    await reset();
    expect(
      await save({ id: "", subject: "  Maths  ", title: "  Chapitre 1 ", text: "  f(x)=x  " }),
    ).toBe("WRITTEN");
    const written = await notes();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ subject: "Maths", title: "Chapitre 1", text: "f(x)=x" });
    expect(written[0]!.id).not.toBe("");
    expect(written[0]!.createdAt).not.toBe("");
  });

  test.skipIf(skip)("remplacer une note garde son identifiant et sa date de création", async () => {
    await reset();
    await save({ id: "", subject: "Maths", title: "Ancien", text: "v1" });
    const first = (await notes())[0]!;
    expect(
      await save({ id: first.id, subject: "Maths", title: "Nouveau", text: "v2" }),
    ).toBe("WRITTEN");
    const after = await notes();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: first.id,
      title: "Nouveau",
      text: "v2",
      createdAt: first.createdAt,
    });
  });

  test.skipIf(skip)("un identifiant inconnu est NOT_FOUND, jamais une création silencieuse", async () => {
    await reset();
    expect(await save({ id: "inconnu", subject: "Maths", title: "T", text: "x" })).toBe("NOT_FOUND");
    expect(await notes()).toEqual([]);
  });

  test.skipIf(skip)("une note hors contrat est INVALID et n'écrit rien", async () => {
    await reset();
    expect(await save({ id: "", subject: "   ", title: "T", text: "x" })).toBe("INVALID");
    expect(await notes()).toEqual([]);
  });
});

describe("cahier de cours — dépôt : bornes", () => {
  test.skipIf(skip)("8 notes par matière : la 9e est LIMIT, la mise à jour reste possible", async () => {
    const seed = Array.from({ length: 8 }, (_, i) => note("n" + i, "Maths", "T" + i));
    await reset(seed);
    expect(await save({ id: "", subject: "Maths", title: "En trop", text: "x" })).toBe("LIMIT");
    // Remplacer une note existante ne dépasse pas la borne.
    expect(await save({ id: "n0", subject: "Maths", title: "Modifiée", text: "y" })).toBe("WRITTEN");
    const all = await notes();
    expect(all).toHaveLength(8);
    expect(all.find((n) => n.id === "n0")?.title).toBe("Modifiée");
  });

  test.skipIf(skip)("64 notes au total : la suivante est LIMIT", async () => {
    const seed = Array.from({ length: 64 }, (_, i) => note("n" + i, "Matière " + i));
    await reset(seed);
    expect(await save({ id: "", subject: "Maths", title: "En trop", text: "x" })).toBe("LIMIT");
    expect((await notes()).length).toBe(64);
  });
});

describe("cahier de cours — dépôt : refus et pannes", () => {
  test.skipIf(skip)("époque changée : REFUSED, la note n'est pas écrite", async () => {
    await reset();
    await ask({ op: "mode", mode: "stale" });
    expect(await save({ id: "", subject: "Maths", title: "T", text: "x" })).toBe("REFUSED");
    expect(await notes()).toEqual([]);
  });

  test.skipIf(skip)("stockage plein : REFUSED, jamais une exception dans le pont", async () => {
    await reset();
    await ask({ op: "mode", mode: "failSave" });
    expect(await save({ id: "", subject: "Maths", title: "T", text: "x" })).toBe("REFUSED");
  });

  test.skipIf(skip)("delete : NOT_FOUND, REFUSED puis WRITTEN", async () => {
    await reset([note("n1", "Maths"), note("n2", "NSI")]);
    expect((await ask<{ result: string }>({ op: "delete", id: "absent" })).result).toBe("NOT_FOUND");

    await ask({ op: "mode", mode: "stale" });
    expect((await ask<{ result: string }>({ op: "delete", id: "n1" })).result).toBe("REFUSED");
    expect((await notes()).map((n) => n.id)).toEqual(["n1", "n2"]);

    await ask({ op: "mode", mode: "ok" });
    expect((await ask<{ result: string }>({ op: "delete", id: "n1" })).result).toBe("WRITTEN");
    expect((await notes()).map((n) => n.id)).toEqual(["n2"]);
  });

  test.skipIf(skip)("clear() dit faux quand le stockage refuse, vrai quand il efface", async () => {
    await reset([note("n1", "Maths")]);
    await ask({ op: "mode", mode: "failClear" });
    expect((await ask<{ cleared: boolean }>({ op: "clear" })).cleared).toBe(false);
    expect((await notes()).map((n) => n.id)).toEqual(["n1"]);

    await ask({ op: "mode", mode: "ok" });
    expect((await ask<{ cleared: boolean }>({ op: "clear" })).cleared).toBe(true);
    expect(await notes()).toEqual([]);
  });

  test.skipIf(skip)("une donnée locale illisible REMONTE, une panne banale rend une liste vide", async () => {
    await reset([note("n1", "Maths")]);
    await ask({ op: "mode", mode: "unreadable" });
    expect(await ask<{ error: string }>({ op: "notes" }, true)).toMatchObject({
      error: "LocalDataUnreadable",
    });

    await ask({ op: "mode", mode: "io" });
    expect(await notes()).toEqual([]);
  });
});
