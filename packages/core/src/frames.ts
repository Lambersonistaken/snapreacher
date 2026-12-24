// Call-channel protocol between guestd (inside the VM) and the gateway (host).
// See docs/spec.md §5 (step boundary) and §6 (clone handshake).
//
// Transport: newline-delimited JSON over a Virtax tunnel that the HOST opens to
// guestd's port inside the machine. The machine needs no network, and the host
// knows which machine each tunnel reaches, so clone identity comes from the tunnel.
import { z } from "zod";

export const HttpRequest = z.object({
  method: z.string(),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()),
  /** base64 body; large bodies may be sent as an artifact ref later */
  bodyB64: z.string().default(""),
});
export type HttpRequest = z.infer<typeof HttpRequest>;

export const HttpResponse = z.object({
  status: z.number().int(),
  headers: z.record(z.string(), z.string()),
  bodyB64: z.string().default(""),
});
export type HttpResponse = z.infer<typeof HttpResponse>;

/** guestd -> gateway, on every (re)connect */
export const Hello = z.object({
  t: z.literal("hello"),
  bootNonce: z.string(),
  generation: z.number().int().nonnegative(),
  branchId: z.string().nullable(),
  pending: z.array(z.number().int().nonnegative()),
  /** informational only: identity comes from the tunnel */
  guestIp: z.string().optional(),
});

/** keepalive, either direction: a copied socket in a clone is stale, and silence is how it shows */
export const Ping = z.object({ t: z.literal("ping") });
export const Pong = z.object({ t: z.literal("pong") });

/** gateway -> guestd: same machine, nothing changed */
export const Resume = z.object({ t: z.literal("resume"), generation: z.number().int() });

/** gateway -> guestd: you are a clone; apply clone safety before resending */
export const Cloned = z.object({
  t: z.literal("cloned"),
  runId: z.string(),
  branchId: z.string(),
  generation: z.number().int(),
  entropyB64: z.string(),
  hostTimeMs: z.number().int(),
});

/** guestd -> gateway: an outbound call from the agent */
export const Req = z.object({
  t: z.literal("req"),
  runId: z.string(),
  branchId: z.string(),
  generation: z.number().int(),
  seq: z.number().int().nonnegative(),
  request: HttpRequest,
});

/** gateway -> guestd: the answer to Req(seq) */
export const Res = z.object({
  t: z.literal("res"),
  seq: z.number().int().nonnegative(),
  response: HttpResponse,
  source: z.enum(["recorded", "live", "edited"]),
});

/** guestd -> gateway: what clone safety did in this clone, before any pending call was resent */
export const CloneReport = z.object({
  t: z.literal("cloneReport"),
  generation: z.number().int(),
  /** guest wall clock minus host time, as found on waking up */
  clockSkewMs: z.number().int(),
  clockStepped: z.boolean(),
  entropyInjected: z.boolean(),
  /** processes subscribed to clone notices, and how many acknowledged in time */
  subscribers: z.number().int(),
  acked: z.number().int(),
  /** time from the cloned frame to the resend of pending calls */
  ms: z.number().int(),
  enabled: z.boolean(),
});
export type CloneReport = z.infer<typeof CloneReport>;

export const GuestFrame = z.discriminatedUnion("t", [Hello, Req, CloneReport, Ping, Pong]);
export const HostFrame = z.discriminatedUnion("t", [Resume, Cloned, Res, Ping, Pong]);
export type GuestFrame = z.infer<typeof GuestFrame>;
export type HostFrame = z.infer<typeof HostFrame>;

/** Splits a byte stream into lines. */
export class LineSplitter {
  private buf = "";
  private readonly dec = new TextDecoder();
  push(chunk: Uint8Array | string): string[] {
    this.buf += typeof chunk === "string" ? chunk : this.dec.decode(chunk, { stream: true });
    const lines = this.buf.split("\n");
    this.buf = lines.pop() ?? "";
    return lines.filter((l) => l.length > 0);
  }
}
