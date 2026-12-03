# ADR-012 — audit des dépendances hors du gate

- Statut : accepté
- Contexte : gate hermétique et CI plus rapide (le gate ne dépend plus du
  réseau pour auditer les dépendances).

## Contexte

`make check` incluait `bun audit`, qui exige un accès réseau au registre. Le
gate n'était donc pas hermétique : une panne du registre pouvait rougir une PR
sans rapport avec son code, et le poste ne pouvait pas rejouer le gate hors
ligne.

## Décision

`bun audit` sort de `DEFAULT_TARGETS` et devient un job CI séparé
(`.github/workflows/audit.yml`), déclenché sur chaque PR et sur `main`. Le
verdict reste bloquant sur HIGH/CRITICAL (`--audit-level=high`). `make audit`
reste disponible manuellement.

## Conséquences

- `make check` est hermétique (aucun réseau requis).
- La CI rejoue l'audit à part : aucune preuve n'est retirée, le gate reste
  l'autorité de merge (ADR-011).
- `make check-fast` ne change pas de périmètre (l'audit n'y était déjà pas).
- Le job `audit` porte le même verdict HIGH/CRITICAL qu'avant.