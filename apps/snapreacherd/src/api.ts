// Local control API (127.0.0.1 only): the CLI and the UI talk to this.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { BranchPolicy, type HttpResponse } from "@snapreacher/core";
import type { Orchestrator } from "./orchestrator.js";
import type { Store } from "./store.js";

const Template = z.object({ agent: z.string().optional(), image: z.string().optional() });
const Run = z.object({ templateId: z.string(), task: z.record(z.unknown()).default({}), cloneSafe: z.boolean().optional() });
const Fork = z.object({ branchId: z.string(), seq: z.number().int().positive(), policy: BranchPolicy.optional() });

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value, null, 2));
}

export function startApi(store: Store, orch: Orchestrator, port: number): void {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean);
    try {
      if (req.method === "POST" && url.pathname === "/templates") return send(res, 201, await orch.buildTemplate(Template.parse(await body(req))));
      if (req.method === "POST" && url.pathname === "/runs") return send(res, 201, await orch.startRun(Run.parse(await body(req))));
      if (req.method === "POST" && url.pathname === "/forks") return send(res, 201, await orch.fork(Fork.parse(await body(req))));
      if (req.method === "GET" && url.pathname === "/runs") return send(res, 200, store.listRuns());
      if (req.method === "GET" && parts[0] === "runs" && parts[2] === "branches") return send(res, 200, store.branchesOf(parts[1]!));
      if (req.method === "GET" && parts[0] === "branches" && parts[2] === "steps") {
        const steps = store.steps(parts[1]!).map((s) => ({
          ...s,
          response_status: s.response_artifact ? store.getArtifact<HttpResponse>(s.response_artifact).status : null,
        }));
        return send(res, 200, steps);
      }
      if (req.method === "GET" && parts[0] === "branches" && parts[2] === "clones") return send(res, 200, store.cloneEvents(parts[1]!));
      if (req.method === "GET" && parts[0] === "artifacts" && parts[1]) return send(res, 200, store.getArtifact(parts[1]));
      if (req.method === "GET" && parts[0] === "machines" && parts[2] === "file") {
        return send(res, 200, { path: url.searchParams.get("path"), content: await orch.readFile(parts[1]!, url.searchParams.get("path") ?? "") });
      }
      if (req.method === "DELETE" && parts[0] === "machines" && parts[1] && parts.length === 2) {
        await orch.deleteMachine(parts[1]);
        return send(res, 200, { deleted: parts[1] });
      }
      send(res, 404, { error: "not found" });
    } catch (e) {
      send(res, e instanceof z.ZodError ? 400 : 500, { error: (e as Error).message });
    }
  });
  server.listen(port, "127.0.0.1", () => console.error(`[api] http://127.0.0.1:${port}`));
}
