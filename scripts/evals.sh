#!/bin/bash
# Step B: JHarness's own eval runner with recorded replies, on the Bun program and on JHarness; then their logs side by side.
set -euo pipefail
cd "$(dirname "$0")/.."
. ./env.sh
T=$(ls third_party/jharness/evals/tasks | grep -v -E 'mcp-exchange-rate|subagents-' | paste -sd,)
rm -rf work/logs-bun work/logs-jh
python3 third_party/jharness/scripts/eval.py "$PWD/bin/bun-jharness" --replay --tasks "$T" --out results/eval-bun.json --logs-all --logs work/logs-bun | grep -v ' ran '
python3 third_party/jharness/scripts/eval.py "$PWD/bin/aot/bun-jharness" --replay --tasks "$T" --out results/eval-bun-aot.json | tail -1
python3 third_party/jharness/scripts/eval.py "$PWD/tools/jharness/jharness" --replay --tasks "$T" --out results/eval-jharness.json --logs-all --logs work/logs-jh | tail -1
python3 scripts/compare-logs.py > results/compare-logs.txt; tail -1 results/compare-logs.txt
node scripts/schema-check.cjs work/logs-bun
python3 scripts/api-compare.py | tee work/api-compare.txt | tail -1
python3 scripts/esc-dropin.py | tee work/esc-dropin.txt | tail -1
python3 scripts/exit-codes.py | tail -2
