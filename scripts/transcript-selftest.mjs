// Self-test determinístico da renderização do transcript .md.
// Não sobe servidor, não abre browser, não usa MCP/WS — só valida o markdown.
// Uso: node scripts/transcript-selftest.mjs
import { renderTranscriptMarkdown } from "../dist/transcript.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const questions = [
  {
    id: "backlog-ancora",
    header: "Âncora",
    text: "Qual deve ser a âncora principal de organização?",
    type: "single",
    options: [
      { value: "tema", label: "Por tema (logs, agendador…)" },
      { value: "repo", label: "Por repositório" },
      {
        value: "hibrido",
        label: "Híbrido: temas + coluna Repo",
        description: "Temas para macro; etiqueta de repo por linha.",
        recommended: true,
      },
    ],
  },
  {
    id: "areas",
    header: "Áreas",
    text: "Quais áreas priorizar? (múltipla)",
    type: "multiple",
    options: [
      { value: "dados", label: "Regras e dados" },
      { value: "infra", label: "Infra e operação" },
      { value: "dx", label: "DX e docs" },
    ],
  },
];

const answers = {
  "backlog-ancora": { value: "hibrido", otherText: "" },
  areas: { values: ["infra", "other"], otherText: "Observabilidade ponta a ponta" },
};

const createdAt = Date.now() - 42_000;
const submittedAt = Date.now();

const md = renderTranscriptMarkdown({
  sessionId: "demo-session-0001",
  questions,
  answers,
  createdAt,
  submittedAt,
});

const checks = [
  ["título", md.includes("# AskUserQuestionPlus — Transcript")],
  ["sessão", md.includes("`demo-session-0001`")],
  ["duração", md.includes("42000 ms")],
  ["pergunta única resolvida", md.includes("Híbrido: temas + coluna Repo (`hibrido`)")],
  ["marca recomendado", md.includes("⭐")],
  ["escolha marcada [x]", md.includes("[x] Híbrido: temas + coluna Repo (`hibrido`)")],
  ["não escolhida [ ]", md.includes("[ ] Por tema")],
  ["múltipla: infra escolhida", md.includes("[x] Infra e operação (`infra`)")],
  ["outro texto livre", md.includes('Outro (texto livre): "Observabilidade ponta a ponta"')],
];

let ok = true;
for (const [name, pass] of checks) {
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}`);
  if (!pass) ok = false;
}

// Grava uma amostra para inspeção visual.
const outDir = path.join(os.tmpdir(), "auqp-transcript-demo");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "demo-session-0001.md");
fs.writeFileSync(outFile, md, "utf8");
console.log("\nAmostra gravada em:", outFile);
console.log("\n----- BEGIN MARKDOWN -----\n");
console.log(md);
console.log("----- END MARKDOWN -----");

process.exit(ok ? 0 : 1);
