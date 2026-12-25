// Secret lookup (D-042): the environment first, then ~/.jharness/secrets with NAME=value lines. The file is read only if it
// is a regular file owned by the user with mode 0600. Values are never logged, shown or put in an error message.
import { constants, lstatSync, readFileSync, type Stats } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import * as F from "../events/files.ts";
import { isBlank } from "../events/paths.ts";
import { ConfigError, fail, strip } from "./check.ts";
import { readText, reason } from "./readtext.ts";

export type Lookup = (name: string) => string | null | undefined;
export const fileFor = (home: string): string => join(home, ".jharness", "secrets");

export class Secrets {
  readonly #env: Lookup;
  readonly #file: ReadonlyMap<string, string>;
  constructor(env: Lookup, file: ReadonlyMap<string, string>) {
    this.#env = env;
    this.#file = file;
  }
  /** The secret, or null. */
  get(name: string): string | null {
    const v = this.#env(name) ?? "";
    return isBlank(v) ? this.#file.get(name) ?? null : v;
  }
  /** The names in the file only, for whatever prints it. */
  toString(): string { return `Secrets[${[...this.#file.keys()].join(", ")}]`; }
  toJSON(): string { return this.toString(); }
  [Symbol.for("nodejs.util.inspect.custom")](): string { return this.toString(); }
}

export function load(home: string, env: Lookup): Secrets {
  const f = fileFor(home);
  if (!F.isThere(f)) return new Secrets(env, new Map());
  let text: string;
  try {
    if (!lstatSync(f).isFile()) fail(f + " must be a regular file, not a link or folder");
    // Checked on what is opened, so that a file swapped in meanwhile isn't read.
    text = readText(f, s => check(f, s), constants.O_NOFOLLOW);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    // One the user may not read has another mode than 0600, or another owner.
    if ((e as NodeJS.ErrnoException).code === "EACCES" && F.isThere(f)) check(f, lstatSync(f));
    fail(`cannot read ${f}: ${reason(e, f)}`);
  }
  const file = new Map<string, string>(), lines = text.split(/\r\n|\r|\n/);
  for (const [i, line] of lines.entries()) {
    const t = strip(line), eq = t.indexOf("="), name = strip(t.slice(0, Math.max(eq, 0)));
    if (t === "" || t.startsWith("#")) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(`${f} line ${i + 1}: expected NAME=value`);
    file.set(name, strip(t.slice(eq + 1)));
  }
  return new Secrets(env, file);
}
function check(f: string, s: Stats): void {
  const me = userInfo();
  if (s.uid !== me.uid) fail(`${f} is owned by ${ownerName(s.uid)}, not ${me.username}`);
  const mode = [..."rwxrwxrwx"].map((c, i) => s.mode >> (8 - i) & 1 ? c : "-").join("");
  if (mode !== "rw-------") fail(`${f} has mode ${mode}; secrets must be readable by you only: chmod 600 ${f}`);
}
/** A user's name where the system keeps a plain list of them, else the number; only for a message. */
function ownerName(uid: number): string {
  try { return readFileSync("/etc/passwd", "utf8").split("\n").map(l => l.split(":")).find(p => p[2] === String(uid))?.[0] ?? String(uid); }
  catch { return String(uid); }
}
