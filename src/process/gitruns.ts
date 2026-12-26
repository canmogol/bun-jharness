// How git operations run git: always the hardening prefix, the call's environment and time, and the repository's filter drivers off.
import { Bell, SYSTEM } from "../events/clock.ts";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { inSlices } from "../events/slices.ts";
import type { Workspace } from "../security/workspace.ts";
import { Cancel } from "./cancel.ts";
import type { Executable } from "./executables.ts";
import { filterOverrides, LIST, settings, VALUES, type Setting } from "./gitconfig.ts";
import { checkGitFolder, type GitFolders } from "./gitfolder.ts";
import { filesNamed, HASH, hides, type Git, type HidesPath } from "./gitoutputfilter.ts";
import { HARDENING, HARDENING_MAGIC } from "./gitrequest.ts";
import { Tokens } from "./nestedrepositories.ts";
import { GitSaid, OperationException } from "./operationexception.ts";
import { utf8 } from "./otherspellings.ts";
import { DENIED_FILES, grants, type Grants } from "./policy.ts";
import type { Env, ProcessResult, ProcessRunner, RunOptions, Separate } from "./runner.ts";

/**
 * Spec 177 (D-213): git sees the deny-listed workspace files that every other child has hidden. It runs no repository program (the prefix),
 * and hiding a tracked .env.example would show it as changed and commit it empty.
 */
export const LOCAL = grants({ reads: DENIED_FILES });
/**
 * No protocol may be used, whatever protocol.NAME.allow in the repository says: an object that is missing on purpose would else make a mere status fetch it,
 * with a program that the repository names. A git before 2.44 doesn't know GIT_NO_LAZY_FETCH, and the protocols stop it there.
 */
export const ENV: Env = { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" };

const UNCHECKED = "JHarness couldn't check that .jharness/ stays as it is, so it didn't go on: ";
/** @param why in JHarness's own words; git's go through GitSaid */
export const unchecked = (why: string): OperationException => new OperationException(UNCHECKED + why);
/** The result of a check, which counts only when git finished it: anything else refuses the call. */
export function answered<T extends ProcessResult | Separate>(r: T): T {
  if (r.timedOut) throw unchecked("git ran out of time");
  if (r.exitCode !== 0) throw "stderr" in r ? new GitSaid(UNCHECKED, r.exitCode, r.stderr) : new GitSaid(UNCHECKED, r.exitCode, r.output, r.truncated);
  return r;
}
/** Whether git answered a --quiet question with no: exit code 1 without a word. */
export const saidNo = (r: ProcessResult): boolean => !r.timedOut && r.exitCode === 1 && P.isBlank(r.output);

/** Ends a check that takes longer than its time. */
function* within(work: Generator<void, void>, deadline: number): Generator<void, void> {
  while (!work.next().done) {
    if (performance.now() > deadline) throw unchecked("git ran out of time");
    yield;
  }
}

/** One call's runs of git. */
export class GitRuns {
  /** With GIT_WORK_TREE when the workspace is the repository's root, so that its core.worktree can't lead elsewhere (AC-03). */
  readonly env: Env;
  /** The most of a listing, in bytes, that waits to be worked through; tests give less. */
  static maxWaiting = 128 << 20;
  readonly #runner: ProcessRunner;
  readonly #git: Executable;
  readonly #cwd: string;
  /**
   * The time each of JHarness's own checks may take. Not the call's timeoutMs: the agent chooses that one, and a check it could cut short would
   * say nothing.
   */
  readonly checkTime: number;

  constructor(runner: ProcessRunner, git: Executable, workspace: Workspace, checkTime: number) {
    this.#runner = runner;
    this.#git = git;
    this.#cwd = workspace.root;
    this.checkTime = checkTime;
    this.env = F.isThere(P.resolve(workspace.root, ".git")) ? { ...ENV, GIT_WORK_TREE: workspace.root } : ENV;
  }

  run(argv: readonly string[], timeoutMs: number, o: RunOptions = {}): Promise<ProcessResult> {
    return this.#runner.run(this.#git, argv, this.#cwd, timeoutMs, { env: this.env, grants: LOCAL, ...o });
  }
  /** Runs a read-only git query; the result is checked by the caller. */
  query(timeoutMs: number, ...args: readonly string[]): Promise<ProcessResult> { return this.run([...HARDENING, ...args], timeoutMs); }
  /** Where the repository keeps its things, as real paths; null where there is no repository. */
  async folders(): Promise<GitFolders | null> {
    if (!await this.inRepository()) return null;
    const lines = answered(await this.asked("rev-parse", "--git-dir", "--git-common-dir")).full.split("\n");
    if (lines.length !== 3) throw unchecked("it can't tell the repository's folder");
    const [dir, common] = lines.slice(0, 2).map(l => RealPath.of(P.resolve(this.#cwd, l)));
    return { dir: dir!, common: common! };
  }
  /** Refuses the call when git's own folder would lead its writes elsewhere (gitfolder.ts). The message names no file that `hidden` hides. */
  async checkFolder(hidden: HidesPath | null): Promise<void> {
    const f = await this.folders();
    if (f === null) return;
    const own = await this.asked("config", "--local", "--get", "core.worktree"), worktree = own.exitCode === 0 ? P.strip(own.full) : null;
    await inSlices(within(checkGitFolder(f, this.#cwd, worktree, hidden === null ? undefined : p =>
      filesNamed(p).some(f => P.isAbsolute(f) ? hides(f, this.#cwd, hidden) : hidden(f))), performance.now() + this.checkTime), Cancel.current());
  }
  /**
   * What an operation gets that writes in git's folder alone, such as a fetch or a commit: the workspace is read-only then, but for that folder. So a link that
   * comes after the check still leads to nothing of the user's outside it. A folder outside the workspace wasn't writable before either.
   */
  async gitOnly(): Promise<Grants> {
    const f = await this.folders(), { workspace } = this.#runner.sandbox.policy;
    return { ...LOCAL, noWorkspace: true, writable: f === null ? [] : [...new Set([f.common, f.dir])].filter(d => P.startsWith(d, workspace)) };
  }
  /** A query for a check. */
  asked(...args: readonly string[]): Promise<ProcessResult> { return this.query(this.checkTime, ...args); }
  /** The names of all settings git has here, the user's and the repository's. */
  settings(timeoutMs: number): Promise<Setting[]> { return this.#listed(LIST, timeoutMs); }
  /** The settings of remotes and branches that a network operation goes by, with their values. */
  values(timeoutMs: number): Promise<Setting[]> { return this.#listed(VALUES, timeoutMs); }
  async #listed(query: readonly string[], timeoutMs: number): Promise<Setting[]> {
    const r = await this.#runner.runSeparate(this.#git, [...HARDENING, ...query], this.#cwd, timeoutMs, { env: this.env, grants: LOCAL });
    return query === VALUES && !r.timedOut && r.exitCode === 1 && r.stdout.length === 0 ? [] : settings(r);
  }
  /** What turns the repository's own filter drivers off. */
  async filtersOff(timeoutMs: number): Promise<string[]> { return filterOverrides(await this.settings(timeoutMs)); }
  /** A local git write with the repository's filter drivers turned off. */
  async local(args: readonly string[], timeoutMs: number, given: Grants = LOCAL): Promise<ProcessResult> {
    return this.run([...HARDENING, ...await this.filtersOff(timeoutMs), ...args], timeoutMs, { grants: given });
  }

  /** Runs that read standard output apart and share this time, for the call `op`. */
  apart(op: string, timeoutMs: number, filters: readonly string[]): Git {
    const deadline = performance.now() + timeoutMs;
    return {
      deadline,
      run: async (literal, args) => {
        const left = deadline - performance.now();
        if (left <= 0) throw new OperationException(`git ${op} ran out of time (${timeoutMs} ms)`);
        return this.#runner.runSeparate(this.#git, [...literal ? HARDENING : HARDENING_MAGIC, ...filters, ...args], this.#cwd, left,
          { env: this.env, grants: LOCAL });
      },
    };
  }
  /**
   * Gives `each` every name of a git listing for a check, of any length; one not read to its end refuses the call. Names come from whoever made the commit, so
   * they are worked through in slices while git goes on writing, within the check's time.
   */
  async eachName(each: (name: Buffer) => Generator<void, void> | void, ...args: readonly string[]): Promise<void> {
    const names = new Tokens(each), deadline = performance.now() + this.checkTime, queue: Buffer[] = [], bell = new Bell();
    let waiting = 0, ended = false, wrong: Error | null = null;
    const work = async (): Promise<void> => {
      for (;;) {
        const piece = queue.shift();
        if (piece === undefined) {
          if (ended) return;
          await bell.wait(SYSTEM, this.checkTime);
          continue;
        }
        waiting -= piece.length;
        await inSlices(within(names.accept(piece), deadline), Cancel.current());
      }
    };
    const working = work().catch(e => { wrong = e as Error; queue.length = 0; });
    let r: Separate;
    try {
      r = await this.#runner.runSeparate(this.#git, [...HARDENING_MAGIC, ...args], this.#cwd, this.checkTime, { env: this.env, grants: LOCAL }, b => {
        if (wrong !== null) return;
        waiting += b.length;
        if (waiting > GitRuns.maxWaiting) { wrong = unchecked("git lists too many names"); queue.length = 0; return; }
        queue.push(b);
        bell.ring();
      });
    } finally {
      ended = true;
      bell.ring();
      await working;
    }
    if (wrong !== null) throw wrong as Error;
    answered(r);
    if (r.stdoutCut || !names.whole) throw unchecked("git's list of names ended too early");
  }

  /**
   * The repositories inside this one that git may look into: recorded in the index or in `rev`, and with a .git on the disk. To say whether one changed, git
   * runs git status in it, with that repository's own filters, which nothing given here turns off; so what would look is not run, or told to leave these out.
   * Paths from the repository's top, null for one that isn't UTF-8.
   */
  async nested(rev: string | null): Promise<(string | null)[]> {
    if (!await this.inRepository()) return [];
    const found = new Map<string, string | null>(), link = Buffer.from("160000 ");
    const take = (name: Uint8Array): void => { found.set(Buffer.from(name).toString("latin1"), utf8(name)); };
    await this.eachName(b => { if (b.subarray(0, link.length).equals(link)) take(b.subarray(b.indexOf(9) + 1)); }, "ls-files", "-s", "-z", "--full-name", "--",
      ":/");
    // ":MODE MODE HASH HASH STATUS", the second mode being that of the commit, then the path.
    let next = false;
    if (rev !== null) await this.eachName(b => {
      if (next) take(b);
      next = !next && b[0] === 0x3a && b.subarray(8, 8 + link.length).equals(link);
    }, "diff-index", "--cached", "-R", "--raw", "-z", "--no-renames", "--ignore-submodules=none", rev, "--", ":/");
    if (found.size === 0) return [];
    const top = await this.topFolder();
    return [...found.values()].filter(n => n === null || F.isThere(P.resolve(top, n + "/.git")));
  }

  /** Whether there is a repository; where there is none, the operation gives git's own message. */
  async inRepository(): Promise<boolean> {
    const r = await this.asked("rev-parse", "--git-dir");
    if (!r.timedOut && r.exitCode === 128 && r.output.includes("not a git repository")) return false;
    answered(r);
    return true;
  }
  /** One text for all that the index holds, which is what a commit would take. */
  async indexDigest(): Promise<string> {
    const h = new Bun.CryptoHasher("sha256");
    await this.eachName(b => { h.update(b).update("\0"); }, "ls-files", "-s", "-z", "--full-name", "--", ":/");
    return h.digest("hex");
  }
  /** The commit a full ref name points at, or null when git says there is no such ref; any other answer throws. */
  async commitOf(ref: string): Promise<string | null> {
    const r = await this.asked("rev-parse", "--verify", "--quiet", ref + "^{commit}");
    if (saidNo(r)) return null;
    const h = P.strip(answered(r).full);
    if (!HASH.test(h)) throw new GitSaid(UNCHECKED, 0, h);
    return h;
  }
  /** The full name of the current branch, or null when git says that HEAD is a commit of its own. */
  async headRef(): Promise<string | null> {
    const r = await this.asked("symbolic-ref", "--quiet", "HEAD");
    return saidNo(r) ? null : P.strip(answered(r).full);
  }
  /** The object a full ref name has, a tag's own when it is one, or null when there is no such ref. */
  async objectOf(ref: string): Promise<string | null> {
    const r = await this.asked("rev-parse", "--verify", "--quiet", ref);
    if (saidNo(r)) return null;
    const h = P.strip(answered(r).full);
    return HASH.test(h) ? h : null;
  }
  /** Refuses a remote's branch that is a symbolic ref out of refs/remotes/REMOTE/: git would follow it and move a branch of the user's. */
  async refuseLinkedBranches(remote: string): Promise<void> {
    const own = `refs/remotes/${remote}/`, r = await this.asked("for-each-ref", "--format=%(if)%(symref)%(then)%(refname) %(symref)%(end)", own);
    if (answered(r).fullTruncated) throw unchecked(`there are too many branches in ${own}`);
    for (const line of r.full.split("\n")) {
      const [name = "", to = ""] = line.split(" ");
      if (name.startsWith(own) && !to.startsWith(own))
        throw new OperationException(`${name} is a symbolic ref to ${to}, which a fetch or push would move; the user removes it with git symbolic-ref --delete ${name}`);
    }
  }
  async topFolder(): Promise<string> {
    const r = answered(await this.apart("rev-parse", this.checkTime, []).run(true, ["rev-parse", "--show-toplevel"]));
    const top = utf8(r.stdout);
    if (r.stdoutCut || top === null || !top.startsWith("/") || !top.endsWith("\n") || top.includes("\0"))
      throw unchecked("it can't tell the repository's folder");
    return P.of(top.slice(0, -1));
  }
}
