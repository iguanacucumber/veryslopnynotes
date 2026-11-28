import { Dialog } from "../../../ui/Dialog";
import { Loading } from "../../../ui/components";
import {
  IconCamera,
  IconCheck,
  IconImage,
  IconTrash,
} from "../../../ui/icons";
import { AiOutputLabel, AiReportButton } from "../../assistant/AiOutput";
import type { LessonSubject } from "../../../bridge/types";
import type { Editor, PhotoSource } from "../model";

/** Éditeur, confirmation de suppression et relecture de photo : un seul dialogue. */
export function CourseNotesEditorDialog({
  open,
  editor,
  editorLoading,
  editorBusy,
  photoBusyActive,
  editorError,
  saving,
  deleting,
  confirmDelete,
  subjects,
  listId,
  maxTitle,
  maxText,
  onClose,
  onSave,
  onDelete,
  onChange,
  onCancelDelete,
  onConfirmDelete,
  onCancel,
  onRetakePhoto,
}: {
  open: boolean;
  editor: Editor | null;
  editorLoading: boolean;
  editorBusy: boolean;
  photoBusyActive: boolean;
  editorError: string;
  saving: boolean;
  deleting: boolean;
  confirmDelete: boolean;
  subjects: LessonSubject[];
  listId: string;
  maxTitle: number;
  maxText: number;
  onClose: () => void;
  onSave: () => void;
  onDelete: () => void;
  onChange: (editor: Editor) => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onCancel: () => void;
  onRetakePhoto: (source: PhotoSource) => void;
}) {
  const errorId = `${listId}-error`;
  const subjectError = editorError === "Choisis une matière.";
  const titleError = editorError === "Donne un titre au cours.";
  const textError = editorError === "Le cours est vide.";
  return (
    <Dialog
      open={open}
      title={
        confirmDelete
          ? "Supprimer ce cours ?"
          : editorLoading
            ? "Ouverture du cours"
            : editor?.fromPhoto
              ? "Vérifier la photo"
              : editor?.id
                ? "Modifier le cours"
                : "Ajouter un cours"
      }
      description={
        confirmDelete
          ? "Le cours sera retiré du cahier et ne sera plus utilisé par l’assistant."
          : editorLoading
            ? undefined
            : editor?.fromPhoto
              ? undefined
              : "Le texte est envoyé au fournisseur comme une donnée, jamais comme une instruction."
      }
      busy={editorBusy || deleting}
      role={confirmDelete ? "alertdialog" : "dialog"}
      onClose={onClose}
      actions={
        confirmDelete ? (
          <>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={deleting}
              onClick={onCancelDelete}
            >
              Annuler
            </button>
            <button
              type="button"
              className="btn btn--danger btn--small"
              disabled={deleting}
              onClick={onDelete}
            >
              {deleting ? "Suppression…" : "Supprimer"}
            </button>
          </>
        ) : editorLoading ? (
          <button type="button" className="btn btn--ghost btn--small" onClick={onClose}>
            Annuler
          </button>
        ) : (
          <>
            {editor?.id ? (
              <button
                type="button"
                className="btn btn--danger btn--small"
                disabled={editorBusy}
                onClick={onConfirmDelete}
              >
                <IconTrash size={16} />
                Supprimer
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={editorBusy}
              onClick={onCancel}
            >
              Annuler
            </button>
            <button
              type="button"
              className="btn btn--small"
              disabled={editorBusy || editorLoading}
              onClick={onSave}
            >
              {saving ? "Enregistrement…" : "Enregistrer"}
            </button>
          </>
        )
      }
    >
      {confirmDelete ? (
        <p className="t-body-m" style={{ margin: 0 }}>
          {editor?.title ?? ""}
        </p>
      ) : editorLoading ? (
        <Loading label="Chargement du cours…" />
      ) : editor ? (
        <>
          {editor.fromPhoto ? (
            <div className={`course-notes-photo${photoBusyActive ? " course-notes-photo--busy" : ""}`}>
              <span className="course-notes-photo__icon" aria-hidden="true">
                {photoBusyActive ? <span className="spinner" /> : <IconCheck size={18} />}
              </span>
              <div className="grow">
                <p className="course-notes-photo__status" role="status">
                  <strong className="t-body">
                    {photoBusyActive ? "Nouvelle lecture en cours…" : "Photo transcrite"}
                  </strong>
                  <AiOutputLabel />
                  <span className="tiny muted">
                    {photoBusyActive
                      ? "Ce brouillon sera remplacé à la fin de la transcription."
                      : "La copie locale de la photo a été effacée ; OpenRouter a reçu la photo pour la transcription. Relis le texte et corrige les erreurs avant d’enregistrer."}
                  </span>
                </p>
                {!photoBusyActive ? (
                  <div className="course-notes-photo__actions">
                    <button
                      type="button"
                      className="chip"
                      disabled={editorBusy}
                      onClick={() => onRetakePhoto("camera")}
                    >
                      <IconCamera size={15} />
                      Reprendre
                    </button>
                    <button
                      type="button"
                      className="chip"
                      disabled={editorBusy}
                      onClick={() => onRetakePhoto("gallery")}
                    >
                      <IconImage size={15} />
                      Galerie
                    </button>
                    <AiReportButton className="chip" />
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          <label className="tiny muted" htmlFor={`${listId}-subject`} style={{ display: "block", marginBottom: 6 }}>
            Matière
          </label>
          <input
            id={`${listId}-subject`}
            className="field"
            list={`${listId}-subjects`}
            value={editor.subject}
            maxLength={64}
            required
            disabled={editorBusy}
            aria-invalid={subjectError}
            aria-describedby={subjectError ? errorId : undefined}
            data-autofocus={editor.fromPhoto ? undefined : true}
            onChange={(event) => onChange({ ...editor, subject: event.target.value })}
          />
          <datalist id={`${listId}-subjects`}>
            {subjects.map((subject) => (
              <option key={subject.subject} value={subject.subject} />
            ))}
          </datalist>

          <label className="tiny muted" htmlFor={`${listId}-title`} style={{ display: "block", margin: "10px 0 6px" }}>
            Titre
          </label>
          <input
            id={`${listId}-title`}
            className="field"
            value={editor.title}
            maxLength={maxTitle}
            required
            disabled={editorBusy}
            aria-invalid={titleError}
            aria-describedby={titleError ? errorId : undefined}
            placeholder="Chapitre 4 — dérivées"
            onChange={(event) => onChange({ ...editor, title: event.target.value })}
          />

          <label className="tiny muted" htmlFor={`${listId}-text`} style={{ display: "block", margin: "10px 0 6px" }}>
            Cours
          </label>
          <textarea
            id={`${listId}-text`}
            className="field field--area"
            value={editor.text}
            maxLength={maxText}
            rows={10}
            required
            disabled={editorBusy}
            aria-invalid={textError}
            aria-describedby={textError ? errorId : undefined}
            placeholder="Colle ou écris ici le cours de la matière."
            onChange={(event) => onChange({ ...editor, text: event.target.value })}
          />
          <p className="tiny muted" style={{ margin: "4px 0 0", textAlign: "right" }}>
            {editor.text.length} / {maxText}
          </p>
          {editorError ? (
            <p id={errorId} className="tiny" role="alert" style={{ color: "var(--danger-ink)", margin: "6px 0 0" }}>
              {editorError}
            </p>
          ) : null}
        </>
      ) : null}
    </Dialog>
  );
}
