/**
 * E2E para validar a renderização de Markdown no auqp.
 *
 * Dispara um payload `tools/call ask_user_question_plus` com vários cenários
 * (code blocks SQL, regressão de texto plano, XSS, Markdown rico) e aborta o
 * fetch após o servidor abrir o browser — a sessão WebSocket fica viva até o
 * usuário submeter ou fechar a aba.
 *
 * Pré-requisitos:
 *   - Servidor auqp rodando (`npm run dev` ou `node dist/index.js`).
 *   - Variável AUQP_BASE_URL apontando para a base HTTP do servidor (default
 *     http://localhost:3456). Não inclua /mcp no final.
 *
 * Uso:
 *   node scripts/markdown-render-e2e.mjs
 *   set AUQP_BASE_URL=http://localhost:4789 && node scripts/markdown-render-e2e.mjs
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
    clientInfo: { name: "auqp-md-e2e", version: "1.0.0" },
  },
};

const sqlAligned = [
  "```sql",
  "INNER JOIN dbo.nfIngressos ing",
  "    ON  ing.opeCodigo    = ot.opeCodigo",
  "    AND ing.empCodigo    = ot.empCodigo",
  "    AND ing.sacCodigo    = ot.sacCodigo",
  "    AND ing.ingDocumento = ot.opetitDocumento",
  "```",
].join("\n");

const sqlOneLine = [
  "```sql",
  "INNER JOIN dbo.nfIngressos ing ON ing.opeCodigo = ot.opeCodigo AND ing.empCodigo = ot.empCodigo AND ing.sacCodigo = ot.sacCodigo AND ing.ingDocumento = ot.opetitDocumento",
  "```",
].join("\n");

const sqlHybrid = [
  "INNER JOIN multilinha (como A); LEFT com **1 condição em linha**:",
  "",
  "```sql",
  "LEFT JOIN dbo.nfPessoa pesSac ON pesSac.pesCNPJCPF = sac.pesCNPJCPF",
  "```",
  "",
  "LEFT com 2+ condições multilinha (similar a A).",
].join("\n");

const richListAndTable = [
  "Lista:",
  "",
  "- Item 1",
  "- **Item 2 em negrito**",
  "- *Item 3 em itálico*",
  "- `código inline` no item",
  "",
  "Tabela GFM:",
  "",
  "| Coluna A | Coluna B | Coluna C |",
  "|----------|---------:|:--------:|",
  "| a1       |       10 |  meio    |",
  "| a2       |      200 |  meio2   |",
].join("\n");

const richBlockquoteHeading = [
  "## Título nível 2",
  "",
  "### Sub-título",
  "",
  "> Esta é uma citação importante.",
  ">",
  "> Multi-linha também é suportada.",
  "",
  "Link externo: [marked](https://marked.js.org/) — deve abrir em nova aba (target+rel).",
].join("\n");

const xssScript = [
  "Texto antes <script>alert('XSS-script')</script> e depois **bold**.",
  "",
  "```html",
  "<script>alert('XSS-inside-code-block')</script>",
  "```",
].join("\n");

const xssImg =
  "<img src=x onerror=\"alert('XSS-img-onerror')\"> e \\<svg onload=\"alert('svg')\"\\> ao lado de texto normal.";

const xssJsLink = "Clique aqui: [perigo](javascript:alert('XSS-href')) — o href deve ser neutralizado.";

const questions = [
  {
    id: "join_style",
    header: "JOIN/ON",
    text: "Cenário do print original: **INNER JOIN nfIngressos** — qual estilo adotar?",
    type: "single",
    options: [
      {
        value: "multiline_aligned",
        label: "A) Multilinha + AND alinhado",
        description: sqlAligned,
        recommended: true,
      },
      {
        value: "single_line",
        label: "B) Uma linha (v9)",
        description: sqlOneLine,
      },
      {
        value: "hybrid",
        label: "C) Híbrido",
        description: sqlHybrid,
      },
    ],
  },
  {
    id: "plain_regression",
    header: "Plain",
    text: "Regressão: pergunta sem markdown — deve renderizar igual ao comportamento antigo (sem caixa de código, sem md).",
    type: "single",
    options: [
      { value: "yes", label: "Sim", description: "Apenas uma descrição em texto puro, sem marcadores." },
      { value: "no", label: "Não" },
    ],
  },
  {
    id: "xss_test",
    header: "XSS",
    text: "Sanitização: o conteúdo abaixo precisa ser inofensivo (sem alert(), sem onerror, sem javascript:).",
    type: "multiple",
    options: [
      { value: "script", label: "Script tag", description: xssScript },
      { value: "img_onerror", label: "Imagem com onerror", description: xssImg },
      { value: "js_link", label: "Link javascript:", description: xssJsLink },
    ],
  },
  {
    id: "rich_markdown",
    header: "Rich MD",
    text: "Markdown rico — listas, tabela GFM, headings, blockquotes.",
    type: "multiple",
    options: [
      {
        value: "list_table",
        label: "Lista + tabela",
        description: richListAndTable,
      },
      {
        value: "blockquote_heading",
        label: "Blockquote + heading + link",
        description: richBlockquoteHeading,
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

console.error(`[E2E] Base URL: ${base}`);
console.error(`[E2E] Sending initialize…`);
const initRes = await fetch(url, {
  method: "POST",
  headers: commonHeaders,
  body: JSON.stringify(initBody),
});
console.error(`[E2E] initialize status: ${initRes.status}`);

console.error(`[E2E] Firing tools/call (fire-and-forget) — server will open the browser…`);
const ac = new AbortController();
fetch(url, {
  method: "POST",
  headers: commonHeaders,
  body: JSON.stringify(callBody),
  signal: ac.signal,
})
  .then((r) => console.error(`[E2E] tools/call returned status ${r.status}`))
  .catch((e) => {
    if (e.name === "AbortError") {
      console.error("[E2E] tools/call aborted (expected — session lives on the server).");
    } else {
      console.error("[E2E] tools/call error:", e.message);
    }
  });

await delay(4000);
ac.abort();
console.error(
  "\n[E2E] Done. The auqp tab should now be open in your default browser." +
    "\n[E2E] Validate visually:" +
    "\n      Tab 1 (JOIN/ON): code blocks SQL com fonte mono + scroll horizontal." +
    "\n      Tab 2 (Plain): descrição sem moldura/código (regressão)." +
    "\n      Tab 3 (XSS): NENHUM alert() deve aparecer; tags <script>/<img>/javascript: removidos." +
    "\n      Tab 4 (Rich MD): tabela GFM, listas, blockquote, heading, link com target=_blank." +
    "\n      Você pode fechar a aba sem submeter — o servidor vai limpar a sessão."
);
process.exit(0);
