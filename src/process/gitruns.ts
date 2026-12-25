// How git operations run git: always the hardening prefix, the call's environment and time, and the repository's filter drivers off.
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import type { Workspace } from "../security/workspace.ts";
import type { Executable } from "./executables.ts";
import { HASH, type Git } from "./gitoutputfilter.ts";
import { HARDENING, HARDENING_MAGIC } from "./gitrequest.ts";
import { Tokens } from "./nestedrepositories.ts";
import { OperationException } from "./operationexception.ts";
import { utf8 } from "./otherspellings.ts";
import { DENIED_FILES, grants } from "./policy.ts";
import type { Env, ProcessResult, ProcessRunner, RunOptions } from "./runner.ts";

/**
 * Spec 177 (D-213): git sees the deny-listed workspace files that every other child has hidden. It runs no repository program (the prefix),
 * and hiding a tracked .env.example would show it as changed and commit it empty.
 */
export const LOCAL = grants({ reads: DENIED_FILES });
export const ENV: Env = { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

/** Scopes that come from the repository rather than the user (D-052). */
const REPO_SCOPES = ["local", "worktree"];
const query = (keys: string): string[] => ["config", "--show-scope", "--name-only", "--get-regexp", keys];
/** Lists every filter.* key with the scope it comes from. Exit 1 means none. */
const FILTERS = query("^filter\\.");
/**
 * Repository config keys that make git run a program, ask for secrets or change transports (AC-04). Spec 193: fetch negotiation runs
 * core.alternateRefsCommand for each alternate object store, which the repository can list itself; core.gitProxy and a remote's vcs helper
 * start programs too. Keys from an included file show with the scope of the file that includes it, so --show-scope finds them as well.
 */
const RISKY = query("^(filter|credential|protocol)\\.|^core\\.(askpass|sshcommand|alternaterefscommand|gitproxy)$|^http\\..*cookiefile$|^remote\\..*\\.(uploadpack|receivepack|vcs)$");

/** The keys the repository's own config sets, from the output of such a query: SCOPE, a tab and the key in each line. */
export function repoKeys(r: Pick<ProcessResult, "exitCode" | "full" | "output">): string[] {
  if (r.exitCode === 1 && P.isBlank(r.full)) return [];
  if (r.exitCode !== 0) throw new OperationException(`git config failed (exit ${r.exitCode}): ${P.strip(r.output)}`);
  return r.full.split("\n").flatMap(line => {
    const tab = line.indexOf("\t");
    return tab >= 0 && REPO_SCOPES.includes(line.slice(0, tab)) ? [P.strip(line.slice(tab + 1))] : [];
  });
}
/**
 * Turns off each filter driver that these keys (filter.DRIVER.KEY) are of, with an empty clean, smudge and process (AC-01). A driver's name may
 * have dots in it.
 */
export function filterOverrides(keys: readonly string[]): string[] {
  const drivers = new Set(keys.filter(k => k.startsWith("filter.") && k.lastIndexOf(".") > "filter.".length).map(k =>
    k.slice("filter.".length, k.lastIndexOf("."))));
  return [...drivers].sort().flatMap(d => ["clean=", "smudge=", "process=", "required=false"].flatMap(k => ["-c", `filter.${d}.${k}`]));
}

export const unchecked = (timedOut: boolean, exitCode: number, said: string): OperationException =>
  new OperationException("JHarness couldn't check that .jharness/ stays as it is, so it didn't go on: "
    + (timedOut ? "git ran out of time" : P.isBlank(said) ? "git ended with exit code " + exitCode : P.strip(said)));
/** The result of a check, which counts only when git finished it: anything else refuses the call. */
export function answered(r: ProcessResult): ProcessResult {
  if (r.timedOut || r.exitCode !== 0) throw unchecked(r.timedOut, r.exitCode, r.output);
  return r;
}
/** Whether git answered a --quiet question with no: exit code 1 without a word. */
export const saidNo = (r: ProcessResult): boolean => !r.timedOut && r.exitCode === 1 && P.isBlank(r.output);

/** One call's runs of git. */
export class GitRuns {
  /** With GIT_WORK_TREE when the workspace is the repository's root, so that its core.worktree can't lead elsewhere (AC-03). */
  readonly env: Env;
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
  /** A query for a check. */
  asked(...args: readonly string[]): Promise<ProcessResult> { return this.query(this.checkTime, ...args); }
  /** What turns the repository's own filter drivers off. */
  async filtersOff(timeoutMs: number): Promise<string[]> { return filterOverrides(repoKeys(await this.query(timeoutMs, ...FILTERS))); }
  /** The repository's own risky keys other than filters, which are overridden instead (AC-04). */
  async riskyKeys(timeoutMs: number): Promise<string[]> { return repoKeys(await this.query(timeoutMs, ...RISKY)).filter(k => !k.startsWith("filter.")); }
  /** A local git write with the repository's filter drivers turned off. */
  async local(args: readonly string[], timeoutMs: number): Promise<ProcessResult> {
    return this.query(timeoutMs, ...await this.filtersOff(timeoutMs), ...args);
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
  /** Gives `each` every name of a git listing for a check, of any length; one not read to its end refuses the call. */
  async eachName(each: (name: Buffer) => void, ...args: readonly string[]): Promise<void> {
    const names = new Tokens(each);
    const r = await this.#runner.runSeparate(this.#git, [...HARDENING_MAGIC, ...args], this.#cwd, this.checkTime, { env: this.env, grants: LOCAL },
      b => names.accept(b));
    if (r.timedOut || r.exitCode !== 0) throw unchecked(r.timedOut, r.exitCode, r.stderr);
    if (r.stdoutCut || !names.whole) throw unchecked(false, 0, "git's list of names ended too early");
  }

  /** The commit a full ref name points at, or null when git says there is no such ref; any other answer throws. */
  async commitOf(ref: string): Promise<string | null> {
    const r = await this.asked("rev-parse", "--verify", "--quiet", ref + "^{commit}");
    if (saidNo(r)) return null;
    const h = P.strip(answered(r).full);
    if (!HASH.test(h)) throw unchecked(false, 0, h);
    return h;
  }
  /** The full name of the current branch, or null when git says that HEAD is a commit of its own. */
  async headRef(): Promise<string | null> {
    const r = await this.asked("symbolic-ref", "--quiet", "HEAD");
    return saidNo(r) ? null : P.strip(answered(r).full);
  }
  async topFolder(): Promise<string> {
    const r = await this.apart("rev-parse", this.checkTime, []).run(true, ["rev-parse", "--show-toplevel"]);
    if (r.timedOut || r.exitCode !== 0) throw unchecked(r.timedOut, r.exitCode, r.stderr);
    const top = utf8(r.stdout);
    if (r.stdoutCut || top === null || !top.startsWith("/") || !top.endsWith("\n") || top.includes("\0")) throw unchecked(false, 0,
      "it can't tell the repository's folder");
    return P.of(top.slice(0, -1));
  }
}
