/**
 * Smoke test para o pipeline de renderização Markdown do front:
 *   1. Confirma que o index.html é servido e referencia marked + DOMPurify + renderRichText.
 *   2. Confirma que /vendor/marked.umd.js e /vendor/purify.min.js retornam 200 com conteúdo JS válido.
 *
 * Não simula renderização real (isso é trabalho das libs, que já têm seus próprios testes).
 * Pré-requisito: servidor rodando (ex.: npm run dev).
 *
 * Uso: node scripts/markdown-render-selftest.mjs
 *      set AUQP_BASE_URL=http://localhost:3456 && node scripts/markdown-render-selftest.mjs
 */

const base = (process.env.AUQP_BASE_URL || "http://localhost:3456").replace(/\/$/, "");

const checks = [
  {
    name: "GET / (index.html)",
    url: `${base}/`,
    mustInclude: [
      "/vendor/marked.umd.js",
      "/vendor/purify.min.js",
      "renderRichText",
      "looksLikeMarkdown",
      "DOMPurify.sanitize",
    ],
    minBytes: 10_000,
  },
  {
    name: "GET /vendor/marked.umd.js",
    url: `${base}/vendor/marked.umd.js`,
    mustInclude: ["marked", "function"],
    minBytes: 10_000,
  },
  {
    name: "GET /vendor/purify.min.js",
    url: `${base}/vendor/purify.min.js`,
    mustInclude: ["DOMPurify"],
    minBytes: 5_000,
  },
];

let failed = 0;
for (const c of checks) {
  try {
    const res = await fetch(c.url);
    const text = await res.text();
    const okStatus = res.status === 200;
    const okBytes = text.length >= c.minBytes;
    const missing = c.mustInclude.filter((needle) => !text.includes(needle));
    if (okStatus && okBytes && missing.length === 0) {
      console.error(`[OK]   ${c.name}  (status=${res.status}, bytes=${text.length})`);
    } else {
      failed++;
      console.error(`[FAIL] ${c.name}  (status=${res.status}, bytes=${text.length})`);
      if (missing.length > 0) console.error(`       missing tokens: ${missing.join(", ")}`);
    }
  } catch (err) {
    failed++;
    console.error(`[FAIL] ${c.name}  (network error: ${err.message})`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} check(s) failed.`);
  process.exit(1);
}

console.error("\nAll Markdown rendering smoke checks passed.");
process.exit(0);
