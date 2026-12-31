// Local control API (127.0.0.1 only): the CLI and the UI talk to this.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { z } from "zod";
import { BranchPolicy, type HttpRequest, type HttpResponse } from "@snapreacher/core";
import { diffBranches } from "./diff.js";
import { plainBody } from "./http.js";
import { summarize, type StepSummary } from "./summary.js";
import type { Orchestrator } from "./orchestrator.js";
import type { Store } from "./store.js";

const Template = z.object({ agent: z.string().optional(), image: z.string().optional() });
const Run = z.object({ templateId: z.string(), task: z.record(z.unknown()).default({}), cloneSafe: z.boolean().optional() });
const Replay = z.object({ branchId: z.string() });
const Again = z.object({ runId: z.string() });
const Fork = z.object({ branchId: z.string(), seq: z.number().int().positive(), policy: BranchPolicy.optional(), count: z.number().int().min(1).max(16).optional() });

// Artifacts never change (content addressed), so a summary is worked out once per request/answer pair.
const summaries = new Map<string, StepSummary>();
function summaryOf(store: Store, reqSha: string, resSha: string | null): StepSummary {
  const key = `${reqSha}:${resSha ?? ""}`;
  let s = summaries.get(key);
  if (!s) {
    try {
      s = summarize(store.getArtifact<HttpRequest>(reqSha), resSha ? store.getArtifact<HttpResponse>(resSha) : null);
    } catch {
      s = { ask: null, answer: null };
    }
    if (resSha) summaries.set(key, s); // a pending step's summary changes once its answer lands
  }
  return s;
}

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); // polled every few seconds: never from a cache
  res.end(JSON.stringify(value, null, 2));
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };

/** The built UI (apps/web/dist), for any GET the API does not answer. Hash routing, so "/" is the only page. */
function serveStatic(res: ServerResponse, webDir: string, pathname: string): boolean {
  const rel = normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.[/\\])+/, "");
  const file = join(webDir, rel);
  if (!file.startsWith(webDir) || !existsSync(file) || !statSync(file).isFile()) return false;
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'" });
  res.end(readFileSync(file));
  return true;
}

export function startApi(store: Store, orch: Orchestrator, port: number, webDir?: string): void {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean);
    try {
      if (req.method === "POST" && url.pathname === "/templates") return send(res, 201, await orch.buildTemplate(Template.parse(await body(req))));
      if (req.method === "POST" && url.pathname === "/runs") return send(res, 201, await orch.startRun(Run.parse(await body(req))));
      if (req.method === "POST" && url.pathname === "/runs/again") {
        // a fresh run of the same agent, task and template as an earlier one
        const { runId } = Again.parse(await body(req));
        const prev = store.getRun(runId);
        if (!prev) return send(res, 404, { error: `no run ${runId}` });
        const tpl = prev.template_point_id ? store.templateByPoint(prev.template_point_id) : undefined;
        if (!tpl) return send(res, 409, { error: "the template this run started from is gone; build a new one with bench/coding-agent.sh" });
        let task: Record<string, unknown> = {};
        try {
          task = JSON.parse(prev.task ?? "{}") as Record<string, unknown>;
        } catch {
          /* empty task */
        }
        return send(res, 201, await orch.startRun({ templateId: tpl.id, task, cloneSafe: !!prev.clone_safe }));
      }
      if (req.method === "POST" && url.pathname === "/replays") return send(res, 201, await orch.replay(Replay.parse(await body(req))));
      if (req.method === "GET" && url.pathname === "/diff") {
        const a = url.searchParams.get("a");
        const b = url.searchParams.get("b");
        if (!a || !b) return send(res, 400, { error: "a and b are branch ids" });
        return send(res, 200, diffBranches(store, a, b));
      }
      if (req.method === "POST" && url.pathname === "/forks") {
        const f = Fork.parse(await body(req));
        // count > 1: several restarts of the same step at once ({ branches, wallMs }); else one ({ branchId, ... })
        return send(res, 201, f.count && f.count > 1 ? await orch.forkMany({ ...f, count: f.count }) : await orch.fork(f));
      }
      if (req.method === "GET" && url.pathname === "/runs") return send(res, 200, store.listRuns());
      if (req.method === "GET" && parts[0] === "runs" && parts[2] === "branches") return send(res, 200, store.branchesOf(parts[1]!));
      if (req.method === "GET" && parts[0] === "branches" && parts[2] === "steps") {
        const steps = store.effectiveSteps(parts[1]!).map((s) => {
          const res = s.response_artifact ? store.getArtifact<HttpResponse>(s.response_artifact) : null;
          return { ...s, response_status: res?.status ?? null, summary: summaryOf(store, s.request_artifact, s.response_artifact) };
        });
        return send(res, 200, steps);
      }
      if (req.method === "GET" && parts[0] === "branches" && parts[2] === "clones") return send(res, 200, store.cloneEvents(parts[1]!));
      if (req.method === "GET" && parts[0] === "artifacts" && parts[1]) {
        const art = store.getArtifact<Record<string, unknown>>(parts[1]);
        // ?plain=1: the body with its content-encoding undone, for display
        if (url.searchParams.get("plain") === "1" && typeof art.bodyB64 === "string" && art.headers && typeof art.headers === "object") {
          const m = art as unknown as HttpResponse;
          const { "content-encoding": _enc, ...headers } = m.headers;
          return send(res, 200, { ...art, headers, bodyB64: plainBody(m).toString("base64") });
        }
        return send(res, 200, art);
      }
      if (req.method === "GET" && parts[0] === "machines" && parts[2] === "file") {
        return send(res, 200, { path: url.searchParams.get("path"), content: await orch.readFile(parts[1]!, url.searchParams.get("path") ?? "") });
      }
      if (req.method === "DELETE" && parts[0] === "machines" && parts[1] && parts.length === 2) {
        await orch.deleteMachine(parts[1]);
        return send(res, 200, { deleted: parts[1] });
      }
      if (req.method === "GET" && webDir && serveStatic(res, webDir, url.pathname)) return;
      send(res, 404, { error: "not found" });
    } catch (e) {
      send(res, e instanceof z.ZodError ? 400 : 500, { error: (e as Error).message });
    }
  });
  // the UI polls through SSH tunnels: keep its connections open well past the poll interval, so a request never meets a connection the server is closing
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  server.listen(port, "127.0.0.1", () => console.error(`[api] http://127.0.0.1:${port}`));
}
