import { Card, ListRow, SubjectMark } from "../../../ui/components";
import { IconBook, IconCamera, IconPlus } from "../../../ui/icons";
import type { LessonSubject } from "../../../bridge/types";
import { dayLabel, manualStatus } from "../model";

/** Carte d'une matière qui a déjà des cours. */
export function CourseNotesSubjectCard({
  subject,
  manualBusy,
  photoBusy,
  onToggleManual,
  onOpenNote,
  onNewNote,
  onOpenPhoto,
}: {
  subject: LessonSubject;
  manualBusy: boolean;
  photoBusy: string | null;
  onToggleManual: (enabled: boolean) => void;
  onOpenNote: (id: string) => void;
  onNewNote: () => void;
  onOpenPhoto: () => void;
}) {
  const status = manualStatus(subject);
  return (
    <Card as="article" className="course-notes-subject">
      <div className="course-notes-subject__head">
        <div className="grow">
          <div className="course-notes-subject__title-row">
            <SubjectMark subject={subject.subject} size={12} />
            <h2 className="course-notes-subject__title">{subject.subject}</h2>
          </div>
          <span className="course-notes-subject__meta">
            <span className={`course-notes-status course-notes-status--${status.tone}`}>{status.label}</span>
            <span className="t-caption muted">
              {subject.notes.length} cours
            </span>
          </span>
        </div>
      </div>

      <div className="course-notes-manual">
        <label className="course-notes-manual__label">
          <input
            type="checkbox"
            checked={subject.manualEnabled}
            disabled={manualBusy}
            onChange={(event) => onToggleManual(event.target.checked)}
          />
          <span className="tiny">Utiliser le manuel</span>
        </label>
      </div>

      <div className="rows course-notes-subject__notes">
        {subject.notes.map((note) => (
          <ListRow
            key={note.id}
            leading={
              <span className="course-notes-note-icon" aria-hidden="true">
                <IconBook size={16} />
              </span>
            }
            title={note.title}
            subtitle={`${dayLabel(note.createdAt)} · ${note.chars} caractères`}
            onClick={() => onOpenNote(note.id)}
          />
        ))}
      </div>

      <div className="course-notes-subject__actions">
        <button type="button" className="btn btn--small" onClick={onNewNote}>
          <IconPlus size={16} />
          Ajouter un cours
        </button>
        <button
          type="button"
          className="btn btn--ghost btn--small"
          disabled={photoBusy !== null}
          aria-label={`Ajouter une photo de cours pour ${subject.subject}`}
          onClick={onOpenPhoto}
        >
          <IconCamera size={16} />
          {photoBusy === subject.subject ? "Transcription…" : "Photo"}
        </button>
      </div>
    </Card>
  );
}
