// Clone-safety probe (Node). bench/clone-safety.sh forks it at call 1 and
// compares what sibling forks draw after the fork. See docs/spec.md §6.
import crypto, { randomUUID } from "node:crypto";
import { openSync, readSync, writeFileSync } from "node:fs";

const urandom = () => { const b = Buffer.alloc(8); readSync(openSync("/dev/urandom", "r"), b); return b.toString("hex"); };
const pubkey = () => crypto.generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-8).toString("hex");

// warm every source up, as a long-running agent would have
Math.random(); randomUUID(); crypto.randomBytes(8); crypto.randomInt(1e9); crypto.getRandomValues(new Uint8Array(8)); pubkey();
const beforeFork = randomUUID();

// call 1: the fork point. Every fork wakes up blocked right here.
await (await fetch("https://httpbin.org/uuid")).text();
const wallMs = Date.now();

writeFileSync("/opt/agent/result.json", JSON.stringify({
  runtime: `node ${process.version}`,
  cloneSafe: Boolean(globalThis.__snapreacherCloneSafe),
  wallMs,
  drawn: {
    "Math.random()": Math.random(),
    "crypto.randomUUID()": randomUUID(),
    "crypto.randomBytes(8)": crypto.randomBytes(8).toString("hex"),
    "crypto.randomInt(1e9)": crypto.randomInt(1e9),
    "crypto.getRandomValues()": Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex"),
    "generateKeyPair (OpenSSL)": pubkey(),
    "/dev/urandom [control]": urandom(),
  },
  expectSame: { "UUID drawn before the fork": beforeFork },
}));
