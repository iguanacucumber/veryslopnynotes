import {
  BRIDGE_TIMEOUTS,
  BridgeCallError,
  DEFAULT_TIMEOUT_MS,
  MAX_PARALLEL_READS,
  isBridgeErrorCode,
  resourceTimeoutMs,
  type AiConsentResult,
  type AiContextSourceMeta,
  type AppVersion,
  type BridgeError,
  type BridgeMethod,
  type DataExportResult,
  type DeleteAllResult,
  type DiagnosticPreviewResult,
  type DiagnosticShareResult,
  type ExerciseHelpParams,
  type ExerciseProposal,
  type ExerciseProposeParams,
  type LessonLoadResult,
  type LessonPhotoResult,
  type LessonsSnapshot,
  type LessonSaveResult,
  type LocalNetworkStatus,
  type ManualSaveResult,
  type SessionStatus,
  type SettingsSnapshot,
  type PairParams,
  type PairResult,
  type ResourceParams,
  type ResourceResult,
  type ScannedQr,
  type SubjectPref,
  type SubjectSaveResult,
  type TeacherSaveResult,
  type TeacherThread,
  type TeacherTurnParams,
  type TeacherTurnResult,
  type TextSizeChoice,
  type TextSizeState,
} from "./types";

/** Surface exposée au JS : UNE seule méthode (miroir de `VsnBridge`). */
interface VsnNative {
  call(requestId: string, method: string, paramsJson: string): void;
}

/** Étape réelle du pipeline natif, poussée pendant un appel long. */
export type BridgeProgress = {
  phase: string;
  sources?: number;
  chars?: number;
};

declare global {
  interface Window {
    VSN?: VsnNative;
    __vsnResolve?: (requestId: string, resultJson: string) => void;
    __vsnReject?: (requestId: string, errorJson: string) => void;
    __vsnProgress?: (requestId: string, progressJson: string) => void;
  }
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: number;
};

const pending = new Map<string, Pending>();
const progressHandlers = new Map<string, (progress: BridgeProgress) => void>();
let sequence = 0;

/**
 * Jeton de DOCUMENT : un rechargement (`location.reload()`, écran de secours)
 * crée une page neuve dans la MÊME WebView, donc le pont natif survit. Sans
 * jeton, les identifiants repartaient à `r1` : une réponse encore en vol de
 * l'ancienne page réglait un appel de la nouvelle (mauvais résultat, I25).
 * Le natif traite l'identifiant comme opaque ; la forme reste dans son
 * alphabet (`[A-Za-z0-9_-]`, 64 caractères).
 */
const documentTag = randomTag();

function randomTag(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Identifiant unique pour TOUTE la vie du document (appel comme abandon). */
function nextRequestId(prefix: "r" | "c"): string {
  return `${prefix}${documentTag}${++sequence}`;
}

function installCallbacks(): void {
  if (!window.__vsnProgress) {
    window.__vsnProgress = (requestId, progressJson) => {
      const handler = progressHandlers.get(requestId);
      if (!handler) return;
      try {
        const parsed = JSON.parse(progressJson) as Partial<BridgeProgress>;
        if (typeof parsed.phase !== "string" || !parsed.phase.trim()) return;
        handler({
          phase: parsed.phase.slice(0, 32),
          sources:
            typeof parsed.sources === "number" && Number.isFinite(parsed.sources) && parsed.sources >= 0
              ? Math.trunc(parsed.sources)
              : undefined,
          chars:
            typeof parsed.chars === "number" && Number.isFinite(parsed.chars) && parsed.chars >= 0
              ? Math.trunc(parsed.chars)
              : undefined,
        });
      } catch {
        // Une étape illisible n'interrompt pas l'appel en cours.
      }
    };
  }
  if (window.__vsnResolve) return;
  window.__vsnResolve = (requestId, resultJson) => {
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    progressHandlers.delete(requestId);
    window.clearTimeout(entry.timer);
    try {
      entry.resolve(JSON.parse(resultJson) as unknown);
    } catch {
      entry.reject(new BridgeCallError("unknown", "réponse native illisible"));
    }
  };
  window.__vsnReject = (requestId, errorJson) => {
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    progressHandlers.delete(requestId);
    window.clearTimeout(entry.timer);
    let error: BridgeError = { code: "unknown", message: "erreur native" };
    try {
      const parsed: unknown = JSON.parse(errorJson);
      if (typeof parsed === "object" && parsed !== null) {
        const r = parsed as Record<string, unknown>;
        // Le code connu est conservé même si la phrase manque : l'UI traite
        // `auth_required` et `unavailable` différemment.
        const code = isBridgeErrorCode(r["code"]) ? r["code"] : "unknown";
        const message = typeof r["message"] === "string" ? r["message"].trim().slice(0, 200) : "";
        error = { code, message: message || "erreur native" };
      }
    } catch {
      // garde le repli
    }
    entry.reject(new BridgeCallError(error.code, error.message));
  };
}

function isNative(): boolean {
  return typeof window.VSN?.call === "function";
}

/** Pont factice en développement SEULEMENT : hors DEV, la branche est morte
 *  et un pont absent échoue bruyamment, jamais de fausse école. */
async function devCall<T>(method: string, params: unknown): Promise<T> {
  if (import.meta.env.DEV) {
    const { mockCall } = await import("./mock");
    return mockCall<T>(method, params);
  }
  throw new BridgeCallError("unavailable", "pont natif indisponible");
}

/** Prévient le natif qu'un appel est lâché. Best-effort, sans promesse : une
 *  promesse oubliée deviendrait un rejet non géré. */
function abort(requestId: string): void {
  try {
    window.VSN!.call(nextRequestId("c"), "bridge.cancel", JSON.stringify({ requestId }));
  } catch {
    // Pont mort : il n'y a plus de réponse à attendre.
  }
}

/** Nombre d'appels en attente — sonde de test (fuite mémoire). */
export function pendingCount(): number {
  return pending.size;
}

/** Méthodes qui partent vers l'établissement : le natif les sérialise, le JS
 *  aussi (sinon la N-ième expire avant son tour). Liste fermée : une lecture
 *  oubliée ici ramène le bug. */
const READ_METHODS = new Set<BridgeMethod>(["resources.load", "resources.sync"]);

/** `MAX_PARALLEL_READS` en vol au plus. Le minuteur JS part au DÉPART DANS LA
 *  FILE, pas à l'appel ; un rejet ne brise pas la file. */
let readSlots = MAX_PARALLEL_READS;

interface ReadWaiter {
  /** Emplacement reçu : la suite vérifie le signal avant de partir. */
  give: () => void;
  /** Abandon avant l'emplacement : sort de la file sans en consommer. */
  drop: () => void;
}

const readWaiters: ReadWaiter[] = [];

/** Prend un emplacement s'il y en a un libre (synchrone : le départ est immédiat). */
function tryTakeReadSlot(): boolean {
  if (readSlots <= 0) return false;
  readSlots -= 1;
  return true;
}

/** Attend un emplacement (départ différé : le timer part alors). Un abandon
 *  retire l'attente au lieu de la laisser consommer un emplacement. */
function waitReadSlot(signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise<void>((resolve) => readWaiters.push({ give: resolve, drop: () => {} }));
  }
  return new Promise<void>((resolve, reject) => {
    const waiter: ReadWaiter = {
      give: () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      drop: () => {
        const index = readWaiters.indexOf(waiter);
        if (index !== -1) readWaiters.splice(index, 1);
      },
    };
    const onAbort = () => {
      waiter.drop();
      reject(signal.reason ?? new DOMException("lecture abandonnée", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    readWaiters.push(waiter);
  });
}

/** Rend un emplacement. */
function releaseReadSlot(): void {
  const next = readWaiters.shift();
  if (next) next.give();
  else readSlots += 1;
}

async function inReadLane<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw signal.reason ?? new DOMException("lecture abandonnée", "AbortError");
  if (!tryTakeReadSlot()) {
    await waitReadSlot(signal);
    // Abandon entre la remise de l'emplacement et le départ : l'emplacement
    // est rendu, la lecture native ne part pas.
    if (signal?.aborted) {
      releaseReadSlot();
      throw signal.reason ?? new DOMException("lecture abandonnée", "AbortError");
    }
  }
  return run().finally(releaseReadSlot);
}

function callNative<T>(
  method: BridgeMethod,
  params: unknown,
  timeoutMs?: number,
  onProgress?: (progress: BridgeProgress) => void,
): Promise<T> {
  installCallbacks();
  const requestId = nextRequestId("r");
  // Toujours plus que le plafond natif, sinon la réponse native est perdue.
  const budget = timeoutMs ?? BRIDGE_TIMEOUTS[method] ?? DEFAULT_TIMEOUT_MS;
  if (onProgress) progressHandlers.set(requestId, onProgress);
  return new Promise<T>((resolve, reject) => {
    // 0 = pas de timeout : le scan QR reste ouvert tant que l'utilisateur
    // cadre le code.
    const timer =
      budget > 0
        ? window.setTimeout(() => {
            // Libère `pending` (la réponse tardive sera ignorée) et prévient
            // le natif.
            pending.delete(requestId);
            progressHandlers.delete(requestId);
            abort(requestId);
            reject(new BridgeCallError("unavailable", "le téléphone n'a pas répondu"));
          }, budget)
        : 0;
    pending.set(requestId, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
    });
    try {
      window.VSN!.call(requestId, method, JSON.stringify(params));
    } catch {
      pending.delete(requestId);
      progressHandlers.delete(requestId);
      window.clearTimeout(timer);
      reject(new BridgeCallError("unknown", "pont natif indisponible"));
    }
  });
}

/** Appel unique vers Kotlin. En dev, le pont factice répond ; en production
 *  un pont absent est un ÉCHEC, jamais des données fictives.
 *
 *  `signal` n'abandonne qu'une lecture encore EN FILE ; une lecture déjà
 *  partie va au bout et rend son résultat (elle remplit le cache). */
export function call<T>(
  method: BridgeMethod,
  params: unknown = {},
  timeoutMs?: number,
  signal?: AbortSignal,
  onProgress?: (progress: BridgeProgress) => void,
): Promise<T> {
  if (!isNative()) return devCall<T>(method, params);
  // Une seule lecture en vol : le délai natif ne couvre pas l'attente en file.
  if (READ_METHODS.has(method)) {
    return inReadLane(() => callNative<T>(method, params, timeoutMs, onProgress), signal);
  }
  return callNative<T>(method, params, timeoutMs, onProgress);
}

export const bridge = {
  ready: () => call<{ ok: true; demo: boolean }>("app.ready"),
  version: () => call<AppVersion>("app.version"),
  theme: () => call<{ theme: SettingsSnapshot["theme"] }>("app.theme"),
  setTheme: (theme: SettingsSnapshot["theme"]) => call<{ ok: true }>("app.setTheme", { theme }),
  textSize: () => call<TextSizeState>("app.textSize"),
  setTextSize: (size: TextSizeChoice) => call<TextSizeState & { ok: true }>("app.setTextSize", { size }),
  backState: (available: boolean) => call<{ ok: true }>("app.backState", { available }),
  sessionStatus: () => call<SessionStatus>("session.status"),
  restore: () => call<SessionStatus>("session.restore"),
  logout: () => call<{ ok: true }>("session.logout"),
  deleteAllData: () => call<DeleteAllResult>("privacy.deleteAll"),
  accounts: () => call<{ count: number }>("session.accounts"),
  scanQr: () => call<{ qr: ScannedQr | null; cancelled: boolean }>("pairing.scanQr", {}, 0),
  pair: (params: PairParams) => call<PairResult>("pairing.pair", params),
  // Démo : ni QR ni PIN, même contrat que `pair`.
  pairDemo: () => call<PairResult>("pairing.pairDemo"),
  cancelPairing: () => call<{ ok: true }>("pairing.cancel"),
  // Cache indexé par (ressource, requête) : l'entrée servie est celle de la
  // requête AFFICHÉE.
  cached: (key: ResourceParams["key"], query = "") => call<ResourceResult>("resources.cached", { key, query }),
  load: (params: ResourceParams, signal?: AbortSignal) =>
    call<ResourceResult>("resources.load", params, resourceTimeoutMs(params.key), signal),
  invalidate: (key: ResourceParams["key"]) => call<{ ok: true }>("resources.invalidate", { key }),
  sync: () => call<ResourceResult>("resources.sync"),
  capabilities: () => call<{ tabs: string[] }>("capabilities.load"),
  refreshCapabilities: () => call<{ tabs: string[] }>("capabilities.refresh"),
  // Corps d'une actualité chargé À LA DEMANDE (au dépliage).
  newsItem: (id: string) => call<{ body: string }>("news.item", { id }),
  toggleAssignment: (id: string, done: boolean, weekStart: string) =>
    call<{ ok: boolean; error?: string }>("assignments.toggle", { id, done, weekStart }),
  openAttachment: (homeworkId: string, attachmentId: string, weekStart: string) =>
    call<{ ok: boolean; error?: string }>("assignments.attachment", { homeworkId, attachmentId, weekStart }),
  messages: () =>
    call<{
      payload: string | null;
      error?: string;
      fetchedAt?: number;
      stale?: boolean;
      cause?: "network" | "offline" | "other";
    }>("messages.list"),
  thread: (id: string, before?: number) =>
    call<{ payload: string | null; error?: string }>(
      "messages.thread",
      before === undefined ? { id } : { id, before },
    ),
  enrich: (ids: string[]) => call<{ payload: string | null; error?: string }>("messages.enrich", { ids }),
  reply: (id: string, body: string) => call<{ ok: boolean; error?: string }>("messages.reply", { id, body }),
  createMessage: (recipients: string[], subject: string, body: string) =>
    call<{ ok: boolean; error?: string }>("messages.create", { recipients, subject, body }),
  setRead: (id: string, read: boolean) => call<{ ok: boolean; error?: string }>("messages.setRead", { id, read }),
  deleteMessage: (id: string) => call<{ ok: boolean; error?: string }>("messages.delete", { id }),
  recipients: () => call<{ payload: string | null; error?: string }>("messages.recipients"),
  settings: () => call<SettingsSnapshot>("settings.get"),
  // Android 17 : `needed` précède la rationale, l'écriture n'est pas faite ici.
  localNetwork: (host: string) => call<LocalNetworkStatus>("settings.localNetwork", { host }),
  saveServer: (host: string) => call<{ ok: boolean; message?: string }>("settings.saveServer", { host }),
  saveManualUrl: (url: string) => call<ManualSaveResult>("settings.saveManualUrl", { url }),
  dismissManualPrompt: () => call<{ ok: boolean }>("settings.dismissManualPrompt"),
  subjectPrefs: () => call<{ prefs: SubjectPref[] }>("settings.subjectPrefs"),
  saveSubject: (pref: SubjectPref) => call<SubjectSaveResult>("settings.saveSubject", pref),
  lessons: () => call<LessonsSnapshot>("lessons.list"),
  lesson: (id: string) => call<LessonLoadResult>("lessons.load", { id }),
  saveLesson: (lesson: { id?: string; subject: string; title: string; text: string }) =>
    call<LessonSaveResult>("lessons.save", lesson),
  deleteLesson: (id: string) => call<LessonSaveResult>("lessons.delete", { id }),
  setLessonManual: (subject: string, enabled: boolean) =>
    call<LessonSaveResult>("lessons.setManual", { subject, enabled }),
  addLessonPhoto: (subject: string, source: "camera" | "gallery") =>
    call<LessonPhotoResult>("lessons.addPhoto", { subject, source }, BRIDGE_TIMEOUTS["lessons.addPhoto"]),
  exportData: (newsReadIds: string[] = []) =>
    call<DataExportResult>("data.export", { newsReadIds }),
  previewDiagnostic: () => call<DiagnosticPreviewResult>("diagnostics.preview"),
  shareDiagnostic: () => call<DiagnosticShareResult>("diagnostics.share"),

  llmStatus: () => call<{ configured: boolean }>("llm.status"),
  setAiConsent: (decision: "granted" | "refused" | "withdrawn", ageAttested = false) =>
    call<AiConsentResult>("llm.setConsent", { decision, ageAttested }),
  saveLlmKey: (key: string) => call<{ ok: boolean; message?: string }>("llm.saveKey", { key }),
  forgetLlmKey: () => call<{ ok: boolean; message?: string }>("llm.forgetKey"),
  askHomework: (
    assignmentId: string,
    weekStart: string,
    proceedAnyway = false,
    question?: string,
    onProgress?: (progress: BridgeProgress) => void,
  ) =>
    call<{
      ok: boolean;
      answer?: string;
      steps?: string[];
      sources?: string[];
      unsourced?: boolean;
      refused?: boolean;
      message?: string;
      refusal?: string;
      actions?: string[];
      context?: AiContextSourceMeta[];
      contextChars?: number;
      contextOmitted?: number;
    }>(
      "llm.askHomework",
      {
        assignmentId,
        weekStart,
        proceedAnyway,
        ...(question && question.trim() ? { question: question.trim() } : {}),
      },
      undefined,
      undefined,
      onProgress,
    ),
  solveHomeworkPhoto: (
    assignmentId: string,
    weekStart: string,
    source: "camera" | "gallery",
    onProgress?: (progress: BridgeProgress) => void,
  ) =>
    call<{
      ok: boolean;
      answer?: string;
      steps?: string[];
      sources?: string[];
      refused?: boolean;
      cancelled?: boolean;
      message?: string;
      refusal?: string;
      actions?: string[];
      context?: AiContextSourceMeta[];
      contextChars?: number;
      contextOmitted?: number;
      /** Nombre de photos réellement lues (1 à 3). */
      photos?: number;
    }>("llm.solvePhoto", { assignmentId, weekStart, source }, BRIDGE_TIMEOUTS["llm.solvePhoto"], undefined, onProgress),
  generateRevision: (assignmentId: string, weekStart: string) =>
    call<{
      ok: boolean;
      refused?: boolean;
      message?: string;
      refusal?: string;
      actions?: string[];
      context?: AiContextSourceMeta[];
      contextChars?: number;
      contextOmitted?: number;
    }>("llm.generateRevision", { assignmentId, weekStart }),
  /** Professeur IA contextualisé : un tour borné, sources citées. */
  teacherTurn: (params: TeacherTurnParams) =>
    call<TeacherTurnResult>("llm.teacherTurn", params),
  teacherThread: () => call<TeacherThread>("teacher.load"),
  saveTeacherThread: (thread: TeacherThread) =>
    call<TeacherSaveResult>("teacher.save", thread),
  deleteTeacherThread: () => call<TeacherSaveResult>("teacher.delete"),
  /** Exercices du manuel : proposition locale, sans appel payant. */
  proposeExercises: (params: ExerciseProposeParams) =>
    call<ExerciseProposal>("exercises.propose", params),
  /** Aide progressive sur un exercice ; `photoSource` capture la réponse. */
  helpExercise: (params: ExerciseHelpParams) =>
    call<TeacherTurnResult>("exercises.help", params, BRIDGE_TIMEOUTS["exercises.help"]),
  revisions: () => call<{ sheets: unknown[] }>("revision.list"),
  revision: (id: string) => call<{ sheet: unknown | null }>("revision.load", { id }),
  exportRevision: (id: string) => call<{ ok: boolean; message?: string }>("revision.exportPdf", { id }),
  me: () => call<{ payload: string | null; error?: string }>("profile.me"),
  photo: () => call<{ dataUrl: string | null }>("profile.photo"),
};
