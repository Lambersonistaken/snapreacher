# Snapreacher

**Time-travel debugging for AI agents, built on Virtax.**

Snapreacher runs an AI agent inside a Virtax machine and records every outbound call it makes: LLM requests, tool APIs, HTTP. At each step it also captures a Virtax Point, which holds the whole machine: memory, processes and disks. Any step of any run can then be forked into a new, live machine. That fork continues from exactly that moment, optionally with a changed LLM answer or tool result.

## The problem

When an agent fails at step 37, you usually have a trace: a list of prompts and tool calls. You can read it, but you can't go back into it. To reproduce the failure you rerun from step 1. That costs time and tokens, and the run can take a different path, because model output, time and external APIs change between runs.

Tracing tools record what the agent said. They don't keep what the agent's machine was: open files, running processes, in-memory state, a half-finished build. A plain VM snapshot keeps the machine but knows nothing about the agent's steps.

## The idea

Join the two, and make the join safe:

1. **Every outbound call is a step.** A recorder inside the guest terminates TLS locally and relays each request to the host. Virtax egress rules allow the machine to reach only the Snapreacher gateway, so every call is either recorded or blocked. No agent framework integration is needed.
2. **Every step has a Point.** The gateway holds the request while Virtax captures a Point (copy-on-write, a fraction of a second), then lets it through. Each step in the timeline is backed by a restorable machine.
3. **Fork from any step.** Clone the Point at step *k* into a new machine. It resumes mid-run, with memory intact, blocked on the same pending call. Snapreacher answers that call according to the branch policy: the recorded response, a live call, or an edited response ("what if this API had returned 200 instead of 500?").
4. **Clones are made safe.** A clone of a running machine carries the same RNG state, a stale clock and dead connections, so parallel forks would mint identical "random" tokens and UUIDs. Snapreacher detects every clone, injects fresh entropy, corrects the clock, tells processes that they were cloned, and reconnects the call channel without losing or duplicating the pending request.
5. **Compare branches.** A diff shows where the original and forked runs diverged: calls, responses, outcomes and timing.

## Why it needs Virtax

Snapreacher depends on capabilities that container and short-lived sandbox platforms don't offer together:

- **Points with memory**, cheap enough to take at every step.
- **Clones of a running machine** that are usable in a fraction of a second.
- **Per-machine egress rules** enforced on the host, outside the guest.

Snapreacher is the agent-aware layer on top. It adds the step model, the record/replay gateway, the branch protocol and clone safety. Virtax provides the machines.

## What the demo shows

- A coding agent fails a task. The timeline shows each LLM call and tool call, and every step is backed by a Point.
- Fork from step *k* with an edited tool result. The new branch takes a different path, and the diff shows exactly where.
- Fork step *k* five times in parallel. Without clone safety, the forks generate identical UUIDs and tokens; with it, they don't.
- Numbers:
  - How much a Point at every step slows the agent down.
  - How much storage each Point adds.
  - Forking from step *k* compared with rerunning from scratch.
  - How often a replay that uses the recorded responses follows exactly the same path.

## Scope

**In:**
- Single-node Virtax.
- HTTP(S) egress recording.
- One sample agent.
- Branch policies: recorded, live and edited.
- Clone safety for kernel RNG, clock, the call channel and a userspace reseed hook.
- A minimal web timeline.
- Benchmarks.

**Out:**
- Multi-node clusters and live migration.
- Non-HTTP protocols.
- Multi-tenancy.
- Hosted SaaS.
- Deterministic replay of arbitrary programs. A fork continues from real machine state, and anything after the branch point is new execution.

## License

Apache-2.0 for Snapreacher code. This does not change the licence of Virtax or any other dependency.
