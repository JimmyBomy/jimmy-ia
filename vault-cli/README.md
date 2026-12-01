# vault : la CLI du vault

Python 3.10+, rien à installer. Pour lire aussi les PDF : `pip install pypdf`.
Les réponses passent par `claude -p` (Claude Code déjà connecté), donc pas de clé API.

## Installation (Windows)
1. Mettre ce dossier quelque part, par ex. `C:\Users\Jimmy\outils\vault-cli`.
2. Ajouter ce dossier au PATH (ou lancer `python vault.py ...`).
3. Première indexation, avec les cours en plus du vault :
   ```
   vault index --ajouter "C:\Users\Jimmy\Documents\mmi" "C:\Users\Jimmy\Desktop\marketing"
   ```
   Les dossiers ajoutés sont retenus : ensuite, `vault index` suffit pour mettre à jour.

## Commandes
| Commande | Ce que ça fait |
|---|---|
| `vault cherche devis acompte` | Les passages les plus proches, sans IA (gratuit, instantané) |
| `vault demande "quel tarif pour un site vitrine ?"` | RAG : Claude ne lit que les 6 meilleurs passages et cite ses sources |
| `vault resume "Brasserie 55"` | Où j'en suis : la note + ses liens, résumés par Claude |
| `vault echeances` | Toutes les tâches `- [ ] ... 📅 date`, triées, avec les retards |
| `--prompt` | Affiche le prompt au lieu d'appeler Claude (pour le coller ailleurs) |

## Où sont les données
- L'index est dans `~/.vault-ia/` (hors du vault, donc pas synchronisé ni envoyé sur GitHub).
- Le vault par défaut : `Documents\Claude-Memoire`. Sinon `--vault` ou la variable `VAULT_DIR`
  (marche aussi avec un clone du dépôt GitHub du vault, par ex. sur le PC fixe).

## Comment marche le RAG ici
Chaque note (et chaque cours ajouté) est coupée en passages d'environ 900 caractères, par titre de section.
La recherche classe les passages avec BM25 (comptage de mots pondéré, comme un moteur de recherche).
Limite : il cherche les mots, pas le sens (« prix » ne trouve pas « tarif »). Étape suivante possible :
des embeddings (recherche par le sens) avec un petit modèle local.
