/**
 * Verifica se POST /mcp aceita corpo JSON bem maior que 100kb (limite antigo do express.json).
 * Pré-requisito: servidor rodando (ex.: ask-user-question-plus).
 *
 * Uso: node scripts/mcp-body-limit-selftest.mjs
 *      set MCP_URL=http://localhost:3456/mcp && node scripts/mcp-body-limit-selftest.mjs
 */

const url = process.env.MCP_URL || "http://localhost:3456/mcp";
/** ~180kb — acima do default 100kb do body-parser */
const padLen = 180_000;
const big = "Z".repeat(padLen);
const bodyObj = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "mcp-body-limit-selftest", version: "1.0.0" },
    _padding: big,
  },
};

const body = JSON.stringify(bodyObj);
console.error(`POST ${url} body bytes: ${Buffer.byteLength(body, "utf8")}`);

const res = await fetch(url, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  },
  body,
});

const ct = res.headers.get("content-type") || "";
const text = await res.text();
const isSseOk =
  res.status === 200 &&
  ct.includes("text/event-stream") &&
  /data:\s*\{[\s\S]*"jsonrpc"\s*:\s*"2\.0"/.test(text);
const isJsonError =
  ct.includes("application/json") &&
  /"jsonrpc"\s*:\s*"2\.0"/.test(text) &&
  /"error"\s*:/.test(text);
const isHtmlFail = text.includes("<!DOCTYPE html") || text.includes("<html");

console.error(`Status: ${res.status} Content-Type: ${ct || "(none)"}`);
if (isHtmlFail) {
  console.error("FAIL: resposta HTML (Express) — body pode ter excedido o limite ou JSON inválido.");
  console.error(text.slice(0, 600));
  process.exit(1);
}

if (res.status === 413 && !text.trimStart().startsWith("{")) {
  console.error("FAIL: 413 sem JSON-RPC — servidor antigo sem AUQP_JSON_BODY_LIMIT?");
  process.exit(1);
}

if (res.status === 413) {
  console.error("FAIL: 413 — aumente AUQP_JSON_BODY_LIMIT no servidor.");
  process.exit(1);
}

if (isSseOk) {
  console.error("OK: corpo ~180kb aceito; MCP respondeu via SSE (initialize).");
  process.exit(0);
}

if (isJsonError && res.status === 400) {
  console.error(
    "OK: corpo grande passou no express.json; erro 400 é validação JSON-RPC (ex.: campo extra em params), não limite de tamanho."
  );
  process.exit(0);
}

console.error("Resposta inesperada (trecho):");
console.error(text.slice(0, 800));
process.exit(1);
