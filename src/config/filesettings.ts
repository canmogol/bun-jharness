// The files section (D-041).
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { fail, section } from "./check.ts";
import { isText, isWhole, type Node, write } from "./jsonread.ts";
import { reason } from "../events/readtext.ts";

export interface FileSettings {
  /** Absolute, real paths of folders the agent may read but not change. */
  readonly mounts: readonly string[];
  /** Globs added to the built-in deny list. */
  readonly deny: readonly string[];
  /** How many days a finished session's saved files for /undo are kept (spec 057); 0 for ever. */
  readonly checkpointDays: number;
}
export const MAX_CHECKPOINT_DAYS = 3650;
export const DEFAULTS: FileSettings = { mounts: [], deny: [], checkpointDays: 30 };

function mount(v: string, where: string): string {
  let p: string;
  try { p = P.of(v); }
  catch (e) { fail(`${where}: ${(e as Error).message}`); }
  if (!P.isAbsolute(p)) fail(`${where}: ${v} must be an absolute path`);
  if (!F.isDirectory(p)) fail(`${where}: ${v} is not a folder`);
  try { return RealPath.of(p); }
  catch (e) { fail(`${where}: cannot read ${v}: ${reason(e, p)}`); }
}

export function parse(n: Node | undefined, source: string): FileSettings {
  const mounts: string[] = [], deny: string[] = [];
  let checkpointDays = DEFAULTS.checkpointDays;
  for (const [key, list] of section(n, source, "files") ?? []) {
    const where = `${source}: files.${key}`;
    if (key === "checkpointDays") {
      if (!isWhole(list) || list < 0 || list > MAX_CHECKPOINT_DAYS) fail(`${where}=${write(list)}: expected a whole number of days from 0 (keep for ever) to ${MAX_CHECKPOINT_DAYS}`);
      checkpointDays = Number(list);
      continue;
    }
    if (!Array.isArray(list)) fail(where + " must be a list of strings");
    for (const v of list) {
      if (!isText(v) || P.isBlank(v)) fail(where + " entries must be non-empty strings");
      if (key === "mounts") mounts.push(mount(v, where));
      else if (key !== "deny") fail(where + " is not a known setting (known: mounts, deny, checkpointDays)");
      else if (v.includes("\0")) fail(where + ": glob contains a NUL character");
      else deny.push(v);
    }
  }
  return { mounts, deny, checkpointDays };
}
