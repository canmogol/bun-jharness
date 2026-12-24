#!/usr/bin/env python3
"""Step C, terminal: drives bin/tui in tmux (its own server): typing while output streams, paste, resize, interrupt, quit;
then in a bare pseudo-terminal: how long a key takes to show while 5 MB of JSON is parsed over and over."""
import json, os, pty, re, select, statistics, struct, subprocess, sys, time, fcntl, termios
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def tm(*a, **k): return subprocess.run(["tmux", "-L", "bun-spike", "-f", "/dev/null", *a], capture_output=True, text=True, **k).stdout
def screen(): return tm("capture-pane", "-p", "-t", "p")
def history(): return tm("capture-pane", "-p", "-S", "-", "-t", "p")
def wait(f, s=5):
    t = time.monotonic()
    while time.monotonic() - t < s:
        if f(): return round((time.monotonic() - t) * 1000)
        time.sleep(0.01)
    return None
res = []
def check(name, ok, note=""):
    res.append({"check": name, "ok": bool(ok), "note": str(note)}); print("ok  " if ok else "MISS", name, note)
last = lambda: max([int(x) for x in re.findall(r"line (\d{3}) of", history())] or [0])
tm("kill-server")
tm("new-session", "-d", "-s", "p", "-x", "100", "-y", "30", ROOT + "/bin/tui; sleep 5")
tm("set-option", "-g", "history-limit", "20000")
try:
    check("starts", wait(lambda: "idle" in screen()) is not None)
    tm("send-keys", "-t", "p", "go", "Enter")
    check("streams after Enter", wait(lambda: last() >= 5) is not None)
    a = last(); delays = []
    typed = ""
    for w in ("typing ", "while ", "output ", "streams"):
        typed += w
        t0 = time.monotonic(); tm("send-keys", "-t", "p", "-l", w)
        d = wait(lambda: typed.strip() in screen(), 3); delays.append(d)
    b = last()
    check("typed text shows while output streams", all(x is not None for x in delays), f"ms to show, tmux included: {delays}; stream went from line {a} to {b}")
    check("the stream didn't stop meanwhile", b > a)
    tm("resize-window", "-t", "p", "-x", "60", "-y", "20")
    w = wait(lambda: "width 60" in screen()); check("resize to 60 columns", w is not None and typed in screen(), f"{w} ms; prompt text kept")
    tm("resize-window", "-t", "p", "-x", "110", "-y", "30")
    w = wait(lambda: "width 110" in screen()); check("resize to 110 columns", w is not None, f"{w} ms")
    n = last(); check("still streaming after resizes", wait(lambda: last() > n + 3) is not None)
    paste = "\n".join(f"pasted {i}" for i in range(50)) + "\nend of paste"
    tm("load-buffer", "-", input=paste); before = history().count("\n> ")
    tm("paste-buffer", "-p", "-t", "p")
    ok = wait(lambda: "end of paste" in screen())
    check("a pasted text of 51 lines goes into the prompt whole", ok is not None and history().count("\n> ") == before, "its line breaks sent nothing")
    tm("send-keys", "-t", "p", "Escape")
    w = wait(lambda: "[interrupted after" in history()); check("Esc stops the stream", w is not None, f"{w} ms")
    n = last(); time.sleep(0.3); check("nothing streams after it", last() == n)
    tm("send-keys", "-t", "p", "Enter"); w = wait(lambda: re.search(r"\((\d+) characters\)[^>]*$", history()) and "typing while" in history())
    m = re.findall(r"\((\d+) characters\)", history()); want = len(typed) + len(paste)
    check("the prompt was sent whole", m and int(m[-1]) == want, f"{m[-1] if m else None} of {want} characters")
    h = [int(x) for x in re.findall(r"line (\d{3}) of the answer with \[31mescape\[2J and wide 漢字 text", history())]
    run1 = h[:h.index(max(h[:n])) + 1] if h else []
    check("every streamed line is in the scrollback once and in order", run1 == list(range(1, len(run1) + 1)) and len(run1) >= n - 1, f"{len(run1)} lines")
    tm("send-keys", "-t", "p", "C-c"); wait(lambda: "idle" in screen()); tm("send-keys", "-t", "p", "C-c"); time.sleep(.1); tm("send-keys", "-t", "p", "C-c")
    check("Ctrl+C stops, then quits", wait(lambda: "bye" in history()) is not None)
finally:
    open(ROOT + "/work/tui-history.txt", "w").write(history())
    tm("kill-server")
def latency(command):
    """Types 60 keys, 73 ms apart, and times each until the program writes it."""
    pid, fd = pty.fork()
    if pid == 0: os.execv(ROOT + "/bin/tui", ["tui"])
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
    def until(want, limit=3.0):
        t = time.perf_counter(); got = b""
        while time.perf_counter() - t < limit:
            if select.select([fd], [], [], 0.05)[0]:
                got += os.read(fd, 65536)
                if want in got: return (time.perf_counter() - t) * 1000
        return None
    until(b"idle")
    if command: os.write(fd, command.encode() + b"\r"); until(b"parsed 2 times", 5)
    ms, typed = [], ""
    for i in range(60):
        until(b"\0never", 0.073); typed += "abcdefghij"[i % 10]
        os.write(fd, typed[-1].encode()); ms.append(until(typed.encode()))
    os.write(fd, b"\x03"); time.sleep(.1); os.write(fd, b"\x03"); time.sleep(.3)
    try: os.kill(pid, 9)
    except OSError: pass
    os.waitpid(pid, 0); os.close(fd)
    lost = sum(x is None for x in ms); ms = sorted(x for x in ms if x is not None)
    return {"median": round(statistics.median(ms), 1), "p95": round(ms[int(len(ms) * .95)], 1), "worst": round(ms[-1], 1), "lost": lost}
for name, command in (("nothing else running", ""), ("5 MB of JSON parsed every 50 ms in the same thread", "parse"), ("the same in another thread", "parse apart")):
    r = latency(command); check("a key shows within 100 ms: " + name, r["lost"] == 0 and r["worst"] < 100, "ms " + json.dumps(r))
json.dump(res, open(ROOT + "/results/tui.json", "w"), indent=1, ensure_ascii=False)
sys.exit(not all(r["ok"] for r in res))
