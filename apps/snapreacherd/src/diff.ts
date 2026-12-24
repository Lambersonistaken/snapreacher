// Branch diff (docs/spec.md §8): line two branches up step by step and say
// where they part. Requests are compared on the replay match key (method, URL,
// JSON body); headers are reported but don't count, since they carry
// per-call values (idempotency keys, retry counters).
import type { HttpRequest, HttpResponse } from "@snapreacher/core";
import { plainBody } from "./http.js";
import type { StepRow, Store } from "./store.js";

export interface StepView {
  seq: number;
  kind: string;
  method: string;
  url: string;
  status: number | null;
  source: string | null;
  diverged: boolean;
  inheritedFrom: string | null;
  holdMs: number | null;
  upstreamMs: number | null;
  hasPoint: boolean;
}

export interface DiffRow {
  seq: number;
  a: StepView | null;
  b: StepView | null;
  /** same = the same step (one inherited by the other, or identical match key and response) */
  verdict: "same" | "request" | "response" | "only-a" | "only-b";
  requestPaths: string[];
  headerPaths: string[];
  responsePaths: string[];
}

export interface BranchDiff {
  a: string;
  b: string;
  /** first seq where the two differ, or null if they never do */
  firstDivergence: number | null;
  rows: DiffRow[];
}

const MAX_PATHS = 20;

type Step = StepRow & { inherited_from: string | null };

export function diffBranches(store: Store, aId: string, bId: string): BranchDiff {
  const a = new Map(store.effectiveSteps(aId).map((s) => [s.seq, s]));
  const b = new Map(store.effectiveSteps(bId).map((s) => [s.seq, s]));
  const seqs = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y);
  const rows = seqs.map((seq) => row(store, seq, a.get(seq), b.get(seq)));
  const first = rows.find((r) => r.verdict !== "same");
  return { a: aId, b: bId, firstDivergence: first ? first.seq : null, rows };
}

function row(store: Store, seq: number, a: Step | undefined, b: Step | undefined): DiffRow {
  const base = { seq, a: a ? view(store, a) : null, b: b ? view(store, b) : null, requestPaths: [], headerPaths: [], responsePaths: [] };
  if (!a) return { ...base, verdict: "only-b" };
  if (!b) return { ...base, verdict: "only-a" };
  if (a.id === b.id) return { ...base, verdict: "same" }; // one step, shared through inheritance

  const ra = store.getArtifact<HttpRequest>(a.request_artifact);
  const rb = store.getArtifact<HttpRequest>(b.request_artifact);
  const requestPaths = [
    ...(ra.method !== rb.method ? ["method"] : []),
    ...(ra.url !== rb.url ? ["url"] : []),
    ...bodyPaths(plainBody(ra), plainBody(rb)),
  ];
  const headerPaths = objectPaths(ra.headers, rb.headers, "headers");

  let responsePaths: string[] = [];
  if (a.response_artifact && b.response_artifact && a.response_artifact !== b.response_artifact) {
    const pa = store.getArtifact<HttpResponse>(a.response_artifact);
    const pb = store.getArtifact<HttpResponse>(b.response_artifact);
    responsePaths = [...(pa.status !== pb.status ? ["status"] : []), ...bodyPaths(plainBody(pa), plainBody(pb))];
  } else if (!!a.response_artifact !== !!b.response_artifact) {
    responsePaths = ["(no response)"];
  }

  const verdict = requestPaths.length ? "request" : responsePaths.length ? "response" : "same";
  return { ...base, verdict, requestPaths: cap(requestPaths), headerPaths: cap(headerPaths), responsePaths: cap(responsePaths) };
}

function view(store: Store, s: Step): StepView {
  const status = s.response_artifact ? store.getArtifact<HttpResponse>(s.response_artifact).status : null;
  return {
    seq: s.seq,
    kind: s.kind,
    method: s.method,
    url: s.url,
    status,
    source: s.response_source,
    diverged: !!s.diverged,
    inheritedFrom: s.inherited_from,
    holdMs: s.hold_ms,
    upstreamMs: s.upstream_ms,
    hasPoint: !!s.point_id,
  };
}

/** JSON paths that differ, or ["body"] for bodies that aren't both JSON. */
export function bodyPaths(a: Buffer, b: Buffer): string[] {
  if (a.equals(b)) return [];
  const ja = json(a);
  const jb = json(b);
  if (ja === undefined || jb === undefined) return ["body"];
  return objectPaths(ja, jb, "body");
}

function json(b: Buffer): unknown {
  if (!b.length) return undefined;
  try {
    return JSON.parse(b.toString("utf8"));
  } catch {
    return undefined;
  }
}

export function objectPaths(a: unknown, b: unknown, at: string, out: string[] = []): string[] {
  if (out.length > MAX_PATHS) return out;
  if (a === b) return out;
  const oa = a !== null && typeof a === "object";
  const ob = b !== null && typeof b === "object";
  if (!oa || !ob || Array.isArray(a) !== Array.isArray(b)) {
    out.push(at);
    return out;
  }
  const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
  for (const k of keys) {
    const sub = Array.isArray(a) ? `${at}[${k}]` : `${at}.${k}`;
    objectPaths((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], sub, out);
  }
  return out;
}

function cap(p: string[]): string[] {
  return p.length > MAX_PATHS ? [...p.slice(0, MAX_PATHS), `… ${p.length - MAX_PATHS} more`] : p;
}
