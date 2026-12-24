// One line per step for the timeline: what the agent asked for and what came back.
// Knows the Anthropic Messages API and OpenAI Chat Completions shapes (the coding agent's calls);
// any other JSON or text gets a short generic line.
import type { HttpRequest, HttpResponse } from "@snapreacher/core";
import { plainBody } from "./http.js";

export interface StepSummary {
  /** what the call was for, e.g. "turn 3, after run_tests" */
  ask: string | null;
  /** what the answer said, e.g. "calls write_file(src/slugify.js)" */
  answer: string | null;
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

type Block = { type?: string; name?: string; input?: Record<string, unknown>; text?: string; content?: unknown; is_error?: boolean };

/** read_file(src/slugify.js): the tool and its most telling argument. */
function call(b: Block): string {
  const input = b.input ?? {};
  const arg = typeof input.path === "string" ? input.path : Object.values(input).find((v): v is string => typeof v === "string");
  return `${b.name ?? "tool"}(${arg ? clip(arg, 40) : ""})`;
}

function anthropicAnswer(j: Record<string, unknown>): string | null {
  if (j.type === "error") {
    const err = j.error as { message?: string } | undefined;
    return `error: ${clip(err?.message ?? "unknown")}`;
  }
  if (j.type !== "message" || !Array.isArray(j.content)) return null;
  const blocks = j.content as Block[];
  const calls = blocks.filter((b) => b.type === "tool_use").map(call);
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join(" ");
  if (calls.length) return `calls ${calls.join(", ")}`;
  if (j.stop_reason === "refusal") return "refused";
  if (text) return `says “${clip(text, 80)}”`;
  return `stopped: ${String(j.stop_reason ?? "?")}`;
}

function anthropicAsk(j: Record<string, unknown>): string | null {
  if (!Array.isArray(j.messages)) return null;
  const messages = j.messages as { role: string; content: unknown }[];
  const turn = messages.filter((m) => m.role === "user").length;
  const last = messages.at(-1);
  if (!last || typeof last.content === "string") return `turn ${turn}: “${clip(String(last?.content ?? ""), 60)}”`;
  const results = (last.content as Block[]).filter((b) => b.type === "tool_result");
  if (!results.length) return `turn ${turn}`;
  // name each result after the call it answers, found in the previous assistant message
  const prev = (messages.at(-2)?.content ?? []) as (Block & { id?: string })[];
  const names = results.map((r) => {
    const use = prev.find((b) => b.type === "tool_use" && b.id === (r as { tool_use_id?: string }).tool_use_id);
    return `${use?.name ?? "tool"}${r.is_error ? " (error)" : ""}`;
  });
  return `turn ${turn}, after ${names.join(", ")}`;
}

type OaCall = { id?: string; function?: { name?: string; arguments?: string } };
type OaMessage = { role: string; content?: unknown; tool_calls?: OaCall[]; tool_call_id?: string; refusal?: string | null };

/** read_file(src/slugify.js) from an OpenAI tool call, whose arguments are a JSON string. */
function oaCall(c: OaCall): string {
  let input: Record<string, unknown> = {};
  try {
    input = JSON.parse(c.function?.arguments || "{}") as Record<string, unknown>;
  } catch {
    /* shown without its argument */
  }
  return call({ name: c.function?.name, input });
}

function openaiAnswer(j: Record<string, unknown>): string | null {
  if (j.error && typeof j.error === "object") return `error: ${clip((j.error as { message?: string }).message ?? "unknown")}`;
  if (j.object !== "chat.completion" || !Array.isArray(j.choices)) return null;
  const choice = j.choices[0] as { message?: OaMessage; finish_reason?: string } | undefined;
  const m = choice?.message;
  if (m?.tool_calls?.length) return `calls ${m.tool_calls.map(oaCall).join(", ")}`;
  if (m?.refusal) return "refused";
  if (typeof m?.content === "string" && m.content) return `says “${clip(m.content, 80)}”`;
  return `stopped: ${choice?.finish_reason ?? "?"}`;
}

function openaiAsk(messages: OaMessage[]): string {
  const turn = messages.filter((m) => m.role === "assistant").length + 1;
  const last = messages.at(-1);
  if (last?.role !== "tool") return `turn ${turn}: “${clip(typeof last?.content === "string" ? last.content : "", 60)}”`;
  // the trailing tool messages answer the assistant message just before them
  let i = messages.length;
  while (i > 0 && messages[i - 1]!.role === "tool") i--;
  const calls = messages[i - 1]?.tool_calls ?? [];
  const names = messages.slice(i).map((t) => {
    const c = calls.find((x) => x.id === t.tool_call_id);
    const err = typeof t.content === "string" && /^error: |^the arguments were not valid JSON/.test(t.content);
    return `${c?.function?.name ?? "tool"}${err ? " (error)" : ""}`;
  });
  return `turn ${turn}, after ${names.join(", ")}`;
}

/** OpenAI requests start with a system message or carry tool_calls/role "tool"; Anthropic keeps system outside messages. */
function isOpenAIRequest(j: Record<string, unknown>): boolean {
  const ms = j.messages as OaMessage[];
  return ms.some((m) => m.role === "system" || m.role === "tool" || Array.isArray(m.tool_calls));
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
  const rj = json(req);
  let ask: string | null = null;
  if (rj && typeof rj === "object" && Array.isArray((rj as { messages?: unknown }).messages)) {
    const r = rj as Record<string, unknown>;
    ask = isOpenAIRequest(r) ? openaiAsk(r.messages as OaMessage[]) : anthropicAsk(r);
  }
  if (!res) return { ask, answer: null };
  const aj = json(res);
  const obj = aj && typeof aj === "object" && !Array.isArray(aj) ? (aj as Record<string, unknown>) : null;
  const answer = (obj ? (anthropicAnswer(obj) ?? openaiAnswer(obj)) : null) ?? generic(aj, plainBody(res).toString("utf8"));
  return { ask, answer };
}
