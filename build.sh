#!/bin/bash
# Builds every program into bin/. Needs Bun 1.5.0 on PATH or in tools/ (scripts/setup.sh).
set -euo pipefail
cd "$(dirname "$0")"
. ./env.sh
mkdir -p bin
# JHarness starts in projects it doesn't trust: neither .env nor bunfig.toml is read there. The host never turns text into code.
SAFE="--no-compile-autoload-dotenv --no-compile-autoload-bunfig"
STRICT="--disallow-code-generation-from-strings=strict"
bun check
# The engine keeps the JIT, so it is always built with `bun build --compile`; the host has nothing to do with it but start it.
bun build --compile --bytecode $SAFE --outfile bin/jharness-engine src/worker/main.ts > /dev/null
bun build --compile $SAFE --outfile bin/jsbox src/cli/jsbox.ts > /dev/null
bun build --compile $SAFE --outfile bin/bench src/cli/bench.ts src/quickjs-thread.ts > /dev/null
bun build --compile --bytecode $SAFE $STRICT --outfile bin/bun-jharness src/cli/bun-jharness.ts > /dev/null
bun build --compile $SAFE --outfile bin/tui src/cli/tui.ts > /dev/null
mkdir -p bin/aot && ln -sf ../jharness-engine bin/aot/jharness-engine
bun compile $SAFE $STRICT --outfile bin/aot/bun-jharness src/cli/bun-jharness.ts > /dev/null
bun build --compile $SAFE --outfile bin/bridge probes/bridge.ts > /dev/null # for the sandbox probe
