#!/usr/bin/env bash
# Clone safety on plain Virtax, no Snapreacher: boot one machine that runs app.mjs twice
# (stock, and with node.cjs preloaded), capture a Point, fork it N times, run
# `clonesafed notify` in each fork, then compare what the forks drew.
#
# Needs vx and jq, with VIRTAX_API / VIRTAX_API_KEY set (as for vx). Run it from anywhere.
set -euo pipefail
N=${N:-4}
IMAGE=${IMAGE:-docker.io/library/node:22-slim}
HERE=$(cd "$(dirname "$0")" && pwd)
CS=$(dirname "$HERE")
TAG="clonesafe-demo-$(date +%s)"
ids=()

cleanup() {
  for m in "${ids[@]}"; do
    vx machine stop "$m" --force --wait >/dev/null 2>&1 || true
    vx machine remove "$m" --disks all >/dev/null 2>&1 || true
  done
  [ -n "${PT:-}" ] && vx point remove "$PT" >/dev/null 2>&1 || true
  [ -n "${NET:-}" ] && vx network remove "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "== one machine from $IMAGE"
NET=$(vx network create --name "$TAG" --json | jq -r .id)
BOOT=$(vx disk from-image "$IMAGE" --name "$TAG-boot" --json | jq -r .id)
vx disk wait "$BOOT" >/dev/null
M=$(vx machine create "$BOOT" --name "$TAG" --memory 1G --net "eth0=$NET" --wait --json -- \
  sh -c 'while [ ! -f /opt/cs/start.sh ]; do sleep 0.1; done; exec sh /opt/cs/start.sh' | jq -r .id)
ids+=("$M")
vx machine fs mkdir "$M" /opt/cs >/dev/null
for f in "$CS/node.cjs" "$CS/clonesafed.mjs" "$HERE/app.mjs" "$HERE/start.sh"; do
  vx machine fs write "$M" "/opt/cs/$(basename "$f").tmp" --input "$f" >/dev/null
  vx machine exec "$M" -- mv "/opt/cs/$(basename "$f").tmp" "/opt/cs/$(basename "$f")" >/dev/null
done
for _ in $(seq 200); do
  vx machine exec "$M" -- sh -c 'test -f /tmp/ready-stock && test -f /tmp/ready-clonesafe' >/dev/null 2>&1 && break
  sleep 0.25
done

echo "== Point, then $N forks"
PT=$(vx machine capture "$M" --name "$TAG-pt" --json | jq -r .id)
vx point wait "$PT" >/dev/null
DISK=$(vx point get "$PT" --json | jq -r '.disks[] | select(.name=="boot") | .disk')
for i in $(seq "$N"); do
  ( c=$(vx disk copy "$DISK" --name "$TAG-copy-$i" --json | jq -r .id); vx disk wait "$c" >/dev/null
    vx machine create "$c" --point "$PT" --name "$TAG-fork-$i" --net "eth0=$NET" --wait --json | jq -r .id > "/tmp/$TAG-$i" ) &
done
wait
forks=()
for i in $(seq "$N"); do forks+=("$(cat "/tmp/$TAG-$i")"); rm -f "/tmp/$TAG-$i"; done
ids+=("${forks[@]}")

echo "== clonesafed notify in each fork"
for f in "${forks[@]}"; do
  vx machine exec "$f" -- node /opt/cs/clonesafed.mjs notify | jq -c '{generation, acked, subscribers, ms}'
  vx machine exec "$f" -- touch /tmp/go >/dev/null
done

for mode in stock clonesafe; do
  : > "/tmp/$TAG-$mode.jsonl"
  for f in "${forks[@]}"; do
    for _ in $(seq 100); do out=$(vx machine exec "$f" -- cat "/tmp/out-$mode" 2>/dev/null) && [ -n "$out" ] && break; sleep 0.1; done
    echo "$out" >> "/tmp/$TAG-$mode.jsonl"
  done
  echo; echo "== $mode: distinct values across $N forks"
  jq -s -r --argjson n "$N" '(.[0] | keys_unsorted[]) as $k | ([.[][$k]] | unique | length) as $u
    | "  \($k | . + (" " * (24 - length)))  \($u)/\($n)  \(if $u == $n then "ok" else "SAME IN EVERY FORK" end)"' "/tmp/$TAG-$mode.jsonl"
  rm -f "/tmp/$TAG-$mode.jsonl"
done
