import * as P from "../events/paths.ts";

/** A typed operation was rejected before anything ran: unknown op, bad field or unsafe argument. */
export class OperationException extends Error {}

const ended = (exitCode: number): string => "git ended with exit code " + exitCode;
/**
 * A refusal that repeats git's words, which may name any file. They aren't in its message until GitOperations has taken those out that name a hidden one (spec
 * 233), so a refusal that doesn't pass there is without them.
 */
export class GitSaid extends OperationException {
  /** @param cutStart whether the words start inside a line */
  constructor(private readonly before: string, private readonly exitCode: number, private readonly words: string, private readonly cutStart = false,
    private readonly after = "") { super(before + ended(exitCode) + after); }

  /** @param message what of git's words may be shown */
  async shown(message: (words: string, cutStart: boolean) => Promise<string>): Promise<OperationException> {
    return new OperationException(this.before + (P.strip(await message(this.words, this.cutStart)) || ended(this.exitCode)) + this.after);
  }
}
