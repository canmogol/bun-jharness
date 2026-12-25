// The few java.nio.file.Files calls the module needs. The checks never throw, as in Java.
import { lstatSync, realpathSync, statSync, type BigIntStats } from "node:fs";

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
