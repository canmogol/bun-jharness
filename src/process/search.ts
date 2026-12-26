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

/** What the file policy hides, for rg: it reads the deny list in ways of its own, so it prints some of what the caller then leaves out. */
export interface Hides {
  /** What else in the workspace is hidden, by absolute path, asked for at each search: rg gets it as exclusions too. */
  readonly places: () => readonly string[];
  /** Whether a result's path is hidden: neither the answer nor the event of rg's run then tells of it, nor any count. */
  readonly hidden: (path: string) => boolean;
}
const NOTHING_ELSE: Hides = { places: () => [], hidden: () => false };

/**
 * @param deny files left out of results
 * @param mounts the mounted folders at the time of a search, where the deny list's paths count from in them
 */
export function search(ws: Workspace, runner: ProcessRunner, timeouts: Pick<Timeouts, "rg">, deny: DenyList, mounts: () => readonly string[] = () =>
  [], hides?: Hides): Search {
  const rg = resolve("rg", ws.root);
  return rg && runner.sandbox.available ? new RipgrepSearch(runner, rg, ws, timeouts.rg, deny, hides) : new WalkSearch(ws, timeouts.rg, deny, mounts, hides);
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
/** A path as results have it: without the ./ of a search from the workspace's top. */
const plain = (path: string): string => path.startsWith("./") ? path.slice(2) : path;

/** Search through `rg`: its --json output, the pattern after -e, globs after -g, paths after --, and no config file. */
export class RipgrepSearch implements Search {
  readonly engine = "rg";
  readonly #runner: ProcessRunner;
  readonly #rg: Executable;
  readonly #ws: Workspace;
  readonly #timeoutMs: number;
  readonly #deny: DenyList;
  readonly #hides: Hides;
  /** Whether a search's folder is at or in a build folder; tests replace it to check a folder swapped after. */
  inBuildFolder: (dir: string) => boolean;

  constructor(runner: ProcessRunner, rg: Executable, ws: Workspace, timeoutMs: number, deny: DenyList, hides = NOTHING_ELSE) {
    if (rg.name !== "rg") throw new RangeError("not rg: " + rg.name);
    [this.#runner, this.#rg, this.#ws, this.#timeoutMs, this.#deny] = [runner, rg, ws, timeoutMs, deny];
    this.#hides = hides;
    this.inBuildFolder = dir => inBuildFolder(ws, deny, dir);
  }

  /** @param open whether it is a search in a build folder, decided once for its arguments and its grants alike */
  #args(first: readonly string[], glob: string | null, dir: string, open: boolean, last: readonly string[]): string[] {
    return checked([...first, ...glob === null ? [] : globs([glob]), ...globs(this.#placeGlobs()),
      ...open ? [] : globs(this.#deny.ripgrepGlobs(!P.startsWith(dir, this.#ws.root)).map(g => "!" + g)), ...last]);
  }
  #placeGlobs(): string[] { return this.#hides.places().map(p => "!/" + this.#ws.relative(p).replace(/[\\*?[\]{}!]/g, "\\$&")); }
  /** The arguments as the start event has them: each exclusion of a hidden place is told, and not which place it is. */
  #told(args: readonly string[]): string[] {
    const places = new Set(this.#placeGlobs());
    return args.map((a, i) => args[i - 1] === "-g" && places.has(a) ? HIDDEN_PLACE : a);
  }
  grepArgs(pattern: string, at: string, { glob = null, ignoreCase = false }: GrepOptions = {}, open = this.inBuildFolder(at),
    without: readonly string[] = []): string[] {
    const first = ["--json", "--no-config", "--sort=path", "--no-messages", ...ignoreCase ? ["-i"] : []];
    return this.#args(first, glob, at, open, [...globs(without.map(f => `!${f}/`)), "-e", pattern, "--", display(this.#ws, at)]);
  }
  /**
   * Each path ends in NUL (a name may hold a newline), and rg prints no message about a file or folder it can't read or an ignore file it can't parse, so the
   * only text left is a fatal error.
   */
  listArgs(dir: string, glob: string | null = null, open = this.inBuildFolder(dir)): string[] {
    return this.#args(["--files", "--no-config", "--sort=path", "--null", "--no-messages", "--no-ignore-messages"], glob, dir,
      open, ["--", display(this.#ws, dir)]);
  }

  /** Asks the file policy about each path of one search once, though its event and its answer both do. */
  #asker(): (path: string) => boolean {
    const asked = new Map<string, boolean>();
    return p => {
      let is = asked.get(p);
      if (is === undefined) asked.set(p, is = this.#hides.hidden(p));
      return is;
    };
  }
  /** @param event what the event of the run may hold */
  async #run(args: readonly string[], open: boolean, event: (r: ProcessResult) => Generator<void, string>): Promise<ProcessResult> {
    const r = await this.#runner.run(this.#rg, args, this.#ws.root, this.#timeoutMs,
      { grants: grantsFor(open), shown: r => inSlices(event(r)), shownArgs: this.#told(args) });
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
    const hidden = this.#asker(), r = await this.#run(args, open, r => shownMatches(r, hidden)), all = await inSlices(found(r, max, hidden));
    // Only by what may be shown, and in rg's words but for its counts: else a hidden file's match would tell itself by the missing error.
    if (r.exitCode === 2 && all.matches.length === 0)
      throw new OperationException("rg failed: " + (clip(r.output.split("\n").filter(l => !l.startsWith("{")).join("\n").trim()) || "it couldn't look into everything"));
    return all;
  }

  async listFiles(dir: string, { glob = null, max = DEFAULT_MAX, givenInBuildFolder = false }: ListOptions = {}): Promise<Listing> {
    const shown = display(this.#ws, dir);
    // With --no-messages rg says nothing about a folder that isn't there.
    if (!F.isDirectory(dir)) throw new OperationException("rg failed: no such folder: " + shown);
    const open = givenInBuildFolder && this.inBuildFolder(dir);
    const hidden = this.#asker(), r = await this.#run(this.listArgs(dir, glob, open), open, r => shownPaths(r, shown + "/", hidden));
    // Spec 212: as grep does, a folder rg can't read (on macOS the hidden ~/.jharness of a home workspace, which a glob such as **/* brings into the walk)
    // leaves the rest listed, marked truncated. Every path ends in NUL; text after the last one is a fatal error (a bad glob), printed before any path, or the
    // cut-off end of output too long to keep.
    const { full } = r, end = full.lastIndexOf("\0") + 1, tail = full.slice(end);
    if (r.exitCode === 2 && !P.isBlank(tail) && !r.fullTruncated) throw new OperationException("rg failed: " + clip(tail));
    return inSlices(listed(full.slice(0, end), shown + "/", max, r.fullTruncated || r.exitCode === 2, hidden));
  }
}

/** What the start event has in place of the exclusion of a hidden place. */
export const HIDDEN_PLACE = "!(a place hidden from the agent)";
/** The most files an event tells of: asking the file policy about one takes some 0.1 ms, and the call waits for it. */
export const EVENT_FILES = 1000;
export const MORE = `(rg found more; an event holds the first ${EVENT_FILES} files at most)\n`;
/** Whether rg ended by itself with an error, which it prints before any result. */
const failed = (r: ProcessResult): boolean => !r.timedOut && r.exitCode === 2;
/**
 * What the event of a search may hold: the lines about files the file policy shows, and at the end how many there are; rg's own counts are of the hidden ones
 * too. rg escapes line breaks, so a line is one record. One that can't be read (cut off, or a path that isn't UTF-8) is left out.
 */
function* shownMatches(r: ProcessResult, hidden: Hides["hidden"]): Generator<void, string> {
  const lines = r.full.split("\n"), asked = new Map<string, boolean>();
  if (failed(r) && !lines.some(l => l.startsWith("{"))) return r.full;
  const stats = { matched_lines: 0, matches: 0, searches_with_match: 0 };
  let out = "";
  for (const line of lines) {
    yield;
    let j: any;
    try { j = parse(line); }
    catch { continue; }
    const path: unknown = j?.data?.path?.text;
    if (typeof path !== "string") {
      if (j?.type === "summary") out += JSON.stringify({ data: { stats }, type: "summary" }) + "\n";
      continue;
    }
    let hides = asked.get(path);
    if (hides === undefined) {
      if (asked.size === EVENT_FILES) return out + MORE;
      asked.set(path, hides = hidden(plain(path)));
    }
    if (hides) continue;
    out += line + "\n";
    if (j.type === "match") { stats.matched_lines++; stats.matches += j.data.submatches?.length ?? 1; }
    else if (j.type === "begin") stats.searches_with_match++;
  }
  return out;
}
/** The same for a listing, each of whose paths starts with `prefix` and ends in NUL. */
function* shownPaths(r: ProcessResult, prefix: string, hidden: Hides["hidden"]): Generator<void, string> {
  const { full } = r, end = full.lastIndexOf("\0") + 1;
  if (end === 0 && failed(r)) return full;
  const paths = full.slice(0, end).split("\0").slice(0, -1);
  let out = "";
  for (const p of paths.slice(0, EVENT_FILES)) {
    yield;
    // A name that isn't UTF-8 comes with U+FFFD, so it isn't the file's.
    if (p.startsWith(prefix) && !p.includes("\ufffd") && !hidden(plain(p))) out += p + "\0";
  }
  return out + (paths.length > EVENT_FILES ? MORE : "");
}
/** Hidden results are dropped before they are counted: `truncated` would else tell that there are some. */
function* found(r: ProcessResult, max: number, hidden: Hides["hidden"]): Generator<void, Matches> {
  const matches: Match[] = [], { full } = r;
  for (let at = 0, next: number; at < full.length; at = next + 1) {
    next = full.indexOf("\n", at);
    if (next < 0) next = full.length;
    yield;
    if (full[at] !== "{") continue;
    let j: any;
    try { j = parse(full.slice(at, next)); }
    catch { continue; } // the cut-off end of output too long to keep
    if (j?.type !== "match" || hidden(plain(String(j.data.path?.text ?? "")))) continue;
    if (matches.length >= max) return { matches, truncated: true };
    const { path, line_number, lines } = j.data as { path?: Fields; line_number?: number | null; lines?: Fields };
    matches.push({ path: plain(String(path?.["text"] ?? "")), line: line_number ?? 0, text: clip(String(lines?.["text"] ?? "")) });
  }
  return { matches, truncated: r.fullTruncated };
}
function* listed(text: string, prefix: string, max: number, cut: boolean, hidden: Hides["hidden"]): Generator<void, Listing> {
  const files: string[] = [];
  for (let at = 0, n = 0, next: number; at < text.length; at = next + 1) {
    next = text.indexOf("\0", at);
    if (++n % STEP === 0) yield;
    if (!text.startsWith(prefix, at)) continue;
    yield;
    if (hidden(plain(text.slice(at, next)))) continue;
    if (files.length >= max) return { files, truncated: true };
    files.push(plain(text.slice(at, next)));
  }
  return { files, truncated: cut };
}
