// Pont factice pour Chromium (`bun run dev:web`) et Playwright. Tout est
// fictif. DÉVELOPPEMENT SEULEMENT : `client.ts` ne l'importe que dans une
// branche `import.meta.env.DEV`, donc le build de production ne l'embarque pas.
import {
  ADD_PHOTO_REPLY,
  CLEARED_MANUAL,
  DEMO_NOW,
  DEMO_QR,
  EXERCISES,
  FIXTURES as fixtures,
  HELP_ANSWER,
  HOMEWORK_REPLY,
  INITIAL_LESSONS,
  INITIAL_PREFS,
  INITIAL_REVISIONS as revisions,
  INITIAL_SETTINGS,
  LESSONS_LIMITS,
  LLM_CONTEXT,
  MANUAL_DEMO,
  MANUAL_SOURCE,
  NEWS_BODIES as newsBodies,
  PHOTO_REPLY,
  RECIPIENTS as recipients,
  SUBJECTS as subjects,
  TEACHER_ASK_FIRST,
  TEACHER_SOURCES,
  THREADS as threads,
  TIMETABLE_MONDAY,
  teacherAnswer,
} from "./mock-data";
import type {
  LessonNote,
  PairParams,
  PairResult,
  ResourceKey,
  ResourceParams,
  ResourceResult,
  SessionStatus,
  SettingsSnapshot,
  SubjectPref,
  TeacherThread,
  TextSizeChoice,
} from "./types";
import { BridgeCallError } from "./types";
import { DEMO_SLOW_MS, scenarioFromWindow, type DemoScenario } from "./mock-scenario";
import { parseTextSize } from "../lib/textScale";
import {
  AI_AGE_ATTESTATION_REQUIRED,
  AI_CONSENT_REQUIRED_MESSAGE,
  AI_CONSENT_VERSION,
  aiConsentGranted,
} from "../features/assistant/consent";

let settings: SettingsSnapshot = INITIAL_SETTINGS;

let textSize: TextSizeChoice = "SYSTEM";
let textZoom = 100;

const manualDisabled = new Set<string>();

let lessons: LessonNote[] = INITIAL_LESSONS;

let prefs: SubjectPref[] = INITIAL_PREFS;

/** Fil local de démonstration, rempli par les tours. */
let teacherThread: TeacherThread = { subject: "", messages: [] };

const sessions: SessionStatus = { state: "restored" };

/** Scénario forcé par un test ; `null` rend la main à l'URL/localStorage. */
let forcedScenario: DemoScenario | null = null;
/** Une session rouverte (démo ou appairage) lève le scénario `expired`. */
let sessionRecovered = false;

/** Force un scénario pour un test ; `null` restaure la résolution d'URL. */
export function setMockScenario(scenario: DemoScenario | null): void {
  forcedScenario = scenario;
  sessionRecovered = false;
}

/** Scénario effectif : override de test, puis query d'URL, puis localStorage. */
export function mockScenario(): DemoScenario {
  if (sessionRecovered) return "normal";
  if (forcedScenario) return forcedScenario;
  return scenarioFromWindow(typeof window === "undefined" ? null : window);
}

type ScenarioFailure = { message: string; cause: "offline" | "other" };

function scenarioFailure(scenario: DemoScenario): ScenarioFailure | null {
  if (scenario === "error") {
    return { message: "Lecture impossible (démo).", cause: "other" };
  }
  if (scenario === "offline") {
    return { message: "Hors-ligne : données de démonstration indisponibles.", cause: "offline" };
  }
  return null;
}

function expired(): never {
  throw new BridgeCallError("auth_required", "Session expirée (démo).");
}

/** Une ressource vide garde ses métadonnées mais perd ses éléments. */
function emptyResource(key: ResourceKey): unknown {
  if (key === "capabilities" || key === "profile") return fixtures[key];
  const body = fixtures[key];
  if (typeof body !== "object" || body === null) return body;
  if (!Array.isArray((body as { items?: unknown }).items)) return body;
  return { ...(body as Record<string, unknown>), items: [] };
}

function cachedMiss(): ResourceResult {
  return { payload: null, fetchedAt: 0, stale: false, partial: false, error: null };
}

/** Décalage en semaines entre `weekStart` et la semaine des fixtures. */
function timetableWeeks(query: string | undefined): number {
  const raw = query ? new URLSearchParams(query).get("weekStart") : null;
  if (!raw) return 0;
  const monday = Date.parse(`${raw}T00:00:00Z`);
  if (!Number.isFinite(monday)) return 0;
  return Math.round((monday - TIMETABLE_MONDAY) / (7 * 86_400_000));
}

/** Recale les cours de démonstration sur la semaine demandée (`weekStart`). */
function timetableFor(query: string | undefined): unknown {
  const weeks = timetableWeeks(query);
  const fixture = fixtures.timetable as { items: Array<Record<string, unknown>> };
  if (weeks === 0) return fixture;
  const delta = weeks * 7 * 86_400_000;
  return {
    ...fixture,
    items: fixture.items.map((item) => {
      const start = typeof item["start"] === "string" ? Date.parse(item["start"]) : NaN;
      const end = typeof item["end"] === "string" ? Date.parse(item["end"]) : NaN;
      if (!Number.isFinite(start) || !Number.isFinite(end)) return item;
      return {
        ...item,
        start: new Date(start + delta).toISOString(),
        end: new Date(end + delta).toISOString(),
      };
    }),
  };
}

function resource(key: ResourceKey, query?: string, scenario = mockScenario()): ResourceResult {
  if (scenario === "expired") expired();
  const failure = key === "capabilities" ? null : scenarioFailure(scenario);
  if (failure) {
    return {
      payload: null,
      fetchedAt: 0,
      stale: false,
      partial: false,
      error: failure.message,
      cause: failure.cause,
    };
  }
  const source = scenario === "empty" ? emptyResource(key) : fixtures[key];
  const body = key === "timetable" && scenario !== "empty" ? timetableFor(query) : source;
  const payload = JSON.stringify(body);
  return { payload, fetchedAt: DEMO_NOW, stale: false, partial: false, error: null };
}

/** En scénario, le cache est toujours absent : l'écran doit montrer l'état
 *  demandé (attente, vide, erreur) au lieu d'un payload de démonstration. */
function cachedResource(key: ResourceKey, query: string | undefined, scenario: DemoScenario): ResourceResult {
  if (scenario === "expired") expired();
  if (scenario !== "normal") return cachedMiss();
  return resource(key, query, scenario);
}

/** Lectures dont le scénario `slow` ralentit la réponse (jamais le cache). */
const SLOW_METHODS = new Set([
  "resources.load",
  "resources.sync",
  "messages.list",
  "messages.thread",
  "lessons.list",
  "revision.list",
  "profile.me",
]);

export async function mockCall<T>(method: string, params: unknown): Promise<T> {
  const p = (params ?? {}) as Record<string, unknown>;
  const scenario = mockScenario();
  if (scenario === "slow" && SLOW_METHODS.has(method)) {
    await new Promise((r) => setTimeout(r, DEMO_SLOW_MS));
  }
  await new Promise((r) => setTimeout(r, 40));
  const ok = <V>(value: V): Promise<V> => Promise.resolve(value as V);
  switch (method) {
    case "app.ready":
      // Développement seulement : la démo est disponible dans ce pont factice.
      return ok({ ok: true, demo: true }) as Promise<T>;
    case "app.version":
      return ok({
        version: "0.1.0",
        versionCode: 1,
        // Empreinte fictive complète : le pont réel rend celle du certificat
        // installé, ou `null` quand la signature est illisible.
        fingerprint:
          "3A:8B:12:CD:45:EF:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89",
        debug: true,
      }) as Promise<T>;
    case "app.theme":
      return ok({ theme: settings.theme }) as Promise<T>;
    case "app.setTheme":
      settings = { ...settings, theme: p["theme"] as SettingsSnapshot["theme"] };
      return ok({ ok: true }) as Promise<T>;
    case "app.textSize":
      return ok({ size: textSize, zoom: textZoom }) as Promise<T>;
    case "app.setTextSize":
      textSize = parseTextSize(p["size"]);
      textZoom = textSize === "SYSTEM" ? 100 : Number(textSize);
      return ok({ ok: true, size: textSize, zoom: textZoom }) as Promise<T>;
    case "app.backState":
      return ok({ ok: true }) as Promise<T>;
    case "session.status":
    case "session.restore":
      if (scenario === "offline") {
        return ok({ state: "offline", message: "Téléphone hors-ligne (démo)." }) as Promise<T>;
      }
      return ok(sessions) as Promise<T>;
    case "session.logout":
      sessions.state = "no_session";
      return ok({ ok: true }) as Promise<T>;
    case "privacy.deleteAll":
      sessions.state = "no_session";
      settings = {
        ...settings,
        llmConfigured: false,
        aiConsent: "none",
        aiConsentVersion: 0,
        aiAgeAttested: false,
        serverHost: "",
        accountCount: 0,
        manualUrl: "",
        manualConfigured: false,
        manualAuto: false,
        manualReady: false,
        manualSubjects: [],
        lessonSubjects: [],
      };
      return ok({ ok: true, failed: [] }) as Promise<T>;
    case "session.accounts":
      return ok({ count: settings.accountCount }) as Promise<T>;
    case "pairing.scanQr":
      return ok(DEMO_QR) as Promise<T>;
    case "pairing.pair": {
      const pair = p as unknown as PairParams;
      const result: PairResult = pair.handle && pair.pin
        ? { ok: true }
        : { ok: false, code: "bad_request", message: "PIN requis" };
      if (result.ok) {
        sessions.state = "restored";
        if (scenario === "expired") sessionRecovered = true;
      }
      return ok(result) as Promise<T>;
    }
    case "pairing.pairDemo": {
      // Le pont factice n'a pas d'établissement : la démo ouvre la session
      // factice.
      sessions.state = "restored";
      if (scenario === "expired") sessionRecovered = true;
      return ok({ ok: true }) as Promise<T>;
    }
    case "pairing.cancel":
      return ok({ ok: true }) as Promise<T>;
    case "resources.cached": {
      const params = p as unknown as ResourceParams;
      return ok(cachedResource(params.key, params.query, scenario)) as Promise<T>;
    }
    case "resources.load": {
      const params = p as unknown as ResourceParams;
      return ok(resource(params.key, params.query, scenario)) as Promise<T>;
    }
    case "resources.sync":
      return ok({ ...resource("grades", undefined, scenario), stale: false }) as Promise<T>;
    case "resources.invalidate":
      return ok({ ok: true }) as Promise<T>;
    case "capabilities.load":
    case "capabilities.refresh":
      return ok({ tabs: (fixtures.capabilities as { items: { tabs: string[] } }).items.tabs }) as Promise<T>;
    case "news.item":
      return ok({
        body: scenario === "empty" ? "" : newsBodies[String(p["id"])] ?? "",
      }) as Promise<T>;
    case "assignments.toggle": {
      const items = scenario === "empty"
        ? []
        : (fixtures.assignments as { items: Array<{ id: string; done: boolean }> }).items;
      const found = items.find((a) => a.id === p["id"]);
      if (found) found.done = Boolean(p["done"]);
      return ok({ ok: Boolean(found) }) as Promise<T>;
    }
    case "assignments.attachment":
      return ok({ ok: true }) as Promise<T>;
    case "messages.list": {
      if (scenario === "expired") expired();
      const failure = scenarioFailure(scenario);
      if (failure) {
        return ok({ payload: null, error: failure.message, cause: failure.cause }) as Promise<T>;
      }
      const discussions = fixtures.discussions as { items: unknown[] };
      return ok({
        payload: JSON.stringify(scenario === "empty" ? { ...discussions, items: [] } : discussions),
        fetchedAt: DEMO_NOW,
        stale: false,
      }) as Promise<T>;
    }
    case "messages.thread": {
      if (scenario === "expired") expired();
      const failure = scenarioFailure(scenario);
      if (failure) {
        return ok({ payload: null, error: failure.message }) as Promise<T>;
      }
      const all = (scenario === "empty" ? { items: [] } : threads[String(p["id"])] ?? { items: [] }) as {
        items: unknown[];
      };
      const before = typeof p["before"] === "number" ? p["before"] : all.items.length;
      const start = Math.max(0, Math.min(before, all.items.length) - 50);
      return ok({
        payload: JSON.stringify({
          items: all.items.slice(start, Math.max(0, Math.min(before, all.items.length))),
          total: all.items.length,
          start,
        }),
      }) as Promise<T>;
    }
    case "messages.enrich": {
      const ids = new Set(Array.isArray(p["ids"]) ? (p["ids"] as string[]) : []);
      const source = scenario === "empty"
        ? []
        : (fixtures.discussions as { items: Array<{ id: string; lastMessageAt?: string }> }).items;
      const items = source.filter((d) => ids.has(d.id));
      return ok({ payload: JSON.stringify({ discussions: items }) }) as Promise<T>;
    }
    case "messages.reply":
    case "messages.create":
    case "messages.setRead":
    case "messages.delete":
      return ok({ ok: true }) as Promise<T>;
    case "messages.recipients":
      return ok({
        payload: JSON.stringify(scenario === "empty" ? { ...recipients, items: [] } : recipients),
      }) as Promise<T>;
    case "settings.get":
      return ok(settings) as Promise<T>;
    case "settings.localNetwork":
      // Le pont de développement n'a pas de permission Android : rien à demander.
      return ok({ needed: false }) as Promise<T>;
    case "settings.saveServer":
      settings = { ...settings, serverHost: String(p["host"] ?? "") };
      return ok({ ok: true }) as Promise<T>;
    case "settings.saveManualUrl": {
      const url = String(p["url"] ?? "").trim();
      if (url === "") {
        settings = { ...settings, ...CLEARED_MANUAL };
        return ok({ ok: true, ready: false, auto: false }) as Promise<T>;
      }
      if (!/^https?:\/\/\S+$/i.test(url)) {
        return ok({ ok: false, message: "Adresse incomplète : le format attendu est https://…" }) as Promise<T>;
      }
      const auto = /\/manuels\/?$/i.test(url);
      settings = {
        ...settings,
        manualUrl: url,
        manualConfigured: true,
        manualAuto: auto,
        manualReady: !auto,
        manualLevel: MANUAL_DEMO.level,
        manualSpecialties: [...MANUAL_DEMO.specialties],
        manualPromptSeen: true,
      };
      return ok({
        ok: true,
        ready: !auto,
        auto,
        level: settings.manualLevel,
        specialties: settings.manualSpecialties,
      }) as Promise<T>;
    }
    case "settings.dismissManualPrompt":
      settings = { ...settings, manualPromptSeen: true };
      return ok({ ok: true }) as Promise<T>;
    case "settings.subjectPrefs":
      return ok({ prefs }) as Promise<T>;
    case "settings.saveSubject": {
      const pref = p as unknown as SubjectPref;
      prefs = [...prefs.filter((x) => x.subject !== pref.subject), pref];
      return ok({ ok: true, prefs }) as Promise<T>;
    }
    case "lessons.list": {
      const known = [...new Set([...Object.values(subjects), ...prefs.map((x) => x.subject), ...lessons.map((n) => n.subject)])];
      return ok({
        subjects: known.map((subject) => ({
          subject,
          manualEnabled: !manualDisabled.has(subject),
          manualAvailable: !manualDisabled.has(subject) && settings.manualConfigured,
          notes: lessons
            .filter((note) => note.subject === subject)
            .map((note) => ({ id: note.id, title: note.title, createdAt: note.createdAt, chars: note.text.length })),
        })),
        ...LESSONS_LIMITS,
      }) as Promise<T>;
    }
    case "lessons.load": {
      const note = lessons.find((item) => item.id === String(p["id"] ?? ""));
      return ok(note ? { ok: true, note } : { ok: false, message: "Cours introuvable." }) as Promise<T>;
    }
    case "lessons.save": {
      const id = String(p["id"] ?? "").trim();
      const subject = String(p["subject"] ?? "").trim();
      const title = String(p["title"] ?? "").trim();
      const text = String(p["text"] ?? "").trim();
      if (!subject || !title || !text || text.length > 4000 || title.length > 120) {
        return ok({ ok: false, message: "Cours invalide." }) as Promise<T>;
      }
      const existing = id ? lessons.find((item) => item.id === id) : null;
      if (id && !existing) return ok({ ok: false, message: "Cours introuvable." }) as Promise<T>;
      const note: LessonNote = {
        id: existing?.id ?? `l${lessons.length + 1}`,
        subject,
        title,
        text,
        createdAt: existing?.createdAt ?? new Date(DEMO_NOW).toISOString(),
      };
      lessons = existing ? lessons.map((item) => (item.id === note.id ? note : item)) : [note, ...lessons];
      settings = { ...settings, lessonSubjects: [...new Set(lessons.map((item) => item.subject))] };
      return ok({ ok: true }) as Promise<T>;
    }
    case "lessons.delete": {
      const id = String(p["id"] ?? "");
      if (!lessons.some((item) => item.id === id)) {
        return ok({ ok: false, message: "Cours introuvable." }) as Promise<T>;
      }
      lessons = lessons.filter((item) => item.id !== id);
      settings = { ...settings, lessonSubjects: [...new Set(lessons.map((item) => item.subject))] };
      return ok({ ok: true }) as Promise<T>;
    }
    case "lessons.setManual": {
      const subject = String(p["subject"] ?? "").trim();
      if (!subject) return ok({ ok: false, message: "Matière invalide." }) as Promise<T>;
      if (p["enabled"] === false) manualDisabled.add(subject);
      else manualDisabled.delete(subject);
      return ok({ ok: true, enabled: p["enabled"] !== false }) as Promise<T>;
    }
    case "lessons.addPhoto": {
      const subject = String(p["subject"] ?? "").trim();
      if (!subject) return ok({ ok: false, message: "Choisis une matière." }) as Promise<T>;
      return ok(ADD_PHOTO_REPLY) as Promise<T>;
    }
    case "data.export":
      return ok({
        ok: true,
        sections: [
          { name: "grades", count: 0, skipped: 0 },
          { name: "notes", count: lessons.length, skipped: 0 },
          { name: "revisionSheets", count: revisions.length, skipped: 0 },
          { name: "teacherChat", count: teacherThread.messages.length, skipped: 0 },
          { name: "manual", count: 0, skipped: 0 },
          { name: "subjectPrefs", count: prefs.length, skipped: 0 },
          { name: "newsReadState", count: 0, skipped: 0 },
        ],
        withheld: ["sessionToken", "llmKey", "serverUrl", "manualSourceUrl", "credentials"],
      }) as Promise<T>;
    case "diagnostics.preview":
      return ok({
        ok: true,
        fields: {
          format: "veryslopnynotes.diagnostic",
          schemaVersion: 1,
          generatedAt: "2026-11-04T09:00:00Z",
          appVersion: "0.1.0",
          androidVersion: "14",
          androidApi: 34,
          webViewVersion: "120.0.6099.230",
          errorCode: "none",
          resource: "none",
          classLevel: "Terminale",
          authState: "restored",
          withheld: [
            "payloads",
            "names",
            "urls",
            "credentials",
            "tokens",
            "qr",
            "pin",
            "schoolData",
            "logs",
          ],
        },
      }) as Promise<T>;
    case "diagnostics.share":
      return ok({ ok: true }) as Promise<T>;
    case "llm.status":
      return ok({ configured: settings.llmConfigured }) as Promise<T>;
    case "llm.setConsent": {
      const decision = String(p["decision"] ?? "");
      if (decision !== "granted" && decision !== "refused" && decision !== "withdrawn") {
        return ok({ ok: false, message: "Choix IA invalide." }) as Promise<T>;
      }
      const ageAttested = p["ageAttested"] === true;
      if (decision === "granted" && !ageAttested) {
        return ok({ ok: false, code: "attestation", message: AI_AGE_ATTESTATION_REQUIRED }) as Promise<T>;
      }
      settings = {
        ...settings,
        aiConsent: decision,
        aiConsentVersion: AI_CONSENT_VERSION,
        aiAgeAttested: decision === "granted" && ageAttested,
        llmConfigured: decision === "withdrawn" ? false : settings.llmConfigured,
      };
      if (decision === "withdrawn") teacherThread = { subject: "", messages: [] };
      return ok({
        ok: true,
        decision,
        version: AI_CONSENT_VERSION,
        ageAttested: settings.aiAgeAttested,
        keyCleared: true,
        chatCleared: true,
      }) as Promise<T>;
    }
    case "llm.saveKey":
      if (!aiConsentGranted(settings.aiConsent, settings.aiConsentVersion, settings.aiAgeAttested)) {
        return ok({
          ok: false,
          code: "consent",
          message: AI_CONSENT_REQUIRED_MESSAGE,
        }) as Promise<T>;
      }
      settings = { ...settings, llmConfigured: Boolean(p["key"]) };
      return ok({ ok: Boolean(p["key"]), message: p["key"] ? undefined : "clé vide" }) as Promise<T>;
    case "llm.forgetKey":
      settings = { ...settings, llmConfigured: false };
      return ok({ ok: true }) as Promise<T>;
    case "llm.askHomework":
      if (!aiConsentGranted(settings.aiConsent, settings.aiConsentVersion, settings.aiAgeAttested)) {
        return ok({ ok: false, code: "consent", message: AI_CONSENT_REQUIRED_MESSAGE }) as Promise<T>;
      }
      return ok(HOMEWORK_REPLY) as Promise<T>;
    case "llm.solvePhoto":
      if (!aiConsentGranted(settings.aiConsent, settings.aiConsentVersion, settings.aiAgeAttested)) {
        return ok({ ok: false, code: "consent", message: AI_CONSENT_REQUIRED_MESSAGE }) as Promise<T>;
      }
      return ok(PHOTO_REPLY) as Promise<T>;
    case "llm.generateRevision": {
      if (!aiConsentGranted(settings.aiConsent, settings.aiConsentVersion, settings.aiAgeAttested)) {
        return ok({ ok: false, code: "consent", message: AI_CONSENT_REQUIRED_MESSAGE }) as Promise<T>;
      }
      const id = String(p["assignmentId"] ?? "");
      const assignment = (
        fixtures.assignments as { items: Array<{ id: string; subject: string; title: string; dueDate: string }> }
      ).items.find((item) => item.id === id);
      if (!assignment) return ok({ ok: false, message: "Devoir introuvable." }) as Promise<T>;
      const sheetId = `rev-${assignment.id}`;
      if (!revisions.some((sheet) => (sheet as { id: string }).id === sheetId)) {
        revisions.unshift({
          id: sheetId,
          title: `Fiche révision — ${assignment.title}`,
          subject: assignment.subject,
          date: assignment.dueDate,
          sources: [assignment.id],
          body: `1. Relire la consigne : ${assignment.title}.\n2. Retenir les notions clés.\n3. S'entraîner sur un exercice.`,
        });
      }
      return ok({
        ok: true,
        context: LLM_CONTEXT,
        contextChars: 1380,
        contextOmitted: 0,
      }) as Promise<T>;
    }
    case "llm.teacherTurn": {
      if (!aiConsentGranted(settings.aiConsent, settings.aiConsentVersion, settings.aiAgeAttested)) {
        return ok({ ok: false, code: "consent", message: AI_CONSENT_REQUIRED_MESSAGE }) as Promise<T>;
      }
      const subject = String(p["subject"] ?? "").trim();
      const question = String(p["message"] ?? "").trim();
      const history = Array.isArray(p["history"]) ? p["history"] : [];
      const sources = TEACHER_SOURCES;
      return ok({
        ok: true,
        answer: subject && question ? teacherAnswer(question) : TEACHER_ASK_FIRST,
        sources: ["Cahier : Chapitre 1 — suites"],
        unsourced: false,
        context: sources,
        contextChars: sources.reduce((sum, source) => sum + source.chars, 0),
        contextOmitted: 0,
        historyCount: history.length,
        historyChars: history.reduce((sum, item) => {
          const text = typeof item === "object" && item !== null ? String((item as { text?: unknown }).text ?? "") : "";
          return sum + text.length;
        }, 0),
        summaryChars: 0,
      }) as Promise<T>;
    }
    case "teacher.load":
      return ok({ subject: teacherThread.subject, messages: teacherThread.messages }) as Promise<T>;
    case "teacher.save": {
      const subject = String(p["subject"] ?? "").trim();
      const messages = Array.isArray(p["messages"]) ? p["messages"] : [];
      teacherThread = { subject, messages: messages.slice(-40) as TeacherThread["messages"] };
      return ok({ ok: true, count: teacherThread.messages.length }) as Promise<T>;
    }
    case "teacher.delete":
      teacherThread = { subject: "", messages: [] };
      return ok({ ok: true }) as Promise<T>;
    case "exercises.propose": {
      const subject = String(p["subject"] ?? "").trim();
      const hint = String(p["hint"] ?? "").trim();
      const exercises = EXERCISES.filter(
        (item) => hint === "" || `${item.number} ${item.statement}`.toLowerCase().includes(hint.toLowerCase()),
      );
      return ok({
        ok: true,
        exercises: subject ? exercises : [],
        manual: Boolean(subject),
        manualReady: Boolean(subject),
        manualTitle: subject ? "Mathématiques 1re" : "",
        manualPage: 84,
        ...(subject && exercises.length === 0
          ? { message: `Aucun exercice ne correspond à « ${hint} ».`, actions: ["add_course"] }
          : {}),
      }) as Promise<T>;
    }
    case "exercises.help": {
      if (!aiConsentGranted(settings.aiConsent, settings.aiConsentVersion, settings.aiAgeAttested)) {
        return ok({ ok: false, code: "consent", message: AI_CONSENT_REQUIRED_MESSAGE }) as Promise<T>;
      }
      const subject = String(p["subject"] ?? "").trim();
      const number = String(p["number"] ?? "").trim();
      const mode = String(p["mode"] ?? "hint");
      const answer = (HELP_ANSWER[mode] ?? HELP_ANSWER["hint"]!)(number);
      return ok({
        ok: true,
        answer: subject ? answer : "Choisis une matière.",
        sources: ["Manuel : Mathématiques 1re"],
        unsourced: false,
        mode,
        context: [MANUAL_SOURCE],
        contextChars: 1200,
        contextOmitted: 0,
      }) as Promise<T>;
    }
    case "revision.list":
      return ok({ sheets: revisions }) as Promise<T>;
    case "revision.load":
      return ok({ sheet: revisions.find((s) => (s as { id: string }).id === p["id"]) ?? null }) as Promise<T>;
    case "revision.exportPdf":
      return ok({ ok: true }) as Promise<T>;
    case "profile.me": {
      if (scenario === "expired") expired();
      const failure = scenarioFailure(scenario);
      if (failure) throw new BridgeCallError("unavailable", failure.message);
      return ok({ payload: JSON.stringify({ user: (fixtures.profile as { items: unknown }).items }) }) as Promise<T>;
    }
    case "profile.photo":
      return ok({ dataUrl: null }) as Promise<T>;
    case "bridge.cancel":
      // Rien à faire côté factice : l'appel est déjà lâché.
      return ok({ ok: true }) as Promise<T>;
    default:
      return Promise.reject(new Error(`méthode factice inconnue: ${method}`));
  }
}
