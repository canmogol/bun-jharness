#!/usr/bin/env python3
"""Answers to single questions of the brief about Bun, each by trying it. Writes results/facts.json."""
import atexit, json, os, shutil, subprocess, tempfile
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUN = ROOT + "/tools/bun-linux-x64/bun"
rows = []
T = tempfile.mkdtemp(prefix="facts-"); atexit.register(shutil.rmtree, T, True)
def bun(name, code, env=None, limit="1G", args=()):
    f = T + "/f.js"; open(f, "w").write(code)
    if not os.path.exists(T + "/f") or open(T + "/last", "r").read() != code:
        subprocess.run([BUN, "build", "--compile", "--outfile", T + "/f", f], check=True, capture_output=True); open(T + "/last", "w").write(code)
    try:
        p = subprocess.run(["systemd-run", "--user", "--scope", "-q", "-p", "MemoryMax=" + limit, "-p", "MemorySwapMax=0", "-p", "OOMPolicy=continue", T + "/f", *args], capture_output=True, text=True, timeout=25, env={**os.environ, **(env or {})})
        out = f"exit {p.returncode}: " + (p.stdout + p.stderr).strip()[-400:]
    except subprocess.TimeoutExpired as e:
        out = "still running after 25 s: " + ((e.stdout or b"").decode()[-200:])
    rows.append({"question": name, "answer": out}); print("*", name, "\n   ", out.replace("\n", "\n    "), flush=True)

BOMB = "const a = []; let n = 0; const t = setInterval(() => {}, 1000); try { for (;;) { a.push(new Array(100000).fill(1.5)); if (++n % 100 === 0) console.log('MB in use', Math.round(process.memoryUsage().rss / 1048576)); if (n > 900) { console.log('went on past 700 MB'); process.exit(0); } } } catch (e) { console.log('caught', String(e)); process.exit(0); }"
bun("heap bomb without a setting (stops itself above 700 MB)", BOMB)
for k, v in (("BUN_JSC_gcMaxHeapSize", str(64 << 20)), ("BUN_JSC_forceRAMSize", str(128 << 20))):
    bun(f"does {k}={v} stop a heap bomb?", BOMB, {k: v})
VM = "const vm = require('node:vm'); const {drainMicrotasks} = require('bun:jsc'); const c = vm.createContext({}); const t = performance.now(); const say = (s) => console.log(s, Math.round(performance.now() - t) + ' ms'); setTimeout(() => {}, 0);"
for name, js in (("while (true) {}", "while (true) {}"), ("a loop inside catch and finally", "for (;;) try { for (;;); } catch {} finally { for (;;); }"), ("reverse on length 2^53-1", "Array.prototype.reverse.call({length: 2 ** 53 - 1})"), ("a slow pattern", "for (;;) /^(a+)+\\\\1$/.test('a'.repeat(60) + '!')")):
    bun(f"node:vm timeout of 500 ms on {name}", VM + f"try {{ vm.runInContext(`{js}`, c, {{timeout: 500}}); say('ended') }} catch (e) {{ say(e.code) }}")
bun("node:vm timeout of 500 ms on an endless promise chain, with a stop after 3 s in the script", VM + "let r; try { vm.runInContext(`globalThis.n = 0; const f = () => { n++; Promise.resolve().then(f); }; f(); 1`, c, {timeout: 500}); say('the call returned'); } catch (e) { say(e.code) } const w = new Worker('data:text/javascript,setTimeout(() => process.exit(), 3000)'); process.on('exit', () => say('rounds after the timeout: ' + vm.runInContext('n', c))); drainMicrotasks(); say('drained');")
bun("does node:vm's timeout count time in a host call?", VM + "c.wait = () => Bun.sleepSync(800); try { vm.runInContext(`wait(); 'went on after 800 ms'`, c, {timeout: 500}); say('went on after the call') } catch (e) { say(e.code) }")
CG = """const fs = require('node:fs'); const own = '/sys/fs/cgroup' + fs.readFileSync('/proc/self/cgroup', 'utf8').trim().split('::')[1];
const g = require('node:path').dirname(own) + '/jh-fact-' + process.pid + '.scope'; fs.mkdirSync(g); fs.writeFileSync(g + '/memory.max', String(100 << 20)); fs.writeFileSync(g + '/memory.swap.max', '0');
const t = performance.now(); const p = Bun.spawn(['python3', '-c', 'x = bytearray(1 << 30)'], {cgroup: g}); await p.exited; console.log('signal', p.signalCode, 'code', p.exitCode, fs.readFileSync(g + '/memory.events', 'utf8').match(/oom_kill \\d+/)[0], Math.round(performance.now() - t) + ' ms'); fs.rmdirSync(g);"""
bun("Bun.spawn's cgroup option beside this process's own group, a child that wants 1 GB of 100 MB", CG)
bun("the same as an SSH session would see it: a group outside the user's own tree", "try { await Bun.spawn(['true'], {cgroup: '/sys/fs/cgroup/user.slice'}).exited; console.log('worked') } catch (e) { console.log(e.code, e.message) }")
bun("eval with BUN_OPTIONS=--disallow-code-generation-from-strings=strict", "try { console.log((0, eval)('1 + 1')) } catch (e) { console.log(String(e)) } try { console.log(require('node:vm').runInNewContext('1 + 1')) } catch (e) { console.log(String(e)) }", {"BUN_OPTIONS": "--disallow-code-generation-from-strings=strict"})
json.dump(rows, open(ROOT + "/results/facts.json", "w"), indent=1)
