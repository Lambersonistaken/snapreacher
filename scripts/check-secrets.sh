#!/usr/bin/env bash
# Blocks a commit when staged changes look like they contain a secret.
# Installed as .git/hooks/pre-commit by scripts/install-hooks.sh.
# This is a safety net, not a guarantee: secrets belong in env vars on the host, never in the repo.
set -euo pipefail

PATTERNS='(bxd_[A-Za-z0-9]{8,}|sk-(ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abposr]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(api[_-]?key|secret|token|password)["'\'' ]*[:=][ ]*["'\''][^"'\''$<{ ]{12,}["'\''])'
FORBIDDEN_FILES='(^|/)(\.env(\..*)?|.*\.pem|.*\.key|id_(rsa|ed25519)(\.pub)?|api-key|\.virtax-state/.*|ca/.*)$'

fail=0
while IFS= read -r f; do
  [ -z "$f" ] && continue
  if [[ "$f" =~ $FORBIDDEN_FILES ]] && [[ "$f" != *.example ]]; then
    echo "✗ refusing to commit secret-looking file: $f"; fail=1
  fi
done < <(git diff --cached --name-only --diff-filter=ACM)

if git diff --cached -U0 --diff-filter=ACM | grep -E '^\+' | grep -v '^+++' | grep -nE "$PATTERNS" >/dev/null; then
  echo "✗ staged changes contain something that looks like a secret:"
  git diff --cached -U0 --diff-filter=ACM | grep -E '^\+' | grep -v '^+++' | grep -nE "$PATTERNS" | sed -E 's/(.{12}).*/\1… (redacted)/'
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  echo "Commit blocked. Move the value to an env var, or unstage the file."
  exit 1
fi
