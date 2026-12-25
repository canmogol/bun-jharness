// One change of a file at a time, over all agents: from the copy that /undo keeps, over the write, to the record of what it left. Between two of those steps
// another agent's change would get in, and /undo would then take the agents' own texts for someone else's.
import { Mutex } from "../events/mutex.ts";

const waiting = new Map<string, { readonly mutex: Mutex; users: number }>();

/**
 * Waits until no one else changes any of these files, by their real paths; gives what lets them go. All in one order, so that two that want the same can't
 * block each other; so ask once, for all.
 */
export async function lock(paths: Iterable<string>): Promise<() => void> {
  const all = [...new Set(paths)].sort(), done = Promise.withResolvers<void>();
  for (const p of all) {
    const w = waiting.get(p) ?? { mutex: new Mutex(), users: 0 };
    waiting.set(p, w);
    w.users++;
    await new Promise<void>(mine => { void w.mutex.run(() => { mine(); return done.promise; }); });
  }
  let over = false;
  return () => {
    if (over) return;
    over = true;
    done.resolve();
    for (const p of all) if (--waiting.get(p)!.users === 0) waiting.delete(p);
  };
}
export async function locked<T>(paths: Iterable<string>, body: () => Promise<T>): Promise<T> {
  const letGo = await lock(paths);
  try { return await body(); }
  finally { letGo(); }
}
