#!/usr/bin/env bash
# The coding agent on a Virtax node: template → run → fork a mid-run step live → diff.
#
# Runs on the Virtax host (L2), with VIRTAX_API / VIRTAX_API_KEY in the env (infra/boxd/l2-run.sh sets them).
# The API key is read by snapreacherd from ~/.snapreacher/secrets.env (infra/boxd/README.md, section 5);
# it never enters the agent's machine, which only ever sends a placeholder.
#
#   LLM=anthropic   or openai: which model API the agent calls
#   FORK_AT=3       which step to fork (a model call) for a second attempt from the same moment
#   TASK='{}'       the task JSON, e.g. '{"effort":"low"}' or '{"model":"gpt-5.4"}'; LLM is merged in
set -euo pipefail
cd ~/snapreacher
DATA=${DATA:-$HOME/snapreacher-data}
API=http://127.0.0.1:7780
FORK_AT=${FORK_AT:-3}
LLM=${LLM:-anthropic}
TASK=$(echo "${TASK:-"{}"}" | jq -c --arg llm "$LLM" '. + {llm: $llm}')
KEY=$([ "$LLM" = openai ] && echo OPENAI_API_KEY || echo ANTHROPIC_API_KEY)
j() { curl -sf -H 'content-type: application/json' "$@"; }

grep -qs "^$KEY=" ~/.snapreacher/secrets.env || echo "warning: $KEY is not in ~/.snapreacher/secrets.env: the model calls will fail with 401"

# restart, so the gateway reads the secrets file
pkill -f 'apps/snapreacherd/src/main.ts' 2>/dev/null || true
sleep 0.5
SNAPREACHER_PROVIDER=virtax SNAPREACHER_DATA="$DATA" setsid nohup npm run -s gateway >"$HOME/snapreacherd.log" 2>&1 < /dev/null &
for _ in $(seq 50); do curl -sf $API/runs >/dev/null 2>&1 && break; sleep 0.2; done
grep -E 'secrets loaded|is not set' "$HOME/snapreacherd.log" || true

echo "== template (coding-agent)"
TPL=$(j -X POST $API/templates -d '{"agent":"coding-agent"}')
echo "$TPL" | jq -c .
TPL_ID=$(echo "$TPL" | jq -r .templateId)

result() { # machine → result.json, waiting up to 10 min for the agent to finish
  for _ in $(seq 600); do
    r=$(curl -sf "$API/machines/$1/file?path=/opt/agent/result.json" | jq -r .content) && [ -n "$r" ] && { echo "$r"; return; }
    sleep 1
  done
  echo "no result from $1"; return 1
}
steps() {
  curl -sf "$API/branches/$1/steps" | jq -r '.[] | "#\(.seq) \(.response_status) [\(.response_source)\(if .inherited_from then ", inherited" else "" end)] hold=\(.hold_ms)ms upstream=\(.upstream_ms)ms · \(.summary.ask // "") → \(.summary.answer // "")"'
}

echo "== run"
RUN=$(j -X POST $API/runs -d "{\"templateId\":\"$TPL_ID\",\"task\":$TASK}")
echo "$RUN" | jq -c .
BR=$(echo "$RUN" | jq -r .branchId); M=$(echo "$RUN" | jq -r .machineId)
echo "-- result"; result "$M" | jq -c 'del(.summary)'
echo "-- steps"; steps "$BR"

echo "== fork step $FORK_AT live: a second attempt from the same moment"
FORK=$(j -X POST $API/forks -d "{\"branchId\":\"$BR\",\"seq\":$FORK_AT,\"policy\":{\"mode\":\"live\"}}")
echo "$FORK" | jq -c .
FBR=$(echo "$FORK" | jq -r .branchId); FM=$(echo "$FORK" | jq -r .machineId)
echo "-- result"; result "$FM" | jq -c 'del(.summary)'
echo "-- steps"; steps "$FBR"

echo "-- diff main vs fork"
curl -sf "$API/diff?a=$BR&b=$FBR" | jq -r '"first divergence: \(.firstDivergence)", (.rows[] | "#\(.seq) \(.verdict)")'
echo "-- clone report"
curl -sf "$API/branches/$FBR/clones" | jq -c '.[] | {generation, resent: .resent_seqs_json, report}'
echo "UI: run infra/boxd/ui-tunnel.sh on the Mac, then open http://127.0.0.1:7780/#run=$(echo "$RUN" | jq -r .runId)&branch=$FBR"
