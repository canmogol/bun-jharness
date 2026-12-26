// Texts that a code edit keeps for a moment, as their names go round in a ring, such as two files that swap names: the first name is written over before its text
// is under the other. They lie in the session's checkpoint folder, never in the workspace, where another agent or git would find them:
// <turn>/kept/<id>/<path in the workspace>. What the edit couldn't put back, and what a program that was killed left, moves on to <turn>/found, and is told once.
import * as fs from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { inSlices } from "../events/slices.ts";
import * as Plain from "./plainfiles.ts";

export interface Kept {
  /** The folder of its own that it is in. */
  readonly dir: string;
  /** Its file in the workspace, relative. */
  readonly rel: string;
}
/** Below this age, another session's may be in use. */
const IN_USE_MS = 60_000;

/** @param turn the turn's folder, which only the user can read */
export async function keep(turn: string, rel: string, data: Uint8Array): Promise<Kept> {
  const dir = join(turn, "kept", crypto.randomUUID()), path = join(dir, rel);
  try {
    fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const f = await open(path, "wx", 0o600);
    try {
      await f.writeFile(data);
      await f.sync();
    } finally { await f.close(); }
    // The names on the way too, else a power cut may leave a text without one.
    for (let d = dirname(path); d.startsWith(turn); d = dirname(d)) {
      const folder = await open(d, "r");
      try { await folder.sync(); }
      finally { await folder.close(); }
    }
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return { dir, rel };
}
/** Its text is in the workspace again. */
export function drop({ dir }: Kept): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmdirSync(dirname(dir));
  } catch { /* another one is there still, or it is told at the next start */ }
}
/** Leaves it for the user, who finds it at the path given. */
export function leave({ dir, rel }: Kept): string {
  const kept = dirname(dir), found = join(dirname(kept), "found"), to = join(found, dir.slice(kept.length + 1));
  try {
    fs.mkdirSync(found, { recursive: true, mode: 0o700 });
    fs.renameSync(dir, to);
    drop({ dir, rel });
    return join(to, rel);
  } catch { return join(dir, rel); }
}

const isFolder = (path: string): boolean => fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
const names = (path: string): string[] => { try { return isFolder(path) ? fs.readdirSync(path) : []; } catch { return []; } };

/**
 * What programs that were killed left of the project's texts, but for those whose file has the text still.
 * @param project the folder of the project's checkpoints
 * @param own this session, which no other program has
 */
export const left = (project: string, own: string, workspace: string, now = Date.now()): Promise<{ rel: string; path: string }[]> => inSlices(leaving(project, own, workspace, now));
function* leaving(project: string, own: string, workspace: string, now: number): Generator<void, { rel: string; path: string }[]> {
  const out: { rel: string; path: string }[] = [];
  for (const session of names(project)) for (const turn of names(join(project, session))) {
    yield;
    const kept = join(project, session, turn, "kept");
    for (const id of names(kept)) {
      const dir = join(kept, id), at: string[] = [];
      if (session !== own && now - (fs.lstatSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? now) < IN_USE_MS) continue;
      for (let inside = names(dir); inside.length === 1; inside = names(join(dir, ...at))) at.push(inside[0]!);
      const k = { dir, rel: at.join("/") };
      if (at.length === 0 || same(workspace, k)) drop(k);
      else out.push({ rel: k.rel, path: leave(k) });
    }
  }
  return out;
}
function same(workspace: string, { dir, rel }: Kept): boolean {
  try { return Plain.read(workspace, join(workspace, rel))?.equals(fs.readFileSync(join(dir, rel))) ?? false; }
  catch { return false; }
}
