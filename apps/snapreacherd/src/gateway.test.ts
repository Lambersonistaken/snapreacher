// The call channel is built to be cut (docs/spec.md §5): a guest resends every pending call
// after any reconnect, and the gateway answers each (branch, seq) once. These tests run the
// real Gateway against the real guestd CallChannel over TCP (MockProvider's tunnel), with a
// local upstream that counts how often it is called, and cut the link at the bad moments.
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GatewayConfig, type HttpRequest } from "@snapreacher/core";
import { MockProvider } from "@snapreacher/virtax-adapter";
import { CallChannel } from "../../../guest/guestd/src/channel.js";
import { Gateway } from "./gateway.js";
import { Store } from "./store.js";

const UPSTREAM_DELAY_MS = 300;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, timeoutMs = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error("timed out");
    await sleep(10);
  }
}

interface Env {
  hits: Map<string, number>;
  url: (path: string) => string;
  store: Store;
  provider: MockProvider;
  gateway: Gateway;
  guest: (machineId: string, branchId: string) => Promise<CallChannel>;
  close: () => Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(): Promise<Env> {
  // upstream: answers with the path it was asked for, after a delay, and counts calls per path
  const hits = new Map<string, number>();
  const upstream: Server = createServer((req, res) => {
    hits.set(req.url!, (hits.get(req.url!) ?? 0) + 1);
    setTimeout(() => res.end(`answer for ${req.url}`), UPSTREAM_DELAY_MS);
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
  const port = (upstream.address() as { port: number }).port;

  const dir = mkdtempSync(join(tmpdir(), "snapreacher-gw-"));
  const store = new Store(dir);
  const provider = new MockProvider(5);
  const gateway = new Gateway(store, provider, GatewayConfig.parse({}), { channelPort: 0 });
  const channels: CallChannel[] = [];

  const env: Env = {
    hits,
    url: (path) => `http://127.0.0.1:${port}${path}`,
    store,
    provider,
    gateway,
    async guest(machineId, branchId) {
      const ch = new CallChannel({
        port: 0,
        runId: store.getBranch(branchId)!.run_id,
        branchId,
        onCloned: async (info) => ({
          generation: info.generation,
          clockSkewMs: 0,
          clockStepped: false,
          entropyInjected: false,
          subscribers: 0,
          acked: 0,
          ms: 0,
          enabled: false,
        }),
      });
      await ch.start();
      const guestPort = ((ch as unknown as { server: Server }).server.address() as { port: number }).port;
      provider.addMachine(machineId, `10.99.1.${channels.length + 1}`, { host: "127.0.0.1", port: guestPort });
      channels.push(ch);
      return ch;
    },
    async close() {
      for (const m of provider.machines.keys()) gateway.detach(m);
      for (const ch of channels) {
        const c = ch as unknown as { sock?: { destroy(): void }; server: Server };
        c.sock?.destroy();
        c.server.close();
      }
      upstream.close();
      await sleep(50);
      rmSync(dir, { recursive: true, force: true });
    },
  };
  cleanups.push(() => env.close());
  return env;
}

/** a branch owned by machineId, as the orchestrator makes one */
function branchOn(env: Env, machineId: string) {
  const runId = env.store.createRun({ agent: "test" });
  return env.store.createBranch({ runId, policy: { mode: "live" }, machineId });
}

const get = (url: string): HttpRequest => ({ method: "GET", url, headers: {}, bodyB64: "" });
const text = (r: { response: { bodyB64: string } }) => Buffer.from(r.response.bodyB64, "base64").toString();
/** drop the guest's end of the tunnel, as a broken connection would */
const cut = (ch: CallChannel) => (ch as unknown as { sock?: { destroy(): void } }).sock?.destroy();
const stepsOf = (env: Env, branchId: string) => env.store.effectiveSteps(branchId).filter((s) => s.branch_id === branchId);

describe("gateway: each call is answered exactly once", () => {
  it("joins a resend to the call already in flight when the link drops mid-call", async () => {
    const env = await setup();
    const br = branchOn(env, "m1");
    const ch = await env.guest("m1", br.id);
    env.gateway.attach("m1");

    const answer = ch.call(get(env.url("/a")));
    await until(() => env.hits.get("/a") === 1); // upstream is working on it
    cut(ch); // the guest reconnects and resends #1 while upstream is still busy

    expect(text(await answer)).toBe("answer for /a");
    await sleep(UPSTREAM_DELAY_MS);
    expect(env.hits.get("/a")).toBe(1);
    expect(stepsOf(env, br.id)).toHaveLength(1);
    expect(stepsOf(env, br.id)[0]!.status).toBe("done");
  });

  it("answers from the record when the answer was lost on a dead link", async () => {
    const env = await setup();
    const br = branchOn(env, "m1");
    const ch = await env.guest("m1", br.id);
    env.gateway.attach("m1");

    const answer = ch.call(get(env.url("/b")));
    await until(() => env.hits.get("/b") === 1);
    env.gateway.detach("m1"); // nobody to answer to: the answer is recorded, then dropped
    cut(ch);
    await until(() => env.store.getStep(br.id, 1)?.status === "done");
    await sleep(500); // the old tunnel loop has given up
    let answered = false;
    void answer.then(() => (answered = true));
    await sleep(100);
    expect(answered).toBe(false);

    env.gateway.attach("m1"); // back: the guest resends #1, the gateway serves the recorded answer
    expect(text(await answer)).toBe("answer for /b");
    expect(env.hits.get("/b")).toBe(1);
    expect(stepsOf(env, br.id)).toHaveLength(1);
  });

  it("keeps several calls apart through repeated drops", async () => {
    const env = await setup();
    const br = branchOn(env, "m1");
    const ch = await env.guest("m1", br.id);
    env.gateway.attach("m1");

    const paths = ["/c1", "/c2", "/c3", "/c4", "/c5"];
    const answers = paths.map((p) => ch.call(get(env.url(p))));
    for (let i = 0; i < 3; i++) {
      await sleep(80);
      cut(ch);
    }
    const got = await Promise.all(answers);
    expect(got.map(text)).toEqual(paths.map((p) => `answer for ${p}`)); // each answer reached its own call
    await sleep(UPSTREAM_DELAY_MS);
    for (const p of paths) expect(env.hits.get(p)).toBe(1);
    expect(stepsOf(env, br.id).map((s) => s.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it("tells a clone apart by the machine its tunnel reaches, and gives it its own branch", async () => {
    const env = await setup();
    const br = branchOn(env, "m1");
    const original = await env.guest("m1", br.id);
    env.gateway.attach("m1");
    expect(text(await original.call(get(env.url("/d"))))).toBe("answer for /d");

    // A fork of the Point taken at #1: same memory, so the same branch id and the same pending call,
    // but it is reached through a different machine.
    const clone = await env.guest("m2", br.id);
    const cloned = new Promise<{ branchId: string }>((r) => clone.once("cloned", r));
    const answer = clone.call(get(env.url("/d")));
    env.gateway.attach("m2");

    const info = await cloned;
    expect(info.branchId).not.toBe(br.id);
    expect(text(await answer)).toBe("answer for /d");
    const child = env.store.getBranch(info.branchId)!;
    expect(child.parent_branch_id).toBe(br.id);
    expect(child.machine_id).toBe("m2");
    expect(env.hits.get("/d")).toBe(2); // the clone's branch is live: it asked upstream itself
    expect(stepsOf(env, br.id)).toHaveLength(1); // the original's record is untouched
    expect(env.store.cloneEvents(info.branchId)).toHaveLength(1);
  });
});

describe("gateway: a restart whose agent retries the held call", () => {
  // A copy made from an old Point wakes with its clock moved on by the Point's age, so the agent's
  // HTTP client times out the held call at once and sends it again. The retry must get the answer
  // the restart asked for, not a live one.
  const body = (s: string) => Buffer.from(s).toString("base64");

  it("gives the retry the edited answer", async () => {
    const env = await setup();
    const parent = branchOn(env, "m0");
    const edited = { status: 200, headers: { "content-type": "text/plain" }, bodyB64: body("my answer") };
    const br = env.store.createBranch({
      runId: parent.run_id,
      parentBranchId: parent.id,
      forkSeq: 1,
      policy: { mode: "edited", parentBranchId: parent.id, edits: { "1": edited }, then: "live" },
      machineId: "m1",
    });
    const ch = await env.guest("m1", br.id);
    env.gateway.attach("m1");

    expect(text(await ch.call(get(env.url("/e"))))).toBe("my answer");
    const retry = await ch.call(get(env.url("/e"))); // the same request again, as #2
    expect(text(retry)).toBe("my answer");
    expect(retry.source).toBe("edited");
    expect(env.hits.get("/e")).toBeUndefined(); // upstream never asked
  });

  it("keeps serving recorded answers after the retry shifts the steps by one", async () => {
    const env = await setup();
    const parent = branchOn(env, "m1");
    const original = await env.guest("m1", parent.id);
    env.gateway.attach("m1");
    for (const p of ["/r1", "/r2", "/r3"]) await original.call(get(env.url(p)));
    expect([...env.hits.values()]).toEqual([1, 1, 1]);

    // "Same answer" restart from step 1: the copy asks #1, retries it as #2, then goes on with /r2, /r3
    const child = env.store.createBranch({
      runId: parent.run_id,
      parentBranchId: parent.id,
      forkSeq: 1,
      policy: { mode: "recorded", parentBranchId: parent.id },
      machineId: "m2",
    });
    const copy = await env.guest("m2", child.id);
    env.gateway.attach("m2");
    const got = [];
    for (const p of ["/r1", "/r1", "/r2", "/r3"]) got.push(await copy.call(get(env.url(p))));
    expect(got.map(text)).toEqual(["answer for /r1", "answer for /r1", "answer for /r2", "answer for /r3"]);
    expect(got.map((g) => g.source)).toEqual(["recorded", "recorded", "recorded", "recorded"]);
    expect([...env.hits.values()]).toEqual([1, 1, 1]); // nothing went live
    expect(stepsOf(env, child.id).every((s) => s.diverged === 0)).toBe(true);
  });
});
