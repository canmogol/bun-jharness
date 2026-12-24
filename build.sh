#!/bin/bash
# Builds every program into bin/. Needs Bun 1.5.0 on PATH or in tools/ (scripts/setup.sh).
set -euo pipefail
cd "$(dirname "$0")"
. ./env.sh
mkdir -p bin
SAFE="--no-compile-autoload-dotenv --no-compile-autoload-bunfig"
bun check
bun build --compile --bytecode --minify-syntax $SAFE --outfile bin/jharness-engine src/worker/main.ts > /dev/null
for p in "$@"; do bun build --compile $SAFE --outfile "bin/$p" "src/cli/$p.ts" > /dev/null; done
