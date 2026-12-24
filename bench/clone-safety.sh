#!/usr/bin/env bash
# Clone-safety evaluation (docs/spec.md §6). Runs inside the Virtax host (L2),
# with VIRTAX_API / VIRTAX_API_KEY in the env, after infra/boxd/deploy.sh.
#
# For each runtime (Node, Python) and each mode (stock, clone-safe):
#   run the probe agent → it blocks on call 1 while a Point is captured →
#   wait POINT_AGE seconds → fork call 1 N times in parallel → compare what the
#   sibling forks drew after the fork, and how far off their clocks were.
set -euo pipefail
N=${N:-4}
POINT_AGE=${POINT_AGE:-20}
IMAGE=${IMAGE:-docker.io/library/node:22}
OUT=${OUT:-$HOME/clone-safety-$(date +%Y%m%d-%H%M%S)}
API=http://127.0.0.1:7780
mkdir -p "$OUT"
cd ~/snapreacher
j() { curl -sf -H 'content-type: application/json' "$@"; }

pkill -f 'apps/snapreacherd/src/main.ts' 2>/dev/null || true
sleep 0.5
SNAPREACHER_PROVIDER=virtax SNAPREACHER_DATA="$OUT/data" setsid nohup npm run -s gateway >"$OUT/snapreacherd.log" 2>&1 < /dev/null &
for _ in $(seq 50); do curl -sf $API/runs >/dev/null 2>&1 && break; sleep 0.2; done

result() { # machine → result.json once the probe wrote it
  for _ in $(seq 200); do
    r=$(curl -sf "$API/machines/$1/file?path=/opt/agent/result.json" | jq -r .content) && [ -n "$r" ] && { echo "$r"; return; }
    sleep 0.2
  done
  echo "{}"
}

echo "== template ($IMAGE, probe agent)"
TPL=$(j -X POST $API/templates -d "{\"agent\":\"probe\",\"image\":\"$IMAGE\"}")
echo "$TPL" | jq -c .timings
TPL_ID=$(echo "$TPL" | jq -r .templateId)
TPL_M=$(echo "$TPL" | jq -r .machineId)

for entry in agent.mjs agent.py; do
  for safe in false true; do
    [ "$entry" = agent.mjs ] && rt=node || rt=python
    tag="$rt-$([ $safe = true ] && echo safe || echo stock)"
    echo; echo "== $rt, clone safety $safe"
    RUN=$(j -X POST $API/runs -d "{\"templateId\":\"$TPL_ID\",\"cloneSafe\":$safe,\"task\":{\"entry\":\"$entry\"}}")
    BR=$(echo "$RUN" | jq -r .branchId); M=$(echo "$RUN" | jq -r .machineId)
    result "$M" > "$OUT/$tag-original.json"
    echo "  original: $(jq -c '{cloneSafe, runtime}' "$OUT/$tag-original.json")"
    echo "  waiting ${POINT_AGE}s so the Point is older than the forks"
    sleep "$POINT_AGE"

    : > "$OUT/$tag-forks.jsonl"
    pids=()
    for i in $(seq "$N"); do
      ( F=$(j -X POST $API/forks -d "{\"branchId\":\"$BR\",\"seq\":1,\"policy\":{\"mode\":\"recorded\",\"parentBranchId\":\"$BR\"}}")
        echo "$F" > "$OUT/$tag-fork-$i.meta" ) & pids+=($!)
    done
    wait "${pids[@]}"
    for i in $(seq "$N"); do
      FB=$(jq -r .branchId "$OUT/$tag-fork-$i.meta"); FM=$(jq -r .machineId "$OUT/$tag-fork-$i.meta")
      r=$(result "$FM")
      answered=$(curl -sf $API/branches/$FB/steps | jq '[.[] | select(.seq == 1)][0].finished_at')
      clone=$(curl -sf $API/branches/$FB/clones | jq -c '.[-1].report')
      echo "$r" | jq -c --argjson answered "$answered" --argjson clone "$clone" --arg fork "$(jq -r .forkMs "$OUT/$tag-fork-$i.meta")" \
        '. + {clockErrorMs: (if .wallMs and $answered then .wallMs - $answered else null end), clone: $clone, forkMs: ($fork|tonumber)}' >> "$OUT/$tag-forks.jsonl"
      curl -sf -X DELETE "$API/machines/$FM" >/dev/null || true
    done
    curl -sf -X DELETE "$API/machines/$M" >/dev/null || true

    jq -s -r --argjson n "$N" '
      def row($k; $vals): ($vals | unique | length) as $u
        | "  \($k | . + (" " * ([30 - length, 1] | max)))  \($u)/\($n) distinct  \(if $u == 1 then "SAME IN EVERY FORK" elif $u < $n then "PARTIAL" else "ok" end)";
      (.[0].drawn | keys_unsorted[]) as $k | row($k; [.[].drawn[$k]])' "$OUT/$tag-forks.jsonl"
    jq -s -r --argjson n "$N" '(.[0].expectSame | keys_unsorted[]) as $k | ([.[].expectSame[$k]] | unique | length) as $u
      | "  \($k | . + (" " * ([30 - length, 1] | max)))  \($u)/\($n) distinct  \(if $u == 1 then "same, as it must be" else "CHANGED (wrong)" end)"' "$OUT/$tag-forks.jsonl"
    jq -s -r '"  clock on waking (skew)          \([.[].clone.clockSkewMs] | map(tostring) | join(", ")) ms",
              "  answer → agent past fork point  \([.[].clockErrorMs] | map(tostring) | join(", ")) ms",
              "  acks / subscribers              \([.[] | "\(.clone.acked)/\(.clone.subscribers)"] | join(", "))",
              "  clone safety before resend      \([.[].clone.ms] | map(tostring) | join(", ")) ms",
              "  fork                            \([.[].forkMs] | map(tostring) | join(", ")) ms"' "$OUT/$tag-forks.jsonl"
  done
done

curl -sf -X DELETE "$API/machines/$TPL_M" >/dev/null || true
echo; echo "raw results: $OUT"
