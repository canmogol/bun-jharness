# Source this from bash: the spike's own Bun, and its caches inside this folder.
SPIKE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export SPIKE BUN_INSTALL=$SPIKE/tools/bun PATH=$SPIKE/tools/bun-linux-x64:$PATH
