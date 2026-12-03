# Harnais IA

Tableau de bord local : lancer une tâche et suivre la session en direct, échéances du vault, journal du jour,
recherche rapide (BM25 de `vault-cli`), notes modifiées récemment, historique des tâches avec tours, durée, coût et
fichiers modifiés, coût du jour et du mois, et les lignes Ponytail si le plugin est installé.
L'historique est dans `~/.vault-ia/harnais-historique.jsonl` (hors du vault).

Une page web locale qui lance une session Claude **neuve** pour chaque tâche, avec le vault Obsidian comme cerveau :
la session lit `CLAUDE.md` et `Moi.md`, travaille, puis n'écrit dans le vault que ce qui vaut le coup.
Construit avec le Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`), c'est-à-dire Claude Code en bibliothèque.

## Lancer
```
cd harnais
npm install
npm start
```
Puis ouvrir http://localhost:4317 (visible seulement depuis ce PC).

- Vault : `Documents\Claude-Memoire` par défaut, sinon la variable `VAULT_DIR`.
- Connexion à Claude : sans clé, le SDK passe par ta connexion Claude Code (abonnement). Avec la variable
  `ANTHROPIC_API_KEY`, il utilise tes crédits API : la page affiche alors les crédits restants.
  Ne jamais écrire la clé dans le vault, dans ce dépôt ni dans un fichier suivi par Git.
- Modèle : Sonnet par défaut (`HARNAIS_MODEL` pour changer). Budget : `HARNAIS_BUDGET_USD` (100 par défaut),
  plafond par tâche `HARNAIS_MAX_TACHE_USD` (2 par défaut). Une fois le budget atteint, plus aucune tâche ne part.
  Le compteur ne compte que les tâches du harnais, pas `vault demande` : garde l'œil sur la console API.

## Workflows
Boutons en haut de la page : question libre, nouveau client freelance, préparer un devis, mettre à jour le vault.
Les trois derniers appellent tes skills. Pour en ajouter un : une ligne dans `WORKFLOWS` (server.mjs).

## Sécurité
- Écoute seulement sur 127.0.0.1.
- Outils autorisés : lecture, recherche, écriture de fichiers, skills, web. Pas de `Bash` : la page ne lance aucune commande.
- Le coût et le nombre de tours s'affichent à la fin de chaque tâche.

## Idées pour la suite
- Historique des tâches et coût total du mois.
- Recherche RAG de `vault-cli` branchée comme outil (MCP) pour les gros cours.
- Lancer des tâches planifiées (ex. tri de l'inbox) depuis la page.
