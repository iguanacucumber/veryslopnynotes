// #1261 : le découpage par route ne tient que si personne ne réimporte un
// écran dans l'entrée. Ce test lit le build RÉEL (manifeste Vite + fichiers
// gzip) et refuse deux régressions : un import statique d'une route dans
// `App.tsx`, et un JS initial pour `/` au-dessus du seuil.
//
// Le chunk d'accueil est dynamique lui aussi, mais il est chargé dès `/` :
// il compte dans l'initial, avec la fermeture de ses imports statiques.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  describeBundleBudget,
  HOME_ROUTE_SOURCE,
  INITIAL_JS_BUDGET_GZIP_BYTES,
  measureBundleBudget,
  readViteManifest,
} from "../../agents/runtime/bundle-budget";
import { codeOnly } from "../../agents/runtime/source-guards";

const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const BUNDLE = join(ROOT, "android", "app", "src", "main", "assets", "web");
const ROUTES = join(ROOT, "web", "src", "routes");

/**
 * Exceptions documentées : un module de route importé STATIQUEMENT dans
 * `App.tsx` doit être listé ici, avec sa raison. Aucune aujourd'hui — les
 * écrans passent tous par `lazy(() => import(...))`. `import type` est hors
 * compte : TypeScript l'efface, il n'entre pas dans le bundle.
 */
const STATIC_ROUTE_EXCEPTIONS: ReadonlySet<string> = new Set();

/**
 * Modules de route importés en mode RUNTIME par un source. Les imports sont
 * lus jusqu'au `;` de la déclaration (style du dépôt) : un `import type` voisin
 * ne peut pas être attribué à l'import précédent.
 */
export function staticRouteImports(source: string): string[] {
  const code = codeOnly(source);
  const found = new Set<string>();
  const avecFrom = /^[ \t]*import\s+([^;]*?)\bfrom\s*["']\.\/routes\/([^"']+)["']/gm;
  const effetDeBord = /^[ \t]*import\s*["']\.\/routes\/([^"']+)["']/gm;
  for (const match of code.matchAll(avecFrom)) {
    if (/^type\b/.test(match[1]!.trim())) continue;
    found.add(match[2]!.replace(/\.tsx?$/, ""));
  }
  for (const match of code.matchAll(effetDeBord)) {
    found.add(match[1]!.replace(/\.tsx?$/, ""));
  }
  return [...found].sort();
}

/** Sources des routes : dérivées du disque, jamais d'une liste maintenue à la main. */
function routeSources(): string[] {
  return readdirSync(ROUTES)
    .filter((name) => name.endsWith(".tsx"))
    .sort()
    .map((name) => `src/routes/${name}`);
}

describe("le budget du JS initial est mesuré sur le build réel (#1261)", () => {
  test("le JS initial pour / tient le seuil de 160 Ko gzip", () => {
    const budget = measureBundleBudget(BUNDLE);
    expect(budget.failures).toEqual([]);
    expect(budget.chunks.length).toBeGreaterThan(0);
    expect(budget.totalBytes).toBeGreaterThan(budget.totalGzip);
    expect(budget.totalGzip).toBeLessThanOrEqual(INITIAL_JS_BUDGET_GZIP_BYTES);
    expect(describeBundleBudget(budget)).toContain("seuil 160.0 Ko gzip");
  });

  test("sabotage : un seuil sous la mesure fait échouer le contrôle", () => {
    const budget = measureBundleBudget(BUNDLE);
    const tropBas = measureBundleBudget(BUNDLE, budget.totalGzip - 1);
    expect(tropBas.failures.join("\n")).toContain("budget dépassé");
  });

  test("sabotage : un manifeste absent est une erreur explicite, pas un zéro", () => {
    const budget = measureBundleBudget(join(ROOT, "web", "src"));
    expect(budget.totalGzip).toBe(0);
    expect(budget.failures.join("\n")).toContain("manifeste Vite introuvable");
    expect(budget.failures.join("\n")).toContain("make web-build");
  });

  test("le build de l'APK refuse le bundle hors budget", () => {
    const build = read("agents/runtime/build-web.ts");
    expect(build).toContain("measureBundleBudget");
    expect(build).toContain("ÉCHEC budget bundle");
  });
});

describe("aucune route n'est réimportée statiquement dans App.tsx (#1261)", () => {
  test("App.tsx ne charge que des routes à la demande", () => {
    const eager = staticRouteImports(read("web/src/App.tsx")).filter(
      (route) => !STATIC_ROUTE_EXCEPTIONS.has(route),
    );
    expect(eager).toEqual([]);
  });

  test("chaque route du disque est un chunk dynamique du manifeste", () => {
    const manifest = readViteManifest(BUNDLE);
    if (manifest === null) {
      const chemin = join(BUNDLE, ".vite", "manifest.json");
      throw new Error(
        `manifeste Vite ABSENT (${chemin}) — lancer « make web-build » avant ce test.`,
      );
    }
    const dynamiques = new Set(
      Object.values(manifest)
        .filter((chunk) => chunk.isDynamicEntry)
        .map((chunk) => chunk.src),
    );
    expect(routeSources().filter((source) => !dynamiques.has(source))).toEqual([]);
  });

  test("aucun chunk d'une autre route n'entre dans le JS initial", () => {
    const manifest = readViteManifest(BUNDLE);
    if (manifest === null) throw new Error("manifeste Vite ABSENT — lancer « make web-build ».");
    const budget = measureBundleBudget(BUNDLE);
    const initial = new Set(budget.chunks.map((chunk) => chunk.file));
    const fichier = (source: string) =>
      Object.values(manifest).find((chunk) => chunk.src === source)?.file;
    const fuites = routeSources()
      .filter((source) => source !== HOME_ROUTE_SOURCE)
      .map(fichier)
      .filter((file): file is string => file !== undefined && initial.has(file));
    expect(fuites).toEqual([]);
  });

  test("sabotage : un import eager serait détecté", () => {
    expect(staticRouteImports('import GradesRoute from "./routes/grades";')).toEqual(["grades"]);
    expect(staticRouteImports('import { X } from "./routes/tasks";')).toEqual(["tasks"]);
    expect(staticRouteImports('import "./routes/news";')).toEqual(["news"]);
    // Type seul : effacé par TypeScript, aucun poids dans le bundle.
    expect(staticRouteImports('import type { Meta } from "./routes/grades";')).toEqual([]);
    expect(
      staticRouteImports('import { b } from "react";\nimport type X from "./routes/grades";'),
    ).toEqual([]);
    // Commentaire : le scan lit le CODE, pas la prose.
    expect(staticRouteImports('// import GradesRoute from "./routes/grades";')).toEqual([]);
  });
});
