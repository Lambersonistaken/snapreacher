// Typed client for snapreacherd's local API (apps/snapreacherd/src/api.ts).

export type PolicyMode = "live" | "recorded" | "edited";

export interface HttpMessage {
  method?: string;
  url?: string;
  status?: number;
  headers: Record<string, string>;
  bodyB64: string;
}

export interface Run {
  id: string;
  agent: string | null;
  task: string | null;
  template_point_id: string | null;
  clone_safe: number;
  status: string;
  created_at: number;
  branches: number;
}

export interface Branch {
  id: string;
  run_id: string;
  parent_branch_id: string | null;
  fork_seq: number | null;
  policy_json: string;
  machine_id: string | null;
  generation: number;
  status: string;
  created_at: number;
}

export interface Policy {
  mode: PolicyMode;
  parentBranchId?: string;
  edits?: Record<string, HttpMessage>;
  then?: "live" | "recorded";
}

export interface Step {
  id: string;
  branch_id: string;
  seq: number;
  kind: string;
  method: string;
  url: string;
  request_artifact: string;
  response_artifact: string | null;
  response_source: PolicyMode | null;
  response_status: number | null;
  diverged: number;
  point_id: string | null;
  hold_ms: number | null;
  upstream_ms: number | null;
  status: string;
  error: string | null;
  started_at: number;
  finished_at: number | null;
  inherited_from: string | null;
  /** one line each: what the call was for, what came back (apps/snapreacherd/src/summary.ts) */
  summary: { ask: string | null; answer: string | null; turn?: LlmTurn };
}

export interface CloneReport {
  generation: number;
  clockSkewMs: number;
  clockStepped: boolean;
  entropyInjected: boolean;
  subscribers: number;
  acked: number;
  ms: number;
  enabled: boolean;
}

export interface CloneEvent {
  id: string;
  from_branch_id: string | null;
  branch_id: string;
  machine_id: string | null;
  generation: number;
  resent_seqs_json: string;
  at: number;
  report: CloneReport | null;
}

export interface StepView {
  seq: number;
  kind: string;
  method: string;
  url: string;
  status: number | null;
  source: PolicyMode | null;
  diverged: boolean;
  inheritedFrom: string | null;
}

/** A model call in structured form (apps/snapreacherd/src/summary.ts); app/human.ts puts it in plain words. */
export interface LlmTurn {
  turn: number;
  sent: { kind: "prompt"; text: string } | { kind: "results"; results: { name: string; error: boolean; last?: string }[] } | { kind: "other" };
  got?:
    | { kind: "calls"; calls: { name: string; arg?: string }[] }
    | { kind: "says"; text: string }
    | { kind: "error"; text: string }
    | { kind: "refused" }
    | { kind: "stopped"; reason: string };
}

export interface DiffRow {
  seq: number;
  a: StepView | null;
  b: StepView | null;
  verdict: "same" | "request" | "response" | "only-a" | "only-b";
  requestPaths: string[];
  headerPaths: string[];
  responsePaths: string[];
}

export interface BranchDiff {
  a: string;
  b: string;
  firstDivergence: number | null;
  rows: DiffRow[];
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  // a reading request that hangs (a kept-alive connection dropped somewhere on the way) is given up after 10 s, so the next poll can go
  const signal = init?.method && init.method !== "GET" ? undefined : AbortSignal.timeout(10_000);
  const res = await fetch(path, { cache: "no-store", signal, ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  return body as T;
}

export const api = {
  runs: () => call<Run[]>("/runs"),
  branches: (runId: string) => call<Branch[]>(`/runs/${runId}/branches`),
  steps: (branchId: string) => call<Step[]>(`/branches/${branchId}/steps`),
  clones: (branchId: string) => call<CloneEvent[]>(`/branches/${branchId}/clones`),
  artifact: (sha: string) => call<HttpMessage>(`/artifacts/${sha}?plain=1`),
  diff: (a: string, b: string) => call<BranchDiff>(`/diff?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`),
  forkMany: (branchId: string, seq: number, policy: Policy, count: number) =>
    call<{ branches: { branchId: string; machineId: string; forkMs: number }[]; wallMs: number }>("/forks", {
      method: "POST",
      body: JSON.stringify({ branchId, seq, policy, count }),
    }),
  fork: (branchId: string, seq: number, policy: Policy) =>
    call<{ branchId: string; machineId: string; forkMs: number }>("/forks", { method: "POST", body: JSON.stringify({ branchId, seq, policy }) }),
  /** A file on a branch's machine, e.g. the agent's /opt/agent/result.json. */
  file: (machineId: string, path: string) => call<{ path: string; content: string }>(`/machines/${encodeURIComponent(machineId)}/file?path=${encodeURIComponent(path)}`),
  again: (runId: string) =>
    call<{ runId: string; branchId: string; machineId: string; forkMs: number }>("/runs/again", { method: "POST", body: JSON.stringify({ runId }) }),
  replay: (branchId: string) => call<{ branchId: string; machineId: string; forkMs: number }>("/replays", { method: "POST", body: JSON.stringify({ branchId }) }),
};

export function policyOf(b: Branch): Policy {
  try {
    return JSON.parse(b.policy_json) as Policy;
  } catch {
    return { mode: "live" };
  }
}

/** Branch label: the run's first branch is "main"; forks say where they forked. */
export function branchLabel(b: Branch): string {
  if (!b.parent_branch_id) return "original";
  const tag = b.id.replace(/^br_/, "").slice(0, 4); // tells sibling forks apart
  if (b.fork_seq === 0) return `replay · ${tag}`;
  return `restart @ step ${b.fork_seq} · ${tag}`;
}

/** What a branch is, in one plain sentence. */
export function describeBranch(b: Branch, all: Branch[]): string {
  if (!b.parent_branch_id) return "The agent's original run";
  const parent = all.find((x) => x.id === b.parent_branch_id);
  const from = parent ? branchLabel(parent) : b.parent_branch_id;
  const p = policyOf(b);
  if (b.fork_seq === 0) {
    return `${from[0]!.toUpperCase()}${from.slice(1)}, replayed from the start with its recorded answers`;
  }
  const at = `Restarted at step ${b.fork_seq} of ${from}`;
  if (p.mode === "edited") return `${at}, with an answer you wrote`;
  if (p.mode === "recorded") return `${at}, with the same answer as before`;
  return `${at}; the model was asked again`;
}

/** Base64 to text. Recorded bodies are untrusted: they are only ever shown as text. */
export function bodyText(b64: string): { text: string; json: boolean; binary: boolean } {
  if (!b64) return { text: "", json: false, binary: false };
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { text: `(${bytes.length} bytes of binary data)`, json: false, binary: true };
  }
  try {
    return { text: JSON.stringify(JSON.parse(text), null, 2), json: true, binary: false };
  } catch {
    return { text, json: false, binary: false };
  }
}

export function toB64(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

export function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    return `${x.host}${x.pathname}${x.search}`;
  } catch {
    return u;
  }
}
