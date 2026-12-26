// Spec 220: the skills, commands, functions and agents that the deny list names. They don't load, the user sees why, and nothing the agent reads names them.
import { DenyList } from "../security/denylist.ts";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import type { Kind, Loaded, Places, Scope } from "./extensionfiles.ts";
import { sorted } from "./javatext.ts";

/** Where definitions are, and the session's deny list. */
export interface Definitions extends Places { readonly deny: DenyList }
/** A list that names nothing but what the built-in one does. */
export const NO_MORE = new DenyList([]);
/** What the user's lists say of one. */
export const WHY = "is on the deny list (files.deny), so it doesn't load";

/**
 * Whether the deny list names a definition's file or folder. It does by its path in the folder of its kind (reviewer, reviewer/SKILL.md, deploy.md), and for
 * a project's also by its path in the workspace (.jharness/skills/reviewer), where file calls refuse it too. A list that names .jharness or the folder of a
 * kind as a whole keeps the agent out of the files and turns no definition off. A glob anchored at the workspace's top (/release) counts by the path in the
 * workspace only. The user's own files have no path in a workspace.
 */
export const denies = (deny: DenyList, kind: Kind, scope: Scope, path: string): boolean => deny.namesEntry(".jharness/" + kind, path, scope === "project");

/**
 * Whether the list names the definition that is the folder `name` of `base`'s, or one of `files` that it has. For a change that writes `written` and removes
 * the others, the name alone of a file to write decides, whether there is one or not. One to remove counts when it is there, as it does for loading.
 */
export function deniesFolder(deny: DenyList, kind: Kind, scope: Scope, base: string, name: string, files: readonly string[],
  written: Pick<ReadonlySet<string>, "has"> = new Set()): boolean {
  const dir = P.resolve(base, `.jharness/${kind}/${name}`);
  return denies(deny, kind, scope, name) || files.some(f => (written.has(f) || F.isThere(P.resolve(dir, f))) && denies(deny, kind, scope, `${name}/${f}`));
}
/** Refuses to save or delete one, before anything of an existing one is read. */
export function refuse(denied: boolean, what: string, name: string): void {
  if (denied) throw new Error(`the ${what} ${name} is on the deny list, so JHarness neither loads nor changes it; pick another name`);
}
/** Why some didn't load, by shown path, for the user: `errors`, which the agent reads too, and those the deny list names. */
export const allErrors = ({ errors, denied }: Omit<Loaded<unknown>, "found">): Map<string, string> => sorted(new Map([...errors, ...denied ?? []]));
