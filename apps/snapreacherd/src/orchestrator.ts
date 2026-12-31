// Orchestrator: templates, runs and forks (docs/spec.md §4, §6).
//
// - A template is an agent machine booted once, with guestd up and the agent
//   waiting for its task, captured as a Point.
// - A run is a fork of the template Point. The gateway sees a different machine
//   speak for the template's branch and hands it the run's branch: every run is
//   a clone.
// - A fork of step k is a fork of the Point captured while step k was held, so
//   the clone wakes blocked on call k and resends it under the new branch policy.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { BranchPolicy } from "@snapreacher/core";
import type { ComputeProvider, EgressRule } from "@snapreacher/virtax-adapter";
import type { Gateway } from "./gateway.js";
import type { Store } from "./store.js";

/** The machine has no way out but the host's tunnel. */
const NO_EGRESS: EgressRule[] = [{ action: "deny", to: "0.0.0.0/0" }];

const WAIT_FOR_BOOT = [
  "sh",
  "-c",
  "mkdir -p /opt/snapreacher /opt/agent; while [ ! -f /opt/snapreacher/start ]; do sleep 0.1; done; exec sh /opt/snapreacher/boot.sh",
];

export interface OrchestratorOptions {
  /** repo root: guest/image/{boot.sh,dist/guestd.cjs}, examples/<agent>/ */
  repoRoot: string;
  dataDir: string;
}

export class Orchestrator {
  private readonly log = (m: string) => console.error(`[orchestrator] ${m}`);

  constructor(
    private readonly store: Store,
    private readonly provider: ComputeProvider,
    private readonly gateway: Gateway,
    private readonly opts: OrchestratorOptions,
  ) {}

  async buildTemplate(o: { agent?: string; image?: string } = {}) {
    const agent = o.agent ?? "toy-agent";
    const image = o.image ?? "docker.io/library/node:22-slim";
    const id = `tpl_${randomUUID().slice(0, 8)}`;
    const t: Record<string, number> = {};
    const mark = (k: string, t0: number) => (t[k] = Math.round(performance.now() - t0));

    const bundle = join(this.opts.repoRoot, "guest/image/dist/guestd.cjs");
    if (!existsSync(bundle)) throw new Error(`missing ${bundle}: run npm run build:guest`);
    const agentDir = join(this.opts.repoRoot, "examples", agent);
    const ca = this.makeCA(id);

    const runId = this.store.createRun({ id: `run_${id}`, agent: "template", task: agent });
    const branchId = `br_${id}`;

    let t0 = performance.now();
    const m = await this.provider.createOciMachine({
      name: `sr-${id}`,
      image,
      command: WAIT_FOR_BOOT,
      memoryMiB: 1024,
      egress: NO_EGRESS,
    });
    mark("boot_ms", t0);
    this.store.createBranch({ id: branchId, runId, policy: { mode: "live" }, machineId: m.id });
    this.store.insertTemplate({ id, image, agent, runId, branchId });
    this.log(`template ${id}: machine ${m.id} up in ${t.boot_ms} ms`);

    t0 = performance.now();
    await this.provider.exec(m.id, ["mkdir", "-p", "/opt/snapreacher/ca", "/opt/snapreacher/clonesafe/python", "/opt/agent"]);
    const cs = join(this.opts.repoRoot, "guest/clonesafe");
    await this.provider.writeFile(m.id, "/opt/snapreacher/clonesafe/node.cjs", readFileSync(join(cs, "node.cjs")));
    await this.provider.writeFile(m.id, "/opt/snapreacher/clonesafe/python/sitecustomize.py", readFileSync(join(cs, "python/sitecustomize.py")));
    await this.provider.writeFile(m.id, "/opt/snapreacher/guestd.cjs", readFileSync(bundle));
    await this.provider.writeFile(m.id, "/opt/snapreacher/boot.sh", readFileSync(join(this.opts.repoRoot, "guest/image/boot.sh")));
    await this.provider.writeFile(m.id, "/opt/snapreacher/ca/ca.pem", readFileSync(ca.cert));
    await this.provider.writeFile(m.id, "/opt/snapreacher/ca/ca.key", readFileSync(ca.key));
    await this.provider.exec(m.id, ["chmod", "600", "/opt/snapreacher/ca/ca.key"]);
    if (!existsSync(agentDir)) throw new Error(`no such agent: examples/${agent}`);
    for (const f of agentFiles(agentDir)) await this.provider.writeFile(m.id, `/opt/agent/${f}`, readFileSync(join(agentDir, f)));
    await this.provider.writeFile(m.id, "/opt/snapreacher/env", `export SNAPREACHER_RUN=${runId}\nexport SNAPREACHER_BRANCH=${branchId}\n`);
    await this.provider.writeFile(m.id, "/opt/snapreacher/start", "");
    mark("install_ms", t0);

    t0 = performance.now();
    await this.waitFor(m.id, "/opt/snapreacher/warm", 60_000);
    mark("warm_ms", t0);
    this.gateway.attach(m.id);
    await this.gateway.waitForBranch(branchId, 10_000);
    mark("channel_ms", t0);

    t0 = performance.now();
    const { pointId } = await this.provider.capturePoint(m.id);
    mark("capture_ms", t0);
    t0 = performance.now();
    await this.provider.waitPointReady(pointId, 60_000);
    mark("point_ready_ms", t0);
    this.store.finishTemplate(id, pointId, t);
    this.log(`template ${id} ready: point ${pointId} ${JSON.stringify(t)}`);
    // The template machine keeps running for now; a Point outlives its machine, so it can be removed later.
    return { templateId: id, pointId, machineId: m.id, timings: t };
  }

  /** cloneSafe: false makes a "stock" run (and stock forks of it) for the evaluation */
  async startRun(o: { templateId: string; task: Record<string, unknown>; cloneSafe?: boolean }) {
    const tpl = this.store.getTemplate(o.templateId);
    if (!tpl?.point_id) throw new Error(`template ${o.templateId} is not ready`);
    const runId = this.store.createRun({ agent: tpl.agent, task: JSON.stringify(o.task), templatePointId: tpl.point_id, cloneSafe: o.cloneSafe });
    const t0 = performance.now();
    const m = await this.provider.forkFromPoint(tpl.point_id, { name: `sr-${runId}-main`, egress: NO_EGRESS });
    const forkMs = Math.round(performance.now() - t0);
    const branch = this.store.createBranch({ runId, policy: { mode: "live" }, machineId: m.id });
    this.gateway.attach(m.id);
    await this.gateway.waitForBranch(branch.id, 10_000);
    if (o.cloneSafe === false) await this.provider.writeFile(m.id, "/opt/snapreacher/clonesafe-off", "");
    await this.provider.writeFile(m.id, "/opt/snapreacher/task.json", JSON.stringify(o.task));
    this.log(`run ${runId}: branch ${branch.id} on ${m.id} (fork ${forkMs} ms)`);
    return { runId, branchId: branch.id, machineId: m.id, forkMs };
  }

  /** Fork step `seq` of a branch into a new live machine under `policy`. */
  async fork(o: { branchId: string; seq: number; policy?: BranchPolicy }) {
    const parent = this.store.getBranch(o.branchId);
    if (!parent) throw new Error(`no branch ${o.branchId}`);
    const point = this.store.pointFor(o.branchId, o.seq);
    if (!point) throw new Error(`no Point for ${o.branchId}#${o.seq}`);
    const policy: BranchPolicy = o.policy ?? { mode: "recorded", parentBranchId: parent.id };
    const t0 = performance.now();
    const m = await this.provider.forkFromPoint(point.provider_point_id, { name: `sr-${parent.id}-at-${o.seq}-${randomUUID().slice(0, 4)}`, egress: NO_EGRESS });
    const forkMs = Math.round(performance.now() - t0);
    const branch = this.store.createBranch({ runId: parent.run_id, parentBranchId: parent.id, forkSeq: o.seq, policy, machineId: m.id });
    this.gateway.attach(m.id);
    await this.gateway.waitForBranch(branch.id, 10_000);
    this.log(`fork ${parent.id}#${o.seq} → ${branch.id} on ${m.id} (${forkMs} ms, ${policy.mode})`);
    return { branchId: branch.id, machineId: m.id, forkMs };
  }

  /**
   * N restarts of the same step at once: N machines from one Point, each its own branch. With a
   * live answer every copy asks the model on its own, so they can take N different paths.
   */
  async forkMany(o: { branchId: string; seq: number; policy?: BranchPolicy; count: number }) {
    const t0 = performance.now();
    const branches = await Promise.all(Array.from({ length: o.count }, () => this.fork(o)));
    const wallMs = Math.round(performance.now() - t0);
    this.log(`fan-out ${o.branchId}#${o.seq} ×${o.count} in ${wallMs} ms`);
    return { branches, wallMs };
  }

  /**
   * Replay a branch from the start: a fresh fork of the run's template Point, the
   * same task, every call answered from the recording while it still matches
   * (method, URL, body). The first call that does not match goes live and is the
   * divergence (see Diff).
   */
  async replay(o: { branchId: string }) {
    const src = this.store.getBranch(o.branchId);
    if (!src) throw new Error(`no branch ${o.branchId}`);
    const run = this.store.getRun(src.run_id);
    if (!run?.template_point_id) throw new Error(`run ${src.run_id} has no template Point`);
    const t0 = performance.now();
    const m = await this.provider.forkFromPoint(run.template_point_id, { name: `sr-${src.id}-replay-${randomUUID().slice(0, 4)}`, egress: NO_EGRESS });
    const forkMs = Math.round(performance.now() - t0);
    const branch = this.store.createBranch({ runId: run.id, parentBranchId: src.id, forkSeq: 0, policy: { mode: "recorded", parentBranchId: src.id }, machineId: m.id });
    this.gateway.attach(m.id);
    await this.gateway.waitForBranch(branch.id, 10_000);
    if (!run.clone_safe) await this.provider.writeFile(m.id, "/opt/snapreacher/clonesafe-off", "");
    await this.provider.writeFile(m.id, "/opt/snapreacher/task.json", run.task ?? "{}");
    this.log(`replay of ${src.id} → ${branch.id} on ${m.id} (fork ${forkMs} ms)`);
    return { branchId: branch.id, machineId: m.id, forkMs };
  }

  async deleteMachine(machineId: string): Promise<void> {
    this.gateway.detach(machineId);
    await this.provider.deleteMachine(machineId);
  }

  /** Reads a file on a machine. Gives up after a few seconds: a busy machine can take long to answer an exec. */
  async readFile(machineId: string, path: string, timeoutMs = 3000): Promise<string> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`reading ${path} took over ${timeoutMs} ms`)), timeoutMs); });
    try {
      const r = await Promise.race([this.provider.exec(machineId, ["cat", path]), late]);
      return r.stdout;
    } finally {
      clearTimeout(timer);
    }
  }

  private async waitFor(machineId: string, path: string, timeoutMs: number): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if ((await this.provider.exec(machineId, ["test", "-f", path])).code === 0) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`${path} did not appear in ${machineId} within ${timeoutMs} ms`);
  }

  /** A CA per template, kept in the host's data dir (never in the repo), for guestd's TLS interception. */
  private makeCA(id: string): { cert: string; key: string } {
    const dir = join(this.opts.dataDir, "templates", id, "ca");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const key = join(dir, "ca.key");
    const cert = join(dir, "ca.pem");
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "30",
      "-keyout", key, "-out", cert, "-subj", `/CN=Snapreacher ${id} CA`,
      "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign",
    ], { stdio: "ignore" });
    return { cert, key };
  }
}

/** Build inputs that stay on the host; everything else under examples/<agent>/ goes to /opt/agent/. */
const HOST_ONLY = new Set(["src", "node_modules", "package.json", "tsconfig.json"]);

/** The agent's files, relative to its directory, recursively. A bundled agent ships as agent.mjs plus its data. */
export function agentFiles(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, rel)).sort()) {
    if (name.startsWith(".") || name === "node_modules" || (!rel && HOST_ONLY.has(name))) continue;
    const r = rel ? `${rel}/${name}` : name;
    const st = statSync(join(dir, r));
    if (st.isDirectory()) out.push(...agentFiles(dir, r));
    else if (st.isFile()) out.push(r);
  }
  return out;
}
