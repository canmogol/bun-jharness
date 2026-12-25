/** How long work may hold the one thread before the prompt gets a turn. */
const SLICE_MS = 10;
/** About how many characters such work handles between two places where it may pause; far less than a slice's worth. */
export const CHUNK = 64 * 1024;
/** And how many small things, such as the values of a list. */
export const STEP = 512;
/** The end of a chunk of a text that starts at `from`, not inside a surrogate pair. */
export function chunkEnd(text: string, from: number): number {
  const end = from + CHUNK;
  return end >= text.length ? text.length : text.codePointAt(end - 1)! > 0xffff ? end - 1 : end;
}

/** Runs work that says with `yield` where it may pause, in slices, so that the prompt stays live; throws the signal's reason when it aborts first. */
export async function inSlices<T>(work: Generator<void, T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  for (let until = performance.now() + SLICE_MS; ;) {
    const step = work.next();
    if (step.done) return step.value;
    if (performance.now() < until) continue;
    await new Promise<void>(r => { setImmediate(r); });
    signal?.throwIfAborted();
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
