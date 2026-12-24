// The agent loop on the OpenAI Chat Completions API: the same tools and workspace as the Claude loop.
// Request bodies stay deterministic (the assistant message goes back as received), so a replay matches.
import OpenAI from "openai";
import { DEFAULT_PROMPT, log, SYSTEM, TOOL_SPECS, type LoopResult, type Task, type Workspace } from "./tools.js";

export async function runOpenAI(task: Task, ws: Workspace): Promise<LoopResult> {
  const model = task.model ?? process.env.SNAPREACHER_MODEL ?? "gpt-5.4-mini";
  const maxTurns = task.maxTurns ?? 16;
  // The machine never holds the real key. It sends this placeholder, and the gateway on the host
  // swaps in the real value for api.openai.com only (config/snapreacher.json).
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY ?? "snapreacher-placeholder" });
  const tools: OpenAI.Chat.ChatCompletionTool[] = TOOL_SPECS.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.schema as Record<string, unknown> },
  }));

  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: task.prompt ?? DEFAULT_PROMPT },
  ];
  const usage = { input: 0, output: 0, cached: 0 };
  let stop = "max_turns";
  let summary = "";
  let turns = 0;

  while (turns < maxTurns) {
    turns++;
    const res = await client.chat.completions.create({
      model,
      messages,
      tools,
      max_completion_tokens: 16000,
      ...(task.effort ? { reasoning_effort: task.effort } : {}),
    });
    usage.input += res.usage?.prompt_tokens ?? 0;
    usage.output += res.usage?.completion_tokens ?? 0;
    usage.cached += res.usage?.prompt_tokens_details?.cached_tokens ?? 0;

    const choice = res.choices[0];
    if (!choice) {
      stop = "no_choice";
      break;
    }
    const msg = choice.message;
    messages.push(msg);
    const calls = (msg.tool_calls ?? []).filter((c) => c.type === "function");
    log(`turn ${turns}: ${choice.finish_reason}${calls.length ? ` · ${calls.map((c) => c.function.name).join(", ")}` : ""}`);

    if (!calls.length) {
      // stop is done; length or content_filter end the run as they are
      stop = choice.finish_reason;
      summary = (msg.content ?? msg.refusal ?? "").trim();
      break;
    }
    for (const call of calls) {
      let input: Record<string, unknown>;
      try {
        input = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        messages.push({ role: "tool", tool_call_id: call.id, content: "the arguments were not valid JSON" });
        continue;
      }
      const r = await ws.call(call.function.name, input);
      messages.push({ role: "tool", tool_call_id: call.id, content: r.isError ? `error: ${r.content}` : r.content });
    }
  }
  return { model, turns, stop, summary, usage };
}

export function describeOpenAIError(e: unknown): string | null {
  return e instanceof OpenAI.APIError ? `API error ${e.status}: ${e.message}` : null;
}
