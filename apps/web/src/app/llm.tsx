// A model API call, shown as the turn it is: what the agent sent, what the model said and did.
// Claude Messages API calls are read as they are; OpenAI Chat Completions calls are translated into the same shape.
// Bodies are untrusted recordings: everything here renders as text, never as HTML.
import { RiChatQuoteLine, RiErrorWarningLine, RiLightbulbLine, RiToolsLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { bodyText, type HttpMessage } from "@/api";
import { cx } from "@/utils/cx";
import { ScrollCode } from "./bits";

type Block = {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  text?: string;
  thinking?: string;
  content?: unknown;
  tool_use_id?: string;
  is_error?: boolean;
};
type Msg = { role: string; content: string | Block[] };
interface AnthropicRequest {
  model?: string;
  system?: unknown;
  messages: Msg[];
  output_config?: { effort?: string };
}
interface AnthropicResponse {
  type: string;
  content?: Block[];
  stop_reason?: string;
  model?: string;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
  error?: { type?: string; message?: string };
}

function parse<T>(m: HttpMessage | undefined): T | null {
  if (!m) return null;
  try {
    return JSON.parse(bodyText(m.bodyB64).text) as T;
  } catch {
    return null;
  }
}

type OaCall = { id?: string; function?: { name?: string; arguments?: string } };
type OaMessage = { role: string; content?: unknown; tool_calls?: OaCall[]; tool_call_id?: string; refusal?: string | null };
interface OaRequest {
  model?: string;
  messages: OaMessage[];
  reasoning_effort?: string;
}
interface OaResponse {
  object?: string;
  model?: string;
  choices?: { message?: OaMessage; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
  error?: { type?: string; code?: string; message?: string };
}

const isOpenAI = (rq: { messages: { role: string; tool_calls?: unknown }[] }) =>
  rq.messages.some((m) => m.role === "system" || m.role === "tool" || Array.isArray(m.tool_calls));

function oaUse(c: OaCall): Block {
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(c.function?.arguments || "{}") as Record<string, unknown>;
  } catch {
    input = { arguments: c.function?.arguments ?? "" };
  }
  return { type: "tool_use", id: c.id, name: c.function?.name, input };
}

const oaText = (c: unknown) => (typeof c === "string" ? c : Array.isArray(c) ? resultText(c) : "");

/** OpenAI messages as Messages API turns: tool calls become tool_use blocks, a run of tool messages one user turn of results. */
function fromOpenAIRequest(rq: OaRequest): AnthropicRequest {
  const messages: Msg[] = [];
  for (const m of rq.messages) {
    if (m.role === "system" || m.role === "developer") continue;
    if (m.role === "tool") {
      const block: Block = { type: "tool_result", tool_use_id: m.tool_call_id, content: oaText(m.content) };
      block.is_error = /^error: |^the arguments were not valid JSON/.test(String(block.content));
      const last = messages.at(-1);
      if (last?.role === "user" && Array.isArray(last.content) && last.content.every((b) => b.type === "tool_result")) last.content.push(block);
      else messages.push({ role: "user", content: [block] });
    } else if (m.role === "assistant") {
      const text = oaText(m.content);
      messages.push({ role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...(m.tool_calls ?? []).map(oaUse)] });
    } else messages.push({ role: m.role, content: oaText(m.content) });
  }
  return { model: rq.model, messages, output_config: rq.reasoning_effort ? { effort: rq.reasoning_effort } : undefined };
}

function fromOpenAIResponse(rs: OaResponse): AnthropicResponse | null {
  if (rs.error) return { type: "error", error: { type: rs.error.code ?? rs.error.type, message: rs.error.message } };
  const choice = rs.choices?.[0];
  if (rs.object !== "chat.completion" || !choice) return null;
  const m = choice.message ?? { role: "assistant" };
  const content: Block[] = [];
  const text = oaText(m.content);
  if (text) content.push({ type: "text", text });
  if (m.refusal) content.push({ type: "text", text: `Refused: ${m.refusal}` });
  content.push(...(m.tool_calls ?? []).map(oaUse));
  const u = rs.usage;
  return {
    type: "message",
    content,
    stop_reason: choice.finish_reason,
    model: rs.model,
    usage: u ? { input_tokens: u.prompt_tokens, output_tokens: u.completion_tokens, cache_read_input_tokens: u.prompt_tokens_details?.cached_tokens } : undefined,
  };
}

/** Both sides parse as a model API call (Claude Messages or OpenAI Chat Completions). */
export function asLlmTurn(req: HttpMessage | undefined, res: HttpMessage | undefined) {
  const rq = parse<AnthropicRequest & OaRequest>(req);
  if (!rq || !Array.isArray(rq.messages)) return null;
  if (isOpenAI(rq)) {
    const rs = parse<OaResponse>(res);
    return { req: fromOpenAIRequest(rq), res: rs ? fromOpenAIResponse(rs) : null };
  }
  const rs = parse<AnthropicResponse>(res);
  return { req: rq as AnthropicRequest, res: rs && (rs.type === "message" || rs.type === "error") ? rs : null };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more characters; see Raw)` : s);

function resultText(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return (c as Block[]).map((b) => (b.type === "text" ? (b.text ?? "") : `[${b.type}]`)).join("\n");
  return JSON.stringify(c);
}

function Code({ children }: { children: string }) {
  return <ScrollCode>{children || "(empty)"}</ScrollCode>;
}

function Part({ icon: Icon, title, children, tone }: { icon: typeof RiToolsLine; title: React.ReactNode; children: React.ReactNode; tone?: "error" }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className={cx("flex items-center gap-1.5 text-body-2-semibold", tone === "error" ? "text-text-error-primary" : "text-text-primary")}>
        <Icon className="size-4 text-foreground-icon-secondary" aria-hidden />
        {title}
      </div>
      {children}
    </div>
  );
}

/** What the agent sent on this turn: the first prompt, or the tool results of the previous turn. */
export function LlmRequest({ req }: { req: AnthropicRequest }) {
  const msgs = req.messages;
  const last = msgs.at(-1);
  const prev = msgs.at(-2);
  const turn = msgs.filter((m) => m.role === "user").length;
  const uses = Array.isArray(prev?.content) ? prev.content.filter((b) => b.type === "tool_use") : [];
  const results = Array.isArray(last?.content) ? last.content.filter((b) => b.type === "tool_result") : [];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-body-semibold text-text-primary">Sent to the model · turn {turn}</h4>
        <span className="text-caption-1-regular text-text-tertiary">
          {req.model ?? "model ?"}
          {req.output_config?.effort ? ` · effort ${req.output_config.effort}` : ""}
        </span>
      </div>
      {typeof last?.content === "string" ? (
        <Part icon={RiChatQuoteLine} title="Prompt">
          <Code>{last.content}</Code>
        </Part>
      ) : results.length ? (
        results.map((r) => {
          const use = uses.find((u) => u.id === r.tool_use_id);
          return (
            <Part
              key={r.tool_use_id}
              icon={r.is_error ? RiErrorWarningLine : RiToolsLine}
              tone={r.is_error ? "error" : undefined}
              title={
                <span>
                  Result of <span className="font-mono">{use?.name ?? "tool"}</span>
                  {r.is_error ? " (error)" : ""}
                </span>
              }
            >
              <Code>{clip(resultText(r.content), 2500)}</Code>
            </Part>
          );
        })
      ) : (
        <p className="text-body-2-regular text-text-tertiary">No new content on this turn.</p>
      )}
    </div>
  );
}

function ToolCall({ b }: { b: Block }) {
  const entries = Object.entries(b.input ?? {});
  return (
    <Part
      icon={RiToolsLine}
      title={
        <span>
          Calls <span className="font-mono">{b.name}</span>
        </span>
      }
    >
      {entries.length ? (
        <div className="flex flex-col gap-2">
          {entries.map(([k, v]) => {
            const text = typeof v === "string" ? v : JSON.stringify(v, null, 2);
            return text.includes("\n") || text.length > 80 ? (
              <div key={k} className="flex flex-col gap-1">
                <span className="font-mono text-caption-1-medium text-text-tertiary">{k}</span>
                <Code>{clip(text, 4000)}</Code>
              </div>
            ) : (
              <div key={k} className="flex gap-2 font-mono text-caption-1-regular">
                <span className="text-text-tertiary">{k}</span>
                <span className="break-all text-text-primary">{text}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <span className="text-caption-1-regular text-text-tertiary">no arguments</span>
      )}
    </Part>
  );
}

/** What the model answered: its reasoning summary, its words, the tools it called. */
export function LlmResponse({ res, note }: { res: AnthropicResponse | null; note?: string }) {
  if (!res) return <p className="text-body-2-regular text-text-tertiary">The answer is not a model API response; see Raw.</p>;
  const u = res.usage;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-body-semibold text-text-primary">Model replied</h4>
        <span className="text-caption-1-regular text-text-tertiary">{note}</span>
      </div>
      {res.type === "error" ? (
        <Part icon={RiErrorWarningLine} tone="error" title={`API error: ${res.error?.type ?? "error"}`}>
          <Code>{res.error?.message ?? ""}</Code>
        </Part>
      ) : (
        (res.content ?? []).map((b, i) => {
          if (b.type === "thinking")
            return b.thinking ? (
              <Part key={i} icon={RiLightbulbLine} title="Thinking">
                <p className="text-body-2-regular whitespace-pre-wrap text-text-secondary italic">{b.thinking}</p>
              </Part>
            ) : null;
          if (b.type === "text")
            return (
              <Part key={i} icon={RiChatQuoteLine} title="Says">
                <p className="text-body-2-regular whitespace-pre-wrap text-text-primary">{b.text}</p>
              </Part>
            );
          if (b.type === "tool_use") return <ToolCall key={i} b={b} />;
          return (
            <span key={i} className="text-caption-1-regular text-text-tertiary">
              [{b.type} block]
            </span>
          );
        })
      )}
      {res.type === "message" ? (
        <div className="flex flex-wrap items-center gap-2 text-caption-1-regular text-text-tertiary">
          <Chip variant="caption" color={res.stop_reason === "end_turn" || res.stop_reason === "stop" ? "lime" : res.stop_reason === "tool_use" || res.stop_reason === "tool_calls" ? "cyan" : "orange"}>
            {res.stop_reason ?? "?"}
          </Chip>
          {u ? (
            <span className="tabular-nums">
              {u.input_tokens ?? 0} in{u.cache_read_input_tokens ? ` (+${u.cache_read_input_tokens} cached)` : ""} · {u.output_tokens ?? 0} out
            </span>
          ) : null}
          {res.model ? <span>{res.model}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
