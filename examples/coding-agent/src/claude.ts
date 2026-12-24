// The agent loop on the Claude Messages API.
// A manual loop rather than the SDK's tool runner: it logs every turn, caps the number of turns,
// and keeps request bodies deterministic, so a replay with recorded answers sends the same calls.
import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_PROMPT, log, SYSTEM, TOOL_SPECS, type LoopResult, type Task, type Workspace } from "./tools.js";

export async function runClaude(task: Task, ws: Workspace): Promise<LoopResult> {
  const model = task.model ?? process.env.SNAPREACHER_MODEL ?? "claude-opus-5-6";
  const maxTurns = task.maxTurns ?? 16;
  // The machine never holds the real key. It sends this placeholder, and the gateway on the host
  // swaps in the real value for api.anthropic.com only (config/snapreacher.json).
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY ?? "snapreacher-placeholder" });
  const tools: Anthropic.Beta.BetaTool[] = TOOL_SPECS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.schema as Anthropic.Beta.BetaTool.InputSchema,
  }));

  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: task.prompt ?? DEFAULT_PROMPT }];
  const usage = { input: 0, output: 0, cached: 0 };
  let stop = "max_turns";
  let summary = "";
  let turns = 0;

  while (turns < maxTurns) {
    turns++;
    const res = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      system: SYSTEM,
      tools,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: task.effort ?? "medium" },
      // On a refusal the API re-runs the request on a fallback model it picks by category.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      messages,
    });
    usage.input += res.usage.input_tokens;
    usage.output += res.usage.output_tokens;
    usage.cached += res.usage.cache_read_input_tokens ?? 0;
    // Append the whole content, thinking blocks included: they must go back unchanged.
    messages.push({ role: "assistant", content: res.content });

    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
    log(`turn ${turns}: ${res.stop_reason}${calls.length ? ` · ${calls.map((c) => c.name).join(", ")}` : ""}`);

    if (res.stop_reason !== "tool_use") {
      // end_turn is done; any other stop (max_tokens, refusal, ...) can leave tool calls that must not run
      stop = res.stop_reason ?? "unknown";
      summary = text;
      break;
    }
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const call of calls) {
      const r = await ws.call(call.name, (call.input ?? {}) as Record<string, unknown>);
      results.push({ type: "tool_result", tool_use_id: call.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
    }
    // All results of one turn go back in a single user message.
    messages.push({ role: "user", content: results });
  }
  return { model, turns, stop, summary, usage };
}

export function describeClaudeError(e: unknown): string | null {
  return e instanceof Anthropic.APIError ? `API error ${e.status}: ${e.message}` : null;
}
