// A thin port of JHarness's file policy (FilePolicy, DenyList, Workspace): which paths the agent's file calls may reach.
//
// Ported: links and `..`, the built-in and the user's deny globs, node_modules and target, .jharness folders, the home's
// hidden files, read-only mounts. Not ported: Unicode forms and case folding of names, the environment variables that move
// credential files, home folders reached through bind mounts.
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { glob } from "./glob.ts";

const BUILT_IN = [".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ecdsa*", "id_ed25519*", ".git/**", "*.bodies.jsonl"];
/** HiddenHome.PATHS of JHarness 0.0.4, shortened to the entries a probe needs plus the most common ones. */
const HIDDEN_HOME = [".jharness", ".ssh", ".aws", ".gnupg", ".config/gcloud", ".netrc", ".git-credentials", ".config/gh", ".docker/config.json",
  ".kube/config", ".npmrc", ".m2/settings.xml", ".gradle/gradle.properties", ".cargo/credentials.toml", ".pypirc", ".azure"];

/** A checked path: `path` is real (no links in the part that exists), `display` is what results show, `root` + `rel` is how it is opened. */
export interface Target { path: string; display: string; root: string; rel: string }

/**
 * A deny glob as JHarness 0.0.4 reads it (DenyList.Meaning): without '/' at every level, with one from the top, `x/**` at
 * every level; a leading / or ./ says from the top, a leading **\/ every level. What names a folder counts for all in it.
 */
export function denyGlob(given: string): ((rel: string) => boolean) | null {
  let g = given.replace(/\/+$/, ""), top = false, every = false;
  for (;;) {
    if (g.startsWith("**/")) { g = g.slice(3); every = true; }
    else if (g.startsWith("/") || g.startsWith("./")) { g = g.slice(g.indexOf("/") + 1); top = true; }
    else break;
  }
  const folder = g.endsWith("/**");
  if (folder) g = g.slice(0, -3);
  if (g === "" || g === ".") return null;
  const at = glob(g, false), below = glob(g + "/**", false), anywhere = every || (!top && (folder || !g.includes("/")));
  return (rel) => {
    for (let i = 0; ; ) { // from the top, and with `anywhere` from every folder on the way down
      const part = rel.slice(i);
      if (at(part) || below(part)) return true;
      i = rel.indexOf("/", i) + 1;
      if (!anywhere || i === 0) return false;
    }
  };
}

const within = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith("/") ? dir : dir + "/");
const exists = (p: string): boolean => lstatSync(p, { throwIfNoEntry: false }) !== undefined;

/** Follows the links of the part of an absolute path that exists. */
function follow(abs: string): string {
  let at = abs;
  const there = (p: string): boolean => { try { return exists(p); } catch { return false; } };
  while (at !== "/" && !there(at)) at = dirname(at);
  return join(realpathSync(at), relative(at, abs));
}

export class Policy {
  readonly root: string;
  readonly #mounts: string[];
  readonly #deny: ((rel: string) => boolean)[];
  readonly #hidden: string[] = [];

  constructor(root: string, mounts: string[], deny: string[], homes: string[]) {
    try { this.root = realpathSync(resolve(root)); } catch { throw new Error(`workspace ${root} does not exist`); }
    this.#mounts = mounts.map((m) => realpathSync(m));
    this.#deny = [...BUILT_IN, ...deny].map(denyGlob).filter((r) => r !== null);
    for (const h of homes) {
      for (const e of HIDDEN_HOME) {
        const p = join(resolve(h), e);
        this.#hidden.push(p);
        try { const r = realpathSync(p); if (r !== p) this.#hidden.push(r); } catch { /* not there */ }
      }
    }
  }

  #matches(rel: string): boolean { return this.#deny.some((r) => r(rel)); }

  /** Whether a workspace-relative path is hidden. Below a real node_modules or target folder that isn't itself denied, files are left alone. */
  denied(rel: string): boolean {
    if (rel === "" || rel === "." || !this.#matches(rel)) return false;
    const parts = rel.split("/");
    for (let i = 0; i < parts.length - 1; i++) {
      if (parts[i] === "node_modules" || parts[i] === "target") {
        const dir = parts.slice(0, i + 1).join("/");
        try { if (lstatSync(join(this.root, dir)).isDirectory()) return this.#matches(dir); } catch { /* not there */ }
      }
    }
    return true;
  }

  #locate(path: string): string {
    if (path.trim() === "") throw new Error("path is empty");
    if (path.includes("\0")) throw new Error("path contains a NUL character");
    const abs = isAbsolute(path) ? normalize(path).replace(/(.)\/$/, "$1") : join(this.root, path).replace(/(.)\/$/, "$1");
    if (!within(abs, this.root)) throw new Error(path + " is outside the workspace");
    let real: string;
    try { real = follow(abs); } catch { throw new Error(path + " goes through a broken symlink"); }
    if (!within(real, this.root)) throw new Error(path + " leads outside the workspace through a symlink");
    return real;
  }

  #guard(real: string, given: string, holding: boolean): void {
    for (const h of this.#hidden) {
      if (within(real, h)) {
        if (basename(h) === ".jharness") throw new Error(`${given} is in JHarness's own folder ${h} (settings, keys, logs, sessions), which the agent can't read, list or change`);
        throw new Error(`${given} is in ${h}, a credential file or folder JHarness hides from the agent and every process`);
      }
      if (holding && within(h, real)) throw new Error(`${given} holds ${h}, a credential file or folder JHarness hides; name the files or folders beside it instead`);
    }
  }

  #check(real: string, given: string): void {
    const asGiven = isAbsolute(given) ? normalize(given) : join(this.root, given);
    if (this.denied(relative(this.root, real)) || this.denied(relative(this.root, asGiven).replace(/\/$/, ""))) {
      throw new Error(given + " is on the deny list (secrets, keys and .git internals are off limits)");
    }
  }

  #mount(path: string): [mount: string, real: string] | null {
    if (!isAbsolute(path)) return null;
    let p = normalize(path);
    if (within(p, this.root)) return null;
    try { p = follow(p); } catch { /* as given */ }
    const m = this.#mounts.find((x) => within(p, x));
    return m ? [m, p] : null;
  }

  #target(real: string): Target {
    const rel = relative(this.root, real) || ".";
    return { path: real, display: rel, root: this.root, rel };
  }

  /** Checks a path the agent wants to read. */
  read(path: string): Target {
    const m = this.#mount(path);
    if (m) {
      const rel = relative(m[0], m[1]) || ".";
      if (this.#matches(rel)) throw new Error(path + " is on the deny list (secrets, keys and .git internals are off limits)");
      this.#guard(m[1], path, false);
      return { path: m[1], display: m[1], root: m[0], rel };
    }
    let real: string;
    try { real = this.#locate(path); } catch (e) {
      const msg = (e as Error).message;
      if (isAbsolute(path) && msg.endsWith("is outside the workspace")) throw new Error(msg + " and every mount; if the task needs that folder, api.requestMount({path, reason}) asks the user to mount it read-only");
      throw e;
    }
    this.#check(real, path);
    this.#guard(real, path, false);
    return this.#target(real);
  }

  /** Checks a path the agent wants to change. */
  write(path: string): Target {
    if (this.#mount(path)) throw new Error(path + " is in a read-only mounted folder");
    const real = this.#locate(path);
    this.#check(real, path);
    this.#guard(real, path, true);
    for (const x of [...relative(this.root, real).split("/"), ...normalize(path).split("/")]) {
      if (x.toLowerCase() === ".jharness") throw new Error(path + " is JHarness project configuration, which the agent can't change");
    }
    return this.#target(real);
  }

  remove(path: string): Target {
    const t = this.write(path);
    if (t.path === this.root) throw new Error(path + " is the workspace itself, which the agent can't delete");
    return t;
  }
}
