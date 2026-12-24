// jsbox runs one script in the engine and prints one JSON object: for the hostile tests, each in its own process.
//
//   jsbox [flags] FILE.js   (- for stdin)
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Engine, PROFILES, type Host, type Options } from "../engine.ts";
import { MB } from "../wire.ts";
import { worker } from "../worker/worker.ts";

if (process.argv[2] === "--engine-worker") worker(process.argv[3] ?? "");

const { values: f, positionals } = parseArgs({
  args: process.argv.slice(2), allowPositionals: true,
  options: {
    cpu: { type: "string", default: "30" }, wall: { type: "string", default: "900" }, heap: { type: "string", default: "256" }, mem: { type: "string", default: "512" },
    stop: { type: "string" }, ws: { type: "string", default: "." }, host: { type: "string", default: "" }, reuse: { type: "boolean", default: false },
    parse: { type: "boolean", default: false }, after: { type: "string", default: "'alive:' + (6 * 7)" }, first: { type: "string" }, other: { type: "string" },
    owned: { type: "boolean", default: false }, bare: { type: "boolean", default: false }, "no-cgroup": { type: "boolean", default: false }, scan: { type: "string" },
  },
});
const reply = (k: "value" | "error", v: string): string => JSON.stringify({ [k]: v });
const host: Host = async (method, args) => {
  if (f.host === "block") return new Promise<string>(() => {});
  const p = args[0] ?? "";
  switch (method) {
    case "stat": {
      const s = lstatSync(join(f.ws, p), { throwIfNoEntry: false });
      return reply("value", JSON.stringify(s ? { path: p, exists: true, type: s.isDirectory() ? "folder" : "file", bytes: s.size, modified: s.mtime } : { path: p, exists: false, type: null }));
    }
    case "readFile":
      try { return reply("value", readFileSync(join(f.ws, p), "utf8")); } catch { return reply("error", "no such file: " + p); }
    case "listFiles":
      await Bun.sleep(20);
      return reply("value", '{"files":[],"truncated":false}');
  }
  return reply("error", "permission denied: " + method);
};
const rss = (pid: number | "self", key: string): number => {
  try { return Number(new RegExp(key + ":\\s+(\\d+)").exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) / 1024; } catch { return 0; }
};
/** Does a process's own memory hold this text? The host may read its worker's memory; the worker can't read the host's. */
function holds(pid: number, text: string): boolean {
  const r = Bun.spawnSync(["python3", "-I", "-c", `
import sys,re
t=sys.argv[2].encode(); f=0; m=open('/proc/'+sys.argv[1]+'/mem','rb',0)
for l in open('/proc/'+sys.argv[1]+'/maps'):
    a,p=l.split()[:2]; s,e=(int(x,16) for x in a.split('-'))
    if p[0]!='r' or '/engine' in l or '[v' in l: continue
    try:
        while s<e:
            m.seek(s); b=m.read(min(e-s,1<<26)); s+=len(b)
            if not b: break
            f=f or t in b or sys.argv[2].encode('utf-16-le') in b
    except OSError: pass
print('yes' if f else 'no')`, String(pid), text]);
  const o = r.stdout.toString().trim();
  if (o !== "yes" && o !== "no") throw new Error("scan failed: " + r.stderr.toString().slice(-300));
  return o === "yes";
}

const code = positionals[0] === "-" || !positionals[0] ? await Bun.stdin.text() : readFileSync(positionals[0], "utf8");
const limits = { ...PROFILES.main, cpuMs: Number(f.cpu) * 1000, wallMs: Number(f.wall) * 1000, heap: Number(f.heap) * MB, memory: Number(f.mem) * MB };
const o: Options = { reuse: f.reuse, bare: f.bare, cgroup: f["no-cgroup"] ? "none" : "scope", spare: true };
const t0 = performance.now();
const e = new Engine(limits, { ...o, owned: f.owned });
let id = await e.idle();
const createMs = performance.now() - t0;
const idleRssMB = rss("self", "VmRSS") + rss(id.pid, "VmRSS");
let scan = "";
let other: Engine | null = null;
if (f.first) {
  const plain = f.owned ? new Engine(limits, o) : e;
  const r = await plain.run(readFileSync(f.first, "utf8"), host);
  if (r.status !== "ok") throw new Error(f.first + ": " + r.error);
}
if (f.other) {
  other = new Engine(limits, { ...o, reuse: true });
  const r = await other.run(readFileSync(f.other, "utf8"), host);
  if (r.status !== "ok") throw new Error(f.other + ": " + r.error);
  if (f.scan) scan += `in the process that held it: ${holds((await other.idle()).pid, f.scan)}; `;
}
if (f.first || f.other) id = await e.idle();
if (f.scan) scan += `in the process the next script gets: ${holds(id.pid, f.scan)}`;
let stopAt = 0;
if (f.stop) setTimeout(() => { stopAt = performance.now(); e.cancel(); }, Number(f.stop) * 1000);
const r = f.parse ? await e.check(code) : await e.run(code, host);
const stopMs = stopAt ? performance.now() - stopAt : undefined;
const hostPeak = rss("self", "VmHWM");
const n = f.after && !f.owned ? await e.run(f.after, host) : null;
console.log(JSON.stringify({
  ...r, value: r.value && r.value.length > 60000 ? r.value.slice(0, 4000) + "..." : r.value, output: r.output.length < 20000 ? r.output : undefined, outputBytes: r.output.length,
  createMs, stopMs, idleRssMB, hostPeakMB: hostPeak, hostMB: rss("self", "VmRSS"), scan: scan || undefined, next: n ? n.value ?? n.status + ": " + n.error : undefined,
}));
e.close();
other?.close();
process.exit(0);
