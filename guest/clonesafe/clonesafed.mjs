#!/usr/bin/env node
// clonesafed: clone notices for machines that are forked with their memory, without Snapreacher.
//
//   node clonesafed.mjs serve            inside the machine, before you capture a Point
//   node clonesafed.mjs notify           inside each clone, right after it starts
//
// `serve` keeps a list of the processes that loaded node.cjs or sitecustomize.py (they
// connect to its socket). `notify` tells them "you are a clone now": each one runs its
// hooks and answers, and notify prints how many did. Under Snapreacher, guestd does the
// same thing on the same socket, so don't run both.
//
// The preloads do the important part on their own: every random draw reads the kernel,
// which Virtax reseeds on clone (vmgenid). The notice is for what the program caches
// itself (a session id, a temp dir, a Random() it seeded from time) and for unseeded
// random.Random() objects in Python.
//
// Options (both commands): --sock PATH (default $SNAPREACHER_CLONE_SOCK or /run/snapreacher/clone.sock)
// notify only: --timeout MS (default 1000), --entropy BASE64 (mixed into /dev/urandom, e.g. bytes from the host),
//              --host-time MS (steps the clock when it is off by more than 250 ms; needs root)
// No dependencies, Node 18 or later.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const SOCK = opt("sock", process.env.SNAPREACHER_CLONE_SOCK || "/run/snapreacher/clone.sock");
const GEN_FILE = "/run/snapreacher/generation";
const STEP_THRESHOLD_MS = 250;

/** Newline-delimited JSON over a socket. */
function lines(sock, onMsg) {
  let buf = "";
  sock.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        onMsg(JSON.parse(line));
      } catch {
        /* not JSON: ignore */
      }
    }
  });
}

function serve() {
  const subs = new Set();
  let generation = 0;
  try {
    generation = Number(readFileSync(GEN_FILE, "utf8")) || 0;
  } catch {
    /* first start */
  }

  /** Tell every subscriber, resolve with how many answered in time. */
  function broadcast(gen, timeoutMs) {
    const msg = JSON.stringify({ t: "cloned", generation: gen }) + "\n";
    return Promise.all(
      [...subs].map(
        (sub) =>
          new Promise((resolve) => {
            const timer = setTimeout(() => {
              sub.waiting = undefined;
              resolve({ pid: sub.pid, runtime: sub.runtime, acked: false });
            }, timeoutMs);
            sub.waiting = (g) => {
              if (g !== gen) return;
              clearTimeout(timer);
              sub.waiting = undefined;
              resolve({ pid: sub.pid, runtime: sub.runtime, acked: true });
            };
            sub.sock.write(msg);
          }),
      ),
    );
  }

  async function onNotify(sock, m) {
    const t0 = performance.now();
    const report = { t: "notified", generation: ++generation, entropyMixed: false, clockSkewMs: null, clockStepped: false };
    if (m.entropyB64) {
      try {
        writeFileSync("/dev/urandom", Buffer.from(m.entropyB64, "base64"));
        report.entropyMixed = true;
      } catch (e) {
        report.entropyError = e.message;
      }
    }
    if (typeof m.hostTimeMs === "number") {
      report.clockSkewMs = Math.round(Date.now() - m.hostTimeMs);
      if (Math.abs(report.clockSkewMs) > STEP_THRESHOLD_MS) {
        try {
          execFileSync("date", ["-u", "-s", `@${((m.hostTimeMs + (performance.now() - t0)) / 1000).toFixed(3)}`], { stdio: "ignore" });
          report.clockStepped = true;
        } catch (e) {
          report.clockError = e.message;
        }
      }
    }
    const answers = await broadcast(generation, m.timeoutMs ?? 1000);
    try {
      mkdirSync(dirname(GEN_FILE), { recursive: true });
      writeFileSync(GEN_FILE, `${generation}\n`);
    } catch {
      /* best effort */
    }
    report.subscribers = answers.length;
    report.acked = answers.filter((a) => a.acked).length;
    report.processes = answers;
    report.ms = Math.round(performance.now() - t0);
    sock.end(JSON.stringify(report) + "\n");
  }

  mkdirSync(dirname(SOCK), { recursive: true });
  if (existsSync(SOCK)) rmSync(SOCK);
  createServer((sock) => {
    const sub = { sock, pid: 0, runtime: "?", waiting: undefined };
    lines(sock, (m) => {
      if (m.t === "sub") {
        sub.pid = m.pid ?? 0;
        sub.runtime = m.runtime ?? "?";
        subs.add(sub);
      } else if (m.t === "ack") sub.waiting?.(m.generation);
      else if (m.t === "notify") onNotify(sock, m);
    });
    const gone = () => {
      subs.delete(sub);
      sub.waiting?.(-1);
    };
    sock.on("close", gone);
    sock.on("error", gone);
  }).listen(SOCK, () => console.error(`clonesafed: listening on ${SOCK}`));
}

function notify() {
  const hostTime = opt("host-time");
  const msg = {
    t: "notify",
    timeoutMs: Number(opt("timeout", "1000")),
    entropyB64: opt("entropy"),
    hostTimeMs: hostTime === undefined ? undefined : Number(hostTime),
  };
  const sock = connect(SOCK);
  sock.on("connect", () => sock.write(JSON.stringify(msg) + "\n"));
  lines(sock, (m) => {
    if (m.t !== "notified") return;
    console.log(JSON.stringify(m));
    process.exit(m.acked === m.subscribers ? 0 : 2);
  });
  sock.on("error", (e) => {
    console.error(`clonesafed notify: ${SOCK}: ${e.message} (is \`clonesafed serve\` running?)`);
    process.exit(1);
  });
}

if (cmd === "serve") serve();
else if (cmd === "notify") notify();
else {
  console.error("usage: clonesafed.mjs serve | notify [--sock PATH] [--timeout MS] [--entropy BASE64] [--host-time MS]");
  process.exit(64);
}
