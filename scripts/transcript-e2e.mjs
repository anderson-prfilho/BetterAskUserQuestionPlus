// E2E: sobe um servidor isolado (porta 3457, AUQP_NO_OPEN=1, log dir temp),
// dispara a tool via /mcp, conecta no WS, envia SUBMIT_ANSWERS e confirma que o
// servidor REAL gravou o transcript .md. Não abre browser, não toca a porta 3456.
// Uso: node scripts/transcript-e2e.mjs
import { spawn } from "node:child_process";
import { WebSocket } from "ws";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, "..");
const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "auqp-e2e-"));

const server = spawn(process.execPath, [path.join(repoRoot, "dist", "index.js")], {
  env: {
    ...process.env,
    PORT: String(PORT),
    AUQP_NO_OPEN: "1",
    AUQP_LOG_DIR: logDir,
    AUQP_LOG_LEVEL: "debug",
    AUQP_HEARTBEAT_MS: "0",
    AUQP_SESSION_TIMEOUT_MS: "120000",
    AUQP_BROWSER_TIMEOUT_MS: "0",
  },
  stdio: "ignore",
});

async function getJson(p) {
  const res = await fetch(`${BASE}${p}`);
  return res.json();
}

async function main() {
  // 1) aguardar health
  let up = false;
  for (let i = 0; i < 60; i++) {
    try {
      const h = await getJson("/health");
      if (h.status === "ok") { up = true; break; }
    } catch {}
    await sleep(200);
  }
  if (!up) throw new Error("server did not become healthy on 3457");

  // 2) disparar a tool (resolve só após o submit, então não dá await aqui)
  const toolBody = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "ask_user_question_plus",
      arguments: {
        questions: [
          {
            id: "q1",
            header: "Teste E2E",
            text: "Qual opção você prefere?",
            type: "single",
            options: [
              { value: "a", label: "Opção A", recommended: true },
              { value: "b", label: "Opção B", description: "segunda opção" },
            ],
          },
        ],
      },
    },
  };
  const toolPromise = fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(toolBody),
  })
    .then((r) => r.text())
    .catch((e) => `tool fetch error: ${e}`);

  // 3) localizar sessionId via /debug
  let sessionId = null;
  for (let i = 0; i < 60; i++) {
    const d = await getJson("/debug?tail=1");
    if (d.sessions && d.sessions.length > 0) { sessionId = d.sessions[0].id; break; }
    await sleep(150);
  }
  if (!sessionId) throw new Error("no session created (tool handler did not run)");
  console.log("sessionId:", sessionId);

  // 4) conectar WS e responder
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?sessionId=${sessionId}`);
  await new Promise((res, rej) => {
    ws.on("open", res);
    ws.on("error", rej);
  });
  await new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error("no NEW_QUESTION/CLOSE in time")), 8000);
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "NEW_QUESTION") {
        ws.send(
          JSON.stringify({
            type: "SUBMIT_ANSWERS",
            payload: { answers: { q1: { value: "a", otherText: "" } } },
          })
        );
      } else if (m.type === "CLOSE") {
        clearTimeout(to);
        res();
      }
    });
  });

  const toolResult = await toolPromise;

  // 5) confirmar transcript .md
  const tdir = path.join(logDir, "transcripts");
  const files = fs.existsSync(tdir) ? fs.readdirSync(tdir) : [];
  const mdFile = files.find((f) => f.includes(sessionId));
  if (!mdFile) {
    console.log("tool result:", toolResult);
    throw new Error(`transcript .md NOT created in ${tdir}`);
  }
  const full = path.join(tdir, mdFile);
  console.log("TRANSCRIPT FILE:", full);
  console.log("\n----- BEGIN -----\n");
  console.log(fs.readFileSync(full, "utf8"));
  console.log("----- END -----");

  // sanidade: a resposta da tool voltou com o valor escolhido
  if (!String(toolResult).includes("\"a\"")) {
    console.log("AVISO: resposta da tool não contém o valor esperado. Resultado:", toolResult);
  }
  console.log("\nE2E_OK");
  try { ws.close(); } catch {}
}

main()
  .then(() => { server.kill(); process.exit(0); })
  .catch((e) => { console.error("E2E_FAIL:", e?.message ?? e); server.kill(); process.exit(1); });
