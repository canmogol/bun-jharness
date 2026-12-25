// Keeps two kinds of work apart that Java's threads did at the same time: blocks of agents' code, many at once, and reloads of what a block uses, one at a
// time and only while no block runs. A block inside another (a subagent that a block waits for) never waits, as no reload runs then.
import { Bell, SYSTEM } from "../events/clock.ts";
import { Cancel, Interrupted } from "../process/cancel.ts";

export class Turnstile {
  #inside = 0;
  #alone = false;
  readonly #bell = new Bell();

  /** Runs `body` while nobody is alone. The wait ends with the call that it is made in. */
  async enter<T>(body: () => Promise<T>): Promise<T> {
    while (this.#alone) await this.#wait();
    this.#inside++;
    try { return await body(); }
    finally { this.#inside--; this.#bell.ring(); }
  }
  /** Runs `body` alone. */
  async alone<T>(body: () => Promise<T>): Promise<T> {
    while (this.#alone || this.#inside > 0) await this.#wait();
    this.#alone = true;
    try { return await body(); }
    finally { this.#alone = false; this.#bell.ring(); }
  }
  async #wait(): Promise<void> {
    const signal = Cancel.current(), ring = (): void => this.#bell.ring();
    signal?.addEventListener("abort", ring);
    try {
      if (!signal?.aborted) await this.#bell.wait(SYSTEM, 60_000);
      if (signal?.aborted) throw new Interrupted("interrupted");
    } finally { signal?.removeEventListener("abort", ring); }
  }
}
