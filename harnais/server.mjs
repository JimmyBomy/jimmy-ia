// Harnais de Jimmy : une page web locale qui lance une session Claude neuve pour chaque tâche.
// Le cerveau, c'est le vault Obsidian : chaque session le lit au début et n'y écrit que ce qui vaut le coup.
// Lancer : node server.mjs  puis ouvrir http://localhost:4317
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const PORT = Number(process.env.PORT ?? 4317);
const VAULT = process.env.VAULT_DIR ?? join(homedir(), "Documents", "Claude-Memoire");

// Les workflows : chacun est une consigne de départ. Les skills (nouveau-client-freelance,
// preparer-devis, mettre-a-jour-vault) sont chargées automatiquement par Claude Code.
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

async function* lancer(workflow, texte) {
  const wf = WORKFLOWS[workflow] ?? WORKFLOWS.question;
  const session = query({
    prompt: wf.consigne + texte,
    options: {
      cwd: VAULT, // session neuve à chaque tâche, ouverte dans le vault
      systemPrompt: { type: "preset", preset: "claude_code", append: REGLES },
      settingSources: ["user", "project"], // charge CLAUDE.md et tes skills
      allowedTools: ["Read", "Glob", "Grep", "Edit", "Write", "Skill", "WebSearch", "WebFetch"],
      disallowedTools: ["Bash"], // la page ne lance aucune commande sur le PC
      permissionMode: "acceptEdits",
      maxTurns: 40,
    },
  });
  for await (const msg of session) {
    if (msg.type === "assistant") {
      for (const bloc of msg.message.content) {
        if (bloc.type === "text") yield { type: "texte", texte: bloc.text };
        if (bloc.type === "tool_use") yield { type: "outil", texte: `${bloc.name} ${resumeOutil(bloc.input)}` };
      }
    } else if (msg.type === "result") {
      yield {
        type: "fin",
        texte: msg.subtype === "success" ? "" : `Arrêt : ${msg.subtype}`,
        cout: msg.total_cost_usd,
        tours: msg.num_turns,
      };
    }
  }
}

function resumeOutil(input) {
  const i = input ?? {};
  return String(i.file_path ?? i.pattern ?? i.skill ?? i.query ?? i.url ?? "").slice(0, 120);
}

const server = createServer(async (req, res) => {
  if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(await readFile(new URL("./index.html", import.meta.url)));
  }
  if (req.method === "GET" && req.url === "/api/workflows") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(Object.entries(WORKFLOWS).map(([id, w]) => ({ id, nom: w.nom }))));
  }
  if (req.method === "POST" && req.url === "/api/tache") {
    let corps = "";
    for await (const morceau of req) corps += morceau;
    const { workflow, texte } = JSON.parse(corps || "{}");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    try {
      for await (const ev of lancer(workflow, String(texte ?? ""))) res.write(`data: ${JSON.stringify(ev)}\n\n`);
    } catch (e) {
      res.write(`data: ${JSON.stringify({ type: "fin", texte: "Erreur : " + e.message })}\n\n`);
    }
    return res.end();
  }
  res.writeHead(404).end();
});

if (!existsSync(VAULT)) console.warn(`Attention : vault introuvable (${VAULT}). Règle VAULT_DIR.`);
// 127.0.0.1 seulement : la page n'est pas visible depuis le réseau.
server.listen(PORT, "127.0.0.1", () => console.log(`Harnais prêt : http://localhost:${PORT}  (vault : ${VAULT})`));
