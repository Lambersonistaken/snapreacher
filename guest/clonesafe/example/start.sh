#!/bin/sh
# What the demo machine runs: clonesafed first, then the same program twice.
node /opt/cs/clonesafed.mjs serve &
sleep 0.3
node /opt/cs/app.mjs stock &
NODE_OPTIONS="--require /opt/cs/node.cjs" node /opt/cs/app.mjs clonesafe &
wait
