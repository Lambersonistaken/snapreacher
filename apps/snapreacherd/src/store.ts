// SQLite store + content-addressed artifacts (docs/spec.md §7).
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { BranchPolicy, ResponseSource, StepKind } from "@snapreacher/core";

export interface BranchRow {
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

export interface RunRow {
  id: string;
  agent: string | null;
  task: string | null;
  template_point_id: string | null;
  clone_safe: number;
  status: string;
  created_at: number;
}

export interface StepRow {
  id: string;
  branch_id: string;
  seq: number;
  kind: StepKind;
  method: string;
  url: string;
  req_hash: string;
  request_artifact: string;
  response_artifact: string | null;
  response_source: ResponseSource | null;
  diverged: number;
  point_id: string | null;
  hold_ms: number | null;
  upstream_ms: number | null;
  status: string;
  error: string | null;
  started_at: number;
  finished_at: number | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, agent TEXT, task TEXT, template_point_id TEXT,
  status TEXT NOT NULL DEFAULT 'running', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS branches (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
  parent_branch_id TEXT REFERENCES branches(id), fork_seq INTEGER,
  policy_json TEXT NOT NULL, machine_id TEXT, generation INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running', created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS branches_machine ON branches(machine_id);
CREATE TABLE IF NOT EXISTS steps (
  id TEXT PRIMARY KEY, branch_id TEXT NOT NULL REFERENCES branches(id), seq INTEGER NOT NULL,
  kind TEXT NOT NULL, method TEXT NOT NULL, url TEXT NOT NULL, req_hash TEXT NOT NULL,
  request_artifact TEXT NOT NULL, response_artifact TEXT, response_source TEXT,
  diverged INTEGER NOT NULL DEFAULT 0, point_id TEXT, hold_ms INTEGER, upstream_ms INTEGER,
  status TEXT NOT NULL, error TEXT, started_at INTEGER NOT NULL, finished_at INTEGER,
  UNIQUE (branch_id, seq)
);
CREATE TABLE IF NOT EXISTS points (
  id TEXT PRIMARY KEY, provider_point_id TEXT NOT NULL, branch_id TEXT NOT NULL, seq INTEGER NOT NULL,
  capture_ms INTEGER NOT NULL, ready_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS clone_events (
  id TEXT PRIMARY KEY, from_branch_id TEXT, branch_id TEXT NOT NULL, machine_id TEXT,
  generation INTEGER NOT NULL, resent_seqs_json TEXT NOT NULL, at INTEGER NOT NULL, report_json TEXT
);
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY, image TEXT NOT NULL, agent TEXT NOT NULL, point_id TEXT, run_id TEXT NOT NULL,
  branch_id TEXT NOT NULL, status TEXT NOT NULL, timings_json TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS artifacts (
  sha256 TEXT PRIMARY KEY, size INTEGER NOT NULL, content_type TEXT NOT NULL
);
`;

export class Store {
  readonly db: Database.Database;
  private readonly artifactDir: string;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.artifactDir = join(dataDir, "artifacts");
    mkdirSync(this.artifactDir, { recursive: true });
    this.db = new Database(join(dataDir, "snapreacher.sqlite"));
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA);
    try {
      this.db.exec("ALTER TABLE clone_events ADD COLUMN report_json TEXT"); // databases made before M2
    } catch {
      /* already there */
    }
    try {
      this.db.exec("ALTER TABLE runs ADD COLUMN clone_safe INTEGER NOT NULL DEFAULT 1");
    } catch {
      /* already there */
    }
  }

  // ---------- artifacts ----------
  putArtifact(value: unknown, contentType = "application/json"): string {
    const bytes = Buffer.from(JSON.stringify(value));
    const sha = createHash("sha256").update(bytes).digest("hex");
    const dir = join(this.artifactDir, sha.slice(0, 2));
    const path = join(dir, sha);
    if (!existsSync(path)) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, bytes);
      this.db.prepare("INSERT OR IGNORE INTO artifacts (sha256, size, content_type) VALUES (?, ?, ?)").run(sha, bytes.length, contentType);
    }
    return sha;
  }

  getArtifact<T>(sha: string): T {
    return JSON.parse(readFileSync(join(this.artifactDir, sha.slice(0, 2), sha), "utf8")) as T;
  }

  // ---------- runs & branches ----------
  createRun(opts: { id?: string; agent?: string; task?: string; templatePointId?: string; cloneSafe?: boolean }): string {
    const id = opts.id ?? `run_${randomUUID().slice(0, 12)}`;
    this.db
      .prepare("INSERT INTO runs (id, agent, task, template_point_id, clone_safe, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, opts.agent ?? null, opts.task ?? null, opts.templatePointId ?? null, opts.cloneSafe === false ? 0 : 1, Date.now());
    return id;
  }

  getRun(id: string): RunRow | undefined {
    return this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as RunRow | undefined;
  }

  createBranch(opts: {
    id?: string;
    runId: string;
    parentBranchId?: string;
    forkSeq?: number;
    policy: BranchPolicy;
    machineId?: string;
  }): BranchRow {
    const id = opts.id ?? `br_${randomUUID().slice(0, 12)}`;
    this.db
      .prepare(
        "INSERT INTO branches (id, run_id, parent_branch_id, fork_seq, policy_json, machine_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, opts.runId, opts.parentBranchId ?? null, opts.forkSeq ?? null, JSON.stringify(opts.policy), opts.machineId ?? null, Date.now());
    return this.getBranch(id)!;
  }

  getBranch(id: string): BranchRow | undefined {
    return this.db.prepare("SELECT * FROM branches WHERE id = ?").get(id) as BranchRow | undefined;
  }

  branchForMachine(machineId: string): BranchRow | undefined {
    return this.db.prepare("SELECT * FROM branches WHERE machine_id = ? ORDER BY created_at DESC LIMIT 1").get(machineId) as
      | BranchRow
      | undefined;
  }

  setBranchMachine(id: string, machineId: string): void {
    this.db.prepare("UPDATE branches SET machine_id = ? WHERE id = ?").run(machineId, id);
  }

  setGeneration(id: string, generation: number): void {
    this.db.prepare("UPDATE branches SET generation = ? WHERE id = ?").run(generation, id);
  }

  // ---------- steps ----------
  getStep(branchId: string, seq: number): StepRow | undefined {
    return this.db.prepare("SELECT * FROM steps WHERE branch_id = ? AND seq = ?").get(branchId, seq) as StepRow | undefined;
  }

  insertStep(s: Pick<StepRow, "branch_id" | "seq" | "kind" | "method" | "url" | "req_hash" | "request_artifact">): StepRow {
    const id = `st_${randomUUID().slice(0, 12)}`;
    this.db
      .prepare(
        "INSERT INTO steps (id, branch_id, seq, kind, method, url, req_hash, request_artifact, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'holding', ?)",
      )
      .run(id, s.branch_id, s.seq, s.kind, s.method, s.url, s.req_hash, s.request_artifact, Date.now());
    return this.getStep(s.branch_id, s.seq)!;
  }

  updateStep(id: string, patch: Partial<StepRow>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    this.db.prepare(`UPDATE steps SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...patch, id });
  }

  /**
   * The steps a branch has seen, in order: a fork of step k inherits steps 1..k-1
   * from its parent (they happened before the fork), then has its own.
   */
  effectiveSteps(branchId: string): Array<StepRow & { inherited_from: string | null }> {
    const b = this.getBranch(branchId);
    if (!b) return [];
    const own = this.steps(branchId).map((s) => ({ ...s, inherited_from: null as string | null }));
    if (!b.parent_branch_id || b.fork_seq === null || b.fork_seq <= 1) return own;
    const inherited = this.effectiveSteps(b.parent_branch_id)
      .filter((s) => s.seq < b.fork_seq!)
      .map((s) => ({ ...s, inherited_from: s.inherited_from ?? b.parent_branch_id }));
    return [...inherited, ...own];
  }

  steps(branchId: string): StepRow[] {
    return this.db.prepare("SELECT * FROM steps WHERE branch_id = ? ORDER BY seq").all(branchId) as StepRow[];
  }

  // ---------- templates ----------
  insertTemplate(t: { id: string; image: string; agent: string; runId: string; branchId: string }): void {
    this.db
      .prepare("INSERT INTO templates (id, image, agent, run_id, branch_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'building', ?)")
      .run(t.id, t.image, t.agent, t.runId, t.branchId, Date.now());
  }

  finishTemplate(id: string, pointId: string, timings: Record<string, number>): void {
    this.db.prepare("UPDATE templates SET point_id = ?, status = 'ready', timings_json = ? WHERE id = ?").run(pointId, JSON.stringify(timings), id);
  }

  getTemplate(id: string): { id: string; image: string; agent: string; point_id: string | null; status: string; branch_id: string } | undefined {
    return this.db.prepare("SELECT * FROM templates WHERE id = ?").get(id) as never;
  }

  /** The ready template whose Point a run started from. */
  templateByPoint(pointId: string): { id: string } | undefined {
    return this.db.prepare("SELECT id FROM templates WHERE point_id = ? AND status = 'ready' ORDER BY created_at DESC").get(pointId) as never;
  }

  listRuns(): unknown[] {
    return this.db
      .prepare(
        "SELECT r.*, (SELECT COUNT(*) FROM branches b WHERE b.run_id = r.id) AS branches FROM runs r WHERE r.agent != 'template' ORDER BY r.created_at DESC",
      )
      .all();
  }

  branchesOf(runId: string): BranchRow[] {
    return this.db.prepare("SELECT * FROM branches WHERE run_id = ? ORDER BY created_at").all(runId) as BranchRow[];
  }

  pointFor(branchId: string, seq: number): { id: string; provider_point_id: string } | undefined {
    return this.db.prepare("SELECT * FROM points WHERE branch_id = ? AND seq = ?").get(branchId, seq) as never;
  }

  // ---------- points & clone events ----------
  insertPoint(p: { providerPointId: string; branchId: string; seq: number; captureMs: number }): string {
    const id = `pt_${randomUUID().slice(0, 12)}`;
    this.db
      .prepare("INSERT INTO points (id, provider_point_id, branch_id, seq, capture_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, p.providerPointId, p.branchId, p.seq, p.captureMs, Date.now());
    return id;
  }

  setCloneReport(branchId: string, generation: number, report: unknown): void {
    this.db.prepare("UPDATE clone_events SET report_json = ? WHERE branch_id = ? AND generation = ?").run(JSON.stringify(report), branchId, generation);
  }

  cloneEvents(branchId: string): unknown[] {
    return (this.db.prepare("SELECT * FROM clone_events WHERE branch_id = ? ORDER BY at").all(branchId) as Array<Record<string, unknown>>).map((r) => ({
      ...r,
      report: r.report_json ? JSON.parse(r.report_json as string) : null,
    }));
  }

  insertCloneEvent(e: { fromBranchId?: string; branchId: string; machineId?: string; generation: number; resentSeqs: number[] }): void {
    this.db
      .prepare(
        "INSERT INTO clone_events (id, from_branch_id, branch_id, machine_id, generation, resent_seqs_json, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(`ce_${randomUUID().slice(0, 12)}`, e.fromBranchId ?? null, e.branchId, e.machineId ?? null, e.generation, JSON.stringify(e.resentSeqs), Date.now());
  }
}
