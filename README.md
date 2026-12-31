# Snapreacher

**Restart an AI agent from any step.** Snapreacher runs an agent inside a [Virtax](https://virtax.dev) machine and saves the whole machine (memory, processes, disk) before every model call. Any step can then be restarted in about 0.1 s, with the same answer, a fresh one, or one you write, and the original run stays as it is.

**▶ Demo video (3 min): [youtu.be/8xBsnR53MkY](https://youtu.be/8xBsnR53MkY)**

![Snapreacher: the steps of a coding-agent run, restarted at step 3](docs/img/ui-steps.png)

Built for the [Virtax holiday hackathon](https://virtax.dev/hackathon/) (21 Dec 2026 – 2 Jan 2027).

## The problem

A coding agent spends 20 steps reading files, running tests and editing code, and then goes wrong. You want to ask "what if the model had answered differently at step 7?" Today the only way to find out is to run the whole thing again, which is slow and costs money. It may also never reach step 7 the same way, because the model and the tools are not deterministic.

Tracing tools (Langfuse, LangSmith, Phoenix) record what the agent *said*. They cannot put you back at step 7, because the real state of a coding agent is not in the conversation. It is in the machine: half-written files, installed packages, a dev server that is running.

## What Snapreacher does

1. **Record.** The agent runs unmodified in a Virtax machine. Each of its outbound HTTPS calls (to OpenAI, Anthropic or anything else) goes through Snapreacher. The call is held while the machine is saved as a Virtax **Point**, then sent on. Every call becomes a step with a Point.
2. **Restart.** Pick a step and choose what the model should answer this time: ask the real model again, give the recorded answer, or write your own. A new machine starts from that step's Point in about 100 ms, already blocked inside that exact call. It gets your answer and carries on: same files, same processes, same memory. Ask for 4 or 8 copies and they all start from that moment, each on its own machine, and show up side by side.
3. **Compare.** Two runs are lined up step by step, showing where they split and what changed.
4. **Replay.** A run can be replayed from the start with its recorded answers, and Snapreacher reports the first step where the agent did something different.
5. **Clone safety.** A copy of a running machine also copies its programs' random-number state, so two restarts would draw the same "random" ids and keys. Snapreacher measures this and fixes it before each copy continues (see [Clone safety](#clone-safety)).

## How Virtax is used

| Virtax feature | What Snapreacher uses it for |
|---|---|
| **Point** (memory + CPU + disk snapshot of a running machine) | One per step, captured while the agent's call is held: 5–10 ms hold, ready in under 1 s |
| **Machine from a Point** (`disk.copy` + `machine.create`) | Restart from a step: the copy wakes up inside the pending call, 97–180 ms |
| **Tunnels** | The only way in or out of an agent machine: snapreacherd opens a tunnel to guestd on each machine, and a restarted copy is told apart by its tunnel |
| **Egress policy** (deny all) | The agent cannot reach anything except through Snapreacher, so nothing goes unrecorded and the real API keys never enter the machine |
| **vmgenid** | The guest kernel reseeds its RNG on clone; Snapreacher builds the user-space part of clone safety on top of it |
| **OCI images + `fs.write` + `exec`** | The agent template: a Node image plus guestd, a CA and the agent, booted once and saved as the template Point every run starts from |

## Architecture

```mermaid
flowchart LR
  subgraph host["Virtax host"]
    direction TB
    UI["Web UI<br/>(Vite + React)"]
    D["snapreacherd<br/>API · orchestrator · gateway"]
    DB[("SQLite<br/>+ request/response bodies")]
    UI <--> D
    D --- DB
  end

  subgraph vm["Virtax machine (one per run or restart)"]
    direction TB
    A["Agent<br/>(any HTTP client)"]
    G["guestd<br/>HTTPS proxy, TLS ends here"]
    A -- "HTTPS_PROXY" --> G
  end

  V["Virtax control plane<br/>Points · machines · tunnels"]
  API["Model APIs<br/>api.openai.com · api.anthropic.com"]

  D <-- "tunnel: one call at a time" --> G
  D -- "capture Point, start machine from Point" --> V
  D -- "real call, real key added here" --> API
```

**One step, in order:**

```mermaid
sequenceDiagram
  participant A as Agent
  participant G as guestd (in the machine)
  participant D as snapreacherd (host)
  participant V as Virtax
  participant M as Model API
  A->>G: POST /v1/chat/completions (placeholder key)
  G->>D: call #k over the tunnel
  D->>V: capture Point (agent is blocked)
  V-->>D: Point id, ~10 ms
  D->>M: same request, real key injected
  M-->>D: answer
  D-->>G: answer #k (recorded with the Point)
  G-->>A: HTTP response
```

**Restarting step k:** snapreacherd starts a new machine from step k's Point. Inside it, the agent is still blocked in call k, and its old tunnel is gone. guestd notices it was cloned (a new tunnel and a new clone generation), makes the copy safe (below), and re-sends call k. The gateway answers it according to the restart's choice (live, recorded or edited). Later calls go to the real model, or keep using the recording until the agent asks something new.

**Design choices worth knowing:**

- **TLS ends inside the machine.** The agent talks to guestd on `localhost`, which presents certificates from a per-install CA that the image trusts. That connection lives entirely in VM memory, so it survives the snapshot. The only connection that crosses the VM boundary is guestd ↔ snapreacherd, and it is built to drop and reconnect: calls carry ids and are answered exactly once.
- **Keys stay on the host.** The machine only ever sends `snapreacher-placeholder`. The gateway replaces it with the real key only for the host the key belongs to ([config/snapreacher.json](config/snapreacher.json)). Recorded requests have the header redacted, and the value is scrubbed from bodies.
- **Agents need no changes.** The agent only needs to honour `HTTPS_PROXY` and an extra CA, which Node, Python and curl all do. The coding agent in [examples/coding-agent](examples/coding-agent) is a plain tool loop for either OpenAI Chat Completions or the Claude Messages API.

## Clone safety

When a running machine is copied, every program in it is copied mid-thought, including the state it uses to make random numbers. We measured this on Virtax by forking one Point four times in parallel and drawing values in each fork *after* the fork point ([full results](bench/results/2026-12-24-clone-safety.md)):

| Source (Node 22 / Python 3.11) | Stock Virtax fork | With Snapreacher |
|---|---|---|
| `Math.random()`, `crypto.randomUUID()`, `randomBytes`, `getRandomValues` | **same value in all 4 forks** | 4 different values |
| Python `random.random()`, `tempfile` names, an unseeded `random.Random()` | **same value in all 4 forks** | 4 different values |
| `/dev/urandom`, `uuid.uuid4()`, `secrets` | different (the kernel reseeds via vmgenid) | different |
| Values drawn *before* the fork, and deliberately seeded streams | same (correct) | same (correct) |
| Key generation inside OpenSSL | same | **same: not covered yet** |

The kernel is fine thanks to vmgenid, but user-space programs are not. Snapreacher closes the gap with no change to agent code:

- In Node, a preload makes `Math.random` and every `crypto` random function read the kernel on each call, so no RNG state is left in memory to copy.
- In Python, `sitecustomize` does the same for `random` and `tempfile`, and reseeds unseeded `Random()` objects when guestd announces a clone.
- guestd holds the copy's pending call until it has mixed host entropy into the kernel, checked the clock, and got an acknowledgement from every subscribed process. The copy cannot see its answer before its randomness is fresh.

Cost: under 1 µs per random call, and about 135 ms per restart for the notice and acks.

**Use it without Snapreacher.** The preloads and a small notice daemon are packaged in [guest/clonesafe](guest/clonesafe) for anyone who forks running machines on Virtax: copy the folder into your image, set `NODE_OPTIONS` and `PYTHONPATH`, and every fork draws its own randomness. [guest/clonesafe/example/demo.sh](guest/clonesafe/example/demo.sh) shows it on plain Virtax with `vx` and nothing else.

## Numbers

Measured on a deliberately unfavourable setup: three levels of nesting (a boxd machine → a QEMU VM → single-node Virtax 0.1.20). Absolute times on bare metal will be lower, so the ratios are the point.

| | |
|---|---|
| Point capture while the agent's call is held | **5–10 ms** per step |
| Point ready | 0.3–0.8 s (in the background, the agent does not wait) |
| Restart from a step (machine running, call re-sent) | **97–180 ms** |
| Cold boot of the same agent machine, for comparison | ~7 s (about **50×** slower) |
| Real coding-agent run (OpenAI `gpt-5.4-mini`) | 10 model calls, 9/9 tests passing, 3 files fixed |
| Restart of that run at step 3, model asked again | also 9/9, by a different path (split at step 3) |
| 4 copies of one step at once | all 4 machines running in 2.8 s, all finished in 32–45 s |
| 8 copies at once | all started in 10.1 s; 8 nested restores saturate this 6-vCPU host |
| Restart at step 9 instead of running again | **0.25 s** instead of 31.5 s and 12.4k of the run's 18.1k input tokens |

Results and scripts: [bench/results](bench/results) (parallel restarts and restart-vs-rerun in [2026-12-31-parallel-restarts.md](bench/results/2026-12-31-parallel-restarts.md)), [bench/coding-agent.sh](bench/coding-agent.sh), [bench/clone-safety.sh](bench/clone-safety.sh), [bench/restart-vs-rerun.sh](bench/restart-vs-rerun.sh), [bench/e2e-toy.sh](bench/e2e-toy.sh).

## Run it

You need a Linux host with KVM running single-node Virtax. [infra/boxd/README.md](infra/boxd/README.md) is the exact setup used here: a boxd machine, a nested Ubuntu 24.04 VM with kernel 6.17, then Virtax installed from inside it.

On the Virtax host, with Node 22:

```bash
git clone <this repo> ~/snapreacher && cd ~/snapreacher   # the bench scripts expect ~/snapreacher
npm install
npm run build:guest && npm run build:web

# Virtax access, as vx uses it
export VIRTAX_API=<control address> VIRTAX_API_KEY=<operator key>

# the model key, in a file only you can read (never in the repo or the machine)
mkdir -p ~/.snapreacher && chmod 700 ~/.snapreacher
read -rsp "OpenAI API key: " K && printf 'OPENAI_API_KEY=%s\n' "$K" >> ~/.snapreacher/secrets.env && unset K && chmod 600 ~/.snapreacher/secrets.env

# record a coding-agent run, restart it at step 3, compare
LLM=openai bash bench/coding-agent.sh      # or no LLM=… for Claude, with ANTHROPIC_API_KEY
```

The script starts snapreacherd (the API and the UI on `127.0.0.1:7780`), builds the agent template, runs the agent, restarts step 3, and prints the steps, the comparison and the clone report. To open the UI from another machine, forward the port over SSH (`infra/boxd/ui-tunnel.sh` does it for the boxd setup). Once a template exists, **New run** in the UI starts the agent again on the same task, and **Restart here** on any step forks it.

Without Virtax, `npm run gateway` uses a mock provider, and `npm test` runs the tests. They include the gateway against the real guest channel over TCP, with the link cut mid-call, after an answer was lost, and through repeated drops: every call reaches upstream exactly once and gets its own answer, and a clone is told apart by its tunnel ([gateway.test.ts](apps/snapreacherd/src/gateway.test.ts)).

## Repository

| Path | What |
|---|---|
| [apps/snapreacherd](apps/snapreacherd) | Host service: HTTP API, orchestrator, record/replay gateway, SQLite store, secret injection |
| [apps/web](apps/web) | The UI: steps, restart dialog, comparison, clone-safety reports ([BoardUI](https://www.boardui.com), MIT) |
| [guest/guestd](guest/guestd) | In-machine HTTPS proxy, call channel over the tunnel, clone handshake |
| [guest/clonesafe](guest/clonesafe) | Clone safety you can use on its own: Node preload, Python `sitecustomize`, a notice daemon and a plain-Virtax demo |
| [guest/image](guest/image) | Boot script for the agent template |
| [packages/core](packages/core) | Shared schemas and channel frames |
| [packages/virtax-adapter](packages/virtax-adapter) | `ComputeProvider` interface, with the Virtax implementation and a mock |
| [examples/coding-agent](examples/coding-agent) | The demo agent: fixes a small JS project until its tests pass (OpenAI or Claude) |
| [bench](bench) | Benchmarks and their results |
| [infra/boxd](infra/boxd) | The dev setup: Virtax nested on a boxd machine |
| [docs](docs) | The [idea](docs/idea.md) and the [technical spec](docs/spec.md) |

## Limits

- **Single node.** Points and restarts stay on one worker. Live migration and cross-node restarts are not used.
- **HTTP only.** A step is an outbound HTTP(S) call. Raw TCP and UDP are blocked, not recorded.
- **Clone safety covers Node and Python RNGs, and the kernel via vmgenid.** Randomness held inside OpenSSL (e.g. key generation) and other runtimes is not covered yet.
- **Old Points make the agent retry.** A copy of a Point that is days old wakes with its clock moved on, and the agent's HTTP client times out the held call at once and sends it again. The gateway answers that repeat with the restart's answer, so the result is right, but the step shows up twice.
- **Points are never deleted.** Every step keeps one, so the Virtax pool fills up over many runs, and once it is full a new copy blocks on its first disk write. [infra/boxd/prune.mjs](infra/boxd/prune.mjs) removes the machines and Points of every run you don't keep.
- **Nested numbers.** All timings above are from three levels of nesting. They are honest, not flattering.

## License

Apache-2.0, see [LICENSE](LICENSE).
