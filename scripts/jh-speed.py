#!/usr/bin/env python3
"""The speed cases of bench/ in the real JHarness: sandbox.run_completed's durationMs, --runs runs after one warm-up.

Each block is its own replayed step in one session (a fresh context in the same engine, as JHarness always runs them).
"""
import argparse, json, os, statistics, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import jh
a = argparse.ArgumentParser(); a.add_argument("--runs", type=int, default=20); a.add_argument("--rounds", type=int, default=100); a.add_argument("--only"); a.add_argument("--out")
a = a.parse_args()
res = {}
for f in sorted(os.listdir(jh.ROOT + "/bench")):
    name = f[:-3]
    if a.only and name not in a.only.split(","):
        continue
    js = open(jh.ROOT + "/bench/" + f).read().replace("ROUNDS", str(a.rounds)).rstrip()
    r = jh.run(js, repeat=a.runs + 1, timeout=1800, settings={"agent": {"maxSteps": a.runs + 5}})
    ms = [e["durationMs"] for e in r["events"] if e["type"] == "sandbox.run_completed"][-(a.runs + 1):]  # JHarness logs a run of its own before them
    bad = [e for e in r["results"] if e["status"] != "ok"]
    res[name] = {"first": ms[0], "median": statistics.median(ms[1:] or ms), "worst": max(ms[1:] or ms), "runs": len(ms) - 1, "errors": [e.get("error") for e in bad][:3]}
    print(name, res[name], flush=True)
if a.out:
    json.dump(res, open(a.out, "w"), indent=1)
