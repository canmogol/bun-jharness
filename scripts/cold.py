#!/usr/bin/env python3
"""A whole new process to the first run's result: 20 processes after a first one, on all cores and on one."""
import json, os, statistics, subprocess, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = {}
for name, pre in (("all cores", []), ("one core", ["taskset", "-c", "3"])):
    ms = []
    for _ in range(21):
        t = time.perf_counter()
        subprocess.run([*pre, ROOT + "/bin/jsbox", "--after", "", "--ws", ROOT + "/bench", "-"], input='api.stat("a.txt")', capture_output=True, text=True, check=True)
        ms.append((time.perf_counter() - t) * 1000)
    out[name] = {"first": round(ms[0], 1), "median": round(statistics.median(ms[1:]), 1), "worst": round(max(ms[1:]), 1)}
    print(name, out[name])
json.dump(out, open(ROOT + "/results/cold.json", "w"), indent=1)
