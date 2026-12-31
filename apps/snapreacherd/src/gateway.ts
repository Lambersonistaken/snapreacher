// The gateway: the host end of the call channel (docs/spec.md §5, §6).
//
// For every call: persist the request → hold it while a Point is captured →
// answer it per the branch policy → persist the response. Answers are idempotent
// per (branchId, seq), so a guest may resend after any reconnect or clone.
import { randomBytes } from "node:crypto";
import { BranchPolicy, GuestFrame, LineSplitter, type GatewayConfig, type HostFrame, type HttpRequest, type HttpResponse } from "@snapreacher/core";
import type { ComputeProvider, Duplex } from "@snapreacher/virtax-adapter";
import { classify, forward, requestForStorage, requestHash, responseForStorage } from "./http.js";
import type { BranchRow, Store } from "./store.js";

type Answer = { response: HttpResponse; source: "recorded" | "live" | "edited" };

export interface GatewayOptions {
  /** guestd's channel port inside every machine */
  channelPort: number;
}

/** One tunnel into one machine. */
interface Link {
  machineId: string;
  duplex: Duplex;
  branchId?: string;
  send(f: HostFrame): void;
}

const PING_MS = 1000;

export class Gateway {
  /** latest live link per branch: answers go to whoever holds the branch now */
  private readonly links = new Map<string, Link>();
  /** machines the gateway keeps a tunnel open to (reopened when it drops) */
  private readonly attached = new Set<string>();
  /** in-flight answers, so a resend joins the first attempt instead of calling upstream twice */
  private readonly inflight = new Map<string, Promise<Answer>>();
  /** callers waiting for a branch to get a live link */
  private readonly waiters = new Map<string, Array<() => void>>();
  private readonly log = (m: string) => console.error(`[gateway] ${m}`);

  constructor(
    private readonly store: Store,
    private readonly provider: ComputeProvider,
    private readonly cfg: GatewayConfig,
    private readonly opts: GatewayOptions,
  ) {}

  /**
   * Keep a tunnel open to guestd inside this machine. The machine needs no network:
   * the tunnel is its only way out, and it tells the gateway which machine is speaking.
   */
  attach(machineId: string): void {
    if (this.attached.has(machineId)) return;
    this.attached.add(machineId);
    void this.keepTunnel(machineId);
  }

  detach(machineId: string): void {
    this.attached.delete(machineId);
  }

  /** Resolves once a guest speaks for this branch over a live tunnel. */
  waitForBranch(branchId: string, timeoutMs: number): Promise<void> {
    if (this.links.has(branchId)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no guest spoke for ${branchId} within ${timeoutMs} ms`)), timeoutMs);
      const list = this.waiters.get(branchId) ?? [];
      list.push(() => {
        clearTimeout(timer);
        resolve();
      });
      this.waiters.set(branchId, list);
    });
  }

  private bind(branchId: string, link: Link): void {
    this.links.set(branchId, link);
    for (const w of this.waiters.get(branchId) ?? []) w();
    this.waiters.delete(branchId);
  }

  private async keepTunnel(machineId: string): Promise<void> {
    let backoff = 100;
    while (this.attached.has(machineId)) {
      try {
        const duplex = await this.provider.tunnel(machineId, this.opts.channelPort);
        const t0 = Date.now();
        await this.serve(machineId, duplex);
        if (Date.now() - t0 > 5000) backoff = 100; // it served for a while: reconnect fast
      } catch (e) {
        if (this.attached.has(machineId)) this.log(`tunnel to ${machineId}: ${(e as Error).message}; retrying in ${backoff} ms`);
      }
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 5000);
    }
  }

  /** Serve one tunnel until it ends. */
  private async serve(machineId: string, duplex: Duplex): Promise<void> {
    let writing = Promise.resolve();
    const link: Link = {
      machineId,
      duplex,
      send: (f) => {
        writing = writing.then(() => duplex.write(JSON.stringify(f) + "\n")).catch(() => {});
      },
    };
    const ping = setInterval(() => link.send({ t: "ping" }), PING_MS);
    const lines = new LineSplitter();
    try {
      for await (const chunk of duplex.output) {
        for (const line of lines.push(chunk)) void this.onLine(link, line);
        if (!this.attached.has(machineId)) break;
      }
    } finally {
      clearInterval(ping);
      if (link.branchId && this.links.get(link.branchId) === link) this.links.delete(link.branchId);
      await duplex.close().catch(() => {});
    }
  }

  private async onLine(link: Link, text: string): Promise<void> {
    let frame: GuestFrame;
    try {
      frame = GuestFrame.parse(JSON.parse(text));
    } catch (e) {
      this.log(`bad frame from ${link.machineId}: ${(e as Error).message}`);
      return;
    }
    try {
      switch (frame.t) {
        case "ping":
          link.send({ t: "pong" });
          return;
        case "pong":
          return;
        case "hello":
          link.branchId = this.onHello(link, frame);
          return;
        case "cloneReport":
          if (link.branchId) {
            this.store.setCloneReport(link.branchId, frame.generation, frame);
            this.log(`clone safety on ${link.branchId} (gen ${frame.generation}): skew ${frame.clockSkewMs} ms${frame.clockStepped ? " → stepped" : ""}, acks ${frame.acked}/${frame.subscribers}, ${frame.ms} ms${frame.enabled ? "" : " [disabled]"}`);
          }
          return;
        case "req":
          if (frame.branchId !== link.branchId) {
            this.log(`req for ${frame.branchId} on a link that holds ${link.branchId}: ignored`);
            return;
          }
          await this.onReq(frame.branchId, frame.seq, frame.request);
      }
    } catch (e) {
      this.log(`error handling ${frame.t} from ${link.machineId}: ${(e as Error).stack ?? e}`);
    }
  }

  /**
   * Same machine (resume) or a clone (cloned)? The guest's memory, bootNonce
   * included, is identical in every clone. The machine the tunnel reaches is
   * what tells them apart.
   */
  private onHello(link: Link, h: Extract<GuestFrame, { t: "hello" }>): string {
    const machineId = link.machineId;
    let claimed = h.branchId ? this.store.getBranch(h.branchId) : undefined;
    if (!claimed) {
      // first contact for a branch the orchestrator did not create (dev): make it
      const runId = this.store.createRun({ agent: "dev" });
      claimed = this.store.createBranch({ id: h.branchId ?? undefined, runId, policy: { mode: "live" }, machineId });
      this.log(`new run ${runId}, branch ${claimed.id} on ${machineId}`);
    }
    if (!claimed.machine_id) this.store.setBranchMachine(claimed.id, machineId);

    if (!claimed.machine_id || claimed.machine_id === machineId) {
      this.bind(claimed.id, link);
      link.send({ t: "resume", generation: claimed.generation });
      return claimed.id;
    }

    // A clone: a different machine speaks for a branch it does not own.
    const target = this.store.branchForMachine(machineId) ?? this.adoptClone(claimed, machineId, h.pending);
    const generation = Math.max(h.generation, target.generation) + 1;
    this.store.setGeneration(target.id, generation);
    this.store.insertCloneEvent({ fromBranchId: claimed.id, branchId: target.id, machineId, generation, resentSeqs: h.pending });
    this.bind(target.id, link);
    link.send({
      t: "cloned",
      runId: target.run_id,
      branchId: target.id,
      generation,
      entropyB64: randomBytes(64).toString("base64"),
      hostTimeMs: Date.now(),
    });
    this.log(`clone: machine ${machineId} was ${claimed.id}, is now ${target.id} (generation ${generation}, pending ${h.pending.join(",") || "-"})`);
    return target.id;
  }

  /** A clone nobody announced (e.g. forked by hand): give it a live child branch from its first pending call. */
  private adoptClone(parent: BranchRow, machineId: string, pending: number[]): BranchRow {
    const forkSeq = pending.length ? Math.min(...pending) : undefined;
    return this.store.createBranch({ runId: parent.run_id, parentBranchId: parent.id, forkSeq, policy: { mode: "live" }, machineId });
  }

  private async onReq(branchId: string, seq: number, request: HttpRequest): Promise<void> {
    const key = `${branchId}:${seq}`;
    const done = this.store.getStep(branchId, seq);
    let answer: Answer;
    if (done?.response_artifact) {
      answer = { response: this.store.getArtifact<HttpResponse>(done.response_artifact), source: done.response_source! };
    } else {
      let p = this.inflight.get(key);
      if (!p) {
        p = this.handle(branchId, seq, request).finally(() => this.inflight.delete(key));
        this.inflight.set(key, p);
      }
      answer = await p;
    }
    this.links.get(branchId)?.send({ t: "res", seq, response: answer.response, source: answer.source });
  }

  private async handle(branchId: string, seq: number, request: HttpRequest): Promise<Answer> {
    const branch = this.store.getBranch(branchId)!;
    const policy = BranchPolicy.parse(JSON.parse(branch.policy_json));
    const kind = classify(this.cfg, request.url);
    const reqHash = requestHash(request);
    // Requests are stored redacted (headers + secret values). Responses keep their headers, since a replay returns them; secret values are scrubbed.
    // A step left half-done by a crash or restart is reused, not inserted again: (branch, seq) is unique.
    const step =
      this.store.getStep(branchId, seq) ??
      this.store.insertStep({
        branch_id: branchId,
        seq,
        kind,
        method: request.method,
        url: request.url,
        req_hash: reqHash,
        request_artifact: this.store.putArtifact(requestForStorage(this.cfg, request, this.log)),
      });

    // Hold: the agent is blocked on this call, so the Point is "just before step seq got its answer".
    let holdMs = 0;
    let pointId: string | null = null;
    if (branch.machine_id && (this.cfg.checkpoint === "every" || (this.cfg.checkpoint === "llm-only" && kind === "llm"))) {
      const t0 = performance.now();
      try {
        const { pointId: providerPointId } = await this.provider.capturePoint(branch.machine_id);
        holdMs = Math.round(performance.now() - t0);
        pointId = this.store.insertPoint({ providerPointId, branchId, seq, captureMs: holdMs });
      } catch (e) {
        this.log(`point capture failed for ${branchId}#${seq}: ${(e as Error).message}`);
      }
    }

    let answer: Answer;
    let diverged = 0;
    let upstreamMs: number | null = null;
    try {
      const planned = this.retryOf(branchId, seq, reqHash) ?? this.planned(policy, seq, reqHash);
      if (planned) answer = planned;
      else {
        // diverged: the policy wanted a recorded answer and had none that matched
        if (policy.mode === "recorded" || (policy.mode === "edited" && policy.then === "recorded")) diverged = 1;
        const t1 = performance.now();
        answer = { response: await forward(this.cfg, request, this.log), source: "live" };
        upstreamMs = Math.round(performance.now() - t1);
      }
    } catch (e) {
      const msg = (e as Error).message;
      this.store.updateStep(step.id, { status: "failed", error: msg, point_id: pointId, hold_ms: holdMs, finished_at: Date.now() });
      return { response: { status: 502, headers: { "content-type": "text/plain" }, bodyB64: Buffer.from(`snapreacher: ${msg}`).toString("base64") }, source: "live" };
    }

    this.store.updateStep(step.id, {
      status: "done",
      response_artifact: this.store.putArtifact(responseForStorage(this.cfg, request, answer.response, this.log)),
      response_source: answer.source,
      diverged,
      point_id: pointId,
      hold_ms: holdMs,
      upstream_ms: upstreamMs,
      finished_at: Date.now(),
    });
    this.log(`${branchId}#${seq} ${kind} ${request.method} ${request.url} → ${answer.response.status} [${answer.source}] hold ${holdMs} ms`);
    return answer;
  }

  /**
   * The agent's HTTP client sent the call it just made again: answer it the same way.
   * This happens on every restart from an old Point: the copy wakes with its monotonic clock
   * moved on by the Point's age, the client's request timeout fires at once, and it retries
   * before the answer to the held call arrives. Without this, a restart with an edited or
   * recorded answer would hand that answer to the abandoned attempt and send the retry live.
   */
  private retryOf(branchId: string, seq: number, reqHash: string): Answer | undefined {
    const prev = seq > 1 ? this.store.getStep(branchId, seq - 1) : undefined;
    if (!prev?.response_artifact || prev.req_hash !== reqHash || prev.status !== "done") return undefined;
    return { response: this.store.getArtifact<HttpResponse>(prev.response_artifact), source: prev.response_source as Answer["source"] };
  }

  /** A response decided by the policy, or undefined to go live. */
  private planned(policy: BranchPolicy, seq: number, reqHash: string): Answer | undefined {
    if (policy.mode === "live") return undefined;
    if (policy.mode === "edited") {
      const edit = policy.edits[String(seq)];
      if (edit) return { response: edit, source: "edited" };
      if (policy.then === "live") return undefined;
    }
    // Same seq first. Failing that, the parent's step with the same request: a retry above shifts
    // the copy's seqs by one, and the request hash covers the whole conversation so far.
    let recorded = this.store.getStep(policy.parentBranchId, seq);
    if (!(recorded?.response_artifact && recorded.req_hash === reqHash)) {
      recorded = this.store.effectiveSteps(policy.parentBranchId).find((s) => s.req_hash === reqHash && s.response_artifact && s.status === "done");
    }
    if (recorded?.response_artifact) {
      return { response: this.store.getArtifact<HttpResponse>(recorded.response_artifact), source: "recorded" };
    }
    return undefined; // nothing recorded for this request: live, marked diverged
  }
}
