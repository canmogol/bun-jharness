// The few java.nio.file.Files calls the module needs. The checks never throw, as in Java.
import { lstatSync, readdirSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stat = (p: string, follow: boolean): BigIntStats | null => {
  try { return (follow ? statSync : lstatSync)(p, { bigint: true }); }
  catch { return null; }
};
export const exists = (p: string): boolean => stat(p, true) !== null;
/** Whether a name is there, though it may be a link that leads nowhere. */
export const isThere = (p: string): boolean => stat(p, false) !== null;
export const isLink = (p: string): boolean => stat(p, false)?.isSymbolicLink() ?? false;
export const isDirectory = (p: string): boolean => stat(p, true)?.isDirectory() ?? false;
export const isRealDirectory = (p: string): boolean => stat(p, false)?.isDirectory() ?? false;
export const toRealPath = (p: string): string => realpathSync.native(p);
/** What the disk says a file is, or null. */
export function fileKey(p: string): string | null {
  const s = stat(p, true);
  return s && `${s.dev}:${s.ino}`;
}
export const isNotFound = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === "ENOENT";
/** The name a folder keeps for the entry that `name` finds in it: another case of it where the file system ignores case. */
export function nameOnDisk(dir: string, name: string): string {
  const names = readdirSync(dir), key = (n: string): string => { const s = stat(join(dir, n), false); return s ? `${s.dev}:${s.ino}` : ""; };
  return names.includes(name) ? name : names.find(n => n.toLowerCase() === name.toLowerCase() && key(n) === key(name)) ?? name;
}
/** Java's java.io.tmpdir: /tmp whatever TMPDIR says, but on macOS the user's own, as TMPDIR names it there. */
export const tempFolder = (): string => process.platform === "darwin" ? tmpdir() : "/tmp";
