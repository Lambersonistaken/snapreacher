import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GatewayConfig } from "@snapreacher/core";
import { injectSecrets } from "./http.js";

const cfg = GatewayConfig.parse(JSON.parse(readFileSync(new URL("../../../config/snapreacher.json", import.meta.url), "utf8")));
/** what the guest sends in place of the key (config/snapreacher.json) */
const PH = "snapreacher-placeholder";
const req = (url: string, headers: Record<string, string>) => ({ method: "POST", url, headers, bodyB64: "" });

describe("secret injection", () => {
  it("swaps the placeholder for the real key on api.anthropic.com only", () => {
    process.env.ANTHROPIC_API_KEY = "test-value-not-a-key";
    const warn = (m: string) => {
      throw new Error(m);
    };
    const bearer = { authorization: `Bearer ${PH}` };
    expect(injectSecrets(cfg, req("https://api.anthropic.com/v1/messages", bearer), warn).authorization).toBe("Bearer test-value-not-a-key");
    expect(injectSecrets(cfg, req("https://api.anthropic.com/v1/messages", { "x-api-key": PH }), warn)["x-api-key"]).toBe("test-value-not-a-key");
    // any other host keeps the placeholder: the guest can't exfiltrate the key by pointing elsewhere
    expect(injectSecrets(cfg, req("https://evil.example.com/v1/messages", bearer), warn).authorization).toBe(`Bearer ${PH}`);
    delete process.env.ANTHROPIC_API_KEY;
  });
  it("keeps each provider's key on its own host", () => {
    process.env.ANTHROPIC_API_KEY = "anthropic-test-value";
    process.env.OPENAI_API_KEY = "openai-test-value";
    const bearer = { authorization: `Bearer ${PH}` };
    const warn = (m: string) => {
      throw new Error(m);
    };
    expect(injectSecrets(cfg, req("https://api.openai.com/v1/chat/completions", bearer), warn).authorization).toBe("Bearer openai-test-value");
    expect(injectSecrets(cfg, req("https://api.anthropic.com/v1/messages", bearer), warn).authorization).toBe("Bearer anthropic-test-value");
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
  });
});
