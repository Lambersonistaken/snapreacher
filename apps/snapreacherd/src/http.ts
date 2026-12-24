// Upstream forwarding, secret injection and redaction (docs/spec.md §9).
import { createHash } from "node:crypto";
import zlib from "node:zlib";
import { request as undiciRequest } from "undici";
import { hostMatches, type GatewayConfig, type HttpRequest, type HttpResponse, type StepKind } from "@snapreacher/core";

const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer", "host", "content-length"]);
export const REDACTED = "[redacted]";

export function classify(cfg: GatewayConfig, url: string): StepKind {
  const host = new URL(url).hostname;
  return cfg.llmHosts.some((p) => hostMatches(p, host)) ? "llm" : "tool";
}

/** Stable hash for matching a replayed request to a recorded one. JSON bodies are key-sorted first. */
export function requestHash(r: HttpRequest): string {
  const body = Buffer.from(r.bodyB64, "base64");
  let normalized: string = body.toString("base64");
  try {
    normalized = JSON.stringify(sortKeys(JSON.parse(body.toString("utf8"))));
  } catch {
    /* not JSON: hash raw bytes */
  }
  return createHash("sha256").update(`${r.method}\n${r.url}\n${normalized}`).digest("hex");
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** The real secret values the gateway knows about (from host env), so they can be scrubbed from anything stored. */
export function secretValues(cfg: GatewayConfig): string[] {
  return cfg.secrets.map((s) => process.env[s.env]).filter((v): v is string => !!v && v.length >= 8);
}

export function redactHeaders(cfg: GatewayConfig, headers: Record<string, string>): Record<string, string> {
  const deny = new Set(cfg.redactHeaders.map((h) => h.toLowerCase()));
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, deny.has(k.toLowerCase()) ? REDACTED : v]));
}

/**
 * Every value that must never reach disk for this call: the host's secrets, plus
 * the values of the request's redacted headers. Servers echo those back
 * (httpbin does), so they're scrubbed from the response too.
 */
export function sensitiveValues(cfg: GatewayConfig, req: HttpRequest): string[] {
  const deny = new Set(cfg.redactHeaders.map((h) => h.toLowerCase()));
  const out = new Set(secretValues(cfg));
  for (const [k, v] of Object.entries(req.headers)) {
    if (!deny.has(k.toLowerCase())) continue;
    for (const part of [v, ...v.split(/[\s,;=]+/)]) if (part.length >= 8) out.add(part);
  }
  // longest first, so a token inside "Bearer <token>" doesn't leave the prefix behind
  return [...out].sort((a, b) => b.length - a.length);
}

const DECODERS: Record<string, (b: Buffer) => Buffer> = {
  gzip: (b) => zlib.gunzipSync(b),
  "x-gzip": (b) => zlib.gunzipSync(b),
  deflate: (b) => zlib.inflateSync(b),
  br: (b) => zlib.brotliDecompressSync(b),
};

/** The body as plain bytes (content-encoding undone when known). */
export function plainBody(m: HttpRequest | HttpResponse): Buffer {
  const raw = Buffer.from(m.bodyB64, "base64");
  const enc = (m.headers["content-encoding"] ?? "").toLowerCase().trim();
  const dec = DECODERS[enc];
  if (!dec) return raw;
  try {
    return dec(raw);
  } catch {
    return raw;
  }
}

/**
 * Replace sensitive values in a body. Encoded bodies are decoded first, because
 * a secret in gzipped bytes would not match. If anything was replaced, the
 * decoded body is stored and content-encoding is dropped. A replay serves that
 * plain body, which is still valid HTTP.
 */
function scrubBody<T extends HttpRequest | HttpResponse>(m: T, values: string[], warn: (msg: string) => void): T {
  if (!values.length || !m.bodyB64) return m;
  let raw: Buffer = Buffer.from(m.bodyB64, "base64");
  const enc = Object.entries(m.headers).find(([k]) => k.toLowerCase() === "content-encoding")?.[1]?.toLowerCase();
  let decoded = false;
  if (enc && enc !== "identity") {
    const dec = DECODERS[enc];
    if (!dec) {
      warn(`cannot decode content-encoding ${enc}: body stored without scrubbing`);
      return m;
    }
    raw = dec(raw);
    decoded = true;
  }
  let text = raw.toString("latin1");
  const before = text;
  for (const v of values) text = text.split(v).join(REDACTED);
  if (text === before) return m;
  const headers = decoded
    ? Object.fromEntries(Object.entries(m.headers).filter(([k]) => k.toLowerCase() !== "content-encoding"))
    : m.headers;
  return { ...m, headers, bodyB64: Buffer.from(text, "latin1").toString("base64") };
}

/** A request as written to disk: redacted headers and a scrubbed body. */
export function requestForStorage(cfg: GatewayConfig, req: HttpRequest, warn: (msg: string) => void): HttpRequest {
  return { ...scrubBody(req, sensitiveValues(cfg, req), warn), headers: redactHeaders(cfg, req.headers) };
}

/** A response as written to disk: headers kept (a replay must return them), sensitive values scrubbed from the body. */
export function responseForStorage(cfg: GatewayConfig, req: HttpRequest, res: HttpResponse, warn: (msg: string) => void): HttpResponse {
  return scrubBody(res, sensitiveValues(cfg, req), warn);
}

/** Replace placeholders with real values, only for the hosts each secret is bound to. */
export function injectSecrets(cfg: GatewayConfig, r: HttpRequest, warn: (m: string) => void): Record<string, string> {
  const host = new URL(r.url).hostname;
  const headers = { ...r.headers };
  for (const rule of cfg.secrets) {
    if (!hostMatches(rule.host, host)) continue;
    const h = rule.header.toLowerCase();
    if (headers[h] === undefined) continue;
    const value = process.env[rule.env];
    if (!value) {
      warn(`secret ${rule.env} is not set on the host; sending the placeholder to ${host}`);
      continue;
    }
    headers[h] = headers[h]!.split(rule.placeholder).join(value);
  }
  return headers;
}

export async function forward(cfg: GatewayConfig, r: HttpRequest, warn: (m: string) => void): Promise<HttpResponse> {
  const headers = injectSecrets(cfg, r, warn);
  for (const k of Object.keys(headers)) if (HOP.has(k)) delete headers[k];
  const body = Buffer.from(r.bodyB64, "base64");
  const res = await undiciRequest(r.url, {
    method: r.method as never,
    headers,
    body: body.length && r.method !== "GET" && r.method !== "HEAD" ? body : undefined,
  });
  // undici does not decompress, so the raw bytes match the content-encoding header we pass back.
  const raw = Buffer.from(await res.body.arrayBuffer());
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(res.headers)) {
    if (v === undefined || HOP.has(k)) continue;
    out[k] = Array.isArray(v) ? v.join(", ") : v;
  }
  return { status: res.statusCode, headers: out, bodyB64: raw.toString("base64") };
}
