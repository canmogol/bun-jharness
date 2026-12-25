# JHarness in TypeScript on Bun: a spike

Throwaway code that answers `BRIEF.md`. The findings are in [REPORT.md](REPORT.md), the cost of a port and the other systems in [PORTING.md](PORTING.md), the choices in [DECISIONS.md](DECISIONS.md).

| Folder | What it holds |
| --- | --- |
| `src/engine.ts` | The host's side of the engine: starts a locked process for each run, watches it, stops it |
| `src/worker/` | The engine's process: `lock.ts`, `worker.ts`, `realm.js` (what a script sees) and JHarness's own shim |
| `src/seccomp.ts`, `mac.ts` | Both system call filters, for x86-64 and ARM64; the lock and the watching on macOS |
| `port/` | `jharness-security` ported in full, with its tests, and the comparison with the Java classes |
| `src/policy.ts`, `safefs.ts`, `glob.ts` | A thin port of the file policy, and safe opening |
| `src/cli/bun-jharness.ts` | The drop-in for `scripts/eval.py --replay` and `scripts/perf-bench.py`; `api.ts`, `loop.ts` and `events.ts` belong to it |
| `src/cli/jsbox.ts`, `bench.ts`, `tui.ts` | One script in one process; the benchmarks; the terminal probe |
| `probes/` | Step C, as tests |
| `bench/` | The speed cases, which every engine runs unchanged |
| `scripts/` | Set-up, measurements and comparisons; several come from the Go experiment |
| `results/` | What the last run of each script wrote |

## Set up

Linux on x86-64, as an ordinary user; no root. Run everything in Bash from this folder. You need Git, curl, unzip, Python 3 (with `jsonschema` if you have it), Node with npm, a C compiler, bubblewrap 0.8 or later, tmux and a systemd user session (`systemd-run --user`). Bun 1.5.0 is fetched into `tools/`.

```sh
scripts/setup.sh
. ./env.sh
probes/native/build.sh
./build.sh
```

JHarness 0.0.4 has no published release. Build it from its tag, with Oracle GraalVM 25 and Maven (about 14 minutes), or copy `jharness`, `jharness-smoke` and `jharness-model-helper` of that version into `tools/jharness/`:

```sh
scripts/build-jharness.sh
```

## Run

No command here needs a key, and none connects to a model. JHarness always gets a temporary `--home`.

Types, unit tests and step C's probes for files, network, processes, models, MCP and extensions; then the terminal probe:

```sh
bun check
bun test ./test ./probes
python3 scripts/tui-probe.py
```

Step A2, limits (about 7 minutes; `--quick` leaves out the 30 s cases; `--no-cgroup` shows what is left without systemd), and the same scripts in JHarness. On an overloaded machine the 30 s cases can end late by the clock, so wait for a quiet one:

```sh
python3 scripts/quiet.py
python3 scripts/hostile.py
python3 scripts/hostile.py --no-cgroup
python3 scripts/hostile-jharness.py
```

Steps A3 and A4, getting out of the context and out of the locked process; and what a hostile project folder can do to the host:

```sh
python3 scripts/escape.py
python3 scripts/project-attack.py
```

Step A5, language:

```sh
python3 scripts/language.py
```

Step B, the drop-in: 21 eval tasks with both builds of the host, the event logs next to JHarness's, the event schema, direct `api` calls, hidden files, exit codes:

```sh
scripts/evals.sh
```

Program and engine numbers with JHarness's own `perf-bench.py`, memory with the worker, sizes and build times; then step A6, speed. Both wait until the machine is quiet:

```sh
scripts/perf.sh
scripts/speed.sh
```

The ported module: its tests, then the same random questions to it and to JHarness's Java classes (needs a JDK 25, and Jackson in `~/.m2`, where building JHarness puts it). It says which answers differ: 4 of 100,292, all names with new Unicode letters:

```sh
bun test ./port/test
port/compare/run.sh third_party/jharness work/compare
```

Programs for another system, built here (`bun-linux-arm64`, `bun-darwin-arm64`, `bun-darwin-x64`). Copy both to its `bin/`, with this folder; `hostile.py` and `escape.py` then run there too. macOS needs nothing else, ARM64 Linux needs bubblewrap and systemd as here:

```sh
SAFE="--no-compile-autoload-dotenv --no-compile-autoload-bunfig"
bun build --compile --bytecode $SAFE --target=bun-darwin-arm64 --outfile work/mac/jharness-engine src/worker/main.ts
bun build --compile $SAFE --target=bun-darwin-arm64 --outfile work/mac/jsbox src/cli/jsbox.ts
```

One script, by hand:

```sh
echo 'JSON.parse(api.stat("README.md")).exists' | bin/jsbox -
```

To remove the spike, delete this folder. Nothing is kept outside it.
