// A small Claude coding agent: it reads a workspace, runs its tests and edits files until they pass.
//
// It runs inside a Snapreacher machine. Every Claude API call leaves the machine through guestd,
// so each one becomes a step with a Point. The tools (files, tests) run here, inside the machine,
// so a fork of step k starts with the workspace exactly as it was when call k was made.
//
// The loop is a manual Messages API loop rather than the SDK's tool runner: it logs every turn to
// the machine's log, caps the number of turns, and keeps the request bodies deterministic, so a
// replay with recorded answers sends byte-for-byte the same calls.
import Anthropic from "@anthropic-ai/sdk";
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

interface Task {
  prompt?: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  maxTurns?: number;
  workspace?: string;
}

const task: Task = JSON.parse(readFileSync(process.argv[2] ?? "/opt/snapreacher/task.json", "utf8"));
const WS = resolve(task.workspace ?? "/opt/agent/workspace");
const MODEL = task.model ?? process.env.SNAPREACHER_MODEL ?? "claude-opus-5-6";
const EFFORT = task.effort ?? "medium";
const MAX_TURNS = task.maxTurns ?? 16;
const RESULT = "/opt/agent/result.json";

// The machine never holds the real key. It sends this placeholder, and the gateway on the host
// swaps in the real value for api.anthropic.com only (config/snapreacher.json).
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY ?? "snapreacher-placeholder" });

const SYSTEM = `You are fixing a small JavaScript project. The tools read and write files in the project and run its tests.
Read the code, run the tests, and edit the source files until every test passes. Do not change test.js.
When the tests pass, reply with two or three sentences on what you changed.`;

const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "list_files",
    description: "List every file in the project, as paths relative to its root.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_file",
    description: "Read one file of the project.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: "Path relative to the project root, e.g. src/slugify.js" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Replace the whole content of one file of the project (creating it if needed).",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the project root" },
        content: { type: "string", description: "The complete new content of the file" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "run_tests",
    description: "Run the project's tests (node test.js) and return their output and exit code.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

class ToolError extends Error {}

/** A project path, refused if it leaves the project. */
function inWorkspace(p: unknown): string {
  if (typeof p !== "string" || !p) throw new ToolError("path must be a non-empty string");
  const full = resolve(WS, p);
  if (full !== WS && !full.startsWith(WS + sep)) throw new ToolError(`${p} is outside the project`);
  return full;
}

function listFiles(dir = WS): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else out.push(relative(WS, full));
  }
  return out;
}

function runTests(): Promise<{ code: number; output: string }> {
  return new Promise((done) => {
    execFile("node", ["test.js"], { cwd: WS, timeout: 20_000, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      done({ code, output: `${stdout}${stderr}`.trim() });
    });
  });
}

async function runTool(name: string, input: Record<string, unknown>): Promise<string> {
  switch (name) {
    case "list_files":
      return listFiles().join("\n");
    case "read_file":
      return readFileSync(inWorkspace(input.path), "utf8");
    case "write_file": {
      const file = inWorkspace(input.path);
      if (typeof input.content !== "string") throw new ToolError("content must be a string");
      if (relative(WS, file) === "test.js") throw new ToolError("test.js must not be changed");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, input.content);
      return `wrote ${relative(WS, file)} (${Buffer.byteLength(input.content)} bytes)`;
    }
    case "run_tests": {
      const r = await runTests();
      return `exit code ${r.code}\n${r.output}`;
    }
    default:
      throw new ToolError(`unknown tool ${name}`);
  }
}

const log = (m: string) => console.log(`[coding-agent] ${m}`);
const snapshot = () => Object.fromEntries(listFiles().map((f) => [f, readFileSync(join(WS, f), "utf8")]));

async function main() {
  const before = snapshot();
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: task.prompt ?? "The tests in this project fail. Make them pass." }];
  const usage = { input: 0, output: 0, cacheRead: 0 };
  let stop: string = "max_turns";
  let summary = "";
  let turns = 0;

  while (turns < MAX_TURNS) {
    turns++;
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      tools: TOOLS,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: EFFORT },
      // On a refusal the API re-runs the request on a fallback model it picks by category.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      messages,
    });
    usage.input += res.usage.input_tokens;
    usage.output += res.usage.output_tokens;
    usage.cacheRead += res.usage.cache_read_input_tokens ?? 0;
    // Append the whole content, thinking blocks included: they must go back unchanged.
    messages.push({ role: "assistant", content: res.content });

    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
    log(`turn ${turns}: ${res.stop_reason}${calls.length ? ` · ${calls.map((c) => c.name).join(", ")}` : ""}`);

    if (res.stop_reason === "end_turn") {
      stop = "end_turn";
      summary = text;
      break;
    }
    // Any other stop (max_tokens, refusal, ...) can leave tool calls that must not run.
    if (res.stop_reason !== "tool_use") {
      stop = res.stop_reason ?? "unknown";
      summary = text;
      break;
    }

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const call of calls) {
      try {
        const out = await runTool(call.name, (call.input ?? {}) as Record<string, unknown>);
        results.push({ type: "tool_result", tool_use_id: call.id, content: out });
      } catch (e) {
        const msg = e instanceof ToolError ? e.message : `${(e as Error).name}: ${(e as Error).message}`;
        results.push({ type: "tool_result", tool_use_id: call.id, content: msg, is_error: true });
      }
    }
    // All results of one turn go back in a single user message.
    messages.push({ role: "user", content: results });
  }

  const tests = await runTests();
  const after = snapshot();
  const changed = Object.keys({ ...before, ...after }).filter((f) => before[f] !== after[f]).sort();
  const result = {
    ok: tests.code === 0,
    tests: tests.output.split("\n").at(-1),
    turns,
    stop,
    model: MODEL,
    effort: EFFORT,
    changed,
    usage,
    summary,
  };
  writeFileSync(RESULT, JSON.stringify(result, null, 2));
  log(`done: ${result.ok ? "tests pass" : "tests still fail"} after ${turns} turn(s), ${result.tests}`);
  process.exitCode = result.ok ? 0 : 1;
}

main().catch((e) => {
  const err = e instanceof Anthropic.APIError ? `API error ${e.status}: ${e.message}` : String((e as Error).stack ?? e);
  log(`failed: ${err}`);
  writeFileSync(RESULT, JSON.stringify({ ok: false, error: err }, null, 2));
  process.exitCode = 2;
});
