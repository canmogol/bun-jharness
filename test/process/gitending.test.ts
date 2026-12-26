import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import * as Kin from "../../src/events/kin.ts";
import { Cancel, Interrupted } from "../../src/process/cancel.ts";
import type { Executable } from "../../src/process/executables.ts";
import { askThenKill, Child, descendants, stillRuns, type ProcessResult, type ProcessRunner, type RunOptions } from "../../src/process/runner.ts";
import { boxOf, outOfTimeAt } from "../support/git.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { failure, LINUX, processesWith, runner, script } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

afterEach(cleanUp);
setDefaultTimeout(120_000);

// Spec 232: a git that is stopped is asked to end first, so that it cleans up, and is killed when it doesn't. The stand-in git here holds a "lock" file as git holds
// its index lock. Files say how far it has got; nothing depends on timing.
let tmp: string, events: Event[], r: ProcessRunner;
beforeEach(async () => {
  tmp = temp();
  r = runner(await boxOf(tmp), events = []);
  r.waiting = outOfTimeAt(at("reached"), () => true);
});
const at = (name: string): string => `${tmp}/${name}`, there = (name: string): boolean => existsSync(at(name));
const program = (name: string, body: string): Executable => script(tmp, `cd '${tmp}'\n${body}`, name);
/** Removes its lock when it is asked to end, as git does. */
const CLEANS = "trap 'rm lock; : > cleaned; exit 143' TERM; : > lock; : > reached; sleep 60 & wait";
/** Goes on for as long as it lives, and shows it. */
const beating = (traps: string): string => `(${traps}while :; do echo x >> beats; sleep 0.05; done) & while [ ! -s beats ]; do sleep 0.05; done; `;
async function noBeat(): Promise<void> {
  const beats = statSync(at("beats")).size;
  await Bun.sleep(500); // enough for more beats if anything were left
  expect(statSync(at("beats")).size, "a child outlived git").toBe(beats);
}
/** With no sandbox around it, as on macOS, where the started process becomes git. */
const bare = (body: string): Child => new Child([program("git", body).path], { cwd: "/", env: { PATH: "/usr/bin:/bin" }, merge: true });
const run = (exe: Executable, o: RunOptions = { askFirst: true }): Promise<ProcessResult> => r.run(exe, [], tmp, 60_000, o);

describe("GitEndingTest", () => {
  test("aGitOutOfTimeIsAskedFirst", async () => {
    expect(await run(program("git", CLEANS))).toMatchObject({ timedOut: true, exitCode: -1 });
    expect([there("cleaned"), there("lock")]).toEqual([true, false]);
    expect(events.at(-1)!.body["timedOut"]).toBeTrue();
  });

  // What it still prints on its way out is kept.
  test("whatItSaysWhileEndingIsKept", async () => {
    const says = "trap 'echo ending; exit 143' TERM; echo begun; : > reached; sleep 60 & wait";
    expect((await run(program("git", says))).output).toBe("begun\nending\n");
  });

  test("soIsOneWhoseOutputIsReadApart", async () => {
    for (const each of [undefined, () => {}]) {
      for (const f of ["cleaned", "reached"]) rmSync(at(f), { force: true });
      expect((await r.runSeparate(program("git", CLEANS), [], tmp, 60_000, { askFirst: true }, each)).timedOut).toBeTrue();
      expect([there("cleaned"), there("lock")], `streamed ${each !== undefined}`).toEqual([true, false]);
    }
  });

  // Nor does the end of the session cut it short, which comes right after the last Esc.
  test("aGitTheUserStopsMayCleanUp", async () => {
    const exe = program("git", "trap ': > asked; while [ ! -e again ]; do sleep 0.05; done; rm lock; : > cleaned; exit 143' TERM;"
      + " : > lock; : > reached; sleep 60 & wait");
    r.waiting = ended => ended.then(() => true);
    const stop = new AbortController(), thrown = Cancel.by(stop.signal, () => failure(() => run(exe)));
    await until("the program", () => there("reached"));
    stop.abort();
    await until("the question", () => there("asked"));
    const ends = r.end();
    file(at("again"));
    expect(await thrown).toBeInstanceOf(Interrupted);
    expect([there("cleaned"), there("lock")]).toEqual([true, false]);
    expect(events.at(-1)!.body["cancelled"]).toBeTrue();
    await ends;
  });

  test("aGitThatDoesntEndIsKilledWithAllItStarted", async () => {
    const t0 = performance.now(), x = await run(program("git", `trap '' TERM INT HUP; ${beating("")}: > reached; while :; do sleep 1; done`));
    expect(x.timedOut).toBeTrue();
    expect(performance.now() - t0, "it isn't waited for without end").toBeLessThan(30_000);
    await noBeat();
  });

  // A git that ends leaves nothing it started behind, though its children weren't asked.
  test("whatAGitLeavesRunningIsKilled", async () => {
    expect((await run(program("git", `${beating("trap '' TERM; ")}trap 'exit 143' TERM; : > reached; sleep 60 & wait`))).timedOut).toBeTrue();
    await noBeat();
  });

  test("otherToolsAreKilledAtOnce", async () => {
    expect((await run(program("tool", CLEANS), {})).timedOut).toBeTrue();
    expect([there("cleaned"), there("lock")]).toEqual([false, true]);
    expect(await failure(() => run(program("tool", CLEANS)))).toBeInstanceOf(RangeError);
  });

  test("oneWithNothingAroundItIsAskedToo", async () => {
    const p = bare(CLEANS);
    await until("the program", () => there("reached"));
    expect(await askThenKill(p, 0)).toBeTrue();
    expect([p.alive, there("cleaned"), there("lock")]).toEqual([false, true, false]);
  });

  // Nothing may be read of a repository whose git may still be at work, so a kill that didn't work is told.
  test("oneThatDoesntGoIsTold", async () => {
    const p = { pid: 2 ** 31 - 2, alive: true, ended: new Promise<void>(() => {}), ask: () => {}, killTree: async () => {} };
    expect(await askThenKill(p, 2, { asking: 50, going: 50 })).toBeFalse();
  });
});

describe("the end of a git", () => {
  /** The run's own processes, by the unique name of its program. */
  const left = async (exe: Executable): Promise<number[]> => (await processesWith(exe.path)).filter(p => p !== process.pid);

  // One that is stopped before it is there has nothing to clean up yet, and doesn't start after all.
  test("comes in every moment of its start, and leaves nothing", async () => {
    const exe = program("git", ": > lock; trap 'rm lock; exit 143' TERM; sleep 60 & wait");
    for (const ms of [0, 1, 2, 3, 5, 8, 12, 20, 30, 50]) {
      r.waiting = async ended => { await Promise.race([ended, Bun.sleep(ms)]); return false; };
      expect((await run(exe)).timedOut).toBeTrue();
      expect(await left(exe), `after ${ms} ms`).toEqual([]);
      rmSync(at("lock"), { force: true });
    }
  });

  // With nothing around it no namespace takes along what it started: what is seen before it ends is killed, and told to the guard until then.
  test("with nothing around it takes along what it started, and the guard knows of it meanwhile", async () => {
    const p = bare(`${beating("trap '' TERM; ")}trap 'exit 143' TERM; : > reached; sleep 60 & wait`);
    await until("the program", () => there("reached"));
    const below = descendants(p.pid), ends = askThenKill(p, 0);
    expect(below.length).toBeGreaterThan(1);
    await p.ended;
    expect(Kin.allEnded(), "nothing says goodbye to the guard while one may be left").toBeFalse();
    expect(await ends).toBeTrue();
    expect(below.filter(stillRuns)).toEqual([]);
    await Kin.lastEnded();
    await noBeat();
  });

  test.if(LINUX)("counts one that has ended and that nobody has asked about yet as gone", async () => {
    const p = bare("sleep 0 & echo $! > child; exec sleep 60");
    await until("the child's end", () => there("child") && descendants(p.pid).length > 0 && descendants(p.pid).every(d => !stillRuns(d)));
    expect(readdirSync("/proc")).toContain(readFileSync(at("child"), "utf8").trim());
    await p.killTree(false);
  });
});
