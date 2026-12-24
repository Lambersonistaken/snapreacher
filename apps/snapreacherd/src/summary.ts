// One line per step for the timeline: what the agent asked for and what came back.
// Knows the Anthropic Messages API and OpenAI Chat Completions shapes (the coding agent's calls);
// any other JSON or text gets a short generic line.
//
// `turn` is the same content in structured form, so the UI can put it in plain words
// ("Edit 3 files", "Test results: 1/9 passed") without parsing these strings.
import type { HttpRequest, HttpResponse } from "@snapreacher/core";
import { plainBody } from "./http.js";

export interface ToolCall {
  name: string;
  /** the most telling argument, e.g. the path */
  arg?: string;
}
export interface ToolResult {
  name: string;
  error: boolean;
  /** the result's last non-empty line, e.g. "1/9 passed" */
  last?: string;
}
export interface LlmTurn {
  turn: number;
  sent: { kind: "prompt"; text: string } | { kind: "results"; results: ToolResult[] } | { kind: "other" };
  got?:
    | { kind: "calls"; calls: ToolCall[] }
    | { kind: "says"; text: string }
    | { kind: "error"; text: string }
    | { kind: "refused" }
    | { kind: "stopped"; reason: string };
}

export interface StepSummary {
  /** what the call was for, e.g. "turn 3, after run_tests" */
  ask: string | null;
  /** what the answer said, e.g. "calls write_file(src/slugify.js)" */
  answer: string | null;
  /** set for a model call */
  turn?: LlmTurn;
}

const clip = (s: string, n = 90) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

function json(m: HttpRequest | HttpResponse): unknown {
  try {
    return JSON.parse(plainBody(m).toString("utf8"));
  } catch {
    return undefined;
  }
}

function toolCall(name: string | undefined, input: Record<string, unknown> | undefined): ToolCall {
  const i = input ?? {};
  const arg = typeof i.path === "string" ? i.path : Object.values(i).find((v): v is string => typeof v === "string");
  return { name: name ?? "tool", ...(arg ? { arg: clip(arg, 40) } : {}) };
}

function lastLine(text: string): string | undefined {
  const line = text.split("\n").map((l) => l.trim()).filter(Boolean).at(-1);
  return line ? clip(line, 40) : undefined;
}

// ---- Anthropic Messages API ----

type Block = { type?: string; id?: string; name?: string; input?: Record<string, unknown>; text?: string; content?: unknown; tool_use_id?: string; is_error?: boolean };

function blockText(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return (c as Block[]).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("\n");
  return "";
}

function anthropicSent(messages: { role: string; content: unknown }[]): LlmTurn {
  const turn = messages.filter((m) => m.role === "user").length;
  const last = messages.at(-1);
  if (!last || typeof last.content === "string") return { turn, sent: { kind: "prompt", text: String(last?.content ?? "") } };
  const results = (last.content as Block[]).filter((b) => b.type === "tool_result");
  if (!results.length) return { turn, sent: { kind: "other" } };
  // name each result after the call it answers, found in the previous assistant message
  const prev = (messages.at(-2)?.content ?? []) as Block[];
  return {
    turn,
    sent: {
      kind: "results",
      results: results.map((r) => {
        const use = prev.find((b) => b.type === "tool_use" && b.id === r.tool_use_id);
        return { name: use?.name ?? "tool", error: !!r.is_error, last: lastLine(blockText(r.content)) };
      }),
    },
  };
}

function anthropicGot(j: Record<string, unknown>): LlmTurn["got"] | null {
  if (j.type === "error") return { kind: "error", text: clip((j.error as { message?: string } | undefined)?.message ?? "unknown") };
  if (j.type !== "message" || !Array.isArray(j.content)) return null;
  const blocks = j.content as Block[];
  const calls = blocks.filter((b) => b.type === "tool_use").map((b) => toolCall(b.name, b.input));
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join(" ");
  if (calls.length) return { kind: "calls", calls };
  if (j.stop_reason === "refusal") return { kind: "refused" };
  if (text) return { kind: "says", text: clip(text, 80) };
  return { kind: "stopped", reason: String(j.stop_reason ?? "?") };
}

// ---- OpenAI Chat Completions ----

type OaCall = { id?: string; function?: { name?: string; arguments?: string } };
type OaMessage = { role: string; content?: unknown; tool_calls?: OaCall[]; tool_call_id?: string; refusal?: string | null };

function oaCall(c: OaCall): ToolCall {
  let input: Record<string, unknown> = {};
  try {
    input = JSON.parse(c.function?.arguments || "{}") as Record<string, unknown>;
  } catch {
    /* shown without its argument */
  }
  return toolCall(c.function?.name, input);
}

/** OpenAI requests carry a system message, tool_calls or role "tool"; Anthropic keeps system outside messages. */
function isOpenAIRequest(messages: OaMessage[]): boolean {
  return messages.some((m) => m.role === "system" || m.role === "tool" || Array.isArray(m.tool_calls));
}

function openaiSent(messages: OaMessage[]): LlmTurn {
  const turn = messages.filter((m) => m.role === "assistant").length + 1;
  const last = messages.at(-1);
  if (last?.role !== "tool") return { turn, sent: { kind: "prompt", text: typeof last?.content === "string" ? last.content : "" } };
  // the trailing tool messages answer the assistant message just before them
  let i = messages.length;
  while (i > 0 && messages[i - 1]!.role === "tool") i--;
  const calls = messages[i - 1]?.tool_calls ?? [];
  return {
    turn,
    sent: {
      kind: "results",
      results: messages.slice(i).map((t) => {
        const text = typeof t.content === "string" ? t.content : "";
        return {
          name: calls.find((x) => x.id === t.tool_call_id)?.function?.name ?? "tool",
          error: /^error: |^the arguments were not valid JSON/.test(text),
          last: lastLine(text),
        };
      }),
    },
  };
}

function openaiGot(j: Record<string, unknown>): LlmTurn["got"] | null {
  if (j.error && typeof j.error === "object") return { kind: "error", text: clip((j.error as { message?: string }).message ?? "unknown") };
  if (j.object !== "chat.completion" || !Array.isArray(j.choices)) return null;
  const choice = j.choices[0] as { message?: OaMessage; finish_reason?: string } | undefined;
  const m = choice?.message;
  if (m?.tool_calls?.length) return { kind: "calls", calls: m.tool_calls.map(oaCall) };
  if (m?.refusal) return { kind: "refused" };
  if (typeof m?.content === "string" && m.content) return { kind: "says", text: clip(m.content, 80) };
  return { kind: "stopped", reason: choice?.finish_reason ?? "?" };
}

// ---- lines ----

const callLine = (c: ToolCall) => `${c.name}(${c.arg ?? ""})`;

function askLine(t: LlmTurn): string {
  if (t.sent.kind === "prompt") return `turn ${t.turn}: “${clip(t.sent.text, 60)}”`;
  if (t.sent.kind === "results") return `turn ${t.turn}, after ${t.sent.results.map((r) => `${r.name}${r.error ? " (error)" : ""}`).join(", ")}`;
  return `turn ${t.turn}`;
}

function answerLine(g: NonNullable<LlmTurn["got"]>): string {
  switch (g.kind) {
    case "calls":
      return `calls ${g.calls.map(callLine).join(", ")}`;
    case "says":
      return `says “${g.text}”`;
    case "error":
      return `error: ${g.text}`;
    case "refused":
      return "refused";
    case "stopped":
      return `stopped: ${g.reason}`;
  }
}

function generic(j: unknown, raw: string): string | null {
  if (j && typeof j === "object" && !Array.isArray(j)) {
    const keys = Object.keys(j);
    return keys.length ? `{ ${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ", …" : ""} }` : "{}";
  }
  if (Array.isArray(j)) return `[${j.length} item${j.length === 1 ? "" : "s"}]`;
  return raw ? `“${clip(raw, 60)}”` : null;
}

export function summarize(req: HttpRequest, res: HttpResponse | null): StepSummary {
  const rj = json(req) as { messages?: unknown } | undefined;
  let turn: LlmTurn | undefined;
  let openai = false;
  if (rj && typeof rj === "object" && Array.isArray(rj.messages)) {
    openai = isOpenAIRequest(rj.messages as OaMessage[]);
    turn = openai ? openaiSent(rj.messages as OaMessage[]) : anthropicSent(rj.messages as { role: string; content: unknown }[]);
  }
  const ask = turn ? askLine(turn) : null;
  if (!res) return { ask, answer: null, ...(turn ? { turn } : {}) };

  const aj = json(res);
  const obj = aj && typeof aj === "object" && !Array.isArray(aj) ? (aj as Record<string, unknown>) : null;
  const got = obj ? (openai ? openaiGot(obj) : (anthropicGot(obj) ?? openaiGot(obj))) : null;
  if (turn && got) turn.got = got;
  const answer = got ? answerLine(got) : generic(aj, plainBody(res).toString("utf8"));
  return { ask, answer, ...(turn ? { turn } : {}) };
}
