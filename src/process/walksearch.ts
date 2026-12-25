// Search without `rg` (D-027): a walk of the folder and a pattern on every line. Like rg it skips hidden files and folders, binary files and links; unlike rg
// it doesn't read .gitignore. The pattern comes from the model and the files from anyone, and the host has one thread, so patterns take linear time
// (events/javapattern.ts) and the work pauses.
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync, type Dirent } from "node:fs";
import * as F from "../events/files.ts";
import { glob as globOf } from "../events/glob.ts";
import { JavaPattern, PatternError, Unsupported } from "../events/javapattern.ts";
import * as P from "../events/paths.ts";
import { inSlices, STEP } from "../events/slices.ts";
import type { DenyList } from "../security/denylist.ts";
import type { Workspace } from "../security/workspace.ts";
import { OperationException } from "./operationexception.ts";
import { clip, DEFAULT_MAX, display, inBuildFolder, type GrepOptions, type Listing, type ListOptions, type Match, type Matches,
  type Search } from "./search.ts";

export const MAX_FILE_BYTES = 10 << 20;
/** The most of a file's start that is looked at to tell whether it is binary. */
const HEAD = 8192;
/** The search's patterns are the model's, one at a time, so they may be longer than a tool file's. */
const MOST_STEPS = 10_000;

/** A glob as rg takes it: without a '/', it is the file's name, in any folder; a leading '!' excludes. */
export function matcher(glob: string | null): (rel: string) => boolean {
  if (glob === null) return () => true;
  const not = glob.startsWith("!"), g = not ? glob.slice(1) : glob, m = globOf(g), byName = !g.includes("/");
  return rel => m(byName ? rel.slice(rel.lastIndexOf("/") + 1) : rel) !== not;
}

interface Walked { readonly files: string[]; readonly unread: string[] }
interface Walk { readonly dir: string; readonly glob?: string | null; readonly givenInBuildFolder?: boolean; readonly without?: ReadonlySet<string> }

export class WalkSearch implements Search {
  readonly engine = "java";
  readonly #ws: Workspace;
  readonly #deny: DenyList;
  readonly #mounts: () => readonly string[];
  constructor(ws: Workspace, deny: DenyList, mounts: () => readonly string[] = () => []) { [this.#ws, this.#deny, this.#mounts] = [ws, deny, mounts]; }

  /** The folder the deny list's paths count from in a search of `dir`: the workspace, or the mount that holds it, whichever folder in it is searched. */
  #denyRoot(dir: string): string { return P.startsWith(dir, this.#ws.root) ? this.#ws.root : this.#mounts().find(m => P.startsWith(dir, m)) ?? dir; }

  *#walk({ dir, glob = null, givenInBuildFolder = false, without = new Set() }: Walk): Generator<void, Walked> {
    const matches = matcher(glob), base = P.startsWith(dir, this.#ws.root) ? this.#ws.root : dir, denyRoot = this.#denyRoot(dir), files: string[] = [],
      unread: string[] = [];
    // The deny list leaves nothing out below a real build folder, as no child is kept from it.
    const open = givenInBuildFolder && inBuildFolder(this.#ws, this.#deny, dir), denied = (p: string): boolean => !open
      && this.#deny.denied(P.relativize(denyRoot, p));
    const file = (p: string, name: string): void => { if (!name.startsWith(".") && !denied(p) && matches(P.relativize(base, p))) files.push(p); };
    if (!F.isRealDirectory(dir)) {
      if (F.isFile(dir) && !F.isLink(dir)) file(dir, P.fileName(dir) ?? "");
      return { files, unread };
    }
    const folders = [dir];
    for (let at = folders.pop(), n = 0; at !== undefined; at = folders.pop()) {
      let entries: Dirent[];
      yield;
      try { entries = readdirSync(at, { withFileTypes: true }); }
      catch { unread.push(at); continue; }
      for (const e of entries) {
        if (++n % STEP === 0) yield;
        const p = P.resolve(at, e.name);
        if (e.isFile()) file(p, e.name);
        else if (e.isDirectory() && !e.name.startsWith(".") && !without.has(e.name) && !denied(p)) folders.push(p);
      }
    }
    return { files: yield* sorted(files), unread: yield* sorted(unread) };
  }

  async listFiles(dir: string, { max = DEFAULT_MAX, ...o }: ListOptions = {}): Promise<Listing> {
    const { files } = await inSlices(this.#walk({ dir, ...o }));
    return { files: files.slice(0, max).map(f => display(this.#ws, f)), truncated: files.length > max };
  }
  async grep(pattern: string, at: string, { ignoreCase = false, max = DEFAULT_MAX, ...o }: GrepOptions = {}): Promise<Matches> {
    const file = F.isFile(at);
    if (!file) matcher(o.glob ?? null); // a wrong glob is told before a wrong pattern
    const p = compiled(pattern, ignoreCase);
    return this.#grep(p, file ? { files: [at], unread: [] } : await inSlices(this.#walk({ dir: at, ...o })), max);
  }
  async grepOutside(pattern: string, folders: Iterable<string>, max = DEFAULT_MAX): Promise<Matches> {
    const p = compiled(pattern, false);
    return this.#grep(p, await inSlices(this.#walk({ dir: this.#ws.root, without: new Set(folders) })), max);
  }

  async #grep(p: JavaPattern, { files, unread }: Walked, max: number): Promise<Matches> {
    const matches: Match[] = [], unsearched = unread.map(d => display(this.#ws, d)), result = (truncated: boolean): Matches =>
      ({ matches, truncated, ...unsearched.length > 0 ? { unsearched } : {} });
    for (const f of files) {
      const path = display(this.#ws, f);
      let text: string | null;
      // Unreadable files are left out, as rg does with --no-messages.
      try { text = textOf(f); }
      catch { unsearched.push(path); continue; }
      if (text !== null && await inSlices(inFile(p, text, path, matches, max))) return result(true);
    }
    return result(false);
  }
}

function compiled(pattern: string, ignoreCase: boolean): JavaPattern {
  try { return new JavaPattern(pattern, { ignoreCase, most: MOST_STEPS }); }
  catch (e) {
    if (e instanceof PatternError) throw new OperationException("bad pattern: " + e.message);
    if (e instanceof Unsupported) throw new OperationException(`bad pattern: it uses ${e.message}, which the search doesn't take where rg isn't installed; write it another way`);
    throw e;
  }
}
/** By the bytes of the paths, as Java compares them, which is the order of their code points. */
function* sorted(paths: readonly string[]): Generator<void, string[]> {
  let runs: { p: string; key: Buffer }[][] = [];
  for (let i = 0; i < paths.length; i += STEP) {
    runs.push(paths.slice(i, i + STEP).map(p => ({ p, key: Buffer.from(p) })).sort((a, b) => Buffer.compare(a.key, b.key)));
    yield;
  }
  for (; runs.length > 1; ) {
    const next: typeof runs = [];
    for (let i = 0; i < runs.length; i += 2) {
      const a = runs[i]!, b = runs[i + 1] ?? [], both: typeof a = [];
      for (let x = 0, y = 0; x < a.length || y < b.length; ) {
        both.push(y >= b.length || x < a.length && Buffer.compare(a[x]!.key, b[y]!.key) <= 0 ? a[x++]! : b[y++]!);
        if (both.length % STEP === 0) yield;
      }
      next.push(both);
    }
    runs = next;
  }
  return (runs[0] ?? []).map(x => x.p);
}

/** Adds the lines that match; whether there were more than `max`. */
function* inFile(p: JavaPattern, text: string, path: string, matches: Match[], max: number): Generator<void, boolean> {
  // Most files hold no match of a plain text.
  if (p.literal !== null && !text.includes(p.literal)) return false;
  for (let at = 0, line = 1, nl = -1, cr = -1; at < text.length; line++) {
    if (nl < at) nl = indexOr(text, "\n", at);
    if (cr < at) cr = indexOr(text, "\r", at);
    const end = Math.min(nl, cr), s = text.slice(at, end);
    if (line % STEP === 0) yield;
    if (yield* p.finding(s)) {
      if (matches.length >= max) return true;
      matches.push({ path, line, text: clip(s) });
    }
    at = end + (end === cr && nl === cr + 1 ? 2 : 1);
  }
  return false;
}
const indexOr = (text: string, c: string, from: number): number => { const i = text.indexOf(c, from); return i < 0 ? text.length : i; };

/** A file's text, null when it is binary. Throws when it can't be read, isn't a plain file or is too large. */
function textOf(path: string): string | null {
  // Not a link put there since the walk, and no wait for a pipe's other end.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("not a file");
    const head = readUpTo(fd, 0, HEAD), wide = utf16(head);
    if (wide === null && head.includes(0)) return null;
    if (st.size > MAX_FILE_BYTES) throw new Error("too large");
    const bytes = head.length < HEAD ? head : Buffer.concat([head, readUpTo(fd, HEAD, MAX_FILE_BYTES - HEAD)]);
    if (wide !== null) return new TextDecoder(wide).decode(bytes);
    // rg searches a file that isn't UTF-8 too.
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { return bytes.toString("latin1"); }
  } finally { closeSync(fd); }
}
function readUpTo(fd: number, at: number, most: number): Buffer {
  const b = Buffer.allocUnsafe(Math.min(most, Math.max(0, fstatSync(fd).size - at)));
  let n = 0;
  for (let got = 1; got > 0 && n < b.length; n += got) got = readSync(fd, b, n, b.length - n, at + n);
  return b.subarray(0, n);
}
/** Told by its byte order mark. */
const utf16 = (b: Buffer): "utf-16le" | "utf-16be" | null => b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : null;
