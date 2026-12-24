#!/usr/bin/env python3
"""Compares the event logs of eval runs by the Bun drop-in and by JHarness, call by call, and checks the Bun events against
contracts/events/events.schema.json. Run eval.py with --logs-all --logs work/logs-bun and work/logs-jh first."""
import glob, json, os, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KEEP = {"permission.decided": ("api", "kind", "allowed", "reason", "summary"), "api.call": ("api", "status", "summary", "error", "folders"), "file.changed": ("path", "diff", "deleted"),
        "loop.code": ("step", "lines"), "loop.result": ("step", "status", "error", "line"), "turn.completed": ("steps", "stopReason"), "context.compacted": ("by", "messagesBefore", "messagesAfter", "summary")}

def events(kind, task):
    ev = [json.loads(l) for p in sorted(glob.glob(f"{ROOT}/work/logs-{kind}/{task}/**/*.jsonl", recursive=True)) for l in open(p)]
    return ev, [(e["type"],) + tuple(json.dumps(e.get(k)) for k in KEEP[e["type"]]) for e in ev if e["type"] in KEEP and e["turn"] > 0]

try:
    import jsonschema
    schema = json.load(open(ROOT + "/third_party/jharness/contracts/events/events.schema.json"))
    check = jsonschema.Draft7Validator(schema)
except ImportError:
    check = None
same = total = invalid = count = 0
kinds = set()
for task in sorted(os.listdir(ROOT + "/work/logs-bun")):
    ev, a = events("bun", task)
    _, b = events("jh", task)
    total += max(len(a), len(b))
    for x, y in zip(a, b):
        if x == y:
            same += 1
        else:
            print(task, "DIFF\n   bun", str(x)[:600], "\n   jh", str(y)[:600])
    if len(a) != len(b):
        print(task, "lengths", len(a), len(b))
    for e in ev:
        count += 1; kinds.add(e["type"])
        if check and (bad := list(check.iter_errors(e))):
            invalid += 1
            if invalid < 6:
                print("schema:", e["type"], bad[0].message[:300], [c.message[:200] for c in (bad[0].context or [])][:3])
print(f"{same} of {total} compared events are the same; {count} Bun events of {len(kinds)} types, {invalid if check else 'not checked,'} invalid against the schema")
