// snapreacherd: the host process (docs/spec.md §4).
import { readFileSync } from "node:fs";
import { GatewayConfig } from "@snapreacher/core";
import { MockProvider, VirtaxProvider, type ComputeProvider } from "@snapreacher/virtax-adapter";
import { fileURLToPath } from "node:url";
import { startApi } from "./api.js";
import { Gateway } from "./gateway.js";
import { Orchestrator } from "./orchestrator.js";
import { Store } from "./store.js";

const DATA = process.env.SNAPREACHER_DATA ?? "./data";
const CHANNEL_PORT = Number(process.env.SNAPREACHER_CHANNEL_PORT ?? 7701);
const PROVIDER = process.env.SNAPREACHER_PROVIDER ?? "mock";
const API_PORT = Number(process.env.SNAPREACHER_API_PORT ?? 7780);
const REPO = fileURLToPath(new URL("../../../", import.meta.url));

// Config holds rules only, never secret values: those stay in the host env (see SecretRule.env).
const cfg = GatewayConfig.parse(process.env.SNAPREACHER_CONFIG ? JSON.parse(readFileSync(process.env.SNAPREACHER_CONFIG, "utf8")) : {});

let provider: ComputeProvider;
if (PROVIDER === "mock") {
  const mock = new MockProvider(Number(process.env.SNAPREACHER_MOCK_CAPTURE_MS ?? 15));
  provider = mock;
  // dev: SNAPREACHER_DEV_GUESTS="dev-1=127.0.0.1:7701,dev-2=127.0.0.1:7702": local guestds, one per fake machine
  for (const entry of (process.env.SNAPREACHER_DEV_GUESTS ?? "").split(",").filter(Boolean)) {
    const [id, target] = entry.split("=");
    const [host, port] = target!.split(":");
    mock.addMachine(id!, host!, { host: host!, port: Number(port) });
  }
} else if (PROVIDER === "virtax") {
  provider = await VirtaxProvider.connect(); // VIRTAX_API / VIRTAX_API_KEY from the host env
} else {
  throw new Error(`unknown provider ${PROVIDER}`);
}

const store = new Store(DATA);
const gateway = new Gateway(store, provider, cfg, { channelPort: CHANNEL_PORT });
for (const id of (process.env.SNAPREACHER_ATTACH ?? "").split(",").filter(Boolean)) gateway.attach(id);
if (PROVIDER === "mock") for (const entry of (process.env.SNAPREACHER_DEV_GUESTS ?? "").split(",").filter(Boolean)) gateway.attach(entry.split("=")[0]!);
console.error(`[snapreacherd] provider=${PROVIDER} data=${DATA} checkpoint=${cfg.checkpoint}`);
startApi(store, new Orchestrator(store, provider, gateway, { repoRoot: REPO, dataDir: DATA }), API_PORT, `${REPO}apps/web/dist`);
