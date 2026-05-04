#!/usr/bin/env node
import "dotenv/config"; // Load .env file
import express, { type Request, type Response, type NextFunction } from "express";
import { WebSocketServer } from "ws";
import { createServer } from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketService } from "./ws-service.js";
import { MCPServerService } from "./mcp-server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Limite do body JSON (MCP + tools/call). Padrão do express.json é 100kb e trunca/quebra payloads grandes. */
function resolveJsonBodyLimit(): string {
  const raw = process.env.AUQP_JSON_BODY_LIMIT?.trim();
  return raw && raw.length > 0 ? raw : "50mb";
}

// --- Configuration ---
interface Config {
  PORT: number;
}

const DEFAULT_CONFIG: Config = {
  PORT: 3456,
};

/**
 * Parse configuration from environment variables and command line arguments
 * Priority: CLI args > Environment variables > Defaults
 */
function parseConfig(): Config {
  const config: Config = {
    // 1. Defaults
    ...DEFAULT_CONFIG,
  };

  // 2. Environment variables
  if (process.env.PORT) {
    const port = parseInt(process.env.PORT, 10);
    if (!isNaN(port) && port > 0 && port <= 65535) {
      config.PORT = port;
    } else {
      console.error(
        `[Config] Invalid PORT environment variable: ${process.env.PORT}`
      );
    }
  }

  // 3. Command line arguments (override environment variables)
  const args = process.argv.slice(2);
  for (const arg of args) {
    if (arg.startsWith("--port=")) {
      const port = parseInt(arg.split("=")[1], 10);
      if (!isNaN(port) && port > 0 && port <= 65535) {
        config.PORT = port;
      } else {
        console.error(`[Config] Invalid --port argument: ${arg}`);
      }
    }
  }

  return config;
}

// --- Main ---
async function main() {
  console.error("=== Server Starting ===");

  try {
    const config = parseConfig();
    console.error(`[Main] Configuration:`);
    console.error(`[Main] - Port: ${config.PORT}`);

    // Create Express app
    const app = express();
    const jsonBodyLimit = resolveJsonBodyLimit();
    console.error(`[Main] express.json body limit: ${jsonBodyLimit}`);

    // Middleware — limite alto para tools/call com muitas opções / textos longos (ETL, SQL, etc.)
    app.use(express.json({ limit: jsonBodyLimit }));
    app.use(express.static(path.join(__dirname, "../public")));

    // Health check endpoint
    app.get("/health", (_req, res) => {
      res.json({
        status: "ok",
        timestamp: new Date().toISOString(),
        activeSessions: wsService.getSessionCount(),
      });
    });

    // Create HTTP server
    const server = createServer(app);

    // Create WebSocket server with /ws path
    const wss = new WebSocketServer({
      server,
      path: "/ws",
    });

    // Initialize services
    const wsService = new WebSocketService(wss, config.PORT);
    const mcpService = new MCPServerService(wsService);

    // MCP routes
    app.post("/mcp", async (req, res) => {
      await mcpService.handleRequest(req, res);
    });

    app.get("/mcp", (_req, res) => {
      res.status(405).json({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed. Use POST.",
        },
        id: null,
      });
    });

    app.delete("/mcp", (_req, res) => {
      res.status(405).json({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed. Use POST.",
        },
        id: null,
      });
    });

    // Erros de parse do body em /mcp: devolver JSON-RPC (evita HTML do Express quebrando o cliente MCP)
    app.use(
      (
        err: unknown,
        req: Request,
        res: Response,
        next: NextFunction
      ): void => {
        if (req.path !== "/mcp") {
          next(err);
          return;
        }
        const anyErr = err as {
          type?: string;
          status?: number;
          statusCode?: number;
          message?: string;
        };
        const isParse =
          anyErr.type === "entity.parse.failed" ||
          err instanceof SyntaxError ||
          (anyErr.status === 400 &&
            typeof anyErr.message === "string" &&
            /JSON|Unexpected token|parse|position/i.test(anyErr.message));
        if (isParse) {
          console.error("[Main] MCP body JSON parse error:", anyErr.message);
          res.status(400).json({
            jsonrpc: "2.0",
            error: {
              code: -32700,
              message: "Parse error: invalid JSON body",
              data: anyErr.message ?? String(err),
            },
            id: null,
          });
          return;
        }
        const status = anyErr.statusCode ?? anyErr.status;
        const msg = String(anyErr.message ?? err);
        const tooLarge =
          anyErr.type === "entity.too.large" ||
          status === 413 ||
          /request entity too large/i.test(msg);
        if (tooLarge) {
          console.error("[Main] MCP body too large:", msg);
          res.status(413).json({
            jsonrpc: "2.0",
            error: {
              code: -32700,
              message: `Body exceeds limit (${jsonBodyLimit}). Set AUQP_JSON_BODY_LIMIT (e.g. 80mb).`,
              data: anyErr.message,
            },
            id: null,
          });
          return;
        }
        next(err);
      }
    );

    // Start server
    server.listen(config.PORT, () => {
      console.error(`[Main] Server listening on port ${config.PORT}`);
      console.error(`[Main] - HTTP: http://localhost:${config.PORT}`);
      console.error(`[Main] - WebSocket: ws://localhost:${config.PORT}/ws`);
      console.error(`[Main] - MCP: http://localhost:${config.PORT}/mcp`);
      console.error(`[Main] - Health: http://localhost:${config.PORT}/health`);
    });

    // Graceful shutdown
    const shutdown = async () => {
      console.error("[Main] Shutting down...");
      await wsService.cleanup();
      server.close(() => {
        console.error("[Main] Server closed");
        process.exit(0);
      });
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (error) {
    console.error("[Main] Startup failed:", error);
    process.exit(1);
  }
}

main();
