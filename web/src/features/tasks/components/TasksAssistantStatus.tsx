import { Card } from "../../../ui/components";
import { IconSparkles } from "../../../ui/icons";
import { AiCostReminder } from "../../assistant/notices";

/** État de l'assistant pour toute la semaine : vérification, clé absente, ou
 *  rappel du coût. Le motif est partagé par les cartes via aria-describedby. */
export function TasksAssistantStatus({
  checking,
  disabled,
  reason,
  title,
  onOpenSettings,
}: {
  checking: boolean;
  disabled: boolean;
  reason: string;
  title: string;
  onOpenSettings: () => void;
}) {
  if (checking) {
    return (
      <Card className="tasks-assistant tasks-assistant--checking">
        <span className="tasks-assistant__icon" aria-hidden="true">
          <IconSparkles />
        </span>
        <div className="grow" role="status">
          <strong>Assistant devoirs</strong>
          <p className="t-body-m muted" style={{ margin: "2px 0 0" }} id="tasks-assistant-reason">
            {reason}
          </p>
        </div>
      </Card>
    );
  }

  if (disabled) {
    return (
      <Card className="tasks-assistant">
        <span className="tasks-assistant__icon" aria-hidden="true">
          <IconSparkles />
        </span>
        <div className="grow" role="note">
          <strong>{title}</strong>
          <p className="t-body-m muted" style={{ margin: "2px 0 0" }} id="tasks-assistant-reason">
            {reason}
          </p>
          <button
            type="button"
            className="btn btn--ghost btn--small tasks-assistant__action"
            onClick={onOpenSettings}
          >
            Ouvrir les réglages
          </button>
        </div>
      </Card>
    );
  }

  return (
    <p className="tiny muted tasks-assistant__cost">
      <AiCostReminder />
    </p>
  );
}
