import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import { WebSocketService } from "./ws-service.js";
import { logger } from "./logger.js";

/** Remove BOM, C0 controls, Unicode line/paragraph separators; cap length (ETL / SQL longos). */
function sanitizeToolString(s: unknown, maxLen: number): string {
  if (s == null) return "";
  let t = String(s).replace(/^\uFEFF/, "");
  t = t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ");
  t = t.replace(/\u2028|\u2029/g, " ");
  if (t.length > maxLen) {
    return t.slice(0, maxLen) + "…";
  }
  return t;
}

function sanitizeQuestionsPayload(questions: any[]): any[] {
  const M = {
    id: 200,
    header: 12,
    text: 80_000,
    value: 2000,
    label: 8000,
    desc: 40_000,
  };
  return questions.map((q) => ({
    ...q,
    id: sanitizeToolString(q.id, M.id),
    header: sanitizeToolString(q.header, M.header),
    text: sanitizeToolString(q.text, M.text),
    type: q.type,
    options: Array.isArray(q.options)
      ? q.options.map((o: any) => {
          const row: Record<string, unknown> = {
            value: sanitizeToolString(o.value, M.value),
            label: sanitizeToolString(o.label, M.label),
          };
          if (o.description != null && o.description !== "") {
            row.description = sanitizeToolString(o.description, M.desc);
          }
          if (o.recommended === true || o.recommended === "true" || o.recommended === 1) {
            row.recommended = true;
          } else if (
            o.recommended === false ||
            o.recommended === "false" ||
            o.recommended === 0
          ) {
            row.recommended = false;
          }
          return row;
        })
      : [],
  }));
}

const recommendedCoerce = z.preprocess((v) => {
  if (v == null || v === "") return undefined;
  if (v === true || v === "true" || v === 1 || v === "1") return true;
  if (v === false || v === "false" || v === 0 || v === "0") return false;
  return v;
}, z.boolean().optional());

export class MCPServerService {
  private wsService: WebSocketService;

  constructor(wsService: WebSocketService) {
    this.wsService = wsService;
  }

  // Create a new server instance for each request (stateless)
  private createServer(): McpServer {
    const server = new McpServer(
      {
        name: "ask-user-question-plus",
        version: "1.0.0",
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.registerTools(server);
    return server;
  }

  private registerTools(server: McpServer) {
    server.registerTool(
      "ask_user_question_plus",
      {
        description:
          "Ask structured questions via a web UI (single/multiple choice, optional recommended flag, free-text Other). JSON arguments must be valid UTF-8 JSON: escape double quotes inside strings; use boolean true/false for recommended (not strings). Long SQL or descriptions are supported; control characters are sanitized server-side.",
        inputSchema: {
          questions: z
            .array(
              z.object({
                id: z.string().describe("Unique identifier for the question"),
                header: z
                  .string()
                  .max(12)
                  .describe("Short header for the question tab (max 12 chars)"),
                text: z.string().describe("Main text of the question"),
                type: z
                  .enum(["single", "multiple"])
                  .describe("Question type: 'single' or 'multiple'"),
                options: z
                  .array(
                    z.object({
                      value: z.string().describe("Technical value of the option"),
                      label: z.string().describe("Display label for the option"),
                      description: z
                        .string()
                        .optional()
                        .describe("Additional description for the option"),
                      recommended: recommendedCoerce.describe(
                        "Whether this is a recommended option (boolean; true/false strings are accepted)"
                      ),
                    })
                  )
                  .describe(
                    "List of options. Note: An 'Other' option is automatically added for custom user input."
                  ),
              })
            )
            .min(1)
            .max(20)
            .describe("List of questions (up to 20 items)"),
        },
      },
      async ({ questions }) => {
        const tStart = Date.now();
        const meta = Array.isArray(questions)
          ? questions.map((q: any) => ({
              id: typeof q?.id === "string" ? q.id.slice(0, 80) : null,
              header:
                typeof q?.header === "string" ? q.header.slice(0, 24) : null,
              type: typeof q?.type === "string" ? q.type : null,
              text:
                typeof q?.text === "string"
                  ? q.text.length > 280
                    ? q.text.slice(0, 280) + "…"
                    : q.text
                  : null,
              options: Array.isArray(q?.options)
                ? q.options.map((o: any) => ({
                    value:
                      typeof o?.value === "string" ? o.value.slice(0, 80) : null,
                    label:
                      typeof o?.label === "string"
                        ? o.label.length > 120
                          ? o.label.slice(0, 120) + "…"
                          : o.label
                        : null,
                    recommended: o?.recommended === true ? true : undefined,
                  }))
                : [],
            }))
          : [];
        logger.info("MCP", "Tool invoked: ask_user_question_plus", {
          count: Array.isArray(questions) ? questions.length : null,
          questions: meta,
        });

        if (!questions || !Array.isArray(questions) || questions.length === 0) {
          const error = "Questions list cannot be empty";
          logger.warn("MCP", `Validation error: ${error}`);
          return {
            content: [{ type: "text", text: `Error: ${error}` }],
            isError: true,
          };
        }

        if (questions.length > 20) {
          const error = "Questions list cannot exceed 20 items";
          logger.warn("MCP", `Validation error: ${error}`);
          return {
            content: [{ type: "text", text: `Error: ${error}` }],
            isError: true,
          };
        }

        const sessionId = uuidv4();
        logger.info("MCP", "Session created", { sessionId });

        const safeQuestions = sanitizeQuestionsPayload(questions as any[]);

        try {
          const answer = await new Promise((resolve, reject) => {
            this.wsService
              .createSession(sessionId, safeQuestions, resolve, reject)
              .catch(reject);
          });

          logger.info("MCP", "User answer received", {
            sessionId,
            durMs: Date.now() - tStart,
          });

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(answer, null, 2),
              },
            ],
          };
        } catch (error: any) {
          logger.warn("MCP", "Session failed", {
            sessionId,
            durMs: Date.now() - tStart,
            message: error?.message ?? String(error),
          });

          const errorMessage = error.message || "Unknown error occurred";

          return {
            content: [
              {
                type: "text",
                text: errorMessage,
              },
            ],
            isError: true,
          };
        }
      }
    );
  }

  // Handle StreamableHTTP request
  async handleRequest(req: Request, res: Response): Promise<void> {
    const server = this.createServer();

    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });

      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);

      res.on("close", () => {
        logger.debug("MCP", "Request closed");
        transport.close();
        server.close();
      });
    } catch (error) {
      logger.error("MCP", "Request handling error", error);

      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: "Internal server error",
          },
          id: null,
        });
      }
    }
  }
}
