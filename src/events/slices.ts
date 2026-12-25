/** How long work may hold the one thread before the prompt gets a turn. */
const SLICE_MS = 10;

/** Runs work that says with `yield` where it may pause, in slices, so that the prompt stays live. */
export async function inSlices<T>(work: Generator<void, T>): Promise<T> {
  for (let until = performance.now() + SLICE_MS; ;) {
    const step = work.next();
    if (step.done) return step.value;
    if (performance.now() < until) continue;
    await new Promise<void>(r => { setImmediate(r); });
    until = performance.now() + SLICE_MS;
  }
}
/** Runs it without a pause. */
export function atOnce<T>(work: Generator<void, T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}
