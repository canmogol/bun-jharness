#!/bin/bash
# Fetches everything into tools/ and third_party/: no root, nothing installed on the system.
# Needs: git, curl, unzip, Python 3, Node with npm, bubblewrap 0.8+, tmux, a C compiler, systemd (for memory limits).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p tools/dl third_party work bin results
if [ ! -d third_party/jharness ]; then git clone -q -c advice.detachedHead=false --depth 1 --branch v0.0.4 https://github.com/canmogol/jharness.dev third_party/jharness; fi
[ "$(git -C third_party/jharness rev-parse HEAD)" = a52a4c029103d70088343629bbf6dc7b2b0b7f7b ] || { echo "JHarness is not at v0.0.4"; exit 1; }
if [ ! -x tools/bun-linux-x64/bun ]; then
  curl -fsSL -o tools/dl/bun.zip https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-x64.zip
  echo "$(cat scripts/bun.sha256)  tools/dl/bun.zip" | sha256sum -c --quiet
  unzip -qo tools/dl/bun.zip -d tools
fi
. ./env.sh
bun --version
bun install --frozen-lockfile
[ -d work/ajv/node_modules ] || (mkdir -p work/ajv && cd work/ajv && npm init -y >/dev/null && npm install --silent --ignore-scripts --no-audit --no-fund ajv@8.17.1)
bwrap --ro-bind / / --unshare-all true || { echo "bubblewrap can't create namespaces: see docs/user-guide.md in third_party/jharness"; exit 1; }
systemd-run --user --scope -q true || { echo "no systemd user session: the hard memory limit needs one"; exit 1; }
echo ready
