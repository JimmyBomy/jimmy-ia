#!/usr/bin/env python3
"""vault : chercher, interroger et résumer le vault Obsidian de Jimmy.

Aucune dépendance obligatoire (Python 3.10+). Pour lire les PDF : pip install pypdf.
Les réponses de Claude passent par la commande `claude -p` (Claude Code déjà connecté),
donc aucune clé API n'est nécessaire.

Exemples :
  vault index                       construit l'index (vault + dossiers en plus)
  vault cherche devis acompte       trouve les passages les plus proches
  vault demande "quel tarif pour Fanny Spirit ?"   Claude répond avec les bons passages seulement
  vault resume "Brasserie 55"       où j'en suis sur une note (et ses liens)
  vault echeances                   tâches ouvertes avec une date 📅
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import unicodedata
from collections import Counter
from datetime import date
from pathlib import Path

DEFAUT_VAULT = Path.home() / "Documents" / "Claude-Memoire"
CONFIG_DIR = Path(os.environ.get("VAULT_IA_DIR", Path.home() / ".vault-ia"))
INDEX = CONFIG_DIR / "index.json"
CONFIG = CONFIG_DIR / "config.json"
IGNORES = {".git", ".obsidian", ".trash", "99 Templates", "node_modules"}
TAILLE_MORCEAU = 900  # caractères environ par passage

MOTS_VIDES = set(
    "a au aux avec ce ces cette d dans de des du elle en et est il ils je l la le les leur lui ma mais me "
    "mes moi mon ne nos notre nous on ou par pas pour qu que qui sa se ses son sur ta te tes toi ton tu un "
    "une vos votre vous y c j n s t m the of and to in is for on it be".split()
)


# ---------- texte ----------

def normaliser(texte: str) -> str:
    texte = unicodedata.normalize("NFD", texte.lower())
    return "".join(c for c in texte if unicodedata.category(c) != "Mn")


def racine(m: str) -> str:
    """Racine très simple : tarifs -> tarif, journaux -> journau."""
    if len(m) > 3 and m[-1] in "sx" and not m.endswith("ss"):
        return m[:-1]
    return m


def mots(texte: str) -> list[str]:
    return [racine(m) for m in re.findall(r"[a-z0-9]+", normaliser(texte)) if m not in MOTS_VIDES and len(m) > 1]


def sans_frontmatter(texte: str) -> str:
    if texte.startswith("---"):
        fin = texte.find("\n---", 3)
        if fin != -1:
            return texte[fin + 4 :]
    return texte


def lire_fichier(chemin: Path) -> str:
    if chemin.suffix.lower() == ".pdf":
        try:
            from pypdf import PdfReader  # type: ignore
        except ImportError:
            return ""
        try:
            return "\n".join((p.extract_text() or "") for p in PdfReader(str(chemin)).pages)
        except Exception:
            return ""
    try:
        return chemin.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return ""


def decouper(texte: str) -> list[tuple[str, str]]:
    """Découpe en passages (titre de section, texte), environ TAILLE_MORCEAU caractères."""
    morceaux: list[tuple[str, str]] = []
    titre, tampon = "", ""
    for ligne in texte.splitlines():
        if re.match(r"^#{1,6} ", ligne):
            if tampon.strip():
                morceaux.append((titre, tampon.strip()))
            titre, tampon = ligne.lstrip("# ").strip(), ""
            continue
        tampon += ligne + "\n"
        if len(tampon) >= TAILLE_MORCEAU and ligne.strip() == "" or len(tampon) >= TAILLE_MORCEAU * 2:
            morceaux.append((titre, tampon.strip()))
            tampon = ""
    if tampon.strip():
        morceaux.append((titre, tampon.strip()))
    return morceaux


# ---------- config / fichiers ----------

def charger_config() -> dict:
    if CONFIG.exists():
        return json.loads(CONFIG.read_text(encoding="utf-8"))
    return {}


def dossier_vault(args) -> Path:
    v = getattr(args, "vault", None) or os.environ.get("VAULT_DIR") or charger_config().get("vault")
    chemin = Path(v) if v else DEFAUT_VAULT
    if not chemin.exists():
        sys.exit(f"Vault introuvable : {chemin}\nIndique-le avec --vault ou la variable VAULT_DIR.")
    return chemin


def fichiers(racine: Path, extensions: tuple[str, ...]):
    for dossier, sous, noms in os.walk(racine):
        sous[:] = [s for s in sous if s not in IGNORES and not s.startswith(".")]
        for n in noms:
            if n.lower().endswith(extensions):
                yield Path(dossier) / n


# ---------- index (BM25) ----------

def cmd_index(args):
    vault = dossier_vault(args)
    config = charger_config()
    config["vault"] = str(vault)
    extras = list(dict.fromkeys(config.get("extras", []) + (args.ajouter or [])))
    config["extras"] = extras
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")

    sources = [(vault, (".md",))] + [(Path(e), (".md", ".txt", ".pdf")) for e in extras]
    passages, df = [], Counter()
    nb_fichiers = 0
    for racine, ext in sources:
        if not racine.exists():
            print(f"  (ignoré, introuvable) {racine}")
            continue
        for f in fichiers(racine, ext):
            texte = lire_fichier(f)
            if f.suffix == ".md":
                texte = sans_frontmatter(texte)
            if not texte.strip():
                continue
            nb_fichiers += 1
            for titre, contenu in decouper(texte):
                termes = Counter(mots(titre + " " + contenu))
                if not termes:
                    continue
                df.update(termes.keys())
                passages.append({
                    "fichier": str(f),
                    "note": f.stem,
                    "titre": titre,
                    "texte": contenu,
                    "termes": termes,
                    "longueur": sum(termes.values()),
                })
    moyenne = sum(p["longueur"] for p in passages) / max(len(passages), 1)
    INDEX.write_text(json.dumps({"df": df, "n": len(passages), "moyenne": moyenne, "passages": passages},
                                ensure_ascii=False), encoding="utf-8")
    print(f"Index prêt : {nb_fichiers} fichiers, {len(passages)} passages -> {INDEX}")


def charger_index() -> dict:
    if not INDEX.exists():
        sys.exit("Pas encore d'index. Lance d'abord : vault index")
    return json.loads(INDEX.read_text(encoding="utf-8"))


def chercher(question: str, k: int = 6) -> list[dict]:
    idx = charger_index()
    q = mots(question)
    n, moy, df = idx["n"], idx["moyenne"], idx["df"]
    k1, b = 1.5, 0.75
    resultats = []
    for p in idx["passages"]:
        score = 0.0
        for t in q:
            tf = p["termes"].get(t, 0)
            if not tf:
                continue
            idf = math.log(1 + (n - df.get(t, 0) + 0.5) / (df.get(t, 0) + 0.5))
            score += idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * p["longueur"] / moy))
        if score > 0:
            nom = set(mots(p["note"]))
            score *= 1 + 0.2 * sum(1 for t in set(q) if t in nom)  # bonus si la note porte ce nom
            resultats.append((score, p))
    resultats.sort(key=lambda x: -x[0])
    return [dict(p, score=round(s, 2)) for s, p in resultats[:k]]


def extrait(texte: str, question: str, largeur: int = 220) -> str:
    plat = " ".join(texte.split())
    q = mots(question)
    norm = normaliser(plat)
    pos = min([norm.find(t) for t in q if norm.find(t) >= 0] or [0])
    debut = max(0, pos - largeur // 3)
    return ("…" if debut else "") + plat[debut : debut + largeur] + ("…" if debut + largeur < len(plat) else "")


def cmd_cherche(args):
    question = " ".join(args.mots)
    res = chercher(question, args.n)
    if not res:
        print("Rien trouvé.")
        return
    for r in res:
        titre = f" > {r['titre']}" if r["titre"] else ""
        print(f"\n[{r['score']}] {r['note']}{titre}\n    {extrait(r['texte'], question)}")


# ---------- appels à Claude ----------

def demander_a_claude(prompt: str, seulement_prompt: bool = False) -> None:
    exe = shutil.which("claude")
    if seulement_prompt or not exe:
        if not exe and not seulement_prompt:
            print("(commande `claude` introuvable : voici le prompt à coller)\n")
        print(prompt)
        return
    # Le prompt passe par stdin : sous Windows, claude est un .cmd et cmd.exe coupe un argument au premier saut de ligne.
    # Sonnet par défaut (moins cher) ; VAULT_MODEL pour changer. Avec ANTHROPIC_API_KEY, claude -p utilise les crédits API.
    modele = os.environ.get("VAULT_MODEL", "sonnet")
    subprocess.run([exe, "-p", "--model", modele], input=prompt, text=True, encoding="utf-8", check=False)


def cmd_demande(args):
    question = " ".join(args.question)
    res = chercher(question, args.n)
    if not res:
        sys.exit("Aucun passage du vault ne parle de ça.")
    blocs = []
    for i, r in enumerate(res, 1):
        titre = f" > {r['titre']}" if r["titre"] else ""
        blocs.append(f"[{i}] {r['note']}{titre}\n{r['texte']}")
    prompt = (
        "Tu réponds à Jimmy, en français simple, uniquement à partir des passages de son vault ci-dessous. "
        "Cite tes sources avec leur numéro [n]. Si la réponse n'y est pas, dis-le sans inventer.\n\n"
        + "\n\n".join(blocs)
        + f"\n\nQuestion : {question}"
    )
    demander_a_claude(prompt, args.prompt)


def trouver_note(vault: Path, nom: str) -> Path | None:
    cible = normaliser(nom)
    candidats = [f for f in fichiers(vault, (".md",)) if normaliser(f.stem) == cible]
    if not candidats:
        candidats = [f for f in fichiers(vault, (".md",)) if cible in normaliser(f.stem)]
    return candidats[0] if candidats else None


def cmd_resume(args):
    vault = dossier_vault(args)
    note = trouver_note(vault, " ".join(args.note))
    if not note:
        sys.exit("Note introuvable.")
    texte = lire_fichier(note)
    liens = list(dict.fromkeys(re.findall(r"\[\[([^\]|#]+)", texte)))[: args.liens]
    annexes = []
    for l in liens:
        f = trouver_note(vault, l)
        if f and f != note:
            annexes.append(f"### {f.stem}\n{sans_frontmatter(lire_fichier(f))[:2500]}")
    prompt = (
        f"Voici la note « {note.stem} » du vault de Jimmy, puis des notes liées. Fais un point court en français simple : "
        "état actuel, prochaine étape, échéances (dates 📅) et décisions importantes. N'invente rien.\n\n"
        f"## {note.stem}\n{texte}\n\n## Notes liées\n" + "\n\n".join(annexes)
    )
    demander_a_claude(prompt, args.prompt)


def cmd_echeances(args):
    vault = dossier_vault(args)
    taches = []
    for f in fichiers(vault, (".md",)):
        for ligne in lire_fichier(f).splitlines():
            m = re.match(r"\s*- \[ \] (.*?)📅\s*(\d{4}-\d{2}-\d{2})", ligne)
            if m:
                taches.append((m.group(2), m.group(1).strip(), f.stem))
    aujourd_hui = date.today().isoformat()
    for d, t, n in sorted(taches):
        retard = "  (en retard)" if d < aujourd_hui else ""
        print(f"{d}  {t}  [{n}]{retard}")
    if not taches:
        print("Aucune tâche datée.")


def main():
    p = argparse.ArgumentParser(prog="vault", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--vault", help="dossier du vault (sinon VAULT_DIR ou Documents/Claude-Memoire)")
    s = p.add_subparsers(dest="cmd", required=True)

    a = s.add_parser("index", help="construire l'index de recherche")
    a.add_argument("--ajouter", nargs="*", help="dossiers en plus à indexer (cours, PDF, gros docs)")
    a.set_defaults(f=cmd_index)

    a = s.add_parser("cherche", help="chercher des passages")
    a.add_argument("mots", nargs="+")
    a.add_argument("-n", type=int, default=8)
    a.set_defaults(f=cmd_cherche)

    a = s.add_parser("demande", help="poser une question : Claude ne lit que les bons passages")
    a.add_argument("question", nargs="+")
    a.add_argument("-n", type=int, default=6)
    a.add_argument("--prompt", action="store_true", help="afficher le prompt au lieu d'appeler Claude")
    a.set_defaults(f=cmd_demande)

    a = s.add_parser("resume", help="où j'en suis sur une note")
    a.add_argument("note", nargs="+")
    a.add_argument("--liens", type=int, default=5)
    a.add_argument("--prompt", action="store_true")
    a.set_defaults(f=cmd_resume)

    a = s.add_parser("echeances", help="tâches ouvertes avec une date")
    a.set_defaults(f=cmd_echeances)

    args = p.parse_args()
    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        try:
            sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except Exception:
            pass
    args.f(args)


if __name__ == "__main__":
    main()
