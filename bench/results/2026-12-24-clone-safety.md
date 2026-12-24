# Clone safety: before and after

2026-12-24. Virtax 0.1.20, single node, nested three levels (boxd 8 vCPU → QEMU L2 → Virtax). Script: [`bench/clone-safety.sh`](../clone-safety.sh) (N=4, Point age 20 s). Probes: [`examples/probe`](../../examples/probe). Image `node:22` (Node 22.24.0, Python 3.11.2).

Each probe warms its RNGs, then blocks on call 1 while the gateway captures a Point. The Point is forked 4 times **in parallel**, and every fork gets the recorded answer to call 1. The table counts how many distinct values the 4 sibling forks drew **after** the fork point.

**Stock** means the same machine, the same guestd and the same gateway, with clone safety switched off: no preload, no notices and no clock step.

## Node 22.24

| Source | Stock | Clone-safe |
|---|---|---|
| `Math.random()` | **1/4 (same in every fork)** | 4/4 |
| `crypto.randomUUID()` | **1/4** | 4/4 |
| `crypto.randomBytes(8)` | **1/4** | 4/4 |
| `crypto.randomInt(1e9)` | **1/4** | 4/4 |
| `crypto.getRandomValues()` | **1/4** | 4/4 |
| `generateKeyPair('ed25519')` (inside OpenSSL) | **1/4** | **1/4: not covered** |
| `/dev/urandom` (control) | 4/4 | 4/4 |
| UUID drawn *before* the fork (must stay the same) | 1/4 ✓ | 1/4 ✓ |

## Python 3.11

| Source | Stock | Clone-safe |
|---|---|---|
| `random.random()` | **1/4** | 4/4 |
| a `random.Random()` made before the fork | **1/4** | 4/4 |
| `tempfile` names | **1/4** | 4/4 |
| `uuid.uuid4()` | 4/4 | 4/4 |
| `secrets.token_hex()` | 4/4 | 4/4 |
| `os.urandom` (control) | 4/4 | 4/4 |
| UUID drawn *before* the fork (must stay the same) | 1/4 ✓ | 1/4 ✓ |
| `random.Random(42)` stream (seeded on purpose, must stay the same) | 1/4 ✓ | 1/4 ✓ |

## How it works

- **The kernel was already fine.** Virtax exposes `vmgenid`, and the guest kernel reseeds its CRNG on clone, so `/dev/urandom`, `uuid4` and `secrets` differ in every fork without help.
- **Node** ([`guest/clonesafe/node.cjs`](../../guest/clonesafe/node.cjs), loaded with `NODE_OPTIONS=--require`): `Math.random`, `randomBytes`, `randomFill(Sync)`, `randomInt`, `randomUUID` and Web Crypto `getRandomValues` and `randomUUID` read the kernel on every call. No RNG state is left in memory to copy. ESM named imports are patched as well (`syncBuiltinESMExports`).
- **Python** ([`guest/clonesafe/python/sitecustomize.py`](../../guest/clonesafe/python/sitecustomize.py)):
  - The `random` module functions and `tempfile` names read the kernel until the program seeds them itself.
  - Unseeded `random.Random()` instances are reseeded when guestd's clone notice arrives.
- **Ordering.** guestd holds the clone's pending call until it has done three things: mixed host entropy into the kernel, stepped the clock if needed, and got an ack from every subscribed process. The clone cannot see its answer before its RNGs are safe. In these runs every fork got 1/1 acks.

Agent code needs no change: [`guest/image/boot.sh`](../../guest/image/boot.sh) sets the preloads for every agent process.

## Cost

| | Stock | Clone-safe |
|---|---|---|
| `Math.random()` per call (Node, laptop) | 5 ns | ~740 ns |
| `randomUUID()` per call (Node, laptop) | 86 ns | ~950 ns |
| `random.random()` per call (Python, laptop) | 11 ns | ~690 ns |
| Notices + acks before the resend, 4 parallel forks (Node) | — | 400–570 ms |
| Same, Python | — | 1.4–1.6 s |
| Same, a single fork (Node) | — | 135 ms |

One read of `/dev/urandom` costs under a microsecond. That is irrelevant for an agent, but it would matter in a hot loop over `Math.random`. The notice cost is mostly the forked process faulting its memory back in on first touch, so it is high when 4 restored machines contend for the CPU in a three-level nested VM.

## Clock

The guest wall clock was within 0.1–0.8 s of host time when each fork woke up, even with a Point 20 s old: Virtax restores the clock. guestd steps the clock when the skew is above 250 ms, which happened in the Python clone-safe runs (0.7–0.8 s).

The 2.4–5.3 s between the gateway's answer and the probe running past the fork point is not clock error. A single-fork trace with timestamps:

| | ms |
|---|---|
| Tunnel connected → `cloned` | 169 |
| `cloned` → clone safety done | 135 |
| Done → gateway sees the resend | ~190 |
| Gateway answer → guestd has it | ~470 |
| guestd → agent past the fork | ~620 |

In that trace the guest and host clocks agreed within 7 ms. The time goes to the tunnel's round trips and to memory faulting back in after the restore, and both grow when 4 forks restore at once on a nested host.

## Not covered (yet)

Randomness drawn inside OpenSSL, such as key generation and TLS handshake secrets, still comes from OpenSSL's in-memory DRBG. Node offers no call that reseeds it, and the DRBG does not watch `vmgenid`.
