#!/usr/bin/env python3
"""1,000 api.stat calls in one run of the whole program, permission checks and two logged events a call included, in both programs."""
import json, os, statistics, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import jh
js = open(jh.ROOT + "/bench/stat-1000.js").read().rstrip()
out = {}
for name, binary in (("bun", jh.ROOT + "/bin/bun-jharness"), ("jharness", None)):
    r = jh.run(js, binary=binary, repeat=21)
    ms = [e["durationMs"] for e in r["events"] if e["type"] == "sandbox.run_completed"][-21:]
    out[name] = {"first": ms[0], "median": statistics.median(ms[1:]), "worst": max(ms[1:]), "events": len(r["events"])}
    print(name, out[name])
json.dump(out, open(jh.ROOT + "/results/stat-dropin.json", "w"), indent=1)
