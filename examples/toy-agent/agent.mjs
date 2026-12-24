// A toy tool-using "agent" with no LLM and no dependencies. It makes a few
// outbound calls, keeps state in memory and on disk, and uses randomness, so
// recording, forking and clone safety all have something to show.
// The coding agent with a real LLM lives in examples/coding-agent (next).
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";

const task = JSON.parse(readFileSync(process.argv[2] ?? "/opt/snapreacher/task.json", "utf8"));
const runToken = randomUUID(); // must differ in every fork: clone safety shows whether it does
const log = (m) => {
  const line = `[agent ${runToken.slice(0, 8)}] ${m}`;
  console.log(line);
  appendFileSync("/opt/agent/trace.log", line + "\n");
};

const keys = [];
async function call(step, url, init = {}) {
  const t0 = Date.now();
  // A fresh idempotency key per call, as payment and job APIs ask for. Drawn after
  // the fork point, so sibling forks must not share it (docs/spec.md §6).
  const key = randomUUID();
  keys.push(key);
  const res = await fetch(url, { ...init, headers: { ...init.headers, "idempotency-key": key } });
  const text = await res.text();
  log(`step ${step}: ${init?.method ?? "GET"} ${url} → ${res.status} in ${Date.now() - t0} ms`);
  return { status: res.status, text };
}

log(`task: ${task.goal}`);
const memory = { notes: [] };

const a = await call(1, "https://httpbin.org/uuid");
memory.notes.push(JSON.parse(a.text).uuid);

const b = await call(2, "https://httpbin.org/anything", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer snapreacher-placeholder" },
  body: JSON.stringify({ goal: task.goal, plan: ["look up", "decide", "report"], token: runToken }),
});
memory.notes.push(`echoed ${JSON.parse(b.text).json?.plan?.length ?? 0} plan items`);

// The "tool" whose answer decides the outcome. Forking here with an edited response is the demo.
const c = await call(3, task.checkUrl ?? "https://httpbin.org/status/500");
const ok = c.status >= 200 && c.status < 300;
log(ok ? "check passed, finishing the task" : `check failed with ${c.status}, giving up`);

if (ok) await call(4, "https://httpbin.org/anything/report", { method: "POST", body: JSON.stringify(memory) });

const result = { ok, runToken, idempotencyKeys: keys, jitter: Math.random(), notes: memory.notes };
writeFileSync("/opt/agent/result.json", JSON.stringify(result, null, 2));
log(`done: ${ok ? "success" : "failure"}`);
