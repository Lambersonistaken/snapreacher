# Parallel restarts, and what a restart saves

2026-12-31. Virtax 0.1.20, single node, nested three levels (boxd 8 vCPU → QEMU L2 with 6 vCPU / 24 GB → Virtax). The run is the coding agent on OpenAI `gpt-5.4-mini` that fixes a small JS project (10 model calls, 9/9 tests at the end).

## Several copies of one step

`POST /forks` with `count` (the UI's **Copies** choice) restarts the same step N times, each copy on its own machine. Here step 4 ("1/9 tests pass, the model decides what to edit") was restarted 1, 4 and 8 times. "Machine" is the time to copy the Point's disk and start the machine from it; "all started" includes every copy's tunnel connecting and its clone handshake.

| Copies | Machine, each | All started | Clone notice + acks, each | All finished |
|---|---|---|---|---|
| 1 | 128 ms | 0.9 s | 151 ms | 12 s |
| 4 | 254–576 ms | 2.8 s | 400–650 ms | 32–45 s |
| 8 | 440–1341 ms | 10.1 s | 11.7–16.3 s | 7/8 within 4 min |

Four copies is what this host handles comfortably. Eight copies saturate it: 8 restored machines fault their memory back in on 6 nested vCPUs, and each clone handshake waits behind that. On bare metal, with more cores, the numbers would move a long way; these are the honest nested ones.

When the copies ask the model again they go their own ways: of 4 copies of step 4, three finished in 4 more calls and one took 6. With "Same answer" they replay the recording exactly (every step `recorded`, none diverged) and end identically.

## Two things this found

**The Virtax pool fills up.** Every step keeps a Point, and nothing deleted them. After a week of runs the pool held 67 Points and 94 disks, and the first 8-copy attempt stalled: each copy blocked on its first disk write ("its disk waits for room in the pool to be freed"), which is exactly where the agents stopped. [infra/boxd/prune.mjs](../../infra/boxd/prune.mjs) now removes the machines and Points of the runs you don't keep. It took the pool from 22.4 to 7.4 GiB.

**Old Points make the agent retry.** A copy made from a Point that is days old wakes with its clock moved on by that much, so the agent's HTTP client (OpenAI SDK, 10 min timeout) times out the held call the moment it runs and sends it again. The restart's answer then went to the abandoned attempt, and the retry went live: "Same answer" diverged at once, and an edited answer would have been lost. The gateway now answers a repeat of the call it just answered with the same answer, and finds recorded answers by request, not only by step number ([gateway.test.ts](../../apps/snapreacherd/src/gateway.test.ts) covers both).

## What a restart saves

[bench/restart-vs-rerun.sh](../restart-vs-rerun.sh) reads the recorded run and restarts it at a few steps with the recorded answers (no API cost).

| Restart at step | Agent time to get back there by running again | Tokens before that step (input / cached / output) | Restart |
|---|---|---|---|
| 2 | 4.2 s | 316 / 0 / 13 | 307 ms |
| 5 | 14.6 s | 3,468 / 1,152 / 560 | 111 ms |
| 9 | 31.5 s | 12,406 / 8,832 / 1,123 | 252 ms |
| whole run | 35.9 s | 18,117 / 13,952 / 1,203 | |

A rerun pays all of that again, and may not even reach the same step 9, since the model doesn't answer the same way twice (the copies above show it). This agent is small: 36 s and 18k tokens. For an agent that spends an hour building and testing, the gap grows with every step, while a restart stays a fraction of a second.
