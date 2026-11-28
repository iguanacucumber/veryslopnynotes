import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mockCall } from "../../web/src/bridge/mock";
import { BRIDGE_TIMEOUTS, MAX_NATIVE_WAIT_MS, NATIVE_WAIT_MS, PHOTO_TIMEOUT_MS } from "../../web/src/bridge/types";
import { readBridgeSource } from "../unit/fixtures/bridge-source";
import { tasksSource } from "./tasks-source";

const ROOT = join(import.meta.dir, "..", "..");
const WEB = join(ROOT, "web", "src");

function source(path: string): string {
  return readFileSync(join(WEB, path), "utf8");
}

function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  const to = text.indexOf(end, from + start.length);
  expect(to).toBeGreaterThan(from);
  return text.slice(from, to);
}

describe("devoirs — photo d'énoncé (#588)", () => {
  test("le pont factice rend un corrigé, jamais une image", async () => {
    await mockCall("llm.setConsent", { decision: "granted", ageAttested: true });
    const result = await mockCall<{ ok: boolean; answer?: string; steps?: string[]; sources?: string[] }>(
      "llm.solvePhoto",
      {
        assignmentId: "a1",
        weekStart: "2026-10-19",
        source: "camera",
      },
    );
    expect(result.ok).toBe(true);
    expect(result.answer).toContain("Photo lue");
    expect(result.steps?.length).toBeGreaterThan(0);
    expect(result.sources).toContain("Photo de l'énoncé");
    expect(JSON.stringify(result)).not.toContain("base64");
  });

  test("la photo a une échéance FINIE, au-dessus du cadrage natif (#1259)", () => {
    // Le cadrage peut durer (plafond natif AWAIT_PHOTO_MS), mais un « 0 »
    // laissait la promesse pendante pour toujours si le natif se taisait.
    expect(BRIDGE_TIMEOUTS["llm.solvePhoto"]).toBe(PHOTO_TIMEOUT_MS);
    expect(PHOTO_TIMEOUT_MS).toBeGreaterThan(NATIVE_WAIT_MS.photo + MAX_NATIVE_WAIT_MS);
    // La constante native existe : le fil du pont ne pend pas pour toujours.
    const bridge = readBridgeSource();
    expect(bridge).toContain("AWAIT_PHOTO_MS = 180_000L");
    expect(bridge).toContain('"llm.solvePhoto" -> solveHomeworkPhoto(p, epoch, requestId)');
  });

  test("l'écran propose la photo même sans consigne ni manuel", () => {
    const tasks = tasksSource();
    const chat = source("features/tasks/HomeworkChat.tsx");
    expect(tasks).toContain("bridge.solveHomeworkPhoto");
    expect(tasks).toContain("Photos de l’énoncé");
    expect(tasks).toContain("Prendre une photo");
    expect(tasks).toContain("Choisir des images");
    // Plus de pastille « Galerie » concurrente : un seul bouton photo.
    expect(tasks).not.toContain("Galerie");
    expect(tasks).toContain("const { textOff, photoOff, sheetOff } = cardActionFlags(");
    expect(tasks).toContain("Sans cours ni manuel, l’aide peut procéder quand même");
    expect(chat).not.toContain("La photo est supprimée après lecture");
    // La suppression annoncée est la copie LOCALE ; le destinataire est nommé.
    expect(tasks).toContain("copie locale");
    expect(tasks).toContain("OpenRouter");
    // Le texte s'ouvre sans source (le pont refuse puis propose « Procéder
    // quand même ») ; la fiche reste bloquée sans matière.
    const actions = source("features/tasks/actions.ts");
    expect(actions).toContain("const textOff = state.assistantDisabled;");
    expect(actions).toContain("!state.hasMaterial ||");
  });

  test("un seul bouton photo ouvre le dialogue de source (#610)", () => {
    const tasks = tasksSource();
    const icons = source("ui/icons.tsx");
    expect(icons).toContain("export const IconImage");
    expect(tasks).toContain("<Dialog");
    expect(tasks).toContain("open={photoChooser !== null}");
    expect(tasks).toContain("onClose={closePhotoChooser}");
    expect(tasks).toContain("Jusqu’à 3 photos depuis la galerie");
    expect(tasks).toContain("askPhoto(assignment, source)");
    // Un seul dialogue pour la semaine, rendu APRÈS la liste des cartes.
    expect(tasks.indexOf("<Dialog")).toBeGreaterThan(tasks.lastIndexOf('className="list"'));
    // Annuler ne touche ni au panneau ni à la demande en vol.
    const cancel = between(tasks, "function closePhotoChooser()", "function choosePhoto");
    expect(cancel).toContain("setPhotoChooser(null)");
    expect(cancel).not.toContain("askPhoto");
  });

  test("le natif réutilise les MÊMES sources que l'aide texte", () => {
    const bridge = readBridgeSource();
    // #628 : texte ET photo passent par le même assembleur, avec le même
    // corpus (seul `allowEmpty` distingue la photo). #631 : la semaine et
    // l'époque passent aussi, pour télécharger/écrire les pièces jointes dans
    // le cache du compte.
    expect(bridge).toContain("aiContextFor(assignment, AiContextEntry.HOMEWORK, week, epoch)");
    expect(bridge).toContain("aiContextFor(assignment, AiContextEntry.PHOTO, week, epoch)");
    expect(bridge).toContain("HomeworkAi.generateHomeworkFromPhotos(");
    expect(bridge).toContain("awaitPhotos(source, maxPhotos)");
    expect(bridge).toContain('put("photos", images.size)');
    expect(bridge).toContain("for ((index, file) in shot.files.withIndex())");
    expect(bridge).toContain("PhotoPrep.prepare(file)");
    // Aucun enregistrement automatique du corrigé.
    expect(bridge).not.toContain("saveRevisionSheet(store, assembleRevisionSheet");
  });
});
