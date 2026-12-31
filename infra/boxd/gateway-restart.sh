#!/usr/bin/env bash
# Restart snapreacherd on L2 (after a deploy, or after the boxd machine wakes up).
# Runs on L2; from the Mac: infra/boxd/l2-run.sh infra/boxd/gateway-restart.sh
set -euo pipefail
cd ~/snapreacher
pkill -f 'apps/snapreacherd/src/main.ts' 2>/dev/null || true
sleep 0.5
SNAPREACHER_PROVIDER=virtax SNAPREACHER_DATA="${DATA:-$HOME/snapreacher-data}" setsid nohup npm run -s gateway >"$HOME/snapreacherd.log" 2>&1 < /dev/null &
for _ in $(seq 50); do curl -sf http://127.0.0.1:7780/runs >/dev/null 2>&1 && break; sleep 0.2; done
curl -sf http://127.0.0.1:7780/runs | jq -r 'length | "snapreacherd up, \(.) runs"'
grep -E 'secrets loaded|is not set' "$HOME/snapreacherd.log" || true
vx machine list 2>/dev/null | head -20 || true
