// A model call in plain words, for someone who has never seen the agent's code:
// "Read 5 files", "Edit slugify.js", "Test results: 1/9 passed".
// Knows the coding agent's tools (examples/coding-agent); any other tool is named as it is.
import type { LlmTurn } from "@/api";

const base = (p?: string) => (p ? (p.split("/").at(-1) ?? p) : "");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Call = { name: string; arg?: string };

/** Calls of one turn grouped by tool, in the order they first appear. */
function groups<T extends { name: string }>(items: T[]): [string, T[]][] {
  const out = new Map<string, T[]>();
  for (const it of items) out.set(it.name, [...(out.get(it.name) ?? []), it]);
  return [...out];
}

function doing(name: string, calls: Call[]): string {
  const files = calls.map((c) => base(c.arg)).filter(Boolean);
  switch (name) {
    case "list_files":
      return "look at the files";
    case "read_file":
      return calls.length === 1 && files[0] ? `read ${files[0]}` : `read ${plural(calls.length, "file")}`;
    case "write_file":
      return calls.length === 1 && files[0] ? `edit ${files[0]}` : `edit ${plural(calls.length, "file")} (${files.join(", ")})`;
    case "run_tests":
      return "run the tests";
    default:
      return calls.length === 1 ? `use ${name}${calls[0]!.arg ? ` on ${calls[0]!.arg}` : ""}` : `use ${name} ×${calls.length}`;
  }
}

function giving(name: string, results: { error: boolean; last?: string }[]): string {
  const failed = results.filter((r) => r.error).length;
  const note = failed ? (results.length === 1 ? " (failed)" : ` (${failed} failed)`) : "";
  switch (name) {
    case "list_files":
      return `the file list${note}`;
    case "read_file":
      return `the contents of ${plural(results.length, "file")}${note}`;
    case "write_file":
      return failed === results.length ? `${plural(results.length, "edit")} refused` : `${plural(results.length - failed, "edit")} saved${note}`;
    case "run_tests": {
      const last = results.at(-1)?.last;
      return last && /passed|failed/.test(last) ? `test results: ${last}` : `test results${note}`;
    }
    default:
      return `the result of ${name}${note}`;
  }
}

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** What the agent handed the model on this turn. */
export function sentLine(t: LlmTurn): string {
  if (t.sent.kind === "prompt") return `The task: “${t.sent.text}”`;
  if (t.sent.kind === "results") return cap(groups(t.sent.results).map(([n, rs]) => giving(n, rs)).join(", "));
  return "A new turn";
}

/** What the model decided to do. */
export function gotLine(t: LlmTurn): string | null {
  const g = t.got;
  if (!g) return null;
  switch (g.kind) {
    case "calls":
      return cap(groups(g.calls).map(([n, cs]) => doing(n, cs)).join(", then "));
    case "says":
      return `Done: “${g.text}”`;
    case "error":
      return `Error: ${g.text}`;
    case "refused":
      return "The model refused";
    case "stopped":
      return `Stopped (${g.reason})`;
  }
}

/** The test score the agent just reported to the model, e.g. 7 of 9, when this turn carries test results. */
export function testScore(t: LlmTurn): { passed: number; total: number } | null {
  if (t.sent.kind !== "results") return null;
  const last = t.sent.results.filter((r) => r.name === "run_tests").at(-1)?.last;
  const m = last?.match(/(\d+)\s*\/\s*(\d+)\s+passed/);
  if (!m) return null;
  const passed = Number(m[1]);
  const total = Number(m[2]);
  return total > 0 && total <= 40 && passed <= total ? { passed, total } : null;
}
