// The gateway: the host end of the call channel (docs/spec.md §5, §6).
//
// For every call: persist the request → hold it while a Point is captured →
// answer it per the branch policy → persist the response. Answers are idempotent
// per (branchId, seq), so a guest may resend after any reconnect or clone.
import { randomBytes } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import { BranchPolicy, GuestFrame, type GatewayConfig, type HostFrame, type HttpRequest, type HttpResponse } from "@snapreacher/core";
import type { ComputeProvider } from "@snapreacher/virtax-adapter";
import { classify, forward, requestForStorage, requestHash, responseForStorage } from "./http.js";
import type { BranchRow, Store } from "./store.js";

type Answer = { response: HttpResponse; source: "recorded" | "live" | "edited" };

export interface GatewayOptions {
  port: number;
  host?: string;
  /** mock/dev only: register an unknown guest address as a new machine instead of refusing it */
  autoRegister?: (address: string) => string | undefined;
}

export class Gateway {
  private wss?: WebSocketServer;
  /** latest live socket per branch: answers go to whoever holds the branch now */
  private readonly sockets = new Map<string, WebSocket>();
  /** in-flight answers, so a resend joins the first attempt instead of calling upstream twice */
  private readonly inflight = new Map<string, Promise<Answer>>();
  private readonly log = (m: string) => console.error(`[gateway] ${m}`);

  constructor(
    private readonly store: Store,
    private readonly provider: ComputeProvider,
    private readonly cfg: GatewayConfig,
    private readonly opts: GatewayOptions,
  ) {}

  start(): Promise<void> {
    return new Promise((resolve) => {
      this.wss = new WebSocketServer({ port: this.opts.port, host: this.opts.host ?? "0.0.0.0" }, () => {
        this.log(`listening on ${this.opts.host ?? "0.0.0.0"}:${this.opts.port}`);
        resolve();
      });
      this.wss.on("connection", (ws) => this.onConnection(ws));
    });
  }

  close(): Promise<void> {
    return new Promise((r) => (this.wss ? this.wss.close(() => r()) : r()));
  }

  private onConnection(ws: WebSocket): void {
    let branchId: string | undefined;
    ws.on("message", async (data) => {
      let frame: GuestFrame;
      try {
        frame = GuestFrame.parse(JSON.parse(data.toString()));
      } catch (e) {
        this.log(`bad frame: ${(e as Error).message}`);
        return;
      }
      try {
        if (frame.t === "hello") branchId = await this.onHello(ws, frame);
        else if (frame.t === "req") {
          if (frame.branchId !== branchId) {
            this.log(`req for ${frame.branchId} on a socket that holds ${branchId}: ignored`);
            return;
          }
          await this.onReq(frame.branchId, frame.seq, frame.request);
        }
      } catch (e) {
        this.log(`error handling ${frame.t}: ${(e as Error).stack ?? e}`);
      }
    });
    ws.on("close", () => {
      if (branchId && this.sockets.get(branchId) === ws) this.sockets.delete(branchId);
    });
  }

  /**
   * Decide whether the guest is the same machine (resume) or a clone (cloned).
   * The guest's memory, bootNonce included, is identical in every clone; the
   * machine behind the reported address is what tells them apart.
   */
  private async onHello(ws: WebSocket, h: Extract<GuestFrame, { t: "hello" }>): Promise<string> {
    let machineId = await this.provider.machineIdForAddress(h.guestIp);
    if (!machineId && this.opts.autoRegister) machineId = this.opts.autoRegister(h.guestIp);
    if (!machineId) throw new Error(`hello from unknown address ${h.guestIp}`);

    let claimed = h.branchId ? this.store.getBranch(h.branchId) : undefined;
    if (!claimed) {
      // first contact for a run the orchestrator did not create (dev): make it
      const runId = this.store.createRun({ agent: "dev" });
      claimed = this.store.createBranch({ id: h.branchId ?? undefined, runId, policy: { mode: "live" }, machineId });
      this.log(`new run ${runId}, branch ${claimed.id} on ${machineId}`);
    }
    if (!claimed.machine_id) this.store.setBranchMachine(claimed.id, machineId);

    if (!claimed.machine_id || claimed.machine_id === machineId) {
      this.sockets.set(claimed.id, ws);
      this.send(ws, { t: "resume", generation: claimed.generation });
      return claimed.id;
    }

    // A clone: a different machine speaks for a branch it does not own.
    const target = this.store.branchForMachine(machineId) ?? this.adoptClone(claimed, machineId, h.pending);
    const generation = Math.max(h.generation, target.generation) + 1;
    this.store.setGeneration(target.id, generation);
    this.store.insertCloneEvent({ fromBranchId: claimed.id, branchId: target.id, machineId, generation, resentSeqs: h.pending });
    this.sockets.set(target.id, ws);
    this.send(ws, {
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
    const ws = this.sockets.get(branchId);
    if (ws) this.send(ws, { t: "res", seq, response: answer.response, source: answer.source });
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
      const planned = this.planned(policy, seq, reqHash);
      if (planned) answer = planned;
      else {
        if (policy.mode !== "live") diverged = 1;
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

  /** A response decided by the policy, or undefined to go live. */
  private planned(policy: BranchPolicy, seq: number, reqHash: string): Answer | undefined {
    if (policy.mode === "live") return undefined;
    if (policy.mode === "edited") {
      const edit = policy.edits[String(seq)];
      if (edit) return { response: edit, source: "edited" };
      if (policy.then === "live") return undefined;
    }
    const recorded = this.store.getStep(policy.parentBranchId, seq);
    if (recorded?.response_artifact && recorded.req_hash === reqHash) {
      return { response: this.store.getArtifact<HttpResponse>(recorded.response_artifact), source: "recorded" };
    }
    return undefined; // mismatch or nothing recorded: live, marked diverged
  }

  private send(ws: WebSocket, f: HostFrame): void {
    ws.send(JSON.stringify(f));
  }
}
