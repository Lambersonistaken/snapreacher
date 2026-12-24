// The agent's tools and workspace, shared by every model provider.
// The tools run inside the machine, so a fork of step k starts with the workspace as it was at call k.
// Their output is deterministic (sorted listings, no timings), so a replay sends the same requests.
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

export interface Task {
  /** which model API to call: "anthropic" (default) or "openai" */
  llm?: "anthropic" | "openai";
  prompt?: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  maxTurns?: number;
  workspace?: string;
}

/** What a provider loop reports back to agent.ts. */
export interface LoopResult {
  model: string;
  turns: number;
  stop: string;
  summary: string;
  usage: { input: number; output: number; cached: number };
}

export const DEFAULT_PROMPT = "The tests in this project fail. Make them pass.";

export const SYSTEM = `You are fixing a small JavaScript project. The tools read and write files in the project and run its tests.
Read the code, run the tests, and edit the source files until every test passes. Do not change test.js.
When the tests pass, reply with two or three sentences on what you changed.`;

/** Provider-neutral tool definitions: name, description, JSON Schema for the input. */
export const TOOL_SPECS = [
  {
    name: "list_files",
    description: "List every file in the project, as paths relative to its root.",
    schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_file",
    description: "Read one file of the project.",
    schema: {
      type: "object",
      properties: { path: { type: "string", description: "Path relative to the project root, e.g. src/slugify.js" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Replace the whole content of one file of the project (creating it if needed).",
    schema: {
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
    schema: { type: "object", properties: {}, additionalProperties: false },
  },
] as const;

/** A tool failure the model should see (as an error result), not a crash. */
export class ToolError extends Error {}

export class Workspace {
  readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  /** A project path, refused if it leaves the project. */
  private path(p: unknown): string {
    if (typeof p !== "string" || !p) throw new ToolError("path must be a non-empty string");
    const full = resolve(this.root, p);
    if (full !== this.root && !full.startsWith(this.root + sep)) throw new ToolError(`${p} is outside the project`);
    return full;
  }

  list(dir = this.root): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) out.push(...this.list(full));
      else out.push(relative(this.root, full));
    }
    return out;
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.list().map((f) => [f, readFileSync(join(this.root, f), "utf8")]));
  }

  tests(): Promise<{ code: number; output: string }> {
    return new Promise((done) => {
      execFile("node", ["test.js"], { cwd: this.root, timeout: 20_000, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        done({ code, output: `${stdout}${stderr}`.trim() });
      });
    });
  }

  /** Run one tool call. Throws ToolError for anything the model got wrong. */
  async run(name: string, input: Record<string, unknown>): Promise<string> {
    switch (name) {
      case "list_files":
        return this.list().join("\n");
      case "read_file":
        return readFileSync(this.path(input.path), "utf8");
      case "write_file": {
        const file = this.path(input.path);
        if (typeof input.content !== "string") throw new ToolError("content must be a string");
        if (relative(this.root, file) === "test.js") throw new ToolError("test.js must not be changed");
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, input.content);
        return `wrote ${relative(this.root, file)} (${Buffer.byteLength(input.content)} bytes)`;
      }
      case "run_tests": {
        const r = await this.tests();
        return `exit code ${r.code}\n${r.output}`;
      }
      default:
        throw new ToolError(`unknown tool ${name}`);
    }
  }

  /** run(), with failures turned into an error message for the model. */
  async call(name: string, input: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
    try {
      return { content: await this.run(name, input), isError: false };
    } catch (e) {
      const msg = e instanceof ToolError ? e.message : `${(e as Error).name}: ${(e as Error).message}`;
      return { content: msg, isError: true };
    }
  }
}

export const log = (m: string) => console.log(`[coding-agent] ${m}`);
