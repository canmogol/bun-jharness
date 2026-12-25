import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { isFile } from "../events/files.ts";
import { strip } from "../events/paths.ts";
import type { EventFeed } from "./eventfeed.ts";

const POLL_MS = 250;
// A byte order mark is a character of the line, as in Java.
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Follows a session log for `jharness view` (spec 048): every line already there, then each line appended, checked every 250 ms.
 * A line is added only once it is complete.
 */
export class LogTail {
  readonly #file: string;
  readonly #feed: EventFeed;
  #position = 0;
  /** The start of a line whose end isn't there yet. */
  #partial: Buffer[] = [];
  readonly #timer: ReturnType<typeof setInterval>;

  constructor(file: string, feed: EventFeed) {
    if (!isFile(file)) throw new Error(file + " is not a session log");
    this.#file = file;
    this.#feed = feed;
    this.readAvailable();
    this.#timer = setInterval(() => {
      try { this.readAvailable(); } catch { /* The log may be gone; keep what was shown and try again. */ }
    }, POLL_MS);
    this.#timer.unref();
  }

  /** Reads what was appended since the last time. */
  readAvailable(): void {
    const fd = openSync(this.#file, "r");
    try {
      const length = fstatSync(fd).size;
      // The file was replaced or cut; start again.
      if (length < this.#position) { this.#position = 0; this.#partial = []; }
      const buffer = Buffer.allocUnsafe(64 * 1024);
      while (this.#position < length) {
        const n = readSync(fd, buffer, 0, Math.min(buffer.length, length - this.#position), this.#position);
        if (n === 0) break;
        this.#position += n;
        let from = 0;
        for (let end = buffer.indexOf(10); end >= 0 && end < n; end = buffer.indexOf(10, from)) {
          const line = strip(utf8.decode(Buffer.concat([...this.#partial, buffer.subarray(from, end)])));
          this.#partial = [];
          from = end + 1;
          if (line !== "") this.#feed.add(line);
        }
        if (from < n) this.#partial.push(Buffer.from(buffer.subarray(from, n)));
      }
    } finally { closeSync(fd); }
  }
  close(): void { clearInterval(this.#timer); }
}
