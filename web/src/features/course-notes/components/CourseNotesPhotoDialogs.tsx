import { Dialog } from "../../../ui/Dialog";
import { IconCamera, IconImage, IconWarning } from "../../../ui/icons";
import { AI_VISION_RETENTION_NOTE } from "../../assistant/consent";
import type { PhotoIssue, PhotoSource } from "../model";

/** Les trois surfaces photo : choix de la source, transcription, échec. */
export function CourseNotesPhotoDialogs({
  photoTarget,
  photoBusy,
  photoIssue,
  progressOpen,
  onCloseChooser,
  onChoose,
  onRetry,
  onCloseIssue,
}: {
  photoTarget: string | null;
  photoBusy: string | null;
  photoIssue: PhotoIssue | null;
  progressOpen: boolean;
  onCloseChooser: () => void;
  onChoose: (source: PhotoSource) => void;
  onRetry: () => void;
  onCloseIssue: () => void;
}) {
  return (
    <>
      <Dialog
        open={photoTarget !== null}
        title="Photo de cours"
        description={
          photoTarget
            ? `${photoTarget} · La photo part à OpenRouter pour transcription ; sa copie locale est effacée après préparation. Le texte revient ici pour relecture.`
            : undefined
        }
        busy={photoBusy !== null}
        onClose={onCloseChooser}
        actions={
          <button
            type="button"
            className="btn btn--ghost btn--small"
            disabled={photoBusy !== null}
            onClick={onCloseChooser}
          >
            Annuler
          </button>
        }
      >
        <div className="photo-choices">
          <button
            type="button"
            className="photo-choice"
            data-autofocus
            disabled={photoBusy !== null}
            onClick={() => onChoose("camera")}
          >
            <span className="photo-choice__icon" aria-hidden="true">
              <IconCamera size={20} />
            </span>
            <span>Prendre une photo</span>
          </button>
          <button
            type="button"
            className="photo-choice"
            disabled={photoBusy !== null}
            onClick={() => onChoose("gallery")}
          >
            <span className="photo-choice__icon" aria-hidden="true">
              <IconImage size={20} />
            </span>
            <span>Choisir une image</span>
          </button>
        </div>
        <p className="tiny muted" style={{ margin: "10px 0 0" }}>
          {AI_VISION_RETENTION_NOTE}
        </p>
      </Dialog>

      <Dialog
        open={progressOpen}
        title="Transcription de la photo"
        description={
          photoBusy
            ? `${photoBusy} · La photo est envoyée à OpenRouter pour lecture ; sa copie locale sera effacée après préparation. Le texte reviendra ici pour relecture.`
            : undefined
        }
        busy
        onClose={() => undefined}
        actions={null}
      >
        <p className="course-notes-photo-progress" role="status">
          <span className="spinner" aria-hidden="true" />
          <span>Lecture de la photo…</span>
        </p>
      </Dialog>

      <Dialog
        open={photoIssue !== null}
        role="alertdialog"
        title="Photo non transcrite"
        description={photoIssue?.message}
        icon={<IconWarning size={20} />}
        onClose={onCloseIssue}
        actions={
          <>
            <button type="button" className="btn btn--ghost btn--small" onClick={onCloseIssue}>
              Fermer
            </button>
            <button type="button" className="btn btn--small" onClick={onRetry}>
              Réessayer
            </button>
          </>
        }
      >
        <p className="tiny muted" style={{ margin: "8px 0 0" }}>
          La copie locale de la photo n’a pas été gardée. Une photo plus nette, cadrée sur la page,
          a plus de chances d’aboutir.
        </p>
      </Dialog>
    </>
  );
}
