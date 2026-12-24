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
    const s = summarize(req as never, res as never);
    expect({ ask: s.ask, answer: s.answer }).toEqual({ ask: "turn 2, after run_tests", answer: "calls write_file(src/slugify.js)" });
    expect(s.turn?.sent).toEqual({ kind: "results", results: [{ name: "run_tests", error: false, last: "exit code 1" }] });
  });
  it("reads an OpenAI Chat Completions tool-call turn", () => {
    const tc = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
    const req = msg({
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "fix it" },
        { role: "assistant", content: null, tool_calls: [tc("c1", "run_tests", {}), tc("c2", "write_file", { path: "../x" })] },
        { role: "tool", tool_call_id: "c1", content: "exit code 1" },
        { role: "tool", tool_call_id: "c2", content: "error: ../x is outside the project" },
      ],
    });
    const res = msg({ object: "chat.completion", choices: [{ message: { role: "assistant", content: null, tool_calls: [tc("c3", "read_file", { path: "src/duration.js" })] }, finish_reason: "tool_calls" }] }, { status: 200 });
    const s = summarize(req as never, res as never);
    expect({ ask: s.ask, answer: s.answer }).toEqual({ ask: "turn 2, after run_tests, write_file (error)", answer: "calls read_file(src/duration.js)" });
    expect(s.turn).toEqual({
      turn: 2,
      sent: { kind: "results", results: [{ name: "run_tests", error: false, last: "exit code 1" }, { name: "write_file", error: true, last: "error: ../x is outside the project" }] },
      got: { kind: "calls", calls: [{ name: "read_file", arg: "src/duration.js" }] },
    });
    const first = msg({ messages: [{ role: "system", content: "sys" }, { role: "user", content: "The tests fail." }] });
    const done = msg({ object: "chat.completion", choices: [{ message: { role: "assistant", content: "All pass." }, finish_reason: "stop" }] }, { status: 200 });
    const d = summarize(first as never, done as never);
    expect({ ask: d.ask, answer: d.answer }).toEqual({ ask: "turn 1: “The tests fail.”", answer: "says “All pass.”" });
    expect(summarize(first as never, msg({ error: { message: "Incorrect API key provided" } }, { status: 401 }) as never).answer).toBe("error: Incorrect API key provided");
  });
  it("reads a final text answer and plain JSON", () => {
    const done = msg({ type: "message", content: [{ type: "text", text: "All 9 tests pass now." }], stop_reason: "end_turn" }, { status: 200 });
    expect(summarize(msg({ messages: [{ role: "user", content: "go" }] }) as never, done as never).answer).toBe("says “All 9 tests pass now.”");
    expect(summarize(msg({}) as never, msg({ ok: true, items: [1] }, { status: 200 }) as never).answer).toBe("{ ok, items }");
  });
});
