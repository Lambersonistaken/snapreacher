// A small coding agent: it reads a workspace, runs its tests and edits files until they pass.
//
// It runs inside a Snapreacher machine. Every model API call leaves the machine through guestd,
// so each one becomes a step with a Point. The tools (files, tests) run here, inside the machine,
// so a fork of step k starts with the workspace exactly as it was when call k was made.
//
// task.llm picks the model API: "anthropic" (Claude Messages API, the default) or "openai"
// (Chat Completions). Both loops share the tools, the workspace and the result file.
import { readFileSync, writeFileSync } from "node:fs";
import { describeClaudeError, runClaude } from "./claude.js";
import { describeOpenAIError, runOpenAI } from "./openai.js";
import { log, Workspace, type Task } from "./tools.js";

const task: Task = JSON.parse(readFileSync(process.argv[2] ?? "/opt/snapreacher/task.json", "utf8"));
const llm = task.llm ?? "anthropic";
const ws = new Workspace(task.workspace ?? "/opt/agent/workspace");
const RESULT = "/opt/agent/result.json";

async function main() {
  const before = ws.snapshot();
  const loop = llm === "openai" ? await runOpenAI(task, ws) : await runClaude(task, ws);
  const tests = await ws.tests();
  const after = ws.snapshot();
  const changed = Object.keys({ ...before, ...after }).filter((f) => before[f] !== after[f]).sort();
  const result = {
    ok: tests.code === 0,
    tests: tests.output.split("\n").at(-1),
    llm,
    turns: loop.turns,
    stop: loop.stop,
    model: loop.model,
    effort: task.effort ?? (llm === "openai" ? "default" : "medium"),
    changed,
    usage: loop.usage,
    summary: loop.summary,
  };
  writeFileSync(RESULT, JSON.stringify(result, null, 2));
  log(`done: ${result.ok ? "tests pass" : "tests still fail"} after ${loop.turns} turn(s), ${result.tests}`);
  process.exitCode = result.ok ? 0 : 1;
}

main().catch((e) => {
  const err = describeClaudeError(e) ?? describeOpenAIError(e) ?? String((e as Error).stack ?? e);
  log(`failed: ${err}`);
  writeFileSync(RESULT, JSON.stringify({ ok: false, llm, error: err }, null, 2));
  process.exitCode = 2;
});
