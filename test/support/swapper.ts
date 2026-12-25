// A second process that swaps files and folders in a workspace for something else, by renames, as fast as it can.
import { linkSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

/** What it swaps, given the folder it keeps its things in and the workspace. Each call is one round. */
const ROUNDS: Record<string, (i: number, stage: string, ws: string) => void> = {
  /** `f` between stage/plain and stage/fifo, `d` between a folder and the FIFO. */
  fifos(i, stage, ws) {
    const t = join(stage, "t" + i), u = join(stage, "u" + i), old = join(stage, "old" + i);
    linkSync(join(stage, i % 2 === 0 ? "plain" : "fifo"), t);
    renameSync(t, join(ws, "f"));
    if (i % 2 === 0) mkdirSync(u);
    else linkSync(join(stage, "fifo"), u);
    renameSync(join(ws, "d"), old);
    renameSync(u, join(ws, "d"));
    if (i % 2 === 0) rmSync(old);
    else rmdirSync(old);
  },
  /** The folder `d` between itself and a link to stage/outside. */
  folder(_, stage, ws) {
    const held = join(stage, "held"), out = join(stage, "l");
    symlinkSync(join(stage, "outside"), out);
    renameSync(join(ws, "d"), held);
    renameSync(out, join(ws, "d"));
    renameSync(join(ws, "d"), out);
    renameSync(held, join(ws, "d"));
    rmSync(out);
  },
  /** The file `d/f` between a plain file, a symbolic and a hard link to stage/outside/f. */
  file(i, stage, ws) {
    const t = join(stage, "t"), secret = join(stage, "outside/f");
    rmSync(t, { force: true });
    if (i % 3 === 0) symlinkSync(secret, t);
    else if (i % 3 === 1) linkSync(secret, t);
    else linkSync(join(stage, "plain"), t);
    renameSync(t, join(ws, "d/f"));
  },
  /** Both. */
  both(i, stage, ws) {
    ROUNDS["file"]!(i, stage, ws);
    ROUNDS["folder"]!(i, stage, ws);
  },
  /** Every temporary file in `d` for a link to stage/outside/f. */
  temporaries(_, stage, ws) {
    for (const n of readdirSync(join(ws, "d"))) if (n.startsWith(".jh-")) {
      const t = join(stage, "t");
      rmSync(t, { force: true });
      symlinkSync(join(stage, "outside/f"), t);
      renameSync(t, join(ws, "d", n));
    }
  },
};

/** Starts one; it has made its first round when this is done, and is gone when it is disposed of. */
export async function swapper(what: string, stage: string, ws: string): Promise<AsyncDisposable> {
  const child = Bun.spawn([process.execPath, import.meta.path, what, stage, ws], { env: {}, stdout: "pipe", stderr: "inherit" }), reader = child.stdout.getReader();
  const { value } = await reader.read();
  if (value === undefined) throw new Error("the swapper ended");
  return { async [Symbol.asyncDispose]() { child.kill("SIGKILL"); await child.exited; } };
}

if (import.meta.main) {
  const [what = "", stage = "", ws = ""] = process.argv.slice(2);
  for (let i = 0; ; i++) {
    // Raced with the tested program, which writes and deletes there too; the next round swaps again.
    try { ROUNDS[what]!(i, stage, ws); } catch { /* go on */ }
    if (i === 0) process.stdout.write("going\n");
    // The test may end without ending this one.
    if (i % 1000 === 0 && process.ppid === 1) break;
  }
}
