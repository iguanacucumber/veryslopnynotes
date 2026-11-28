// Les pièces jointes téléchargées ne doivent ni se CHEVAUCHER ni s'ACCUMULER :
// deux pièces du même libellé visaient le même chemin, et rien ne les purgeait.
// La VRAIE source est compilée et pilotée ; le pin statique du bas prouve le
// câblage de la purge même sans la chaîne Kotlin.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parityToolchain, ROOT, type ParityLink } from "./fixtures/kotlin-harness";
import { readBridgeSource } from "./fixtures/bridge-source";

const DATA = join(ROOT, "android", "data", "src", "main", "java", "fr", "veryslopnynotes", "data");
const APP = join(ROOT, "android", "app", "src", "main", "java", "fr", "veryslopnynotes", "app");
const DRIVER = join(ROOT, "agents", "runtime", "kotlin-parity", "DownloadedFilesMain.kt");

const skip = parityToolchain.skipReason !== null;

let link: ParityLink | null = null;
if (!skip) {
  link = await parityToolchain.openParityLink(DRIVER);
}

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

/** Un compte de test : l'IDENTITÉ suffit, aucun secret. */
const compteA = { endpoint: "https://etab.exemple/pronote", username: "eleve.a" };
const compteB = { endpoint: "https://etab.exemple/pronote", username: "eleve.b" };

/** Ouvre un poste de test (cache + cache des téléchargements). */
async function newStore(): Promise<number> {
  return (await ask({ op: "newStore" })).sid as number;
}

/** Écrit une pièce jointe et renvoie le pilote de la réponse. */
async function write(
  sid: number,
  id: string,
  label: string,
  content: string,
  extra: Record<string, unknown> = {},
): Promise<any> {
  return ask({ op: "write", sid, homework: "devoir-1", id, label, content, ...extra });
}

/** Les fichiers du cache des téléchargements, chemins relatifs. */
async function files(sid: number): Promise<string[]> {
  return (await ask({ op: "files", sid })).files as string[];
}

describe("les pièces jointes téléchargées ne se chevauchent pas (#540)", () => {
  test.skipIf(skip)("deux pièces du MÊME devoir et du MÊME libellé : deux fichiers distincts", async () => {
    const sid = await newStore();
    // Le cas de l'issue : deux pièces jointes distinctes, libellées pareil.
    const a = await write(sid, "101", "consigne.pdf", "contenu A");
    const b = await write(sid, "102", "consigne.pdf", "contenu B");
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    // Les DEUX fichiers existent : la seconde n'a pas écrasé la première.
    expect(a.name).not.toBe(b.name);
    expect(await files(sid)).toEqual([
      `attachments/devoir-1/${a.name}`,
      `attachments/devoir-1/${b.name}`,
    ]);
    // Et chacun garde SON contenu (le viewer n'ouvrira pas le mauvais).
    expect((await ask({ op: "content", sid, name: `attachments/devoir-1/${a.name}` })).content).toBe("contenu A");
    expect((await ask({ op: "content", sid, name: `attachments/devoir-1/${b.name}` })).content).toBe("contenu B");
  });

  test.skipIf(skip)("le nom du fichier porte l'IDENTIFIANT de la pièce", async () => {
    const sid = await newStore();
    const a = await write(sid, "101", "consigne.pdf", "A");
    const b = await write(sid, "102", "consigne.pdf", "B");
    expect(a.name).toContain("101");
    expect(b.name).toContain("102");
    // L'extension survit (le lecteur tiers s'en sert en repli du type MIME).
    expect(a.name.endsWith(".pdf")).toBe(true);
  });

  test.skipIf(skip)("la MÊME pièce retéléchargée réutilise le MÊME fichier", async () => {
    const sid = await newStore();
    const a = await write(sid, "101", "consigne.pdf", "A");
    const again = await write(sid, "101", "consigne.pdf", "A2");
    expect(again.name).toBe(a.name);
    // Pas de doublon : le cache ne grossit pas à chaque ouverture.
    expect((await files(sid)).length).toBe(1);
    expect((await ask({ op: "content", sid, name: `attachments/devoir-1/${a.name}` })).content).toBe("A2");
  });

  test.skipIf(skip)("un libellé hostile ne sort ni séparateur ni chemin", async () => {
    const sid = await newStore();
    const hostile = await write(sid, "101", "../../evasion/../..pdf", "A");
    expect(hostile.ok).toBe(true);
    // Le fichier reste SOUS le dossier du devoir (I1 : aucun chemin hors cache).
    for (const path of await files(sid)) {
      expect(path.startsWith("attachments/devoir-1/")).toBe(true);
      expect(path).not.toContain("..");
    }
  });

  test.skipIf(skip)("un fichier déjà téléchargé est adopté sans relecture", async () => {
    const sid = await newStore();
    const adopted = await ask({
      op: "adopt",
      sid,
      id: "77",
      label: "consigne.pdf",
      content: "flux",
    });
    expect(adopted.ok).toBe(true);
    expect(adopted.name).toContain("77");
    // La source a été DÉPLACÉE : aucun doublon temporaire ne survit.
    expect(adopted.sourceExists).toBe(false);
    expect((await ask({ op: "content", sid, name: `attachments/devoir-1/${adopted.name}` })).content).toBe("flux");
    // Aucun temporaire de copie ne survit à l'adoption.
    expect(((await ask({ op: "files", sid })).files as string[]).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  test.skipIf(skip)("une époque périmée n'adopte rien", async () => {
    const sid = await newStore();
    const current = (await ask({ op: "epoch" })).epoch as number;
    const adopted = await ask({
      op: "adopt",
      sid,
      id: "78",
      label: "consigne.pdf",
      content: "perime",
      epoch: current + 1,
    });
    expect(adopted.ok).toBe(false);
    expect(await files(sid)).toEqual([]);
  });
});

describe("les pièces jointes téléchargées ne s'accumulent pas (#540)", () => {
  test.skipIf(skip)("le cache des téléchargements est BORNÉ", async () => {
    const sid = await newStore();
    // Bien plus que la borne : le cache ne doit pas grossir sans limite.
    for (let i = 0; i < 40; i++) {
      await write(sid, String(1000 + i), `piece-${i}.pdf`, `contenu ${i}`);
    }
    const kept = await files(sid);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThanOrEqual(24);
  });

  test.skipIf(skip)("une écriture d'un compte PÉRIMÉ ne supprime aucun fichier du compte courant", async () => {
    const sid = await newStore();
    // Le compte A remplit le cache…
    for (let i = 0; i < 24; i++) {
      await write(sid, String(2000 + i), `a-${i}.pdf`, `A${i}`);
    }
    // …une écriture de A est EN VOL (époque capturée)…
    const staleEpoch = (await ask({ op: "epoch" })).epoch as number;

    // …le compte B prend la main et remplit SON cache…
    const paired = await ask({ op: "pair", sid, previous: compteA, current: compteB });
    expect(paired.purged).toBe(true);
    for (let i = 0; i < 24; i++) {
      await write(sid, String(3000 + i), `b-${i}.pdf`, `B${i}`);
    }
    const before = await files(sid);
    expect(before.length).toBe(24);

    // …et l'écriture périmée se termine : elle est JETÉE, sans rien purger.
    const refused = await write(sid, "999", "retard.pdf", "A", { epoch: staleEpoch });
    expect(refused.ok).toBe(false);
    expect(await files(sid)).toEqual(before);
  });

  test.skipIf(skip)("l'ID `42` ne prend pas le fichier de l'ID `42-3`", async () => {
    const sid = await newStore();
    const other = await write(sid, "42-3", "consigne.pdf", "B");
    expect(other.ok).toBe(true);
    // Le préfixe `42-` confondrait les deux : la recherche de `42` doit rater.
    const wrong = await ask({ op: "cachedFor", sid, homework: "devoir-1", id: "42", label: "autre.pdf" });
    expect(wrong.found).toBe(false);

    const mine = await write(sid, "42", "consigne.pdf", "A");
    // Repli par identifiant : un libellé différent retrouve LA pièce de `42`.
    const found = await ask({ op: "cachedFor", sid, homework: "devoir-1", id: "42", label: "autre-libelle.pdf" });
    expect(found.found).toBe(true);
    expect(found.name).toBe(mine.name);
    // Et `42-3` garde la sienne.
    const exact = await ask({ op: "cachedFor", sid, homework: "devoir-1", id: "42-3", label: "autre.pdf" });
    expect(exact.name).toBe(other.name);
  });

  test.skipIf(skip)("la purge de déconnexion efface les pièces jointes téléchargées", async () => {
    const sid = await newStore();
    await write(sid, "101", "consigne.pdf", "A");
    expect((await files(sid)).length).toBe(1);
    // La VRAIE purge de déconnexion (le chemin du cache, pas un appel direct).
    await ask({ op: "logout", sid });
    expect(await files(sid)).toEqual([]);
  });

  test.skipIf(skip)("le changement de compte efface les pièces jointes téléchargées", async () => {
    const sid = await newStore();
    await write(sid, "101", "consigne.pdf", "A");
    // Changement de compte : le cache du compte précédent part (avec ses PJ).
    const paired = await ask({ op: "pair", sid, previous: compteA, current: compteB });
    expect(paired.purged).toBe(true);
    expect(await files(sid)).toEqual([]);
  });

  test.skipIf(skip)("une pièce téléchargée PENDANT une déconnexion n'est pas écrite", async () => {
    const sid = await newStore();
    // L'époque est capturée AVANT le téléchargement…
    const epoch = (await ask({ op: "epoch" })).epoch as number;
    // …la déconnexion arrive pendant le téléchargement…
    await ask({ op: "logout", sid });
    // …donc l'écriture est REFUSÉE : le cache purgé ne ressuscite pas.
    const refused = await write(sid, "101", "consigne.pdf", "A", { epoch });
    expect(refused.ok).toBe(false);
    expect(await files(sid)).toEqual([]);
  });
});

describe("le cache des pièces jointes est borné en OCTETS (#902)", () => {
  test.skipIf(skip)("les fichiers les plus anciens partent quand le budget d'octets est dépassé", async () => {
    const sid = await newStore();
    // 6 pièces de 100 octets : 600 octets au total.
    for (let i = 0; i < 6; i++) {
      await write(sid, String(4000 + i), `budget-${i}.pdf`, "x".repeat(100));
    }
    expect((await files(sid)).length).toBe(6);
    const budgets = await ask({ op: "budgets" });
    expect(budgets.maxCacheBytes).toBe(32 * 1024 * 1024);
    // Le MÊME prune que `write` appelle, avec un budget synthétique : l'éviction
    // par octets est prouvée sans écrire 32 Mio dans le pilote.
    const pruned = await ask({ op: "prune", sid, keep: 24, maxBytes: 250 });
    expect(pruned.deleted).toBe(4);
    const kept = await files(sid);
    expect(kept.length).toBe(2);
  });

  test("le câblage de l'écriture applique le budget d'octets avant d'écrire", () => {
    const source = readFileSync(join(DATA, "DownloadedFiles.kt"), "utf8");
    expect(source).toContain("prune(root, MAX_CACHED_FILES - 1, MAX_CACHE_BYTES - bytes.size)");
  });
});

describe("frontières du cache des exports et pièces (#1264)", () => {
  test.skipIf(skip)("une purge refuse un nom qui sort de la racine", async () => {
    const sid = await newStore();
    await ask({ op: "seedOutside", sid, name: "outside-attachments/secret.txt", content: "hors" });
    // Un nom « ../… » viserait le dossier voisin du cache : refus, pas nettoyage.
    const purged = await ask({ op: "purgeDir", sid, name: "../outside-attachments" });
    expect(purged.cleared).toBe(false);
    const outside = await ask({ op: "outsideExists", sid, name: "outside-attachments/secret.txt" });
    expect(outside.exists).toBe(true);
    expect(outside.content).toBe("hors");
  });

  test.skipIf(skip)("une purge supprime le lien, jamais sa cible hors cache", async () => {
    const sid = await newStore();
    await ask({ op: "seedOutside", sid, name: "outside/secret.txt", content: "hors" });
    const link = await ask({ op: "symlink", sid, dir: "exports", name: "evasion", target: "outside" });
    expect(link.ok).toBe(true);

    const purged = await ask({ op: "purgeDir", sid, name: "exports" });
    expect(purged.cleared).toBe(true);
    // La cible du lien est HORS du dossier purgé : elle doit survivre.
    const outside = await ask({ op: "outsideExists", sid, name: "outside/secret.txt" });
    expect(outside.exists).toBe(true);
    expect(outside.content).toBe("hors");
    expect(await files(sid)).toEqual([]);
  });

  test.skipIf(skip)("l'éviction ne suit pas un lien symbolique", async () => {
    const sid = await newStore();
    await ask({ op: "seedOutside", sid, name: "outside/secret.txt", content: "hors" });
    await ask({ op: "symlink", sid, dir: "attachments", name: "evasion", target: "outside" });
    // Budget zéro : le lien part, la cible hors cache reste intacte.
    const pruned = await ask({ op: "prune", sid, keep: 0, maxBytes: 0 });
    expect(pruned.deleted).toBe(1);
    const outside = await ask({ op: "outsideExists", sid, name: "outside/secret.txt" });
    expect(outside.exists).toBe(true);
    expect(outside.content).toBe("hors");
  });

  test.skipIf(skip)("lire ou écrire une pièce ne traverse pas un lien symbolique", async () => {
    const sid = await newStore();
    await ask({ op: "seedOutside", sid, name: "outside/101~consigne.pdf", content: "hors" });
    const linked = await ask({
      op: "symlink",
      sid,
      dir: "attachments",
      name: "devoir-1",
      target: "outside",
    });
    expect(linked.ok).toBe(true);

    // Lecture : la pièce du dossier lié n'est PAS une pièce du compte.
    const cached = await ask({
      op: "cachedFor",
      sid,
      homework: "devoir-1",
      id: "101",
      label: "consigne.pdf",
    });
    expect(cached.found).toBe(false);

    // Écriture : le nom resterait sous la racine canonique, donc refusé.
    const written = JSON.parse(
      await link!.ask(
        { op: "write", sid, homework: "devoir-1", id: "202", label: "x.pdf", content: "x" },
        { allowError: true },
      ),
    );
    expect(written.error).toBe("IllegalArgumentException");
    const leaked = await ask({ op: "outsideExists", sid, name: "outside/202~x.pdf" });
    expect(leaked.exists).toBe(false);
  });
});

describe("câblage de la purge des téléchargements (#540)", () => {
  const bridge = readBridgeSource();
  const attachments = readFileSync(join(APP, "Attachments.kt"), "utf8");
  const worker = readFileSync(join(DATA, "PeriodicSyncWorker.kt"), "utf8");
  const store = readFileSync(join(DATA, "LocalDataStore.kt"), "utf8");

  test("l'app et le job de fond passent le store qui purge les téléchargements", () => {
    // Sans ça, la purge de compte laisserait les pièces du compte parti dans le cache.
    expect(bridge).toContain("LocalDataStore(FileCacheStore(File(ctx.filesDir, \"offline\")), ctx.cacheDir)");
    expect(worker).toContain(
      "LocalDataStore(FileCacheStore(File(applicationContext.filesDir, \"offline\")), applicationContext.cacheDir)",
    );
    // La purge des pièces jointes est dans le MÊME `clearAll` que celle du cache ;
    // `exports/` reste à l'étape EXPORTS (retenu à la déconnexion).
    expect(store).toContain("override fun clearAll()");
    expect(store).toContain("DownloadedFiles.purge(cacheRoot, DownloadedFiles.ATTACHMENTS)");
  });

  test("le nom du fichier est calculé par la source partagée, avec l'identifiant", () => {
    // Le libellé seul ne suffit pas : deux pièces distinctes le partagent.
    expect(attachments).toContain("att.id");
    // Le fichier arrive DÉJÀ sur disque (flux) : `adopt` le nomme et le garde.
    expect(attachments).toContain("DownloadedFiles.adopt(");
    // L'écriture est gardée par l'époque : une déconnexion pendant le téléchargement n'écrit rien.
    expect(attachments).toContain("epoch: Long");
  });
});
