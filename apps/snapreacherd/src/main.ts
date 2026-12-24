// snapreacherd: the host process (docs/spec.md §4).
import { readFileSync } from "node:fs";
import { GatewayConfig } from "@snapreacher/core";
import { MockProvider, type ComputeProvider } from "@snapreacher/virtax-adapter";
import { Gateway } from "./gateway.js";
import { Store } from "./store.js";

const DATA = process.env.SNAPREACHER_DATA ?? "./data";
const PORT = Number(process.env.SNAPREACHER_GATEWAY_PORT ?? 7700);
const PROVIDER = process.env.SNAPREACHER_PROVIDER ?? "mock";

// Config holds rules only, never secret values: those stay in the host env (see SecretRule.env).
const cfg = GatewayConfig.parse(process.env.SNAPREACHER_CONFIG ? JSON.parse(readFileSync(process.env.SNAPREACHER_CONFIG, "utf8")) : {});

let provider: ComputeProvider;
let autoRegister: ((address: string) => string | undefined) | undefined;
if (PROVIDER === "mock") {
  const mock = new MockProvider(Number(process.env.SNAPREACHER_MOCK_CAPTURE_MS ?? 15));
  provider = mock;
  autoRegister = (address) => {
    const id = `dev-${address}`;
    mock.addMachine(id, address);
    return id;
  };
} else {
  throw new Error(`provider ${PROVIDER} is not implemented yet (virtax adapter: M1 next step)`);
}

const store = new Store(DATA);
const gateway = new Gateway(store, provider, cfg, { port: PORT, autoRegister });
await gateway.start();
console.error(`[snapreacherd] provider=${PROVIDER} data=${DATA} checkpoint=${cfg.checkpoint}`);
