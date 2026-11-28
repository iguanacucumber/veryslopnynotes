// Budget du JS initial, mesuré sur le bundle RÉEL de l'APK après `make
// web-build`. Le manifeste Vite donne le graphe statique ; la route d'accueil
// est un chunk dynamique chargé dès `/`, donc il compte dans l'initial.
//
// Le seuil est un garde-fou de DÉCOUPAGE pour les grosses routes ; le test
// vérifie aussi, route par route, qu'aucune n'est réimportée statiquement. Il
// ne remplace pas le budget produit de `web/README.md` (250 Ko gzip).
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/** Seuil du test : ~25 % au-dessus des 127,8 Ko gzip mesurés au découpage (#1261). */
export const INITIAL_JS_BUDGET_GZIP_BYTES = 160 * 1024;

/** Route rendue sur `/` : son chunk dynamique est chargé au premier écran. */
export const HOME_ROUTE_SOURCE = "src/routes/index.tsx";

export interface ViteManifestChunk {
  file: string;
  src?: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
  css?: string[];
  assets?: string[];
}

export type ViteManifest = Record<string, ViteManifestChunk>;

export interface BundleChunk {
  /** Clé du manifeste (ou chemin du script public non bundlé). */
  key: string;
  file: string;
  bytes: number;
  gzip: number;
}

export interface BundleBudget {
  chunks: BundleChunk[];
  totalBytes: number;
  totalGzip: number;
  limitGzip: number;
  /** Violations lisibles ; vide = budget tenu. */
  failures: string[];
}

/** Taille gzip d'un fichier, sans passer par un processus. */
function gzipSize(data: Uint8Array): number {
  return Bun.gzipSync(new Uint8Array(data)).byteLength;
}

/** Manifeste Vite du dossier de sortie ; `null` s'il est absent ou illisible. */
export function readViteManifest(dir: string): ViteManifest | null {
  const path = join(resolve(dir), ".vite", "manifest.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as ViteManifest;
  } catch {
    return null;
  }
}

interface HtmlScript {
  src: string;
  module: boolean;
}

/** Scripts de `index.html` (public inclus : `theme-bootstrap.js` est chargé avant l'entrée). */
function htmlScripts(html: string): HtmlScript[] {
  const scripts: HtmlScript[] = [];
  for (const match of html.matchAll(/<script\b[^>]*>/g)) {
    const tag = match[0];
    const src = /\bsrc=["']([^"']+)["']/.exec(tag)?.[1];
    if (!src) continue;
    scripts.push({ src, module: /\btype=["']module["']/.test(tag) });
  }
  return scripts;
}

/** Chemin local d'un `src` HTML, relatif au dossier de sortie. */
function localFile(src: string): string | null {
  if (/^[a-z][\w+.-]*:/i.test(src) || src.startsWith("//")) return null;
  return src.replace(/^\.?\//, "").split(/[?#]/)[0]!;
}

/** Ajoute un fichier mesuré ; un même fichier n'est compté qu'une fois. */
function addFile(
  dir: string,
  key: string,
  file: string,
  seen: Set<string>,
  chunks: BundleChunk[],
  failures: string[],
): void {
  if (seen.has(file)) return;
  seen.add(file);
  const path = join(dir, file);
  try {
    if (!statSync(path).isFile()) {
      failures.push(`fichier initial introuvable : ${file}`);
      return;
    }
    const data = readFileSync(path);
    chunks.push({ key, file, bytes: data.byteLength, gzip: gzipSize(data) });
  } catch {
    failures.push(`fichier initial illisible : ${file}`);
  }
}

/**
 * Mesure le JS initial de `/` : scripts de `index.html`, fermeture des imports
 * statiques de l'entrée, puis chunk dynamique de l'accueil et sa fermeture.
 *
 * @param dir dossier de sortie du build (celui de `web/vite.config.ts`)
 * @param limitGzip seuil en octets gzip (surchargé par les tests de sabotage)
 */
export function measureBundleBudget(
  dir: string,
  limitGzip: number = INITIAL_JS_BUDGET_GZIP_BYTES,
): BundleBudget {
  const racine = resolve(dir);
  const failures: string[] = [];
  const chunks: BundleChunk[] = [];
  const seen = new Set<string>();
  const manifest = readViteManifest(racine);
  if (manifest === null) {
    return {
      chunks,
      totalBytes: 0,
      totalGzip: 0,
      limitGzip,
      failures: [
        `manifeste Vite introuvable ou illisible : ${join(racine, ".vite", "manifest.json")}` +
          " (lancer « make web-build »)",
      ],
    };
  }

  const htmlPath = join(racine, "index.html");
  if (!existsSync(htmlPath)) {
    failures.push(`index.html introuvable : ${htmlPath}`);
  }
  const scripts = existsSync(htmlPath) ? htmlScripts(readFileSync(htmlPath, "utf8")) : [];

  const byFile = new Map<string, string>();
  for (const [key, chunk] of Object.entries(manifest)) {
    if (chunk.file) byFile.set(chunk.file, key);
  }

  const roots: string[] = [];
  for (const script of scripts) {
    const file = localFile(script.src);
    if (file === null) {
      failures.push(`script non local dans index.html : ${script.src}`);
      continue;
    }
    const key = byFile.get(file);
    if (key) {
      roots.push(key);
    } else if (script.module) {
      failures.push(`entrée module absente du manifeste Vite : ${file}`);
    } else {
      addFile(racine, file, file, seen, chunks, failures);
    }
  }

  const homeKeys = Object.entries(manifest)
    .filter(([, chunk]) => chunk.src === HOME_ROUTE_SOURCE)
    .map(([key]) => key);
  if (homeKeys.length === 0) {
    failures.push(`chunk d'accueil absent du manifeste : ${HOME_ROUTE_SOURCE}`);
  } else {
    roots.push(...homeKeys);
  }

  const visited = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const key = stack.pop()!;
    if (visited.has(key)) continue;
    visited.add(key);
    const chunk = manifest[key];
    if (chunk === undefined) {
      failures.push(`import statique absent du manifeste : ${key}`);
      continue;
    }
    if (!chunk.file.endsWith(".js")) continue;
    addFile(racine, key, chunk.file, seen, chunks, failures);
    for (const imported of chunk.imports ?? []) stack.push(imported);
  }

  const sorted = chunks.sort((a, b) => b.gzip - a.gzip || a.file.localeCompare(b.file));
  const totalBytes = sorted.reduce((sum, chunk) => sum + chunk.bytes, 0);
  const totalGzip = sorted.reduce((sum, chunk) => sum + chunk.gzip, 0);
  if (sorted.length === 0) failures.push("aucun chunk JS initial mesuré");
  if (totalGzip > limitGzip) {
    failures.push(
      `JS initial pour / : ${ko(totalGzip)} gzip > ${ko(limitGzip)} (budget dépassé)`,
    );
  }
  return { chunks: sorted, totalBytes, totalGzip, limitGzip, failures };
}

/** Une ligne de compte rendu, affichée par le build et les tests. */
export function describeBundleBudget(budget: BundleBudget): string {
  return (
    `JS initial pour / : ${budget.chunks.length} fichier(s), ${ko(budget.totalGzip)} gzip` +
    ` (${ko(budget.totalBytes)} brut), seuil ${ko(budget.limitGzip)} gzip`
  );
}

function ko(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} Ko`;
}

// Rapport seul : `bun run agents/runtime/bundle-budget.ts [dossier]`.
if (import.meta.main) {
  const dir =
    process.argv[2] ??
    join(import.meta.dir, "..", "..", "android", "app", "src", "main", "assets", "web");
  const budget = measureBundleBudget(dir);
  console.log(describeBundleBudget(budget));
  for (const chunk of budget.chunks) {
    console.log(`  ${chunk.file}  ${ko(chunk.gzip)} gzip (${ko(chunk.bytes)} brut)`);
  }
  for (const failure of budget.failures) console.error(`  ÉCHEC : ${failure}`);
  if (budget.failures.length > 0) process.exitCode = 1;
}
