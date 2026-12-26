// Spec 232: the lines that end the output of a git call that ran out of time, or of a write that failed: what the call did and left. gitoperations.ts and
// gitswitch.ts note here what the call is about to do; what became of it is then read from the repository, never told from how git ended. The lines hold
// counts, branches, commits, the clone's folder and the lock's path only, so they name no file that is hidden from the agent.
import * as F from "../events/files.ts";
import { clean, count } from "./gitworkfiles.ts";
import type { ProcessResult } from "./runner.ts";

/** Where HEAD is. */
export interface Head {
  /** The full name of the current branch, or null when HEAD is a commit of its own. */
  readonly ref: string | null;
  /** The current commit, or null when there is none yet. */
  readonly commit: string | null;
}
/**
 * How far a clone has got: all its commits and files are there; its commits are, but git writes the index once every file is, and there is none; a repository
 * whose HEAD has no commit, as git didn't get that far or the remote has none; no repository yet; or it couldn't be told.
 */
export type Clone = "complete" | "no files" | "no commit" | "unfinished" | "unknown";
/** What tells whose commit one is. */
export interface Made { readonly parents: readonly string[]; readonly message: string }
/** How the repository is read once git has ended. Nothing here fails for an answer that didn't come. */
export interface Repository {
  /** Null when git gives no answer. */
  head(): Promise<Head | null>;
  /** Where git's lock on the index is, when one is there. */
  lock(): Promise<string | null>;
  /** A commit's parents and its message; null when git gives no answer. */
  commit(hash: string): Promise<Made | null>;
  /** What there is of a clone in this folder, which exists. */
  clone(folder: string): Promise<Clone>;
}
/** How a git ended, with nothing of its text replaced or added. */
export type Ended = Pick<ProcessResult, "exitCode" | "full" | "timedOut">;

const LOOK = "look at api.git({op: \"status\"}) before you go on.";
export const brief = (hash: string): string => hash.slice(0, 12);
const HEADS = "refs/heads/";
const words = (message: string): string => message.replace(/\s+/g, " ").trim();
export const onBranch = (h: Head | null, branch: string): boolean => h !== null && h.ref === HEADS + branch;
const shown = ({ ref, commit }: Head): string =>
  ref === null ? "at " + brief(commit!) : "on " + clean(ref.startsWith(HEADS) ? ref.slice(HEADS.length) : ref, 300);

/**
 * Whether a signal ended git, which then had no say: exit code 128 + N, N up to 64. git itself uses 129, for wrong arguments, and 255, for an ordinary error.
 */
export const killed = (r: { readonly exitCode: number }): boolean => r.exitCode > 129 && r.exitCode <= 128 + 64;

/**
 * How git's output begins when it refuses a switch or merge before it changes any file. Its messages are in English here (LC_ALL). Only its first line counts,
 * after the hints and the line on what a merge is about to do: git prints file names as they are, so what follows may be part of one. A first line of another
 * kind, a warning too, may hold one itself.
 */
const REFUSED = new RegExp("^(?:" + [
  // Files that would be lost, or are in conflict.
  "error: Your local changes to the following files would be overwritten by ",
  "error: The following untracked working tree files would be (?:overwritten|removed) by ",
  "error: Updating the following directories would lose untracked files in them:",
  "error: Refusing to remove the current working directory:",
  "error: you need to resolve your current index first",
  "error: Merging is not possible because you have unmerged files",
  // A merge, rebase or another command that isn't finished.
  "fatal: cannot switch branch (?:while|in the middle of) ",
  "fatal: You have not concluded your ",
  // No such branch, or one that can't be had.
  "fatal: Not possible to fast-forward, aborting",
  "fatal: refusing to merge unrelated histories",
  "fatal: invalid reference: ",
  "fatal: a branch is expected, got ",
  "fatal: '[^']*' is already (?:used by worktree|checked out) at ",
  // git locks the index first of all.
  "(?:error|fatal): Unable to create '[^']*/index\\.lock': ",
].join("|") + ")");
const MERGING = /^Updating [0-9a-f]+\.\.[0-9a-f]+$/;
/** git's first line that is neither a hint nor what a merge is about to do; empty when there is none. */
function firstLine(text: string): string {
  for (let at = 0; at < text.length;) {
    const end = text.indexOf("\n", at), line = text.slice(at, end < 0 ? text.length : end);
    if (!line.startsWith("hint:") && !MERGING.test(line)) return line;
    if (end < 0) break;
    at = end + 1;
  }
  return "";
}

const CLONED: Readonly<Record<Clone, string>> = {
  complete: "is there and complete, so the clone was made.",
  // api.git works on the workspace's own repository only.
  "no files": "is there with its commits, but not all its files are checked out: ask the user to run git reset --hard in it.",
  "no commit": "is there without a commit, so it is unfinished, or the remote is empty: ask the user to look, and to delete it before you clone again.",
  unfinished: "is there and unfinished: ask the user to delete it before you clone again.",
  unknown: "is there; it may be complete or unfinished: ask the user to look before you clone again.",
};

export class GitClosing {
  readonly #op: string;
  readonly #repository: Repository;
  #ms: number;
  #writes = false;
  /** Where HEAD goes: to this branch, or with its branch to this commit. */
  #branch: string | null = null;
  #commit: string | null = null;
  #fromElsewhere = false;
  #makes = false;
  /** Before a commit; undefined for another op. */
  #before: Head | null | undefined;
  #message = "";
  #ours: Promise<boolean> | null = null;
  #done: string | null = null;
  #count = 0;
  #folder: { readonly path: string; readonly shown: string } | null = null;
  readonly #notes: string[] = [];
  #after: Promise<Head | null> | null = null;

  constructor(op: string, ms: number, repository: Repository) {
    this.#op = op;
    this.#ms = ms;
    this.#repository = repository;
  }

  // ---- What the call is about to do ----

  /**
   * A step that moves HEAD to this branch, once all files are changed.
   *
   * @param elsewhere whether HEAD is known to be elsewhere now
   */
  switchesTo(branch: string, elsewhere = false): void { [this.#writes, this.#branch, this.#fromElsewhere] = [true, branch, elsewhere]; }
  /** A step that makes this branch at the current commit and moves HEAD to it; it changes no file. */
  makesBranch(branch: string): void { this.switchesTo(branch); this.#makes = true; }
  /** A step that moves HEAD, and its branch, to this commit, once all files are changed. */
  movesTo(commit: string): void { [this.#writes, this.#commit] = [true, commit]; }
  /** A commit on top of this, with this message. */
  commitsOn(head: Head | null, message: string): void { [this.#writes, this.#before, this.#message] = [true, head, message]; }
  /** Steps that each stage, unstage or restore some files: `word` is "staged", "unstaged" or "restored". */
  changesFiles(word: string): void { [this.#writes, this.#done] = [true, word]; }
  /** A command that takes git's lock on the index, though it changes nothing yet, such as an add's dry run. */
  locksIndex(): void { this.#writes = true; }
  /** The time of the step that comes now, when it isn't the call's own. */
  gets(ms: number): void { this.#ms = ms; }
  /** The longest time a step of this call got so far. */
  get ms(): number { return this.#ms; }
  /** So many more files are done for certain. */
  did(files: number): void { this.#count += files; }
  /** A clone into this folder, which isn't there yet. */
  clones(path: string, as: string): void { this.#folder = { path, shown: clean(as, 300) }; }
  /** A sentence to add, about what the call knows. */
  add(sentence: string): void { this.#notes.push(sentence); }

  // ---- What became of it ----

  /** Where HEAD is now that git has ended, or null when git can't say; read once, so that all that is done and said of it agrees. */
  head(): Promise<Head | null> { return this.#after ??= this.#repository.head(); }
  /** Whether HEAD is at a commit that this call made. Someone else may commit meanwhile, so it has to be on top of the one before, and to have the message. */
  committed(): Promise<boolean> { return this.#ours ??= this.#committed(); }
  async #committed(): Promise<boolean> {
    if (!this.#before) return false;
    const now = (await this.head())?.commit ?? null, before = this.#before.commit;
    if (now === null || now === before) return false;
    const made = await this.#repository.commit(now);
    // A merge that is committed has more parents. git tidies the blank lines and ends of lines of a message.
    return made !== null && (made.parents[0] ?? null) === before && words(made.message) === words(this.#message);
  }
  /**
   * Whether a switch or merge failed in a way that may have changed files. A switch ends with 1 only when it refuses, before it changes any; a merge does so
   * for a file it couldn't replace too, and only what it says tells the two apart.
   */
  inDoubt(r: Ended): boolean {
    if (r.timedOut || r.exitCode === 0 || this.#branch === null && this.#commit === null) return false;
    if (killed(r)) return true;
    if (this.#makes || this.#branch !== null && r.exitCode === 1) return false;
    return !REFUSED.test(firstLine(r.full));
  }

  /** The lines for this result, each with its line break; empty when there is nothing to say. */
  async lines(r: Ended): Promise<string> {
    const said: string[] = [];
    if (r.timedOut) said.push(`Time ran out (${this.#ms} ms), so git was stopped.`, await this.#state());
    // It failed on its way, or was ended from outside, perhaps when its work was done.
    else if (this.#writes && killed(r) || this.inDoubt(r) || r.exitCode !== 0 && this.#fromElsewhere && onBranch(await this.head(), this.#branch!))
      said.push(await this.#state());
    const line = [...said, ...this.#notes].filter(s => s !== "").join(" "), lock = this.#writes && r.exitCode !== 0 ? await this.#repository.lock() : null;
    return (line === "" ? "" : line + "\n") + (lock === null ? ""
      : `${clean(lock, 4096)} is there: another git is running, or one that was stopped left it. Git can't change files or commit until it is gone.`
        + " JHarness doesn't delete it; the user may, once no git runs.\n");
  }
  async #state(): Promise<string> {
    switch (this.#op) {
      case "switch": return this.#writes ? this.#moved("the switch was made") : "";
      case "pull": return this.#writes ? this.#moved("the pull is done") : "Nothing was merged.";
      case "commit": {
        if (this.#before === undefined) return "";
        if (await this.committed()) return `The commit was made: ${brief((await this.head())!.commit!)}.`;
        const now = await this.head();
        if (this.#before !== null && now !== null) return now.commit === this.#before.commit ? "No commit was made."
          : (now.commit === null ? "HEAD moved to a branch without a commit meanwhile, so whether this call's was made isn't known:"
            : `HEAD moved to ${brief(now.commit)} meanwhile, and that commit isn't known to be this call's:`)
              + " look at api.git({op: \"log\"}) before you commit again.";
        return "Whether the commit was made couldn't be read: look at api.git({op: \"log\"}) before you commit again.";
      }
      case "add": case "restore":
        return this.#done === null ? ""
          : `${count(this.#count, "file")} ${this.#count === 1 ? "was" : "were"} ${this.#done} for certain, and more may be: ${LOOK}`;
      case "push": return "The remote may have taken the push: fetch before you push again.";
      case "clone": {
        const { path, shown } = this.#folder!;
        return `${shown} ${F.isThere(path) ? CLONED[await this.#repository.clone(path)] : "isn't there: nothing was cloned."}`;
      }
      default: return "";
    }
  }
  /** git moves HEAD last, so when it is where it should be, all is done. */
  async #moved(so: string): Promise<string> {
    const h = await this.head();
    if (h === null) return "Where HEAD is couldn't be read, and files may be half changed: " + LOOK;
    const there = this.#branch !== null ? onBranch(h, this.#branch) : h.commit === this.#commit;
    return `HEAD is ${shown(h)}${there ? `, so ${so}.` : ", and files may be half changed: " + LOOK}`;
  }
}
