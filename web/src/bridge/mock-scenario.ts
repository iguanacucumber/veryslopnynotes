// Scénarios du pont factice : DÉVELOPPEMENT SEULEMENT, comme mock.ts.
// Ce module est PUR (aucune lecture du global window) pour que les tests
// éprouvent la résolution sans navigateur ; mock.ts fournit l'environnement.

/** États utiles aux captures et aux tests. */
export const DEMO_SCENARIOS = ["normal", "empty", "error", "offline", "slow", "expired"] as const;

export type DemoScenario = (typeof DEMO_SCENARIOS)[number];

/** Paramètre d'URL qui force un scénario (?demo=empty). */
export const DEMO_SCENARIO_PARAM = "demo";

/** Clé localStorage qui force un scénario quand l'URL n'en porte pas. */
export const DEMO_SCENARIO_KEY = "vsn:demo:scenario";

/** Attente du scénario slow avant de rendre une ressource. */
export const DEMO_SLOW_MS = 1_200;

export function parseDemoScenario(value: unknown): DemoScenario | null {
  if (typeof value !== "string") return null;
  const normalisé = value.trim().toLowerCase();
  return (DEMO_SCENARIOS as readonly string[]).includes(normalisé)
    ? (normalisé as DemoScenario)
    : null;
}

function queryValue(search: string | null | undefined): string | null {
  if (!search) return null;
  const raw = search.startsWith("?") ? search.slice(1) : search;
  if (raw === "") return null;
  return new URLSearchParams(raw).get(DEMO_SCENARIO_PARAM);
}

/** #/grades?demo=empty porte sa query APRÈS le hash : HashRouter ne la met
 *  pas dans location.search. */
function hashQueryValue(hash: string | null | undefined): string | null {
  if (!hash) return null;
  const index = hash.indexOf("?");
  return index >= 0 ? hash.slice(index + 1) : null;
}

/** Résout un scénario : query (search puis hash), puis localStorage. Une
 *  valeur inconnue est ignorée ; l'absence de choix vaut normal. */
export function resolveDemoScenario(sources: {
  search?: string | null;
  hash?: string | null;
  stored?: string | null;
}): DemoScenario {
  return (
    parseDemoScenario(queryValue(sources.search)) ??
    parseDemoScenario(queryValue(hashQueryValue(sources.hash))) ??
    parseDemoScenario(sources.stored) ??
    "normal"
  );
}

interface ScenarioWindow {
  location?: { search?: string; hash?: string };
  localStorage?: Pick<Storage, "getItem">;
}

/** Lit l'environnement du navigateur. Un objet partiel (test, WebView sans
 *  location) retombe sur `normal`, jamais sur une exception. */
export function scenarioFromWindow(win: ScenarioWindow | null | undefined): DemoScenario {
  if (!win?.location) return "normal";
  let stored: string | null = null;
  try {
    stored = win.localStorage?.getItem(DEMO_SCENARIO_KEY) ?? null;
  } catch {
    // Stockage refusé : l'URL reste la source.
  }
  return resolveDemoScenario({
    search: win.location.search ?? "",
    hash: win.location.hash ?? "",
    stored,
  });
}
