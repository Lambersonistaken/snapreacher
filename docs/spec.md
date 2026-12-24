# Snapreacher: Technical Specification

**Status:** Hackathon MVP (virtax holiday hackathon, 21 Dec 2026 – 2 Jan 2027, 23:59 CET)
**Product:** Time-travel debugging for AI agents on Virtax
**License:** Apache-2.0 (Snapreacher code)

## 1. Goals

The MVP must:

1. Run a sample agent inside a Virtax machine and record every outbound HTTP(S) call as an ordered step.
2. Capture a Virtax Point at every step boundary and link it to the step.
3. Fork any step of a run into a new live machine that resumes at that step.
4. Answer the fork's pending call according to a branch policy: `recorded`, `live` or `edited`.
5. Make clones safe. Each fork gets fresh kernel entropy, a corrected clock, a new generation ID and a reconnected call channel, with no lost or duplicated request.
6. Replay a whole run from step 0 using recorded responses, and report where it diverged.
7. Diff two branches.
8. Measure and publish:
   - how much a Point per step slows the agent;
   - how much storage each Point adds;
   - fork time compared with rerunning from scratch;
   - how often a replay follows exactly the same path;
   - what goes wrong when clones are not made safe.

## 2. Non-goals

- Multi-node clusters, live migration, cross-server clones.
- Non-HTTP egress (raw TCP, UDP). It is blocked, not recorded.
- Deterministic replay of arbitrary programs.
- Multi-tenancy, auth beyond a single API token, billing, hosted SaaS.
- Supporting many agent frameworks. Recording happens at the network layer, so none is required.
- A polished UI. The UI exists only to show the timeline, branches and diffs.

## 3. Architecture

```text
 ┌──────────────── Virtax host (GCP n2-standard-8, single node) ────────────────┐
 │                                                                              │
 │  ┌────────────── snapreacherd (host process) ───────────────┐                │
 │  │  API + UI          Orchestrator          Gateway         │                │
 │  │  (Fastify)         runs/branches/        record/replay   │──► Internet    │
 │  │                    points/forks          per policy      │   (LLM, APIs)  │
 │  │        SQLite + content-addressed artifact store         │                │
 │  └───────────┬───────────────────────▲──────────────────────┘                │
 │              │ Virtax TS SDK         │ call channel (WebSocket, framed,      │
 │              ▼ (control API)         │ request-ID'd, reconnectable)          │
 │  ┌─────────────── Virtax machine (agent run / branch) ──────────────┐        │
 │  │                                  │                               │        │
 │  │  agent process ──HTTPS_PROXY──► guestd (localhost:8080)          │        │
 │  │  (+ optional SDK)                · TLS terminated here (MITM CA) │        │
 │  │        ▲                         · relays requests to gateway    │        │
 │  │        └── reseed/clone signal ── · clone handshake + safety      │        │
 │  │                                                                  │        │
 │  │  Egress rule: only the snapreacherd gateway address is reachable │        │
 │  └──────────────────────────────────────────────────────────────────┘        │
 └──────────────────────────────────────────────────────────────────────────────┘
```

### Key design decision: terminate TLS inside the guest

If TLS were terminated on the host, a clone would carry half-open TLS sessions that belong to the original machine, and every fork would break mid-request. Instead, the agent talks to `guestd` on `localhost`. That connection lives entirely in guest memory, so it survives cloning unchanged. The only link that crosses the VM boundary is the guestd ↔ gateway channel, and it is designed to be dropped and resumed: framed messages, request IDs and idempotent delivery.

The channel is a Virtax tunnel that the **host** opens to guestd's port inside the machine (newline-delimited JSON). Machines have no route to the host and egress is deny-all, so the tunnel is the agent's only way out. The tunnel also names the machine it reaches, which is how the gateway tells a clone from the original.

## 4. Components

### `snapreacherd` (host)

- **API + UI:** `node:http` on 127.0.0.1. REST for templates, runs, forks, branches and steps. It serves the built UI as static files.
- **Orchestrator:** creates machines from the agent template Point, captures a Point at each step, forks branches, garbage-collects Points and records clone events.
- **Gateway:**
  - Receives requests from guestd.
  - Holds each request while the step's Point is captured.
  - Answers it according to the branch policy.
  - Stores request and response artifacts.
- **Store:** SQLite through `better-sqlite3`. Request and response bodies go to a content-addressed artifact directory (`sha256/…`).

### `guestd` (guest, baked into the template image)

- An HTTPS forward proxy built on `mockttp`, with a per-template CA that is trusted inside the image.
- Every request becomes a frame `{runId, branchId, generation, seq, request}` on the call channel. guestd waits for the response frame and returns it to the agent.
- Keeps a pending-request table, so it can resend after a reconnect.
- Runs the clone handshake and applies clone safety (section 6).
- Exposes a local Unix socket `/run/snapreacher/guestd.sock`. SDK-instrumented processes subscribe to clone notifications through it.

### `@snapreacher/sdk` (optional, in the agent)

- `step(label)` attaches a human-readable name to the next outbound call.
- `onClone(cb)` registers a userspace reseed hook. By default it reseeds the RNG state Snapreacher knows about (for example, it flushes Node's cached `randomUUID` entropy if that cache proves to be a real collision source; to be verified).
- The agent works without the SDK. The SDK only adds labels and userspace safety.

### `examples/coding-agent`

A small TS agent with tools `shell`, `read_file`, `write_file` and `http_get`, and an LLM called over HTTPS. Its task fails by default: it is a repo with a test that depends on an external API returning a specific value. That gives the demo something to fork.

### `bench/`

Scripts that drive snapreacherd and write CSV and Markdown results (section 10).

## 5. Step boundary protocol

For each outbound request from the agent:

1. guestd assigns `seq`, sends `REQ{runId, branchId, generation, seq, request}`.
2. The gateway persists the request artifact and creates `step(seq)`.
3. **The gateway holds the request.** The orchestrator asks Virtax to capture a Point of the machine. The agent is blocked on this call, so the Point is "the machine just before step *seq* got its answer".
4. When Virtax returns a Point ID (not necessarily *ready*), the gateway forwards the request according to the branch policy. Point readiness is tracked separately, and a fork waits for readiness.
5. The response is persisted and sent back as `RES{seq, response}`. guestd returns it to the agent.

The latency added at step 3 is the main overhead metric. Configurable checkpoint policies are:

- `every` (default): a Point at every step.
- `llm-only`: Points only at LLM calls.
- `every-n`: a Point at every *n*-th step.

## 6. Fork and clone-safety protocol

### Fork from step *k*

1. Wait until Point(*k*) is ready.
2. Create the branch machine from Point(*k*). Follow the documented Virtax fork sequence: capture the point, wait until it is ready, copy its disks, start a machine from the point and the copies.
3. Record `branch{parentBranchId, forkSeq: k, policy}` and map the new Virtax machine ID to the branch.
4. The clone resumes. Inside it, guestd still holds pending request *k*, and its channel to the gateway is dead.

### Clone handshake

guestd treats every channel (re)connect as a possible clone:

1. The gateway keeps a tunnel open to every machine it knows. In a clone the old connection is dead (its host end belongs to the original), guestd's heartbeat drops it, and the gateway's new tunnel is adopted. guestd sends `HELLO{bootNonce, generation, branchId, pending: [seq…]}` on it.
2. snapreacherd knows which machine the tunnel reaches. If that machine is not the one that owns the claimed branch, the guest is a clone. It then decides one of two things:
   - **Same machine, same generation:** a network blip. Resume.
   - **New machine:** a clone. Reply `CLONED{branchId, generation: g+1, entropy: 64 random bytes, now: hostTime}`.
3. On `CLONED`, guestd:
   - injects entropy with `ioctl(RNDADDENTROPY)` into `/dev/urandom`, so the kernel CRNG reseeds;
   - steps the clock to `now` (or runs `chronyc makestep`);
   - writes `/run/snapreacher/generation`;
   - notifies SDK subscribers over the Unix socket so they can reseed userspace;
   - resends pending requests tagged with the new `branchId` and `generation`.
4. The gateway deduplicates by `(branchId, seq)`. A request is answered exactly once per branch.

**Day-1 finding (2026-12-24):** Virtax exposes an ACPI VM generation ID (`vmgenid`) device. Forks of one Point produced different `/dev/urandom` bytes, so the guest kernel reseeds its CRNG on clone by itself. Clone safety therefore targets what the kernel can't fix:
- **userspace RNG state** that lives in process memory: V8 `Math.random()`, Node's cached `randomUUID` entropy, OpenSSL's DRBG, Python's `random` and `tempfile` names;
- **the clock**;
- **the call channel**;
- **generation notification** to processes.

Kernel entropy injection stays, as defence in depth, and the evaluation reports the kernel as the control case.

**As built (M2):**
- **Userspace reads the kernel.** Preloads in every agent process (Node `--require`, Python `sitecustomize`) turn the userspace RNG APIs into reads of `/dev/urandom` at call time, so no RNG state is left in memory to copy. A stream the program seeds on purpose (`random.seed(42)`) stays deterministic.
- **Reseed before release.** On `cloned`, guestd does three things before it resends the pending call:
  - mixes the host's entropy into the kernel pool;
  - steps the clock if the skew is above 250 ms;
  - sends a notice over `/run/snapreacher/clone.sock` and waits up to 1 s for each subscriber's ack. On that notice Python reseeds `random.Random()` instances made before the fork, and Node emits `process.on("snapreacher:cloned")`.
- **Report.** guestd sends a `cloneReport` frame (skew, stepped, acks, ms), and the gateway stores it on the clone event.
- Results: `bench/results/2026-12-24-clone-safety.md`. Measured: Virtax restores the guest wall clock itself, so the step is defence in depth. OpenSSL-internal randomness (key generation) is not covered.

### Branch policies for the pending call and the calls after it

- `recorded`: serve recorded responses while the requests match, and go live at the first mismatch. Every divergence is recorded.
- `live`: forward everything to the real upstream.
- `edited`: serve a user-supplied response for step *k*, then continue `live` or `recorded`.

### Clone-safety evaluation

Fork step *k* five times, with clone safety off and then on. In each fork, the agent generates N UUIDs and N tokens from several sources:

- kernel `/dev/urandom` and `getrandom`;
- Node `crypto.randomUUID`;
- Node `crypto.randomBytes`;
- Python `uuid4`, if Python is present in the image.

Report collisions across forks for each source. This shows which sources the kernel reseed fixes and which need the userspace hook.

## 6a. Full-run replay

Start a new machine from the template Point and run the agent from step 0 under `recorded` policy. Report:

- the first divergent step, or "identical";
- how many requests matched exactly;
- how many matched only after normalization (JSON key order, timestamps, request IDs).

## 7. Data model (SQLite)

| Table | Columns |
|---|---|
| `runs` | `id`, `agent`, `task`, `template_point_id`, `created_at`, `status` |
| `branches` | `id`, `run_id`, `parent_branch_id`, `fork_seq`, `policy_json`, `machine_id`, `generation`, `status`, `created_at` |
| `steps` | `id`, `branch_id`, `seq`, `label`, `kind` (`llm`\|`tool`\|`http`), `method`, `url`, `request_artifact`, `response_artifact`, `response_source` (`recorded`\|`live`\|`edited`), `point_id`, `hold_ms`, `upstream_ms`, `started_at`, `finished_at`. Unique on (`branch_id`, `seq`) |
| `points` | `id`, `virtax_point_id`, `branch_id`, `seq`, `ready_at`, `bytes_estimate`, `gc_at` |
| `clone_events` | `id`, `branch_id`, `generation`, `entropy_applied`, `clock_delta_ms`, `subscribers_notified`, `resent_seqs_json`, `at` |
| `artifacts` | `sha256`, `size`, `content_type`, `redacted` |
| `bench_results` | `id`, `name`, `params_json`, `metrics_json`, `at` |

A step's kind is classified by URL rules in config (for example, the LLM API host maps to `llm`).

## 8. Virtax adapter

The provider-neutral interface lives in `packages/virtax-adapter`:

```ts
interface ComputeProvider {
  createMachineFromPoint(pointId: string, opts: MachineOpts): Promise<Machine>;
  capturePoint(machineId: string): Promise<{ pointId: string }>;
  waitPointReady(pointId: string, timeoutMs: number): Promise<void>;
  forkFromPoint(pointId: string, opts: MachineOpts): Promise<Machine>; // the documented 4-step fork
  setEgress(machineId: string, rules: EgressRule[]): Promise<void>;
  machineAddress(machineId: string): Promise<string>;
  deleteMachine(machineId: string): Promise<void>;
  deletePoint(pointId: string): Promise<void>;
}
```

- The Virtax implementation uses the TypeScript SDK (npm `virtax`). **Verify every method name against the installed SDK version before writing code.** Don't rely on names from memory.
- A mock implementation exists only for unit tests. All demos and benchmarks run on real Virtax.
- Every Virtax call is timed and logged, so the overhead numbers can be broken down.

## 9. Security

- The MITM CA is generated per template. Its private key never leaves the host or the template image, and it is never committed.
- LLM and API credentials are kept **on the host**. The guest sends requests with placeholder headers, and the gateway injects the real secrets on the way out. Recorded artifacts store the placeholder, never the secret.
- Header and JSON-path redaction rules apply before an artifact is written.
- The API is bound to localhost or a firewall-restricted port and requires a single bearer token.
- The UI treats every recorded body as untrusted: it renders it as text, never as HTML.

## 10. Benchmarks (published in the README)

| Metric | Method |
|---|---|
| Point capture latency | p50 and p99 of `hold_ms` over a 100-step run |
| Agent slowdown | Wall-clock time of the same task with checkpoint policy `off`, `llm-only` and `every` |
| Storage per Point | Pool usage delta per Point, from the Virtax API or pool file growth |
| Fork vs rerun | Time to resume at step *k* (fork) vs time to reach step *k* from scratch with `recorded` replay, for *k* = 10, 50, 100 |
| Parallel forks | Time to bring up 1, 5 and 10 forks of the same Point; memory sharing if Virtax reports it |
| Replay fidelity | Share of runs where `recorded` replay is identical to the original; first divergence step |
| Clone safety | UUID and token collisions per RNG source, safety off vs on |

Every result records the environment: instance type, nested virtualization, Virtax version and kernel.

## 11. Repository layout

```text
snapreacher/
├── apps/
│   ├── snapreacherd/          # Fastify API, orchestrator, gateway, SQLite store
│   └── web/                # Vite + React single page: runs, timeline, branches, diff
├── guest/
│   ├── guestd/             # in-VM proxy, call channel, clone handshake
│   └── image/              # template build: OCI image, CA install, guestd unit, agent
├── packages/
│   ├── core/               # Zod schemas, channel frame types, shared types
│   ├── sdk/                # optional step labels and onClone hook
│   └── virtax-adapter/     # ComputeProvider, Virtax and mock implementations
├── examples/
│   └── coding-agent/
├── bench/
├── docs/
│   ├── idea.md
│   ├── spec.md
│   └── architecture.md
└── package.json            # npm workspaces
```

## 12. Stack

| Layer | Choice |
|---|---|
| Language | TypeScript on Node.js 22, everywhere (host, guest, agent) |
| Host service | Fastify, `ws` for the call channel |
| Guest proxy | `mockttp` (HTTPS MITM, rule callbacks) |
| Storage | SQLite (`better-sqlite3`) + Drizzle; artifacts on disk, content-addressed |
| Validation | Zod (API inputs and channel frames) |
| Virtax | TypeScript SDK (npm `virtax`), `vx` CLI for setup |
| UI | Vite + React, one page |
| Tests | Vitest; adapter contract tests; end-to-end on real Virtax |
| Infra | GCP `n2-standard-8` (Intel, nested virtualization), Ubuntu 26.04, Virtax single-node install with a file pool |

## 13. Milestones

| Dates | Milestone | Exit criteria |
|---|---|---|
| 22–23 Dec | **M0 Virtax foundation** | Virtax running on GCP. A template machine boots the agent image. Point capture, readiness and fork are timed by hand. Egress restriction verified. Open questions in section 15 answered. |
| 24–26 Dec | **M1 Record path** | guestd + gateway + store. Each agent call is a step with a Point. Timeline visible through the API. |
| 27–29 Dec | **M2 Fork + clone safety** | Fork from step *k* under all three policies. Clone handshake with entropy, clock and resend. Clone-safety experiment runs. |
| 30–31 Dec | **M3 Replay, diff, UI, benchmarks** | Full-run replay with a divergence report. Branch diff. Single-page UI. Every number in section 10 measured. |
| 1–2 Jan | **M4 Submission** | README (what's new, how to run, results), architecture doc, video of 3 minutes or less, submission form sent. Buffer for bugs. |

If time runs short, cut in this order:

1. The UI (the API and a CLI table are enough).
2. `every-n` and `llm-only` policies.
3. Python RNG sources.

Never cut clone safety or the benchmarks.

## 14. Risks

| Risk | Mitigation |
|---|---|
| Point capture is too slow for every step | Measure on day 1. Fall back to `llm-only` and report the trade-off. |
| Clone can't reach the gateway, or gets the same IP as the original | Verify Virtax clone networking on day 1. Fall back to identifying the machine through a per-machine token set by the orchestrator after the fork. |
| Nested virtualization on GCP distorts numbers | Report the environment with every result. Compare with the Virtax published figures. |
| Gateway request matching is ambiguous | Match on `(seq, method, url, normalized body hash)`. Record every mismatch instead of guessing. |
| Secrets leak into recordings | Secrets are injected on the host and never exist in the guest. Redaction runs before writes. |
| Point storage grows without bound | GC policy: keep Points for the latest N runs; delete Points of discarded branches. Report pool usage. |
| Solo developer, 11 days | Strict cut order (section 13). Real Virtax from day 1, no mock-first detour. |

## 15. Open questions to settle on day 1

Measured on 2026-12-24: Virtax 0.1.20, single node, nested three levels (boxd 8 vCPU → QEMU L2, 6 vCPU, kernel 6.17.0-42 → Virtax). The scripts are in `infra/boxd/`.

| | Result |
|---|---|
| Cold boot (busybox OCI) | ~6 s |
| `vx machine capture` returns | 13–17 ms |
| Point ready | 172–299 ms |
| Fork (disk copy + `machine create --point`) | 122 ms |
| 3 parallel forks | 358 ms |
| Memory carried into forks | yes: a running counter loop resumed in every fork |
| Kernel RNG across forks | different bytes in each fork (`vmgenid` present) |
| Template build (`node:22-slim`, guestd up, Point ready) | boot 21 s (image pull), warm 6.2 s, capture 11 ms, ready 0.5 s |
| Run start (fork of the template Point) | 148 ms |
| Point per agent step (request held) | 6–9 ms |
| Fork of step 3 into a live machine | 141 ms |

1. ~~SDK method names~~ **Answered:** `client.machine.capture(m, {name}, {wait: true})`, `client.disk.copy(disk, {name}, {wait: true})`, `client.machine.create({ from: await client.image.point(point, { disk }) , devices })`. The CLI equivalent is `vx machine create <copied-disk> --point <point>`. Other useful commands: `vx machine exec`, `egress`, `env`, `services`, `call`, `fs`, `tunnel`.
2. Does the agent pause during point capture, and for how long? *Capture returns in ~15 ms; the pause inside the guest is still to be measured.*
3. ~~Clone networking~~ **Answered:** a fork gets a new IP on the same network (10.64.0.2 → 10.64.0.3). Connections that crossed the VM boundary are dead in the clone, which is why the channel is a host-opened tunnel.
4. ~~Machine identity~~ **Answered:** the IP → machine map works, but it is not needed: the host opens the tunnel to a machine ID, so every channel already knows its machine.
5. ~~vmgenid~~ **Answered:** present. The kernel reseeds on its own (see §6).
6. ~~Writable rootfs~~ **Answered:** yes. The orchestrator boots `node:22-slim` with a wait-for-start command, writes guestd, the CA and the agent with `fs.write`, then captures the template Point. No custom image build is needed.
7. How do you measure storage per Point: Virtax API or pool file growth?
8. ~~Guest → host~~ **Answered:** no. Machines cannot reach the Virtax host (10.0.2.15, the gateway address and the worker addresses all time out). The gateway opens Virtax tunnels into the machines instead.
