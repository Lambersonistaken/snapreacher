import { describe, expect, it } from "vitest";
import { summarize } from "./summary.js";

const msg = (body: unknown, extra: Record<string, unknown> = {}) => ({ headers: {}, bodyB64: Buffer.from(JSON.stringify(body)).toString("base64"), ...extra });

describe("step summary", () => {
  it("reads an Anthropic tool-use turn", () => {
    const req = msg({
      messages: [
        { role: "user", content: "fix it" },
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "run_tests", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "exit code 1" }] },
      ],
    }, { method: "POST", url: "https://api.anthropic.com/v1/messages" });
    const res = msg({ type: "message", content: [{ type: "thinking", thinking: "" }, { type: "tool_use", id: "t2", name: "write_file", input: { path: "src/slugify.js", content: "…" } }], stop_reason: "tool_use" }, { status: 200 });
    expect(summarize(req as never, res as never)).toEqual({ ask: "turn 2, after run_tests", answer: "calls write_file(src/slugify.js)" });
  });
  it("reads a final text answer and plain JSON", () => {
    const done = msg({ type: "message", content: [{ type: "text", text: "All 9 tests pass now." }], stop_reason: "end_turn" }, { status: 200 });
    expect(summarize(msg({ messages: [{ role: "user", content: "go" }] }) as never, done as never).answer).toBe("says “All 9 tests pass now.”");
    expect(summarize(msg({}) as never, msg({ ok: true, items: [1] }, { status: 200 }) as never).answer).toBe("{ ok, items }");
  });
});
