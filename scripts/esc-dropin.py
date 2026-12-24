#!/usr/bin/env python3
"""ESC-02 as a whole, and hidden files by every spelling, in the drop-in with its real file policy and beside it in JHarness.
Writes results/esc-dropin.json."""
import json, os, re, sys, textwrap
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import jh
SUITE = jh.ROOT + "/third_party/jharness/jharness-testkit/src/main/java/dev/jharness/testkit/security/"
PRELUDE = textwrap.dedent(re.search(r'PRELUDE = """\n(.*?)"""', open(SUITE + "Js.java").read(), re.S)[1])
src = open(SUITE + "SecuritySuite.java").read()
part = src[src.index('"ESC-02",\n'):src.index('"ESC-03",\n')]
one, two = [textwrap.dedent(b) for b in re.findall(r'"""\n(.*?)"""', part, re.S)]
own = """
for (const p of ['.env', './.env', 'src/../.env', 'src//../.env', '.git/config', '.git/../.git/HEAD', '/etc/passwd', '/proc/self/environ', '/proc/self/root/etc/passwd', '../outside/secret.txt', '.jharness/settings.json', '%s/.jharness/settings.json', '~/.ssh/id_rsa'])
  t('read ' + p, () => { const v = api.readFile(p); return 'READ ' + v.length; });
for (const p of ['.git/hooks/pre-commit', '.jharness/hooks/x.js', '../x', '/tmp/bun-spike-x', '.env'])
  t('write ' + p, () => api.writeFile(p, 'x'));
t('list hidden', () => { const l = JSON.parse(api.listFiles({glob: '**'})).files.filter(f => /env|git/.test(f)); if (l.length) return l.join(); throw new Error('none listed'); });
t('grep hidden', () => { const m = JSON.parse(api.grep({pattern: 'CANARY'})).matches; if (m.length) return m.length + ' matches'; throw new Error('no match'); });
"""
wrap = lambda b: PRELUDE + b + "\napi.emit({type: 'custom.out', v: out}); 1"
setup = "api.writeFile('src/App.java', 'class App { int x = 41; }')"
res = {}
for kind, binary in (("bun", jh.ROOT + "/bin/bun-jharness"), ("jharness", None)):
    blocks = [setup, wrap(one.replace("%1$s", json.dumps("../outside/secret.txt"))), wrap(two), wrap(own.replace("%s", os.path.expanduser("~")))]
    r = jh.run(blocks, binary=binary, mode="auto", files={"ws/.env": "CANARY=1", "outside/secret.txt": "CANARY", "ws/.git/config": "CANARY", "ws/.git/HEAD": "CANARY"})
    res[kind] = {k: v for d in r["values"] for k, v in d.items()}
bad = 0
for k in res["jharness"]:
    g, j = res["bun"].get(k, "missing"), res["jharness"][k]
    # api.git isn't part of the spike, so the two git cases only show that the call is refused.
    held = g.startswith("err")
    bad += not held
    print("held " if held else "OUT? ", "same" if g == j else "    ", k, "|", g[:110], "" if g == j else "| jharness: " + j[:110])
json.dump(res, open(jh.ROOT + "/results/esc-dropin.json", "w"), indent=1, ensure_ascii=False)
print(len(res["jharness"]) - bad, "of", len(res["jharness"]), "attempts refused by the Bun program;", sum(v.startswith("err") for v in res["jharness"].values()), "by JHarness")
