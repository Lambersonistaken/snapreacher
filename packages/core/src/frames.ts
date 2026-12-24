// Call-channel protocol between guestd (inside the VM) and the gateway (host).
// See docs/spec.md §5 (step boundary) and §6 (clone handshake).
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
  guestIp: z.string(),
});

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

export const GuestFrame = z.discriminatedUnion("t", [Hello, Req]);
export const HostFrame = z.discriminatedUnion("t", [Resume, Cloned, Res]);
export type GuestFrame = z.infer<typeof GuestFrame>;
export type HostFrame = z.infer<typeof HostFrame>;
