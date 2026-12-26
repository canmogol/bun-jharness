/** A typed operation was rejected before anything ran: unknown op, bad field or unsafe argument. */
export class OperationException extends Error {}

/** A git that JHarness asked something, and that ran out of time before it answered: never read as an answer, whatever it is. */
export class OutOfTime extends OperationException {
  static while(ms: number, doing: string): OutOfTime { return new OutOfTime(`git ran out of time (${ms} ms) while ${doing}, so JHarness didn't go on`); }
}
/** What a git that was asked something was doing. */
export const SETTINGS = "looking up the repository's settings", LOOKING_AT_HEAD = "looking up HEAD";
/** An answer that came; one that didn't come stops the call. */
export function inTime<R extends { readonly timedOut: boolean; readonly durationMs: number }>(r: R, doing: string): R {
  if (r.timedOut) throw OutOfTime.while(r.durationMs, doing);
  return r;
}
