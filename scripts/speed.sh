#!/bin/bash
# Step A6: every speed case, 20 runs each after a first one, one program at a time.
set -euo pipefail
cd "$(dirname "$0")/.."
. ./env.sh
# QuickJS runs from source: its .wasm file isn't packed into a compiled program by itself.
Q="bun src/cli/bench.ts"
q() { echo "== $1"; python3 scripts/quiet.py; }
q "JHarness"; python3 scripts/jh-speed.py --runs 20 --rounds 1000 --out results/speed-jharness.json
q "the locked worker"; bin/bench speed --engine worker > results/speed-worker.json
q "node:vm in the host's process"; bin/bench speed --engine vm > results/speed-vm.json
q "QuickJS in WebAssembly, 20 rounds of the loop"; $Q speed --engine quickjs --rounds 20 > results/speed-quickjs.json
q "the worker, 20 rounds"; bin/bench speed --engine worker --rounds 20 --only loop > results/speed-worker-loop20.json
q "QuickJS, the whole loop once"; $Q speed --engine quickjs --rounds 1000 --runs 0 --only loop > results/speed-quickjs-loop1000.json
q "QuickJS, one case of each limit"; $Q quickjs-limits > results/quickjs-limits.json
q "16 busy engines"; bin/bench load --busy 16 | tee results/load.json
