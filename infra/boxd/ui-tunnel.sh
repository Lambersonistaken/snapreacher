#!/usr/bin/env bash
# Run on your laptop: forwards localhost:7780 to snapreacherd inside L2
# (laptop → boxd machine → L2), so the UI opens at http://127.0.0.1:7780.
# Nothing is published: both hops are SSH port forwards to loopback.
set -euo pipefail
MACHINE="${BOXD_MACHINE:-sure-wind}"
PORT="${PORT:-7780}"
echo "UI: http://127.0.0.1:$PORT  (Ctrl-C to close)"
exec ssh -o ExitOnForwardFailure=yes -L "$PORT:127.0.0.1:$PORT" "$MACHINE.boxd" \
  "ssh -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i ~/.ssh/l2 -p 2222 -L $PORT:127.0.0.1:$PORT -N ubuntu@127.0.0.1"
