#!/bin/sh
# Runs inside the agent machine (written there by the orchestrator, docs/spec.md §4).
# 1. start guestd; 2. point every runtime at its proxy and CA; 3. mark the machine warm;
# 4. wait for a task. The template Point is captured while it waits here, so every run
#    and every fork starts from this exact state.
set -eu
. /opt/snapreacher/env
export SNAPREACHER_CA_DIR=/opt/snapreacher/ca

node /opt/snapreacher/guestd.cjs >>/var/log/guestd.log 2>&1 &

until node -e 'require("net").connect(8080,"127.0.0.1").on("connect",()=>process.exit(0)).on("error",()=>process.exit(1))' 2>/dev/null; do
  sleep 0.1
done

CA=/opt/snapreacher/ca/ca.pem
export HTTPS_PROXY=http://127.0.0.1:8080 HTTP_PROXY=http://127.0.0.1:8080 https_proxy=http://127.0.0.1:8080 http_proxy=http://127.0.0.1:8080
export NO_PROXY="" no_proxy=""
export NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS="$CA" SSL_CERT_FILE="$CA" REQUESTS_CA_BUNDLE="$CA" CURL_CA_BUNDLE="$CA"

touch /opt/snapreacher/warm
while [ ! -f /opt/snapreacher/task.json ]; do sleep 0.05; done

# Entry: task.entry, else agent.mjs, else agent.py
ENTRY=$(node -e 'process.stdout.write(require("/opt/snapreacher/task.json").entry || "")')
if [ -z "$ENTRY" ]; then
  if [ -f /opt/agent/agent.mjs ]; then ENTRY=agent.mjs; else ENTRY=agent.py; fi
fi

# Clone safety in every agent process (docs/spec.md §6), unless this is a "stock" run for the evaluation.
CS=/opt/snapreacher/clonesafe
if [ ! -f /opt/snapreacher/clonesafe-off ]; then
  export NODE_OPTIONS="--require $CS/node.cjs${NODE_OPTIONS:+ $NODE_OPTIONS}"
  export PYTHONPATH="$CS/python${PYTHONPATH:+:$PYTHONPATH}"
fi

# The agent is not exec'd: when it exits the machine stays up, so its results can be read and its steps forked.
cd /opt/agent
set +e
case "$ENTRY" in
  *.py) python3 -u "/opt/agent/$ENTRY" /opt/snapreacher/task.json >>/var/log/agent.log 2>&1 ;;
  *) node "/opt/agent/$ENTRY" /opt/snapreacher/task.json >>/var/log/agent.log 2>&1 ;;
esac
echo $? > /opt/agent/exit-code
exec sleep infinity
