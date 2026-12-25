// Whether the call that runs now was cancelled (Esc), as Java's interrupt told each thread. It follows a chain of calls, so
// what lies between the api call and the process doesn't have to pass it on.
import { AsyncLocalStorage } from "node:async_hooks";

/** The call was cancelled while its process ran; the process is gone. */
export class Interrupted extends Error {}

const signals = new AsyncLocalStorage<AbortSignal>();
export const Cancel = {
  /** Runs `body`, whose processes end when `signal` is aborted. */
  by: <T>(signal: AbortSignal, body: () => T): T => signals.run(signal, body),
  current: (): AbortSignal | undefined => signals.getStore(),
  cancelled: (): boolean => signals.getStore()?.aborted ?? false,
};
