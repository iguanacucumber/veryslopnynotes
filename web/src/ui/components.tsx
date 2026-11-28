import { useId, useRef, type CSSProperties, type ReactNode } from "react";
import { freshnessLabel, type FreshnessCause } from "../lib/freshness";
import { subjectColor, tint, weekStatusFr } from "../lib/format";
import { createRetryGate } from "../lib/refresh";
import { useNow } from "../lib/useNow";
import { subjectEmoji } from "../lib/subjectVisual";
import { IconChevronLeft, IconChevronRight, IconClose, IconSearch, IconWarning } from "./icons";

export function Page({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`stack ${className}`}>{children}</div>;
}

export function PageHeading({
  title,
  eyebrow,
  action,
}: {
  title: string;
  eyebrow?: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div className="page-heading__text">
        <h2 className="page-heading__title">{title}</h2>
        {eyebrow ? <span className="page-heading__eyebrow">{eyebrow}</span> : null}
      </div>
      {action ? <div className="page-heading__action">{action}</div> : null}
    </div>
  );
}

/** Barre de recherche Papillon : capsule `item`, icône 24 px, texte 16 / 600.
 *  Le bouton d'effacement n'apparaît qu'avec du texte, jamais un bouton mort. */
export function SearchField({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  const id = useId();
  return (
    <div className="search-field" role="search">
      <IconSearch size={22} className="search-field__icon" />
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="search"
        value={value}
        placeholder={placeholder}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
      {value ? (
        <button
          type="button"
          className="search-field__clear"
          aria-label="Effacer la recherche"
          onClick={() => onChange("")}
        >
          <IconClose size={18} />
        </button>
      ) : null}
    </div>
  );
}

/** `weeks` = écart avec la semaine de `now` (0 = courante) : le libellé dit
 *  d'où l'on vient ; le clic ramène à la semaine courante. */
export function WeekNavigator({
  label,
  detail,
  weeks,
  onPrevious,
  onNext,
  onToday,
}: {
  label: string;
  detail?: string;
  weeks: number;
  onPrevious: () => void;
  onNext: () => void;
  onToday: () => void;
}) {
  const current = weeks === 0;
  const status = weekStatusFr(weeks);
  return (
    <Card className="week-nav">
      <div className="week-nav__row">
        <button type="button" className="week-nav__arrow" aria-label="Semaine précédente" onClick={onPrevious}>
          <IconChevronLeft />
        </button>
        <button
          type="button"
          className="week-nav__today"
          onClick={onToday}
          disabled={current}
          title={current ? "Semaine courante" : `${status} — revenir à la semaine courante`}
        >
          <strong className="week-nav__label">{label}</strong>
          {detail ? <span className="week-nav__detail">{detail}</span> : null}
          <span className="sr-only">
            {current ? " — semaine courante" : ` — ${status}, revenir à la semaine courante`}
          </span>
        </button>
        <button type="button" className="week-nav__arrow" aria-label="Semaine suivante" onClick={onNext}>
          <IconChevronRight />
        </button>
      </div>
    </Card>
  );
}

export function Rows({ children }: { children: ReactNode }) {
  return (
    <Card className="card--flat">
      <div className="rows">{children}</div>
    </Card>
  );
}

export function ListRow({
  title,
  subtitle,
  onClick,
  leading,
  trailing,
  danger = false,
  ariaLabel,
}: {
  title: string;
  subtitle?: string;
  onClick: () => void;
  leading?: ReactNode;
  trailing?: ReactNode;
  danger?: boolean;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      className={`list-row${danger ? " list-row--danger" : ""}`}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {leading ? <span className="list-row__leading">{leading}</span> : null}
      <span className="grow">
        <span className="list-row__title">{title}</span>
        {subtitle ? <span className="list-row__subtitle">{subtitle}</span> : null}
      </span>
      {trailing === undefined ? <IconChevronRight size={18} /> : trailing}
    </button>
  );
}

export function Section({
  id,
  title,
  action,
  children,
}: {
  id?: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id}>
      <div className="section-title">
        <h2 className="section-title__heading">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Card({
  children,
  className = "",
  as = "div",
  style,
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "article" | "button";
  style?: CSSProperties;
}) {
  if (as === "button") {
    return (
      <button
        type="button"
        className={`card ${className}`}
        style={{ textAlign: "left", width: "100%", ...style }}
      >
        {children}
      </button>
    );
  }
  if (as === "article") {
    return (
      <article className={`card ${className}`} style={style}>
        {children}
      </article>
    );
  }
  return (
    <div className={`card ${className}`} style={style}>
      {children}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon?: ReactNode;
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      {icon ? (
        <span className="empty__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <strong className="t-title">{title}</strong>
      {body ? <span className="t-body-m">{body}</span> : null}
      {action}
    </div>
  );
}

export function Loading({ label = "Chargement…" }: { label?: string }) {
  return (
    <div className="empty" role="status" aria-live="polite">
      <span className="spinner" />
      <span>{label}</span>
    </div>
  );
}

/** Le bouton peut disparaître avec son alerte : le focus va à `#main`, jamais
 *  au `body`. `preventScroll` garde la position de lecture. */
export function focusAfterRetry(doc: Document | null = typeof document === "undefined" ? null : document): void {
  doc?.getElementById("main")?.focus({ preventScroll: true });
}

/** Un seul réessai par geste : double clic et double tap ne doublent pas la
 *  lecture, et le focus ne retombe pas sur `body` quand l'alerte disparaît. */
export function RetryButton({
  onRetry,
  label = "Réessayer",
  busy = false,
  className = "btn btn--small",
}: {
  onRetry: () => void;
  label?: string;
  busy?: boolean;
  className?: string;
}) {
  const gate = useRef(createRetryGate());
  const fire = () => {
    if (!gate.current()) return;
    onRetry();
    focusAfterRetry();
  };
  return (
    <button type="button" className={className} disabled={busy} aria-busy={busy} onClick={fire}>
      {label}
    </button>
  );
}

/** État d'un cache : la cause quand elle est connue, puis l'âge RÉEL de la
 *  donnée. Le libellé « hors-ligne » n'apparaît plus pour un simple TTL
 *  dépassé : le réseau de l'appareil ne prouve pas que l'établissement a
 *  répondu. `onRetry` recharge la même requête, cache affiché pendant l'essai. */
export function StaleBadge({
  fetchedAt,
  cause = null,
  label,
  now,
  onRetry,
}: {
  fetchedAt?: number;
  cause?: FreshnessCause | null;
  label?: string;
  now?: number;
  onRetry?: () => void;
}) {
  const tick = useNow();
  const text = freshnessLabel({
    fetchedAt,
    cause,
    now: now ?? tick,
    fallback: label ?? "fraîcheur inconnue",
  });
  return (
    <>
      <span className="stale">{text}</span>
      {onRetry ? (
        <RetryButton
          onRetry={onRetry}
          label="Actualiser"
          className="btn btn--ghost btn--small"
        />
      ) : null}
    </>
  );
}

/** Erreur LATÉRALE (une section manque, le reste est affiché) : le message
 *  reste lisible et réessayable, sans le titre « impossible d'afficher ». */
export function ErrorLine({
  message,
  onRetry,
  busy = false,
}: {
  message: string;
  onRetry?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="row row--wrap" role="status">
      <span className="tiny grow" style={{ color: "var(--danger-ink)" }}>
        {message}
      </span>
      {onRetry ? (
        <RetryButton
          onRetry={onRetry}
          label="Réessayer"
          busy={busy}
          className="btn btn--ghost btn--small"
        />
      ) : null}
    </div>
  );
}

/** Donnée périmée AFFICHÉE : une ligne d'état, jamais une alerte « impossible
 *  d'afficher » qui contredirait ce qui est à l'écran. */
export function CacheNotice({
  message,
  onRetry,
  busy = false,
}: {
  message: string;
  onRetry?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="row row--wrap" role="status">
      <span className="tiny muted grow">Affichage du cache · {message}</span>
      {onRetry ? (
        <RetryButton
          onRetry={onRetry}
          label="Actualiser"
          busy={busy}
          className="btn btn--ghost btn--small"
        />
      ) : null}
    </div>
  );
}

export function ErrorBox({
  message,
  onRetry,
  retryLabel = "Réessayer",
  busy = false,
  children,
}: {
  message: string;
  /** Bouton de reprise standard ; le focus passe à `#main` après le geste. */
  onRetry?: () => void;
  retryLabel?: string;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="card card--danger" role="alert">
      <div className="row" style={{ alignItems: "flex-start" }}>
        <span style={{ color: "var(--danger-ink)" }}>
          <IconWarning />
        </span>
        <div className="grow">
          <strong>Impossible d’afficher cette donnée</strong>
          <p className="t-body-m muted" style={{ margin: "4px 0 0" }}>
            {message}
          </p>
          {onRetry || children ? (
            <div className="error-box__actions">
              {onRetry ? <RetryButton onRetry={onRetry} label={retryLabel} busy={busy} /> : null}
              {children}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Une couleur personnalisée passe par le MÊME rendu que le reste de l'app :
 *  fond teinté + encre dérivée, jamais un aplat avec du texte blanc. */
export function SubjectBadge({
  subject,
  color,
  emoji,
  size = 40,
  dark = false,
  className = "",
}: {
  subject: string;
  color?: string;
  emoji?: string;
  size?: number;
  dark?: boolean;
  className?: string;
}) {
  const base = color ?? subjectColor(subject);
  return (
    <span
      className={`subject-avatar ${className}`.trim()}
      aria-hidden="true"
      data-subject-avatar=""
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(10, Math.round(size * 0.32)),
        background: tint(base, dark ? -0.68 : 0.86),
        color: tint(base, dark ? 0.55 : -0.5),
        fontSize: Math.round(size * 0.46),
      }}
    >
      {emoji || subjectEmoji(subject)}
    </span>
  );
}

export function SubjectMark({ subject, size = 10 }: { subject: string; size?: number }) {
  return (
    <span
      className="subject-mark"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: 3,
        background: subjectColor(subject),
      }}
    />
  );
}

export function Avatar({ name, size = 40, src }: { name: string; size?: number; src?: string | null }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        border: 0,
        background: src ? "transparent" : "var(--brand-pale)",
        color: src ? "var(--ink-soft)" : "var(--brand-deep)",
        fontWeight: 700,
        letterSpacing: "0.02em",
        fontSize: size * 0.32,
        overflow: "hidden",
        flex: "0 0 auto",
      }}
    >
      {src ? <img src={src} alt="" width={size} height={size} style={{ objectFit: "cover" }} /> : initials || "?"}
    </span>
  );
}

export function Divider() {
  return <div className="divider" role="presentation" />;
}
