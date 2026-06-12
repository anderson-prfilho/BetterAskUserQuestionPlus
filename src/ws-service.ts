import { WebSocketServer, WebSocket } from "ws";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { logger } from "./logger.js";
import { renderTranscriptMarkdown } from "./transcript.js";

// --- Types ---
export type SessionPhase =
  | "created"
  | "opener_spawned"
  | "ws_connected"
  | "questions_sent"
  | "submitted"
  | "errored";

export interface SessionState {
  id: string;
  questions: any;
  resolve: (result: any) => void;
  reject: (error: Error) => void;
  ws: WebSocket | null;
  createdAt: number;
  /** Marcado true após SUBMIT_ANSWERS chegar do cliente (evita rejeição em race com ws.close). */
  submitted: boolean;
  /** Timer opcional de wall-clock; null quando AUQP_SESSION_TIMEOUT_MS=0 (default). */
  timeoutTimer: NodeJS.Timeout | null;
  /**
   * Timer que rejeita a Promise se o browser não conectar via WS em
   * AUQP_BROWSER_TIMEOUT_MS. Cobre o caso onde `open()` retorna sucesso mas
   * nada de fato abriu (associação de URL quebrada, navegador default ausente,
   * permissões etc.) e a tool ficaria em "Running" para sempre.
   */
  connectTimer: NodeJS.Timeout | null;
  /** PID do processo lançado para abrir o browser, quando disponível. */
  openerPid: number | null;
  /** Resultado do "abrir browser" (spawn ok / erro). */
  openerStatus: "pending" | "spawned" | "failed";
  openerError?: string;
  /** Fase atual da sessão (último marco atingido). */
  phase: SessionPhase;
  /**
   * Timestamps absolutos por fase (epoch ms). Usado para calcular latências
   * entre fases — fica visível em logs e no /debug, e ajuda a identificar
   * onde a sessão parou se travar.
   */
  phaseAt: Partial<Record<SessionPhase, number>>;
  /** IP do cliente WS (quando disponível). */
  clientIp?: string;
  /** User-Agent (truncado) do cliente WS. */
  clientUa?: string;
  /** Total de bytes recebidos via WS. */
  bytesIn: number;
  /** Total de mensagens recebidas via WS. */
  messagesIn: number;
}

/**
 * Lê o teto de tempo de uma sessão (em ms). 0 ou inválido => sem timeout (comportamento legado).
 * Aceita "0", "30000", "30s", "5m" via simples sufixo s/m.
 */
function resolveSessionTimeoutMs(): number {
  const raw = process.env.AUQP_SESSION_TIMEOUT_MS?.trim();
  if (!raw) return 0;
  const m = /^(\d+)\s*(ms|s|m)?$/i.exec(raw);
  if (!m) return 0;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const unit = (m[2] ?? "ms").toLowerCase();
  if (unit === "s") return n * 1000;
  if (unit === "m") return n * 60_000;
  return n;
}

/**
 * Timeout específico para "browser deve conectar via WS após open()".
 * Default 60s. Defina AUQP_BROWSER_TIMEOUT_MS=0 para desabilitar (não recomendado).
 */
function resolveBrowserConnectTimeoutMs(): number {
  const raw = process.env.AUQP_BROWSER_TIMEOUT_MS?.trim();
  if (raw === undefined) return 60_000;
  if (raw === "" || raw === "0") return 0;
  const m = /^(\d+)\s*(ms|s|m)?$/i.exec(raw);
  if (!m) return 60_000;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const unit = (m[2] ?? "ms").toLowerCase();
  if (unit === "s") return n * 1000;
  if (unit === "m") return n * 60_000;
  return n;
}

/**
 * Spawn defensivo para abrir URL no browser default.
 *
 * No Windows, o pacote `open@10` faz spawn de powershell.exe sem stdio:'ignore'
 * (apenas Linux/xdg-open recebe esse tratamento). Quando o terminal pai morre,
 * pipes herdados ficam pendurados e podem saturar. Usamos `cmd /c start "" URL`
 * com stdio:'ignore' + windowsHide + detached + unref para evitar qualquer
 * herança de pipes do processo pai.
 *
 * Em macOS/Linux mantemos o pacote `open` por simplicidade (xdg-open já é
 * lançado com stdio:'ignore' lá dentro).
 */
async function openUrlSafe(
  url: string
): Promise<{ ok: boolean; pid: number | null; error?: string }> {
  // Escape hatch para testes/automação: não abre o browser, só registra a URL.
  if ((process.env.AUQP_NO_OPEN ?? "0").trim() === "1") {
    logger.warn("WebSocket", "AUQP_NO_OPEN=1 set — skipping browser open", {
      url,
    });
    return { ok: true, pid: null };
  }

  if (process.platform === "win32") {
    try {
      const child = spawn("cmd.exe", ["/c", "start", "", url], {
        stdio: "ignore",
        detached: true,
        windowsHide: true,
      });
      const pid = child.pid ?? null;
      let errored = false;
      child.on("error", (err) => {
        errored = true;
        logger.warn("WebSocket", "Browser opener spawn error", {
          message: err.message,
        });
      });
      child.unref();
      // Pequeno yield para detectar erros síncronos do spawn (ex: ENOENT).
      await new Promise((resolve) => setImmediate(resolve));
      if (errored) {
        return { ok: false, pid, error: "spawn error (see log)" };
      }
      return { ok: true, pid };
    } catch (e: any) {
      return { ok: false, pid: null, error: String(e?.message ?? e) };
    }
  }

  try {
    const open = (await import("open")).default;
    const sub = await open(url);
    return { ok: true, pid: sub?.pid ?? null };
  } catch (e: any) {
    return { ok: false, pid: null, error: String(e?.message ?? e) };
  }
}

export class WebSocketService {
  private wss: WebSocketServer;
  private sessions = new Map<string, SessionState>();
  private port: number;
  private sessionTimeoutMs: number;
  private browserConnectTimeoutMs: number;

  constructor(wss: WebSocketServer, port = 3456) {
    this.wss = wss;
    this.port = port;
    this.sessionTimeoutMs = resolveSessionTimeoutMs();
    this.browserConnectTimeoutMs = resolveBrowserConnectTimeoutMs();
    if (this.sessionTimeoutMs > 0) {
      logger.info(
        "WebSocket",
        `Session timeout enabled: ${this.sessionTimeoutMs}ms`
      );
    } else {
      logger.info(
        "WebSocket",
        "Session timeout disabled (AUQP_SESSION_TIMEOUT_MS unset/0)"
      );
    }
    if (this.browserConnectTimeoutMs > 0) {
      logger.info(
        "WebSocket",
        `Browser-connect timeout enabled: ${this.browserConnectTimeoutMs}ms`
      );
    } else {
      logger.warn(
        "WebSocket",
        "Browser-connect timeout DISABLED — sessions whose browser never connects will hang"
      );
    }
    this.setupWebSocket();
  }

  private setupWebSocket(): void {
    this.wss.on("connection", (ws, req) => {
      this.handleConnection(ws, req);
    });

    this.wss.on("error", (error) => {
      logger.error("WebSocket", "Server error", error);
    });
  }

  /**
   * Marca uma transição de fase na sessão e devolve as latências (phase / total)
   * desde os marcos anteriores. Se a sessão já estiver na fase informada, é
   * idempotente para o phaseAt mas devolve as latências calculadas a partir
   * do primeiro registro.
   */
  private markPhase(
    session: SessionState,
    phase: SessionPhase
  ): { phaseDurMs: number; totalDurMs: number } {
    const now = Date.now();
    const previous = session.phase;
    const previousAt = session.phaseAt[previous] ?? session.createdAt;
    if (session.phaseAt[phase] === undefined) {
      session.phaseAt[phase] = now;
    }
    if (phase !== "errored") {
      session.phase = phase;
    }
    return {
      phaseDurMs: now - previousAt,
      totalDurMs: now - session.createdAt,
    };
  }

  /**
   * Grava o transcript .md da sessão (perguntas + respostas) em
   * <logDir>/transcripts/<YYYYMMDD-HHMMSS>-<sessionId>.md.
   * Síncrono e best-effort: nunca lança — uma falha de I/O não pode impedir
   * que a resposta volte ao agente. Retorna o caminho gravado (ou null).
   */
  private writeTranscript(
    session: SessionState,
    answers: Record<string, any>,
    submittedAt: number
  ): string | null {
    try {
      const dir = path.join(logger.getLogDir(), "transcripts");
      fs.mkdirSync(dir, { recursive: true });
      const d = new Date(submittedAt);
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp =
        `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
        `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      const file = path.join(dir, `${stamp}-${session.id}.md`);
      const md = renderTranscriptMarkdown({
        sessionId: session.id,
        questions: Array.isArray(session.questions) ? session.questions : [],
        answers: answers ?? {},
        createdAt: session.createdAt,
        submittedAt,
      });
      fs.writeFileSync(file, md, "utf8");
      return file;
    } catch (e: any) {
      logger.warn("WebSocket", "Failed to write transcript .md", {
        sessionId: session.id,
        error: String(e?.message ?? e),
      });
      return null;
    }
  }

  /** Resumo do estado da sessão para logs de erro / /debug. */
  private snapshotSession(session: SessionState): Record<string, unknown> {
    return {
      id: session.id,
      phase: session.phase,
      ageMs: Date.now() - session.createdAt,
      submitted: session.submitted,
      wsConnected: !!session.ws && session.ws.readyState === WebSocket.OPEN,
      openerStatus: session.openerStatus,
      openerPid: session.openerPid,
      openerError: session.openerError,
      clientIp: session.clientIp,
      bytesIn: session.bytesIn,
      messagesIn: session.messagesIn,
      questionCount: Array.isArray(session.questions)
        ? session.questions.length
        : 0,
      hasSessionTimer: !!session.timeoutTimer,
      hasConnectTimer: !!session.connectTimer,
    };
  }

  private handleConnection(ws: WebSocket, req: any): void {
    const url = new URL(req.url || "", `http://localhost:${this.port}`);
    const sessionId = url.searchParams.get("sessionId");

    const remoteAddr =
      (req.socket?.remoteAddress as string | undefined) ?? "unknown";
    const ua = (req.headers?.["user-agent"] as string | undefined) ?? "";
    const uaShort = ua.length > 120 ? ua.slice(0, 120) + "…" : ua;

    if (!sessionId) {
      logger.warn("WebSocket", "Connection missing sessionId, closing", {
        remoteAddr,
        ua: uaShort,
      });
      ws.close();
      return;
    }

    const session = this.sessions.get(sessionId);
    if (!session) {
      logger.warn("WebSocket", "Session not found", {
        sessionId,
        remoteAddr,
      });
      ws.close();
      return;
    }

    session.ws = ws;
    session.clientIp = remoteAddr;
    session.clientUa = uaShort;

    if (session.connectTimer) {
      clearTimeout(session.connectTimer);
      session.connectTimer = null;
    }

    const phaseConn = this.markPhase(session, "ws_connected");
    logger.info("WebSocket", "Phase: ws_connected", {
      sessionId,
      remoteAddr,
      ua: uaShort,
      phaseDurMs: phaseConn.phaseDurMs,
      totalDurMs: phaseConn.totalDurMs,
    });

    // Session meta — envia o timeout REAL configurado (null = sem limite, default).
    this.sendMessage(ws, {
      type: "SESSION_META",
      payload: {
        timeoutMs: this.sessionTimeoutMs > 0 ? this.sessionTimeoutMs : null,
      },
    });

    const questionsPayloadBytes = Buffer.byteLength(
      JSON.stringify(session.questions),
      "utf8"
    );
    this.sendMessage(ws, {
      type: "NEW_QUESTION",
      payload: session.questions,
    });
    const phaseSent = this.markPhase(session, "questions_sent");
    logger.info("WebSocket", "Phase: questions_sent", {
      sessionId,
      bytes: questionsPayloadBytes,
      phaseDurMs: phaseSent.phaseDurMs,
      totalDurMs: phaseSent.totalDurMs,
    });

    ws.on("message", (rawMessage) => {
      this.handleMessage(sessionId, rawMessage);
    });

    // Handle disconnect — se ainda há sessão pendente sem submit, rejeitar Promise
    // (anteriormente apenas logava: tool ficava "Running" eternamente quando o
    // usuário fechava a aba sem responder).
    ws.on("close", () => {
      const current = this.sessions.get(sessionId);
      if (!current) {
        logger.debug("WebSocket", "Client disconnected (cleaned)", {
          sessionId,
        });
        return;
      }
      if (current.submitted) {
        logger.debug("WebSocket", "Client disconnected after submit", {
          sessionId,
        });
        return;
      }
      const ageMs = Date.now() - current.createdAt;
      logger.warn(
        "WebSocket",
        "Client disconnected without submit — rejecting tool call",
        { sessionId, ageMs, pending: this.sessions.size }
      );
      this.handleSessionError(
        sessionId,
        new Error(
          "User closed the question window without submitting answers"
        )
      );
    });

    ws.on("error", (error) => {
      logger.error("WebSocket", "Connection error", { sessionId, error });
      this.handleSessionError(
        sessionId,
        new Error("WebSocket connection error")
      );
    });
  }

  private handleMessage(sessionId: string, rawMessage: any): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      logger.warn("WebSocket", "Message received but session not found", {
        sessionId,
      });
      return;
    }

    const raw = rawMessage?.toString?.() ?? String(rawMessage ?? "");
    const bytes = Buffer.byteLength(raw, "utf8");
    session.bytesIn += bytes;
    session.messagesIn += 1;

    try {
      const message = JSON.parse(raw);
      logger.debug("WebSocket", "WS message received", {
        sessionId,
        type: message.type,
        bytes,
        messagesIn: session.messagesIn,
        bytesInTotal: session.bytesIn,
      });

      if (message.type === "SUBMIT_ANSWERS") {
        // Marca antes de resolver/limpar para o handler ws.on("close") (que
        // dispara em seguida quando o cliente roda window.close) saber que foi
        // um encerramento legítimo e não rejeitar a Promise.
        session.submitted = true;
        if (session.timeoutTimer) {
          clearTimeout(session.timeoutTimer);
          session.timeoutTimer = null;
        }
        if (session.connectTimer) {
          clearTimeout(session.connectTimer);
          session.connectTimer = null;
        }

        const phaseSubmit = this.markPhase(session, "submitted");
        const answerJson = (() => {
          try {
            return JSON.stringify(message.payload ?? null);
          } catch {
            return null;
          }
        })();
        const answerBytes = answerJson
          ? Buffer.byteLength(answerJson, "utf8")
          : 0;
        const answerPreview =
          answerJson && answerJson.length > 4000
            ? answerJson.slice(0, 4000) + "…"
            : answerJson;
        const answersCount = Array.isArray(message.payload)
          ? message.payload.length
          : message.payload
          ? 1
          : 0;

        // Grava o transcript ANTES de resolver: se o arquivo existir, o Submit
        // chegou ao servidor — mesmo que a resposta do MCP nunca volte ao Cursor.
        const answersMap =
          message.payload && typeof message.payload === "object"
            ? (message.payload.answers ?? message.payload)
            : {};
        const transcriptPath = this.writeTranscript(
          session,
          answersMap as Record<string, any>,
          Date.now()
        );

        session.resolve(message.payload);

        logger.info("WebSocket", "Phase: submitted", {
          sessionId,
          phaseDurMs: phaseSubmit.phaseDurMs,
          totalDurMs: phaseSubmit.totalDurMs,
          answersCount,
          answerBytes,
          bytesInTotal: session.bytesIn,
          transcript: transcriptPath,
          answer: answerPreview,
        });

        if (session.ws && session.ws.readyState === WebSocket.OPEN) {
          this.sendMessage(session.ws, { type: "CLOSE" });
        }

        this.sessions.delete(sessionId);
      } else if (message.type === "CLIENT_CLOSING") {
        logger.info("WebSocket", "CLIENT_CLOSING received from client", {
          sessionId,
          phase: session.phase,
        });
        this.handleSessionError(
          sessionId,
          new Error(
            "User closed the question window without submitting answers"
          )
        );
      } else if (message.type === "ERROR") {
        this.handleSessionError(
          sessionId,
          new Error(`Client error: ${message.error}`)
        );
      } else {
        logger.warn("WebSocket", "Unknown WS message type", {
          sessionId,
          type: message.type,
        });
      }
    } catch (error) {
      logger.error("WebSocket", "Message parse error", {
        sessionId,
        bytes,
        rawPreview: raw.length > 200 ? raw.slice(0, 200) + "…" : raw,
        error,
      });
      this.handleSessionError(sessionId, new Error("Invalid message format"));
    }
  }

  private sendMessage(ws: WebSocket, message: any): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    } else {
      throw new Error("WebSocket not ready");
    }
  }

  private handleSessionError(sessionId: string, error: Error): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    if (session.timeoutTimer) {
      clearTimeout(session.timeoutTimer);
      session.timeoutTimer = null;
    }
    if (session.connectTimer) {
      clearTimeout(session.connectTimer);
      session.connectTimer = null;
    }

    this.markPhase(session, "errored");
    logger.warn("WebSocket", "Session error", {
      message: error.message,
      pending_before: this.sessions.size,
      session: this.snapshotSession(session),
    });

    if (session.ws && session.ws.readyState === WebSocket.OPEN) {
      try {
        this.sendMessage(session.ws, {
          type: "ERROR",
          error: error.message,
        });
      } catch (e) {
        logger.warn("WebSocket", "Failed to send error to client", { sessionId, e });
      }
      session.ws.close();
    }

    session.reject(error);

    this.sessions.delete(sessionId);
  }

  // Create session and open browser
  async createSession(
    sessionId: string,
    questions: any,
    resolve: (result: any) => void,
    reject: (error: Error) => void
  ): Promise<void> {
    const createdAt = Date.now();
    const questionCount = Array.isArray(questions) ? questions.length : 0;
    const questionsBytes = Buffer.byteLength(
      JSON.stringify(questions ?? null),
      "utf8"
    );
    logger.info("WebSocket", "Phase: created", {
      sessionId,
      pending: this.sessions.size + 1,
      questionCount,
      questionsBytes,
    });

    const session: SessionState = {
      id: sessionId,
      questions,
      resolve,
      reject,
      ws: null,
      createdAt,
      submitted: false,
      timeoutTimer: null,
      connectTimer: null,
      openerPid: null,
      openerStatus: "pending",
      phase: "created",
      phaseAt: { created: createdAt },
      bytesIn: 0,
      messagesIn: 0,
    };

    if (this.sessionTimeoutMs > 0) {
      session.timeoutTimer = setTimeout(() => {
        const live = this.sessions.get(sessionId);
        if (!live || live.submitted) return;
        const ageMs = Date.now() - live.createdAt;
        logger.warn("WebSocket", "Session timeout", {
          sessionId,
          ageMs,
          limitMs: this.sessionTimeoutMs,
        });
        this.handleSessionError(
          sessionId,
          new Error(
            `Session timed out after ${this.sessionTimeoutMs}ms without user response`
          )
        );
      }, this.sessionTimeoutMs);
      session.timeoutTimer.unref?.();
    }

    if (this.browserConnectTimeoutMs > 0) {
      session.connectTimer = setTimeout(() => {
        const live = this.sessions.get(sessionId);
        if (!live || live.ws || live.submitted) return;
        const ageMs = Date.now() - live.createdAt;
        logger.warn(
          "WebSocket",
          "Browser did not connect — likely open() failed silently",
          {
            sessionId,
            ageMs,
            limitMs: this.browserConnectTimeoutMs,
            openerStatus: live.openerStatus,
            openerPid: live.openerPid,
            openerError: live.openerError,
          }
        );
        this.handleSessionError(
          sessionId,
          new Error(
            `Browser window did not connect within ${this.browserConnectTimeoutMs}ms. ` +
              `Open URL manually: http://localhost:${this.port}/?sessionId=${sessionId}`
          )
        );
      }, this.browserConnectTimeoutMs);
      session.connectTimer.unref?.();
    }

    this.sessions.set(sessionId, session);

    const url = `http://localhost:${this.port}/?sessionId=${sessionId}`;
    logger.info("WebSocket", "Opening browser", { sessionId, url });

    const tBeforeOpen = Date.now();
    const result = await openUrlSafe(url);
    const openerSpawnDurMs = Date.now() - tBeforeOpen;
    session.openerStatus = result.ok ? "spawned" : "failed";
    session.openerPid = result.pid;
    session.openerError = result.error;

    if (!result.ok) {
      logger.error("WebSocket", "Failed to open browser", {
        sessionId,
        error: result.error,
        openerSpawnDurMs,
      });
      this.handleSessionError(
        sessionId,
        new Error(
          `Cannot open browser: ${result.error ?? "unknown"}. ` +
            `Open URL manually: ${url}`
        )
      );
      throw new Error(result.error ?? "Cannot open browser");
    }

    const phaseSpawn = this.markPhase(session, "opener_spawned");
    logger.info("WebSocket", "Phase: opener_spawned", {
      sessionId,
      pid: result.pid,
      openerSpawnDurMs,
      phaseDurMs: phaseSpawn.phaseDurMs,
      totalDurMs: phaseSpawn.totalDurMs,
    });
  }

  async cleanup(): Promise<void> {
    logger.info("WebSocket", "Cleaning up...");

    for (const [sessionId] of this.sessions.entries()) {
      this.handleSessionError(sessionId, new Error("Server shutting down"));
    }

    return new Promise((resolve) => {
      this.wss.close(() => {
        logger.info("WebSocket", "Server closed");
        resolve();
      });
    });
  }

  getSessionCount(): number {
    return this.sessions.size;
  }

  /** Valores efetivos após parse de AUQP_* (ms). 0 = desabilitado. */
  getResolvedTimeouts(): {
    sessionTimeoutMs: number;
    browserConnectTimeoutMs: number;
  } {
    return {
      sessionTimeoutMs: this.sessionTimeoutMs,
      browserConnectTimeoutMs: this.browserConnectTimeoutMs,
    };
  }

  /** Snapshot leve das sessões ativas para o endpoint /debug. */
  describeSessions(): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    for (const [, s] of this.sessions.entries()) {
      out.push({
        ...this.snapshotSession(s),
        phaseAt: s.phaseAt,
        clientUa: s.clientUa,
        hasSessionTimer: !!s.timeoutTimer,
        hasConnectTimer: !!s.connectTimer,
      });
    }
    return out;
  }
}
