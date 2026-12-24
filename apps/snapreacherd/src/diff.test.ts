import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bodyPaths, diffBranches } from "./diff.js";
import { Store } from "./store.js";

const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64");
let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function step(store: Store, branch: string, seq: number, url: string, reqBody: unknown, status: number, resBody: unknown, source = "live") {
  const s = store.insertStep({
    branch_id: branch, seq, kind: "tool", method: "POST", url, req_hash: `h${seq}`,
    request_artifact: store.putArtifact({ method: "POST", url, headers: { "idempotency-key": `${branch}-${seq}` }, bodyB64: b64(reqBody) }),
  });
  store.updateStep(s.id, { status: "done", response_source: source as never, response_artifact: store.putArtifact({ status, headers: {}, bodyB64: b64(resBody) }) });
}

describe("diffBranches", () => {
  it("shares inherited steps and finds the first divergence", () => {
    dir = mkdtempSync(join(tmpdir(), "sr-diff-"));
    const store = new Store(dir);
    const run = store.createRun({ agent: "t" });
    const a = store.createBranch({ runId: run, policy: { mode: "live" } });
    step(store, a.id, 1, "https://x/1", { q: 1 }, 200, { ok: 1 });
    step(store, a.id, 2, "https://x/2", { q: 2 }, 200, { ok: 2 });
    step(store, a.id, 3, "https://x/3", { q: 3 }, 500, { error: "boom" });
    const b = store.createBranch({ runId: run, parentBranchId: a.id, forkSeq: 3, policy: { mode: "recorded", parentBranchId: a.id } });
    step(store, b.id, 3, "https://x/3", { q: 3 }, 200, { status: "ok" }, "edited");
    step(store, b.id, 4, "https://x/4", { report: true }, 200, {});

    expect(store.effectiveSteps(b.id).map((s) => [s.seq, s.inherited_from])).toEqual([[1, a.id], [2, a.id], [3, null], [4, null]]);
    const d = diffBranches(store, a.id, b.id);
    expect(d.firstDivergence).toBe(3);
    expect(d.rows.map((r) => r.verdict)).toEqual(["same", "same", "response", "only-b"]);
    expect(d.rows[2]!.responsePaths).toEqual(["status", "body.error", "body.status"]);
    expect(d.rows[2]!.headerPaths).toEqual(["headers.idempotency-key"]); // reported, but not a divergence
  });

  it("compares JSON bodies by path and other bodies as a whole", () => {
    dir = mkdtempSync(join(tmpdir(), "sr-diff-"));
    expect(bodyPaths(Buffer.from('{"a":1,"b":[1,2]}'), Buffer.from('{"b":[1,3],"a":1}'))).toEqual(["body.b[1]"]);
    expect(bodyPaths(Buffer.from("x"), Buffer.from("y"))).toEqual(["body"]);
    expect(bodyPaths(Buffer.from("same"), Buffer.from("same"))).toEqual([]);
  });
});
