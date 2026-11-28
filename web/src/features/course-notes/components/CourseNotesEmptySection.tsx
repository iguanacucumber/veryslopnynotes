import { Card, Section, SubjectMark } from "../../../ui/components";
import { IconCamera, IconPlus } from "../../../ui/icons";
import type { LessonSubject } from "../../../bridge/types";

/** Matières sans cours : des lignes compactes, pas des cartes. */
export function CourseNotesEmptySection({
  subjects,
  photoBusy,
  onOpenPhoto,
  onNewNote,
}: {
  subjects: LessonSubject[];
  photoBusy: string | null;
  onOpenPhoto: (subject: string) => void;
  onNewNote: (subject: string) => void;
}) {
  return (
    <Section
      title="Sans cours"
      action={<span className="tiny muted">{subjects.length}</span>}
    >
      <p className="tiny muted course-notes-empty-hint">Une photo ou un cours écrit pour démarrer.</p>
      <Card className="card--flat">
        <div className="course-notes-empty-list">
          {subjects.map((subject) => (
            <div key={subject.subject} className="course-notes-empty-row">
              <SubjectMark subject={subject.subject} size={10} />
              <span className="grow course-notes-empty-row__name">{subject.subject}</span>
              <div className="course-notes-empty-row__actions">
                <button
                  type="button"
                  className="icon-btn"
                  disabled={photoBusy !== null}
                  aria-label={`Ajouter une photo de cours pour ${subject.subject}`}
                  onClick={() => onOpenPhoto(subject.subject)}
                >
                  <IconCamera size={18} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Ajouter un cours écrit pour ${subject.subject}`}
                  onClick={() => onNewNote(subject.subject)}
                >
                  <IconPlus size={18} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </Section>
  );
}
