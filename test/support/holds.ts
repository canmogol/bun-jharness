/**
 * How long anything else on the thread had to wait at most while `work` ran, in milliseconds, the gap after the last turn too; and how
 * many turns the others got. Without the turns a test would pass for work that never pauses and is only quick enough.
 */
export async function longestWait(work: () => Promise<unknown>): Promise<{ longest: number; turns: number }> {
  let last = performance.now(), longest = 0, turns = 0, over = false;
  const look = (): void => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; };
  const turn = (): void => { if (over) return; look(); turns++; setImmediate(turn); };
  setImmediate(turn);
  try { await work(); }
  finally { over = true; look(); }
  return { longest, turns };
}
