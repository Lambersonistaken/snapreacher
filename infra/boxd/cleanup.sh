#!/usr/bin/env bash
# Runs INSIDE L2. Removes machines (with disks), points and networks whose name starts with $PREFIX.
PREFIX="${PREFIX:-rng-}"
for m in $(vx machine list --json | jq -r --arg p "$PREFIX" '.machines[] | select(.name|startswith($p)) | .id'); do
  vx machine stop "$m" --force --wait >/dev/null 2>&1 || true
  vx machine remove "$m" --disks all >/dev/null 2>&1 && echo "removed $m" || echo "could not remove $m"
done
for p in $(vx point list --json | jq -r --arg p "$PREFIX" '(.points // .)[] | select(.name|startswith($p)) | .id'); do vx point remove "$p" >/dev/null 2>&1 && echo "removed $p"; done
for n in $(vx network list --json | jq -r --arg p "$PREFIX" '(.networks // .)[] | select(.name|startswith($p)) | .id'); do vx network remove "$n" >/dev/null 2>&1 && echo "removed $n"; done
for d in $(vx disk list --json 2>/dev/null | jq -r --arg p "$PREFIX" '(.disks // .)[] | select(.name|startswith($p)) | .id' 2>/dev/null); do vx disk remove "$d" >/dev/null 2>&1 && echo "removed $d"; done
echo "== left:"; vx machine list
