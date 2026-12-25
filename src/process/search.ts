// What api.grep and api.listFiles run (D-027): `rg` when it is installed and the OS sandbox works, else the walk in walksearch.ts (D-048). Both give paths
// relative to the workspace, sorted by path.
import type { Timeouts } from "../config/timeouts.ts";
import * as F from "../events/files.ts";
import { parse, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices, STEP } from "../events/slices.ts";
import { isBuildFolder, type DenyList } from "../security/denylist.ts";
import type { Workspace } from "../security/workspace.ts";
import { resolve, type Executable } from "./executables.ts";
import { OperationException } from "./operationexception.ts";
import { DENIED_FILES, NO_GRANTS, type Grants } from "./policy.ts";
import type { ProcessResult, ProcessRunner } from "./runner.ts";
import { WalkSearch } from "./walksearch.ts";

export const DEFAULT_MAX = 200, MAX = 5000, LINE_CHARS = 500;

export interface Match { readonly path: string; readonly line: number; readonly text: string }
/**
 * `unsearched`: the files and folders that the search without rg couldn't look into, too large or unreadable, for callers that must know whether the matches
 * are all.
 */
export interface Matches { readonly matches: Match[]; readonly truncated: boolean; readonly unsearched?: string[] }
export interface Listing { readonly files: string[]; readonly truncated: boolean }
export interface ListOptions {
  readonly glob?: string | null;
  readonly max?: number;
  /**
   * Whether the folder as the caller gave it is a build folder or lies in one (`FilePolicy.givenInBuildFolder`). Deny-listed files are shown only when this
   * holds and the folder is one or lies in one when the search runs.
   */
  readonly givenInBuildFolder?: boolean;
}
export interface GrepOptions extends ListOptions { readonly ignoreCase?: boolean }

export interface Search {
  /** Which one, for events and tests. */
  readonly engine: "rg" | "java";
  /** @param at a real path in the workspace or a mounted folder */
  grep(pattern: string, at: string, o?: GrepOptions): Promise<Matches>;
  listFiles(dir: string, o?: ListOptions): Promise<Listing>;
  /** As `grep` over the whole workspace, without what is in folders of these names, at any depth. */
  grepOutside(pattern: string, folders: Iterable<string>, max?: number): Promise<Matches>;
}

/**
 * @param deny files left out of results
 * @param mounts the mounted folders at the time of a search, where the deny list's paths count from in them
 */
export function search(ws: Workspace, runner: ProcessRunner, timeouts: Pick<Timeouts, "rg">, deny: DenyList, mounts: () => readonly string[] = () =>
  []): Search {
  const rg = resolve("rg", ws.root);
  return rg && runner.sandbox.available ? new RipgrepSearch(runner, rg, ws, timeouts.rg, deny) : new WalkSearch(ws, timeouts.rg, deny, mounts);
}

/**
 * Whether a search's folder (a real path) is a real build folder of the workspace or lies in one that the deny list leaves alone: then the deny list leaves
 * nothing below it out, as no child is kept from it; the engine's own rules on dotfiles and ignored files still apply. A mounted folder never is.
 */
export const inBuildFolder = (ws: Workspace, deny: DenyList, dir: string): boolean =>
  P.startsWith(dir, ws.root) && dir !== ws.root && deny.inBuildFolder(ws.relative(dir), prefix => isBuildFolder(ws.root, prefix));

/** Paths in results: workspace-relative inside the workspace, absolute elsewhere (mounted folders). */
export const display = (ws: Workspace, p: string): string => P.startsWith(p, ws.root) ? ws.relative(p) : p;

export function clip(line: string): string {
  const s = line.replace(/\r?\n?$/, "");
  return s.length > LINE_CHARS ? s.slice(0, LINE_CHARS) + "…" : s;
}

// ---- rg ----

/** Options that run a program, look into archives or follow links out of the workspace; never built. */
export const BLOCKED: ReadonlySet<string> = new Set(["--pre", "--pre-glob", "-z", "--search-zip", "-L", "--follow"]);

/**
 * Spec 179 (D-215): rg sees the workspace as git does, without spec 177's walk for deny-listed files (the home list stays hidden). The deny list reaches it as
 * `-g !GLOB` exclusions, which rg applies after the agent's glob and over ignore files; the folder it searches has passed the file policy; and the api drops
 * every result that the file policy hides before the agent sees it.
 */
export const GRANTS: Grants = { ...NO_GRANTS, reads: DENIED_FILES };
/**
 * A search at or in a real build folder runs without the deny list's exclusions, so rg shows the deny-listed files there. It then runs as every other child
 * does, with the walk that hides deny-listed files elsewhere: if a process swapped the folder, or one above it, for a link to a hidden file's folder after the
 * check, rg reads only what children may.
 */
export const grantsFor = (open: boolean): Grants => open ? NO_GRANTS : GRANTS;

/** Belt and braces: the options built here never include a blocked flag. */
function checked(a: string[]): string[] {
  for (let i = 0; i < a.length && a[i] !== "--"; i++) {
    if (a[i - 1] !== "-e" && a[i - 1] !== "-g" && BLOCKED.has(a[i]!.split("=", 1)[0]!)) throw new Error("blocked rg flag " + a[i]);
  }
  return a;
}
const globs = (all: readonly string[]): string[] => all.flatMap(g => ["-g", g]);
const plain = (path: string): string => path.startsWith("./") ? path.slice(2) : path;

/** Search through `rg`: its --json output, the pattern after -e, globs after -g, paths after --, and no config file. */
export class RipgrepSearch implements Search {
  readonly engine = "rg";
  readonly #runner: ProcessRunner;
  readonly #rg: Executable;
  readonly #ws: Workspace;
  readonly #timeoutMs: number;
  readonly #deny: DenyList;
  /** Whether a search's folder is at or in a build folder; tests replace it to check a folder swapped after. */
  inBuildFolder: (dir: string) => boolean;

  constructor(runner: ProcessRunner, rg: Executable, ws: Workspace, timeoutMs: number, deny: DenyList) {
    if (rg.name !== "rg") throw new RangeError("not rg: " + rg.name);
    [this.#runner, this.#rg, this.#ws, this.#timeoutMs, this.#deny] = [runner, rg, ws, timeoutMs, deny];
    this.inBuildFolder = dir => inBuildFolder(ws, deny, dir);
  }

  /** @param open whether it is a search in a build folder, decided once for its arguments and its grants alike */
  #args(first: readonly string[], glob: string | null, open: boolean, last: readonly string[]): string[] {
    return checked([...first, ...glob === null ? [] : globs([glob]), ...open ? [] : globs(this.#deny.ripgrepGlobs().map(g => "!" + g)), ...last]);
  }
  grepArgs(pattern: string, at: string, { glob = null, ignoreCase = false }: GrepOptions = {}, open = this.inBuildFolder(at),
    without: readonly string[] = []): string[] {
    const first = ["--json", "--no-config", "--sort=path", "--no-messages", ...ignoreCase ? ["-i"] : []];
    return this.#args(first, glob, open, [...globs(without.map(f => `!${f}/`)), "-e", pattern, "--", display(this.#ws, at)]);
  }
  /**
   * Each path ends in NUL (a name may hold a newline), and rg prints no message about a file or folder it can't read or an ignore file it can't parse, so the
   * only text left is a fatal error.
   */
  listArgs(dir: string, glob: string | null = null, open = this.inBuildFolder(dir)): string[] {
    return this.#args(["--files", "--no-config", "--sort=path", "--null", "--no-messages", "--no-ignore-messages"], glob, open, ["--", display(this.#ws, dir)]);
  }

  async #run(args: readonly string[], open: boolean): Promise<ProcessResult> {
    const r = await this.#runner.run(this.#rg, args, this.#ws.root, this.#timeoutMs, { grants: grantsFor(open) });
    if (r.timedOut) throw new OperationException(`rg timed out after ${Math.floor(this.#timeoutMs / 1000)} s`);
    return r;
  }
  async grep(pattern: string, at: string, o: GrepOptions = {}): Promise<Matches> {
    const open = (o.givenInBuildFolder ?? false) && this.inBuildFolder(at);
    return this.#grep(this.grepArgs(pattern, at, o, open), o.max ?? DEFAULT_MAX, open);
  }
  async grepOutside(pattern: string, folders: Iterable<string>, max = DEFAULT_MAX): Promise<Matches> {
    return this.#grep(this.grepArgs(pattern, this.#ws.root, {}, false, [...new Set(folders)].sort()), max, false);
  }
  async #grep(args: readonly string[], max: number, open: boolean): Promise<Matches> {
    const r = await this.#run(args, open);
    if (r.exitCode === 2 && !r.full.includes("\"type\":\"match\"")) throw new OperationException("rg failed: " + clip(r.output));
    return inSlices(found(r, max));
  }

  async listFiles(dir: string, { glob = null, max = DEFAULT_MAX, givenInBuildFolder = false }: ListOptions = {}): Promise<Listing> {
    const shown = display(this.#ws, dir);
    // With --no-messages rg says nothing about a folder that isn't there.
    if (!F.isDirectory(dir)) throw new OperationException("rg failed: no such folder: " + shown);
    const open = givenInBuildFolder && this.inBuildFolder(dir), r = await this.#run(this.listArgs(dir, glob, open), open);
    // Spec 212: as grep does, a folder rg can't read (on macOS the hidden ~/.jharness of a home workspace, which a glob such as **/* brings into the walk)
    // leaves the rest listed, marked truncated. Every path ends in NUL; text after the last one is a fatal error (a bad glob), printed before any path, or the
    // cut-off end of output too long to keep.
    const { full } = r, end = full.lastIndexOf("\0") + 1, tail = full.slice(end);
    if (r.exitCode === 2 && !P.isBlank(tail) && !r.fullTruncated) throw new OperationException("rg failed: " + clip(tail));
    return inSlices(listed(full.slice(0, end), shown + "/", max, r.fullTruncated || r.exitCode === 2));
  }
}
function* found(r: ProcessResult, max: number): Generator<void, Matches> {
  const matches: Match[] = [], { full } = r;
  for (let at = 0, next: number; at < full.length; at = next + 1) {
    next = full.indexOf("\n", at);
    if (next < 0) next = full.length;
    yield;
    if (full[at] !== "{") continue;
    let j: any;
    try { j = parse(full.slice(at, next)); }
    catch { continue; } // the cut-off end of output too long to keep
    if (j?.type !== "match") continue;
    if (matches.length >= max) return { matches, truncated: true };
    const { path, line_number, lines } = j.data as { path?: Fields; line_number?: number | null; lines?: Fields };
    matches.push({ path: plain(String(path?.["text"] ?? "")), line: line_number ?? 0, text: clip(String(lines?.["text"] ?? "")) });
  }
  return { matches, truncated: r.fullTruncated };
}
function* listed(text: string, prefix: string, max: number, cut: boolean): Generator<void, Listing> {
  const files: string[] = [];
  for (let at = 0, n = 0, next: number; at < text.length; at = next + 1) {
    next = text.indexOf("\0", at);
    if (++n % STEP === 0) yield;
    if (!text.startsWith(prefix, at)) continue;
    if (files.length >= max) return { files, truncated: true };
    files.push(plain(text.slice(at, next)));
  }
  return { files, truncated: cut };
}
