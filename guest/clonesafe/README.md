# clonesafe: forks that don't share their randomness

When you fork a running machine with its memory (a Virtax Point, a boxd fork, a Firecracker snapshot), every process in it is copied mid-flight, and so is the random number generator state it keeps in its own memory. The forks then draw the same "random" values: the same UUIDs, the same `Math.random()`, the same temp file names, the same session ids.

The kernel is not the problem. Virtax gives each machine a `vmgenid` device, so the guest kernel reseeds itself on clone and `/dev/urandom` differs in every fork. What the kernel can't reach is the state inside each program. This folder fixes that for Node and Python, with no change to the program.

Measured on Virtax 0.1.20: 4 forks of one Point, counting how many distinct values they drew after the fork ([full results](../../bench/results/2026-12-24-clone-safety.md)).

| Source | Without | With clonesafe |
|---|---|---|
| Node `Math.random()`, `crypto.randomUUID()`, `randomBytes`, `randomInt`, `getRandomValues` | **1/4** | 4/4 |
| Python `random.random()`, a `random.Random()` made before the fork, `tempfile` names | **1/4** | 4/4 |
| A value the program cached itself (session id), with a 3-line hook | **1/4** | 4/4 |
| A UUID drawn before the fork (must stay the same) | 1/4 | 1/4 |
| A `random.Random(42)` stream (seeded on purpose, must stay the same) | 1/4 | 1/4 |
| Key generation inside OpenSSL (`generateKeyPair`) | 1/4 | 1/4, not covered |

## What's here

| File | What it does |
|---|---|
| [node.cjs](node.cjs) | Node preload. Every random draw reads the kernel at call time, so there is no RNG state left in memory to copy. Also emits `snapreacher:cloned` on a clone notice |
| [python/sitecustomize.py](python/sitecustomize.py) | Python preload. The `random` module and `tempfile` names read the kernel until the program seeds them on purpose; unseeded `random.Random()` objects are reseeded on a clone notice |
| [clonesafed.mjs](clonesafed.mjs) | Optional daemon for clone notices: `serve` inside the machine, `notify` inside each clone. One file, no dependencies, Node 18+ |
| [example/](example) | A demo on plain Virtax: one machine, 4 forks, a table of what repeats with and without clonesafe |

## Use it in your machine

Copy this folder into your image, for example at `/opt/clonesafe`, then:

```sh
# Node: load the preload into every process
export NODE_OPTIONS="--require /opt/clonesafe/node.cjs"

# Python: Python loads sitecustomize.py from PYTHONPATH at start
export PYTHONPATH="/opt/clonesafe/python${PYTHONPATH:+:$PYTHONPATH}"
```

That alone fixes every draw in the table above, because each one now comes from the kernel, which Virtax reseeds on clone. Nothing has to run after the fork.

## Clone notices, for what your program caches

Some state is the program's own: a session id made at start, a temp directory, a seed taken from the time. For those, run the daemon and tell it when a clone starts:

```sh
# inside the machine, before you capture the Point
node /opt/clonesafe/clonesafed.mjs serve &

# inside each clone, as soon as it runs (for example with `vx machine exec <clone> -- ...`)
node /opt/clonesafe/clonesafed.mjs notify
# {"t":"notified","generation":1,"subscribers":2,"acked":2,...}
```

Every process that loaded a preload gets the notice, runs its hooks and answers. `notify` waits for the answers (1 s at most) and exits 0 when all of them came.

```js
// Node: renew what you cached
process.on("snapreacher:cloned", ({ generation }) => {
  sessionId = crypto.randomUUID();
});
```

`notify` also takes `--entropy BASE64` (bytes from the host to mix into the kernel pool) and `--host-time MS` (steps the clock when it is off by more than 250 ms; needs root). On Virtax neither is needed: vmgenid reseeds the kernel, and the clock was within a second in our runs.

**Ordering.** On plain Virtax a clone starts running as soon as it is created, so a notice arrives a little after the clone is already going. The random draws are safe either way, because they don't wait for a notice. If a cached value must be renewed before the clone does anything, hold the clone's work until `notify` returns. Snapreacher does exactly that: its in-guest proxy keeps the agent's pending call waiting until every process has answered.

## Try it

```sh
# on a machine with vx, VIRTAX_API and VIRTAX_API_KEY set
guest/clonesafe/example/demo.sh            # N=8 for more forks
```

It boots one `node:22-slim` machine running the same program twice, once as it is and once with `node.cjs`, forks it, runs `notify` in each fork and prints how many distinct values the forks drew. Machines, the Point and the network are removed when it ends.

On Virtax 0.1.20 (2026-12-31):

```
== clonesafed notify in each fork
{"generation":1,"acked":1,"subscribers":1,"ms":468}
{"generation":1,"acked":1,"subscribers":1,"ms":83}
...
== stock: distinct values across 4 forks
  Math.random()             1/4  SAME IN EVERY FORK
  crypto.randomUUID()       1/4  SAME IN EVERY FORK
  crypto.randomBytes(8)     1/4  SAME IN EVERY FORK
  cached session id         1/4  SAME IN EVERY FORK

== clonesafe: distinct values across 4 forks
  Math.random()             4/4  ok
  crypto.randomUUID()       4/4  ok
  crypto.randomBytes(8)     4/4  ok
  cached session id         4/4  ok
```

## Limits

- **Inside OpenSSL.** Randomness that OpenSSL draws for itself (key generation, TLS handshakes) still comes from its in-memory generator.
- **Other runtimes.** Go, Java, Rust and C programs aren't covered. The approach carries over (read the kernel per draw, or reseed on a notice) but isn't written here.
- **Cost.** One kernel read per draw: under a microsecond (`Math.random()` goes from about 5 ns to 740 ns). Fine for anything but a hot loop.

## Under Snapreacher

You don't need `clonesafed` there: guestd serves the same socket (`/run/snapreacher/clone.sock`) and sends the notice itself, before the clone's pending model call is answered. Snapreacher's boot script sets both preloads for every agent process.

Apache-2.0, like the rest of the repo.
