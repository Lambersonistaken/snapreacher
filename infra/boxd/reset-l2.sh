#!/usr/bin/env bash
# Runs INSIDE L2. Stops snapreacherd and removes everything it made: sr-* machines
# (with disks) and networks, and every Point (Points have no names). Test data only.
pkill -f 'apps/snapreacherd/src/main.ts' 2>/dev/null || true
cd "$(dirname "$0")"
PREFIX=sr- bash ./cleanup.sh | grep -v '^== left' | grep -v '^ID ' || true
for p in $(vx point list --json | jq -r '(.points // .)[] | .id'); do vx point remove "$p" >/dev/null 2>&1 && echo "removed $p"; done
echo "== left"; vx machine list; vx point list | head -3
