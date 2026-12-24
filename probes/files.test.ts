import { afterAll, beforeAll, expect, test } from "bun:test";
import { dlopen, FFIType, ptr, read as peek } from "bun:ffi";
import { closeSync, constants as c, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Policy } from "../src/policy.ts";
import { bytes, reading, remove, save } from "../src/safefs.ts";

const tmp = mkdtempSync("/var/tmp/files-"), ws = tmp + "/ws", O_PATH = 0o10000000;
beforeAll(() => {
  mkdirSync(ws + "/a/b", { recursive: true }); mkdirSync(tmp + "/out/b", { recursive: true });
  writeFileSync(ws + "/a/b/f.txt", "inside"); writeFileSync(tmp + "/out/b/f.txt", "SECRET"); writeFileSync(ws + "/.env", "SECRET");
  symlinkSync("../.env", ws + "/a/env-link"); symlinkSync(tmp + "/out", ws + "/out-link"); symlinkSync("/nowhere", ws + "/broken");
  Bun.spawnSync(["mkfifo", ws + "/pipe"]);
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test("a hidden file is refused by every spelling", () => {
  const p = new Policy(ws, [], [], []);
  for (const f of [".env", "./.env", "a/../.env", "a//../.env", ws + "/.env", "a/env-link", "a/b/../env-link"]) expect(() => p.read(f)).toThrow("deny list");
  for (const f of ["../out/b/f.txt", "/etc/passwd", "a/../../out/b/f.txt", tmp + "/out/b/f.txt"]) expect(() => p.read(f)).toThrow("outside the workspace");
  expect(() => p.read("out-link/b/f.txt")).toThrow("through a symlink");
  expect(() => p.read("broken")).toThrow("broken symlink");
  expect(p.read("a/b/f.txt").rel).toBe("a/b/f.txt");
});

test("a named pipe costs no wait", () => {
  const t = performance.now();
  expect(() => reading(ws, "pipe", () => 0)).toThrow("not a plain file");
  expect(performance.now() - t).toBeLessThan(50);
});

// Three ways to open a name inside an open folder.
const native = require("./native/openat2.node") as { openat2(dir: number, name: string, flags: number): number };
const { symbols: libc } = dlopen("libc.so.6", { syscall: { args: [FFIType.i64, FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i64 }, __errno_location: { args: [], returns: FFIType.ptr } });
const ffiOpen = (dir: number, name: string, flags: number): number => {
  const how = new BigUint64Array([BigInt(flags | 0o2000000), 0n, 0x08n | 0x04n | 0x02n]); // BENEATH, NO_SYMLINKS, NO_MAGICLINKS
  const r = Number(libc.syscall(437, dir, ptr(Buffer.from(name + "\0")), ptr(how), 24));
  return r < 0 ? -peek.i32(libc.__errno_location()!, 0) : r;
};
const root = openSync(tmp, O_PATH | c.O_DIRECTORY);
const slurp = (fd: number): string => { if (fd < 0) throw new Error("errno " + -fd); try { return bytes(fd, 0, fstatSync(fd).size).toString(); } finally { closeSync(fd); } };
const ways: Record<string, () => string> = {
  "node:fs through /proc/self/fd": () => reading(ws, "a/b/f.txt", (fd, st) => bytes(fd, 0, st.size).toString()),
  "Node-API module, openat2": () => slurp(native.openat2(root, "ws/a/b/f.txt", c.O_RDONLY | c.O_NONBLOCK)),
  "bun:ffi, openat2": () => slurp(ffiOpen(root, "ws/a/b/f.txt", c.O_RDONLY | c.O_NONBLOCK)),
};
/** Checks each folder on the way for links and then opens by path: what a program without such an open would do. */
const naive = (): string => {
  for (const d of ["a", "a/b", "a/b/f.txt"]) if (lstatSync(join(ws, d)).isSymbolicLink()) throw new Error("a link");
  return readFileSync(ws + "/a/b/f.txt", "utf8");
};

test("while another process swaps a folder for a link, nothing outside is ever read, written or deleted", async () => {
  const swap = Bun.spawn(["python3", "-I", "-c", `
import ctypes, os, sys
ws, out = sys.argv[1:]
c = ctypes.CDLL(None, use_errno=True)
os.symlink(out, ws + "/link")
while True: # RENAME_EXCHANGE: "a" always exists, now the folder and now the link
    if c.renameat2(-100, (ws + "/a").encode(), -100, (ws + "/link").encode(), 2): sys.exit(os.strerror(ctypes.get_errno()))
`, ws, tmp + "/out"], { stderr: "inherit" });
  await Bun.sleep(200);
  const report: Record<string, object> = {};
  for (const [name, f] of [...Object.entries(ways), ["check, then open by path (control)", naive] as const]) {
    const n = { inside: 0, refused: 0, outside: 0 };
    for (const end = performance.now() + 2500; performance.now() < end; ) {
      try { n[f() === "inside" ? "inside" : "outside"]++; } catch { n.refused++; }
    }
    report[name] = n;
    if (name.includes("control")) expect(n.outside).toBeGreaterThan(0); // the attack is real
    else { expect(n.outside).toBe(0); expect(n.inside).toBeGreaterThan(0); expect(n.refused).toBeGreaterThan(0); }
  }
  let wrote = 0, refused = 0;
  for (const end = performance.now() + 2500; performance.now() < end; ) {
    try { save(ws, "a/b/new.txt", Buffer.from("x")); remove(ws, "a/b/new.txt"); wrote++; } catch { refused++; }
    if (lstatSync(tmp + "/out/b/new.txt", { throwIfNoEntry: false })) throw new Error("a file was written outside");
  }
  report["write and delete through /proc/self/fd"] = { done: wrote, refused };
  expect(wrote).toBeGreaterThan(0);
  expect(refused).toBeGreaterThan(0);
  expect(swap.exitCode).toBeNull(); // it swapped until the end
  swap.kill();
  await swap.exited;
  expect(readFileSync(tmp + "/out/b/f.txt", "utf8")).toBe("SECRET");
  console.log(report);
}, 30_000);

test("what an open costs", () => {
  if (lstatSync(ws + "/a").isSymbolicLink()) { rmSync(ws + "/a"); Bun.spawnSync(["mv", "-T", ws + "/link", ws + "/a"]); }
  const us: Record<string, number> = {};
  for (const [name, f] of [...Object.entries(ways), ["readFileSync by path", () => readFileSync(ws + "/a/b/f.txt", "utf8")] as const]) {
    for (let i = 0; i < 2000; i++) f();
    const t = performance.now();
    for (let i = 0; i < 10000; i++) f();
    us[name] = Math.round((performance.now() - t) * 10) / 100;
  }
  console.log("µs for each file read, three folders deep", us);
});
