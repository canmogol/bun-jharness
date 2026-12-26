// The events of a session's log, read a piece at a time, so that the prompt stays live however long the log is.
import { open } from "node:fs/promises";
import { isObject, parse, type Fields } from "../events/json.ts";
import { Breath, CHUNK } from "../events/slices.ts";

/** Calls `each` with every event of a log, in order, and with its line; a line that isn't one, such as the last while it is written, is skipped. */
export async function eachEvent(path: string, each: (e: Fields, line: string) => void): Promise<void> {
  const file = await open(path, "r"), breath = new Breath(), one = (line: Buffer): void => {
    const text = line.toString();
    let e: unknown;
    try { e = parse(text); } catch { return; }
    if (isObject(e)) each(e, text);
  };
  try {
    const kept: Buffer[] = [];
    for (;;) {
      const b = Buffer.allocUnsafe(CHUNK), { bytesRead } = await file.read(b, 0, CHUNK);
      if (bytesRead === 0) break;
      let from = 0;
      for (let nl; (nl = b.subarray(0, bytesRead).indexOf(10, from)) >= 0; from = nl + 1) {
        one(kept.length > 0 ? Buffer.concat([...kept.splice(0), b.subarray(from, nl)]) : b.subarray(from, nl));
        await breath.take();
      }
      if (from < bytesRead) kept.push(b.subarray(from, bytesRead));
    }
    if (kept.length > 0) one(Buffer.concat(kept));
  } finally { await file.close(); }
}
