#!/usr/bin/env bash
# End-to-end on a Virtax node: template → run → fork step 3 with an edited answer.
# Runs inside the Virtax host (L2), with VIRTAX_API / VIRTAX_API_KEY in the env.
set -euo pipefail
cd ~/snapreacher
DATA=${DATA:-$HOME/snapreacher-data}
API=http://127.0.0.1:7780
j() { curl -sf -H 'content-type: application/json' "$@"; }

pkill -f 'apps/snapreacherd/src/main.ts' 2>/dev/null || true
sleep 0.5
SNAPREACHER_PROVIDER=virtax SNAPREACHER_DATA="$DATA" setsid nohup npm run -s gateway >"$HOME/snapreacherd.log" 2>&1 < /dev/null &
for _ in $(seq 50); do curl -sf $API/runs >/dev/null 2>&1 && break; sleep 0.2; done

echo "== template"
TPL=$(j -X POST $API/templates -d '{"agent":"toy-agent"}')
echo "$TPL" | jq -c .
TPL_ID=$(echo "$TPL" | jq -r .templateId)

echo "== run (step 3 answers 500 upstream)"
RUN=$(j -X POST $API/runs -d "{\"templateId\":\"$TPL_ID\",\"task\":{\"goal\":\"check the service\",\"checkUrl\":\"https://httpbin.org/status/500\"}}")
echo "$RUN" | jq -c .
BR=$(echo "$RUN" | jq -r .branchId); M=$(echo "$RUN" | jq -r .machineId)

result() { # machine → result.json, waiting for the agent to finish
  for _ in $(seq 150); do
    r=$(curl -sf "$API/machines/$1/file?path=/opt/agent/result.json" | jq -r .content) && [ -n "$r" ] && { echo "$r"; return; }
    sleep 0.2
  done
  echo "no result from $1"; return 1
}
echo "-- result"; result "$M" | jq -c .
echo "-- steps"
curl -sf $API/branches/$BR/steps | jq -r '.[] | "#\(.seq) \(.kind) \(.method) \(.url) → \(.response_status) [\(.response_source)] point=\(.point_id != null) hold=\(.hold_ms)ms upstream=\(.upstream_ms)ms"'

echo "== fork step 3 with an edited 200"
OK=$(printf '{"status":"ok"}' | base64 -w0)
FORK=$(j -X POST $API/forks -d "{\"branchId\":\"$BR\",\"seq\":3,\"policy\":{\"mode\":\"edited\",\"parentBranchId\":\"$BR\",\"then\":\"live\",\"edits\":{\"3\":{\"status\":200,\"headers\":{\"content-type\":\"application/json\"},\"bodyB64\":\"$OK\"}}}}")
echo "$FORK" | jq -c .
FBR=$(echo "$FORK" | jq -r .branchId); FM=$(echo "$FORK" | jq -r .machineId)
echo "-- result"; result "$FM" | jq -c .
echo "-- steps"
curl -sf $API/branches/$FBR/steps | jq -r '.[] | "#\(.seq) \(.kind) \(.method) \(.url) → \(.response_status) [\(.response_source)] diverged=\(.diverged) hold=\(.hold_ms)ms"'

echo "== replay main from the start (recorded answers while they match)"
REP=$(j -X POST $API/replays -d "{\"branchId\":\"$BR\"}")
echo "$REP" | jq -c .
RBR=$(echo "$REP" | jq -r .branchId); RM=$(echo "$REP" | jq -r .machineId)
echo "-- result"; result "$RM" | jq -c '{ok, runToken}'
echo "-- diff main vs replay"
curl -sf "$API/diff?a=$BR&b=$RBR" | jq -r '"first divergence: \(.firstDivergence)", (.rows[] | "#\(.seq) \(.verdict) \((.requestPaths + .responsePaths) | join(" "))")'
echo "-- diff main vs edited fork"
curl -sf "$API/diff?a=$BR&b=$FBR" | jq -r '"first divergence: \(.firstDivergence)", (.rows[] | "#\(.seq) \(.verdict) \((.requestPaths + .responsePaths) | join(" "))")'

echo "== gateway log"
grep -E 'clone|template|run |fork' "$HOME/snapreacherd.log" | tail -20
