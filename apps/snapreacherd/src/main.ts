// snapreacherd: the host process (docs/spec.md §4).
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

// Secret values: the host env, plus a KEY=value file that only this user can read. Only names are ever logged.
const SECRETS_FILE = process.env.SNAPREACHER_SECRETS_FILE ?? join(homedir(), ".snapreacher", "secrets.env");
if (existsSync(SECRETS_FILE)) {
  if (statSync(SECRETS_FILE).mode & 0o077) {
    console.error(`[snapreacherd] ${SECRETS_FILE} is readable by other users; run: chmod 600 ${SECRETS_FILE}`);
    process.exit(1);
  }
  const names = [...readFileSync(SECRETS_FILE, "utf8").matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map((m) => m[1]);
  process.loadEnvFile(SECRETS_FILE);
  console.error(`[snapreacherd] secrets loaded from ${SECRETS_FILE}: ${names.join(", ") || "(none)"}`);
}

// Config holds rules only, never secret values (see SecretRule.env). Default: config/snapreacher.json.
const CONFIG = process.env.SNAPREACHER_CONFIG ?? (existsSync(`${REPO}config/snapreacher.json`) ? `${REPO}config/snapreacher.json` : undefined);
const cfg = GatewayConfig.parse(CONFIG ? JSON.parse(readFileSync(CONFIG, "utf8")) : {});
for (const env of new Set(cfg.secrets.map((r) => r.env))) {
  const hosts = [...new Set(cfg.secrets.filter((r) => r.env === env).map((r) => r.host))].join(", ");
  if (!process.env[env]) console.error(`[snapreacherd] ${env} is not set: calls to ${hosts} go out with the placeholder`);
}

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
