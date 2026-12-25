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
  stage: (name: string): void => send(Kind.Stage, name),
};

/** The names bound in a context with nothing left out. */
let NAMES: string[] = [];

function fresh(without: ReadonlySet<string>): Box {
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
  if (without.size === 0) NAMES = bind;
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

/** Where a name can be declared: after a keyword, or in a list or a pattern. */
const MAYBE_DECLARED = /(?:\b(?:let|const|var|class|function)\s*\*?\s*|[,{[:]\s*|\.\.\.\s*)([A-Za-z_$][\w$]*)/g;
/**
 * A built-in name, bound in this context, that a source declares for itself, as `const Map = ...` does. Asked before
 * anything runs, as nothing may run twice, and in a context of its own, which keeps the declarations.
 */
function taken(source: string, without: ReadonlySet<string>): string | null {
  const names = new Set(NAMES.filter((n) => !without.has(n)));
  if (!Array.from(source.matchAll(MAYBE_DECLARED), (m) => m[1]!).some((n) => names.has(n))) return null;
  const { context, realm, options } = fresh(without);
  // All declarations of a script are made before its first line runs.
  try { vm.runInContext("throw null;" + source, context, options("probe.js")); }
  catch (e) {
    const name = /^SyntaxError: Can't create duplicate variable: '([^']+)'/.exec(realm.describe(e)[0])?.[1];
    if (name !== undefined && names.has(name)) return name;
  }
  return null;
}

function run(job: Job): Done {
  if (job.owned) return owned(job.code);
  room = job.outputLimit;
  if (job.parseOnly) {
    try { new vm.Script(job.code, { filename: "agent.js" }); }
    catch (e) { return failed(prepared ??= fresh(new Set()), e); }
    return { ok: true, value: null, error: "", line: 0 };
  }
  const sources = [job.helpers ?? "", ...job.skillHelpers.map((h) => h.code), job.code], without = new Set<string>();
  let box = prepared ?? fresh(without);
  prepared = null;
  for (let i = 0; i < sources.length; ) {
    const name = taken(sources[i]!, without);
    if (name === null) { i++; continue; }
    without.add(name);
    box = fresh(without);
  }
  const { context, realm, options } = box;
  const eval_ = (code: string, name: string): unknown => vm.runInContext(code, context, options(name));
  try {
    realm.define(JSON.stringify(job.functions));
    if (job.helpers !== null) {
      wall.stage("helpers");
      try { eval_(job.helpers, "helpers.js"); }
      catch (e) {
        const f = failed(box, e);
        return { ...f, error: "in the agent's helpers.js: " + f.error, line: 0 };
      }
      wall.stage("");
    }
    for (const h of job.skillHelpers) {
      try { eval_(h.code, `skills/${h.name}/helpers.js`); }
      catch (e) { print(`[the skill ${h.name}'s helpers.js failed: ${realm.describe(e)[0]}]\n`); }
    }
    const v = eval_(job.code, "agent.js");
    drainMicrotasks();
    const t = realm.text(v);
    drainMicrotasks();
    return { ok: true, value: typeof t === "string" ? wellFormed(t.length > MAX_RESULT ? t.slice(0, MAX_RESULT) : t) : null, error: "", line: 0 };
  } catch (e) { return failed(box, e); }
}

function failed({ realm }: Box, e: unknown): Done {
  const [message, stack, own] = realm.describe(e);
  // A SyntaxError of the engine's own making, such as a name declared twice, carries the worker's line, not the script's.
  const line = message.includes("Can't create duplicate variable") ? 1 : own || Number(/agent\.js:(\d+)/.exec(stack)?.[1] ?? 0);
  return { ok: false, value: null, error: wellFormed(message.slice(0, 64 << 10)), line };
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
  wall = { call, out: () => {}, stage: () => {} };
  return run(job);
}

export function worker(options: string): never {
  // Made once before the lock, so that what the engine loads late is loaded, and code for the first run is warm.
  run({ code: "1", parseOnly: false, outputLimit: 0, functions: [], helpers: null, skillHelpers: [], owned: false });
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
