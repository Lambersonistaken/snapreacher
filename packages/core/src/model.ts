import { z } from "zod";
import { HttpResponse } from "./frames.js";

/** How the gateway answers a branch's calls (docs/spec.md §6). */
export const BranchPolicy = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("live") }),
  z.object({
    mode: z.literal("recorded"),
    /** serve the parent's recorded responses while requests match; go live at the first mismatch */
    parentBranchId: z.string(),
  }),
  z.object({
    mode: z.literal("edited"),
    parentBranchId: z.string(),
    /** responses to serve in place of the parent's, by seq */
    edits: z.record(z.string(), HttpResponse),
    /** what to do after the edited steps */
    then: z.enum(["live", "recorded"]).default("live"),
  }),
]);
export type BranchPolicy = z.infer<typeof BranchPolicy>;

export type StepKind = "llm" | "tool" | "http";
export type ResponseSource = "recorded" | "live" | "edited";

/** A header whose real value is injected by the gateway on the way out. The guest only ever holds the placeholder. */
export const SecretRule = z.object({
  /** exact host, or *.example.com */
  host: z.string(),
  header: z.string(),
  /** host env var holding the real value */
  env: z.string(),
  /** what the guest sends in place of the value */
  placeholder: z.string().default("snapreacher-placeholder"),
});
export type SecretRule = z.infer<typeof SecretRule>;

export const GatewayConfig = z.object({
  /** host patterns classified as LLM calls; everything else is a tool/http call */
  llmHosts: z.array(z.string()).default(["api.anthropic.com", "api.openai.com", "generativelanguage.googleapis.com"]),
  secrets: z.array(SecretRule).default([]),
  /** headers never stored in cleartext (case-insensitive) */
  redactHeaders: z
    .array(z.string())
    .default(["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "api-key", "x-goog-api-key"]),
  /** checkpoint policy (docs/spec.md §5) */
  checkpoint: z.enum(["every", "llm-only", "off"]).default("every"),
});
export type GatewayConfig = z.infer<typeof GatewayConfig>;

export function hostMatches(pattern: string, host: string): boolean {
  if (pattern.startsWith("*.")) return host.endsWith(pattern.slice(1));
  return host === pattern;
}
