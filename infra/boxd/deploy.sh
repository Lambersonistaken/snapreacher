#!/usr/bin/env bash
# Run on your laptop. Ships the working tree (no node_modules, data or .git) to
# L2 at ~/snapreacher and installs dependencies there.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
MACHINE="${BOXD_MACHINE:-sure-wind}"
SSH_L2='ssh -q -i ~/.ssh/l2 -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null ubuntu@127.0.0.1'
SCP_L2='scp -q -i ~/.ssh/l2 -P 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null'

tarball=$(mktemp -t snapreacher.XXXXXX).tgz
COPYFILE_DISABLE=1 tar --no-xattrs -C "$ROOT" --exclude=node_modules --exclude=data --exclude=.git --exclude='*.sqlite*' --exclude=dist -czf "$tarball" .
echo "shipping $(du -h "$tarball" | cut -f1) to $MACHINE → L2"
boxd machine cp "$tarball" "$MACHINE:snapreacher.tgz" >/dev/null
rm -f "$tarball"

boxd machine exec "$MACHINE" --timeout 900 -- "$SCP_L2 ~/snapreacher.tgz ubuntu@127.0.0.1:snapreacher.tgz && $SSH_L2 'bash -s'" <<'EOF'
set -euo pipefail
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - >/dev/null
  sudo apt-get install -y -qq nodejs >/dev/null
fi
mkdir -p ~/snapreacher && tar -C ~/snapreacher -xzf ~/snapreacher.tgz && rm ~/snapreacher.tgz
cd ~/snapreacher && npm install --no-audit --no-fund --loglevel=error >/dev/null && npm run -s build:guest && npm run -s build -w @snapreacher/web >/dev/null
echo "L2: node $(node -v), snapreacher deployed to ~/snapreacher"
EOF
