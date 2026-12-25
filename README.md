# JHarness on Bun

A terminal coding agent whose model acts only by writing JavaScript, run in a locked process of its own. This is a port of [JHarness 0.0.4](https://github.com/canmogol/jharness.dev) from Java to TypeScript on Bun. **It isn't finished:** use the original until a release here says otherwise.

| Where | What |
| --- | --- |
| `product/` | The rules, decisions, architecture, and [every difference from 0.0.4](product/differences.md) |
| `src/`, `test/` | The programs and their tests; `product/architecture.md` explains the folders |
| `compare/` | The original's own classes, asked the same questions as ours |
| `docs/spike/` | The experiment that came first, and what the port was expected to cost |

## Build

Linux x86-64, Linux ARM64 or macOS on Apple silicon; Git, curl and unzip. Agent code needs bubblewrap 0.8 or later on Linux, and a systemd user session for the hard memory limit.

```sh
scripts/setup.sh
. ./env.sh
bun check && bun test ./test
./build.sh                                          # for this system, into bin/here
./build.sh linux-x64 linux-arm64 darwin-arm64       # for all three
```
