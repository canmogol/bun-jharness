// The JSON event lines a viewer shows (spec 048, D-083): the lines so far, then each new one, in order. The same lines as
// `jharness -p --output stream-json` (D-082).
import { stampLine } from "../events/eventlevel.ts";

/** Most lines kept for a viewer that connects later; older ones are dropped. */
export const MAX_BACKLOG = 100_000;
/** Gets one line; called while a line is added, so it must not wait. */
export type Listener = (line: string) => void;

export class EventFeed {
  /** The backlog from #first on; what lies before is cut away now and then, as a shift per line would move them all. */
  #lines: string[] = [];
  #first = 0;
  #dropped = 0;
  readonly #listeners = new Set<Listener>();

  /** Adds one JSON line; spec 176: one without a level (an older log's) gets it. */
  add(line: string): void {
    const stamped = stampLine(line);
    this.#lines.push(stamped);
    if (this.size > MAX_BACKLOG) {
      this.#first++;
      this.#dropped++;
      if (this.#first === MAX_BACKLOG) { this.#lines = this.#lines.slice(this.#first); this.#first = 0; }
    }
    for (const l of [...this.#listeners]) l(stamped);
  }
  /** Sends the backlog to the listener, then every new line, until `detach`. */
  attach(listener: Listener): void {
    for (let i = this.#first; i < this.#lines.length; i++) listener(this.#lines[i]!);
    this.#listeners.add(listener);
  }
  detach(listener: Listener): void { this.#listeners.delete(listener); }
  get size(): number { return this.#lines.length - this.#first; }
  get dropped(): number { return this.#dropped; }
}
