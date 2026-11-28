import { useEffect, useId, useMemo, useRef, useState } from "react";
import { bridge } from "../../bridge/client";
import type { LessonsSnapshot } from "../../bridge/types";
import { useApp } from "../../ui/AppContext";
import {
  CacheNotice,
  Card,
  EmptyState,
  ErrorBox,
  Loading,
  Page,
  PageHeading,
} from "../../ui/components";
import { IconBook, IconChevronRight, IconPlus, IconShield } from "../../ui/icons";
import { createSeq } from "../../lib/seq";
import { messageOf, type Editor, type PhotoIssue, type PhotoSource } from "./model";
import { CourseNotesEditorDialog } from "./components/CourseNotesEditorDialog";
import { CourseNotesEmptySection } from "./components/CourseNotesEmptySection";
import { CourseNotesPhotoDialogs } from "./components/CourseNotesPhotoDialogs";
import { CourseNotesSubjectCard } from "./components/CourseNotesSubjectCard";
import "./course-notes.css";

/** Cahier de cours local : la mémoire de l'assistant par matière. */
export function CourseNotesScreen() {
  const { notify, refreshTick } = useApp();
  const [snapshot, setSnapshot] = useState<LessonsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [editorLoading, setEditorLoading] = useState(false);
  const [editorError, setEditorError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [manualBusy, setManualBusy] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState<string | null>(null);
  const [photoTarget, setPhotoTarget] = useState<string | null>(null);
  const [photoIssue, setPhotoIssue] = useState<PhotoIssue | null>(null);
  const photoBusyRef = useRef(false);
  const openSeq = useRef(createSeq());
  const listId = useId();

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    void bridge
      .lessons()
      .then((result) => {
        if (!alive) return;
        setSnapshot(result);
      })
      .catch((e: unknown) => {
        if (alive) setError(messageOf(e, "Cahier indisponible : réessaie dans un instant."));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [reload, refreshTick]);

  const subjects = useMemo(
    () => (snapshot?.subjects ?? []).slice().sort((a, b) => a.subject.localeCompare(b.subject, "fr")),
    [snapshot],
  );
  // Les matières sans cours ne prennent pas une carte : une ligne compacte suffit.
  const withNotes = useMemo(() => subjects.filter((item) => item.notes.length > 0), [subjects]);
  const withoutNotes = useMemo(() => subjects.filter((item) => item.notes.length === 0), [subjects]);

  function afterWrite(message: string) {
    notify(message);
    setReload((value) => value + 1);
  }

  async function openNote(id: string) {
    const seq = openSeq.current.next();
    setEditorError("");
    setEditorLoading(true);
    setConfirmDelete(false);
    try {
      const result = await bridge.lesson(id);
      if (!openSeq.current.isCurrent(seq)) return;
      if (!result.ok || !result.note) {
        notify(result.message || "Cours introuvable.", "error");
        return;
      }
      setEditor({
        id: result.note.id,
        subject: result.note.subject,
        title: result.note.title,
        text: result.note.text,
      });
    } catch (e) {
      if (!openSeq.current.isCurrent(seq)) return;
      notify(messageOf(e, "Cours indisponible."), "error");
    } finally {
      if (openSeq.current.isCurrent(seq)) setEditorLoading(false);
    }
  }

  function newNote(subject = "") {
    // Une ouverture encore en vol ne doit pas écraser ce nouveau brouillon.
    openSeq.current.invalidate();
    setEditorLoading(false);
    setEditorError("");
    setConfirmDelete(false);
    setEditor({ id: "", subject, title: "", text: "" });
  }

  async function saveNote() {
    if (!editor || saving) return;
    const subject = editor.subject.trim();
    const title = editor.title.trim();
    const text = editor.text.trim();
    if (subject === "") {
      setEditorError("Choisis une matière.");
      return;
    }
    if (title === "") {
      setEditorError("Donne un titre au cours.");
      return;
    }
    if (text === "") {
      setEditorError("Le cours est vide.");
      return;
    }
    setSaving(true);
    setEditorError("");
    try {
      const result = await bridge.saveLesson({
        ...(editor.id === "" ? {} : { id: editor.id }),
        subject,
        title,
        text,
      });
      if (!result.ok) {
        setEditorError(result.message || "Cours non enregistré.");
        return;
      }
      setConfirmDelete(false);
      setEditor(null);
      afterWrite("Cours enregistré.");
    } catch (e) {
      setEditorError(messageOf(e, "Cours non enregistré : réessaie dans un instant."));
    } finally {
      setSaving(false);
    }
  }

  async function deleteNote() {
    const id = editor?.id;
    if (!id || deleting) return;
    setDeleting(true);
    try {
      const result = await bridge.deleteLesson(id);
      if (!result.ok) {
        notify(result.message || "Cours non supprimé.", "error");
        return;
      }
      setConfirmDelete(false);
      setEditor(null);
      afterWrite("Cours supprimé.");
    } catch (e) {
      notify(messageOf(e, "Cours non supprimé."), "error");
    } finally {
      setDeleting(false);
    }
  }

  async function toggleManual(subject: string, enabled: boolean) {
    if (manualBusy) return;
    setManualBusy(subject);
    try {
      const result = await bridge.setLessonManual(subject, enabled);
      if (!result.ok) {
        notify(result.message || "Réglage du manuel non enregistré.", "error");
        return;
      }
      setSnapshot((current) =>
        current === null
          ? current
          : {
              ...current,
              subjects: current.subjects.map((item) =>
                item.subject === subject ? { ...item, manualEnabled: enabled } : item,
              ),
            },
      );
      notify(enabled ? "Manuel activé pour cette matière." : "Manuel désactivé pour cette matière.");
    } catch (e) {
      notify(messageOf(e, "Réglage du manuel non enregistré."), "error");
    } finally {
      setManualBusy(null);
    }
  }

  /** Photo de cours -> brouillon. La photo ne passe jamais par la WebView : le
   *  natif efface sa copie locale après préparation, puis l'envoie au
   *  fournisseur. Une reprise garde le brouillon jusqu'à la nouvelle
   *  transcription ; une annulation ne touche à rien. */
  async function addPhoto(subject: string, source: PhotoSource, retake = false) {
    // Le ref ferme la course entre deux taps : l'état n'est pas encore rendu.
    if (photoBusyRef.current) return;
    photoBusyRef.current = true;
    setPhotoBusy(subject);
    if (retake) setEditorError("");
    try {
      const result = await bridge.addLessonPhoto(subject, source);
      if (result.cancelled) return;
      if (!result.ok) {
        const message = result.message || "Photo non transcrite.";
        if (retake) setEditorError(message);
        else setPhotoIssue({ subject, message });
        return;
      }
      setEditor({
        id: "",
        subject,
        title: result.title || "Cours photographié",
        text: result.text || "",
        fromPhoto: true,
      });
    } catch (e) {
      const message = messageOf(e, "Photo non transcrite : réessaie dans un instant.");
      if (retake) setEditorError(message);
      else setPhotoIssue({ subject, message });
    } finally {
      photoBusyRef.current = false;
      setPhotoBusy(null);
    }
  }

  function choosePhoto(source: PhotoSource) {
    const subject = photoTarget;
    if (!subject) return;
    setPhotoTarget(null);
    void addPhoto(subject, source);
  }

  function retakePhoto(source: PhotoSource) {
    if (!editor) return;
    void addPhoto(editor.subject, source, true);
  }

  function openPhotoChooser(subject: string) {
    // Une lecture de cours en vol ne doit pas ouvrir l'éditeur sous le choix.
    openSeq.current.invalidate();
    setEditorLoading(false);
    setPhotoTarget(subject);
  }

  function retryPhoto() {
    const issue = photoIssue;
    if (!issue) return;
    setPhotoIssue(null);
    openPhotoChooser(issue.subject);
  }

  if (loading && snapshot === null && error === "") {
    return (
      <Page>
        <Loading label="Chargement du cahier…" />
      </Page>
    );
  }

  if (error && snapshot === null) {
    return (
      <Page>
        <ErrorBox message={error} onRetry={() => setReload((value) => value + 1)} />
      </Page>
    );
  }

  const maxText = snapshot?.maxTextChars ?? 4000;
  const maxNotes = snapshot?.maxNotesPerSubject ?? 8;
  const maxTitle = snapshot?.maxTitleChars ?? 120;
  const editorBusy = saving || (photoBusy !== null && editor?.fromPhoto === true);
  const editorOpen = editor !== null || editorLoading;

  function closeEditor() {
    if (editorBusy || deleting) return;
    if (confirmDelete) {
      setConfirmDelete(false);
      return;
    }
    // Un chargement en vol ne doit pas rouvrir l'éditeur après l'annulation.
    if (editorLoading) {
      openSeq.current.invalidate();
      setEditorLoading(false);
    }
    setEditor(null);
  }

  return (
    <Page className="course-notes">
      <PageHeading
        eyebrow="Mémoire de l'assistant"
        title="Cahier de cours"
        action={
          <button type="button" className="btn btn--small" onClick={() => newNote()}>
            <IconPlus size={16} />
            Ajouter
          </button>
        }
      />

      <Card className="card--flat course-notes-privacy">
        <details className="course-notes-privacy__details">
          <summary className="course-notes-privacy__summary">
            <span className="course-notes-privacy__icon" aria-hidden="true">
              <IconShield size={18} />
            </span>
            <span className="grow">
              <strong className="t-body-m">Tes cours sont stockés sur ton téléphone</strong>
              <span className="tiny muted">Sources envoyées à OpenRouter seulement quand tu demandes de l’aide.</span>
            </span>
            <span className="course-notes-privacy__chevron" aria-hidden="true">
              <IconChevronRight size={16} />
            </span>
          </summary>
          <div className="course-notes-privacy__body">
            <p className="t-body-m">
              Garde ici les cours de tes matières. L’assistant les utilise comme sources pour l’aide
              devoirs et les fiches de révision, même quand tu n’as pas de manuel.
            </p>
            <p className="tiny muted">
              Ces cours sont stockés sur ton téléphone et supprimés à la déconnexion. Ils partent
              directement à OpenRouter, avec ta clé, uniquement quand tu demandes de l’aide.
              Une photo est envoyée à OpenRouter pour transcription ; sa copie locale est effacée
              après préparation, et le texte revient ici pour relecture.
            </p>
          </div>
        </details>
      </Card>

      {error ? (
        <CacheNotice
          message={error}
          onRetry={() => setReload((value) => value + 1)}
          busy={loading}
        />
      ) : null}

      {subjects.length === 0 ? (
        <EmptyState
          icon={<IconBook size={30} />}
          title="Aucun cours enregistré"
          body="Ajoute un cours pour que l’assistant suive la méthode de ton prof."
          action={
            <button type="button" className="btn btn--small" onClick={() => newNote()}>
              Ajouter un cours
            </button>
          }
        />
      ) : null}

      {withNotes.map((subject) => (
        <CourseNotesSubjectCard
          key={subject.subject}
          subject={subject}
          manualBusy={manualBusy === subject.subject}
          photoBusy={photoBusy}
          onToggleManual={(enabled) => void toggleManual(subject.subject, enabled)}
          onOpenNote={(id) => void openNote(id)}
          onNewNote={() => newNote(subject.subject)}
          onOpenPhoto={() => openPhotoChooser(subject.subject)}
        />
      ))}

      {withoutNotes.length > 0 ? (
        <CourseNotesEmptySection
          subjects={withoutNotes}
          photoBusy={photoBusy}
          onOpenPhoto={openPhotoChooser}
          onNewNote={newNote}
        />
      ) : null}

      <p className="tiny muted" style={{ textAlign: "center" }}>
        {maxNotes} cours maximum par matière · {maxText} caractères par cours
      </p>

      <CourseNotesPhotoDialogs
        photoTarget={photoTarget}
        photoBusy={photoBusy}
        photoIssue={photoIssue}
        progressOpen={photoBusy !== null && editor === null}
        onCloseChooser={() => {
          if (photoBusy === null) setPhotoTarget(null);
        }}
        onChoose={choosePhoto}
        onRetry={retryPhoto}
        onCloseIssue={() => setPhotoIssue(null)}
      />

      <CourseNotesEditorDialog
        open={editorOpen}
        editor={editor}
        editorLoading={editorLoading}
        editorBusy={editorBusy}
        photoBusyActive={photoBusy !== null}
        editorError={editorError}
        saving={saving}
        deleting={deleting}
        confirmDelete={confirmDelete}
        subjects={subjects}
        listId={listId}
        maxTitle={maxTitle}
        maxText={maxText}
        onClose={closeEditor}
        onSave={() => void saveNote()}
        onDelete={() => void deleteNote()}
        onChange={(next) => setEditor(next)}
        onCancelDelete={() => setConfirmDelete(false)}
        onConfirmDelete={() => setConfirmDelete(true)}
        onCancel={() => setEditor(null)}
        onRetakePhoto={retakePhoto}
      />
    </Page>
  );
}
