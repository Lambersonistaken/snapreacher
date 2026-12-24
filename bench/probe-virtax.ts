// Runs INSIDE L2. Checks the Virtax adapter end to end and answers:
// which host address can a machine reach the gateway on, and does Node in node:22-slim honour HTTPS_PROXY?
import { createServer } from "node:net";
import { VirtaxProvider } from "@snapreacher/virtax-adapter";

const PORT = 7799;
const candidates = (process.env.CANDIDATES ?? "10.0.2.15,10.255.255.249,10.255.255.250,10.255.255.251").split(",");
const srv = createServer((s) => s.end("snapreacher-probe-ok\n")).listen(PORT, "0.0.0.0");

const t = (label: string, t0: number) => console.log(`  ⏱ ${label}: ${Math.round(performance.now() - t0)} ms`);
const p = await VirtaxProvider.connect();
let t0 = performance.now();
const m = await p.createOciMachine({
  name: `probe-${Date.now()}`,
  image: "docker.io/library/node:22-slim",
  command: ["sh", "-c", "while true; do sleep 3600; done"],
  memoryMiB: 1024,
});
t(`createOciMachine ${m.id}`, t0);
console.log("  address:", await p.machineAddress(m.id), "→ by address:", await p.machineIdForAddress(await p.machineAddress(m.id)));
console.log("  node:", (await p.exec(m.id, ["node", "-v"])).stdout.trim());
const proxyEnv = await p.exec(m.id, ["node", "-e", "console.log(typeof process.features, process.env.NODE_USE_ENV_PROXY ?? 'unset')"], { env: { NODE_USE_ENV_PROXY: "1" } });
console.log("  NODE_USE_ENV_PROXY seen by node:", proxyEnv.stdout.trim());
for (const host of candidates) {
  const r = await p.exec(m.id, ["node", "-e", `const s=require("net").connect(${PORT},"${host}",()=>{});s.setTimeout(2000,()=>{console.log("timeout");process.exit()});s.on("data",d=>{console.log(String(d).trim());process.exit()});s.on("error",e=>{console.log(e.code);process.exit()})`]);
  console.log(`  reach ${host}:${PORT} →`, r.stdout.trim() || r.stderr.trim());
}
await p.writeFile(m.id, "/tmp/hello.txt", "written by snapreacher\n");
console.log("  fs.write + exec cat:", (await p.exec(m.id, ["cat", "/tmp/hello.txt"])).stdout.trim());
t0 = performance.now();
const { pointId } = await p.capturePoint(m.id);
t("capturePoint", t0);
t0 = performance.now();
await p.waitPointReady(pointId, 30_000);
t("waitPointReady", t0);
t0 = performance.now();
const f = await p.forkFromPoint(pointId, { name: `${m.name}-fork` });
t(`forkFromPoint ${f.id}`, t0);
console.log("  fork address:", await p.machineAddress(f.id), "| original:", await p.machineAddress(m.id));
console.log("  fork sees file:", (await p.exec(f.id, ["cat", "/tmp/hello.txt"])).stdout.trim());
for (const id of [f.id, m.id]) await p.deleteMachine(id);
await p.deletePoint(pointId);
console.log("  cleaned up");
srv.close();
