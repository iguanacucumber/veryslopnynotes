import { describe, expect, test } from "bun:test";
import {
  DEMO_NOW,
  FIXTURES,
  INITIAL_LESSONS,
  TIMETABLE_MONDAY,
} from "../../web/src/bridge/mock-data";
import {
  DEMO_SCENARIOS,
  DEMO_SCENARIO_KEY,
  DEMO_SLOW_MS,
  parseDemoScenario,
  resolveDemoScenario,
  scenarioFromWindow,
} from "../../web/src/bridge/mock-scenario";

/** Toutes les chaînes ISO d'une fixture, à toute profondeur. */
function datesIso(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    if (value.includes("T") && (value.startsWith("20") || value.startsWith("1970-01-01T"))) {
      out.push(value);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) datesIso(item, out);
  } else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) datesIso(item, out);
  }
  return out;
}

describe("scénarios du pont factice", () => {
  test("les états utiles sont tous exposés", () => {
    expect(DEMO_SCENARIOS).toEqual(["normal", "empty", "error", "offline", "slow", "expired"]);
    expect(DEMO_SLOW_MS).toBeGreaterThan(0);
    expect(DEMO_SCENARIO_KEY).toBe("vsn:demo:scenario");
  });

  test("la query prime sur le hash et sur localStorage", () => {
    expect(
      resolveDemoScenario({
        search: "?demo=error",
        hash: "#/grades?demo=offline",
        stored: "empty",
      }),
    ).toBe("error");
    expect(
      resolveDemoScenario({
        hash: "#/grades?demo=offline",
        stored: "empty",
      }),
    ).toBe("offline");
    expect(resolveDemoScenario({ stored: "empty" })).toBe("empty");
  });

  test("une valeur inconnue est ignorée, jamais un écran cassé", () => {
    expect(parseDemoScenario(" EMPTY ")).toBe("empty");
    expect(parseDemoScenario("inconnu")).toBeNull();
    expect(resolveDemoScenario({ search: "?demo=inconnu", stored: "slow" })).toBe("slow");
    expect(resolveDemoScenario({ search: "?demo=", hash: "#/", stored: " " })).toBe("normal");
  });

  test("le navigateur résout la query, le hash puis localStorage", () => {
    expect(
      scenarioFromWindow({
        location: { search: "?demo=offline", hash: "#/" },
        localStorage: { getItem: () => "empty" },
      }),
    ).toBe("offline");
    expect(
      scenarioFromWindow({
        location: { search: "", hash: "#/grades?demo=slow" },
        localStorage: { getItem: () => "empty" },
      }),
    ).toBe("slow");
    expect(
      scenarioFromWindow({
        location: { search: "", hash: "#/" },
        localStorage: { getItem: () => "expired" },
      }),
    ).toBe("expired");
    expect(scenarioFromWindow(null)).toBe("normal");
    expect(
      scenarioFromWindow({
        location: { search: "", hash: "" },
        localStorage: {
          getItem: () => {
            throw new Error("stockage refusé");
          },
        },
      }),
    ).toBe("normal");
  });

  test("la date de démonstration est figée, pas celle du jour", () => {
    expect(new Date(DEMO_NOW).toISOString()).toBe("2026-10-19T07:45:00.000Z");
    expect(TIMETABLE_MONDAY).toBe(Date.UTC(2026, 9, 19));
  });

  test("aucune fixture ne porte une date calculée à l'exécution", () => {
    const dates = [...datesIso(FIXTURES), ...datesIso(INITIAL_LESSONS)];
    expect(dates.length).toBeGreaterThan(0);
    for (const date of dates) {
      expect(Number.isFinite(Date.parse(date))).toBe(true);
      // 1970 est l'horodatage sentinelle de capabilities : figé lui aussi.
      expect(date.startsWith("2026-10-") || date.startsWith("1970-01-01")).toBe(true);
    }
  });
});
