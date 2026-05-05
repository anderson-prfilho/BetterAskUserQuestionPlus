import { WebSocketServer, WebSocket } from "ws";

// --- Types ---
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

export class WebSocketService {
  private wss: WebSocketServer;
  private sessions = new Map<string, SessionState>();
  private port: number;
  private sessionTimeoutMs: number;

  constructor(wss: WebSocketServer, port = 3456) {
    this.wss = wss;
    this.port = port;
    this.sessionTimeoutMs = resolveSessionTimeoutMs();
    if (this.sessionTimeoutMs > 0) {
      console.error(
        `[WebSocket] Session timeout enabled: ${this.sessionTimeoutMs}ms`
      );
    } else {
      console.error(
        "[WebSocket] Session timeout disabled (AUQP_SESSION_TIMEOUT_MS unset/0)"
      );
    }
    this.setupWebSocket();
  }

  private setupWebSocket() {
    this.wss.on("connection", (ws, req) => {
      this.handleConnection(ws, req);
    });

    this.wss.on("error", (error) => {
      console.error("[WebSocket] Server error:", error);
    });
  }

  private handleConnection(ws: WebSocket, req: any) {
    const url = new URL(req.url || "", `http://localhost:${this.port}`);
    const sessionId = url.searchParams.get("sessionId");

    if (!sessionId) {
      console.error("[WebSocket] Connection missing sessionId, closing");
      ws.close();
      return;
    }

    const session = this.sessions.get(sessionId);
    if (!session) {
      console.error("[WebSocket] Session not found:", sessionId);
      ws.close();
      return;
    }

    console.error("[WebSocket] Client connected:", sessionId);
    session.ws = ws;

    // Session meta — envia o timeout REAL configurado (null = sem limite, default).
    this.sendMessage(ws, {
      type: "SESSION_META",
      payload: {
        timeoutMs: this.sessionTimeoutMs > 0 ? this.sessionTimeoutMs : null,
      },
    });

    // Send questions to client
    this.sendMessage(ws, {
      type: "NEW_QUESTION",
      payload: session.questions,
    });
    console.error("[WebSocket] Questions sent to client:", sessionId);

    // Handle messages
    ws.on("message", (rawMessage) => {
      this.handleMessage(sessionId, rawMessage);
    });

    // Handle disconnect — se ainda há sessão pendente sem submit, rejeitar Promise
    // (anteriormente apenas logava: tool ficava "Running" eternamente quando o
    // usuário fechava a aba sem responder).
    ws.on("close", () => {
      const current = this.sessions.get(sessionId);
      if (!current) {
        console.error("[WebSocket] Client disconnected (cleaned):", sessionId);
        return;
      }
      if (current.submitted) {
        console.error(
          "[WebSocket] Client disconnected after submit:",
          sessionId
        );
        return;
      }
      const ageMs = Date.now() - current.createdAt;
      console.error(
        `[WebSocket] Client disconnected without submit: ${sessionId} (age=${ageMs}ms, pending=${this.sessions.size}) — rejecting tool call`
      );
      this.handleSessionError(
        sessionId,
        new Error(
          "User closed the question window without submitting answers"
        )
      );
    });

    // Handle errors
    ws.on("error", (error) => {
      console.error("[WebSocket] Connection error:", sessionId, error);
      this.handleSessionError(
        sessionId,
        new Error("WebSocket connection error")
      );
    });
  }

  private handleMessage(sessionId: string, rawMessage: any) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.error(
        "[WebSocket] Message received but session not found:",
        sessionId
      );
      return;
    }

    try {
      const message = JSON.parse(rawMessage.toString());
      console.error(
        "[WebSocket] Message received:",
        message.type,
        "from",
        sessionId
      );

      if (message.type === "SUBMIT_ANSWERS") {
        // Marca antes de resolver/limpar para o handler ws.on("close") (que
        // dispara em seguida quando o cliente roda window.close) saber que foi
        // um encerramento legítimo e não rejeitar a Promise.
        session.submitted = true;
        if (session.timeoutTimer) {
          clearTimeout(session.timeoutTimer);
          session.timeoutTimer = null;
        }

        session.resolve(message.payload);
        const ageMs = Date.now() - session.createdAt;
        console.error(
          `[WebSocket] Answers submitted: ${sessionId} (age=${ageMs}ms)`
        );

        // Send close message
        if (session.ws && session.ws.readyState === WebSocket.OPEN) {
          this.sendMessage(session.ws, { type: "CLOSE" });
        }

        this.sessions.delete(sessionId);
      } else if (message.type === "CLIENT_CLOSING") {
        // Sinal explícito do frontend ao usuário fechar/recarregar a aba sem
        // submeter (beforeunload). Rejeita imediatamente em vez de esperar o
        // ws.on("close") — útil para feedback rápido ao agente Cursor.
        console.error(
          "[WebSocket] CLIENT_CLOSING received from client:",
          sessionId
        );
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
      }
    } catch (error) {
      console.error("[WebSocket] Message parse error:", sessionId, error);
      this.handleSessionError(sessionId, new Error("Invalid message format"));
    }
  }

  private sendMessage(ws: WebSocket, message: any) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    } else {
      throw new Error("WebSocket not ready");
    }
  }

  private handleSessionError(sessionId: string, error: Error) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    if (session.timeoutTimer) {
      clearTimeout(session.timeoutTimer);
      session.timeoutTimer = null;
    }

    const ageMs = Date.now() - session.createdAt;
    console.error(
      `[WebSocket] Session error: ${sessionId} (age=${ageMs}ms, pending_before=${this.sessions.size}) — ${error.message}`
    );

    // Send error message to client before closing
    if (session.ws && session.ws.readyState === WebSocket.OPEN) {
      try {
        this.sendMessage(session.ws, {
          type: "ERROR",
          error: error.message,
        });
      } catch (e) {
        console.error("[WebSocket] Failed to send error to client:", e);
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
    console.error(
      `[WebSocket] Creating session: ${sessionId} (pending=${
        this.sessions.size + 1
      })`
    );

    const session: SessionState = {
      id: sessionId,
      questions,
      resolve,
      reject,
      ws: null,
      createdAt: Date.now(),
      submitted: false,
      timeoutTimer: null,
    };

    if (this.sessionTimeoutMs > 0) {
      session.timeoutTimer = setTimeout(() => {
        const live = this.sessions.get(sessionId);
        if (!live || live.submitted) return;
        const ageMs = Date.now() - live.createdAt;
        console.error(
          `[WebSocket] Session timeout: ${sessionId} after ${ageMs}ms (limit=${this.sessionTimeoutMs}ms)`
        );
        this.handleSessionError(
          sessionId,
          new Error(
            `Session timed out after ${this.sessionTimeoutMs}ms without user response`
          )
        );
      }, this.sessionTimeoutMs);
      // Não bloquear o event loop só para manter a sessão viva.
      session.timeoutTimer.unref?.();
    }

    this.sessions.set(sessionId, session);

    // Open browser
    const url = `http://localhost:${this.port}/?sessionId=${sessionId}`;
    console.error("[WebSocket] Opening browser:", url);

    try {
      const open = (await import("open")).default;
      await open(url);
      console.error("[WebSocket] Browser opened:", sessionId);
    } catch (error) {
      console.error("[WebSocket] Failed to open browser:", error);
      this.handleSessionError(sessionId, new Error("Cannot open browser"));
      throw error;
    }
  }

  async cleanup(): Promise<void> {
    console.error("[WebSocket] Cleaning up...");

    // Clear all sessions
    for (const [sessionId] of this.sessions.entries()) {
      this.handleSessionError(sessionId, new Error("Server shutting down"));
    }

    // Close WebSocket server
    return new Promise((resolve) => {
      this.wss.close(() => {
        console.error("[WebSocket] Server closed");
        resolve();
      });
    });
  }

  getSessionCount(): number {
    return this.sessions.size;
  }
}
