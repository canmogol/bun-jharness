/** Long work on the one thread, cut into steps by `yield`, so that whoever runs it decides whether others get their turn. */
export type Steps<T> = Generator<void, T, void>;

/** Runs it whole. */
export function now<T>(work: Steps<T>): T {
  for (;;) {
    const s = work.next();
    if (s.done) return s.value;
  }
}

const SLICE = 10; // ms the prompt can wait without anyone noticing

/** Runs it with a turn for everything else every few milliseconds. */
export async function soon<T>(work: Steps<T>): Promise<T> {
  for (let since = performance.now(); ;) {
    const s = work.next();
    if (s.done) return s.value;
    if (performance.now() - since < SLICE) continue;
    await new Promise(r => setImmediate(r));
    since = performance.now();
  }
}
