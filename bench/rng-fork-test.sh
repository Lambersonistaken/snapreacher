#!/usr/bin/env bash
# Runs INSIDE L2 (needs VIRTAX_API / VIRTAX_API_KEY). Shows which RNG sources
# repeat across forks of one Point when nothing makes the clones safe.
#
# For each runtime (Node, Python): boot a machine whose program warms up its RNGs,
# then waits for /tmp/go. Capture a Point, fork it N times, release every copy at
# the same moment, and compare what each one drew.
set -euo pipefail
N_FORKS="${N_FORKS:-4}"
ms() { date +%s%3N; }

cleanup_smoke() {
  echo "== cleanup: smoke-* machines, points, networks"
  for m in $(vx machine list --json | jq -r '.machines[] | select(.name|startswith("smoke")) | .id'); do
    vx machine stop "$m" --force --wait >/dev/null 2>&1 || true
    vx machine remove "$m" --disks all >/dev/null 2>&1 && echo "  removed $m" || echo "  could not remove $m"
  done
  for p in $(vx point list --json 2>/dev/null | jq -r '(.points // .)[] | select(.name|startswith("smoke")) | .id' 2>/dev/null); do
    vx point remove "$p" >/dev/null 2>&1 && echo "  removed $p" || true
  done
  for n in $(vx network list --json 2>/dev/null | jq -r '(.networks // .)[] | select(.name|startswith("smoke")) | .id' 2>/dev/null); do
    vx network remove "$n" >/dev/null 2>&1 && echo "  removed $n" || true
  done
}

read -r -d '' NODE_PROG <<'JS' || true
const fs = require("fs"), c = require("crypto");
// warm up every source, as a long-running agent would have
Math.random(); c.randomUUID(); c.randomBytes(8); c.randomInt(1e9);
fs.writeFileSync("/tmp/ready", "1");
const t = setInterval(() => {
  if (!fs.existsSync("/tmp/go")) return;
  clearInterval(t);
  const fd = fs.openSync("/dev/urandom", "r"), b = Buffer.alloc(8); fs.readSync(fd, b); fs.closeSync(fd);
  fs.writeFileSync("/tmp/out", JSON.stringify({
    "Math.random": Math.random(),
    "crypto.randomUUID": c.randomUUID(),
    "crypto.randomBytes": c.randomBytes(8).toString("hex"),
    "crypto.randomInt": c.randomInt(1e9),
    "/dev/urandom (control)": b.toString("hex"),
    wall_ms: Date.now(),
  }));
}, 20);
setInterval(() => {}, 1 << 30);
JS

read -r -d '' PY_PROG <<'PY' || true
import random, uuid, tempfile, os, time, json, secrets
random.random(); next(tempfile._get_candidate_names()); uuid.uuid4(); secrets.token_hex(4)
open("/tmp/ready", "w").write("1")
while not os.path.exists("/tmp/go"):
    time.sleep(0.02)
open("/tmp/out", "w").write(json.dumps({
    "random.random": random.random(),
    "tempfile name": next(tempfile._get_candidate_names()),
    "uuid.uuid4": str(uuid.uuid4()),
    "secrets.token_hex": secrets.token_hex(8),
    "os.urandom (control)": os.urandom(8).hex(),
    "wall_ms": int(time.time() * 1000),
}))
while True:
    time.sleep(3600)
PY

run_case() {  # $1 label, $2 image, rest = command
  local label="$1" image="$2"; shift 2
  local suf; suf="rng-$label-$(date +%s)"
  echo; echo "################ $label ($image)"
  local net boot m p disk
  net=$(vx network create --name "$suf" --json | jq -r .id)
  boot=$(vx disk from-image "$image" --name "$suf-boot" --json | jq -r .id)
  vx disk wait "$boot" >/dev/null
  m=$(vx machine create "$boot" --name "$suf" --memory 1G --net "eth0=$net" --wait --json -- "$@" | jq -r .id)
  for _ in $(seq 1 200); do vx machine exec "$m" -- test -f /tmp/ready >/dev/null 2>&1 && break; sleep 0.25; done
  p=$(vx machine capture "$m" --name "$suf-pt" --json | jq -r .id)
  vx point wait "$p" >/dev/null
  disk=$(vx point get "$p" --json | jq -r '.disks[] | select(.name=="boot") | .disk')

  local ids=()
  for i in $(seq 1 "$N_FORKS"); do
    ( c=$(vx disk copy "$disk" --name "$suf-copy-$i" --json | jq -r .id); vx disk wait "$c" >/dev/null
      vx machine create "$c" --point "$p" --name "$suf-fork-$i" --net "eth0=$net" --wait --json | jq -r .id > "/tmp/$suf-$i" ) &
  done
  wait
  for i in $(seq 1 "$N_FORKS"); do ids+=("$(cat "/tmp/$suf-$i")"); done

  # release all forks at (nearly) the same moment
  local host_go; host_go=$(ms)
  for f in "${ids[@]}"; do vx machine exec "$f" -- touch /tmp/go >/dev/null & done; wait

  : > "/tmp/$suf.jsonl"
  for f in "${ids[@]}"; do
    for _ in $(seq 1 100); do out=$(vx machine exec "$f" -- cat /tmp/out 2>/dev/null) && [ -n "$out" ] && break; sleep 0.1; done
    echo "$out" >> "/tmp/$suf.jsonl"
  done

  echo "forks: $N_FORKS   host release at $host_go ms"
  jq -s -r --argjson n "$N_FORKS" --argjson go "$host_go" '
    (.[0] | keys_unsorted | map(select(. != "wall_ms"))) as $ks
    | ($ks[] as $k | [.[][$k]] | (unique | length) as $u
       | "  \($k | .[0:26] | . + (" " * (26 - length)))  distinct \($u)/\($n)  \(if $u == 1 then "SAME IN EVERY FORK" elif $u < $n then "PARTIAL COLLISION" else "ok" end)   e.g. \(.[0])"),
    "  guest clock - host release (ms): \([.[].wall_ms - $go] | map(tostring) | join(", "))"
  ' "/tmp/$suf.jsonl"
}

cleanup_smoke
run_case node docker.io/library/node:22-slim node -e "$NODE_PROG"
run_case python docker.io/library/python:3.12-slim python3 -c "$PY_PROG"
