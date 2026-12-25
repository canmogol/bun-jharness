// The model body log (spec 206, D-235), SESSION.bodies.jsonl beside the session log. One JSON line per model request, written
// before it is sent, and per response, written when it ends, fails or is cancelled. Secret header values, the given secret values
// and secret-looking URL parts are always [redacted]. The file is made with mode 0600 and O_EXCL and never through a link; a body
// or stream over MAX_BODY is cut, and the file stops at its cap with one notice line.
import { randomBytes } from "node:crypto";
import { closeSync, constants as c, fstatSync, ftruncateSync, lstatSync, openSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import { instant } from "./clock.ts";
import { isThere, reason } from "./files.ts";
import { parseExact, utf8, write, type Exact } from "./json.ts";
import * as P from "./paths.ts";
import { dropSecretPrefix, redact, redactHeaders, redactStream, redactUrl } from "./redact.ts";
import { bytes, code } from "./safefs.ts";
import { createPrivateDirs, pathFor as sessionLogFor, writeAll } from "./sessionlog.ts";
import { inSlices } from "./slices.ts";

export { MIN_SECRET, REDACTED, redact, secretHeader } from "./redact.ts";

/** The most bytes of one request body or response stream logged. */
export const MAX_BODY = 8 * 1024 * 1024;
/** The most bytes of one body log. */
export const MAX_FILE = 256 * 1024 * 1024;
/** Captured past MAX_BODY, so that redaction that shortens the text still leaves a full cut. */
export const SLACK = 64 * 1024;
export const SUFFIX = ".bodies.jsonl";

export type HeaderList = Iterable<readonly [string, string]>;
export interface Request {
  readonly agent: string;
  readonly profile: string;
  readonly attempt: number;
  readonly method: string;
  /** As it is sent, not normalised. */
  readonly url: string;
  readonly headers: HeaderList;
  readonly body: string | null;
  /** Values to redact in this exchange (the profile's key), besides the session's. */
  readonly secrets?: readonly string[];
}

/** The body log beside a session log file (ID.jsonl). */
export const beside = (sessionLog: string): string => join(dirname(sessionLog), basename(sessionLog, ".jsonl") + SUFFIX);

/** The first MAX_BODY bytes as text; a character cut in two is dropped. */
function cut(b: Buffer): string {
  let n = Math.min(b.length, MAX_BODY);
  while (n > 0 && n < b.length && (b[n]! & 0xc0) === 0x80) n--;
  return b.toString("utf8", 0, n);
}

export class BodyLog {
  readonly path: string;
  readonly #maxFile: number;
  /** Ids differ between runs that append to one file (a resumed session). */
  readonly #prefix = randomBytes(4).toString("hex");
  #next = 0;
  readonly #secrets: string[] = [];
  #notices: (notice: string) => void = () => {};
  #fd = -1;
  #size = 0;
  /** Set once the log won't write again: refused, full or closed. */
  #stopped = false;
  #failing = false;
  #closed = false;
  /** Response lines being made. */
  readonly #ending = new Set<Promise<void>>();

  /** Tests give the cap; the file is made when the first line is written. */
  constructor(path: string, maxFile = MAX_FILE) {
    this.path = P.resolve(process.cwd(), path);
    this.#maxFile = maxFile;
  }
  static open(home: string, workspace: string, session: string): BodyLog { return new BodyLog(beside(sessionLogFor(home, workspace, session))); }

  /** Values replaced wherever they appear in every exchange (the session's tokens and the reviewer's key). */
  secrets(values: Iterable<string | null | undefined>): void { this.#secrets.push(...this.#fresh(values)); }
  #fresh(values: Iterable<string | null | undefined>): string[] {
    return [...new Set(values)].filter((v): v is string => typeof v === "string" && !P.isBlank(v) && !this.#secrets.includes(v));
  }
  /** Where a failure to write and the cap are said, once each. */
  onNotice(notices: (notice: string) => void): void { this.#notices = notices; }
  /** Whether the log was written to. */
  get exists(): boolean { return isThere(this.path); }

  /** Writes the request line and returns the exchange that its response belongs to. */
  request(r: Request): Exchange {
    if (this.#closed) return NONE;
    const secrets = [...this.#secrets, ...this.#fresh(r.secrets ?? [])], id = `${this.#prefix}-${++this.#next}`;
    const o: Record<string, unknown> = {
      kind: "request", id, time: instant(Date.now()), agent: r.agent, profile: r.profile, attempt: r.attempt, method: r.method,
      url: redactUrl(r.url, secrets), headers: redactHeaders(r.headers, secrets),
    };
    if (r.body !== null) {
      const text = redact(r.body, secrets), b = utf8(text);
      if (b.length > MAX_BODY) Object.assign(o, { body: cut(b), truncated: true, size: utf8(r.body).length });
      else {
        let body: Exact;
        try { body = parseExact(text); } catch { body = text; }
        o["body"] = body;
      }
    }
    return this.#write(o) ? new Exchange(id, secrets, o => this.#write(o), this.#ending) : NONE;
  }

  /** Says whether the line was written. */
  #write(line: Record<string, unknown>): boolean {
    if (this.#stopped) return false;
    try {
      if (this.#fd < 0) this.#open();
      const b = utf8(write(line) + "\n");
      if (this.#size + b.length > this.#maxFile) {
        this.#stopped = true;
        const max = this.#maxFile, mib = max / (1024 * 1024);
        const notice = `the model body log reached ${Number.isInteger(mib) ? mib + " MiB" : max + " bytes"}; later bodies aren't logged`;
        this.#append(utf8(write({ kind: "notice", time: instant(Date.now()), notice }) + "\n"));
        this.#notices(notice);
        return false;
      }
      this.#append(b);
      this.#failing = false;
      return true;
    } catch (e) {
      // A file that can't be made or is not one to write to: stop, said once.
      if (this.#fd < 0) this.#stopped = true;
      else try { ftruncateSync(this.#fd, this.#size); } catch { /* the reader skips a torn line */ }
      if (!this.#failing) this.#notices(`cannot write the model body log ${this.path}: ${reason(e)}; bodies are not being logged`);
      this.#failing = true;
      return false;
    }
  }
  #append(b: Uint8Array): void {
    writeAll(this.#fd, b);
    this.#size += b.length;
  }
  /**
   * Creates the file 0600 with O_EXCL, so that it never exists at a wider mode and a planted link is refused; a file already there
   * (a resumed session) is opened without following a link and must be a regular file with no group or other permissions.
   */
  #open(): void {
    const folder = dirname(this.path);
    createPrivateDirs(homeOf(folder), folder);
    const flags = c.O_RDWR | c.O_APPEND | c.O_NOFOLLOW | c.O_NONBLOCK;
    try {
      this.#fd = openSync(this.path, flags | c.O_CREAT | c.O_EXCL, 0o600);
      return;
    } catch (e) { if (code(e) !== "EEXIST") throw e; }
    const fd = openSync(this.path, flags);
    try {
      const s = fstatSync(fd);
      if (!s.isFile()) throw new Error("it is not a regular file");
      if ((s.mode & 0o177) !== 0) throw new Error(`others may read it (mode ${permissions(s)}); delete it`);
      if (s.uid !== lstatSync(folder).uid) throw new Error("another user owns it");
      // A line torn by a crash: the next one starts on its own.
      const torn = s.size > 0 && bytes(fd, s.size - 1, 1)[0] !== 10;
      if (torn) writeAll(fd, Buffer.from("\n"));
      this.#size = s.size + (torn ? 1 : 0);
      this.#fd = fd;
    } catch (e) { closeSync(fd); throw e; }
  }

  /** Waits for the responses that have ended, then writes nothing more. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await Promise.all(this.#ending);
    this.#stopped = true;
    if (this.#fd >= 0) closeSync(this.#fd);
  }
}
const permissions = (s: Stats): string => [..."rwxrwxrwx"].map((l, i) => s.mode & (0o400 >> i) ? l : "-").join("");
/** The folder that holds .jharness, as the folders from there down are made 0700; else the folder itself. */
function homeOf(folder: string): string {
  for (let p = folder; dirname(p) !== p; p = dirname(p)) if (basename(p) === ".jharness") return dirname(p);
  return folder;
}

/** One request and its response; NONE when nothing was logged. */
export class Exchange {
  readonly #started = performance.now();
  readonly #captured: Uint8Array[] = [];
  #kept = 0;
  #total = 0;
  #status: number | null = null;
  #headers: HeaderList = [];
  #ended = false;
  readonly #secrets: readonly string[];
  readonly #write: (line: Record<string, unknown>) => unknown;
  readonly #ending: Set<Promise<void>>;
  /** @param id on both lines and on model.request and model.response, or null when nothing was logged */
  constructor(readonly id: string | null, secrets: readonly string[], write: (line: Record<string, unknown>) => unknown, ending: Set<Promise<void>>) {
    this.#secrets = secrets;
    this.#write = write;
    this.#ending = ending;
  }

  /** The response's status and headers, once they came. */
  received(status: number, headers: HeaderList): void {
    this.#status = status > 0 ? status : null;
    this.#headers = [...headers];
  }
  /** Keeps a copy of response bytes for the response line. */
  bytes(b: Uint8Array): void {
    if (this.id === null) return;
    this.#total += b.length;
    // Not slice(), which for a Buffer shares the memory that the reader may use again.
    const part = Uint8Array.from(b.subarray(0, Math.max(0, MAX_BODY + SLACK - this.#kept)));
    if (part.length > 0) this.#captured.push(part);
    this.#kept += part.length;
  }
  /** The same bytes, keeping a copy of what is read. */
  async *capture(body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array, void, undefined> {
    for await (const b of body) {
      this.bytes(b);
      yield b;
    }
  }

  /** Writes the response line, once; `why` is the reason of an error or a cancel. A long stream takes several turns of the event loop. */
  ended(end: "complete" | "error" | "cancelled", why?: string | null): Promise<void> {
    if (this.id === null || this.#ended) return Promise.resolve();
    this.#ended = true;
    const o: Record<string, unknown> = {
      kind: "response", id: this.id, time: instant(Date.now()), status: this.#status, headers: redactHeaders(this.#headers, this.#secrets),
      durationMs: Math.trunc(performance.now() - this.#started),
    };
    const p = this.#finish(o, end, why).finally(() => this.#ending.delete(p));
    this.#ending.add(p);
    return p;
  }
  async #finish(o: Record<string, unknown>, end: string, why: string | null | undefined): Promise<void> {
    const raw = Buffer.concat(this.#captured.splice(0)), torn = this.#total > raw.length;
    let text = redact(await inSlices(redactStream(raw.toString("utf8"), this.#secrets)), this.#secrets);
    // The capture stopped inside the stream: a secret it ends in the middle of loses what it shows.
    if (torn) text = dropSecretPrefix(text, this.#secrets);
    const b = utf8(text);
    if (b.length > MAX_BODY || this.#total > MAX_BODY) Object.assign(o, { stream: cut(b), truncated: true, size: this.#total });
    else o["stream"] = text;
    o["end"] = end;
    if (end !== "complete" && typeof why === "string") o["reason"] = redact(why, this.#secrets);
    this.#write(o);
  }
}
/** Logs nothing; its streams pass through. */
export const NONE = new Exchange(null, [], () => {}, new Set());
