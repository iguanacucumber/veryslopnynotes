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

### Scénarios de démonstration

Le pont factice couvre les états utiles aux captures et aux tests. Il ne sert
que `bun run dev:web` et les harnais Playwright : le bundle de l'APK ne
l'importe jamais (voir plus bas).

| Scénario | Effet |
| --- | --- |
| `normal` | données de démonstration complètes (défaut) |
| `empty` | ressources et messagerie vides ; les onglets restent disponibles |
| `error` | lectures en erreur (`cause: other`), sans payload |
| `offline` | lectures hors-ligne (`cause: offline`) et session annoncée hors-ligne |
| `slow` | cache absent, lectures retardées de `DEMO_SLOW_MS` (1,2 s) |
| `expired` | les lectures répondent 401 (`auth_required`) ; la reconnexion démo rétablit la session |

Le profil et les capacités restent servis (la navigation garde ses onglets) ;
le cahier de cours et les fiches de révision restent locaux, hors scénario.

Forcer un scénario, au choix :

- **URL** : `http://localhost:5173/?demo=empty#/grades`. La query placée après
  le hash (`#/grades?demo=empty`) est aussi reconnue.
- **localStorage** : `localStorage.setItem("vsn:demo:scenario", "offline")`
  puis recharger. Supprimer la clé (ou `?demo=normal`) revient à `normal`.
- **Tests** : `setMockScenario("empty")` ; `setMockScenario(null)` rend la main
  à l'URL. La query prime sur le stockage ; une valeur inconnue est ignorée.

Les données sont **figées** sur la semaine du lundi 19 octobre 2026
(`DEMO_NOW`, avant le premier cours). Aucun horodatage du pont ne dépend de
`Date.now()` : les captures Playwright fixent l'horloge et les tests
comparent deux lectures identiques. Seul `weekStart` recale l'emploi du temps
sur la semaine demandée.

### Routes

Toutes les routes sont des routes `HashRouter` (`#/chemin`).

| Route | Écran |
| --- | --- |
| `/` | accueil (notes, devoirs, emploi du temps) |
| `/calendar` | emploi du temps |
| `/grades` | notes et moyennes |
| `/tasks` | devoirs |
| `/profile` | profil et comptes |
| `/settings` | réglages |
| `/help` | aide |
| `/about`, `/licenses` | à propos et licences |
| `/messages` | messagerie |
| `/messages/new` | nouvelle discussion |
| `/messages/:id` | fil de discussion |
| `/attendance` | vie scolaire (absences, retards) |
| `/sanctions` | sanctions |
| `/news` | actualités |
| `/canteen` | cantine |
| `/alerts` | alertes de sécurité |
| `/revision-sheets` | fiches de révision |
| `/course-notes` | cahier de cours |
| `/prof` | professeur IA |
| `/fiches`, `/cahier` | alias vers les deux écrans ci-dessus |
| `/pairing` | appairage, hors de la coquille |

### Hors production

`client.ts` n'importe le pont factice que dans la branche
`import.meta.env.DEV`, par un import dynamique. `web/vite.config.ts` force
`NODE_ENV=production` pour tout build, et
`tests/architecture/web-mock.test.ts` relit le bundle réellement embarqué
(`android/app/src/main/assets/web/`) : les marqueurs `DUPONT`, `méthode
factice inconnue`, `demo.school.invalid` et `vsn:demo:scenario` doivent en
être absents. `bun run build:web` est donc la preuve, pas la promesse.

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

- JS initial < 250 Ko gzip ; **Chromium 111+** (`color-mix()` porte les
  palettes, test `tests/architecture/webview-compat.test.ts`).
- Mesure du test : scripts de `index.html`, entrée, chunks partagés et accueil
  (`src/routes/index.tsx`) lus dans le manifeste Vite, soit **127,8 Ko gzip
  (381,4 Ko brut)** ; seuil **160 Ko gzip** (#1261, marge ~25 % pour une montée
  de version, pas pour une route réimportée), vérifié par
  `tests/architecture/bundle-budget.test.ts`.
- Fontes : cinq sous-ensembles WOFF2 (400 à 800), **165 Ko gzip** au total,
  34 Ko max par fichier, mesurés par `make web-build` ; 500/600/700 préchargées.
  Latin-1, étendu A, ponctuation, flèches et maths ; régénérés avec
  `pyftsubset` (TTF SN Pro, dépôt `supernotes/sn-pro`).
- Pas de bibliothèque de composants : CSS maison.
- `prefers-reduced-motion` coupe les transitions.
- Mouvement (#336) : transitions de route par View Transition native
  (`src/ui/viewTransition.ts`, repli sans animation), et animations CSS en
  `transform`/opacité uniquement (testé).
- Couleurs : variables de `src/styles/tokens.css`, posées par
  `src/lib/schemes.ts` (5 palettes × clair/sombre). Aucune couleur en dur ;
  palette retirée = palette par défaut.
