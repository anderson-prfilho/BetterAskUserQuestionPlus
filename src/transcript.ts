/**
 * Renderização do transcript Markdown (perguntas + respostas) de uma sessão.
 * Isolado em módulo próprio para ser testável sem subir servidor/WS/MCP.
 */

/** Escapa caracteres que quebrariam a tabela/markdown inline. */
export function mdInline(s: unknown): string {
  if (s == null) return "";
  return String(s)
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

export interface TranscriptParams {
  sessionId: string;
  questions: any[];
  answers: Record<string, any>;
  createdAt: number;
  submittedAt: number;
}

/**
 * Renderiza um transcript Markdown legível com as perguntas oferecidas e as
 * respostas escolhidas pelo usuário. Pensado para servir tanto como registro
 * permanente quanto como prova de diagnóstico: se este arquivo existe, o Submit
 * chegou ao servidor (independente de a resposta do MCP ter voltado ao Cursor).
 */
export function renderTranscriptMarkdown(params: TranscriptParams): string {
  const { sessionId, questions, answers, createdAt, submittedAt } = params;
  const lines: string[] = [];
  lines.push(`# AskUserQuestionPlus — Transcript`);
  lines.push("");
  lines.push(`- **Sessão:** \`${sessionId}\``);
  lines.push(`- **Enviado em:** ${new Date(submittedAt).toISOString()}`);
  lines.push(
    `- **Duração (criação → submit):** ${submittedAt - createdAt} ms`
  );
  lines.push(`- **Total de perguntas:** ${questions.length}`);
  lines.push("");

  questions.forEach((q, idx) => {
    const ans = answers?.[q.id] ?? {};
    const options: any[] = Array.isArray(q.options) ? q.options : [];
    const labelByValue = new Map<string, string>(
      options.map((o) => [String(o.value), String(o.label ?? o.value)])
    );
    const otherText: string =
      typeof ans.otherText === "string" ? ans.otherText.trim() : "";

    const resolveValue = (v: string): string => {
      if (v === "other") {
        return otherText ? `Outro (texto livre): "${otherText}"` : "Outro";
      }
      const lbl = labelByValue.get(String(v));
      return lbl ? `${lbl} (\`${v}\`)` : `\`${v}\``;
    };

    lines.push(`---`);
    lines.push("");
    lines.push(`## ${idx + 1}. ${mdInline(q.header)} — ${mdInline(q.text)}`);
    lines.push("");
    lines.push(`- **Tipo:** ${q.type === "multiple" ? "múltipla" : "única"}`);

    let chosen: string[] = [];
    if (q.type === "multiple") {
      chosen = Array.isArray(ans.values) ? ans.values.map(String) : [];
    } else if (ans.value != null) {
      chosen = [String(ans.value)];
    }

    if (chosen.length === 0) {
      lines.push(`- **Resposta:** _(sem resposta)_`);
    } else {
      lines.push(`- **Resposta:**`);
      chosen.forEach((v) => lines.push(`  - ${resolveValue(v)}`));
    }
    lines.push("");

    if (options.length > 0) {
      lines.push(`**Opções oferecidas:**`);
      lines.push("");
      options.forEach((o) => {
        const v = String(o.value);
        const isChosen = chosen.includes(v);
        const mark = isChosen ? "x" : " ";
        const star = o.recommended === true ? " ⭐" : "";
        let line = `- [${mark}] ${mdInline(o.label)} (\`${v}\`)${star}`;
        if (o.description) line += ` — ${mdInline(o.description)}`;
        lines.push(line);
      });
      if (chosen.includes("other")) {
        lines.push(
          `- [x] Outro (texto livre): "${mdInline(otherText) || "(vazio)"}"`
        );
      }
      lines.push("");
    }
  });

  lines.push(`---`);
  lines.push("");
  lines.push(`_Gerado automaticamente pelo servidor AUQP no momento do Submit._`);
  lines.push("");
  return lines.join("\n");
}
