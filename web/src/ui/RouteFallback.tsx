import { useEffect, useState } from "react";

/** État d’attente d’un écran de route. Le chunk vient du disque : en deçà de
 *  150 ms, rien ne s’affiche (pas de clignotement sur une navigation rapide).
 *  Au-delà, la carte discrète annonce le chargement ; la coquille reste montée,
 *  donc aucun saut de mise en page. */
export function RouteFallback() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 150);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <div className="card card--flat" role="status" aria-live="polite" aria-busy="true">
      <p className="t-body-m" style={{ margin: 0 }}>
        Chargement…
      </p>
    </div>
  );
}

/** Même attente pour les routes hors coquille (appairage) : la page garde les
 *  zones sûres et la cible `#main`. */
export function BareRouteFallback() {
  return (
    <div className="shell">
      <main id="main" tabIndex={-1} className="main main--bare">
        <RouteFallback />
      </main>
    </div>
  );
}
