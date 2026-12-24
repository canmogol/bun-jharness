#!/bin/bash
# The program and engine numbers next to JHarness's, with its own perf-bench.py, 20 runs each; memory with the worker; size; build time.
set -euo pipefail
cd "$(dirname "$0")/.."
. ./env.sh
P=third_party/jharness/scripts/perf-bench.py
q() { echo "== $1"; python3 scripts/quiet.py; }
# `bun build --compile` without --bytecode, to see what bytecode brings
mkdir -p bin/plain && ln -sf ../jharness-engine bin/plain/jharness-engine
F="--no-compile-autoload-dotenv --no-compile-autoload-bunfig --disallow-code-generation-from-strings=strict"
bun build --compile $F --outfile bin/plain/bun-jharness src/cli/bun-jharness.ts > /dev/null
q "JHarness";                            python3 $P measure-cli tools/jharness/jharness --runs 20 --out results/cli-jharness.json
q "Bun, bun build --compile --bytecode"; python3 $P measure-cli bin/bun-jharness --runs 20 --out results/cli-bun-bytecode.json
q "Bun, bun build --compile";            python3 $P measure-cli bin/plain/bun-jharness --runs 20 --out results/cli-bun-plain.json
q "Bun, bun compile";                    python3 $P measure-cli bin/aot/bun-jharness --runs 20 --out results/cli-bun-aot.json
q "peak memory of a turn, all processes"; python3 scripts/turn-memory.py jharness=tools/jharness/jharness bun-bytecode=bin/bun-jharness bun-aot=bin/aot/bun-jharness --out results/turn-memory.json
q "JHarness's isolates";                 python3 $P measure-isolates tools/jharness/jharness-smoke --runs 20 --out results/isolates-jharness.json
q "engines";                             bin/bench engines | tee results/engines.json
q "idle engines' memory";                bin/bench memory | tee results/memory.json
q "a whole process to the first result"; python3 scripts/cold.py
q "1,000 api.stat calls in the whole program"; python3 scripts/stat-dropin.py
q "clean builds"
t() { local s=$(date +%s.%N); "${@:2}" > /dev/null 2>&1; python3 -c "import sys; print('%-46s %.2f s' % (sys.argv[1], float(sys.argv[3]) - float(sys.argv[2])))" "$1" "$s" "$(date +%s.%N)"; }
{ t "bun check" bun check
  t "engine, bun build --compile --bytecode" bun build --compile --bytecode --no-compile-autoload-dotenv --no-compile-autoload-bunfig --outfile work/b1 src/worker/main.ts
  t "host, bun build --compile --bytecode" bun build --compile --bytecode $F --outfile work/b2 src/cli/bun-jharness.ts
  t "host, bun compile" bun compile $F --outfile work/b3 src/cli/bun-jharness.ts
  t "unit tests" bun test ./test
  stat -L -c '%n %s bytes' bin/jharness-engine bin/bun-jharness bin/plain/bun-jharness bin/aot/bun-jharness tools/jharness/jharness
  echo "libraries, host (bun compile): $(ldd bin/aot/bun-jharness | awk '{print $1}' | paste -sd' ')"
  echo "libraries, host (bun build): $(ldd bin/bun-jharness | awk '{print $1}' | paste -sd' ')"
  echo "libraries, jharness: $(ldd tools/jharness/jharness | awk '{print $1}' | paste -sd' ')"
} | tee results/build.txt
rm -f work/b1 work/b2 work/b3
