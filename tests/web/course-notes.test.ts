import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mockCall } from "../../web/src/bridge/mock";
import type {
  LessonLoadResult,
  LessonPhotoResult,
  LessonsSnapshot,
  LessonSaveResult,
  SettingsSnapshot,
} from "../../web/src/bridge/types";
import { createSeq } from "../../web/src/lib/seq";
import { readBridgeSource } from "../unit/fixtures/bridge-source";
import { courseNotesSource } from "./course-notes-source";

const ROOT = join(import.meta.dir, "..", "..");
const WEB = join(ROOT, "web", "src");

function source(path: string): string {
  return readFileSync(join(WEB, path), "utf8");
}

describe("course notes — bridge and screen (#586)", () => {
  test("the mock bridge exposes subjects, notes and manual settings", async () => {
    const snapshot = await mockCall<LessonsSnapshot>("lessons.list", {});
    expect(Array.isArray(snapshot.subjects)).toBe(true);
    expect(snapshot.maxTextChars).toBe(4000);
    expect(snapshot.maxNotesPerSubject).toBe(8);
    const math = snapshot.subjects.find((item) => item.subject === "MATHEMATIQUES");
    expect(math?.notes.length).toBeGreaterThan(0);
  });

  test("a note is created, read back, edited and deleted", async () => {
    const saved = await mockCall<LessonSaveResult>("lessons.save", {
      subject: "NSI",
      title: "Bases SQL",
      text: "SELECT * FROM eleves;",
    });
    expect(saved.ok).toBe(true);

    const snapshot = await mockCall<LessonsSnapshot>("lessons.list", {});
    const nsi = snapshot.subjects.find((item) => item.subject === "NSI");
    const summary = nsi?.notes.find((item) => item.title === "Bases SQL");
    expect(summary).toBeTruthy();

    const loaded = await mockCall<LessonLoadResult>("lessons.load", { id: summary!.id });
    expect(loaded.ok).toBe(true);
    expect(loaded.note?.text).toContain("SELECT");

    const edited = await mockCall<LessonSaveResult>("lessons.save", {
      id: summary!.id,
      subject: "NSI",
      title: "Bases SQL — jointures",
      text: "SELECT * FROM eleves JOIN classes;",
    });
    expect(edited.ok).toBe(true);

    const deleted = await mockCall<LessonSaveResult>("lessons.delete", { id: summary!.id });
    expect(deleted.ok).toBe(true);
    const after = await mockCall<LessonsSnapshot>("lessons.list", {});
    expect(after.subjects.flatMap((item) => item.notes).some((item) => item.id === summary!.id)).toBe(false);
  });

  test("le libellé du manuel porte une cible tactile de 48 px", () => {
    const css = source("features/course-notes/course-notes.css");
    const block = /\.course-notes-manual__label \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(block).toContain("min-height: var(--tap)");
  });

  test("the manual toggle is per subject", async () => {
    const disabled = await mockCall<LessonSaveResult>("lessons.setManual", {
      subject: "MATHEMATIQUES",
      enabled: false,
    });
    expect(disabled.ok).toBe(true);
    const snapshot = await mockCall<LessonsSnapshot>("lessons.list", {});
    expect(snapshot.subjects.find((item) => item.subject === "MATHEMATIQUES")?.manualEnabled).toBe(false);
    await mockCall<LessonSaveResult>("lessons.setManual", { subject: "MATHEMATIQUES", enabled: true });
  });

  test("a course photo comes back as a draft, never as an image on the bridge", async () => {
    const result = await mockCall<LessonPhotoResult>("lessons.addPhoto", {
      subject: "MATHEMATIQUES",
      source: "camera",
    });
    expect(result.ok).toBe(true);
    expect(result.title).toBeTruthy();
    expect(result.text).toContain("transcrit");
    // The contract only carries text: no base64/data URL field.
    expect(JSON.stringify(result)).not.toContain("base64");
    const screen = courseNotesSource();
    expect(screen).toContain("bridge.addLessonPhoto");
    expect(screen).toContain("Prendre une photo");
    expect(screen).toContain("Choisir une image");
    expect(screen).toContain("sa copie locale est effacée");
  });

  test("une ouverture tardive n'écrase pas le brouillon courant", () => {
    const seq = createSeq();
    const first = seq.next();
    const second = seq.next();
    expect(seq.isCurrent(first)).toBe(false);
    expect(seq.isCurrent(second)).toBe(true);
    seq.invalidate();
    expect(seq.isCurrent(second)).toBe(false);

    const screen = courseNotesSource();
    expect(screen).toContain("const openSeq = useRef(createSeq())");
    expect(screen).toContain("const seq = openSeq.current.next()");
    expect(screen).toContain("if (!openSeq.current.isCurrent(seq)) return;");
    // « Ajouter » invalide l'ouverture en vol : elle ne remplacera pas le brouillon.
    expect(screen.indexOf("openSeq.current.invalidate()")).toBeGreaterThan(
      screen.indexOf("function newNote"),
    );
  });

  test("une réponse de chargement périmée n'ouvre pas le cours demandé ensuite", () => {
    const screen = courseNotesSource();
    const open = screen.indexOf("async function openNote");
    const seq = screen.indexOf("const seq = openSeq.current.next()");
    const call = screen.indexOf("await bridge.lesson(id)");
    const guard = screen.indexOf("if (!openSeq.current.isCurrent(seq)) return;");
    // Le numéro est pris avant l'appel ; la réponse est filtrée avant tout état.
    expect(seq).toBeGreaterThan(open);
    expect(guard).toBeGreaterThan(call);
    expect(screen.indexOf("setEditor({", open)).toBeGreaterThan(guard);
    expect(screen).toContain("if (openSeq.current.isCurrent(seq)) setEditorLoading(false);");
    // Le choix de photo annule aussi l'ouverture en vol.
    const chooser = screen.indexOf("function openPhotoChooser");
    expect(chooser).toBeGreaterThan(0);
    expect(screen.indexOf("openSeq.current.invalidate()", chooser)).toBeGreaterThan(chooser);
    expect(screen.match(/openPhotoChooser\(subject\.subject\)/g)).toHaveLength(1);
    // La rangée « Sans cours » reçoit le même geste par sa prop.
    expect(screen).toContain("onOpenPhoto={openPhotoChooser}");
    expect(screen).toContain("onClick={() => onOpenPhoto(subject.subject)}");
  });

  test("fermer pendant le chargement annule l'ouverture", () => {
    const screen = courseNotesSource();
    expect(screen).toContain("const editorOpen = editor !== null || editorLoading;");
    expect(screen).toContain("open={editorOpen}");
    expect(screen).toContain("onClose={closeEditor}");
    const close = screen.indexOf("function closeEditor");
    const invalidate = screen.indexOf("openSeq.current.invalidate()", close);
    const stopLoading = screen.indexOf("setEditorLoading(false)", close);
    const clearEditor = screen.indexOf("setEditor(null)", close);
    // Annuler invalide la demande avant de retirer l'éditeur : rien ne le rouvre.
    expect(invalidate).toBeGreaterThan(close);
    expect(invalidate).toBeLessThan(stopLoading);
    expect(stopLoading).toBeLessThan(clearEditor);
    expect(screen).toContain('"Ouverture du cours"');
    expect(screen).toContain("editorLoading ? (");
  });

  test("la confirmation de suppression remplace l'éditeur, sans second dialogue", () => {
    const screen = courseNotesSource();
    // Quatre dialogues à l'écran : photo, transcription, échec photo, éditeur.
    expect(screen.match(/<Dialog\b/g)).toHaveLength(4);
    expect(screen.match(/open=\{editorOpen\}/g)).toHaveLength(1);
    const editorDialog = screen.indexOf("open={editorOpen}");
    const deleteTitle = screen.indexOf('"Supprimer ce cours ?"');
    expect(deleteTitle).toBeGreaterThan(editorDialog);
    // La suppression reste un mode du même dialogue, jamais une pile.
    expect(screen.indexOf('role={confirmDelete ? "alertdialog" : "dialog"}')).toBeGreaterThan(editorDialog);
  });

  test("subjects without notes are compact rows, not cards", () => {
    const screen = courseNotesSource();
    // A full card only when the subject has notes.
    expect(screen).toContain("item.notes.length > 0");
    expect(screen).toContain("item.notes.length === 0");
    expect(screen).toContain('title="Sans cours"');
    expect(screen).toContain("course-notes-empty-row");
    expect(screen).toContain('className="course-notes-subject"');
    expect(screen.indexOf("{withNotes.map((subject) =>")).toBeGreaterThan(0);
    expect(screen.indexOf("{withoutNotes.length > 0")).toBeGreaterThan(0);
  });

  test("one privacy note, one photo picker", () => {
    const screen = courseNotesSource();
    // The privacy note is global: one occurrence only.
    expect(screen.match(/Tes cours sont stockés sur ton téléphone/g)).toHaveLength(1);
    expect(screen).not.toContain("La photo part directement");
    // The camera/gallery choice is one dialog at screen level.
    expect(screen.match(/Prendre une photo/g)).toHaveLength(1);
    expect(screen.match(/Choisir une image/g)).toHaveLength(1);
    expect(screen).toContain("open={photoTarget !== null}");
    expect(screen.match(/bridge\.addLessonPhoto/g)).toHaveLength(1);
    // Short manual status, not one paragraph per subject.
    expect(screen).toContain("Cahier seul");
    expect(screen).toContain("Sans manuel");
    expect(screen).toContain("course-notes-status");
    expect(screen).not.toContain("Manuel ignoré");
    // No injected HTML.
    expect(screen).not.toContain("innerHTML");
    expect(screen).not.toContain("dangerouslySetInnerHTML");
  });

  test("after a photo, the draft asks for an explicit review", () => {
    const screen = courseNotesSource();
    // The dialog is no longer the manual entry one.
    expect(screen).toContain("Vérifier la photo");
    expect(screen).toContain("Photo transcrite");
    expect(screen).toContain("La copie locale de la photo a été effacée");
    // Retake without losing the draft until capture succeeds.
    expect(screen).toContain("retakePhoto");
    expect(screen).toContain("Reprendre");
    expect(screen).toContain("Galerie");
    expect(screen).toContain("Ce brouillon sera remplacé");
    // Loading and failure have their own surface, not a fleeting toast.
    expect(screen).toContain("Transcription de la photo");
    expect(screen).toContain("course-notes-photo-progress");
    expect(screen).toContain("Photo non transcrite");
    expect(screen).toContain("retryPhoto");
  });

  test("course notes feed homework and revision sheets, never a UI mirror", () => {
    const bridge = readBridgeSource();
    // #628 : le cahier alimente l'assembleur unique via les notes BRUTES
    // (AiContext signale la coupe), pas une fabrique qui tronque en silence.
    expect(bridge).toContain("LessonNotes.forSubject(lessons.notes(), assignment.subject)");
    expect(bridge).toContain("AiContext.assembleFor(entry, items)");
    expect(bridge).toContain("manualAvailableForSubject");
    expect(bridge).toContain("if (!manuals.isEnabled(subject)) return null");
    // Course notes live in offline/: account purge removes them.
    expect(bridge).toContain('File(ctx.filesDir, "offline/course-notes.json")');
    // Pre-rename file is read until the first successful write migrates it.
    expect(bridge).toContain('legacyFile = File(ctx.filesDir, "offline/cahier.json")');
    // La matière du devoir décide : pas un drapeau global.
    const tasks = source("features/tasks/TasksScreen.tsx");
    expect(tasks).toContain("lessonSubjects.includes(assignment.subject)");
    expect(tasks).toContain("manualSubjects.includes(assignment.subject)");
  });

  test("the screen is routed and linked from the profile", () => {
    expect(source("App.tsx")).toContain('path="/course-notes"');
    expect(source("App.tsx")).toContain('path="/cahier"');
    // Alias routes redirect to the canonical route (old links still work).
    expect(source("App.tsx")).toContain('<Route path="/cahier" element={<Navigate to="/course-notes" replace />} />');
    expect(source("App.tsx")).toContain('<Route path="/fiches" element={<Navigate to="/revision-sheets" replace />} />');
    expect(source("App.tsx")).toContain('path="/revision-sheets"');
    expect(source("ui/AppShell.tsx")).toContain('"/course-notes"');
    expect(source("features/profile/ProfileScreen.tsx")).toContain('navigate("/course-notes")');
    const screen = courseNotesSource();
    expect(screen).toContain(".lessons()");
    expect(screen).toContain("bridge.saveLesson");
    expect(screen).toContain("bridge.setLessonManual");
    expect(screen).toContain("Supprimer");
  });

  test("the text assistant settings know the source subjects", async () => {
    const settings = await mockCall<SettingsSnapshot>("settings.get", {});
    expect(Array.isArray(settings.lessonSubjects)).toBe(true);
    expect(Array.isArray(settings.manualSubjects)).toBe(true);
  });
});
