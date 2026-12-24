#!/usr/bin/env bash
# Runs INSIDE L2 (the Virtax host). M0 smoke test: boot a machine, capture a
# Point, fork it, and time each step. Commands follow docs.virtax.dev quickstart
# and build/fork.
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
cd ~/virtax-cluster

command -v vx >/dev/null || curl -fsSL https://storage.googleapis.com/virtax-releases/install-vx.sh | sh
command -v jq >/dev/null || sudo apt-get install -y -qq jq >/dev/null
export VIRTAX_API=10.0.2.15
export VIRTAX_API_KEY="$(cat .virtax-state/api-key)"

ms() { date +%s%3N; }
t() { local s; s=$(ms); "$@"; echo "  ⏱ $(( $(ms) - s )) ms" >&2; }

echo "== nodes"; vx node list

SUF=$(date +%s)
echo "== network + boot disk"
NET=$(vx network create --name "smoke-$SUF" --json | jq -r .id)
BOOT=$(vx disk from-image docker.io/library/busybox:1.37 --name "smoke-boot-$SUF" --json | jq -r .id)
t vx disk wait "$BOOT"

echo "== machine create (cold boot)"
s=$(ms)
M=$(vx machine create "$BOOT" --name "smoke-$SUF" --net "eth0=${NET}" --wait --json -- sh -c 'i=0; while true; do i=$((i+1)); echo $i > /tmp/counter; sleep 0.1; done' | jq -r .id)
echo "  ⏱ cold boot: $(( $(ms) - s )) ms  machine=$M"
sleep 2

echo "== capture point"
s=$(ms)
P=$(vx machine capture "$M" --name "smoke-pt-$SUF" --json | jq -r .id)
echo "  ⏱ capture returned: $(( $(ms) - s )) ms  point=$P"
s=$(ms); vx point wait "$P"; echo "  ⏱ point ready: $(( $(ms) - s )) ms"
vx point get "$P"

echo "== fork from point"
DISK=$(vx point get "$P" --json | jq -r '.disks[] | select(.name=="boot") | .disk')
echo "  point boot disk: $DISK"
fork() {  # $1 = suffix; prints machine id
  local c
  c=$(vx disk copy "$DISK" --name "smoke-copy-$SUF-$1" --json | jq -r .id)
  vx disk wait "$c" >/dev/null
  vx machine create "$c" --point "$P" --name "smoke-fork-$SUF-$1" --net "eth0=${NET}" --wait --json | jq -r .id
}
s=$(ms); F1=$(fork a); echo "  ⏱ fork (disk copy + start from point): $(( $(ms) - s )) ms  machine=$F1"

echo "== 3 parallel forks"
s=$(ms)
for x in b c d; do fork "$x" > "/tmp/fork-$x" & done; wait
echo "  ⏱ 3 parallel forks: $(( $(ms) - s )) ms  machines: $(cat /tmp/fork-b /tmp/fork-c /tmp/fork-d | tr '\n' ' ')"

echo "== machines"; vx machine list
echo "== vx machine subcommands"; vx machine --help | sed -n '/Commands:/,/Options:/p'
