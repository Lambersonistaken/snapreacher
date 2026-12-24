// The guestd side of the call channel (docs/spec.md §3, §5, §6).
//
// It is the only link that crosses the VM boundary, so it is built to be cut:
// every request carries (branchId, generation, seq), requests stay in `pending`
// until answered, and every (re)connect starts with a HELLO that lets the
// gateway decide whether this is the same machine or a clone.
import { EventEmitter } from "node:events";
import { networkInterfaces } from "node:os";
import WebSocket from "ws";
import { HostFrame, type HttpRequest, type HttpResponse, type GuestFrame } from "@snapreacher/core";

export interface ClonedInfo {
  runId: string;
  branchId: string;
  generation: number;
  entropyB64: string;
  hostTimeMs: number;
}

export interface ChannelOptions {
  url: string;
  runId: string;
  branchId: string;
  /** applied before pending requests are resent after a clone */
  onCloned: (info: ClonedInfo) => Promise<void>;
  log?: (msg: string) => void;
}

interface Pending {
  seq: number;
  request: HttpRequest;
  resolve: (r: { response: HttpResponse; source: string }) => void;
}

const HEARTBEAT_MS = 2000;
const DEAD_AFTER_MS = 5000;

export class CallChannel extends EventEmitter {
  private ws?: WebSocket;
  private ready = false;
  private seq = 0;
  private generation = 0;
  private runId: string;
  private branchId: string;
  private readonly pending = new Map<number, Pending>();
  private lastPong = 0;
  private backoffMs = 100;
  /** Identical in every clone (it lives in copied memory). The gateway uses the guest address, not this, to tell clones apart. */
  private readonly bootNonce = `${process.pid}-${Date.now()}`;
  private readonly log: (m: string) => void;

  constructor(private readonly opts: ChannelOptions) {
    super();
    this.runId = opts.runId;
    this.branchId = opts.branchId;
    this.log = opts.log ?? (() => {});
    setInterval(() => this.heartbeat(), HEARTBEAT_MS).unref();
  }

  start(): void {
    this.connect();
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
    return { runId: this.runId, branchId: this.branchId, generation: this.generation, pending: [...this.pending.keys()] };
  }

  private connect(): void {
    const ws = new WebSocket(this.opts.url);
    this.ws = ws;
    this.ready = false;
    ws.on("open", () => {
      this.backoffMs = 100;
      this.lastPong = Date.now();
      this.send({
        t: "hello",
        bootNonce: this.bootNonce,
        generation: this.generation,
        branchId: this.branchId,
        pending: [...this.pending.keys()],
        guestIp: guestAddress(),
      });
    });
    ws.on("pong", () => (this.lastPong = Date.now()));
    ws.on("message", (data) => void this.onMessage(data.toString()));
    ws.on("close", () => this.reconnect(ws));
    ws.on("error", (e) => {
      this.log(`channel error: ${e.message}`);
      this.reconnect(ws);
    });
  }

  private reconnect(ws: WebSocket): void {
    if (this.ws !== ws) return; // already replaced
    this.ws = undefined;
    this.ready = false;
    ws.removeAllListeners();
    ws.on("error", () => {});
    ws.terminate();
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, 2000);
    setTimeout(() => this.connect(), delay);
  }

  /** After a clone, the copied socket is stale. If no pong comes back, drop it and say HELLO again. */
  private heartbeat(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - this.lastPong > DEAD_AFTER_MS) {
      this.log("channel: no pong, reconnecting");
      this.reconnect(ws);
      return;
    }
    ws.ping();
  }

  private async onMessage(text: string): Promise<void> {
    const parsed = HostFrame.safeParse(JSON.parse(text));
    if (!parsed.success) {
      this.log(`channel: bad frame from gateway: ${parsed.error.message}`);
      return;
    }
    const f = parsed.data;
    switch (f.t) {
      case "resume":
        this.generation = f.generation;
        this.markReady();
        break;
      case "cloned":
        this.log(`channel: cloned → branch ${f.branchId}, generation ${f.generation}`);
        this.runId = f.runId;
        this.branchId = f.branchId;
        this.generation = f.generation;
        await this.opts.onCloned(f);
        this.emit("cloned", f);
        this.markReady();
        break;
      case "res": {
        const p = this.pending.get(f.seq);
        if (!p) return; // duplicate answer after a resend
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
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame));
  }
}

/** The guest's own address, read fresh on every connect: a clone may have a new one. */
export function guestAddress(): string {
  if (process.env.SNAPREACHER_GUEST_IP) return process.env.SNAPREACHER_GUEST_IP;
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  }
  return "127.0.0.1";
}
