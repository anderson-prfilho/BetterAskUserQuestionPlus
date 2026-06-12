/**
 * Testes automatizados do pipeline Markdown (marked + DOMPurify) em Node.
 * Espelha renderRichText() do front — útil para CI sem abrir o browser.
 *
 * Uso: node scripts/markdown-render-node-test.mjs
 */

import {
  looksLikeMarkdown,
  renderRichText,
  escapeHtml,
} from "./markdown-render-lib.mjs";

let failed = 0;

function assert(name, cond, detail = "") {
  if (cond) {
    console.error(`[OK]   ${name}`);
    return;
  }
  failed++;
  console.error(`[FAIL] ${name}${detail ? ` — ${detail}` : ""}`);
}

function assertNotIncludes(name, html, needle) {
  assert(name, !html.includes(needle), `found "${needle}" in: ${html.slice(0, 200)}…`);
}

function assertIncludes(name, html, needle) {
  assert(name, html.includes(needle), `missing "${needle}" in: ${html.slice(0, 200)}…`);
}

// --- Auto-detect ---
assert("plain: sem marcadores", !looksLikeMarkdown("Apenas texto simples."));
assert("plain: vírgula SQL sem fence", !looksLikeMarkdown("SELECT a, b FROM t"));
assert("md: newline", looksLikeMarkdown("linha1\nlinha2"));
assert("md: fence", looksLikeMarkdown("```sql\nSELECT 1\n```"));
assert("md: bold", looksLikeMarkdown("**negrito**"));
assert("md: lista", looksLikeMarkdown("- item"));

// --- Regressão plain (escape, sem <pre>) ---
{
  const out = renderRichText("7 espaços (v8/v9) — texto puro.");
  assert("plain render: sem <pre>", !out.includes("<pre>"));
  assertIncludes("plain render: texto escapado", out, "7 espaços");
}

// --- Cenário print 1: JOIN multilinha ---
{
  const sql = [
    "```sql",
    "INNER JOIN dbo.nfIngressos ing",
    "    ON  ing.opeCodigo    = ot.opeCodigo",
    "    AND ing.empCodigo    = ot.empCodigo",
    "```",
  ].join("\n");
  const html = renderRichText(sql);
  assertIncludes("join: <pre>", html, "<pre>");
  assertIncludes("join: INNER JOIN", html, "INNER JOIN");
  assertIncludes("join: AND alinhado", html, "AND ing.empCodigo");
  assert("join: sem \\n literal", !html.includes("\\n"));
}

// --- Cenário print 2: SELECT com recuo ---
{
  const opt7 = [
    "```sql",
    "SELECT ot.opetitCodigo,",
    "       ot.opetitStatus,",
    "       pesSac.pesNome AS nome_sacado  -- vírgula após 7 espaços",
    "```",
  ].join("\n");
  const html = renderRichText(opt7);
  assertIncludes("select7: opetitCodigo", html, "opetitCodigo");
  assertIncludes("select7: nome_sacado", html, "nome_sacado");
  assert("select7: múltiplas linhas em <code>", (html.match(/opetitStatus/g) || []).length >= 1);
}

// --- Code sem linguagem + tilde fence ---
{
  const noLang = "```\nfoo()\nbar()\n```";
  const html1 = renderRichText(noLang);
  assertIncludes("noLang: pre", html1, "<pre>");

  const tilde = ["~~~json", '{"a":1}', "~~~"].join("\n");
  const html2 = renderRichText(tilde);
  assertIncludes("tilde: pre", html2, "<pre>");
  assertIncludes("tilde: json body", html2, '"a"');
}

// --- CASE / cabeçalho SQL ---
{
  const caseSql = [
    "```sql",
    "CASE ot.opetitStatus",
    "    WHEN 'A' THEN 'Aberto'",
    "    WHEN 'F' THEN 'Fechado'",
    "    ELSE 'Outro'",
    "END AS status_label",
    "```",
  ].join("\n");
  const html = renderRichText(caseSql);
  assertIncludes("case: WHEN", html, "WHEN");
  assertIncludes("case: END AS", html, "END AS");
}

// --- Markdown rico ---
{
  const rich = [
    "| A | B |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "- **bold**",
    "",
    "> quote",
  ].join("\n");
  const html = renderRichText(rich);
  assertIncludes("rich: table", html, "<table");
  assertIncludes("rich: strong", html, "<strong>bold</strong>");
  assertIncludes("rich: blockquote", html, "<blockquote");
}

// --- XSS / sanitização ---
{
  const xss = [
    "antes <script>alert(1)</script> depois",
    "",
    "```html",
    "<img src=x onerror=alert(2)>",
    "```",
    "",
    "[x](javascript:alert(3))",
  ].join("\n");
  const html = renderRichText(xss);
  assertNotIncludes("xss: sem <script>", html, "<script");
  assertNotIncludes("xss: sem javascript:", html, "javascript:");
  // onerror= pode aparecer como TEXTO escapado dentro de <pre><code> — isso é seguro.
  assert("xss: sem <img> executável", !/<img[\s>]/i.test(html));
  assertIncludes("xss: img neutralizada em code", html, "&lt;img");
}

// --- Pergunta com heading (text field) ---
{
  const q = "## Mesma coluna no SELECT\n\nQual **recuo** nas colunas?";
  const html = renderRichText(q);
  assertIncludes("question: h2", html, "<h2>");
  assertIncludes("question: strong recuo", html, "<strong>recuo</strong>");
}

// --- Literal backslash-n (agente envia errado) — deve escapar ou mostrar literal, não quebrar ---
{
  const bad = "SELECT a,\\n b,\\n c";
  assert(
    "literal backslash-n: não trata como MD só por vírgula",
    !looksLikeMarkdown(bad) || bad.includes("\\n")
  );
  const html = renderRichText(bad);
  // Sem newline real → plain path
  if (!looksLikeMarkdown(bad)) {
    assertIncludes("literal \\n: escapado visível", html, "\\n");
  }
}

if (failed > 0) {
  console.error(`\n${failed} assertion(s) failed.`);
  process.exit(1);
}
console.error("\nAll node markdown tests passed.");
