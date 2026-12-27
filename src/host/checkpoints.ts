// Per-turn file checkpoints (D-044): the content of each file before the agent first changes it in a turn, and the hash of what the
// agent left, under ~/.jharness/checkpoints/<project-hash>/<session-id>/<turn>/.
//
// Calls run one after another, as the original's did under a lock, and pause between pieces of work, so an undo of many or large
// files leaves the prompt live.
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import type { EventBus, Origin } from "../events/bus.ts";
import { reason } from "../events/files.ts";
import { type Fields, write } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import * as P from "../events/paths.ts";
import { decode } from "../events/readtext.ts";
import { type Attributes, code, Folder, lookAt, OpenFile } from "../events/safefs.ts";
import { projectFolder } from "../events/sessionlog.ts";
import { inSlices } from "../events/slices.ts";
import { PathError } from "../security/workspace.ts";
import { leniently } from "./charsets.ts";
import { unifying } from "./diffs.ts";
import * as Plain from "./plainfiles.ts";

/** The largest file that is saved. */
export const MAX_BYTES = 10 << 20;

/** One file in one turn's checkpoint. */
interface Entry {
  /** The name the user and the model see; for a file on the deny list (spec 213) its folder and a number, never its own name. */
  readonly display: string;
  readonly path: string;
  readonly existed: boolean;
  /** The name of the copy, or null when there is none. */
  readonly blob: string | null;
  /** The hash of what the agent left (or its `stamp`), "absent" or NOT_PLAIN; null while its change hasn't ended. */
  readonly after: string | null;
  readonly tooLarge: boolean;
  /** On the deny list: named as `display` only, its text never shown in a diff. */
  readonly hidden: boolean;
  /** Spec 227: the file's permission bits when it was saved; null when it didn't exist or was too large. */
  readonly permissions: number | null;
  /** The bits the agent left; null when it left no file. */
  readonly afterPermissions: number | null;
  /** Someone else changed the file between two of the agent's changes in this turn, so what the agent left holds text that no copy has. */
  readonly mixed: boolean;
}
const ABSENT = "absent", NOT_PLAIN = "not a plain file";

/**
 * A file /undo can't restore until the user acts, since running it again gives the same result. `at` is the thing in the way, as the
 * user sees it: the file itself, or a folder on its way that is a link or a file now.
 */
export interface Blocked { readonly file: string; readonly kind: "setid" | "folder" | "link" | "file" | "other"; readonly at: string }
/** What the user must do first, `name` formatting each path. */
export function todo({ kind, at }: Blocked, name: (path: string) => string): string {
  if (kind === "setid") return `clear its setuid or setgid bit (chmod u-s,g-s ${name(at)})`;
  return kind === "other" ? `move away what is now at ${name(at)} (it isn't a plain file)` : `move away the ${kind} now at ${name(at)}`;
}

/** The outcome of `restore`. */
export interface Restore {
  readonly done: boolean;
  readonly restored: readonly string[];
  readonly conflicts: readonly string[];
  readonly notRestorable: readonly string[];
  readonly gitOps: readonly string[];
  readonly turns: readonly number[];
  /** Say, one sentence each, why a file wasn't restored or what to know about one that was. */
  readonly notes: readonly string[];
  /** Files not restored this time; the undone turns are then kept exactly as they were (`done` false). */
  readonly again: readonly string[];
  /** The files, of `again` or `conflicts`, that even a forced rerun can't restore until the user acts. */
  readonly blocked: readonly Blocked[];
}
/** An outcome with nothing in it but what is given. */
export const outcome = (r: Partial<Restore> = {}): Restore =>
  ({ done: true, restored: [], conflicts: [], notRestorable: [], gitOps: [], turns: [], notes: [], again: [], blocked: [], ...r });
/** The message for the terminal, where --force can be added. */
export const message = (r: Restore): string => messageFor(r, false);
/** The message for the browser, whose undo never forces. */
export const browserMessage = (r: Restore): string => messageFor(r, true);

function messageFor(r: Restore, browser: boolean): string {
  if (r.turns.length === 0) return "Nothing to undo.";
  const blocked = r.blocked.map(b => `${b.file}: ${todo(b, n => n)}`).join("; "), stuck = r.blocked.length > 0;
  if (!r.done && r.again.length === 0) {
    const changed = `Not undone: these files changed since the agent wrote them: ${r.conflicts.join(", ")}.`;
    if (stuck && r.blocked.length === r.conflicts.length) return `${changed} Even --force can't restore them until you act: ${blocked}.`;
    const how = browser ? "Resolve them, or run the same command with --force in the terminal to restore them anyway" : "Use --force to restore them anyway";
    return `${changed} ${how}${stuck ? "; even --force can't restore " + blocked : ""}.`;
  }
  const waiting = new Set(r.blocked.map(b => b.file)), rerun = r.again.filter(f => !waiting.has(f)).join(", ");
  const finish = (stuck ? "once you have done that, " : "") + "run the same command again to finish.";
  const untilYouAct = stuck ? ` Not restored until you act: ${blocked}.` : "", notes = r.notes.map(n => " " + n).join("");
  if (!r.done && r.restored.length === 0)
    return `Not undone: nothing was restored${rerun === "" ? "" : ` (${rerun})`}, and the turns are kept as they were.${notes}${untilYouAct} ${finish[0]!.toUpperCase()}${finish.slice(1)}`;
  return (r.done ? `Undid turn${r.turns.length === 1 ? "" : "s"} ${r.turns.join(", ")}. ` : "")
    + (r.restored.length === 0 ? "No files to restore." : `Restored ${r.restored.join(", ")}.`)
    + (rerun === "" ? "" : ` Not restored this time: ${rerun}.`)
    + untilYouAct
    + (r.again.length === 0 ? "" : ` The undone turns are kept as they were; ${finish}`)
    + (r.notRestorable.length === 0 ? "" : ` Not restorable: ${r.notRestorable.join(", ")}.`)
    + notes
    + (r.gitOps.length === 0 ? "" : ` Git state was not undone (the undone turns ran git ${r.gitOps.join(", ")}).`);
}

export const rootFor = (home: string, workspace: string, session: string): string => join(home, ".jharness", "checkpoints", projectFolder(workspace), session);

/** What `prune` removed. */
export interface Pruned { sessions: number; bytes: number }
/**
 * Removes this project's checkpoints of other sessions untouched for `days` days (spec 057): their newest file is older than that.
 * 0 keeps them for ever. A folder that can't be read or removed is left as it is.
 */
export const prune = (home: string, workspace: string, current: string, days: number, now = Date.now(), signal?: AbortSignal): Promise<Pruned> =>
  inSlices(pruning(home, workspace, current, days, now), signal);
function* pruning(home: string, workspace: string, current: string, days: number, now: number): Generator<void, Pruned> {
  const project = dirname(rootFor(home, workspace, current)), removed = { sessions: 0, bytes: 0 };
  if (days <= 0) return removed;
  const cutoff = BigInt(now - days * 86_400_000) * 1_000_000n, old: { path: string; size: number }[] = [];
  try {
    if (!fs.lstatSync(project).isDirectory()) return removed;
    for (const name of fs.readdirSync(project)) {
      const path = join(project, name);
      if (name === current || !look(path)?.isFolder) continue;
      const tree = yield* measure(path);
      if (tree !== null && tree.newest < cutoff) old.push({ path, size: tree.size });
    }
  } catch { return removed; }
  for (const { path, size } of old) {
    if (!(yield* Folder.deletingTree(path))) continue; // left for the next start
    removed.sessions++;
    removed.bytes += size;
  }
  return removed;
}
/** The newest modification time (in nanoseconds) in a folder tree, the folder itself included, and the size of its files; null when it can't be read. */
function* measure(path: string): Generator<void, { newest: bigint; size: number } | null> {
  let newest = 0n, size = 0;
  try {
    for (const all = [path]; all.length > 0;) {
      const at = all.pop()!, s = fs.lstatSync(at, { bigint: true });
      if (s.mtimeNs > newest) newest = s.mtimeNs;
      if (s.isFile()) size += Number(s.size);
      if (s.isDirectory()) for (const n of fs.readdirSync(at)) all.push(join(at, n));
      yield;
    }
  } catch { return null; }
  return { newest, size };
}

/** How much of a file is hashed between two pauses. */
const HASH_BYTES = 256 * 1024;
/** The hash of a file's first `size` bytes, or of all when it has become shorter; what is added meanwhile isn't read. */
function* hash(f: OpenFile, size: number): Generator<void, string> {
  const h = new Bun.CryptoHasher("sha256");
  for (let at = 0; at < size; at += HASH_BYTES) {
    h.update(f.read(at, Math.min(HASH_BYTES, size - at)));
    yield;
  }
  return h.digest("hex");
}
/** The largest file that is hashed, a fraction of a second's work, as every other call waits meanwhile. */
const MAX_HASHED = 64 << 20;
/**
 * What stands for the hash of a larger file: which file it is, its size, and when it was last changed in any way, which no program can
 * set back. So a file that anyone touched counts as changed, whatever it holds now, and is never replaced without being named.
 */
function stamp(f: OpenFile): string {
  const s = fs.fstatSync(f.fd, { bigint: true });
  return `too large to hash: ${s.dev}:${s.ino} ${s.size} ${s.ctimeNs}`;
}
/** What has the path, a link not followed; null when nothing has it or it can't be read. */
function look(path: string): Attributes | null {
  try { return lookAt(path); }
  catch { return null; }
}
/** A plain file's permission bits; null when there is none. */
function permissionsOf(path: string): number | null {
  const a = look(path);
  return a?.isFile ? a.permissions : null;
}
/**
 * What the disk says of a file without reading it: another one, or the same with another text or other permission bits, has another stamp. Null when it can't be
 * looked at, which counts as changed.
 */
export function stampOf(path: string): string | null {
  try {
    const s = fs.lstatSync(path, { bigint: true });
    return `${s.dev}:${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs} ${s.mode}`;
  } catch (e) { return code(e) === "ENOENT" ? ABSENT : null; }
}
/** The state of a file that changed before its hash was taken: no file's state equals it. */
const CHANGED_SINCE = "changed since";
/** A file git changed whose hash is still to be taken. */
interface Unread {
  readonly turn: number;
  readonly file: string;
  /** Its `stampOf` when git had ended. */
  readonly stamp: string | null;
  /** Whether the change's own copy is the first of the turn. */
  readonly first: boolean;
}
const refused = (e: unknown): e is Error => e instanceof Plain.NotPlain || e instanceof PathError;

/**
 * Spec 227: the permission bits a restored file gets, from its entries in the undone turns, newest first. Each turn's own change of
 * the bits is taken back; bits set since by someone else stay, as the guide says of an edited file. A file the agent deleted gets back
 * the bits it had, whatever has its name now, so a private file comes back private.
 */
const wantedPermissions = (newestFirst: readonly Entry[], now: number | null): number | null =>
  newestFirst.reduce((p, e) => e.afterPermissions === null || e.afterPermissions === p ? e.permissions : p, now);

export class Checkpoints {
  readonly #lock = new Mutex();
  /** turn -> path -> entry, in the order files were first changed. */
  readonly #turns = new Map<number, Map<string, Entry>>();
  readonly #git = new Map<number, Set<string>>();
  /** turn -> the git operations that may have changed files no copy was made of. */
  readonly #gitFiles = new Map<number, Set<string>>();
  /** In the order they were saved. */
  readonly #unread: Unread[] = [];
  #blobs = 0;
  /** Numbers the deny-listed files saved, so each masked name is its own. */
  #masked = 0;

  /** @param workspace the workspace the files are in: every read and write of them goes from here, without following a link */
  constructor(private readonly root: string, private readonly workspace: string, private readonly bus: EventBus, private readonly origin: () => Origin) {}

  /** Everything that looks at the entries goes through here, so that what git left is read before. */
  #run<T>(work: () => Generator<void, T>, signal?: AbortSignal): Promise<T> { return this.#lock.run(() => inSlices(this.#read(work), signal)); }
  *#read<T>(work: () => Generator<void, T>): Generator<void, T> {
    yield* this.#readRest();
    return yield* work();
  }

  /**
   * Saves the file's current content the first time it is changed in this turn. Returns whether this call saved it (false when the
   * turn already had it). A `hidden` file (on the deny list, spec 213: one a deleted build folder held) is saved and restored like any
   * other, but its events, /undo's messages and /diff name only its folder and a number, and no diff shows its text.
   */
  beforeChange(turn: number, file: string, display: string, hidden = false): Promise<boolean> { return this.#run(() => this.#before(turn, file, display, hidden)); }
  *#before(turn: number, file: string, display: string, hidden: boolean): Generator<void, boolean> {
    let t = this.#turns.get(turn);
    if (t === undefined) this.#turns.set(turn, t = new Map());
    const had = t.get(file);
    if (had !== undefined) {
      if (!had.mixed && !(yield* this.#asLeft(had))) t.set(file, { ...had, mixed: true });
      return false;
    }
    if (hidden) display = `${display.slice(0, display.lastIndexOf("/") + 1)}(file on the deny list ${++this.#masked})`;
    let blob: string | null = null;
    try {
      const now = look(file), existed = now?.isFile ?? false, tooLarge = existed && now!.size > MAX_BYTES;
      let permissions: number | null = null;
      if (existed && !tooLarge) {
        // Read without following a link: a file swapped for one since the check is refused.
        const saved = Plain.keep(this.workspace, file, { max: MAX_BYTES });
        if (saved === null) throw new Error(display + " is gone");
        permissions = saved.permissions;
        const dir = this.#privateDir(join(this.root, String(turn), "blobs"));
        // Another program that has the session, such as 0.0.4, may have a copy by the next number.
        for (blob = null; blob === null;) if (writeNew(join(dir, String(++this.#blobs)), saved.data)) blob = String(this.#blobs);
      }
      t.set(file, { display, path: file, existed, blob, after: null, tooLarge, hidden, permissions, afterPermissions: null, mixed: false });
      this.#writeManifest(turn);
      this.bus.publish(this.origin(), "checkpoint.saved", { path: display, checkpointTurn: turn, existed, tooLarge });
      return true;
    } catch (e) {
      // The caller changes nothing now, so the turn has nothing of this file to undo.
      t.delete(file);
      if (blob !== null) this.#deleteCopy(turn, blob);
      if (t.size === 0) this.#turns.delete(turn);
      if (e instanceof PathError) throw e;
      throw new Error("cannot save checkpoint for " + display, { cause: e });
    }
  }

  /**
   * Drops what `beforeChange` just saved for a change that then didn't happen, so /undo never "restores" a file the agent didn't
   * touch (such as deleting one someone else created meanwhile).
   */
  forget(turn: number, file: string): Promise<void> { return this.#run(function* (this: Checkpoints) { this.#forget(turn, file); }.bind(this)); }
  #forget(turn: number, file: string): void { if (this.#drop(turn, file)) this.#record(turn); }
  /** Takes the entry out with its copy; `#record` then writes the turn's list, once for many. */
  #drop(turn: number, file: string): boolean {
    const t = this.#turns.get(turn), e = t?.get(file);
    if (e === undefined) return false;
    t!.delete(file);
    if (e.blob !== null) this.#deleteCopy(turn, e.blob);
    return true;
  }
  /** A copy no entry names any more; one that can't be deleted goes with the session's others. */
  #deleteCopy(turn: number, blob: string): void {
    try { fs.rmSync(join(this.root, String(turn), "blobs", blob), { force: true }); } catch { /* left for prune */ }
  }
  #record(turn: number): void {
    if ((this.#turns.get(turn)?.size ?? 0) > 0) return this.#writeManifest(turn);
    this.#turns.delete(turn);
    fs.rmSync(join(this.root, String(turn), "manifest.json"), { force: true });
  }

  // ---- What git left of the files it was let change (spec 234)

  /**
   * Drops what `beforeChange` did for files that then weren't touched, as the change never began.
   *
   * @param saved those of `files` it saved a copy of; the others keep the entry they had
   */
  unchanged(turn: number, files: Iterable<string>, saved: ReadonlySet<string>): Promise<void> {
    const all = [...files];
    return this.#run(function* (this: Checkpoints) {
      for (const f of all) {
        yield;
        if (saved.has(f)) this.#drop(turn, f);
      }
      this.#record(turn);
    }.bind(this));
  }
  /**
   * Records what git left of files that `beforeChange` was called for. One with the stamp it had is as it was, and isn't read; its entry goes when the copy is
   * this change's. The others are read, but only until `signal` is aborted: the rest wait until something needs them, so that Esc ends the turn at once.
   *
   * @param stamps each file's `stampOf` right before it was saved
   * @param saved those whose copy this change made
   * @returns the files that changed, each as its entry names it
   */
  settle(turn: number, stamps: ReadonlyMap<string, string | null>, saved: ReadonlySet<string>, signal?: AbortSignal): Promise<string[]> {
    return this.#run(() => this.#settling(turn, stamps, saved, signal));
  }
  *#settling(turn: number, stamps: ReadonlyMap<string, string | null>, saved: ReadonlySet<string>, signal?: AbortSignal): Generator<void, string[]> {
    const changed: string[] = [];
    for (const [file, before] of stamps) {
      yield;
      const e = this.#turns.get(turn)?.get(file), stamp = stampOf(file), first = saved.has(file);
      if (e === undefined) continue;
      if (before !== null && before === stamp) {
        if (first) this.#drop(turn, file);
        continue;
      }
      changed.push(e.display);
      this.#unread.push({ turn, file, stamp, first });
    }
    yield* this.#readRest(signal);
    this.#record(turn);
    return changed;
  }
  *#readRest(signal?: AbortSignal): Generator<void, void> {
    const turns = new Set<number>();
    // One is taken out only once it was read: the wait for it may be given up.
    for (let u = this.#unread[0]; u !== undefined && !signal?.aborted; u = this.#unread[0]) {
      yield* this.#readLeft(u);
      this.#unread.shift();
      turns.add(u.turn);
    }
    for (const t of turns) this.#record(t);
  }
  *#readLeft({ turn, file, stamp, first }: Unread): Generator<void, void> {
    const t = this.#turns.get(turn), e = t?.get(file);
    if (e === undefined) return;
    let after = CHANGED_SINCE;
    const afterPermissions = permissionsOf(file);
    try {
      const read = yield* this.#hashOf(file);
      // Only the file git left may be taken for it: whoever changed it since, /undo must not write over that.
      if (stamp !== null && stamp === stampOf(file)) after = read;
    } catch { /* it can't be read, so what git left isn't known */ }
    if (first && !e.tooLarge && e.permissions === afterPermissions && after === (yield* this.#savedHash(e))) this.#drop(turn, file);
    else t!.set(file, { ...e, after, afterPermissions });
  }

  /** Records what the agent left, for the conflict check at undo time. */
  afterChange(turn: number, file: string): Promise<void> { return this.#run(() => this.#after(turn, file)); }
  *#after(turn: number, file: string): Generator<void, void> {
    const t = this.#turns.get(turn), e = t?.get(file);
    if (e === undefined) return;
    t!.set(file, { ...e, after: yield* this.#hashOf(file), afterPermissions: permissionsOf(file) });
    this.#writeManifest(turn);
  }
  /** Spec 227: drops what `beforeChange` saved for a file that the change then left as it was (git refused), so /undo doesn't name it. */
  forgetUnchanged(turn: number, file: string): Promise<void> { return this.#run(() => this.#forgetUnchanged(turn, file)); }
  *#forgetUnchanged(turn: number, file: string): Generator<void, void> {
    const e = this.#turns.get(turn)?.get(file);
    if (e !== undefined && !e.tooLarge && (yield* this.#asSaved(e))) this.#forget(turn, file);
  }
  /**
   * Whether someone else changed the file in this turn after a change of the agent's: it no longer has the text and the permission
   * bits that change left, or a later change of the agent's found it so. This turn's copy is from before that change, so replacing the
   * file now would lose what it holds.
   */
  changedSince(turn: number, file: string): Promise<boolean> { return this.#run(() => this.#changedSince(turn, file)); }
  *#changedSince(turn: number, file: string): Generator<void, boolean> {
    const e = this.#turns.get(turn)?.get(file);
    return e !== undefined && (e.mixed || e.after === null || !(yield* this.#asLeft(e)));
  }
  touchedGit(turn: number, op: string): Promise<void> {
    return this.#lock.run(() => { this.#git.set(turn, (this.#git.get(turn) ?? new Set<string>()).add(op)); });
  }
  /** A git operation of this turn may have changed files that aren't among the turn's. */
  gitChangedFiles(turn: number, op: string): void { this.#gitFiles.set(turn, (this.#gitFiles.get(turn) ?? new Set<string>()).add(op)); }
  /** What `diff` doesn't show of a turn, as a sentence; empty when it shows all. */
  gitNote(turn: number): string {
    const ops = [...this.#gitFiles.get(turn) ?? []];
    return ops.length === 0 ? ""
      : `The agent's git ${ops.join(" and ")} may have changed files in the last turn, which /diff doesn't show: look at git status and git log.`;
  }
  /** Turns that changed files or ran git, oldest first. */
  turns(): number[] { return [...new Set([...this.#turns.keys(), ...this.#git.keys()])].sort((a, b) => a - b); }

  /**
   * The file's state for the undo conflict check: its hash (or `stamp`), "absent", or "not a plain file" for a link or anything else,
   * read without following a link, so a link never matches a saved hash.
   */
  *#hashOf(file: string): Generator<void, string> {
    try {
      using f = Plain.openForReading(this.workspace, file);
      const { size } = f;
      return size > MAX_HASHED ? stamp(f) : yield* hash(f, size);
    } catch (e) {
      if (refused(e)) return NOT_PLAIN;
      if (code(e) === "ENOENT" && Plain.exists(this.workspace)) return ABSENT;
      throw e;
    }
  }
  /** Whether the file has the text and permission bits it was saved with. */
  *#asSaved(e: Entry): Generator<void, boolean> {
    return (yield* this.#savedHash(e)) === (yield* this.#hashOf(e.path)) && e.permissions === permissionsOf(e.path);
  }
  /**
   * Whether the file is as the agent's last change in the turn left it, or as it was saved when that change failed and recorded
   * nothing. A file too large to save has no text to compare with then.
   */
  *#asLeft(e: Entry): Generator<void, boolean> {
    if (e.after === null) return e.tooLarge || (yield* this.#asSaved(e));
    return (yield* this.#hashOf(e.path)) === e.after && e.afterPermissions === permissionsOf(e.path);
  }

  /**
   * The copy, open. Another program of the user's may have put anything in its place, and a FIFO would be waited on for ever.
   * Close it.
   */
  #copyOf(e: Entry): OpenFile {
    const turn = [...this.#turns].find(([, t]) => t.get(e.path) === e)?.[0];
    if (turn === undefined) throw new Error("entry not found");
    const f = new OpenFile(fs.openSync(join(this.root, String(turn), "blobs", e.blob!), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW));
    const a = f.attributes(), why = !a.isFile ? "isn't a plain file" : a.size > MAX_BYTES ? "is larger than any copy" : null;
    if (why === null) return f;
    f.close();
    throw new Error(`the saved copy of ${e.display} ${why}`);
  }
  #copied(e: Entry): Buffer {
    using f = this.#copyOf(e);
    return f.read(0, f.size);
  }
  /** The hash of the file as it was before this entry's turn ("absent" when it didn't exist). */
  *#savedHash(e: Entry): Generator<void, string> {
    if (!e.existed) return ABSENT;
    using f = this.#copyOf(e);
    return yield* hash(f, f.size);
  }

  /** Makes the folder and those above it, up to `checkpoints`, for the user alone. */
  #privateDir(dir: string): string {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const top = dirname(dirname(this.root));
    for (let d = dir; P.startsWith(d, top) && d !== "/"; d = dirname(d)) fs.chmodSync(d, 0o700);
    return dir;
  }
  #writeManifest(turn: number): void {
    const files = [...this.#turns.get(turn)!.values()].map((e): Fields =>
      ({ path: e.display, existed: e.existed, tooLarge: e.tooLarge, ...e.blob === null ? {} : { blob: e.blob }, ...e.after === null ? {} : { after: e.after } }));
    writePrivate(join(this.#privateDir(join(this.root, String(turn))), "manifest.json"), write({ files }));
  }

  /**
   * Restores every file changed in turns after `keepThrough` to its content before the first of those turns. Stops without changing
   * anything if a file changed since the agent last wrote it, unless `force`.
   *
   * Every file is read and checked before anything is written, and undo is idempotent. A file is fine when it holds what the agent left
   * (the newest entry's `after`, or that entry's saved text when its write never happened), so it is restored, or already holds the
   * target text (restored by an earlier, partial run), so it counts as restored without a write. Anything else changed since, or between
   * two of the agent's edits in one turn, whose text no copy has: a conflict, named, and nothing is written unless forced. A FIFO or
   * anything else that isn't a plain file is refused at once without being read (spec 203) and counts as changed. A file that then isn't
   * restored, for any reason, keeps the undone turns exactly as they were: running the same command again finishes it. Only a file over
   * 10 MB, which was never saved, doesn't hold a turn back.
   */
  restore(keepThrough: number, force: boolean): Promise<Restore> {
    return this.#run(() => this.#restoring(keepThrough, force)).catch((e: unknown) => {
      if (e instanceof PathError) throw e;
      throw new Error("cannot restore checkpoint", { cause: e });
    });
  }
  *#restoring(keepThrough: number, force: boolean): Generator<void, Restore> {
    const turns = this.turns().filter(t => t > keepThrough), newestFirst = new Map<string, Entry[]>();
    for (const t of turns) for (const e of this.#turns.get(t)?.values() ?? []) newestFirst.set(e.path, [e, ...newestFirst.get(e.path) ?? []]);
    /** The earliest entry of each file: what to restore. */
    const first = [...newestFirst.values()].map(all => all.at(-1)!);
    const gitOps = [...new Set(turns.flatMap(t => [...this.#git.get(t) ?? []]))];
    const conflicts: string[] = [], already = new Set<string>(), wanted = new Map<string, number | null>();
    let blocked: Blocked[] = [];
    for (const e of first) {
      yield;
      if (e.tooLarge) continue;
      const entries = newestFirst.get(e.path)!, last = entries[0]!, target = yield* this.#savedHash(e);
      const left = last.after ?? (last.tooLarge ? null : yield* this.#savedHash(last)), now = yield* this.#hashOf(e.path);
      const bits = permissionsOf(e.path), want = wantedPermissions(entries, bits);
      wanted.set(e.path, want);
      if (now === target) {
        if (!e.existed || want === null || want === bits) already.add(e.path);
      } else if (now !== left || entries.some(x => x.mixed)) {
        conflicts.push(e.display);
        const b = this.#blocker(e);
        if (b !== null) blocked.push(b);
      }
    }
    if (conflicts.length > 0 && !force) return outcome({ done: false, conflicts, gitOps, turns, blocked });

    blocked = [];
    const restored: string[] = [], notRestorable: string[] = [], notes: string[] = [], again: string[] = [], overwrote: string[] = [];
    for (const e of first) {
      yield;
      if (e.tooLarge) {
        notRestorable.push(e.display);
        notes.push(e.display + " was over 10 MB, so it wasn't saved.");
        continue;
      }
      if (already.has(e.path)) {
        restored.push(e.display);
        continue;
      }
      // Written or removed only as a plain file, through folders opened without following a link. A file with a second name is
      // replaced under this name only, which never writes the others.
      try {
        const there = Plain.exists(e.path);
        if (!e.existed) {
          if (there) Plain.remove(this.workspace, e.path, true);
        } else if (Plain.restore(this.workspace, e.path, this.#copied(e), !there, wanted.get(e.path)!))
          notes.push(`${e.display} had a second name (a hard link); only ${e.display} was restored, and the other name keeps the text it had.`);
        restored.push(e.display);
        // Named as overwritten changes, without claiming whose (the user's, or text an earlier, partial undo put back).
        if (conflicts.includes(e.display)) overwrote.push(e.display);
      } catch (x) {
        if (!refused(x)) throw x;
        // Left as it is, for whatever reason (forced or a swap after its check): the turns stay too.
        again.push(e.display);
        // What is in the way now: the user's to move, or a race a rerun can get past.
        const b = this.#blocker(e);
        if (b !== null) blocked.push(b);
        else notes.push(this.#why(e, x) + "; it was left as it is.");
      }
    }
    if (overwrote.length > 0) notes.unshift(`Overwrote changes made since the agent's edit: ${overwrote.join(", ")}.`);
    if (again.length === 0) for (const t of turns) {
      this.#turns.delete(t);
      this.#git.delete(t);
      this.#gitFiles.delete(t);
    }
    this.bus.publish(this.origin(), "checkpoint.restored", { files: restored, turns, forced: force && conflicts.length > 0, ...again.length === 0 ? {} : { again } });
    return outcome({ done: again.length === 0, restored, conflicts, notRestorable, gitOps, turns, notes, again, blocked });
  }

  /**
   * What keeps this file from being restored until the user acts, as it is now: a link, a file or another non-folder at a folder on its
   * way; a folder, a link or another non-file at its name; or a setuid or setgid bit on a file to be replaced. Null when nothing is in
   * the way (a race), so a rerun may finish. Read by path without following a link, only to word the message.
   */
  #blocker(e: Entry): Blocked | null {
    if (!P.startsWith(e.path, this.workspace) || e.path === this.workspace) return null;
    const names = P.names(P.relativize(this.workspace, e.path));
    for (let i = 1; i <= names.length; i++) {
      const rel = names.slice(0, i).join("/"), last = i === names.length, a = look(P.resolve(this.workspace, rel));
      const found = (kind: Blocked["kind"]): Blocked => ({ file: e.display, kind, at: last ? e.display : rel });
      if (a === null) return null;
      if (a.isLink) return found("link");
      if (!last) {
        if (!a.isFolder) return found(a.isFile ? "file" : "other");
      } else if (a.isFolder) return found("folder");
      else if (!a.isFile) return found("other");
      else if (e.existed && a.mode & 0o6000) return found("setid");
    }
    return null;
  }
  /** Why a file wasn't restored, from the refusal, naming it and its folders as the user sees them. */
  #why(e: Entry, x: Error): string {
    if (e.hidden) return e.display + " couldn't be put back";
    const m = x.message.replaceAll(e.path, () => e.display).replaceAll(this.workspace + "/", "");
    return m.startsWith(e.display) ? m : `${e.display}: ${m}`;
  }

  /** The file's text now; null when it is gone, undefined when it is too large for a diff. */
  *#current(e: Entry): Generator<void, string | null | undefined> {
    let f: OpenFile;
    try { f = Plain.openForReading(this.workspace, e.path); }
    catch (x) {
      if (code(x) === "ENOENT" && Plain.exists(this.workspace)) return null;
      throw x;
    }
    using open = f;
    const { size } = open;
    return size > MAX_BYTES ? undefined : yield* leniently(open.read(0, size));
  }
  /** The changes made in a turn, as unified diffs of saved versus current content. */
  diff(turn: number, signal?: AbortSignal): Promise<string> { return this.#run(() => this.#diffing(turn), signal); }
  *#diffing(turn: number): Generator<void, string> {
    let out = "";
    for (const e of this.#turns.get(turn)?.values() ?? []) {
      yield;
      let before: string | null = null, after: string | null | undefined;
      if (e.blob !== null) {
        const copy = this.#copied(e);
        try { before = decode(copy); }
        catch (x) { throw new Error(`${e.display}: ${reason(x)}`, { cause: x }); }
      }
      if (e.tooLarge || e.hidden) {
        out += `${e.display}: ${e.tooLarge ? "over 10 MB" : "on the deny list"}, no diff\n`;
        continue;
      }
      try {
        after = yield* this.#current(e);
        if (after === undefined) {
          out += e.display + ": over 10 MB now, no diff\n";
          continue;
        }
      } catch (x) {
        if (!refused(x)) throw x;
        out += e.display + ": not a plain file any more, no diff\n";
        continue;
      }
      out += yield* unifying(e.display, before, after);
    }
    return out;
  }
}
/** Writes a file only the user can read, unless one has the name: false then. */
function writeNew(path: string, data: Uint8Array): boolean {
  let fd: number;
  try { fd = fs.openSync(path, "wx", 0o600); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") return false; throw e; }
  try { fs.writeFileSync(fd, data); }
  catch (e) { fs.rmSync(path, { force: true }); throw e; }
  finally { fs.closeSync(fd); }
  return true;
}
/** Writes a file only the user can read: a new one, which then takes the name, whatever has it. */
function writePrivate(path: string, data: string | Uint8Array): void {
  const tmp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, path);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
