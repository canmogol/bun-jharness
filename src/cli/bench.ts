// bench measures the engine from the inside (step A6) and prints one JSON object.
//
//   bench speed   [--engine worker|vm|quickjs] [--runs 20] [--rounds 1000] [--only a,b]
//   bench engines [--runs 20]     creation, first run, later runs, with and without the spare process
//   bench memory  [--n 10]        memory of idle engines, pages that several share counted once
//   bench load    [--busy 16]     real CPU time at a 2 s CPU limit with that many busy engines
//   bench quickjs-limits          one case of each limit in QuickJS, also in a Worker thread
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Engine, PROFILES, type Host, type Options } from "../engine.ts";
import { QuickBox } from "../quickjs.ts";
import { runHere } from "../worker/worker.ts";

const { values: f, positionals } = parseArgs({ allowPositionals: true, options: {
  engine: { type: "string", default: "worker" }, runs: { type: "string", default: "20" }, rounds: { type: "string", default: "1000" }, only: { type: "string", default: "" },
  n: { type: "string", default: "10" }, busy: { type: "string", default: "16" }, bench: { type: "string", default: "bench" },
} });
const runs = Number(f.runs);
const round = (n: number): number => Math.round(n * 100) / 100;
const stat = (l: number[], error = ""): object => {
  const rest = l.slice(l.length > 1 ? 1 : 0).sort((a, b) => a - b), m = rest.length >> 1;
  return { first: round(l[0] ?? 0), median: round(rest.length % 2 ? rest[m]! : (rest[m - 1]! + rest[m]!) / 2), worst: round(rest.at(-1) ?? 0), runs: rest.length, ...(error ? { error } : {}) };
};
const answer = (method: string, path: string): string => {
  if (method === "readFile") return JSON.stringify({ value: "hello from the workspace\n" });
  const s = lstatSync(join(f.bench, "stat-1000.js"), { throwIfNoEntry: false });
  return JSON.stringify({ value: JSON.stringify({ path, exists: !!s, type: "file", bytes: s?.size, modified: s?.mtime }) });
};
const host: Host = (method, args) => answer(method, args[0] ?? "");
const direct = (text: string): string => { const [m, p] = JSON.parse(text) as string[]; return answer(m!, p ?? ""); };
const out: Record<string, unknown> = { mode: positionals[0], bun: Bun.version, load: loadavg()[0], cpu: cpus()[0]?.model };
const pss = (pid: number | "self"): number => {
  const m = /^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"));
  return Number(m?.[1] ?? 0) / 1024;
};

switch (positionals[0]) {
  case "speed": {
    const cases: Record<string, unknown> = {};
    for (const file of readdirSync(f.bench).filter((x) => x.endsWith(".js")).sort()) {
      const name = file.slice(0, -3);
      if (f.only && !f.only.split(",").includes(name)) continue;
      const js = readFileSync(join(f.bench, file), "utf8").replaceAll("ROUNDS", f.rounds).trimEnd();
      const ms: number[] = [];
      let error = "", value = "";
      const long = { ...PROFILES.main, cpuMs: 3_600_000, wallMs: 3_600_000 }; // measured, not limited, here
      if (f.engine === "worker") {
        const e = new Engine(long);
        for (let i = 0; i <= runs; i++) { await e.idle(); const r = await e.run(js, host); if (r.status !== "ok") error = r.error; value = r.value ?? ""; ms.push(r.ms); }
        e.close();
      } else if (f.engine === "vm") {
        for (let i = 0; i <= runs; i++) {
          const t = performance.now(), r = runHere({ code: js, parseOnly: false, outputLimit: 1 << 18, functions: [], owned: false }, direct);
          ms.push(performance.now() - t); if (!r.ok) error = r.error; value = r.value ?? "";
        }
      } else {
        const q = await QuickBox.create({ heap: 256 << 20, cpuMs: 3_600_000 });
        for (let i = 0; i <= runs; i++) { const r = q.run(js, answer); ms.push(r.ms); if (r.status !== "ok") error = r.error; value = r.value ?? ""; }
      }
      cases[name] = { ...stat(ms, error), value: value.slice(0, 40) };
      console.error(name, JSON.stringify(cases[name]));
    }
    out["engine"] = f.engine; out["cases"] = cases;
    break;
  }
  case "engines": {
    const js = 'api.readFile("a.txt")'; // what JHarness's own bench runs
    const create: number[] = [], first: number[] = [];
    for (let i = 0; i <= runs; i++) {
      const t = performance.now(), e = new Engine(PROFILES.main);
      await e.idle(); create.push(performance.now() - t);
      const r = await e.run(js, host); first.push(r.ms);
      e.close(); await Bun.sleep(100);
    }
    out["create"] = stat(create); out["firstRun"] = stat(first);
    const variants: Record<string, Options> = { "fresh process, spare ready": {}, "fresh process, no spare": { spare: false }, "fresh context, same process": { reuse: true } };
    for (const [k, o] of Object.entries(variants)) {
      const e = new Engine(PROFILES.main, o), ms: number[] = [];
      for (let i = 0; i <= runs; i++) { if (o.spare !== false) await e.idle(); await Bun.sleep(30); ms.push((await e.run(js, host)).ms); }
      out[k] = stat(ms); e.close();
    }
    const bare: Record<string, Options> = { "create without a cgroup": { cgroup: "none" }, "create without any lock": { bare: true } };
    for (const [k, o] of Object.entries(bare)) {
      const ms: number[] = [];
      for (let i = 0; i <= runs; i++) { const t = performance.now(), e = new Engine(PROFILES.main, o); await e.idle(); ms.push(performance.now() - t); e.close(); await Bun.sleep(50); }
      out[k] = stat(ms);
    }
    const here: number[] = [];
    for (let i = 0; i <= runs; i++) { const t = performance.now(); runHere({ code: js, parseOnly: false, outputLimit: 1 << 18, functions: [], owned: false }, direct); here.push(performance.now() - t); }
    out["node:vm in the host"] = stat(here);
    break;
  }
  case "memory": {
    // PSS counts a page that n processes share as 1/n in each, so the sum over all of them counts every page once.
    const rows: object[] = [], engines: Engine[] = [], base = pss("self");
    for (const n of [1, 5, Number(f.n)]) {
      while (engines.length < n) engines.push(new Engine(PROFILES.main));
      const ids = await Promise.all(engines.map((e) => e.idle()));
      await Bun.sleep(300);
      const workers = ids.reduce((s, i) => s + i.pids.reduce((n, p) => n + pss(p), 0), 0), self = pss("self");
      rows.push({ engines: n, hostMB: round(self), workersMB: round(workers), totalMB: round(self + workers) });
    }
    const [a, , c] = rows as { engines: number; totalMB: number }[];
    out["hostBefore"] = round(base); out["rows"] = rows; out["eachFurtherMB"] = round((c!.totalMB - a!.totalMB) / (c!.engines - a!.engines));
    engines.forEach((e) => e.close());
    break;
  }
  case "load": {
    const n = Number(f.busy), engines = Array.from({ length: n }, () => new Engine({ ...PROFILES.main, cpuMs: 2000 }));
    await Promise.all(engines.map((e) => e.idle()));
    const r = await Promise.all(engines.map((e) => e.run("while (true) {}", host)));
    out["busy"] = n; out["cpuMs"] = stat([0, ...r.map((x) => x.cpuMs)]); out["elapsedMs"] = stat([0, ...r.map((x) => x.ms)]); out["limits"] = [...new Set(r.map((x) => x.limit))];
    engines.forEach((e) => e.close());
    break;
  }
  case "quickjs-limits": {
    const rows: Record<string, unknown> = {};
    const tries: [string, string][] = [["CPU, while(true)", "while (true) {}"], ["CPU, reverse on length 2^53-1", "Array.prototype.reverse.call({length: 2 ** 53 - 1})"], ["heap bomb", "const a = []; while (true) { a.push(new Array(100000).fill(1)); }"],
      ["heap bomb that catches errors", "const a = []; for (;;) try { a.push(new Array(100000).fill(1)); } catch (e) {}"], ["recursion", "const g = n => g(n + 1) + 1; g(0)"], ["nested source", "eval('('.repeat(1e5) + '1' + ')'.repeat(1e5))"],
      ["slow pattern", "/^(a+)+$/.test('a'.repeat(5000) + '!')"], ["output flood", "for (;;) console.log('x'.repeat(1000));"]];
    for (const [name, js] of tries) {
      // Each in a Worker thread, so that this process can look at it from outside and stop it.
      const w = new Worker(new URL("../quickjs-thread.ts", import.meta.url).href);
      const t = performance.now();
      const r = await Promise.race([new Promise((ok) => { w.onmessage = (e) => ok(e.data); w.onerror = (e) => ok({ status: "thread error", error: e.message }); w.postMessage(js); }), Bun.sleep(6000).then(() => null)]);
      const waited = performance.now() - t, t2 = performance.now();
      const closed = new Promise((ok) => w.addEventListener("close", () => ok(true)));
      w.terminate();
      rows[name] = { result: r ?? "still running after 6 s with a limit of 2 s", ms: round(waited), terminated: (await Promise.race([closed, Bun.sleep(2000).then(() => false)])) ? round(performance.now() - t2) + " ms" : "not within 2 s", rssMB: round(process.memoryUsage().rss / (1 << 20)) };
      console.error(name, JSON.stringify(rows[name]));
    }
    out["rows"] = rows;
    break;
  }
  default: throw new Error("bench speed | engines | memory | load | quickjs-limits");
}
console.log(JSON.stringify(out, null, 1));
process.exit(0);
