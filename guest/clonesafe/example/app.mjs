// A small long-running program, run twice by demo.sh: once as it is ("stock") and once
// with node.cjs preloaded ("clonesafe"). It warms up its random sources and caches a
// session id, as a real service would, then waits for /tmp/go and reports what it draws.
import { existsSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";

const mode = process.argv[2] ?? "stock";
Math.random();
randomUUID();
randomBytes(8);
let sessionId = randomUUID(); // cached by the program: only a clone notice can renew it

// With node.cjs loaded, clonesafed's notice arrives here, before the clone goes on.
process.on("snapreacher:cloned", () => {
  sessionId = randomUUID();
});

writeFileSync(`/tmp/ready-${mode}`, "1");
const t = setInterval(() => {
  if (!existsSync("/tmp/go")) return;
  clearInterval(t);
  writeFileSync(
    `/tmp/out-${mode}`,
    JSON.stringify({
      "Math.random()": Math.random(),
      "crypto.randomUUID()": randomUUID(),
      "crypto.randomBytes(8)": randomBytes(8).toString("hex"),
      "cached session id": sessionId,
    }),
  );
}, 20);
setInterval(() => {}, 1 << 30);
