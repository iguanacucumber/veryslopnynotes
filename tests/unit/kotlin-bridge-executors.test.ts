// Le pont ne sature plus : un appel court répond pendant cinq appels longs, et
// les opérations LLM ont leur PROPRE file bornée. VRAI Kotlin compilé.
// Outillage absent = SKIP BRUYANT.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parityToolchain, ROOT, type ParityLink } from "./fixtures/kotlin-harness";

const DRIVER = join(ROOT, "agents", "runtime", "kotlin-parity", "BridgeExecutorsMain.kt");

const skip = parityToolchain.skipReason !== null;

let link: ParityLink | null = null;
if (!skip) {
  link = await parityToolchain.openParityLink(DRIVER);
}

interface ShortResult {
  delayMs: number;
  thread: string;
  daemon: boolean;
  timedOut: boolean;
}

interface Stats {
  started: number;
  callsMax: number;
  llmMax: number;
  threads: string[];
}

async function ask(op: unknown): Promise<string> {
  return link!.ask(op);
}

async function newExecutors(): Promise<number> {
  return (JSON.parse(await ask({ op: "execNew" })) as { qid: number }).qid;
}

/** Attend que `want` travaux lents soient DÉMARRÉS (ils restent bloqués). */
async function waitStarted(qid: number, want: number, timeoutMs = 8000): Promise<number> {
  const r = JSON.parse(await ask({ op: "execWaitStarted", qid, want, timeoutMs })) as {
    started: number;
    timedOut: boolean;
  };
  expect(r.timedOut).toBe(false);
  return r.started;
}

/** Soumet un appel court et attend son DÉBUT d'exécution. */
async function shortCall(qid: number, method = "app.backState"): Promise<ShortResult> {
  await ask({ op: "execShort", qid, method });
  return JSON.parse(await ask({ op: "execWaitShort", qid, timeoutMs: 8000 })) as ShortResult;
}

async function stats(qid: number): Promise<Stats> {
  return JSON.parse(await ask({ op: "execStats", qid })) as Stats;
}

describe("exécuteurs du pont (#393)", () => {
  test.skipIf(skip)("cinq appels longs en vol n'immobilisent pas un appel court", async () => {
    const qid = await newExecutors();
    try {
      // Cinq lectures longues, toutes DÉMARRÉES et bloquées.
      await ask({ op: "execSlow", qid, count: 5, method: "resources.load" });
      expect(await waitStarted(qid, 5)).toBe(5);
      // Le bouton retour part TOUT DE SUITE : le pont ne fait pas la queue.
      const court = await shortCall(qid);
      expect(court.timedOut).toBe(false);
      expect(court.delayMs).toBeLessThan(3000);
      // Les cinq tournent EN MÊME TEMPS : aucun plafond de deux appels simultanés.
      const s = await stats(qid);
      expect(s.callsMax).toBe(5);
    } finally {
      await ask({ op: "execRelease", qid });
      await ask({ op: "execShutdown", qid });
    }
  });

  test.skipIf(skip)("les opérations LLM ont leur PROPRE file, bornée", async () => {
    const qid = await newExecutors();
    try {
      // Deux appels LLM bloqués : ils occupent les deux créneaux de la file LLM.
      await ask({ op: "execSlow", qid, count: 2, method: "llm.askHomework" });
      expect(await waitStarted(qid, 2)).toBe(2);
      // Le TROISIÈME appel LLM attend un créneau libre : la file LLM est bornée.
      // `teacherTurn` en fait partie : oublié dans `LLM_METHODS`, il tournerait
      // sur le pool non borné et démarrerait aussitôt.
      await ask({ op: "execSlow", qid, count: 1, method: "llm.teacherTurn" });
      // Le troisième appel ne DÉMARRE PAS pendant que les deux autres occupent les créneaux.
      const troisieme = JSON.parse(
        await ask({ op: "execWaitStarted", qid, want: 3, timeoutMs: 150 }),
      ) as { started: number; timedOut: boolean };
      expect(troisieme.timedOut).toBe(true);
      expect(troisieme.started).toBe(2);
      // Un appel court n'attend PAS : la file LLM ne bloque pas le pont.
      const court = await shortCall(qid);
      expect(court.timedOut).toBe(false);
      expect(court.delayMs).toBeLessThan(3000);
      // Les deux appels LLM tournent en même temps ; le troisième attend son créneau.
      const s = await stats(qid);
      expect(s.llmMax).toBe(2);
    } finally {
      await ask({ op: "execRelease", qid });
      await ask({ op: "execShutdown", qid });
    }
  });

  test.skipIf(skip)("une soumission après fermeture est refusée sans Future fantôme", async () => {
    const qid = await newExecutors();
    await ask({ op: "execShutdown", qid });
    const after = JSON.parse(
      await ask({ op: "execSubmitAfterShutdown", qid }),
    ) as { rejected: boolean; inFlight: number; isShutdown: boolean };
    // La tâche ne tournera jamais : elle ne doit pas rester suivie comme si
    // elle était en vol (elle ne serait alors jamais annulable ni nettoyée).
    expect(after.rejected).toBe(true);
    expect(after.isShutdown).toBe(true);
    expect(after.inFlight).toBe(0);
  });

  test.skipIf(skip)("les Futures soumis sont suivis et annulés par `cancelAll`", async () => {
    const qid = await newExecutors();
    try {
      await ask({ op: "execSubmit", qid });
      const started = JSON.parse(
        await ask({ op: "execWaitSubmitted", qid, timeoutMs: 8000 }),
      ) as { started: number; inFlight: number; timedOut: boolean };
      expect(started.timedOut).toBe(false);
      expect(started.started).toBe(1);
      expect(started.inFlight).toBe(1);

      await ask({ op: "execCancelAll", qid });
      const done = JSON.parse(
        await ask({ op: "execWaitSubmittedFinished", qid, timeoutMs: 8000 }),
      ) as { interrupted: boolean; finished: boolean; inFlight: number; timedOut: boolean };
      expect(done.timedOut).toBe(false);
      expect(done.interrupted).toBe(true);
      expect(done.finished).toBe(true);
      expect(done.inFlight).toBe(0);
    } finally {
      await ask({ op: "execRelease", qid });
      await ask({ op: "execShutdown", qid });
    }
  });
});
