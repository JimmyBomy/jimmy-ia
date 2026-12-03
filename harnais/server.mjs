// Harnais de Jimmy : un tableau de bord local qui lance une session Claude neuve pour chaque tâche,
// et montre tout au même endroit : échéances, journal du jour, activité du vault, historique et coûts.
// Le cerveau, c'est le vault Obsidian : chaque session le lit au début et n'y écrit que ce qui vaut le coup.
// Lancer : npm start  puis ouvrir http://localhost:4317
import { createServer } from "node:http";
import { readFile, readdir, stat, appendFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, relative, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";

const PORT = Number(process.env.PORT ?? 4317);
const VAULT = process.env.VAULT_DIR ?? join(homedir(), "Documents", "Claude-Memoire");
const DONNEES = process.env.VAULT_IA_DIR ?? join(homedir(), ".vault-ia"); // hors du vault
const HISTORIQUE = join(DONNEES, "harnais-historique.jsonl");
const PONYTAIL = join(homedir(), ".config", "ponytail", "band");
const VAULT_CLI = fileURLToPath(new URL("../vault-cli/vault.py", import.meta.url));
const PYTHON = process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3");
// Clé API : lue seulement dans la variable d'environnement ANTHROPIC_API_KEY, jamais écrite dans un fichier.
// Sans clé, le SDK passe par la connexion Claude Code (abonnement). Avec clé, chaque tâche est facturée sur les crédits API.
const MODELE = process.env.HARNAIS_MODEL ?? "claude-sonnet-5-5"; // Sonnet par défaut : bien moins cher qu'Opus
const BUDGET = Number(process.env.HARNAIS_BUDGET_USD ?? 100); // crédits API disponibles
const PAR_TACHE = Number(process.env.HARNAIS_MAX_TACHE_USD ?? 2); // plafond d'une seule tâche
const IGNORES = new Set([".git", ".obsidian", ".trash", "node_modules"]);

// Les workflows : chacun est une consigne de départ. Les skills sont chargées par Claude Code.
const WORKFLOWS = {
  question: { nom: "Question sur le vault", consigne: "" },
  client: { nom: "Nouveau client freelance", consigne: "Utilise la skill nouveau-client-freelance pour ce client : " },
  devis: { nom: "Préparer un devis", consigne: "Utilise la skill preparer-devis : " },
  maj: { nom: "Mettre à jour le vault", consigne: "Utilise la skill mettre-a-jour-vault pour noter ceci : " },
};

const REGLES = `
Tu travailles pour Jimmy, en français simple. Le dossier courant est son vault Obsidian (sa mémoire).
Au début : lis CLAUDE.md, Moi.md, puis seulement les notes utiles à la tâche.
À la fin : n'écris dans le vault que ce qui vaut le coup d'être gardé (règles de CLAUDE.md : modifier seulement la partie concernée,
ligne au journal du jour, jamais de secret, ne jamais supprimer une note, ne rien inventer).`;

// ---------- sessions Claude ----------

async function* lancer(workflow, texte) {
  const wf = WORKFLOWS[workflow] ?? WORKFLOWS.question;
  const debut = Date.now();
  if (process.env.ANTHROPIC_API_KEY) {
    const depense = await depenseApi();
    if (depense >= BUDGET) {
      yield { type: "fin", texte: `Budget atteint : ${depense.toFixed(2)} $ dépensés sur ${BUDGET} $. Rien n'a été lancé.` };
      return;
    }
  }
  const session = query({
    prompt: wf.consigne + texte,
    options: {
      model: MODELE,
      ...(process.env.ANTHROPIC_API_KEY ? { maxBudgetUsd: PAR_TACHE } : {}), // coupe une tâche qui s'emballe
      cwd: VAULT, // session neuve à chaque tâche, ouverte dans le vault
      systemPrompt: { type: "preset", preset: "claude_code", append: REGLES },
      settingSources: ["user", "project"], // charge CLAUDE.md et tes skills
      allowedTools: ["Read", "Glob", "Grep", "Edit", "Write", "Skill", "WebSearch", "WebFetch"],
      disallowedTools: ["Bash"], // la page ne lance aucune commande sur le PC
      permissionMode: "acceptEdits",
      maxTurns: 40,
    },
  });
  const fichiers = new Set();
  for await (const msg of session) {
    if (msg.type === "assistant") {
      for (const bloc of msg.message.content) {
        if (bloc.type === "text") yield { type: "texte", texte: bloc.text };
        if (bloc.type === "tool_use") {
          if (["Edit", "Write"].includes(bloc.name) && bloc.input?.file_path) fichiers.add(String(bloc.input.file_path));
          yield { type: "outil", texte: `${bloc.name} ${resumeOutil(bloc.input)}` };
        }
      }
    } else if (msg.type === "result") {
      const fin = {
        type: "fin",
        texte: msg.subtype === "success" ? "" : `Arrêt : ${msg.subtype}`,
        cout: msg.total_cost_usd,
        tours: msg.num_turns,
        duree: Math.round((Date.now() - debut) / 1000),
        fichiers: [...fichiers].map((f) => relative(VAULT, f) || f),
      };
      const { type: _t, texte: arret, ...mesures } = fin;
      await noterHistorique({ date: new Date().toISOString(), workflow, demande: texte.slice(0, 200), arret, facture: Boolean(process.env.ANTHROPIC_API_KEY), modele: MODELE, ...mesures });
      yield fin;
    }
  }
}

function resumeOutil(input) {
  const i = input ?? {};
  return String(i.file_path ?? i.pattern ?? i.skill ?? i.query ?? i.url ?? "").slice(0, 120);
}

// Total réellement facturé : seulement les tâches lancées avec une clé API.
async function depenseApi() {
  if (!existsSync(HISTORIQUE)) return 0;
  const lignes = (await readFile(HISTORIQUE, "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return lignes.filter((h) => h.facture).reduce((s, h) => s + (h.cout ?? 0), 0);
}

async function noterHistorique(ligne) {
  await mkdir(DONNEES, { recursive: true });
  const { type, ...reste } = ligne;
  await appendFile(HISTORIQUE, JSON.stringify(reste) + "\n", "utf8");
}

// ---------- lecture du vault ----------

async function* fichiersMd(dossier) {
  for (const e of await readdir(dossier, { withFileTypes: true }).catch(() => [])) {
    if (IGNORES.has(e.name) || e.name.startsWith(".")) continue;
    const chemin = join(dossier, e.name);
    if (e.isDirectory()) yield* fichiersMd(chemin);
    else if (e.name.endsWith(".md")) yield chemin;
  }
}

const aujourdhui = () => new Date().toLocaleDateString("sv-SE"); // AAAA-MM-JJ, heure locale

async function tableauDeBord() {
  const echeances = [];
  const recents = [];
  for await (const f of fichiersMd(VAULT)) {
    const rel = relative(VAULT, f);
    if (rel.startsWith("99 Templates")) continue;
    const [texte, infos] = await Promise.all([readFile(f, "utf8"), stat(f)]);
    recents.push({ note: basename(f, ".md"), chemin: rel, modifie: infos.mtimeMs });
    for (const ligne of texte.split(/\r?\n/)) {
      const m = ligne.match(/^\s*- \[ \] (.*?)📅\s*(\d{4}-\d{2}-\d{2})/);
      if (m) echeances.push({ date: m[2], tache: m[1].trim(), note: basename(f, ".md") });
    }
  }
  echeances.sort((a, b) => a.date.localeCompare(b.date));
  recents.sort((a, b) => b.modifie - a.modifie);

  const jour = aujourdhui();
  const journalFichier = join(VAULT, "01 Journal", `${jour}.md`);
  const journal = existsSync(journalFichier)
    ? (await readFile(journalFichier, "utf8")).split(/\r?\n/).filter((l) => l.startsWith("- ")).map((l) => l.slice(2))
    : [];

  const historique = existsSync(HISTORIQUE)
    ? (await readFile(HISTORIQUE, "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).reverse()
    : [];
  const mois = jour.slice(0, 7);
  const somme = (liste) => liste.reduce((s, h) => s + (h.cout ?? 0), 0);
  const couts = {
    jour: somme(historique.filter((h) => h.date.slice(0, 10) === jour)),
    mois: somme(historique.filter((h) => h.date.slice(0, 7) === mois)),
    taches: historique.length,
  };

  return {
    jour,
    vault: VAULT,
    echeances: echeances.slice(0, 12),
    retards: echeances.filter((e) => e.date < jour).length,
    journal,
    recents: recents.slice(0, 8).map((r) => ({ ...r, modifie: new Date(r.modifie).toISOString() })),
    historique: historique.slice(0, 10),
    couts,
    // Sans clé API, le SDK passe par la connexion Claude Code (abonnement) : le coût affiché est une estimation
    // au prix de l'API, décomptée des limites de l'abonnement, pas facturée en plus.
    cleApi: Boolean(process.env.ANTHROPIC_API_KEY),
    budget: { total: BUDGET, depense: await depenseApi(), modele: MODELE },
    ponytail: await lirePonytail(),
  };
}

// Ponytail écrit une ligne par tâche dans ~/.config/ponytail/band/<projet>.csv (coût, tours, tokens...).
async function lirePonytail() {
  if (!existsSync(PONYTAIL)) return null;
  const lignes = [];
  let entete = null;
  for (const nom of await readdir(PONYTAIL)) {
    if (!nom.endsWith(".csv")) continue;
    const [tete, ...corps] = (await readFile(join(PONYTAIL, nom), "utf8")).trim().split(/\r?\n/);
    entete ??= ["projet", ...tete.split(",")];
    for (const l of corps) lignes.push([basename(nom, ".csv"), ...l.split(",")]);
  }
  return entete ? { entete, lignes: lignes.slice(-8).reverse() } : null;
}

function chercher(texte) {
  return new Promise((ok) => {
    execFile(PYTHON, [VAULT_CLI, "--vault", VAULT, "cherche", "-n", "6", ...texte.split(/\s+/).filter(Boolean)],
      { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" }, timeout: 20000 },
      (err, stdout, stderr) => ok(err && !stdout ? (stderr || err.message) : stdout));
  });
}

// ---------- serveur ----------

const json = (res, data) => { res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(data)); };
const lireCorps = async (req) => { let c = ""; for await (const m of req) c += m; return JSON.parse(c || "{}"); };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(await readFile(new URL("./index.html", import.meta.url)));
    }
    if (req.method === "GET" && url.pathname === "/api/workflows")
      return json(res, Object.entries(WORKFLOWS).map(([id, w]) => ({ id, nom: w.nom })));
    if (req.method === "GET" && url.pathname === "/api/tableau") return json(res, await tableauDeBord());
    if (req.method === "GET" && url.pathname === "/api/cherche") return json(res, { texte: await chercher(url.searchParams.get("q") ?? "") });
    if (req.method === "POST" && url.pathname === "/api/tache") {
      const { workflow, texte } = await lireCorps(req);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      try {
        for await (const ev of lancer(workflow, String(texte ?? ""))) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      } catch (e) {
        res.write(`data: ${JSON.stringify({ type: "fin", texte: "Erreur : " + e.message })}\n\n`);
      }
      return res.end();
    }
    res.writeHead(404).end();
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(e.message);
  }
});

if (!existsSync(VAULT)) console.warn(`Attention : vault introuvable (${VAULT}). Règle VAULT_DIR.`);
// 127.0.0.1 seulement : la page n'est pas visible depuis le réseau.
server.listen(PORT, "127.0.0.1", () => console.log(`Harnais prêt : http://localhost:${PORT}  (vault : ${VAULT})`));
