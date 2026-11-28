# web/ — interface React de l'APK

Le frontend de l'application. Il est **embarqué localement** dans la WebView
Android (`android/app/src/main/assets/web/`), jamais chargé depuis un serveur.

## Règles

- **Aucun réseau depuis le JS.** `connect-src 'none'` ; pas de `fetch`, XHR,
  WebSocket, fonte distante ou image distante. Toute lecture/écriture passe par
  `src/bridge/client.ts`, qui appelle le Kotlin (`window.VSN.call`).
- **Aucun secret côté JS.** La session Pronote et la clé OpenRouter restent
  natives. Le pont ne renvoie que des payloads, des booléens et des messages.
- **Contenu Pronote = donnée.** Pas de `dangerouslySetInnerHTML`, pas de HTML
  construit depuis un payload.
- **Offline-first.** `useResource` affiche le cache avant le réseau et expose
  `stale` / `cause` / `error`. La cause (`offline`, `network`, `other`) et l'âge
  réel du cache sont affichés ; le réessai recharge la même requête sans
  masquer les données déjà lisibles.
- **Un payload, une requête.** Le payload est rattaché à sa requête (clé +
  query) : changer de requête (période, algorithme, semaine) l'invalide —
  l'écran montre un chargement, jamais les chiffres d'une autre requête
  (`src/lib/resource.ts`, #527).

## Développement

```sh
make dev            # Chromium + pont factice (src/bridge/mock.ts)
bun run typecheck:web
bun run build:web   # écrit dans android/app/src/main/assets/web/
make web-smoke      # smoke + axe (WCAG A/AA) + captures de référence
```

Le pont factice imite les payloads réels : les écrans se développent sans
téléphone ni session Pronote. Il est **développement seul** (#423) : le build de
production ne l'embarque pas, et un pont natif absent y est un échec bruyant
(aucune école fictive servie en silence).

## Structure

- `src/App.tsx` : routes (HashRouter) chargées à la demande (`lazy` + `Suspense`), porte de session ; `src/routes/*.tsx` : un écran par route.
- `src/smoke-routes.ts` : liste PURE des routes visitées par `make web-smoke` ; un test d'architecture la compare aux `<Route>` de `App.tsx` (#622).
- `src/ui/` : coquille (`AppShell.tsx`), contexte global (`AppContext.tsx`), composants communs (`components.tsx`), repli des routes (`RouteFallback.tsx`).
- `src/styles/tokens.css` : jetons de la palette par défaut (repli si le JS échoue).
- `src/styles/app.css` : feuille unique des styles, découpée dans `src/styles/app/` (l'ordre des imports fait la cascade).
- `src/lib/schemes.ts` : les 5 palettes (claire + sombre), posées en variables CSS sur `<html>`.
- `src/styles/liquid-glass.css`, `frutiger-aero.css`, `cyberpunk.css` : matières des palettes homonymes (verre, aero, néon), actives seulement par `data-scheme`.
- `src/features/*` : logique/parsers par écran ; sous-écrans dans `src/features/tasks/components/` et `src/features/course-notes/components/`.

## Contrat du pont

`src/bridge/types.ts` est la source des méthodes. Kotlin (`VsnBridge.kt`)
répond en JSON. Les formes de payload sont celles que les écrans Compose
lisaient déjà (`android/data/PronotePayloads.kt`) : ne pas inventer un nouveau
schéma par écran.

## Budget

- JS initial < 250 Ko gzip.
- Fontes : cinq sous-ensembles WOFF2 (400 à 800), **180 Ko gzip** au total et
  40 Ko par fichier, mesurés par `make web-build` ; 500/600/700 préchargées.
  Latin-1, Latin étendu A, ponctuation, flèches et maths ; régénérer avec
  `pyftsubset` depuis les TTF SN Pro (<https://github.com/supernotes/sn-pro>).
- Pas de bibliothèque de composants : CSS + composants maison.
- `prefers-reduced-motion` coupe les transitions.
- Mouvement (#336) : transitions de route par View Transition native
  (`src/ui/viewTransition.ts`, repli en navigation simple si l'API manque), et
  animations CSS en `transform`/`opacité` uniquement (testé).
- Couleurs : tout passe par les variables de `src/styles/tokens.css`, posées par
  `src/lib/schemes.ts` (5 palettes × clair/sombre). Aucune couleur en dur dans
  un écran : une palette retirée retombe sur la palette par défaut.
