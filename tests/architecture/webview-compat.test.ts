// La promesse WebView (README, aide, réglages, seuil natif) doit couvrir les
// APIs réellement émises par le bundle. Un Chromium 111 n'est pas installé sur
// le runner : la preuve est le seuil MDN browser-compat-data de chaque API,
// pas une capture. Une API REQUISE au-dessus du seuil sans repli fait échouer.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { codeOnly } from "../../agents/runtime/source-guards";

const ROOT = join(import.meta.dir, "..", "..");
const WEB = join(ROOT, "web");
const AUDITED_MIN = 111;

const SUPPORT = readFileSync(
  join(ROOT, "android/app/src/main/java/fr/veryslopnynotes/app/WebViewSupport.kt"),
  "utf8",
);
const KOTLIN_MIN = Number(/const val MIN_WEBVIEW_MAJOR = (\d+)/.exec(SUPPORT)?.[1]);
const MIN = KOTLIN_MIN;

function list(dir: string, pattern: RegExp): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      const path = join(d, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (pattern.test(entry)) out.push(path);
    }
  };
  walk(dir);
  return out.sort();
}

const CSS_FILES = list(join(WEB, "src"), /\.css$/);
const JS_FILES = [
  ...list(join(WEB, "src"), /\.(?:ts|tsx|js)$/),
  ...list(join(WEB, "public"), /\.js$/),
];

function cssCode(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "\n");
}

function sourceOf(file: string): string {
  const raw = readFileSync(file, "utf8");
  return file.endsWith(".css") ? cssCode(raw) : codeOnly(raw);
}

interface Api {
  name: string;
  chrome: number;
  pattern: RegExp;
  /** Repli mesurable, cherché dans le MÊME fichier que l'API. */
  fallback?: RegExp;
  /** API au-dessus du seuil dont l'absence est sans effet sur le rendu 111. */
  progressive?: string;
}

const CSS_APIS: readonly Api[] = [
  { name: "color-mix()", chrome: 111, pattern: /color-mix\(/ },
  { name: ":has()", chrome: 105, pattern: /:has\(/ },
  { name: "View Transition (CSS)", chrome: 111, pattern: /view-transition/ },
  { name: "CSS nesting", chrome: 112, pattern: /^\s*&/m },
  { name: "@container", chrome: 105, pattern: /@container|container-type/ },
  { name: "dvh/svh/lvh", chrome: 108, pattern: /\b[dsl]vh\b/ },
  { name: "text-wrap: balance/pretty", chrome: 114, pattern: /text-wrap\s*:\s*(?:balance|pretty)/ },
  { name: "@starting-style", chrome: 117, pattern: /@starting-style/ },
  { name: "popover", chrome: 114, pattern: /\bpopover\b|showPopover|hidePopover/ },
  { name: "oklch()/oklab()", chrome: 111, pattern: /\b(?:oklch|oklab)\(/ },
  { name: "subgrid", chrome: 117, pattern: /\bsubgrid\b/ },
  { name: "@scope", chrome: 118, pattern: /@scope\b/ },
  { name: "anchor positioning", chrome: 125, pattern: /anchor-name|position-anchor|anchor\(/ },
  { name: "light-dark()", chrome: 123, pattern: /\blight-dark\(/ },
  {
    name: "field-sizing",
    chrome: 123,
    pattern: /field-sizing\s*:/,
    progressive: "textarea rows=1 défile au lieu de grandir",
  },
  {
    name: "scrollbar-color",
    chrome: 121,
    pattern: /scrollbar-color\s*:/,
    progressive: "barre système par défaut",
  },
  {
    name: "scrollbar-width",
    chrome: 121,
    pattern: /scrollbar-width\s*:/,
    fallback: /::-webkit-scrollbar\s*\{[^}]*display\s*:\s*none/,
  },
  {
    name: "mask-image sans préfixe",
    chrome: 120,
    pattern: /(?<!-webkit-)mask-image\s*:/,
    fallback: /-webkit-mask-image\s*:/,
  },
  {
    name: "prefers-reduced-transparency",
    chrome: 118,
    pattern: /prefers-reduced-transparency/,
    progressive: "préférence absente du navigateur, rendu transparent conservé",
  },
];

const JS_APIS: readonly Api[] = [
  { name: "structuredClone", chrome: 98, pattern: /\bstructuredClone\b/ },
  { name: "Object.hasOwn", chrome: 93, pattern: /\bObject\.hasOwn\b/ },
  { name: "Array.prototype.at", chrome: 92, pattern: /\.at\(/ },
  { name: "crypto.randomUUID", chrome: 92, pattern: /\brandomUUID\s*\(/ },
  { name: "BroadcastChannel", chrome: 54, pattern: /\bBroadcastChannel\b/ },
  { name: "ResizeObserver", chrome: 64, pattern: /\bResizeObserver\b/ },
  { name: "IntersectionObserver", chrome: 51, pattern: /\bIntersectionObserver\b/ },
  { name: "Element.animate", chrome: 36, pattern: /\.animate\s*\(/ },
  { name: "Promise.allSettled", chrome: 76, pattern: /\bPromise\.allSettled\b/ },
  { name: "AbortSignal", chrome: 66, pattern: /\bAbortSignal\b/ },
  { name: "inert", chrome: 102, pattern: /\binert\b/ },
  {
    name: "startViewTransition",
    chrome: 111,
    pattern: /startViewTransition/,
    fallback: /typeof\s+start\s*===\s*"function"/,
  },
  {
    name: "navigator.clipboard",
    chrome: 66,
    pattern: /\bnavigator\.clipboard\b/,
    fallback: /navigator\.clipboard\?\.writeText/,
  },
];

interface Usage {
  api: Api;
  files: string[];
  fallbackEverywhere: boolean;
}

function usages(apis: readonly Api[], files: string[]): Usage[] {
  return apis.flatMap((api) => {
    const hits = files.filter((file) => api.pattern.test(sourceOf(file)));
    if (hits.length === 0) return [];
    const fallbackEverywhere =
      api.fallback !== undefined && hits.every((file) => api.fallback!.test(sourceOf(file)));
    return [{ api, files: hits, fallbackEverywhere }];
  });
}

const USAGES = [...usages(CSS_APIS, CSS_FILES), ...usages(JS_APIS, JS_FILES)];

function repoPath(file: string): string {
  return relative(ROOT, file);
}

describe("WebView Chromium 111 — promesse et APIs", () => {
  test("le seuil audité est celui du natif et de la documentation", () => {
    expect(MIN).toBe(AUDITED_MIN);
    expect(KOTLIN_MIN).toBe(AUDITED_MIN);
    const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
    expect(read("README.md")).toContain(`Chromium ${MIN}+`);
    expect(read("web/src/features/help/HelpScreen.tsx")).toContain(`Chromium ${MIN}`);
    expect(read("web/src/features/settings/SettingsScreen.tsx")).toContain(`WebView ${MIN}+`);
    expect(read("docs/adr/004-webview.md")).toContain(`Chromium ${MIN}+`);
  });

  test("aucune API requise au-dessus du seuil sans repli", () => {
    const violations = USAGES.filter(
      (usage) => usage.api.chrome > MIN && !usage.fallbackEverywhere && !usage.api.progressive,
    ).map(
      (usage) =>
        `${usage.api.name} (Chromium ${usage.api.chrome}) : ${usage.files.map(repoPath).join(", ")}`,
    );
    expect(violations).toEqual([]);
  });

  test("chaque API utilisée au-dessus du seuil déclare un repli ou une dégradation sûre", () => {
    for (const usage of USAGES.filter((entry) => entry.api.chrome > MIN)) {
      expect({
        api: usage.api.name,
        preuve: Boolean(usage.api.fallback || usage.api.progressive),
      }).toEqual({ api: usage.api.name, preuve: true });
    }
  });

  test("le seuil n'est pas plus haut que l'API requise la plus récente", () => {
    const required = USAGES.filter(
      (usage) =>
        usage.api.chrome > 0 &&
        !usage.api.progressive &&
        !(usage.api.fallback !== undefined && usage.fallbackEverywhere),
    );
    const floor = Math.max(...required.map((usage) => usage.api.chrome));
    expect(floor).toBe(MIN);
  });

  test("l'inventaire couvre les APIs suivies, pas un fichier vide", () => {
    const names = USAGES.map((usage) => usage.api.name);
    expect(names).toEqual(
      expect.arrayContaining(["color-mix()", ":has()", "View Transition (CSS)", "inert"]),
    );
  });

  test("le build vise ES2018, sous le seuil Chromium 111", () => {
    const vite = readFileSync(join(WEB, "vite.config.ts"), "utf8");
    expect(vite).toContain('target: "es2018"');
  });
});
