import { useParisTz } from "./setup";

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  clearNewsReadIds,
  loadNewsReadIds,
  markNewsRead,
  NEWS_READ_MAX,
  NEWS_READ_STORAGE_KEY,
  type ReadStore,
} from "../../web/src/features/news/readState";

useParisTz();

function memoryStore(initial: string | null = null): ReadStore & { value: string | null } {
  const store = {
    value: initial,
    getItem(key: string) {
      return key === NEWS_READ_STORAGE_KEY ? store.value : null;
    },
    setItem(key: string, value: string) {
      if (key === NEWS_READ_STORAGE_KEY) store.value = value;
    },
  };
  return store;
}

describe("web actualités — état lu persistant", () => {
  test("persiste et relit les identifiants, sans doublon", () => {
    const store = memoryStore();
    const after = markNewsRead("n1", store);
    expect([...after]).toEqual(["n1"]);
    markNewsRead("n2", store);
    markNewsRead("n1", store);
    expect([...loadNewsReadIds(store)]).toEqual(["n1", "n2"]);
  });

  test("un stockage absent ou corrompu rend un ensemble vide, jamais une exception", () => {
    expect(loadNewsReadIds(null).size).toBe(0);
    expect(loadNewsReadIds(memoryStore("pas du json")).size).toBe(0);
    expect(loadNewsReadIds(memoryStore(JSON.stringify({ nope: true }))).size).toBe(0);
  });

  test("borne à 500 identifiants en gardant les plus récents", () => {
    const store = memoryStore();
    for (let index = 0; index < NEWS_READ_MAX + 20; index++) markNewsRead(`n${index}`, store);
    const ids = loadNewsReadIds(store);
    expect(ids.size).toBe(NEWS_READ_MAX);
    expect(ids.has("n0")).toBe(false);
    expect(ids.has(`n${NEWS_READ_MAX + 19}`)).toBe(true);
  });

  test("la déconnexion efface les identifiants lus du compte (I16)", () => {
    const store = memoryStore();
    markNewsRead("n1", store);
    markNewsRead("n2", store);
    clearNewsReadIds(store);
    expect(loadNewsReadIds(store).size).toBe(0);
    // Stockage absent : aucun exception.
    expect(() => clearNewsReadIds(null)).not.toThrow();
  });

  test("une écriture refusée garde les IDs pour la session, puis la purge les masque (I16)", () => {
    const quota = memoryStore("[]");
    // Quota plein / WebView verrouillée : l'écriture échoue, mais le marquage
    // de la session ne doit pas être perdu.
    quota.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    expect([...markNewsRead("compte-b", quota)]).toEqual(["compte-b"]);
    expect([...loadNewsReadIds(quota)]).toEqual(["compte-b"]);

    // Déconnexion qui ne peut PAS écrire : le stockage contient encore
    // l'ancien ID, mais il ne doit pas ressusciter pour le compte suivant.
    clearNewsReadIds(quota);
    expect(loadNewsReadIds(quota).size).toBe(0);
  });

  test("sans stockage, le repli mémoire garde les IDs de la session", () => {
    expect([...markNewsRead("hors-ligne", null)]).toEqual(["hors-ligne"]);
    expect([...loadNewsReadIds(null)]).toEqual(["hors-ligne"]);
  });

  test("AppContext efface les identifiants quand la session se ferme", () => {
    const source = readFileSync(
      join(import.meta.dir, "..", "..", "web", "src", "ui", "AppContext.tsx"),
      "utf8",
    );
    const close = source.slice(source.indexOf("const closeSession = useCallback"));
    expect(close.slice(0, close.indexOf("}, []);"))).toContain("clearNewsReadIds()");
  });

  test("AppContext efface les identifiants à l'appairage et à la démo", () => {
    const source = readFileSync(
      join(import.meta.dir, "..", "..", "web", "src", "ui", "AppContext.tsx"),
      "utf8",
    );
    const open = source.slice(source.indexOf("const openSession = useCallback"));
    expect(open.slice(0, open.indexOf("}, []);"))).toContain("clearNewsReadIds()");
  });
});
