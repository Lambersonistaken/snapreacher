// Free the Virtax pool: remove the machines and Points of every run except the ones you keep.
// Snapreacher takes a Point at every step and never deletes one, so the pool fills up over many
// runs. Once it is full, a new copy blocks on its first disk write and never finishes.
//
//   KEEP_RUNS=run_a,run_b node infra/boxd/prune.mjs          # dry run: prints what would go
//   KEEP_RUNS=run_a,run_b APPLY=1 node infra/boxd/prune.mjs  # removes it
//
// Run it on the Virtax host from ~/snapreacher (it uses better-sqlite3 from there), with vx,
// VIRTAX_API and VIRTAX_API_KEY in the env. Kept: the kept runs' branches (except SKIP_BRANCHES),
// their machines and Points, and the template they started from. Snapreacher's records are not touched.
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
const db = new Database(`${process.env.SNAPREACHER_DATA ?? `${process.env.HOME}/snapreacher-data`}/snapreacher.sqlite`, { readonly: true });
const keepRuns = (process.env.KEEP_RUNS ?? "").split(",").filter(Boolean);
if (!keepRuns.length) throw new Error("set KEEP_RUNS to the runs to keep, comma-separated");
const stuck = new Set((process.env.SKIP_BRANCHES ?? "").split(",").filter(Boolean));
const branches = db.prepare(`SELECT id, machine_id, run_id FROM branches WHERE run_id IN (${keepRuns.map(() => "?").join(",")})`).all(...keepRuns).filter((b) => !stuck.has(b.id));
const keepBranch = new Set(branches.map((b) => b.id));
const keepPoints = new Set(db.prepare("SELECT branch_id, provider_point_id FROM points").all().filter((p) => keepBranch.has(p.branch_id)).map((p) => p.provider_point_id));
const keepMachines = new Set(branches.map((b) => b.machine_id).filter(Boolean));
const tplPointIds = db.prepare(`SELECT template_point_id FROM runs WHERE id IN (${keepRuns.map(() => "?").join(",")})`).all(...keepRuns).map((r) => r.template_point_id);
for (const t of db.prepare("SELECT * FROM templates").all()) {
  const p = db.prepare("SELECT provider_point_id FROM points WHERE id = ? OR provider_point_id = ?").get(t.point_id, t.point_id);
  const keep = tplPointIds.includes(t.point_id) || (p && tplPointIds.includes(p.provider_point_id));
  if (keep) {
    keepPoints.add(p?.provider_point_id ?? t.point_id);
    const b = db.prepare("SELECT machine_id FROM branches WHERE id = ?").get(t.branch_id);
    if (b?.machine_id) keepMachines.add(b.machine_id);
  }
  console.log(`template ${t.id} point ${t.point_id} ${keep ? "KEEP" : "drop"}`);
}
const vx = (...a) => JSON.parse(execFileSync("vx", [...a, "--json"], { encoding: "utf8", timeout: 30000 }));
const asList = (j, k) => (Array.isArray(j) ? j : j[k] ?? []);
const machines = asList(vx("machine", "list"), "machines");
const points = asList(vx("point", "list"), "points");
const dropM = machines.filter((m) => !keepMachines.has(m.id));
const dropP = points.filter((p) => !keepPoints.has(p.id));
console.log(`machines: ${machines.length}, keep ${machines.length - dropM.length}, drop ${dropM.length}`);
console.log(`points: ${points.length}, keep ${points.length - dropP.length}, drop ${dropP.length}`);
console.log("kept machines:", machines.filter((m) => keepMachines.has(m.id)).map((m) => m.name).join(", "));
if (process.env.APPLY !== "1") process.exit(0);
for (const p of dropP) {
  try { execFileSync("vx", ["point", "remove", p.id], { timeout: 60000, stdio: "ignore" }); } catch { console.log(`could not remove point ${p.id}`); }
}
console.log("points removed");
for (const m of dropM) {
  try { execFileSync("vx", ["machine", "stop", m.id, "--force", "--wait"], { timeout: 60000, stdio: "ignore" }); } catch {}
  try { execFileSync("vx", ["machine", "remove", m.id, "--disks", "all"], { timeout: 60000, stdio: "ignore" }); console.log(`removed ${m.name}`); } catch (e) { console.log(`could not remove ${m.name}`); }
}
console.log(JSON.stringify(vx("cluster", "totals")));
