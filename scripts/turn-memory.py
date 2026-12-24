#!/usr/bin/env python3
"""Peak memory of one replayed turn with every process of it counted: perf-bench.py's own number (wait4) sees only the host.

Samples the PSS of the program and all its descendants, which counts a page that several share once, as fast as it can.
    scripts/turn-memory.py NAME=PROGRAM ... --out FILE
"""
import json, os, statistics, subprocess, sys, tempfile, time
def children(pid):
    out = [pid]
    try:
        for t in os.listdir(f"/proc/{pid}/task"):
            for c in open(f"/proc/{pid}/task/{t}/children").read().split(): out += children(int(c))
    except OSError: pass
    return out
def pss(pid):
    try:
        for l in open(f"/proc/{pid}/smaps_rollup"):
            if l.startswith("Pss:"): return int(l.split()[1]) / 1024
    except OSError: pass
    return 0
out = {}
args = sys.argv[1:]; dest = args[args.index("--out") + 1]
for a in args[:args.index("--out")]:
    name, binary = a.split("=", 1); peaks, most = [], 0
    for _ in range(21):
        with tempfile.TemporaryDirectory() as t:
            os.makedirs(t + "/h"); os.makedirs(t + "/w"); open(t + "/w/a.txt", "w").write("hello\n")
            open(t + "/r.jsonl", "w").write(json.dumps({"reply": "```js\napi.readFile(\"a.txt\")\n```"}) + "\n" + json.dumps({"reply": "Done."}) + "\n")
            p = subprocess.Popen([binary, "--home", t + "/h", "--cwd", t + "/w", "--replay", t + "/r.jsonl", "-p", "x"], stdout=subprocess.DEVNULL)
            peak = 0
            while p.poll() is None:
                l = children(p.pid); m = sum(pss(x) for x in l)
                if m > peak: peak, most = m, len(l)
            peaks.append(peak)
    out[name] = {"median": round(statistics.median(peaks[1:]), 1), "worst": round(max(peaks[1:]), 1), "processes": most}
    print(name, out[name], flush=True)
json.dump(out, open(dest, "w"), indent=1)
