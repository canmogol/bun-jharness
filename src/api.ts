// The host's answers to the api calls of the spike: readFile, writeFile, editFile, listFiles, grep, deleteFile, stat, emit.
import { lstatSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { Engine, PROFILES } from "./engine.ts";
import type { Events, Fields } from "./events.ts";
import { glob as globOf } from "./glob.ts";
import type { Policy, Target } from "./policy.ts";
import { bytes, code, NotPlain, reading, remove, save } from "./safefs.ts";

const MAX_READ = 1 << 20, MAX_WRITE = 10 << 20;
export type Mode = "plan" | "ask" | "accept-edits" | "auto";
type Arg = string | null | undefined;

const failure = (message: string): string => JSON.stringify({ error: message });
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const text = (b: Uint8Array): string | null => { try { return utf8.decode(b); } catch { return null; } };
const folderOf = (rel: string): string => (rel.startsWith("/") ? "" : posix.dirname(rel));
const size = (s: string): number => Buffer.byteLength(s);

function request(s: Arg, keys: string[]): Record<string, unknown> {
  if (!s) return {};
  let v: unknown;
  try { v = JSON.parse(s); } catch { v = null; }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("the query is not a JSON object");
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw new Error(`json: unknown field "${k}"`);
  return v as Record<string, unknown>;
}

function whole(o: Record<string, unknown>, k: string, from: number, to: number): number | null {
  const v = o[k];
  if (v === undefined) return null;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < from || (to > 0 && v > to)) throw new Error(`"${k}" must be a whole number from ${from} ${to > 0 ? "to " + to : "up"}`);
  return v;
}

export class Api {
  readonly #bus: Events;
  readonly #pol: Policy;
  readonly #mode: Mode;
  #matcher: Engine | null = null;

  constructor(bus: Events, pol: Policy, mode: Mode) {
    this.#bus = bus;
    this.#pol = pol;
    this.#mode = mode;
  }

  close(): void { this.#matcher?.close(); }

  readonly call = async (method: string, a: (string | null)[]): Promise<string> => {
    try {
      switch (method) {
        case "readFile": return await this.#readFile(a[0], a[1]);
        case "writeFile": return await this.#writeFile(a[0], a[1]);
        case "editFile": return await this.#editFile(a[0], a[1], a[2]);
        case "deleteFile": return await this.#deleteFile(a[0]);
        case "listFiles": return await this.#listFiles(a[0]);
        case "grep": return await this.#grep(a[0]);
        case "stat": return await this.#stat(a[0]);
        case "emit": return this.#emit(a[0]);
      }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.#bus.publish("api.call", { api: method, status: "error", summary: method, error });
      return failure(error);
    }
    return failure(`api.${method} isn't part of this spike`);
  };

  /** PermissionEngine.decide, for a run nobody can answer. */
  #decide(kind: string, summary: string): [allowed: boolean, reason: string] {
    if (kind === "read") return [true, "read-only"];
    if (this.#mode === "plan") return [false, "plan mode is read-only: " + summary];
    if (this.#mode === "auto") return [true, "auto mode"];
    if (this.#mode === "accept-edits" && kind === "write") return [true, "accept-edits mode"];
    return [false, "no one could answer, as this run has no prompt (allow it with a saved rule or --mode, or run jharness in a terminal): " + summary];
  }

  async #gate(api: string, kind: string, summary: string, folder: string, body: () => string | Promise<string>): Promise<string> {
    const [allowed, reason] = this.#decide(kind, summary);
    this.#bus.publish("permission.decided", { api, kind, allowed, reason, summary });
    if (!allowed) {
      this.#bus.denied.push({ agent: "main", api, summary, reason });
      this.#bus.publish("api.call", { api, status: "denied", summary });
      return failure("permission denied: " + reason);
    }
    const f: Fields = { api, status: "ok", summary };
    let answer: string;
    try {
      answer = JSON.stringify({ value: await body() });
    } catch (e) {
      f["status"] = "error";
      f["error"] = e instanceof Error ? e.message : String(e);
      answer = failure(f["error"] as string);
    }
    if (folder !== "" && folder !== ".") f["folders"] = [folder];
    this.#bus.publish("api.call", f);
    return answer;
  }

  /** A checked file's content, or its size alone when it is over max. A file or folder swapped since the check is refused. */
  #load(t: Target, max: number): { content: Buffer | null; size: number } {
    return this.#open(t, (fd, st) => ({ content: st.size > max ? null : bytes(fd, 0, st.size), size: st.size }));
  }

  #open<T>(t: Target, f: Parameters<typeof reading<T>>[2]): T {
    try { return reading(t.root, t.rel, f); } catch (e) {
      if (code(e) === "ENOENT") throw new Error("no such file: " + t.display);
      if (code(e) === "ELOOP" || code(e) === "ENOTDIR") throw new Error(`${t.display} changed after it was checked (${code(e)})`);
      if (e instanceof NotPlain) throw new Error(t.display + " is not a plain file");
      throw e;
    }
  }

  #isFolder(t: Target): boolean { return statSync(t.path, { throwIfNoEntry: false })?.isDirectory() ?? false; }

  #readFile(path: Arg, options: Arg): Promise<string> {
    const t = this.#pol.read(path ?? "");
    const keys = ["fromLine", "lines", "offset", "length"];
    let o: Record<string, unknown> = {};
    if (options) {
      o = JSON.parse(options) as Record<string, unknown>;
      for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error(`readFile doesn't take "${k}" (it takes fromLine, length, lines, offset)`);
    }
    const from = whole(o, "fromLine", 1, 0), lines = whole(o, "lines", 1, 100000), offset = whole(o, "offset", 0, 0), length = whole(o, "length", 1, MAX_READ);
    const byLines = from !== null || lines !== null, byBytes = offset !== null || length !== null;
    if (byLines && byBytes) throw new Error("readFile takes {fromLine, lines} or {offset, length}, not both");
    const first = from ?? 1;
    const what = byLines ? (lines === null ? ` (from line ${first})` : ` (lines ${first} to ${first + lines - 1})`) : byBytes ? ` (bytes from ${offset ?? 0}, up to ${length ?? MAX_READ})` : "";
    return this.#gate("readFile", "read", "read " + t.display + what, folderOf(t.display), () => {
      if (this.#isFolder(t)) throw new Error(t.display + " is a folder");
      if (!byLines && !byBytes) {
        const { content, size: n } = this.#load(t, MAX_READ);
        if (!content) throw new Error(`${t.display} is ${n} bytes; readFile reads up to ${MAX_READ} at a time: read it in parts with {fromLine, lines} or {offset, length}, or use api.readBytes for binary files`);
        const s = text(content);
        if (s === null) throw new Error(t.display + " is not UTF-8 text; api.readBytes reads it as base64 or hex, or in another charset");
        return s;
      }
      return this.#open(t, (fd, st) => {
        if (byBytes) {
          let b = bytes(fd, offset ?? 0, Math.min(length ?? MAX_READ, Math.max(0, st.size - (offset ?? 0))));
          for (let i = 0; i < 3 && b.length && (b[0]! & 0xc0) === 0x80; i++) b = b.subarray(1);
          for (let i = 0; i < 3 && b.length && text(b) === null; i++) b = b.subarray(0, -1);
          return b.toString("utf8");
        }
        // Line by line, in pieces of 1 MB, so that a huge file is never in memory whole.
        let out = "", room = MAX_READ, no = 1, rest: Buffer = Buffer.alloc(0), at = 0;
        const last = lines === null ? Infinity : first + lines - 1;
        for (;;) {
          const piece = bytes(fd, at, 1 << 20);
          at += piece.length;
          const end = piece.length < 1 << 20;
          const all: Buffer = rest.length ? Buffer.concat([rest, piece]) : piece;
          let p = 0;
          for (;;) {
            let nl = all.indexOf(10, p);
            if (nl < 0) { if (!end || p >= all.length) break; nl = all.length; }
            if (no > last) return out;
            if (no >= first) {
              const line = all.toString("utf8", p, nl > p && all[nl - 1] === 13 ? nl - 1 : nl) + "\n";
              room -= size(line);
              if (room < 0) return out;
              out += line;
            }
            no++;
            p = nl + 1;
          }
          if (end) return out;
          rest = all.subarray(p);
          if (rest.length > 64 << 20) throw new Error(t.display + " has a line that is too long to read by lines");
        }
      });
    });
  }

  #textOf(t: Target): string | null {
    try { const { content } = this.#load(t, MAX_READ); return content && text(content); } catch { return null; }
  }

  #changed(rel: string, diff: string, deleted: boolean): void {
    this.#bus.publish("file.changed", { path: rel, diff, ...(deleted ? { deleted: true } : {}) });
    if (!this.#bus.changed.includes(rel)) this.#bus.changed.push(rel);
  }

  #writeFile(path: Arg, content: Arg): Promise<string> {
    const t = this.#pol.write(path ?? "");
    if (content === null || content === undefined) throw new Error("content is missing");
    return this.#gate("writeFile", "write", `write ${t.display} (${size(content)} bytes)`, folderOf(t.display), () => {
      if (size(content) > MAX_WRITE) throw new Error(`content is ${size(content)} bytes; the limit is ${MAX_WRITE}`);
      if (this.#isFolder(t)) throw new Error(t.display + " is a folder");
      const before = this.#textOf(t);
      save(t.root, t.rel, Buffer.from(content));
      this.#changed(t.display, unified(t.display, before, content), false);
      return JSON.stringify({ path: t.display, bytes: size(content) });
    });
  }

  #editFile(path: Arg, from: Arg, to: Arg): Promise<string> {
    const t = this.#pol.write(path ?? "");
    if (!from || to === null || to === undefined) throw new Error("editFile needs a non-empty oldText and a newText");
    return this.#gate("editFile", "write", "edit " + t.display, folderOf(t.display), () => {
      const { content } = this.#load(t, MAX_WRITE);
      if (!content) throw new Error(t.display + " is too large to edit");
      const before = text(content);
      if (before === null) throw new Error(t.display + " is not UTF-8 text");
      const first = before.indexOf(from);
      if (first < 0) throw new Error("oldText was not found in " + t.display);
      let n = 0;
      for (let at = first; at >= 0; at = before.indexOf(from, at + 1)) n++;
      if (n > 1) throw new Error(`oldText occurs ${n} times in ${t.display}; include more context so it occurs once`);
      const after = before.slice(0, first) + to + before.slice(first + from.length);
      save(t.root, t.rel, Buffer.from(after));
      this.#changed(t.display, unified(t.display, before, after), false);
      return JSON.stringify({ path: t.display, replacements: 1 });
    });
  }

  #deleteFile(path: Arg): Promise<string> {
    const t = this.#pol.remove(path ?? "");
    const st = lstatSync(t.path, { throwIfNoEntry: false });
    if (st?.isDirectory()) throw new Error(t.display + " is a folder; use api.deleteFolder");
    if (!st?.isFile()) throw new Error("no such file: " + t.display);
    return this.#gate("deleteFile", "write", `delete ${t.display} (${st.size} bytes)`, folderOf(t.display), () => {
      const before = this.#textOf(t);
      remove(t.root, t.rel);
      this.#changed(t.display, before === null ? "" : unified(t.display, before, null), true);
      return JSON.stringify({ path: t.display, bytes: st.size });
    });
  }

  #stat(path: Arg): Promise<string> {
    const t = this.#pol.read(path ?? "");
    return this.#gate("stat", "read", "stat " + t.display, folderOf(t.display), () => {
      let st;
      try { st = lstatSync(t.path, { bigint: true, throwIfNoEntry: false }); } catch { /* a file where a folder should be */ }
      if (!st) return JSON.stringify({ path: t.display, exists: false, type: null });
      const type = st.isDirectory() ? "folder" : st.isFile() ? "file" : st.isSymbolicLink() ? "link" : "other";
      const s = st.mtimeNs / 1_000_000_000n, frac = String(st.mtimeNs % 1_000_000_000n).padStart(9, "0").replace(/(000)+$/, "");
      const modified = new Date(Number(s) * 1000).toISOString().slice(0, 19) + (frac ? "." + frac : "") + "Z";
      return JSON.stringify({ path: t.display, exists: true, type, ...(st.isFile() ? { bytes: Number(st.size) } : {}), modified });
    });
  }

  #emit(raw: Arg): string {
    const s = raw ?? "";
    if (size(s) > 64 << 10) return failure(`event is ${size(s)} bytes; the limit is ${64 << 10}`);
    let m: unknown;
    try { m = JSON.parse(s); } catch { m = null; }
    if (typeof m !== "object" || m === null || Array.isArray(m)) return failure("event is not a JSON object");
    const { id: _i, ts: _t, session: _s, agent: _a, turn: _u, source: _o, type, level: _l, ...rest } = m as Fields;
    if (typeof type !== "string" || !/^(agent|custom)\./.test(type)) return failure("guest events must have type agent.* or custom.*");
    return JSON.stringify({ value: this.#bus.publish(type, rest, "guest") });
  }

  #query(s: Arg, keys: string[]): { q: Record<string, unknown>; t: Target; max: number; glob: string } {
    const q = request(s, keys);
    for (const k of ["pattern", "path", "glob"]) if (q[k] !== undefined && typeof q[k] !== "string") throw new Error(`"${k}" must be text`);
    const max = q["max"] ?? 200;
    if (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 5000) throw new Error('"max" must be 1 to 5000');
    return { q, t: this.#pol.read((q["path"] as string) || "."), max, glob: (q["glob"] as string | undefined) ?? "" };
  }

  /** Walks a folder like JavaSearch: sorted, without hidden files, links and denied paths. No .gitignore. */
  #files(dir: Target, glob: string): string[] {
    let match = (_: string): boolean => true;
    if (glob) {
      const not = glob.startsWith("!"), g = not ? glob.slice(1) : glob;
      if (g.length > 1000) throw new Error("bad glob: it is too long");
      const is = globOf(g.replace(/^\//, ""), true);
      match = (rel) => is(g.includes("/") ? rel : posix.basename(rel)) !== not;
    }
    const out: string[] = [];
    const walk = (at: string): void => {
      let list;
      try { list = readdirSync(join(this.#pol.root, at), { withFileTypes: true }); } catch { return; }
      list.sort((x, y) => (x.name < y.name ? -1 : 1));
      for (const e of list) {
        const rel = at === "." ? e.name : at + "/" + e.name;
        if (e.name.startsWith(".") || this.#pol.denied(rel)) continue;
        if (e.isDirectory()) walk(rel);
        else if (e.isFile() && match(rel)) out.push(rel);
      }
    };
    walk(dir.rel);
    return out;
  }

  #listFiles(s: Arg): Promise<string> {
    const { t, max, glob } = this.#query(s, ["path", "glob", "max"]);
    return this.#gate("listFiles", "read", "list " + t.display + (glob ? " " + glob : ""), t.display, () => {
      if (!this.#isFolder(t)) throw new Error(t.display + " is not a folder");
      const l = this.#files(t, glob);
      return JSON.stringify({ files: l.slice(0, max), truncated: l.length > max });
    });
  }

  #grep(s: Arg): Promise<string> {
    const { q, t, max, glob } = this.#query(s, ["pattern", "path", "glob", "max", "ignoreCase"]);
    const pattern = q["pattern"] as string | undefined;
    if (!pattern) throw new Error('grep needs a "pattern"');
    const folder = this.#isFolder(t);
    return this.#gate("grep", "read", `grep ${pattern} in ${t.display}`, folder ? t.display : folderOf(t.display), async () => {
      if (!lstatSync(t.path, { throwIfNoEntry: false })) throw new Error("no such file or folder: " + t.display);
      const found = await this.#search(pattern, q["ignoreCase"] === true, folder ? this.#files(t, glob) : [t.rel], max);
      return JSON.stringify(found);
    });
  }

  /**
   * JavaScript patterns backtrack, and this process has one thread: an agent's pattern would stop everything. So the
   * matching runs in a locked engine too, with its limits, and gets the files' text through a call of its own.
   */
  async #search(pattern: string, ignoreCase: boolean, files: string[], max: number): Promise<{ matches: unknown[]; truncated: boolean }> {
    this.#matcher ??= new Engine({ ...PROFILES.plugin, cpuMs: 10_000, memory: 256 << 20, heap: 128 << 20 });
    let next = 0;
    const host = (): string => {
      const batch: [string, string][] = [];
      for (let n = 0; next < files.length && n < 1 << 20; ) {
        const rel = files[next++]!;
        try {
          const { content } = this.#load({ path: "", display: rel, root: this.#pol.root, rel }, MAX_WRITE);
          if (!content || content.subarray(0, 8192).includes(0)) continue;
          n += content.length;
          batch.push([rel, content.toString("utf8")]);
        } catch { /* gone, or swapped for something else */ }
      }
      return JSON.stringify({ value: batch.length ? JSON.stringify(batch) : "" });
    };
    const js = `const re = new RegExp(${JSON.stringify(pattern)}, ${JSON.stringify(ignoreCase ? "i" : "")}), matches = []; let truncated = false;
      search: for (let b; (b = api.readContext()); ) for (const [path, text] of JSON.parse(b)) {
        if (!text) continue;
        const lines = (text.endsWith('\\n') ? text.slice(0, -1) : text).split('\\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].endsWith('\\r') ? lines[i].slice(0, -1) : lines[i];
          if (!re.test(line)) continue;
          if (matches.length >= ${max}) { truncated = true; break search; }
          const chars = line.length > 500 ? Array.from(line) : line;
          matches.push({path, line: i + 1, text: chars.length > 500 ? chars.slice(0, 500).join('') + '…' : line});
        }
      }
      JSON.stringify({matches, truncated})`;
    const r = await this.#matcher.run(js, host);
    if (r.status === "error") throw new Error("bad pattern: " + r.error.replace(/^SyntaxError: /, ""));
    if (r.status !== "ok" || !r.value) throw new Error("the search was stopped: " + r.error);
    return JSON.parse(r.value) as { matches: unknown[]; truncated: boolean };
  }
}

/** A unified diff with one hunk around everything that changed. */
export function unified(path: string, before: string | null, after: string | null): string {
  const split = (s: string | null): string[] => (s ? (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n") : []);
  const a = split(before), b = split(after);
  const least = Math.min(a.length, b.length);
  let head = 0, tail = 0;
  while (head < least && a[head] === b[head]) head++;
  while (tail < least - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const lo = Math.max(0, head - 3), up = Math.min(3, tail);
  const span = (n: number): string => { const start = n === 0 ? lo : lo + 1; return n === 1 ? String(start) : `${start},${n}`; };
  const lines = [`--- ${before === null ? "/dev/null" : "a/" + path}`, `+++ ${after === null ? "/dev/null" : "b/" + path}`,
    `@@ -${span(a.length - tail + up - lo)} +${span(b.length - tail + up - lo)} @@`,
    ...a.slice(lo, head).map((l) => " " + l), ...a.slice(head, a.length - tail).map((l) => "-" + l), ...b.slice(head, b.length - tail).map((l) => "+" + l),
    ...a.slice(a.length - tail, a.length - tail + up).map((l) => " " + l)];
  return lines.join("\n") + "\n";
}
