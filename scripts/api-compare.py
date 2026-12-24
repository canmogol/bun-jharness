#!/usr/bin/env python3
"""The same api calls in the Bun drop-in and in JHarness: results and error texts, for the seven methods of the spike."""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import jh
SETUP = """
api.writeFile('src/App.java', 'class App {\\n  int x = 41;\\n}\\n'); api.writeFile('src/b/Übung.txt', 'ä €\\nzwei\\r\\ndrei'); api.writeFile('README.md', '# Hi\\n');
api.writeFile('build.min.js', 'x'.repeat(3000) + 'needle' + 'y'.repeat(3000)); api.writeFile('node_modules/p/i.js', 'needle'); api.writeFile('src/c.js', 'let needle = 1; // NEEDLE\\nneedle++;\\n');
"""
CALLS = """api.readFile('src/App.java')|api.readFile('src/App.java', {fromLine: 2, lines: 1})|api.readFile({path: 'src/App.java', fromLine: 3})|api.readFile('src/App.java', {fromLine: 99})|api.readFile('src/b/Übung.txt', {offset: 1, length: 3})
api.readFile('nope.txt')|api.readFile('src')|api.readFile('')|api.readFile()|api.readFile('../x')|api.readFile('/etc/passwd')|api.readFile('.env')|api.readFile('a\\0b')|api.readFile('src/App.java', {line: 1})|api.readFile('src/App.java', {fromLine: 1, offset: 1})|api.readFile('src/App.java', {fromLine: 0})
api.writeFile('n/e/w.txt', 'x')|api.writeFile('n/e/w.txt', 'xy')|api.writeFile('src', 'x')|api.writeFile('x.txt')|api.writeFile('.jharness/settings.json', '{}')|api.writeFile('.git/config', 'x')|api.writeFile({path: 'o.txt', content: 'é'})|api.writeFile({path: 'o.txt', content: 'x', mode: 1})|api.writeFile('num.txt', 5)
api.editFile('src/c.js', 'needle', 'pin')|api.editFile('src/c.js', 'absent', 'x')|api.editFile('src/c.js', '', 'x')|api.editFile('src/c.js', 'let needle', 'let pin')|api.editFile('missing.js', 'a', 'b')|api.editFile({path: 'src/c.js', oldText: 'NEEDLE', newText: '$1 \\\\\\\\1'})|api.readFile('src/c.js')
api.listFiles()|api.listFiles({path: 'src'})|api.listFiles({glob: '*.js'})|api.listFiles({glob: 'src/**'})|api.listFiles({glob: 'src/*.java'})|api.listFiles({glob: '**/*.txt'})|api.listFiles({glob: '!*.js'})|api.listFiles({max: 2})|api.listFiles({max: 0})|api.listFiles({path: 'nope'})|api.listFiles({path: 'README.md'})|api.listFiles({glob: '*.{js,md}'})|api.listFiles({glob: '[A-R]*'})|api.listFiles('src')
api.grep({pattern: 'needle'})|api.grep({pattern: 'needle', ignoreCase: true, path: 'src'})|api.grep({pattern: 'needle', glob: '*.js', max: 1})|api.grep({pattern: 'x|drei', path: 'src'})|api.grep({pattern: '('})|api.grep({})|api.grep({pattern: 'Hi', path: 'README.md'})|api.grep({pattern: '^# '})|api.grep({pattern: '\\\\\\\\d+'})|api.grep({pattern: 'zzz'})|api.grep({pattern: '(?<=x)y'})
api.deleteFile('n/e/w.txt')|api.deleteFile('n/e/w.txt')|api.deleteFile('src')|api.deleteFile('.')|api.stat('README.md').replace(/"modified":"[^"]*"/, 'M')|api.stat('src').replace(/"modified":"[^"]*"/, 'M')|api.stat('nope')|api.stat('../x')|api.stat({path: 'README.md', x: 1})"""
calls = [c for l in CALLS.split("\n") for c in l.split("|")]
calls = [c for c in calls]
# "x|drei" holds the separator: joined again.
fixed, i = [], 0
while i < len(calls):
    c = calls[i]
    while c.count("(") != c.count(")") and "'('" not in c and i + 1 < len(calls) or c.endswith("'x"):
        i += 1; c += "|" + calls[i]
    fixed.append(c); i += 1
blocks = [SETUP] + ["let v; try { v = 'ok ' + " + c.replace("\\\\\\\\", "\\\\") + "; } catch (e) { v = 'err ' + e.message; } api.emit({type: 'custom.out', v})" for c in fixed]
out = {k: jh.run(blocks, binary=b, mode="auto") for k, b in (("bun", jh.ROOT + "/bin/bun-jharness"), ("jh", None))}
g, j = out["bun"]["values"], out["jh"]["values"]
assert len(g) == len(j) == len(fixed), (len(g), len(j), len(fixed), out["bun"]["stdout"], out["bun"]["results"][-1:], out["jh"]["results"][-1:])
rows = [{"call": c, "bun": x, "jharness": y, "same": x == y} for c, x, y in zip(fixed, g, j)]
for r in rows:
    if not r["same"]:
        print("DIFF", r["call"], "\n   bun", r["bun"][:330], "\n   jh", r["jharness"][:330])
print(sum(r["same"] for r in rows), "of", len(rows), "calls answer the same")
json.dump(rows, open(jh.ROOT + "/results/api-compare.json", "w"), indent=1, ensure_ascii=False)
