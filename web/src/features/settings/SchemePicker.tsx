import { useRef, type KeyboardEvent } from "react";
import { paletteOf, SCHEMES } from "../../lib/schemes";
import { useApp } from "../../ui/AppContext";
import { IconCheck } from "../../ui/icons";

/** Indice radio suivant pour un groupe de boutons `role="radio"` : flèches
 *  circulaires, Home/End. `null` laisse la touche au navigateur. */
export function nextRadioIndex(current: number, key: string, length: number): number | null {
  if (length <= 0 || current < 0) return null;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (current + 1) % length;
    case "ArrowLeft":
    case "ArrowUp":
      return (current - 1 + length) % length;
    case "Home":
      return 0;
    case "End":
      return length - 1;
    default:
      return null;
  }
}

/** L'aperçu vient de la même table que les variables CSS : il montre ce que l'écran affichera. */
export function SchemePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { dark } = useApp();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  // Un groupe radio est UN arrêt de tabulation : les flèches changent le
  // choix et déplacent le focus, comme des radios natifs.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const current = SCHEMES.findIndex((scheme) => scheme.id === value);
    const next = nextRadioIndex(current, event.key, SCHEMES.length);
    if (next === null) return;
    event.preventDefault();
    onChange(SCHEMES[next]!.id);
    buttons.current[next]?.focus();
  }

  return (
    <div
      className="scheme-grid"
      role="radiogroup"
      aria-label="Palette de couleurs"
      onKeyDown={onKeyDown}
    >
      {SCHEMES.map((scheme, index) => {
        const palette = paletteOf(scheme.id, dark);
        const active = scheme.id === value;
        return (
          <button
            key={scheme.id}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            className={`scheme-card${active ? " scheme-card--active" : ""}`}
            onClick={() => onChange(scheme.id)}
          >
            <span
              className="scheme-card__preview"
              aria-hidden="true"
              style={{
                background: palette.page,
                border: `1px solid ${palette.surfaceContainer}`,
              }}
            >
              <span
                className="scheme-card__sheet"
                style={{
                  background: palette.surface,
                  border: `1px solid ${palette.surfaceContainer}`,
                }}
              >
                <span className="scheme-card__dot" style={{ background: palette.brand }} />
                <span className="scheme-card__rows">
                  <span className="scheme-card__row" style={{ background: palette.ink }} />
                  <span className="scheme-card__row scheme-card__row--thin" style={{ background: palette.ink }} />
                </span>
              </span>
            </span>
            <span className="scheme-card__text">
              <span className="scheme-card__label">{scheme.label}</span>
              {active ? (
                <span className="scheme-card__check" aria-hidden="true">
                  <IconCheck size={14} />
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
