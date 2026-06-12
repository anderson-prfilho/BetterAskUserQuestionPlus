import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Logger persistente em arquivo, projetado para sobreviver a stderr órfão
 * (terminal pai morto), que é a hipótese principal por trás de travas onde o
 * servidor para de responder até o /health. Nunca lança e nunca bloqueia o
 * caller — falhas de I/O são absorvidas silenciosamente.
 *
 * Variáveis de ambiente:
 *  - AUQP_LOG_DIR        diretório (default: <repo>/logs)
 *  - AUQP_LOG_LEVEL      debug | info | warn | error (default: info)
 *  - AUQP_LOG_RING       quantas linhas manter em memória para /debug (default: 500)
 *  - AUQP_LOG_STDERR     "1" para também escrever em process.stderr (default: 0).
 *                        Mantido OPT-IN porque stderr síncrono no Windows é
 *                        justamente o vetor de trava que motiva este logger.
 */

type Level = "debug" | "info" | "warn" | "error";

const LEVELS: Record<Level, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function resolveLogsDir(): string {
  const envDir = process.env.AUQP_LOG_DIR?.trim();
  if (envDir && envDir.length > 0) return envDir;
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, "..", "logs");
}

function resolveMinLevel(): number {
  const raw = (process.env.AUQP_LOG_LEVEL ?? "info").toLowerCase().trim();
  return LEVELS[raw as Level] ?? LEVELS.info;
}

function resolveRingSize(): number {
  const raw = process.env.AUQP_LOG_RING?.trim();
  if (!raw) return 500;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 100_000 ? n : 500;
}

function shouldTeeStderr(): boolean {
  return (process.env.AUQP_LOG_STDERR ?? "0").trim() === "1";
}

function todayStamp(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function safeJson(meta: unknown): string {
  try {
    return JSON.stringify(
      meta,
      (_key, value) => {
        if (value instanceof Error) {
          return {
            name: value.name,
            message: value.message,
            stack: value.stack,
          };
        }
        return value;
      },
      0
    );
  } catch {
    return String(meta);
  }
}

class FileLogger {
  private dir: string;
  private currentDay = "";
  private stream: fs.WriteStream | null = null;
  private minLevel = resolveMinLevel();
  private ringSize = resolveRingSize();
  private teeStderr = shouldTeeStderr();
  private ring: string[] = [];
  private startedAt = Date.now();

  constructor() {
    this.dir = resolveLogsDir();
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch {
      // fail-soft: continuamos sem fs
    }
    this.rotateIfNeeded();
    this.write(
      `${new Date().toISOString()} INFO  [Logger] Logger initialized` +
        ` (dir=${this.dir}, level=${this.levelName()},` +
        ` tee_stderr=${this.teeStderr}, ring=${this.ringSize})\n`
    );
  }

  private levelName(): string {
    const found = (Object.keys(LEVELS) as Level[]).find(
      (k) => LEVELS[k] === this.minLevel
    );
    return found ?? "info";
  }

  private rotateIfNeeded(): void {
    const day = todayStamp();
    if (day === this.currentDay && this.stream) return;
    if (this.stream) {
      try {
        this.stream.end();
      } catch {
        /* ignore */
      }
    }
    this.currentDay = day;
    const file = path.join(this.dir, `auqp-${day}.log`);
    try {
      this.stream = fs.createWriteStream(file, {
        flags: "a",
        encoding: "utf8",
      });
      this.stream.on("error", () => {
        // Nunca relançar a partir do logger.
      });
    } catch {
      this.stream = null;
    }
  }

  private write(line: string): void {
    if (this.ring.length >= this.ringSize) this.ring.shift();
    this.ring.push(line);
    if (this.stream) {
      try {
        this.stream.write(line);
      } catch {
        /* ignore */
      }
    }
    if (this.teeStderr) {
      try {
        process.stderr.write(line);
      } catch {
        /* ignore */
      }
    }
  }

  log(level: Level, scope: string, message: string, meta?: unknown): void {
    if (LEVELS[level] < this.minLevel) return;
    this.rotateIfNeeded();
    const ts = new Date().toISOString();
    let line = `${ts} ${level.toUpperCase().padEnd(5)} [${scope}] ${message}`;
    if (meta !== undefined && meta !== null) {
      const extra =
        typeof meta === "string" ? meta : safeJson(meta);
      if (extra && extra !== "{}") line += ` ${extra}`;
    }
    line += "\n";
    this.write(line);
  }

  debug(scope: string, message: string, meta?: unknown): void {
    this.log("debug", scope, message, meta);
  }
  info(scope: string, message: string, meta?: unknown): void {
    this.log("info", scope, message, meta);
  }
  warn(scope: string, message: string, meta?: unknown): void {
    this.log("warn", scope, message, meta);
  }
  error(scope: string, message: string, meta?: unknown): void {
    this.log("error", scope, message, meta);
  }

  /** Últimas linhas do ring buffer (para /debug). */
  getRing(): string[] {
    return this.ring.slice();
  }

  getLogFilePath(): string {
    return path.join(this.dir, `auqp-${this.currentDay}.log`);
  }

  getLogDir(): string {
    return this.dir;
  }

  getStartedAt(): number {
    return this.startedAt;
  }
}

export const logger = new FileLogger();
export type { Level };
