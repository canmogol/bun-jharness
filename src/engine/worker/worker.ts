// The engine's process. It locks itself, says it is ready, and then runs agent JavaScript in a bare node:vm context.
//
// Safety doesn't rest on the context. Whatever a script gets hold of in here, the process has no file, no network, no other
// process in sight, and two seccomp filters; the host stops it by killing it, and takes every byte it sends as hostile.
import { drainMicrotasks } from "bun:jsc";
import { readSync, writeSync } from "node:fs";
import vm from "node:vm";
import realmText from "./realm.js" with { type: "text" };
import shimText from "./shim.txt" with { type: "text" };
import fnText from "./fn.txt" with { type: "text" };
import { frame, Kind, MAX_FRAME, MAX_RESULT, type Done, type Job } from "../wire.ts";
import { lock } from "./lock.ts";

const IN = 0, OUT = 1;

function send(kind: Kind, text: string): void {
  const b = frame(kind, text);
  for (let at = 0; at < b.length; ) at += writeSync(OUT, b, at);
}

function readExactly(n: number): Buffer {
  const b = Buffer.allocUnsafe(n);
  for (let at = 0; at < n; ) {
    const got = readSync(IN, b, at, n - at, null);
    if (got === 0) process.exit(0); // the host has gone
    at += got;
  }
  return b;
}

function receive(kind: Kind): string {
  const head = readExactly(5);
  const n = head.readUInt32LE(0);
  if (head[4] !== kind || n > 2 * MAX_FRAME) process.exit(4);
  return readExactly(n).toString("utf8");
}

const wellFormed = (s: string): string => (s.isWellFormed() ? s : s.toWellFormed().replaceAll("\ufffd", "?"));

interface Realm {
  names: string[];
  values: Record<string, unknown>;
  text: (v: unknown) => string | null;
  describe: (e: unknown) => [message: string, stack: string, line: number];
  define: (functions: string) => void;
  noImport: () => Error;
}
interface Box { context: vm.Context; realm: Realm; options: (filename: string) => vm.RunningScriptOptions }

/** What the realm calls out to: the host over the descriptors, or for a measurement a function in this same process. */
let wall = {
  call: (text: string): string => {
    send(Kind.Call, text);
    return receive(Kind.Answer);
  },
  out: (text: string): void => send(Kind.Output, text),
};

function fresh(without: Set<string>): Box {
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY as unknown as object);
  let realm: Realm | undefined;
  // Without this, import() rejects with an error of the worker's own realm, whose constructor leads to all of Bun.
  const options = (filename: string) => ({ filename, importModuleDynamically: () => { throw realm?.noImport(); } }) as vm.RunningScriptOptions;
  const make = vm.runInContext(realmText, context, options("jharness-realm.js")) as (...a: unknown[]) => Realm;
  const raw = (call: string): string => wall.call(wellFormed(call));
  realm = make(raw, print, shimText.trim(), fnText.trim());
  const bind = realm.names.filter((k) => !without.has(k) && /^[A-Za-z_$][\w$]*$/.test(k));
  const set = vm.runInContext(`let {${bind.join(",")}} = {}; (v) => { ({${bind.join(",")}} = v); }`, context, options("jharness-realm.js")) as (v: unknown) => void;
  set(realm.values);
  return { context, realm, options };
}

let room = 0;
function print(s: string): void {
  const n = Buffer.byteLength(s);
  wall.out(wellFormed(n > room ? s.slice(0, room + 1) : s)); // one byte too many tells the host to stop this run
  room -= n;
}

/** The next run's context, made while the worker waits. */
let prepared: Box | null = null;

function run(job: Job): Done {
  if (job.owned) return owned(job.code);
  room = job.outputLimit;
  const without = new Set<string>();
  for (;;) {
    const { context, realm, options } = prepared ?? fresh(without);
    prepared = null;
    try {
      realm.define(JSON.stringify(job.functions));
      if (job.parseOnly) {
        new vm.Script(job.code, { filename: "agent.js" });
        return { ok: true, value: null, error: "", line: 0 };
      }
      const v: unknown = vm.runInContext(job.code, context, options("agent.js"));
      drainMicrotasks();
      const t = realm.text(v);
      drainMicrotasks();
      return { ok: true, value: typeof t === "string" ? wellFormed(t.length > MAX_RESULT ? t.slice(0, MAX_RESULT) : t) : null, error: "", line: 0 };
    } catch (e) {
      const [message, stack, own] = realm.describe(e);
      // A script may declare a name that is bound above, such as `const Map = ...`. Nothing of it has run yet: bind less.
      const twice = /^SyntaxError: Can't create duplicate variable: '([^']+)'/.exec(message)?.[1];
      if (twice && realm.names.includes(twice) && !without.has(twice)) {
        without.add(twice);
        continue;
      }
      const line = own || Number(/agent\.js:(\d+)/.exec(stack)?.[1] ?? 0);
      return { ok: false, value: null, error: wellFormed(message.slice(0, 64 << 10)), line };
    }
  }
}

/** Step A4: assume a script got out of its context. The code has require, Bun, process and this process's own `send`. */
function owned(code: string): Done {
  try {
    const f = new Function("require", "send", "Kind", "readSync", "writeSync", code) as (...a: unknown[]) => unknown;
    const v = f(require, send, { Call: Kind.Call, Output: Kind.Output, Done: Kind.Done, Ready: Kind.Ready }, readSync, writeSync);
    return { ok: true, value: typeof v === "string" ? v : JSON.stringify(v) ?? null, error: "", line: 0 };
  } catch (e) {
    return { ok: false, value: null, error: String(e), line: 0 };
  }
}

/** For measurements only: the same context and wrapper inside the host's own process, with no wall at all. */
export function runHere(job: Job, call: (text: string) => string): Done {
  wall = { call, out: () => {} };
  return run(job);
}

export function worker(options: string): never {
  // Made once before the lock, so that what the engine loads late is loaded, and code for the first run is warm.
  run({ code: "1", parseOnly: false, outputLimit: 0, functions: [], owned: false });
  new Intl.DateTimeFormat("en-US").format(0);
  prepared = fresh(new Set());
  const locked = options.includes("nolock") ? "not locked" : lock(Number(/cpu=(\d+)/.exec(options)?.[1] ?? 0));
  send(Kind.Ready, locked);
  for (;;) {
    const job = JSON.parse(receive(Kind.Job)) as Job;
    send(Kind.Done, JSON.stringify(run(job)));
    prepared ??= fresh(new Set()); // only a worker that is kept gets here in time
  }
}
