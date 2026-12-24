#!/usr/bin/env bash
# usage on Mac: l2.sh <local-script>  → copies to sure-wind → L2 and runs it there with vx env set
set -euo pipefail
f="$1"; b=$(basename "$f")
boxd machine cp --mode 755 "$f" sure-wind:"$b" >/dev/null
boxd machine exec sure-wind --timeout 1800 -- "scp -q -i ~/.ssh/l2 -P 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null ~/$b ubuntu@127.0.0.1:$b && ssh -q -i ~/.ssh/l2 -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null ubuntu@127.0.0.1 'export PATH=\$HOME/.local/bin:\$PATH VIRTAX_API=10.0.2.15; export VIRTAX_API_KEY=\$(cat ~/virtax-cluster/.virtax-state/api-key); bash ~/$b 2>&1'"
