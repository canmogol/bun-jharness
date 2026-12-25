// The host's side of the engine: one locked process for each run, watched from outside and stopped by killing it.
//
// Walls, from the outside in: bubblewrap (own user, pid, network, mount, ipc, uts and cgroup namespaces; no files but the
// program and its libraries, read-only; an empty environment), a cgroup with a hard memory limit, two seccomp filters, and
// last a bare context. Only frames of text cross, and every one is checked here.
import { closeSync, existsSync, openSync, readFileSync, realpathSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FileSink, Subprocess } from "bun";
import * as Environment from "../events/environment.ts";
import { usage } from "./mac.ts";
import { outer } from "./seccomp.ts";
import { frame, Kind, MAX_FRAME, MAX_RESULT, MB, type Done, type Job } from "./wire.ts";

export interface Limits { memory: number; heap: number; cpuMs: number; wallMs: number; output: number }

const profile = (memory: number, heap: number, cpu: number, wall: number): Limits =>
  ({ memory: memory * MB, heap: heap * MB, cpuMs: cpu * 1000, wallMs: wall * 1000, output: 256 << 10 });
/** The three profiles of product/tech-stack.md. */
export const PROFILES = { main: profile(512, 256, 30, 900), subagent: profile(256, 128, 30, 900), plugin: profile(128, 64, 2, 60) };

export function validate(l: Limits): Limits {
  for (const [k, v] of Object.entries(l)) if (!Number.isFinite(v) || v <= 0) throw new Error(`the limit ${k} is missing or out of range`);
  if (l.heap > l.memory || l.memory < 64 * MB) throw new Error("the memory limits are out of range");
  return l;
}

/** A run's wall clock, without the time its host calls mark as waiting for the user or a subagent. Pauses may nest. */
export class Clock {
  #paused = 0;
  #since = 0;
  #depth = 0;
  readonly #start = performance.now();
  pause(): void { if (this.#depth++ === 0) this.#since = performance.now(); }
  resume(): void { if (this.#depth > 0 && --this.#depth === 0) this.#paused += performance.now() - this.#since; }
  get isPaused(): boolean { return this.#depth > 0; }
  get wall(): number {
    const now = performance.now();
    return now - this.#start - this.#paused - (this.#depth > 0 ? now - this.#since : 0);
  }
}

/** Answers one api call with JSON: {"value": string} or {"error": string}. A run that is stopped doesn't wait for it. */
export type Host = (method: string, args: (string | null)[], clock: Clock, signal: AbortSignal) => string | Promise<string>;

export interface Result {
  status: "ok" | "error" | "limit" | "cancelled" | "failed";
  value: string | null;
  error: string;
  line: number;
  limit: string;
  output: string;
  ms: number;
  cpuMs: number;
  /** Most memory the worker had in use, files included, as far as the watcher saw. */
  peakMB: number;
}

export interface Options {
  /** A fresh context in the same process, instead of a fresh process for each run. */
  reuse?: boolean;
  /** Start the next worker as soon as one is taken. */
  spare?: boolean;
  /** For tests and measurements only. */
  cgroup?: "scope" | "none";
  bare?: boolean;
  owned?: boolean;
  env?: Record<string, string>;
  /** For tests, which run in Bun itself: the engine's program. */
  program?: string;
}

/** What one run gets: the block, and what is defined before it. */
export interface Block extends Partial<Pick<Job, "functions" | "helpers" | "skillHelpers">> { code: string }

/** The worker's program: beside this one, or this one itself with a flag. */
export function program(): string[] {
  const own = realpathSync(process.execPath);
  const beside = join(dirname(own), "jharness-engine");
  return existsSync(beside) ? [beside] : [own, "--engine-worker"];
}

/** The shared libraries this process itself was loaded with; the worker is made by the same Bun and needs the same. */
function libraries(): string[] {
  const l = new Set<string>();
  for (const m of readFileSync("/proc/self/maps", "utf8").matchAll(/ (\/\S+\.so[.\d]*)$/gm)) {
    if (/\/(ld-linux-[\w-]+|libc|libm|libdl|libpthread)\.so/.test(m[1]!)) l.add(m[1]!);
  }
  return [...l];
}

let bwrapArgs: string[] | null = null;
function sandbox(): string[] {
  if (bwrapArgs) return bwrapArgs;
  // Not --as-pid-1: with it, bubblewrap 0.11.1 leaves the engine running when the host is killed.
  const a = ["--unshare-all", "--die-with-parent", "--new-session", "--clearenv", "--cap-drop", "ALL"];
  const libs = libraries();
  for (const lib of libs) a.push("--ro-bind", lib, lib);
  const loader = libs.find((x) => x.includes("ld-linux"));
  const known = process.arch === "x64" ? "/lib64/ld-linux-x86-64.so.2" : "/lib/ld-linux-aarch64.so.1"; // written into every program
  if (loader && loader !== known) a.push("--ro-bind", loader, known);
  const dirs = new Set(libs.map((x) => dirname(x)));
  for (const d of dirs) if (d.startsWith("/usr/")) a.push("--symlink", d, d.slice(4)); // the loader looks in /lib/... too
  bwrapArgs = a;
  return a;
}

/** The outer filter in an unlinked file: bubblewrap reads it from a descriptor. */
function filterFile(): number {
  const path = join(Environment.get("XDG_RUNTIME_DIR") ?? "/tmp", `jharness-${process.pid}-${crypto.randomUUID()}.bpf`);
  const w = openSync(path, "wx+", 0o600);
  writeSync(w, outer());
  const r = openSync(path, "r");
  closeSync(w);
  unlinkSync(path);
  return r;
}

const MAC = process.platform === "darwin";
const TICK = 10; // ms per clock tick in /proc/PID/stat; USER_HZ is 100 on x86-64 and ARM64
/** The size of a page: 4 KB, but 16 or 64 KB on some ARM64 kernels. From the numbers the kernel gave this process (AT_PAGESZ). */
const PAGE = ((): number => {
  if (MAC) return 0;
  const aux = readFileSync("/proc/self/auxv");
  for (let i = 0; i + 16 <= aux.length; i += 16) if (aux.readBigUInt64LE(i) === 6n) return Number(aux.readBigUInt64LE(i + 8));
  throw new Error("the page size is unknown");
})();

class Worker {
  readonly proc: Subprocess<"pipe", "pipe", "ignore">;
  readonly #in: FileSink;
  readonly #out: { read(): Promise<{ done: boolean; value?: Uint8Array | undefined }> };
  #have: Uint8Array[] = [];
  #size = 0;
  pid = 0;
  /** With bubblewrap's two processes, for measuring. */
  pids: number[] = [];
  idleMB = 0;
  readonly ready: Promise<void>;

  constructor(l: Limits, o: Options) {
    const jsc: Record<string, string> = {
      // The collector sizes its steps by this, so that garbage doesn't look like a full heap. It doesn't stop a script.
      BUN_JSC_forceRAMSize: String(2 * l.heap), BUN_JSC_useWasm: "0", BUN_JSC_useShadowRealm: "0",
      BUN_JSC_numberOfGCMarkers: "2", ...o.env,
    };
    const prog = o.program ? [realpathSync(o.program)] : program();
    let argv: string[];
    const stdio: ["pipe", "pipe", "ignore", ...number[]] = ["pipe", "pipe", "ignore"];
    let filter = -1;
    if (o.bare) argv = [...prog, "nolock"];
    else if (MAC) argv = [...prog, o.reuse ? "" : "cpu=" + (Math.ceil(l.cpuMs / 1000) + 5)]; // it shuts itself in: mac.ts
    else {
      filter = filterFile();
      stdio.push(filter);
      argv = ["bwrap", ...sandbox(), "--seccomp", "3", "--ro-bind", prog[0]!, "/engine"];
      for (const [k, v] of Object.entries(jsc)) argv.push("--setenv", k, v);
      argv.push("--", "/engine", ...prog.slice(1), o.reuse ? "" : "cpu=" + (Math.ceil(l.cpuMs / 1000) + 5));
      if (o.cgroup !== "none") {
        argv = ["systemd-run", "--user", "--scope", "--quiet", "--collect", "-p", `MemoryMax=${l.memory}`, "-p", "MemorySwapMax=0", "-p", "TasksMax=64", "-p", "OOMPolicy=continue", "--", ...argv];
      }
    }
    // systemd-run needs the user's bus; the worker itself gets nothing of this environment.
    const env: Record<string, string> = o.bare || MAC ? jsc : { PATH: "/usr/bin:/bin" };
    if (!o.bare && !MAC) for (const k of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
      const v = Environment.get(k);
      if (v) env[k] = v;
    }
    this.proc = Bun.spawn(argv, {
      stdio: stdio as ["pipe", "pipe", "ignore"], env, cwd: "/",
    });
    if (filter >= 0) closeSync(filter);
    this.#in = this.proc.stdin;
    this.#out = this.proc.stdout.getReader();
    this.ready = this.#start(o);
    this.ready.catch(() => {});
  }

  async #start(o: Options): Promise<void> {
    const f = await this.read();
    if (!f || f.kind !== Kind.Ready || (!o.bare && f.text !== "locked")) {
      this.kill();
      throw new Error("the engine's process did not start");
    }
    // bubblewrap stays as the parent, and its child is process 1 of the sandbox; the worker is that one's only child.
    const child = (pid: number): number => Number(readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(" ")[0]);
    this.pid = o.bare || MAC ? this.proc.pid : child(child(this.proc.pid));
    if (!this.pid) throw new Error("the engine's process was not found");
    this.pids = o.bare || MAC ? [this.pid] : [this.proc.pid, child(this.proc.pid), this.pid];
    this.idleMB = this.memoryMB().own;
  }

  /** The next frame, or null when the worker is gone or sent nonsense. */
  async read(): Promise<{ kind: number; text: string } | null> {
    const want = async (n: number): Promise<boolean> => {
      while (this.#size < n) {
        const { done, value } = await this.#out.read();
        if (done || !value) return false;
        this.#have.push(value);
        this.#size += value.length;
      }
      if (this.#have.length > 1) this.#have = [Buffer.concat(this.#have)];
      return true;
    };
    if (!(await want(5))) return null;
    const head = this.#have[0]!;
    const n = head[0]! | (head[1]! << 8) | (head[2]! << 16) | (head[3]! << 24);
    const kind = head[4]!;
    if (n < 0 || n > MAX_FRAME) throw new Refused("a frame of " + (n >>> 0) + " bytes");
    if (!(await want(5 + n))) return null;
    const all = this.#have[0]!;
    const text = Buffer.from(all.buffer, all.byteOffset + 5, n).toString("utf8");
    this.#have = all.length > 5 + n ? [all.subarray(5 + n)] : [];
    this.#size -= 5 + n;
    return { kind, text };
  }

  /** Resolves when the worker has taken it, so that one that never reads can't fill the host's memory. */
  async send(kind: Kind, text: string): Promise<void> {
    try {
      this.#in.write(frame(kind, text));
      await this.#in.flush();
    } catch { /* it has just died; the reader says so */ }
  }

  /** CPU time of all the worker's threads, the JIT's and the collector's included. */
  cpuMs(): number {
    if (MAC) return usage(this.pid)?.cpuMs ?? 0;
    try {
      const s = readFileSync(`/proc/${this.pid}/stat`, "utf8");
      const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
      return (Number(f[11]) + Number(f[12])) * TICK;
    } catch { return 0; }
  }

  /** Memory in use: all resident pages, and the worker's own, without those of files. */
  memoryMB(): { all: number; own: number } {
    if (MAC) {
      const u = usage(this.pid);
      return { all: (u?.resident ?? 0) / MB, own: (u?.footprint ?? 0) / MB };
    }
    try {
      const f = readFileSync(`/proc/${this.pid}/statm`, "utf8").split(" ");
      return { all: (Number(f[1]) * PAGE) / MB, own: ((Number(f[1]) - Number(f[2])) * PAGE) / MB };
    } catch { return { all: 0, own: 0 }; }
  }

  /** How the process ended, or "" while it runs. bubblewrap reports the worker's signal N as code 128 + N. */
  get ended(): string {
    if (this.proc.signalCode) return String(this.proc.signalCode);
    return this.proc.exitCode === null ? "" : this.proc.exitCode === 137 ? "SIGKILL" : "code " + this.proc.exitCode;
  }

  kill(): void {
    try { if (this.pid && this.pid !== this.proc.pid) process.kill(this.pid, "SIGKILL"); } catch { /* gone */ }
    this.proc.kill("SIGKILL");
  }
}

class Refused extends Error {}

type Stop = "cpu" | "wall" | "output" | "heap" | "cancel";

/** One agent's engine. One run at a time; cancel() may be called whenever. */
export class Engine {
  readonly limits: Limits;
  readonly #o: Options;
  #next: Worker | null = null;
  #halt: ((why: Stop) => void) | null = null;
  #closed = false;

  constructor(limits: Limits, o: Options = {}) {
    this.limits = validate(limits);
    this.#o = { spare: true, ...o };
    if (this.#o.spare) this.#next = new Worker(limits, this.#o);
  }

  /** For measurements: the idle worker, once it is ready. */
  async idle(): Promise<{ pid: number; pids: number[]; idleMB: number }> {
    this.#next ??= new Worker(this.limits, this.#o);
    await this.#next.ready;
    return { pid: this.#next.pid, pids: this.#next.pids, idleMB: this.#next.idleMB };
  }

  cancel(): void { this.#halt?.("cancel"); }

  close(): void {
    this.#closed = true;
    this.#halt?.("cancel");
    this.#next?.kill();
    this.#next = null;
  }

  check(code: string): Promise<Result> { return this.run(code, () => '{"error":"parsing only"}', true); }

  async run(block: string | Block, host: Host, parseOnly = false): Promise<Result> {
    const b = typeof block === "string" ? { code: block } : block;
    const l = this.limits, t0 = performance.now(), clock = new Clock(), abort = new AbortController();
    const r: Result = { status: "failed", value: null, error: "", line: 0, limit: "", output: "", ms: 0, cpuMs: 0, peakMB: 0 };
    const output: string[] = [];
    let stage = "", printed = 0, why: Stop | null = null, w: Worker | null = null;
    let stopped!: () => void;
    const halted = new Promise<null>((ok) => { stopped = () => ok(null); });
    const halt = (s: Stop): void => {
      if (why) return;
      why = s;
      w?.kill();
      abort.abort();
      stopped();
    };
    if (this.#halt) throw new Error("this engine is running");
    this.#halt = halt;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done: Done | null = null;
    try {
      // A spare that died while it waited is replaced once.
      for (let i = 0; i < 2 && !w && !why; i++) {
        const x = this.#next ?? new Worker(l, this.#o);
        this.#next = null;
        if ((await Promise.race([x.ready.then(() => true, () => false), halted.then(() => true)])) && !x.ended) w = x;
        else x.kill();
      }
      if (!w && !why) throw new Error("the engine's process did not start");
      if (w && why) (w as Worker).kill();
      if (w && !why) {
        const cpu0 = w.cpuMs(), box: Worker = w;
        const watch = (): void => {
          r.cpuMs = Math.max(r.cpuMs, box.cpuMs() - cpu0);
          const mb = box.memoryMB();
          r.peakMB = Math.max(r.peakMB, mb.all);
          const wall = clock.wall;
          if (r.cpuMs >= l.cpuMs) return halt("cpu");
          if (wall >= l.wallMs) return halt("wall");
          if (mb.own - box.idleMB > l.heap / MB) return halt("heap");
          // Several threads can use CPU time faster than the clock runs, so look again before the limit could be reached.
          timer = setTimeout(watch, Math.max(1, Math.min(10, l.wallMs - wall, (l.cpuMs - r.cpuMs) / 2)));
        };
        timer = setTimeout(watch, 2);
        await Promise.race([halted, box.send(Kind.Job, JSON.stringify({ functions: [], helpers: null, skillHelpers: [], ...b, code: b.code.toWellFormed(), parseOnly, outputLimit: l.output, owned: this.#o.owned ?? false } satisfies Job))]);
        while (!why) {
          const f = await Promise.race([box.read(), halted]);
          if (!f) break;
          if (f.kind === Kind.Output) {
            printed += Buffer.byteLength(f.text);
            if (printed > l.output) halt("output");
            else if (f.text) output.push(f.text);
          } else if (f.kind === Kind.Stage) stage = f.text === "helpers" ? "in the agent's helpers.js: " : "";
          else if (f.kind === Kind.Call) {
            const [method, ...args] = readCall(f.text);
            const a = await Promise.race([answer(host, method, args, clock, abort.signal), halted]);
            if (a !== null) await Promise.race([halted, box.send(Kind.Answer, a)]);
          } else if (f.kind === Kind.Done) {
            done = readDone(f.text);
            break;
          } else throw new Refused("a frame of type " + f.kind);
        }
        r.cpuMs = Math.max(r.cpuMs, box.cpuMs() - cpu0);
      }
    } catch (e) {
      r.error = e instanceof Refused ? "the engine's process sent " + e.message + " and was stopped" : e instanceof Error ? e.message : String(e);
    } finally {
      clearTimeout(timer);
      this.#halt = null;
    }
    r.output = output.join("");
    if (why) {
      name(r, why, l);
      if (r.status === "limit") r.error = stage + r.error;
    }
    else if (done) {
      r.status = done.ok ? "ok" : "error";
      r.value = done.value;
      r.error = done.error;
      r.line = done.line;
    } else if (!r.error && w) {
      await Promise.race([w.proc.exited, Bun.sleep(500)]);
      // Nobody but the kernel's memory limit kills the worker with SIGKILL when the host didn't.
      if (w.ended === "SIGKILL") limit(r, "engine.MaxIsolateMemory", `Maximum engine memory of ${l.memory} bytes exceeded.`);
      else r.error = `the engine's process ended (${w.ended || "no answer"})`;
    }
    // Nothing of a run reaches the next one: the process goes, unless it is kept for a measurement.
    if (w && this.#o.reuse && done && !why) this.#next = w;
    else {
      w?.kill();
      if (this.#o.spare && !this.#closed) this.#next = new Worker(l, this.#o);
    }
    r.ms = performance.now() - t0;
    return r;
  }
}

function limit(r: Result, name: string, message: string): void {
  r.status = "limit";
  r.limit = name;
  r.error = message;
}

/** A stopped run, with GraalJS's names for the limits. */
function name(r: Result, why: Stop, l: Limits): void {
  if (why === "cpu") limit(r, "sandbox.MaxCPUTime", `Maximum CPU time limit of ${l.cpuMs / 1000}s exceeded.`);
  else if (why === "heap") limit(r, "sandbox.MaxHeapMemory", `Maximum heap memory limit of ${l.heap} bytes exceeded.`);
  else if (why === "output") limit(r, "sandbox.MaxOutputStreamSize", `Maximum output stream size of ${l.output} exceeded.`);
  else {
    r.status = "cancelled";
    r.limit = why === "wall" ? "wallClock" : "";
    r.error = why === "wall" ? `stopped by the wall-clock watchdog after ${l.wallMs / 1000} s` : "interrupted";
  }
}

function readCall(text: string): [string, ...(string | null)[]] {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Refused("a call that isn't JSON"); }
  if (!Array.isArray(v) || v.length < 1 || v.length > 8 || typeof v[0] !== "string" || !v.every((x) => x === null || typeof x === "string")) throw new Refused("a call that isn't a list of texts");
  return v as [string, ...(string | null)[]];
}

function readDone(text: string): Done {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Refused("a result that isn't JSON"); }
  const o = v as Partial<Record<keyof Done, unknown>> | null;
  if (typeof o !== "object" || o === null || typeof o.ok !== "boolean" || !(o.value === null || typeof o.value === "string") || typeof o.error !== "string" || !Number.isSafeInteger(o.line)) throw new Refused("a result of the wrong shape");
  return { ok: o.ok, value: o.value?.slice(0, MAX_RESULT) ?? null, error: o.error.slice(0, 64 << 10), line: o.line as number };
}

async function answer(host: Host, method: string, args: (string | null)[], clock: Clock, signal: AbortSignal): Promise<string> {
  try { return await host(method, args, clock, signal); }
  catch (e) { return JSON.stringify({ error: "host error: " + (e instanceof Error ? e.message : String(e)) }); }
}
