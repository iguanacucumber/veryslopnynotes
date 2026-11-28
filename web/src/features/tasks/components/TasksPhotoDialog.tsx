import { Dialog } from "../../../ui/Dialog";
import { IconCamera, IconImage } from "../../../ui/icons";
import { AI_VISION_RETENTION_NOTE } from "../../assistant/consent";
import { AiCostReminder } from "../../assistant/notices";

/** Choix de la source photo : un seul dialogue pour la semaine. */
export function TasksPhotoDialog({
  open,
  onClose,
  onChoose,
}: {
  open: boolean;
  onClose: () => void;
  onChoose: (source: "camera" | "gallery") => void;
}) {
  return (
    <Dialog
      open={open}
      title="Photos de l’énoncé"
      description="Jusqu’à 3 photos depuis la galerie, ou une avec l’appareil photo. L’app efface sa copie locale après préparation ; la photo part ensuite à OpenRouter avec ta clé."
      icon={<IconCamera size={20} />}
      onClose={onClose}
      actions={
        <button type="button" className="btn btn--ghost btn--small" onClick={onClose}>
          Annuler
        </button>
      }
    >
      {open ? (
        <div className="photo-choices">
          <button
            type="button"
            className="photo-choice"
            data-autofocus
            onClick={() => onChoose("camera")}
          >
            <span className="photo-choice__icon" aria-hidden="true">
              <IconCamera size={20} />
            </span>
            <span>Prendre une photo</span>
          </button>
          <button type="button" className="photo-choice" onClick={() => onChoose("gallery")}>
            <span className="photo-choice__icon" aria-hidden="true">
              <IconImage size={20} />
            </span>
            <span>Choisir des images</span>
          </button>
        </div>
      ) : null}
      <p className="tiny muted">{AI_VISION_RETENTION_NOTE}</p>
      <p className="tiny muted">
        <AiCostReminder short />
      </p>
    </Dialog>
  );
}
