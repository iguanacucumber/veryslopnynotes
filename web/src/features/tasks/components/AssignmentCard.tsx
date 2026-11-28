import { useId, type CSSProperties } from "react";
import { Card } from "../../../ui/components";
import {
  IconAttach,
  IconBook,
  IconCamera,
  IconCheck,
  IconSparkles,
} from "../../../ui/icons";
import { readableInk, relativeLongFr, subjectColor, tint } from "../../../lib/format";
import { subjectEmoji } from "../../../lib/subjectVisual";
import { useApp } from "../../../ui/AppContext";
import {
  assignmentCardText,
  assignmentHasAssistantMaterial,
  dueLabel,
  isAllDayDue,
  subjectDisplayFr,
  type Assignment,
  type AssignmentAttachment,
} from "../assignments";
import { cardActionFlags } from "../actions";
import type { HomeworkChatState } from "../HomeworkChat";

export function AssignmentCard({
  assignment,
  now,
  busy,
  assistantDisabled,
  assistantReasonId,
  manualReady,
  lessonReady,
  help,
  revisionBusy,
  assistantBusy,
  onToggle,
  onOpenAttachment,
  onHelp,
  onOpenPhotoChooser,
  onCloseHelp,
  onGenerateSheet,
}: {
  assignment: Assignment;
  now: number;
  busy: boolean;
  assistantDisabled: boolean;
  assistantReasonId?: string;
  manualReady: boolean;
  lessonReady: boolean;
  help: HomeworkChatState | null;
  revisionBusy: boolean;
  assistantBusy: boolean;
  onToggle: (next: boolean) => void;
  onOpenAttachment: (attachment: AssignmentAttachment) => void;
  onHelp: () => void;
  onOpenPhotoChooser: () => void;
  onCloseHelp: () => void;
  onGenerateSheet: () => void;
}) {
  const { dark } = useApp();
  const noMaterialId = useId();
  const text = assignmentCardText(assignment);
  const subjectBase = subjectColor(assignment.subject);
  const tinted = tint(subjectBase, dark ? 0.3 : -0.3);
  const due = isAllDayDue(assignment.dueDate)
    ? dueLabel(assignment.dueDate)
    : relativeLongFr(assignment.dueDate, now);
  // Sans consigne ni cours, l'aide TEXTE refuserait avant le modèle. La photo
  // reste disponible : c'est une source à part entière.
  const hasMaterial = assignmentHasAssistantMaterial(assignment, manualReady, lessonReady);
  const helpLoading = help?.loading === true;
  const hasPanel = help !== null;
  const { textOff, photoOff, sheetOff } = cardActionFlags({
    assistantDisabled,
    hasMaterial,
    hasPanel,
    helpLoading,
    helpPhoto: help?.photo === true,
    assistantBusy,
  });
  const offReason = assistantDisabled ? assistantReasonId : hasMaterial ? undefined : noMaterialId;

  return (
    <Card
      as="article"
      className={`task-card${assignment.done ? " task-card--done" : ""}`}
      style={{ "--task-tint": tinted, "--task-ink": readableInk(tinted) } as CSSProperties}
    >
      <div className="task-card__subject-row">
        <span className="task-card__emoji" aria-hidden="true">
          {subjectEmoji(assignment.subject)}
        </span>
        <span className="task-card__subject" style={{ color: tinted }}>
          {subjectDisplayFr(assignment.subject)}
          {assignment.attachments.length > 0 ? <IconAttach size={18} /> : null}
        </span>
        {due ? <span className="task-card__due">{due}</span> : null}
      </div>

      <div className="task-card__content">
        {text.title ? <p className="task-card__title">{text.title}</p> : null}
        {text.body ? <p className="task-card__body">{text.body}</p> : null}
      </div>

      {assignment.lessonContent ? (
        <p className="chip task-card__lesson">Cours : {assignment.lessonContent.title}</p>
      ) : null}

      {assignment.attachments.length > 0 ? (
        <div className="task-card__attachments">
          {assignment.attachments.map((attachment) => (
            <button
              key={attachment.id}
              type="button"
              className="task-card__attachment"
              aria-label={`Ouvrir la pièce jointe ${attachment.label}`}
              onClick={() => onOpenAttachment(attachment)}
            >
              <IconAttach size={18} />
              <span>{attachment.label}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="task-card__foot">
        <div className="task-card__actions">
          <button
            type="button"
            className="task-help"
            disabled={sheetOff}
            aria-describedby={offReason}
            aria-label={`Créer une fiche de révision pour ${assignment.title}`}
            onClick={onGenerateSheet}
          >
            <IconBook size={22} />
            {revisionBusy ? "Création…" : "Fiche de révision"}
          </button>
          <button
            type="button"
            className={`task-help${help && !help.photo ? " task-help--open" : ""}`}
            disabled={textOff}
            aria-describedby={offReason}
            aria-expanded={help !== null && !help.photo}
            aria-label={`${help && !help.photo ? "Fermer" : "Ouvrir"} l'aide devoirs pour ${assignment.title}`}
            onClick={help && !help.photo ? onCloseHelp : onHelp}
          >
            <IconSparkles size={22} />
            {help && !help.photo ? "Fermer" : "Aide"}
          </button>
          <button
            type="button"
            className={`task-help task-help--photo${help?.photo ? " task-help--open" : ""}`}
            disabled={photoOff}
            aria-describedby={assistantDisabled ? assistantReasonId : undefined}
            aria-expanded={help?.photo === true}
            aria-haspopup="dialog"
            aria-label={`${help?.photo ? "Fermer" : "Ouvrir"} la photo de l’énoncé pour ${assignment.title}`}
            onClick={help?.photo ? onCloseHelp : onOpenPhotoChooser}
          >
            <IconCamera size={22} />
            {help?.photo ? "Fermer" : "Photo"}
          </button>
        </div>
        <button
          type="button"
          aria-pressed={assignment.done}
          aria-label={`${assignment.done ? "Marquer à faire" : "Marquer fait"} : ${assignment.title}`}
          className={`task-check${assignment.done ? " task-check--done" : ""}`}
          disabled={busy}
          onClick={() => onToggle(!assignment.done)}
        >
          <IconCheck size={24} />
          {assignment.done ? <span>Terminé</span> : null}
        </button>
      </div>

      {assistantDisabled || hasMaterial ? null : (
        <p id={noMaterialId} className="tiny muted task-card__hint">
          Sans cours ni manuel, l’aide peut procéder quand même : la réponse sera alors non sourcée.
          Les photos de l’énoncé restent la source la plus fiable.
        </p>
      )}

    </Card>
  );
}
