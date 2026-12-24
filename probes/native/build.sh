#!/bin/bash
# Builds openat2.node with the system's C compiler and Node's own header.
set -euo pipefail
cd "$(dirname "$0")"
cc -O2 -Wall -Wextra -Werror -fPIC -shared -I "$(dirname "$(dirname "$(realpath "$(command -v node)")")")/include/node" -o openat2.node openat2.c
