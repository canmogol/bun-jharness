// Where a run without a terminal writes. Nothing here waits for a reader that is slow: the run goes on, as Esc and signals must, and `flushed` waits at the
// end.
import type { Writable } from "node:stream";

export interface Output {
  write(text: string): void;
  /** Ends when what was written has reached the reader, or nobody reads it any more. */
  flushed(): Promise<void>;
}
export function output(to: Writable): Output {
  let gone = false, open = 0, done = Promise.withResolvers<void>();
  // A reader that went away (`jharness -p … | head`) doesn't end the run, as in the original.
  to.on("error", () => { gone = true; done.resolve(); });
  return {
    write(text) {
      if (gone || text === "") return;
      if (open++ === 0) done = Promise.withResolvers();
      to.write(text, () => { if (--open === 0) done.resolve(); });
    },
    flushed: async () => { if (open > 0 && !gone) await done.promise; },
  };
}
/** Keeps what is written, for tests. */
export class Kept implements Output {
  text = "";
  write(text: string): void { this.text += text; }
  async flushed(): Promise<void> {}
}
