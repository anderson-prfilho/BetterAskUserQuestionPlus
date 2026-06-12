#!/usr/bin/env node
import "dotenv/config"; // Load .env file
import express, { type Request, type Response, type NextFunction } from "express";
import { WebSocketServer } from "ws";
import { createServer } from "http";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { WebSocketService } from "./ws-service.js";
import { MCPServerService } from "./mcp-server.js";
import { logger } from "./logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const requireFromHere = createRequire(import.meta.url);

/** Limite do body JSON (MCP + tools/call). Padrão do express.json é 100kb e trunca/quebra payloads grandes. */
function resolveJsonBodyLimit(): string {
  const raw = process.env.AUQP_JSON_BODY_LIMIT?.trim();
  return raw && raw.length > 0 ? raw : "50mb";
}

/**
 * Resolve um asset embarcado em node_modules (UMD/min) para servir como /vendor/<file>.
 * Retorna null se a dependência não estiver presente (evita crash em ambientes degradados).
 *
 * Estratégia: tenta resolver direto pelo Node exports. Se o pacote restringe subpaths
 * em "exports" (caso do marked v18+ que só expõe "." e "./package.json"), usa o package.json
 * — sempre exportado — para descobrir o diretório raiz do pacote e concatena o caminho relativo.
 */
function resolveVendorAsset(moduleSubpath: string): string | null {
  try {
    return requireFromHere.resolve(moduleSubpath);
  } catch (e1) {
    const firstSlash = moduleSubpath.indexOf("/");
    if (firstSlash > 0) {
      const pkg = moduleSubpath.slice(0, firstSlash);
      const rel = moduleSubpath.slice(firstSlash + 1);
      try {
        const pkgJsonPath = requireFromHere.resolve(`${pkg}/package.json`);
        const pkgDir = path.dirname(pkgJsonPath);
        const candidate = path.join(pkgDir, rel);
        if (!fs.existsSync(candidate)) {
          logger.warn(
            "Main",
            `Vendor fallback resolved path does not exist: ${candidate}`
          );
          return null;
        }
        return candidate;
      } catch (e2) {
        logger.warn(
          "Main",
          `Vendor fallback (package.json) failed: ${moduleSubpath}`,
          e2
        );
      }
    }
    logger.warn("Main", `Vendor asset not resolvable: ${moduleSubpath}`, e1);
    return null;
  }
}

/** Mapa de assets vendor expostos em /vendor/<key>. Manter sufixos .js / .min.js consistentes. */
const VENDOR_ASSETS: Record<string, string> = {
  "marked.umd.js": "marked/lib/marked.umd.js",
  "purify.min.js": "dompurify/dist/purify.min.js",
};

/** Heartbeat: log periódico de "estou vivo" (default 60s; 0 = off). */
function resolveHeartbeatMs(): number {
  const raw = process.env.AUQP_HEARTBEAT_MS?.trim();
  if (raw === undefined) return 60_000;
  if (raw === "" || raw === "0") return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 60_000;
}

/** Lê metadata do package.json (versão / nome) sem quebrar se faltar. */
function readPackageMeta(): { name: string; version: string } {
  try {
    const p = path.join(__dirname, "..", "package.json");
    const txt = fs.readFileSync(p, "utf8");
    const j = JSON.parse(txt);
    return {
      name: typeof j?.name === "string" ? j.name : "ask-user-question-plus",
      version: typeof j?.version === "string" ? j.version : "0.0.0",
    };
  } catch {
    return { name: "ask-user-question-plus", version: "0.0.0" };
  }
}

/** mtime do dist/index.js (build timestamp); ajuda a confirmar qual build está rodando. */
function readBuildMtime(): string | null {
  try {
    const p = fileURLToPath(import.meta.url);
    return fs.statSync(p).mtime.toISOString();
  } catch {
    return null;
  }
}

/** Devolve apenas as variáveis de ambiente AUQP_* (sem mascarar — não há segredo aqui). */
function dumpAuqpEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith("AUQP_") && v !== undefined) out[k] = v;
  }
  return out;
}

/** IP do cliente em requests HTTP (Express): trata x-forwarded-for + remoteAddress. */
function getReqIp(req: Request): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.length > 0) return xff.split(",")[0].trim();
  return (req.socket?.remoteAddress as string | undefined) ?? "unknown";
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
      logger.warn(
        "Config",
        `Invalid PORT environment variable: ${process.env.PORT}`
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
        logger.warn("Config", `Invalid --port argument: ${arg}`);
      }
    }
  }

  return config;
}

// --- Main ---
const PKG = readPackageMeta();
const BUILD_MTIME = readBuildMtime();

async function main() {
  logger.info("Main", "=== Server Starting ===", {
    app: PKG.name,
    version: PKG.version,
    buildMtime: BUILD_MTIME,
    pid: process.pid,
    ppid: process.ppid,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cwd: process.cwd(),
    execPath: process.execPath,
    logFile: logger.getLogFilePath(),
    env: dumpAuqpEnv(),
  });

  try {
    const config = parseConfig();
    const app = express();
    const jsonBodyLimit = resolveJsonBodyLimit();
    const heartbeatMs = resolveHeartbeatMs();
    logger.info("Main", "Configuration", {
      port: config.PORT,
      jsonBodyLimit,
      sessionTimeoutMs: process.env.AUQP_SESSION_TIMEOUT_MS ?? "(unset/0)",
      browserTimeoutMs:
        process.env.AUQP_BROWSER_TIMEOUT_MS ?? "(default 60000)",
      heartbeatMs: heartbeatMs > 0 ? heartbeatMs : "(off)",
    });

    // Middleware — limite alto para tools/call com muitas opções / textos longos (ETL, SQL, etc.)
    app.use(express.json({ limit: jsonBodyLimit }));

    // Vendor assets (marked + DOMPurify) — servidos diretamente de node_modules.
    // Mantemos o front 100% offline sem CDN e sem committar bundles minificados no repo.
    const vendorHits = new Set<string>();
    for (const [assetName, moduleSubpath] of Object.entries(VENDOR_ASSETS)) {
      const resolvedPath = resolveVendorAsset(moduleSubpath);
      logger.info("Main", "Vendor asset registered", {
        asset: assetName,
        modulePath: moduleSubpath,
        resolvedPath: resolvedPath ?? "(missing)",
      });
      app.get(`/vendor/${assetName}`, (req, res) => {
        const ip = getReqIp(req);
        if (!vendorHits.has(assetName)) {
          vendorHits.add(assetName);
          logger.info("HTTP", `Vendor asset first hit: ${assetName}`, { ip });
        } else {
          logger.debug("HTTP", `Vendor asset hit: ${assetName}`, { ip });
        }
        if (!resolvedPath) {
          logger.warn("HTTP", `Vendor asset missing on disk: ${assetName}`);
          res.status(503).type("application/javascript")
            .send(`/* AUQP: vendor asset \"${assetName}\" missing — reinstall deps */`);
          return;
        }
        res.type("application/javascript").sendFile(resolvedPath);
      });
    }

    app.use(express.static(path.join(__dirname, "../public")));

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

    // Health check endpoint
    app.get("/health", (req, res) => {
      logger.debug("HTTP", "GET /health", { ip: getReqIp(req) });
      const timeouts = wsService.getResolvedTimeouts();
      res.json({
        status: "ok",
        timestamp: new Date().toISOString(),
        activeSessions: wsService.getSessionCount(),
        version: PKG.version,
        uptimeMs: Math.round(process.uptime() * 1000),
        sessionTimeoutMs: timeouts.sessionTimeoutMs || null,
        browserConnectTimeoutMs: timeouts.browserConnectTimeoutMs || null,
      });
    });

    // Debug endpoint — útil para diagnosticar travas sem depender do Cursor.
    app.get("/debug", (req, res) => {
      const ip = getReqIp(req);
      const tailParam = Number(
        (req.query.tail as string | undefined) ?? "100"
      );
      const tail = Number.isFinite(tailParam)
        ? Math.max(0, Math.min(2000, Math.trunc(tailParam)))
        : 100;
      const minLevel = (req.query.level as string | undefined)?.toLowerCase();
      const ring = logger.getRing();
      const filtered = minLevel
        ? ring.filter((l) => new RegExp(`\\b${minLevel.toUpperCase()}\\b`).test(l))
        : ring;
      logger.debug("HTTP", "GET /debug", { ip, tail, minLevel: minLevel ?? null });
      const mem = process.memoryUsage();
      const timeouts = wsService.getResolvedTimeouts();
      res.json({
        status: "ok",
        timestamp: new Date().toISOString(),
        app: PKG.name,
        version: PKG.version,
        buildMtime: BUILD_MTIME,
        pid: process.pid,
        ppid: process.ppid,
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cwd: process.cwd(),
        uptimeMs: Math.round(process.uptime() * 1000),
        loggerStartedAt: new Date(logger.getStartedAt()).toISOString(),
        logFile: logger.getLogFilePath(),
        logDir: logger.getLogDir(),
        env: dumpAuqpEnv(),
        resolvedTimeouts: timeouts,
        memoryMB: {
          rss: Math.round(mem.rss / 1024 / 1024),
          heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
          heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
          external: Math.round(mem.external / 1024 / 1024),
        },
        sessions: wsService.describeSessions(),
        sessionsCount: wsService.getSessionCount(),
        ringLines: ring.length,
        recentLogs: filtered.slice(-tail),
      });
    });

    // MCP routes
    app.post("/mcp", async (req, res) => {
      const tStart = Date.now();
      const reqId =
        typeof req.body?.id === "string" || typeof req.body?.id === "number"
          ? String(req.body.id)
          : "?";
      const method = typeof req.body?.method === "string" ? req.body.method : "?";
      logger.debug("HTTP", `POST /mcp received`, { reqId, method });
      res.on("finish", () => {
        logger.debug("HTTP", `POST /mcp finished`, {
          reqId,
          method,
          status: res.statusCode,
          durMs: Date.now() - tStart,
        });
      });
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
          logger.warn("Main", `MCP body JSON parse error: ${anyErr.message}`);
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
          logger.warn("Main", `MCP body too large: ${msg}`);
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
      logger.info("Main", `Server listening on port ${config.PORT}`, {
        http: `http://localhost:${config.PORT}`,
        ws: `ws://localhost:${config.PORT}/ws`,
        mcp: `http://localhost:${config.PORT}/mcp`,
        health: `http://localhost:${config.PORT}/health`,
        debug: `http://localhost:${config.PORT}/debug`,
      });
    });

    // Heartbeat — última prova de vida útil quando o servidor congela.
    if (heartbeatMs > 0) {
      const tick = () => {
        const mem = process.memoryUsage();
        logger.info("Heartbeat", "alive", {
          uptimeMs: Math.round(process.uptime() * 1000),
          sessions: wsService.getSessionCount(),
          rssMB: Math.round(mem.rss / 1024 / 1024),
          heapMB: Math.round(mem.heapUsed / 1024 / 1024),
        });
      };
      const interval = setInterval(tick, heartbeatMs);
      interval.unref?.();
    }

    // Last-resort handlers — não derrubar o servidor por uma promise órfã.
    process.on("uncaughtException", (err) => {
      logger.error("Process", "uncaughtException", err);
    });
    process.on("unhandledRejection", (reason) => {
      logger.error("Process", "unhandledRejection", reason);
    });

    // Graceful shutdown
    const shutdown = async (signal: string) => {
      logger.info("Main", `Shutting down (signal=${signal})`);
      await wsService.cleanup();
      server.close(() => {
        logger.info("Main", "Server closed");
        process.exit(0);
      });
    };

    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
  } catch (error) {
    logger.error("Main", "Startup failed", error);
    process.exit(1);
  }
}

main();
