# Coding agent on Virtax, OpenAI loop (2026-12-25)

`LLM=openai FORK_AT=3 bench/coding-agent.sh` on the nested setup (boxd → L2 Ubuntu 24.04 → single-node Virtax 0.1.20).
Model `gpt-5.4-mini`, default reasoning effort. The key stayed on the host: the machine sent the placeholder,
the gateway added the real value for `api.openai.com` only, and the recorded header is `[redacted]`.

| | |
|---|---|
| Template (boot, agent install, Point ready) | boot 7.2 s · capture 11 ms · Point ready 812 ms |
| Run: machine from the template Point | 145 ms |
| Original run | 10 model calls, **9/9 tests pass**, changed `src/slugify.js`, `src/duration.js`, `src/wordcount.js` |
| Hold per call (Point captured before the call goes out) | 5–9 ms |
| Model latency per call | 0.9–1.9 s |
| Fork of step 3, asked again live | machine up in **97 ms**, also **9/9**, 10 calls |
| Clone report on the fork | entropy injected, 1/1 process acked, clock skew 20 ms, 537 ms |
| Tokens, original / fork | 18,117 in (13,952 cached) · 1,203 out / 16,046 in (13,568 cached) · 893 out |

The two runs split at step 3: asked the same question again from the same machine state, the model fixed the three
files in one turn in the original and one file per turn in the fork. Steps 1–2 are inherited by the fork (not re-run);
from step 4 on every request differs, because each carries the earlier, different answers.

An earlier attempt the same day failed with HTTP 429 (no API credits). The SDK retried twice, so the run had three
recorded steps, each with its own Point; forking step 3 re-sent the call. Nothing in Snapreacher needed changing.
