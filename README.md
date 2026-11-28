<p align="center">
  <img src="docs/assets/logo.svg" alt="Icône de veryslopnynotes" width="92">
</p>

<h1 align="center">veryslopnynotes</h1>

<p align="center"><strong>Ton Pronote. Ta session. Rien que toi.</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="Licence : GPL-3.0-only" src="https://img.shields.io/badge/license-GPL--3.0--only-blue.svg"></a>
  <a href="shared/contracts/api.openapi.yaml"><img alt="Contracts 0.11.0" src="https://img.shields.io/badge/contracts-0.11.0-blue.svg"></a>
  <a href="https://bun.sh"><img alt="Bun 1.4.5" src="https://img.shields.io/badge/bun-1.4.5-f9f1de.svg"></a>
  <img alt="Android 8.0+" src="https://img.shields.io/badge/Android-8.0%2B-3DDC84?logo=android&logoColor=white">
</p>

<p align="center">
  <a href="#aperçu">Aperçu</a> ·
  <a href="#fonctionnalités">Fonctionnalités</a> ·
  <a href="#démarrer">Démarrer</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#vie-privée">Vie privée</a> ·
  <a href="#limites">Limites</a>
</p>

<p align="center">
  <img src="docs/assets/ecrans.webp" alt="Trois écrans de l'app en thème sombre : accueil, emploi du temps et notes" width="1000">
</p>

Un client Android open source pour Pronote, local d'abord. L'app parle
directement à l'établissement, chiffre la session sur l'appareil et rend notes,
devoirs, emploi du temps, messages, vie scolaire, cantine et révisions
consultables hors ligne. Pas de compte chez le projet, pas de publicité, pas de
télémétrie.

> **Pas encore de release.** Le projet est en développement (`versionName`
> `0.1.0`). Aucun APK public, tag ou lien de téléchargement n'existe aujourd'hui.
> La page [Releases](https://github.com/iguanacucumber/veryslopnynotes/releases)
> sera la seule source officielle.

## Aperçu

<p align="center">
  <img src="docs/assets/ecran-accueil.webp" alt="Accueil : cours du jour, moyenne et devoirs à venir" width="250">
  <img src="docs/assets/ecran-cours.webp" alt="Emploi du temps : semaine, cours en cours et prochain cours" width="250">
  <img src="docs/assets/ecran-notes.webp" alt="Notes : moyenne générale, graphique et dernières notes" width="250">
</p>
<p align="center">
  <img src="docs/assets/ecran-devoirs.webp" alt="Devoirs : tâches de la semaine, pièces jointes et actions" width="250">
  <img src="docs/assets/ecran-messages.webp" alt="Messagerie : discussions avec les professeurs" width="250">
  <img src="docs/assets/ecran-revisions.webp" alt="Révisions : fiche générée, marqueur IA et export PDF" width="250">
</p>

## Fonctionnalités

| Écran | Ce qu'on y trouve |
|---|---|
| **Accueil** | Cours du jour, moyenne générale, devoirs à venir |
| **Emploi du temps** | Semaine par semaine, salles, professeurs, cours annulés ou déplacés |
| **Notes** | Moyennes par période et par matière, graphique, détail des évaluations |
| **Tâches** | Devoirs de la semaine, pièces jointes, aide aux devoirs facultative |
| **Messagerie et vie scolaire** | Fils de discussion, absences, retards, sanctions, alertes |
| **Révisions et cahier** | Fiches générées par l'assistant, export PDF, notes de cours et photos |
| **Cantine et actualités** | Menus et publications de l'établissement |

Tout ce qui a été lu reste consultable hors ligne : le cache s'affiche avant le
réseau, avec son âge et un bouton pour réessayer. Cinq palettes, en clair et
en sombre.

## Démarrer

### Utiliser l'app

Aucune release signée n'est publiée : le seul chemin aujourd'hui est de
construire l'APK toi-même (voir ci-dessous). La page
[Releases](https://github.com/iguanacucumber/veryslopnynotes/releases) sera la
seule source officielle dès qu'une version sortira.

Quand une release sortira : télécharge l'APK, vérifie le SHA-256 et le
certificat, puis installe-le. N'installe qu'un APK **release signé** : un APK
debug ne reçoit pas les mises à jour.

```bash
sha256sum veryslopnynotes-<version>.apk
apksigner verify --print-certs veryslopnynotes-<version>.apk
```

<details>
<summary>Canal bêta, downgrade et perte de données</summary>

L'app ne vérifie pas les mises à jour. Installe la nouvelle release par-dessus,
avec le même certificat. Android refuse un certificat différent : passer d'un
APK debug à un release demande une désinstallation.

### Canal bêta

Les tags `vX.Y.Z-beta.N` sont des pré-releases signées avec la même clé. Bêta →
bêta et bêta → finale s'installent sans perte. Revenir à une version
antérieure est un **downgrade** : Android le refuse.

Une désinstallation efface la session, le cache, la clé OpenRouter, les
conversations IA, les pièces jointes et les préférences. Exporte d'abord une
copie depuis Réglages (elle n'est pas réimportable), puis ressaisis le QR/PIN
et la clé.

</details>

### Développer

Prérequis : **Bun 1.4.5** ; **JDK 17–21** et **SDK Android 37** ; **`kotlinc`**
et un `java` dans le `PATH` pour la parité TS ↔ Kotlin.

```bash
bun install
make dev               # interface + pont factice, sans téléphone
make check-fast        # boucle rapide : saute Kotlin et audit
make check             # gate complet, autorité avant PR
make buildDebugApk     # APK debug
make updateApkToPhone  # installe l'APK debug sur le téléphone branché
make buildRelApk       # APK release signé, clé hors dépôt
```

Le pont factice (`web/src/bridge/mock.ts`) imite les payloads réels : les écrans
se développent sans session Pronote. Il n'est jamais embarqué dans le build de
production. `make check-fast` ne remplace pas `make check`.

Docs : [`AGENTS.md`](AGENTS.md) (workflow), [`docs/architecture/BUILD.md`](docs/architecture/BUILD.md)
(étapes du gate), modules [`android/README.md`](android/README.md),
[`web/README.md`](web/README.md), [`server/README.md`](server/README.md), et
invariants [`I1–I36`](docs/architecture/INVARIANTS.md).

## Architecture

Tout tourne sur le téléphone. Le seul flux scolaire va du client
`android/pronote/` à l'établissement ; l'assistant appelle OpenRouter
directement, avec la clé de l'appareil. Le serveur du projet ne sert qu'au
scraper facultatif.

| Couche | Rôle |
|---|---|
| `android/pronote/` | Client Pronote direct, file de requêtes, aucune autre sortie scolaire |
| `android/data/` | Session chiffrée, cache hors ligne, pièces jointes, purge par compte |
| `android/core/` | Logique pure, allowlist du scraper, aucune I/O |
| `android/app/` | Activity, WebView, pont natif |
| `web/` | Interface React embarquée, sans réseau |
| `server/` | Scraper facultatif (manuels, pages web publiques), hors du flux Pronote et IA |
| `shared/contracts/` | Contrat OpenAPI des routes du scraper |

## Vie privée

L'assistant est facultatif. Sans consentement explicite et sans clé, aucun
appel n'est fait. L'écran demande 18 ans ou plus, ou l'accord d'un représentant
légal avec un compte OpenRouter géré par un adulte.

<p align="center">
  <img src="docs/assets/flux.svg" alt="Le téléphone parle directement à l'établissement ; aucun serveur du projet. OpenRouter n'est contacté qu'avec ton accord." width="1000">
</p>

- La session Pronote et la clé OpenRouter sont chiffrées sur l'appareil. La clé
  part directement à OpenRouter, jamais à un serveur du projet.
- L'aperçu de consentement liste ce qui peut être envoyé : question, cours,
  extraits, pièces jointes, photos. Les messages Pronote n'en font pas partie.
- Les données scolaires ne passent par un serveur du projet, ni par un relais. Pas de compte
  chez le projet, pas de publicité, pas de télémétrie, pas de rapport de crash
  automatique.
- OpenRouter et ses fournisseurs peuvent conserver les demandes selon leurs
  politiques. Une réponse peut être fausse ; rien ne s'applique sans ton geste.
- Déconnexion ou changement de compte : purge du cache, des fiches, des
  préférences et des pièces jointes. « Supprimer toutes mes données » emporte
  aussi le consentement, l'adresse du scraper et les exports.

Scraper facultatif : [`server/README.md`](server/README.md).

## Limites

- **Android 8.0+** (API 26), cible API 37 ; **WebView Chromium 111+**
  (`color-mix()` porte les palettes ; seuil vérifié par
  `tests/architecture/webview-compat.test.ts`).
- **QR + PIN uniquement**, compte élève, un seul à la fois ; pas de comptes parent.
- Pas de rappels ni de notifications. Synchro silencieuse périodique (6 h,
  WorkManager), selon les contraintes système.
- Pas d'iOS, de desktop ni de navigateur seul. Aucune release publique signée à
  ce jour.
- Pas de verrou propre : téléphone déverrouillé = données lisibles. Root ou OS
  compromis hors périmètre ; les exports restent des fichiers lisibles.
- Le scraper de manuels est facultatif et à héberger toi-même.

## Support et licence

Support par [issues](https://github.com/iguanacucumber/veryslopnynotes/issues/new/choose)
uniquement : jamais de donnée scolaire, de QR/PIN, de session ni de clé dans une
issue. Faille ou secret exposé :
[advisory privé](https://github.com/iguanacucumber/veryslopnynotes/security/advisories/new).

Contributions : une issue, une branche, `make check` avant la PR (voir
[`AGENTS.md`](AGENTS.md)). Code et contributions sous **GPL-3.0-only**. Voir
[`LICENSE`](LICENSE),
[ADR-008](docs/adr/008-relicense-gpl.md) et
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

Projet indépendant, non affilié à Pronote / Index Éducation ni à Papillon /
Association Papillon, ni à OpenRouter ou à un établissement. Pronote et Index
Éducation sont des marques de leurs titulaires. Le port du protocole vient de
`pronotets` (MIT) ; les règles reprises de Papillon (GPL-3.0, Association
Papillon) restent créditées à leurs auteurs.
