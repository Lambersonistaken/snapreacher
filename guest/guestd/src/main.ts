// guestd: runs inside the agent's machine.
//
// The agent sets HTTPS_PROXY/HTTP_PROXY to http://127.0.0.1:<port>. TLS ends
// here, inside the guest, so the agent's connections live entirely in guest
// memory and survive a clone (docs/spec.md §3). Each request becomes a frame on
// the call channel to the gateway.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateCACertificate, getLocal } from "mockttp";
import type { HttpRequest } from "@snapreacher/core";
import { CallChannel } from "./channel.js";
import { CloneSafety } from "./clonesafety.js";

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`missing env ${k}`);
  return v;
};

const CHANNEL_PORT = Number(env("SNAPREACHER_CHANNEL_PORT", "7701"));
const RUN = env("SNAPREACHER_RUN", "dev-run");
const BRANCH = env("SNAPREACHER_BRANCH", "dev-branch");
const PORT = Number(env("SNAPREACHER_PROXY_PORT", "8080"));
const CA_DIR = env("SNAPREACHER_CA_DIR", "/etc/snapreacher/ca");
const REQUEST_TIMEOUT_MS = Number(env("SNAPREACHER_REQUEST_TIMEOUT_MS", "300000"));
const CLONE_SOCK = env("SNAPREACHER_CLONE_SOCK", "/run/snapreacher/clone.sock");
/** present = a "stock" run for the evaluation: clone safety measures but changes nothing */
const CLONESAFE_OFF = env("SNAPREACHER_CLONESAFE_OFF_FILE", "/opt/snapreacher/clonesafe-off");

const log = (m: string) => console.error(`${new Date().toISOString()} [guestd] ${m}`);

/** Hop-by-hop and proxy headers never go upstream. */
const DROP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authorization", "transfer-encoding", "upgrade", "te", "trailer"]);

async function loadCA(): Promise<{ keyPath: string; certPath: string }> {
  const keyPath = join(CA_DIR, "ca.key");
  const certPath = join(CA_DIR, "ca.pem");
  if (!existsSync(keyPath) || !existsSync(certPath)) {
    if (process.env.SNAPREACHER_DEV_CA !== "1") {
      throw new Error(`no CA at ${CA_DIR}; it is generated per template image (set SNAPREACHER_DEV_CA=1 to generate one locally)`);
    }
    mkdirSync(CA_DIR, { recursive: true, mode: 0o700 });
    const ca = await generateCACertificate({ commonName: "Snapreacher dev CA" });
    writeFileSync(keyPath, ca.key, { mode: 0o600 });
    writeFileSync(certPath, ca.cert);
    log(`generated dev CA in ${CA_DIR} (never commit ca.key)`);
  }
  return { keyPath, certPath };
}

async function main(): Promise<void> {
  const safety = new CloneSafety(CLONE_SOCK, () => !existsSync(CLONESAFE_OFF), log);
  await safety.start();
  const channel = new CallChannel({
    port: CHANNEL_PORT,
    runId: RUN,
    branchId: BRANCH,
    log,
    onCloned: (info) => safety.onCloned(info),
  });
  await channel.start();

  const server = getLocal({ https: await loadCA(), http2: false });
  await server.forAnyRequest().thenCallback(async (req) => {
    // mockttp can't bind to loopback only, so refuse anything that isn't from inside this machine:
    // other machines must never use this proxy to speak for our branch.
    const from = req.remoteIpAddress ?? "";
    if (!(from === "127.0.0.1" || from === "::1" || from === "::ffff:127.0.0.1")) {
      log(`refused ${req.method} ${req.url} from ${from || "unknown"}`);
      return { statusCode: 403, body: "snapreacher: proxy is for this machine only" };
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || DROP.has(k.toLowerCase())) continue;
      headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
    }
    const request: HttpRequest = { method: req.method, url: req.url, headers, bodyB64: req.body.buffer.toString("base64") };

    const started = Date.now();
    const answer = await Promise.race([
      channel.call(request),
      new Promise<null>((r) => setTimeout(() => r(null), REQUEST_TIMEOUT_MS).unref()),
    ]);
    if (!answer) {
      log(`${req.method} ${req.url} → timed out after ${REQUEST_TIMEOUT_MS} ms`);
      return { statusCode: 504, body: "snapreacher: gateway did not answer in time" };
    }
    log(`${req.method} ${req.url} → ${answer.response.status} (${answer.source}, ${Date.now() - started} ms)`);
    return {
      statusCode: answer.response.status,
      headers: answer.response.headers,
      rawBody: Buffer.from(answer.response.bodyB64, "base64"),
    };
  });
  await server.start(PORT);
  log(`proxy on :${PORT} (loopback clients only), channel on 127.0.0.1:${CHANNEL_PORT}, run ${RUN}, branch ${BRANCH}`);

  // Expose the CA so the agent's runtime can trust it (NODE_EXTRA_CA_CERTS, SSL_CERT_FILE, REQUESTS_CA_BUNDLE).
  if (process.env.SNAPREACHER_PRINT_CA === "1") process.stdout.write(readFileSync(join(CA_DIR, "ca.pem")));
}

main().catch((e) => {
  log(String(e?.stack ?? e));
  process.exit(1);
});
