#!/usr/bin/env bash
# Installs the repo's git hooks. Run once after cloning: scripts/install-hooks.sh
set -euo pipefail
root=$(git rev-parse --show-toplevel)
ln -sf ../../scripts/check-secrets.sh "$root/.git/hooks/pre-commit"
chmod +x "$root/scripts/check-secrets.sh"
echo "pre-commit secret check installed"
