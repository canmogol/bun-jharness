// Opening files folder by folder, without following a link and without waiting on a pipe, with node:fs alone.
//
// node:fs has no openat. But /proc/self/fd/N/NAME names NAME inside the open folder N, whatever has happened to that
// folder's path since, and rename, mkdir and unlink take such a name too. Every step below adds O_NOFOLLOW, so a folder
// swapped for a link is refused.
import { closeSync, constants as c, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeSync, type Stats } from "node:fs";

const O_PATH = 0o10000000;
const FOLDER = O_PATH | c.O_DIRECTORY | c.O_NOFOLLOW;
const inside = (fd: number, name: string): string => `/proc/self/fd/${fd}/${name}`;
export const code = (e: unknown): string => (e as { code?: string } | null)?.code ?? "";

/** Runs f with the folder `rel` below root open. `make` creates what is missing. */
function withFolder<T>(root: string, rel: string, make: boolean, f: (fd: number) => T): T {
  let fd = openSync(root, FOLDER);
  try {
    for (const name of rel === "." || rel === "" ? [] : rel.split("/")) {
      if (name === "" || name === "." || name === "..") throw new Error("not a plain path: " + rel);
      if (make) {
        try { mkdirSync(inside(fd, name), 0o777); } catch (e) { if (code(e) !== "EEXIST") throw e; }
      }
      const next = openSync(inside(fd, name), FOLDER);
      closeSync(fd);
      fd = next;
    }
    return f(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * A descriptor of the folder or file at an absolute path, for handing on, not for reading (O_PATH). Linux only. Opened from /
 * one name at a time; a link on the way fails with ENOTDIR, and one at the end is opened itself. A folder, the last name too, is
 * opened as one, so an automount point is mounted first.
 */
export function place(path: string): number {
  let fd = openSync("/", FOLDER);
  const names = path.split("/").slice(1);
  try {
    names.forEach((name, i) => {
      let next: number;
      try { next = openSync(inside(fd, name), FOLDER); }
      catch (e) {
        if (i < names.length - 1 || code(e) !== "ENOTDIR") throw e;
        next = openSync(inside(fd, name), O_PATH | c.O_NOFOLLOW);
      }
      closeSync(fd);
      fd = next;
    });
    return fd;
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

const split = (rel: string): [folder: string, name: string] => {
  const at = rel.lastIndexOf("/");
  return at < 0 ? [".", rel] : [rel.slice(0, at), rel.slice(at + 1)];
};

export class NotPlain extends Error {}

/** Opens a plain file for reading and gives it to f. */
export function reading<T>(root: string, rel: string, f: (fd: number, st: Stats) => T): T {
  const [folder, name] = split(rel);
  return withFolder(root, folder, false, (dir) => {
    const fd = openSync(inside(dir, name), c.O_RDONLY | c.O_NOFOLLOW | c.O_NONBLOCK | c.O_NOCTTY);
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) throw new NotPlain(rel + " is not a plain file");
      return f(fd, st);
    } finally {
      closeSync(fd);
    }
  });
}

/** Up to `max` bytes from `at`. */
export function bytes(fd: number, at: number, max: number): Buffer {
  const b = Buffer.allocUnsafe(max);
  let n = 0;
  while (n < max) {
    const got = readSync(fd, b, n, max - n, at + n);
    if (!got) break;
    n += got;
  }
  return b.subarray(0, n);
}

/** Writes a file whole: a new file beside it, then a rename. */
export function save(root: string, rel: string, content: Buffer): void {
  const [folder, name] = split(rel);
  withFolder(root, folder, true, (dir) => {
    let mode = -1;
    try {
      const st = lstatSync(inside(dir, name));
      if (!st.isFile()) throw new NotPlain(rel + " is not a plain file");
      mode = st.mode & 0o7777;
    } catch (e) { if (code(e) !== "ENOENT") throw e; }
    const tmp = inside(dir, `.${name.slice(0, 60)}.${process.pid}.tmp`);
    const fd = openSync(tmp, c.O_WRONLY | c.O_CREAT | c.O_EXCL | c.O_NOFOLLOW, 0o666);
    try {
      try {
        if (mode >= 0) fchmodSync(fd, mode);
        for (let at = 0; at < content.length; ) at += writeSync(fd, content, at);
      } finally { closeSync(fd); }
      renameSync(tmp, inside(dir, name));
    } catch (e) {
      try { unlinkSync(tmp); } catch { /* renamed already */ }
      throw e;
    }
  });
}

export function remove(root: string, rel: string): void {
  const [folder, name] = split(rel);
  withFolder(root, folder, false, (dir) => unlinkSync(inside(dir, name)));
}
