import { useParisTz } from "./setup";

import { afterEach, describe, expect, test } from "bun:test";
import { mockCall, setMockScenario } from "../../web/src/bridge/mock";
import { DEMO_NOW } from "../../web/src/bridge/mock-data";
import { DEMO_SLOW_MS } from "../../web/src/bridge/mock-scenario";
import { BridgeCallError, type ResourceResult, type SessionStatus } from "../../web/src/bridge/types";
import { parseAssignmentsPayload } from "../../web/src/features/tasks/assignments";
import { parseNewsPayload } from "../../web/src/features/news/news";
import { parseCanteenPayload } from "../../web/src/features/canteen/canteen";
import { parseAlertsPayload } from "../../web/src/features/alerts/alerts";
import { parseAttendance } from "../../web/src/features/attendance/model";
import { parseDiscussions } from "../../web/src/features/messages/model";
import { parseGradesPayload } from "../../web/src/features/grades/model";
import { parseTimetable } from "../../web/src/features/home/parse";

useParisTz();

const RESSOURCES = ["grades", "assignments", "timetable", "news", "attendance", "canteen", "alerts", "discussions"] as const;

async function load(key: string): Promise<ResourceResult> {
  return mockCall<ResourceResult>("resources.load", { key });
}

function items(result: ResourceResult): unknown[] {
  expect(result.error).toBeNull();
  expect(result.payload).not.toBeNull();
  return (JSON.parse(result.payload ?? "{}") as { items?: unknown[] }).items ?? [];
}

afterEach(() => {
  setMockScenario(null);
});

describe("scénarios de démonstration déterministes", () => {
  test("deux lectures rendent le même payload et le même horodatage", async () => {
    const premier = await load("grades");
    const second = await load("grades");
    expect(second).toEqual(premier);
    expect(premier.fetchedAt).toBe(DEMO_NOW);
    expect(new Date(premier.fetchedAt).toISOString()).toBe("2026-10-19T07:45:00.000Z");
  });

  test("empty vide les ressources sans casser la navigation", async () => {
    setMockScenario("empty");
    for (const key of RESSOURCES) {
      expect(items(await load(key))).toEqual([]);
    }
    // Les vrais parseurs d'écran acceptent ce vide : aucune erreur de forme.
    expect(parseGradesPayload((await load("grades")).payload).grades).toEqual([]);
    expect(parseAssignmentsPayload((await load("assignments")).payload).items).toEqual([]);
    expect(parseTimetable((await load("timetable")).payload)).toEqual([]);
    expect(parseNewsPayload((await load("news")).payload)).toEqual([]);
    expect(parseAttendance((await load("attendance")).payload).absences).toEqual([]);
    expect(parseCanteenPayload((await load("canteen")).payload).days).toEqual([]);
    expect(parseAlertsPayload((await load("alerts")).payload)).toEqual([]);
    expect(parseDiscussions((await load("discussions")).payload)).toEqual([]);

    const capabilities = await load("capabilities");
    const onglets = (JSON.parse(capabilities.payload ?? "{}") as { items?: { tabs?: string[] } }).items?.tabs ?? [];
    expect(onglets.length).toBeGreaterThan(0);
    const messages = await mockCall<{ payload: string | null }>("messages.list", {});
    expect((JSON.parse(messages.payload ?? "{}") as { items?: unknown[] }).items).toEqual([]);
  });

  test("error et offline sont des états distincts, jamais un vide silencieux", async () => {
    setMockScenario("error");
    const error = await load("grades");
    expect(error.payload).toBeNull();
    expect(error.error).toContain("(démo)");
    expect(error.cause).toBe("other");
    const capabilities = await load("capabilities");
    const onglets = (JSON.parse(capabilities.payload ?? "{}") as { items?: { tabs?: string[] } }).items?.tabs ?? [];
    expect(onglets.length).toBeGreaterThan(0);

    setMockScenario("offline");
    const offline = await load("grades");
    expect(offline.payload).toBeNull();
    expect(offline.error).toContain("Hors-ligne");
    expect(offline.cause).toBe("offline");
    const session = await mockCall<SessionStatus>("session.restore", {});
    expect(session.state).toBe("offline");
  });

  test("slow retarde la lecture sans changer la donnée", async () => {
    setMockScenario("slow");
    const cache = await mockCall<ResourceResult>("resources.cached", { key: "grades" });
    expect(cache.payload).toBeNull();
    const debut = performance.now();
    const result = await load("grades");
    const ecoule = performance.now() - debut;
    expect(ecoule).toBeGreaterThanOrEqual(DEMO_SLOW_MS - 50);
    expect(result.fetchedAt).toBe(DEMO_NOW);
    expect(items(result).length).toBeGreaterThan(0);
  });

  test("expired simule un 401 puis la reconnexion démo le lève", async () => {
    setMockScenario("expired");
    const session = await mockCall<SessionStatus>("session.restore", {});
    expect(session.state).toBe("restored");
    let erreur: unknown = null;
    try {
      await load("grades");
    } catch (e) {
      erreur = e;
    }
    expect(erreur).toBeInstanceOf(BridgeCallError);
    expect((erreur as BridgeCallError).code).toBe("auth_required");

    await mockCall("pairing.pairDemo", {});
    expect(items(await load("grades")).length).toBeGreaterThan(0);
  });

  test("forcer un scénario puis revenir à normal restaure les données", async () => {
    setMockScenario("empty");
    expect(items(await load("assignments"))).toEqual([]);
    setMockScenario(null);
    expect(items(await load("assignments")).length).toBeGreaterThan(0);
  });
});
