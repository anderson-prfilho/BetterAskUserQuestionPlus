/**
 * E2E visual — suite v2 (cenários diferentes do markdown-render-e2e.mjs).
 * Foco nos prints de indentação SELECT, CASE, cabeçalho, fences alternativos.
 *
 * Uso: node scripts/markdown-render-e2e-v2.mjs
 */

import { setTimeout as delay } from "timers/promises";

const base = (process.env.AUQP_BASE_URL || "http://localhost:3456").replace(/\/$/, "");
const url = `${base}/mcp`;

const commonHeaders = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

const initBody = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "auqp-md-e2e-v2", version: "1.0.0" },
  },
};

const select7 = [
  "```sql",
  "SELECT ot.opetitCodigo,",
  "       ot.opetitStatus,",
  "       pesSac.pesNome AS nome_sacado  -- vírgula após 7 espaços",
  "```",
].join("\n");

const select4 = [
  "```sql",
  "SELECT ot.opetitCodigo,",
  "    ot.opetitStatus,",
  "    pesSac.pesNome AS nome_sacado  -- vírgula após 4 espaços",
  "```",
].join("\n");

const select2 = [
  "```sql",
  "SELECT ot.opetitCodigo,",
  "  ot.opetitStatus,",
  "  pesSac.pesNome AS nome_sacado",
  "```",
].join("\n");

const caseWhen = [
  "```sql",
  "CASE ot.opetitStatus",
  "    WHEN 'A' THEN 'Aberto'",
  "    WHEN 'F' THEN 'Fechado'",
  "    ELSE 'Desconhecido'",
  "END AS status_label",
  "```",
].join("\n");

const headerBlock = [
  "```sql",
  "-- ============================================================",
  "-- Relatório: títulos em aberto por sacado",
  "-- Autor: ETL-RH  |  Versão: v9",
  "-- ============================================================",
  "SELECT 1",
  "```",
].join("\n");

const alignAs = [
  "Alinhar `AS` na mesma coluna:",
  "",
  "```sql",
  "SELECT",
  "    ot.opetitCodigo                          AS titulo_codigo,",
  "    pesSac.pesNome                           AS nome_sacado,",
  "    ot.opetitValor                           AS valor_titulo",
  "```",
].join("\n");

const tildeJson = [
  "Payload de exemplo (tilde fence):",
  "",
  "~~~json",
  '{ "indent": 7, "style": "aligned-and" }',
  "~~~",
].join("\n");

const questions = [
  {
    id: "select_indent",
    header: "Indentação",
    text: "## Mesma coluna no SELECT — qual recuo nas colunas?\n\nCompare os exemplos abaixo (como no print original).",
    type: "single",
    options: [
      { value: "7sp", label: "A) 7 espaços (v8/v9)", description: select7, recommended: true },
      { value: "4sp", label: "B) 4 espaços", description: select4 },
      { value: "2sp", label: "C) 2 espaços", description: select2 },
    ],
  },
  {
    id: "case_style",
    header: "CASE",
    text: "Formatação de **CASE** — qual layout preferir?",
    type: "single",
    options: [
      { value: "multiline", label: "CASE multilinha (recomendado)", description: caseWhen, recommended: true },
      {
        value: "inline",
        label: "CASE inline",
        description: "```sql\nCASE WHEN ot.opetitStatus='A' THEN 'Aberto' ELSE 'Outro' END AS status_label\n```",
      },
    ],
  },
  {
    id: "header_style",
    header: "Cabeçalho",
    text: "Bloco de comentários no topo do script SQL:",
    type: "single",
    options: [
      { value: "banner", label: "Banner com ===", description: headerBlock },
      { value: "minimal", label: "Uma linha só", description: "-- Relatório títulos em aberto" },
    ],
  },
  {
    id: "as_align",
    header: "Alinhar AS",
    text: "Colunas com alias — alinhar a palavra **AS**?",
    type: "single",
    options: [
      { value: "yes", label: "Sim, coluna de AS alinhada", description: alignAs },
      { value: "no", label: "Não, AS logo após expressão" },
    ],
  },
  {
    id: "misc_md",
    header: "Extras",
    text: "Outros formatos Markdown (tilde, lista, **negrito**).",
    type: "multiple",
    options: [
      { value: "tilde", label: "Fence ~~~", description: tildeJson },
      {
        value: "list",
        label: "Lista + link",
        description: [
          "Checklist:",
          "",
          "1. Primeiro passo",
          "2. Segundo passo",
          "",
          "Doc: [SQL style guide](https://www.sqlstyle.guide/)",
        ].join("\n"),
      },
    ],
  },
];

const callBody = {
  jsonrpc: "2.0",
  id: 2,
  method: "tools/call",
  params: {
    name: "ask_user_question_plus",
    arguments: { questions },
  },
};

console.error(`[E2E v2] Base: ${base}`);
const initRes = await fetch(url, {
  method: "POST",
  headers: commonHeaders,
  body: JSON.stringify(initBody),
});
console.error(`[E2E v2] initialize: ${initRes.status}`);

const ac = new AbortController();
fetch(url, {
  method: "POST",
  headers: commonHeaders,
  body: JSON.stringify(callBody),
  signal: ac.signal,
})
  .then((r) => console.error(`[E2E v2] tools/call status: ${r.status}`))
  .catch((e) => {
    if (e.name !== "AbortError") console.error("[E2E v2] error:", e.message);
  });

await delay(4000);
ac.abort();

console.error(`
[E2E v2] Browser deve abrir com 5 abas:
  1. Indentação — SELECT com 7/4/2 espaços (blocos SQL lado a lado visualmente)
  2. CASE — multilinha vs inline
  3. Cabeçalho — banner === vs linha única
  4. Alinhar AS — colunas com AS alinhado
  5. Extras — ~~~json, lista numerada, link externo
Feche a aba sem submeter quando terminar a inspeção.
`);
