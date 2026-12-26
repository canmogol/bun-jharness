// The terminal that the program sits in (D-308): its input, open only while something reads; its output, which never holds the program up; its size; and how it
// is given back in every ending. A program without a terminal on both sides gets a dumb one, which reads lines and writes text.
import { closeSync, constants, openSync, writeSync } from "node:fs";
import type { ReadStream } from "node:tty";
import { SYSTEM, within } from "../events/clock.ts";
import * as Environment from "../events/environment.ts";
import { terminalName } from "../events/libc.ts";
import { INTERRUPTED, KeyInput } from "./keys.ts";
import type { Terminal } from "./linereader.ts";
import { GROUPED, type Grouping } from "./width.ts";

/** How much is kept for a terminal that stopped reading. */
export const LIMIT = 8 << 20;
/** How long the end waits for it to take the rest. */
const CLOSE_WAIT_MS = 2000;
/** How long one turn may write to a terminal that takes it all. */
const SLICE_MS = 10;

/**
 * What is written, kept until the terminal takes it (spec 103, AC-10): a paused SSH session or a stopped tmux never stalls the agent. When it holds too much,
 * whole writes are dropped, and once the terminal reads again a line says how much didn't show; the session's log has every event.
 */
export class Outbox {
  readonly #chunks: Uint8Array[] = [];
  #size = 0;
  #dropped = 0;
  #at = 0;
  #planned = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #wait = 1;
  #gone = false;
  #empty = Promise.withResolvers<void>();
  /** @param put writes some of the bytes and says how many, 0 when the terminal takes none now; it throws when the terminal is gone */
  constructor(private readonly put: (b: Uint8Array) => number, private readonly limit = LIMIT) { this.#empty.resolve(); }

  get pending(): number { return this.#size; }
  get dropped(): number { return this.#dropped; }
  /** Whether nobody reads any more: the window is closed. */
  get gone(): boolean { return this.#gone; }
  write(s: string): void {
    if (s === "" || this.#gone) return;
    const b = Buffer.from(s);
    if (this.#size === 0 && this.#dropped === 0) this.#empty = Promise.withResolvers();
    // Nothing after a drop is kept before the line that says so, so that no text shows beside a gap that isn't mentioned.
    if (this.#dropped > 0 || this.#size + b.length > this.limit) { this.#dropped += b.length; return; }
    this.#chunks.push(b);
    this.#size += b.length;
    // What is written in one go goes out as one.
    if (!this.#planned) { this.#planned = true; queueMicrotask(this.#drain); }
  }
  readonly #drain = (): void => {
    this.#planned = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    const until = performance.now() + SLICE_MS;
    try {
      while (this.#chunks.length > 0) {
        if (this.#chunks.length > 1) this.#join();
        const n = this.put(this.#chunks[0]!.subarray(this.#at));
        if (n > 0) this.#wait = 1;
        this.#at += n;
        this.#size -= n;
        if (this.#at === this.#chunks[0]!.length) { this.#chunks.shift(); this.#at = 0; }
        if (n === 0 || performance.now() > until) {
          this.#timer = setTimeout(this.#drain, n === 0 ? this.#wait = Math.min(50, this.#wait * 2) : 0);
          return;
        }
        if (this.#chunks.length === 0 && this.#dropped > 0) {
          const said = Buffer.from(notice(this.#dropped));
          this.#dropped = 0;
          this.#chunks.push(said);
          this.#size = said.length;
        }
      }
    } catch { this.#gone = true; this.#chunks.length = this.#size = this.#dropped = 0; }
    this.#planned = false;
    this.#empty.resolve();
  };
  /** Small writes go together. */
  #join(): void {
    let n = 0, size = 0;
    while (n < this.#chunks.length && size < 64 * 1024) size += this.#chunks[n++]!.length;
    if (n > 1) { this.#chunks.splice(0, n, Buffer.concat(this.#chunks.slice(0, n)).subarray(this.#at)); this.#at = 0; }
  }
  /** Whether the terminal took everything within `ms`. */
  async flushed(ms: number): Promise<boolean> { return within(SYSTEM, ms, this.#empty.promise); }
  /** Writes what it can right now: the program ends. */
  last(s: string): void {
    this.write(s);
    if (this.#gone) return;
    this.#drain();
    if (this.#timer !== null) clearTimeout(this.#timer);
  }
}
export const notice = (bytes: number): string =>
  `\x1b[0m\r\n▸ the terminal stopped reading; ${bytes} bytes of output were not shown (jharness log shows every event)\r\n`;

export interface Tty extends Terminal {
  /** Whether it shows more than ASCII: the braille spinner and the middle dot. */
  readonly unicode: boolean;
  /** Called when the window has another size. */
  onResize(f: () => void): void;
  /** Ends when what was written has gone out, after `ms` at most. */
  flushed(ms: number): Promise<boolean>;
  /** Called when the user stops the program (Ctrl-Z, or a signal); `stop` then does it. */
  onStop(f: () => Promise<void>): void;
  /** What Ctrl-Z does where it is read as a key: it stops all that the shell started with this program. */
  askStop(): void;
  /** Gives the terminal to the shell and stops the program, until it is brought back. */
  stop(): Promise<void>;
  /** Gives the terminal back for good. */
  close(): Promise<void>;
}

/** What the terminal answers to: which characters it draws as one, asked as the original asks. */
async function ask(t: { input: KeyInput; write(s: string): void }): Promise<{ grouping: Grouping; mode: boolean }> {
  const apple = Environment.get("TERM_PROGRAM") === "Apple_Terminal", none = { grouping: null, mode: false };
  if (!apple) {
    // Mode 2027 makes it draw whole clusters. The second question is one that every terminal answers, so that no answer to the first is known as one.
    t.write("\x1b[?2027$p\x1b[c");
    const said = await answer(t.input, /\x1b\[\?[0-9;]*c/);
    if (said === null) return none;
    if (/\x1b\[\?2027;[123]\$y/.test(said)) { t.write("\x1b[?2027h"); return { grouping: GROUPED, mode: true }; }
  }
  // It may draw them so without the mode: two emoji are drawn and taken away again, and the cursor tells how wide they came out.
  const column = async (): Promise<number> => Number(/;([0-9]+)R/.exec(await answer(t.input, /\x1b\[[0-9]+;[0-9]+R/) ?? "")?.[1] ?? NaN);
  t.write("\x1b[6n");
  const start = await column();
  if (Number.isNaN(start)) return none;
  const wide = async (emoji: string): Promise<number> => {
    t.write(`\x1b7${emoji}\x1b[6n`);
    const n = await column() - start;
    t.write(n > 0 ? `\x1b8${" ".repeat(n)}\x1b8` : "\x1b8\x1b[K");
    return n;
  };
  const flags = await wide("🇫🇷") === 2, joined = await wide("👩‍🔬") === 2;
  return { grouping: flags || joined ? { flags, joined } : null, mode: false };
}
/** What the terminal answers within 200 ms, up to what `end` matches, or null; keys that the user types meanwhile stay for the first prompt. */
export async function answer(input: KeyInput, end: RegExp): Promise<string | null> {
  const until = performance.now() + 200;
  let got = "", typed = "";
  try {
    for (;;) {
      const k = await input.read(until - performance.now());
      if (k < 0) { if (k === INTERRUPTED) input.interrupt(); return null; }
      got += String.fromCodePoint(k);
      if (end.test(got)) return got;
      // Not the start of an answer: a key.
      if (!/^(?:\x1b(?:\[[0-?]*[ -/]*[@-~]?)?)+$/.test(got)) { typed += got; got = ""; }
    }
  } finally {
    // A sequence that is no answer is a key, or the end of something pasted.
    input.pushBack(typed + got.replace(/\x1b\[\??[0-9;]*(?:\$y|[cR])/g, ""));
  }
}

const COOKED = "\x1b[?1l\x1b>\x1b[?2004l\x1b[>4m";
/** The terminal of this program. */
export async function open(): Promise<Tty> {
  const stdin = process.stdin as ReadStream, fd = process.stdout.isTTY ? 1 : process.stderr.isTTY ? 2 : null, type = Environment.get("TERM") ?? "";
  const input = new KeyInput(), decoder = new TextDecoder(), locale = Environment.get("LC_ALL") || Environment.get("LC_CTYPE") || Environment.get("LANG") || "";
  const live = stdin.isTTY && fd !== null, dumb = !live || type.startsWith("dumb"),
    unicode = /utf-?8/i.test(locale) || locale === "" && process.platform === "darwin";
  let out: number;
  if (fd === null) out = 1;
  else {
    // Opened anew, so that what doesn't block is ours alone and not the shell's descriptor.
    const name = terminalName(fd);
    try { out = name === null ? fd : openSync(name, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOCTTY); } catch { out = fd; }
  }
  const outbox = new Outbox(b => {
    try { return writeSync(out, b); }
    catch (e) { if ((e as { code?: string }).code === "EAGAIN") return 0; throw e; }
  });
  let readers = 0, raw = false, closed = false, mode = false;
  // Only text that the terminal's encoding has.
  const write = (s: string): void => { if (!closed) outbox.write(unicode ? s : s.replace(/[^\0-\x7f]/gu, "?")); };
  const take = (on: boolean): void => {
    if (on === raw) return;
    raw = on;
    if (!dumb) try { stdin.setRawMode(on); } catch { /* the window is closed; reading says so */ }
    if (on) stdin.resume(); else stdin.pause();
  };
  stdin.on("data", (b: Buffer) => input.type(decoder.decode(b, { stream: true })));
  stdin.on("end", () => input.end());
  stdin.on("error", () => input.end());
  stdin.pause();
  const size = (): [number, number] => fd === null ? [0, 0] : ((fd === 1 ? process.stdout : process.stderr) as NodeJS.WriteStream).getWindowSize();
  const back = (): void => {
    if (closed) return;
    if (!dumb) outbox.last((mode ? "\x1b[?2027l" : "") + COOKED);
    take(false);
  };
  let stopping = false, asked: () => Promise<void> = async () => {};
  const onStop = (): void => {
    if (stopping) return;
    stopping = true;
    void asked().finally(() => { stopping = false; });
  };
  // Whatever ends the program, the shell gets its terminal back.
  process.on("exit", back);
  const tty = {
    input, dumb, unicode, write, grouping: null as Grouping, echoes: true,
    get columns() { return size()[0]; },
    get rows() { return size()[1]; },
    raw() {
      if (readers++ === 0) take(true);
      let given = false;
      return () => { if (!given && --readers === 0) take(false); given = true; };
    },
    onResize(f: () => void) { if (live) process.on("SIGWINCH", f); },
    onStop(f: () => Promise<void>) { asked = f; if (live) process.on("SIGTSTP", onStop); },
    askStop() { if (live) process.kill(0, "SIGTSTP"); },
    flushed: (ms: number) => outbox.flushed(ms),
    async stop() {
      write((mode ? "\x1b[?2027l" : "") + COOKED);
      await outbox.flushed(500);
      const was = raw;
      take(false);
      // The system's own stop, which does nothing where no shell could bring the program back.
      process.off("SIGTSTP", onStop);
      process.kill(process.pid, "SIGTSTP");
      await new Promise(r => { setTimeout(r, 20); });
      process.on("SIGTSTP", onStop);
      take(was);
      if (mode) write("\x1b[?2027h");
    },
    async close() {
      if (closed) return;
      await outbox.flushed(CLOSE_WAIT_MS);
      back();
      closed = true;
      process.off("exit", back);
      process.off("SIGTSTP", onStop);
      if (out > 2) try { closeSync(out); } catch { /* nothing is lost */ }
    },
  };
  if (live && !dumb) {
    const giveBack = tty.raw();
    try { ({ grouping: tty.grouping, mode } = await ask(tty)); }
    finally { giveBack(); }
  }
  return tty;
}
