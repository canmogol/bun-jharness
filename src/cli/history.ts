// The prompt's history, and its file (spec 129), in the original's format: a line for each entry, `MILLIS:TEXT`, with line ends and backslashes escaped.
import { appendFileSync, chmodSync, closeSync, constants, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { trim } from "../config/units.ts";

export interface Entry { readonly time: number; readonly line: string }
/** How many entries are kept in memory, and in the file, which is shortened when it has a quarter more. */
const KEPT = 500, KEPT_IN_FILE = 10_000;

const escape = (s: string): string => s.replace(/[\n\r\\]/g, c => c === "\n" ? "\\n" : c === "\r" ? "\\r" : "\\\\");
const unescape = (s: string): string => s.replace(/\\([^])/g, (_, c: string) => c === "n" ? "\n" : c === "r" ? "\r" : c);
const format = (e: Entry): string => `${e.time}:${escape(e.line)}\n`;
function parse(line: string): Entry | null {
  const m = /^([+-]?[0-9]{1,18}):([^]*)$/.exec(line);
  return m ? { time: Number(m[1]), line: unescape(m[2]!) } : null;
}

/** Makes each missing folder with mode 0700, and the file with 0600; folders that are there keep their mode. */
function makePrivate(file: string): void {
  const missing: string[] = [];
  for (let d = P.parent(file); d !== null && !F.isDirectory(d); d = P.parent(d)) missing.unshift(d);
  for (const d of missing) { mkdirSync(d, { mode: 0o700 }); chmodSync(d, 0o700); }
  if (!F.exists(file)) closeSync(openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600));
  chmodSync(file, 0o600);
}

export class History {
  #items: Entry[] = [];
  /** The first entry's number: entries that went keep theirs. */
  #first = 0;
  /** Where going up and down is; past the last entry when the line is a new one. */
  #at = 0;
  /** How many of the entries the file has, and how many lines it has. */
  #saved = 0;
  #inFile = 0;
  /** What was typed over an entry while going up and down, until the line is sent. */
  readonly edited = new Map<number, string>();

  constructor(private readonly file: string | null) {
    if (file === null) return;
    makePrivate(file);
    try { this.#load(file); } catch { this.#items = []; this.#at = 0; }
  }
  #load(file: string): void {
    const lines = readFileSync(file, "utf8").split(/\r?\n/), read = lines.slice(0, lines.at(-1) === "" ? -1 : undefined).map(parse),
      good = read.filter(e => e !== null);
    this.#items = good.slice(-KEPT);
    this.#first = good.length - this.#items.length;
    this.#saved = this.#items.length;
    this.#inFile = good.length;
    this.toEnd();
    // A line that isn't an entry goes.
    if (good.length < read.length) this.#rewrite(file, good);
  }
  #rewrite(file: string, all: readonly Entry[]): void {
    const next = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(next, all.map(format).join(""), { mode: 0o600, flag: "wx" });
      renameSync(next, file);
    } catch (e) { rmSync(next, { force: true }); throw e; }
  }
  /** Adds the new entries to the file. */
  save(): void {
    const { file } = this;
    if (file !== null) {
      makePrivate(file);
      appendFileSync(file, this.#items.slice(this.#saved).map(format).join(""));
      this.#inFile += this.#items.length - this.#saved;
      if (this.#inFile > KEPT_IN_FILE + KEPT_IN_FILE / 4) this.#shorten(file);
    }
    this.#saved = this.#items.length;
  }
  /** Each line once, where it was last, and the newest of them. */
  #shorten(file: string): void {
    const seen = new Set<string>(), all: Entry[] = [];
    for (const e of readFileSync(file, "utf8").split("\n").map(parse).reverse()) if (e && !seen.has(trim(e.line))) { seen.add(trim(e.line)); all.unshift(e); }
    const kept = all.slice(-KEPT_IN_FILE);
    this.#rewrite(file, kept);
    this.#inFile = kept.length;
  }

  /** A line that was sent; one that starts with a space, or is the last one again, isn't kept. */
  add(line: string, time = Date.now()): void {
    if (line === "" || line.startsWith(" ")) return;
    line = trim(line);
    if (line === this.#items.at(-1)?.line) return;
    this.#items.push({ time, line });
    while (this.#items.length > KEPT) { this.#items.shift(); this.#first++; this.#saved = Math.max(0, this.#saved - 1); }
    this.toEnd();
    // A disk that is full costs the history, not the line.
    try { this.save(); } catch { /* tried again with the next one */ }
  }

  get lines(): string[] { return this.#items.map(e => e.line); }
  get size(): number { return this.#items.length; }
  get index(): number { return this.#first + this.#at; }
  get last(): number { return this.#first + this.#items.length - 1; }
  /** The entry with a number, or undefined. */
  get(index: number): string | undefined { return this.#items[index - this.#first]?.line; }
  /** The entry that going up and down is at, "" past the last. */
  get current(): string { return this.#items[this.#at]?.line ?? ""; }
  toEnd(): void { this.#at = this.#items.length; }
  moveTo(index: number): boolean {
    const i = index - this.#first;
    if (i < 0 || i >= this.#items.length) return false;
    this.#at = i;
    return true;
  }
  toFirst(): boolean { return this.#items.length > 0 && this.#at !== 0 && this.moveTo(this.#first); }
  toLast(): boolean { return this.#items.length > 0 && this.#at !== this.#items.length - 1 && this.moveTo(this.last); }
  previous(): boolean { if (this.#at <= 0) return false; this.#at--; return true; }
  next(): boolean { if (this.#at >= this.#items.length) return false; this.#at++; return true; }

  /** The number of the last entry before `from` that holds or starts with a text, or -1. */
  searchBack(what: string, from = this.index, starts = false): number {
    for (let i = Math.min(from, this.last + 1) - 1; i >= this.#first; i--) if (starts ? this.get(i)!.startsWith(what) : this.get(i)!.includes(what)) return i;
    return -1;
  }
  searchOn(what: string, from: number, starts = false): number {
    for (let i = Math.max(from, this.#first); i <= this.last; i++) if (starts ? this.get(i)!.startsWith(what) : this.get(i)!.includes(what)) return i;
    return -1;
  }

  /**
   * What a line means with the history: !! is the last line, !$ its last word, !N and !-N one by its number, !TEXT and !?TEXT? one that starts with or holds a
   * text, !# the line so far, and ^A^B the last line with B for A. Not in single quotes, nor after a backslash. null when it names an entry that isn't there.
   */
  expand(line: string): string | null {
    let out = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (c === "'") quoted = !quoted;
      else if (!quoted && c === "\\") {
        // With what it escapes: \uXXXX whole, and one more.
        const n = line[i + 1] === "u" ? 7 : 2;
        out += line.slice(i, i + n);
        i += n - 1;
        continue;
      } else if (!quoted && c === "!" && i + 1 < line.length) {
        const rest = line.slice(i + 1), number = /^-?[0-9]*/.exec(rest)![0];
        let got: string | undefined;
        if (/^[ \t]/.test(rest)) { out += c + rest[0]!; i++; continue; }
        if (rest.startsWith("#")) { if (out.length > 1 << 19) return null; out += out; i++; continue; }
        if (rest.startsWith("!")) { got = this.get(this.index - 1); i++; }
        else if (rest.startsWith("$")) { got = this.get(this.index - 1);
          if (got !== undefined) { got = trim(got); got = got.slice(got.lastIndexOf(" ") + 1); } i++; }
        else if (rest.startsWith("?")) {
          const end = rest.indexOf("?", 1);
          got = this.get(this.searchBack(rest.slice(1, end < 0 ? undefined : end)));
          i = end < 0 ? line.length : i + 1 + end;
        } else if (number !== "") {
          const n = Number(number.replace("-", "") || "0");
          got = number === "-" || n > 0x7fffffff ? undefined : number.startsWith("-") ? n > 0 && n <= this.size ? this.get(this.index - n) : undefined
            : n > this.index - this.size && n <= this.index ? this.get(n - 1) : undefined;
          // The character after the number goes too: the original reads one too far.
          i += number.length + String.fromCodePoint(line.codePointAt(i + 1 + number.length) ?? 0).length;
        } else { got = this.get(this.searchBack(rest, this.index, true)); i = line.length; }
        if (got === undefined) return null;
        out += got;
        continue;
      } else if (c === "^" && i === 0 && line.indexOf("^", 1) > 0) {
        const a = line.indexOf("^", 1), b = line.indexOf("^", a + 1), end = b < 0 ? line.length : b, last = this.get(this.index - 1);
        if (last === undefined) return null;
        out += last.replaceAll(line.slice(1, a), () => line.slice(a + 1, end));
        i = end + 1;
        continue;
      }
      out += c;
    }
    return out;
  }
}
