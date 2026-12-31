#!/usr/bin/env bash
# What restarting from step N saves, against running the agent again from the start.
# Runs inside the Virtax host (L2) with snapreacherd up (infra/boxd/gateway-restart.sh).
#
#   BRANCH=<a finished branch>  bench/restart-vs-rerun.sh
#
# For every step N of the branch it reads, from what was recorded:
#   - how long the agent took to get from step 1 to step N (model calls, tools, tests),
#   - the tokens of the model calls before step N.
# A rerun has to spend both again (and the model may not even come back to step N).
# Then it restarts the branch from a few steps for real, with the recorded answers
# (no API cost), and times how long the machine takes to be back at that step.
set -euo pipefail
API=${API:-http://127.0.0.1:7780}
BRANCH=${BRANCH:?set BRANCH to a finished branch id}
AT=${AT:-"2 5 9"}

STEPS=$(curl -sf "$API/branches/$BRANCH/steps")
N=$(echo "$STEPS" | jq length)

usage_of() { # response artifact → "prompt cached completion"
  curl -sf "$API/artifacts/$1?plain=1" | jq -r '.bodyB64' | base64 -d 2>/dev/null \
    | jq -r '[.usage.prompt_tokens // .usage.input_tokens // 0,
              .usage.prompt_tokens_details.cached_tokens // .usage.cache_read_input_tokens // 0,
              .usage.completion_tokens // .usage.output_tokens // 0] | @tsv' 2>/dev/null || echo "0	0	0"
}

declare -A fork_ms
for at in $AT; do
  [ "$at" -le "$N" ] || continue
  F=$(curl -sf -H 'content-type: application/json' -X POST "$API/forks" \
    -d "{\"branchId\":\"$BRANCH\",\"seq\":$at,\"policy\":{\"mode\":\"recorded\",\"parentBranchId\":\"$BRANCH\"}}")
  fork_ms[$at]=$(echo "$F" | jq -r .forkMs)
  sleep 2
  curl -sf -X DELETE "$API/machines/$(echo "$F" | jq -r .machineId)" >/dev/null || true
done

t1=$(echo "$STEPS" | jq '.[0].started_at')
prompt=0; cached=0; completion=0
echo "| Restart at step | Agent time to get there | Tokens before it (input / of which cached / output) | Restart measured |"
echo "|---|---|---|---|"
for i in $(seq 1 "$N"); do
  s=$(echo "$STEPS" | jq ".[$((i - 1))]")
  before=$(( $(echo "$s" | jq .started_at) - t1 ))
  printf '| %d | %.1f s | %d / %d / %d | %s |\n' "$i" "$(awk "BEGIN{print $before/1000}")" "$prompt" "$cached" "$completion" \
    "${fork_ms[$i]:+${fork_ms[$i]} ms}"
  art=$(echo "$s" | jq -r '.response_artifact // empty')
  if [ -n "$art" ] && [ "$(echo "$s" | jq -r .kind)" = llm ]; then
    read -r p c o < <(usage_of "$art")
    prompt=$((prompt + p)); cached=$((cached + c)); completion=$((completion + o))
  fi
done
last=$(echo "$STEPS" | jq '.[-1].finished_at')
echo
printf 'Whole run: %.1f s of agent time, %d input tokens (%d cached), %d output tokens.\n' \
  "$(awk "BEGIN{print ($last-$t1)/1000}")" "$prompt" "$cached" "$completion"
