// Step C, processes: a build tool in bubblewrap, with files bound by descriptor, hidden files, and no network but a forwarder
// to the host proxy's Unix socket (JHarness's ChildSandbox, ReadsDescriptors and ProxyBridge).
import { closeSync, constants as c, existsSync, fstatSync, lstatSync, openSync, readdirSync, readlinkSync } from "node:fs";
import { join, relative } from "node:path";
import type { Policy } from "../src/policy.ts";

export interface Run {
  policy: Policy;
  readOnly: string[];
  tmp: string;
  proxy?: { socket: string; userinfo: string; bridge: string };
  env: Record<string, string>;
  timeoutMs: number;
  argv: string[];
}
export interface Outcome { code: number | null; output: string; timedOut: boolean; ms: number }

const O_PATH = 0o10000000;
/** Opens an absolute path folder by folder, no link followed: only a plain file or folder, as a descriptor to bind. */
export function openPlain(path: string): number {
  let fd = openSync("/", O_PATH | c.O_DIRECTORY);
  const names = path.split("/").filter(Boolean);
  names.forEach((name, i) => {
    const next = ((): number => { try { return openSync(`/proc/self/fd/${fd}/${name}`, O_PATH | c.O_NOFOLLOW | (i < names.length - 1 ? c.O_DIRECTORY : 0)); } finally { closeSync(fd); } })();
    fd = next;
  });
  const st = fstatSync(fd);
  if (st.isFile() || st.isDirectory()) return fd;
  closeSync(fd);
  throw new Error(path + " is no plain file or folder");
}

function hidden(p: Policy): { files: string[]; folders: string[] } {
  const r = { files: [] as string[], folders: [] as string[] };
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const at = join(dir, e.name);
      if (e.name === ".git") continue; // the child may read git's data, as in JHarness, but not change it
      if (p.denied(relative(p.root, at))) (e.isDirectory() ? r.folders : r.files).push(at);
      else if (e.isDirectory()) walk(at);
    }
  };
  walk(p.root);
  return r;
}

export async function run(r: Run): Promise<Outcome> {
  const ws = r.policy.root, fds: number[] = [];
  const a = ["--die-with-parent", "--new-session", "--unshare-all", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"];
  try {
    for (const l of ["/bin", "/lib", "/lib64", "/sbin"]) if (lstatSync(l, { throwIfNoEntry: false })?.isSymbolicLink()) a.push("--symlink", readlinkSync(l), l);
    const bind = (path: string, at = path): void => { fds.push(openPlain(path)); a.push("--ro-bind-fd", String(2 + fds.length), at); }; // stdio[3] and up
    for (const p of ["/usr", ...r.readOnly]) bind(p);
    a.push("--bind", ws, ws, "--bind", r.tmp, r.tmp);
    for (const d of [".git", ".jharness"]) if (existsSync(join(ws, d))) bind(join(ws, d));
    const h = hidden(r.policy);
    for (const f of h.files) a.push("--ro-bind", "/dev/null", f);
    for (const d of h.folders) a.push("--tmpfs", d, "--remount-ro", d);
    const env: Record<string, string> = { PATH: "/usr/bin:/bin", HOME: r.tmp, TMPDIR: r.tmp, ...r.env };
    let argv = r.argv;
    if (r.proxy) {
      bind(r.proxy.bridge, "/run/bridge");
      a.push("--bind", r.proxy.socket, "/run/proxy.sock");
      argv = ["/run/bridge", "/run/proxy.sock", ...argv];
      for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) env[k] = `http://${r.proxy.userinfo}@127.0.0.1:3128`;
    }
    const t = performance.now();
    // An argv list, never a shell; the child gets this environment and these descriptors and no others.
    const p = Bun.spawn(["/usr/bin/bwrap", ...a, "--remount-ro", "/", "--chdir", ws, "--", ...argv], { env, cwd: "/", stdio: ["ignore", "pipe", "pipe", ...fds] as ["ignore", "pipe", "pipe"] });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; p.kill("SIGKILL"); }, r.timeoutMs); // bubblewrap's pid namespace dies with it
    const tail = new Tail();
    const read = async (s: ReadableStream<Uint8Array>): Promise<void> => { for await (const b of s) tail.add(b); };
    await Promise.race([Promise.all([read(p.stdout), read(p.stderr), p.exited]), p.exited.then(() => Bun.sleep(1000))]);
    clearTimeout(timer);
    return { code: p.exitCode, output: tail.text(), timedOut, ms: performance.now() - t };
  } finally {
    for (const f of fds) closeSync(f);
  }
}

/** The last 30,000 bytes of a child's output. */
class Tail {
  #b: Uint8Array[] = [];
  #n = 0;
  add(b: Uint8Array): void {
    this.#b.push(b);
    this.#n += b.length;
    while (this.#n - this.#b[0]!.length >= 30000) this.#n -= this.#b.shift()!.length;
  }
  text(): string { return Buffer.concat(this.#b).subarray(-30000).toString("utf8"); }
}
