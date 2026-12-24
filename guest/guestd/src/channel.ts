// The guestd side of the call channel (docs/spec.md §3, §5, §6).
//
// guestd LISTENS on 127.0.0.1:<port> inside the machine. The host reaches it
// through a Virtax tunnel, so the machine needs no network at all. The latest
// connection wins.
//
// The channel is the only link that crosses the VM boundary, so it is built to
// be cut. Every request carries (branchId, generation, seq) and stays in
// `pending` until answered. Every new connection starts with a HELLO, and the
// host, knowing which machine it tunnelled into, answers `resume` (same machine)
// or `cloned` (a fork).
//
// After a clone, the copied socket is stale. Heartbeats find it, and the host's
// new tunnel to the fork replaces it.
import { EventEmitter } from "node:events";
import { createServer, type Server, type Socket } from "node:net";
import { HostFrame, LineSplitter, type CloneReport, type GuestFrame, type HttpRequest, type HttpResponse } from "@snapreacher/core";

export interface ClonedInfo {
  runId: string;
  branchId: string;
  generation: number;
  entropyB64: string;
  hostTimeMs: number;
}

export interface ChannelOptions {
  port: number;
  runId: string;
  branchId: string;
  /** applied before pending requests are resent after a clone; its report goes to the host */
  onCloned: (info: ClonedInfo) => Promise<Omit<CloneReport, "t"> | void>;
  log?: (msg: string) => void;
}

interface Pending {
  seq: number;
  request: HttpRequest;
  resolve: (r: { response: HttpResponse; source: string }) => void;
}

const HEARTBEAT_MS = 1000;
const DEAD_AFTER_MS = 3000;

export class CallChannel extends EventEmitter {
  private server?: Server;
  private sock?: Socket;
  private ready = false;
  private seq = 0;
  private generation = 0;
  private runId: string;
  private branchId: string;
  private readonly pending = new Map<number, Pending>();
  private lastHeard = 0;
  /** Identical in every clone, since it lives in copied memory. The tunnel, not this, tells clones apart. */
  private readonly bootNonce = `${process.pid}-${Date.now()}`;
  private readonly log: (m: string) => void;

  constructor(private readonly opts: ChannelOptions) {
    super();
    this.runId = opts.runId;
    this.branchId = opts.branchId;
    this.log = opts.log ?? (() => {});
    setInterval(() => this.heartbeat(), HEARTBEAT_MS).unref();
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = createServer((s) => this.adopt(s));
      this.server.once("error", reject);
      this.server.listen(this.opts.port, "127.0.0.1", () => resolve());
    });
  }

  /** Send one outbound call and wait, however long the gateway holds it. */
  call(request: HttpRequest): Promise<{ response: HttpResponse; source: string }> {
    const seq = ++this.seq;
    return new Promise((resolve) => {
      this.pending.set(seq, { seq, request, resolve });
      if (this.ready) this.sendReq(this.pending.get(seq)!);
    });
  }

  get state() {
    return { runId: this.runId, branchId: this.branchId, generation: this.generation, pending: [...this.pending.keys()], connected: this.ready };
  }

  private adopt(sock: Socket): void {
    if (this.sock && this.sock !== sock) {
      this.log("channel: new connection replaces the old one");
      this.sock.destroy();
    }
    this.sock = sock;
    this.ready = false;
    this.lastHeard = Date.now();
    sock.setNoDelay(true);
    const lines = new LineSplitter();
    sock.on("data", (d) => {
      this.lastHeard = Date.now();
      for (const l of lines.push(d)) void this.onLine(l);
    });
    const drop = () => {
      if (this.sock === sock) {
        this.sock = undefined;
        this.ready = false;
      }
    };
    sock.on("close", drop);
    sock.on("error", drop);
    this.send({
      t: "hello",
      bootNonce: this.bootNonce,
      generation: this.generation,
      branchId: this.branchId,
      pending: [...this.pending.keys()],
    });
  }

  /** Silence on the line means it's stale (say, copied into a clone). Drop it and wait for the host's next tunnel. */
  private heartbeat(): void {
    const sock = this.sock;
    if (!sock) return;
    if (Date.now() - this.lastHeard > DEAD_AFTER_MS) {
      this.log("channel: no traffic from host, dropping the connection");
      sock.destroy();
      if (this.sock === sock) {
        this.sock = undefined;
        this.ready = false;
      }
      return;
    }
    this.send({ t: "ping" });
  }

  private async onLine(text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.log("channel: unparsable line from host");
      return;
    }
    const parsed = HostFrame.safeParse(raw);
    if (!parsed.success) {
      this.log(`channel: bad frame from host: ${parsed.error.message}`);
      return;
    }
    const f = parsed.data;
    switch (f.t) {
      case "ping":
        this.send({ t: "pong" });
        break;
      case "pong":
        break;
      case "resume":
        this.generation = f.generation;
        this.markReady();
        break;
      case "cloned":
        this.log(`channel: cloned → branch ${f.branchId}, generation ${f.generation}`);
        this.runId = f.runId;
        this.branchId = f.branchId;
        this.generation = f.generation;
        const report = await this.opts.onCloned(f);
        if (report) this.send({ t: "cloneReport", ...report });
        this.emit("cloned", f);
        this.markReady();
        break;
      case "res": {
        const p = this.pending.get(f.seq);
        if (!p) return; // duplicate answer after a resend
        this.log(`channel: answer for #${f.seq} (${f.source})`);
        this.pending.delete(f.seq);
        p.resolve({ response: f.response, source: f.source });
        break;
      }
    }
  }

  private markReady(): void {
    this.ready = true;
    for (const p of this.pending.values()) this.sendReq(p); // resend: the gateway dedupes by (branchId, seq)
  }

  private sendReq(p: Pending): void {
    this.send({ t: "req", runId: this.runId, branchId: this.branchId, generation: this.generation, seq: p.seq, request: p.request });
  }

  private send(frame: GuestFrame): void {
    const s = this.sock;
    if (s && !s.destroyed) s.write(JSON.stringify(frame) + "\n");
  }
}
