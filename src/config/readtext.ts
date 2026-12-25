// The user's and a project's configuration files as text, and why one can't be read.
import { closeSync, constants as c, fstatSync, openSync, readFileSync, type Stats } from "node:fs";

const SAYS: Record<string, string> = {
  ELOOP: "Too many levels of symbolic links or unable to access attributes of symbolic link", ENAMETOOLONG: "File name too long", ENOTDIR: "Not a directory",
  EPERM: "Operation not permitted", EIO: "Input/output error", ENOSPC: "No space left on device", EROFS: "Read-only file system", EMFILE: "Too many open files",
};
/** Why a file couldn't be used, in the original's words: only its path when it isn't there or may not be opened. */
export function reason(e: unknown, path: string): string {
  const { code = "", message } = e as NodeJS.ErrnoException;
  if (["ENOENT", "EACCES", "EEXIST"].includes(code)) return path;
  if (code === "EISDIR") return "Is a directory";
  return code === "" ? message : `${path}: ${SAYS[code] ?? message}`;
}

export class NotText extends Error { constructor() { super("it isn't valid UTF-8"); } }
export function decode(bytes: Uint8Array): string {
  // A byte order mark stays, so that the reader of the text refuses it.
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new NotText(); }
}
/** The text of a plain file. `check` sees what was opened before it is read. Never waits for a pipe's other end. */
export function readText(path: string, check: (s: Stats) => void = () => {}, flags = 0): string {
  const fd = openSync(path, c.O_RDONLY | c.O_NONBLOCK | c.O_NOCTTY | flags);
  try {
    const s = fstatSync(fd);
    if (s.isDirectory()) throw new Error("Is a directory");
    if (!s.isFile()) throw new Error("it isn't a regular file");
    check(s);
    return decode(readFileSync(fd));
  } finally { closeSync(fd); }
}
