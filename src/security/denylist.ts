// Globs for files the agent may never read or write (D-041). A glob without '/' matches the file or folder name at any
// depth; a glob with '/' matches the path relative to the workspace or mount; a folder glob x/** also matches the folder x
// itself, at any depth. What names a folder counts for everything in it, and vault/, /vault, ./vault and **/vault are read
// as in .gitignore (D-255), except in a list made by `only`. A name is denied when the glob as written or in Unicode NFC
// matches the name as given or in NFC, so it matches whatever its normalization (spec 216). On macOS matching ignores
// case, as its file system does; on Linux it keeps case.
import { readdirSync } from "node:fs";
import * as F from "../events/files.ts";
import { anything, canonical, GlobError, type Part, parts, Pattern, slash } from "../events/glob.ts";
import * as P from "../events/paths.ts";
import * as Spelling from "./spelling.ts";

/** Whether a workspace-relative path is a real build folder. */
export type BuildFolder = (prefix: string) => boolean;

/** Spec 206: *.bodies.jsonl, the model body log, for a workspace that holds ~/.jharness (the home folder). */
export const BUILT_IN: readonly string[] =
  [".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ecdsa*", "id_ed25519*", ".git/**", "*.bodies.jsonl"];
/**
 * Spec 213 (D-249): build and dependency folders, by exact name, whose contents the deny list leaves alone inside the
 * workspace: builds and package managers delete and recreate them.
 */
export const BUILD_FOLDERS: readonly string[] = ["node_modules", "target"];
/** Spec 216: whether matching ignores case on this system: on macOS, whose file system does. */
export const IGNORE_CASE = process.platform === "darwin";

/**
 * How a list reads its globs. "denied": one with '/' that names a folder counts for everything in it, and the marks are read
 * as in .gitignore. "as-written", for what may be read back: each matches only what it says, since more would show more.
 */
type Reading = "denied" | "as-written";
interface Options { builtIn?: boolean; ignoreCase?: boolean; reading?: Reading }

/**
 * The one meaning of a deny glob, whatever marks it is written with: `name`, at every level or from the top of the workspace
 * or mount only, with everything in it. A leading / or ./ says from the top, a leading double star and / every level. Without a mark a
 * glob with no '/' counts at every level, one with a '/' from the top, and a folder glob x/** at every level. A trailing /
 * or /** changes nothing else; a file of that name is denied too, so the answer doesn't depend on what is on disk.
 */
interface Meaning {
  /** The glob without those marks; empty when it names nothing (/, ./, .). */
  readonly name: string;
  readonly everyLevel: boolean;
  /** Whether it was written with one that rg would read otherwise. */
  readonly marked: boolean;
  /** Whether it was written with a mark that says from the top, and none that says every level. */
  readonly anchored: boolean;
}
function meaningOf(written: string): Meaning {
  // "\/" is a '/' like any other; every other escape stays.
  let g = P.withoutSlashes(written.replace(/\\([^])/g, (all, next: string) => next === "/" ? "/" : all));
  let top = false, every = false;
  for (;;) {
    if (g.startsWith("**/")) { g = g.slice(3); every = true; }
    else if (g.startsWith("/") || g.startsWith("./")) { g = g.slice(g.indexOf("/") + 1); top = true; }
    else break;
  }
  const marked = g !== written, folder = g.endsWith("/**");
  if (folder) g = g.slice(0, -3);
  return { name: g === "." ? "" : g, everyLevel: every || !top && (folder || !g.includes("/")), marked, anchored: top && !every };
}
/** The meaning for another name, as a glob. */
const withName = (m: Meaning, name: string): string => (m.everyLevel ? "**/" : "/") + name;
/** Whether the meaning holds all that `written` matches as written: it is the plain name, or the name at every level. */
const says = (m: Meaning, written: string): boolean => written === m.name || m.everyLevel && written === "**/" + m.name;

const nfc = (s: string): string => s.normalize("NFC");
/** Case folded fully, as APFS compares names, without the characters HFS+ ignores in one. */
const fold = (s: string): string => Spelling.fold(Spelling.withoutIgnored(s));
/** As Java compares: the Turkish İ and ı are an i too, which Unicode's simple folding leaves out. */
const plainI = (s: string): string => s.replace(/[\u0130\u0131]/g, "i");
const any = (patterns: readonly Pattern[], forms: readonly string[]): boolean => patterns.some(m => forms.some(f => m.matches(f)));
/** In any folder, and with everything in it. */
const BELOW: Part = { either: [[anything, slash], []] }, CONTENTS: Part = { either: [[slash, anything], []] };

/** A glob without its last parts that hold no character of a name: only stars, and dots between stars. */
function withoutAnyNames(glob: string): string {
  let g = glob;
  while (/^$|^\*$|^\*[*.]*\*$/.test(g.slice(g.lastIndexOf("/") + 1)) && g !== "") g = g.slice(0, Math.max(g.lastIndexOf("/"), 0));
  return g;
}
/** The most choices in braces that are asked one by one, and the most characters they may have together. */
const MAX_CHOICES = 1000, MAX_CHOICE_CHARS = 50_000;
/**
 * A valid glob without its braces: one for each choice. Null when there are more than MAX_CHOICES, or they are too long: each group
 * multiplies them, and a project's list is read before the user trusts the project.
 */
function alternatives(glob: string): string[] | null {
  let out = [""], before: string[] | null = null, done: string[] = [];
  for (let i = 0, end: number; i < glob.length; i = end) {
    const c = glob[i];
    end = c === "\\" ? i + 2 : c === "[" ? glob.indexOf("]", i) + 1 : i + 1;
    if (c === "{") before = out;
    else if (before && c === ",") {
      done = [...done, ...out];
      if (done.length > MAX_CHOICES) return null;
      out = before;
    } else if (before && c === "}") {
      out = [...done, ...out];
      [done, before] = [[], null];
    } else {
      // None is longer than what was read of the glob.
      if ((done.length + out.length) * end > MAX_CHOICE_CHARS) return null;
      const part = glob.slice(i, end);
      out = out.map(o => o + part);
    }
  }
  return out;
}
/** One glob asked about the entries of a folder. */
interface ForEntries {
  /** By itself. */
  readonly glob: DenyList;
  readonly anchored: boolean;
  /** By folder, what of it doesn't name the folder as a whole; null when that is all of it. Worked out only when an entry needs it. */
  readonly within: Map<string, DenyList | null>;
}

export class DenyList {
  /** The globs as written. */
  readonly globs: readonly string[];
  readonly #ignoreCase: boolean;
  readonly #reading: Reading;
  readonly #byName: Pattern[] = [];
  /** The globs with '/' as written, but for those that #named says too. */
  readonly #byPath: Pattern[] = [];
  /** What the globs' meanings name, matched against the whole path. */
  readonly #named: Pattern[] = [];
  /** The same, matching also everything in it: one match for a path and all its folders, none by itself. */
  readonly #namedWithContents: Pattern[] = [];
  readonly #forEntries = new Map<string, ForEntries>();
  /** The globs with '/' as written, matching also everything in what they match: for all folders above a path in one match. */
  #byPathWithContents: readonly Pattern[] | null = null;
  readonly #asWritten: (readonly Part[])[] = [];

  constructor(extra: readonly string[], { builtIn = true, ignoreCase = IGNORE_CASE, reading = "denied" }: Options = {}) {
    this.#ignoreCase = ignoreCase;
    this.#reading = reading;
    this.globs = [...(builtIn ? BUILT_IN : []), ...extra];
    for (const written of this.globs) {
      // The glob as written and in NFC, when that differs; a name matching either form is denied.
      for (const g of new Set([written, nfc(written)].map(g => ignoreCase ? plainI(g) : g))) this.#compile(g);
      if (!ignoreCase) continue;
      // Also folded, as the names are, since APFS folds case fully (ß is ss). The fold keeps the glob syntax characters; a
      // class range it puts out of order is left to the forms above.
      for (const g of new Set([fold(written), fold(nfc(written))])) {
        try { this.#compile(g); }
        catch (e) { if (!(e instanceof GlobError)) throw e; }
      }
    }
  }
  /**
   * These globs alone, without the built-in ones, each matching only what it says as written: for what a tool may read
   * back, where the wider reading of a deny list would show more than the globs name.
   */
  static only(globs: readonly string[]): DenyList { return new DenyList(globs, { builtIn: false, reading: "as-written" }); }

  /**
   * One list for each glob: as this list reads it, and as written. For asking whether some glob by itself denies an entry
   * and not a folder above it.
   */
  each(): DenyList[] {
    const one = { builtIn: false, ignoreCase: this.#ignoreCase };
    return this.globs.flatMap(g => [new DenyList([g], { ...one, reading: this.#reading }), new DenyList([g], { ...one, reading: "as-written" })]);
  }

  #compile(g: string): void {
    const pattern = (ps: readonly Part[]): Pattern => new Pattern(ps, this.#ignoreCase), re = (x: string): Pattern => pattern(parts(x));
    const m = re(g), meaning = meaningOf(g), read = this.#reading === "denied" && meaning.name !== "";
    // A folder glob also applies below nested folders, e.g. sub/.git/config. All are made before one is added: a glob that fails
    // here adds nothing.
    const also = g.endsWith("/**") ? [g.slice(0, -3), "**/" + g, "**/" + g.slice(0, -3)] : [], more = also.map(re);
    if (!g.includes("/")) this.#byName.push(m);
    else if (!read || !says(meaning, g)) {
      this.#byPath.push(m, ...more);
      this.#asWritten.push(...[g, ...also].map(parts));
    }
    if (!read) return;
    // What it means, on top of what it matches as written; the contents of what it names go with it.
    if (meaning.everyLevel && !meaning.name.includes("/")) {
      this.#byName.push(re(meaning.name));
      // A "**" inside a name crosses folders ("a**b" is a/x/b too), so one name at a time doesn't find it all.
      if (!meaning.name.includes("**")) return;
    }
    const named = [...meaning.everyLevel ? [BELOW] : [], ...parts(meaning.name)];
    this.#named.push(pattern(named));
    this.#namedWithContents.push(pattern([...named, CONTENTS]));
  }

  /**
   * Whether some glob names `path`, an entry of `folder`, and not only the folder as a whole. It counts by the path in the folder,
   * unless it is anchored at the workspace's top (/release); and, when `inWorkspace`, by the path from the workspace's top. By that
   * path a glob names the folder as a whole when what follows the folder, or one above it, holds no character of a name
   * (.jharness/skills/*). Each alternative in braces is asked by itself; a glob with too many of them counts as one for the entries.
   *
   * @param folder a folder's path from the workspace's top
   */
  *namesEntry(folder: string, path: string, inWorkspace: boolean): Generator<void, boolean> {
    const full = folder + "/" + path;
    if (!this.denied(path) && !(inWorkspace && this.denied(full))) return false;
    for (const written of this.globs) {
      yield;
      let one = this.#forEntries.get(written);
      if (one === undefined) this.#forEntries.set(written, one = { glob: this.#alone([written]), anchored: meaningOf(written).anchored, within: new Map() });
      if (!one.anchored && one.glob.denied(path)) return true;
      if (!inWorkspace || !one.glob.denied(full)) continue;
      let within = one.within.get(folder);
      if (within === undefined) one.within.set(folder, within = yield* this.#within(folder, written));
      if (within === null || within.denied(full)) return true;
    }
    return false;
  }
  #alone(globs: readonly string[]): DenyList { return new DenyList(globs, { builtIn: false, ignoreCase: this.#ignoreCase, reading: this.#reading }); }
  *#within(folder: string, written: string): Generator<void, DenyList | null> {
    const m = meaningOf(written), choices = alternatives(m.name), names: string[] = [];
    if (choices === null) return null;
    for (const name of choices) {
      yield;
      const top = withoutAnyNames(name);
      if (top !== "" && !this.#alone([withName(m, top)]).denied(folder)) names.push(withName(m, name));
    }
    return this.#alone(names);
  }

  /**
   * The globs for rg's -g, meaning what this list makes of them: rg would take ./vault literally and vault/ for a folder
   * only. One that names nothing is left out. rg still takes an x/** without other marks from the top only, where this list
   * matches it at every level; in a mounted folder (`inMount`), which rg searches from the workspace, it is written so that rg
   * finds it.
   */
  ripgrepGlobs(inMount = false): string[] {
    return this.globs.flatMap(written => {
      const m = meaningOf(written);
      if (m.name === "") return [];
      return [!m.marked && !(inMount && m.everyLevel && written.includes("/")) ? written : m.name === "**" ? m.name : withName(m, m.name)];
    });
  }

  /**
   * The forms of a name or path that every pattern is matched against: as given and in NFC, as each glob is compiled as
   * written and in NFC. Both count, as NFC lengthens some characters (U+0958 becomes two), so a '?' or a class written with
   * one still matches the name as written. When case is ignored, the folded forms of both count too. No form joins anything
   * across a '/', so a path's forms hold those of each name in it.
   */
  #forms(name: string): string[] {
    const n = nfc(name);
    return [...new Set(this.#ignoreCase ? [name, n, fold(name), fold(n)].map(f => canonical(plainI(f))) : [name, n])];
  }

  /**
   * Spec 177: for a walk that stops at denied folders, whether this entry is denied, given that its parent folders aren't:
   * its whole path against the path globs, and only its own name against the name globs.
   */
  deniedEntry(relative: string): boolean {
    const path = P.of(relative), name = P.fileName(path);
    if (name === null) return false;
    const forms = this.#forms(path);
    return this.#deniedOnWindows(relative) || any(this.#byName, this.#forms(name)) || any(this.#byPath, forms) || any(this.#named, forms);
  }

  /**
   * Whether the name is denied with its '\\' read as '/'. An archive made on Windows and unpacked here can leave a file named
   * secrets\\prod.key, which a rule for secrets/** has to cover. Only a deny list reads more into a name than it says. One that starts
   * so is still a path in the folder, not one from the disk's top.
   */
  #deniedOnWindows(relative: string): boolean {
    return this.#reading === "denied" && relative.includes("\\") && this.denied(asPath(relative));
  }

  /** @param relative path relative to the workspace or mount root, '/'-separated */
  denied(relative: string): boolean {
    if (relative === "" || relative === ".") return false;
    // Not a path any file system holds: denied rather than matched.
    if (relative.includes("\0") || !relative.isWellFormed()) return true;
    if (this.#deniedOnWindows(relative)) return true;
    const p = P.of(relative), forms = this.#forms(p);
    // An absolute path has no folders from the workspace's top, so only its whole form counts.
    return any(this.#byPath, forms) || any(P.isAbsolute(p) ? this.#named : this.#namedWithContents, forms)
      || forms.some(f => any(this.#byName, P.names(f)));
  }

  /**
   * Spec 213 (D-249): as `denied` for a workspace path, except below a build folder. When a folder named exactly
   * node_modules or target lies above the entry, and `buildFolder` says that path is a real folder of that name, the entry
   * is denied only when that folder, or a folder above it, is. The first folder that is one counts. A path with '.', '..' or
   * an empty part in it gets no exemption. `buildFolder` is asked only when the answer can change.
   */
  deniedInWorkspace(relative: string, buildFolder: BuildFolder): boolean {
    if (relative === "" || relative === ".") return false;
    const parts = relative.split("/"), plain = this.denied(relative);
    if (parts.some(odd)) return plain;
    // A deny list denies whatever a denied folder holds, so there the folders need no second look.
    if (!plain && (this.#reading === "denied" || !this.#folderAboveDenied(parts, parts.length - 1))) return false;
    const at = buildFolderAt(parts, parts.length - 1, buildFolder);
    return at < 0 ? plain : this.#folderAboveDenied(parts, at + 1);
  }

  /**
   * Whether a workspace path is a build folder or lies in one that the deny list leaves alone: as `deniedInWorkspace`, the
   * first component named so, the path itself included, that `buildFolder` confirms, with no folder from the top down to it
   * denied. A path with '.', '..' or an empty part is in none.
   */
  inBuildFolder(relative: string, buildFolder: BuildFolder): boolean {
    if (relative === "" || relative === ".") return false;
    const parts = relative.split("/");
    if (parts.some(odd)) return false;
    const at = buildFolderAt(parts, parts.length, buildFolder);
    return at >= 0 && !this.#folderAboveDenied(parts, at + 1);
  }

  /**
   * Whether one of the first `end` folders, each with the ones above it, is denied. Not asked one after the other, as a path may have
   * thousands: the last one is matched once, by the globs that also match everything in what they match.
   */
  #folderAboveDenied(parts: readonly string[], end: number): boolean {
    const last = parts.slice(0, end).join("/");
    if (last === "") return false;
    if (last.includes("\0") || !last.isWellFormed()) return true;
    this.#byPathWithContents ??= this.#asWritten.map(ps => new Pattern([...ps, CONTENTS], this.#ignoreCase));
    return [last, ...this.#reading === "denied" && last.includes("\\") && asPath(last) !== "" ? [P.of(asPath(last))] : []].some(p => {
      const forms = this.#forms(p);
      return any(this.#byPathWithContents!, forms) || any(this.#namedWithContents, forms) || forms.some(f => any(this.#byName, P.names(f)));
    });
  }
}

/** A name with '\\' in it as the path that it was on Windows. */
const asPath = (relative: string): string => relative.replaceAll("\\", "/").replace(/^\/+/, "");
const odd = (part: string): boolean => part === "" || part === "." || part === "..";
/** The index of the first of the first `end` parts named as a build folder that `buildFolder` confirms, or -1. */
const buildFolderAt = (parts: readonly string[], end: number, buildFolder: BuildFolder): number =>
  parts.findIndex((n, i) => i < end && BUILD_FOLDERS.includes(n) && buildFolder(parts.slice(0, i + 1).join("/")));

/**
 * Spec 213 (D-249): whether the workspace-relative `prefix` is a build folder as the OS sandbox's walk sees one: a real
 * folder, through no link from the workspace's root (a real path), whose name in its parent folder is exactly the last name
 * of `prefix`. A folder spelled in another case, on a file system that ignores case, is not one.
 */
export function isBuildFolder(root: string, prefix: string): boolean {
  let d: string;
  try { d = P.normalize(P.resolve(root, prefix)); }
  catch { return false; }
  if (d === root || !P.startsWith(d, root)) return false;
  // No link on the way from the workspace's root: the walk follows none.
  let cur = root;
  for (const part of P.names(P.relativize(root, d))) {
    cur = P.resolve(cur, part);
    if (F.isLink(cur) || !F.isThere(cur)) return false;
  }
  if (!F.isRealDirectory(d)) return false;
  // On a file system that ignores case, another spelling is found too; the folder's own listing tells them apart.
  try { return readdirSync(P.parent(d)!).includes(P.fileName(d)!); }
  catch { return false; }
}
