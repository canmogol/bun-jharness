// A disk that ignores letter case and normalization, as macOS's does, on one that doesn't: what JHarness looks up in a folder tree finds the entry of any
// spelling. What the test itself or a process does there still minds the case; `spelled` helps the test.
import { readdirSync, readlinkSync } from "node:fs";
import { diskForTests } from "../../src/events/files.ts";
import { MAC } from "./help.ts";
import { same } from "../../src/security/spelling.ts";

function entry(folder: string, name: string): string {
  let names: string[];
  try { names = readdirSync(folder); }
  catch { return `${folder}/${name}`; }
  return `${folder}/${names.includes(name) ? name : names.find(n => same(n, name)) ?? name}`;
}
/** The path of the entry that such a disk finds for a path in `root`. */
export function spelled(root: string, path: string): string {
  return MAC || !path.startsWith(root + "/") ? path : path.slice(root.length + 1).split("/").reduce(entry, root);
}
/** From here on `root` ignores letter case; undone by `anyCase(null)`. On macOS the disk does so itself. */
export function anyCase(root: string | null): void {
  diskForTests(root === null || MAC ? null : path => {
    const open = /^(\/proc\/self\/fd\/\d+)\/([^/]+)$/.exec(path);
    if (open === null) return spelled(root, path);
    const folder = readlinkSync(open[1]!);
    return folder === root || folder.startsWith(root + "/") ? entry(open[1]!, open[2]!) : path;
  });
}
