// How api.code writes the files of a plan and puts them back: a renamed file's text is somewhere at every moment, and never removed for a text that didn't come
// back. The plans are given here, so no language server is needed.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Clock } from "../../src/engine/engine.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { message, type Checkpoints } from "../../src/host/checkpoints.ts";
import { hostApi } from "../../src/host/hostapi.ts";
import { isThere, text } from "../support/files.ts";
import { Fixture } from "../support/fixture.ts";
import { cleanUp } from "../support/help.ts";

setDefaultTimeout(60_000);
let fx: Fixture, cp: Checkpoints;
beforeEach(async () => { fx = await Fixture.create(); cp = fx.checkpoints(); });
afterEach(() => { for (const d of ["", "p", "q", "o"]) if (isThere(fx.path(d))) chmodSync(fx.path(d), 0o755); fx.close(); cleanUp(); });

interface Change { path: string; before: string | null; after: string | null; from?: string }
const read = (p: string): string | null => isThere(fx.path(p)) ? text(fx.path(p)) : null;
const write = (p: string, s: string): void => writeFileSync(fx.path(p), s);
const call = async (method: string, args: string[], more: Partial<ApiServices> = {}): Promise<{ value?: string; error?: string }> =>
  JSON.parse(await hostApi(fx.services(undefined, { checkpoints: cp, ...more }))(method, args, new Clock(), new AbortController().signal));
/** Writes the plan as api.code does a rename's; the error, or null. */
async function plan(...changes: Change[]): Promise<string | null> {
  const edit = { op: "rename", server: "fake", title: "rename", unchanged: [], note: null, commandName: null, commandTitle: null,
    plan: { edits: 1, changes: changes.map(({ path, before, after, from }) => ({ path: fx.path(path), before, after, edits: 1, movedFrom: from === undefined ? null : fx.path(from) })) } };
  const code = { rename: async () => edit, applied: async () => {} } as unknown as NonNullable<ApiServices["code"]>;
  return (await call("code", [JSON.stringify({ op: "rename", path: changes[0]!.path, symbol: "x", newName: "y" })], { code })).error ?? null;
}
const onSaved = (rel: string, f: () => void): void => fx.bus.subscribe(e => { if (e.type === "checkpoint.saved" && e.body["path"] === rel) f(); });
/** Every file of the workspace but git's and the fixture's. */
const files = (dir = ""): Record<string, string> => Object.assign({}, ...readdirSync(fx.path(dir), { withFileTypes: true })
  .filter(d => ![".git", ".jharness", "src"].includes(d.name)).map(d => d.isDirectory() ? files(join(dir, d.name)) : { [join(dir, d.name)]: read(join(dir, d.name))! }));
/** Runs `look` before and after each step of the bookkeeping, between which the files change. */
function atEveryStep(look: (step: string) => void): void {
  for (const m of ["beforeChange", "afterChange", "moved"] as const) {
    const was = (cp[m] as (...a: unknown[]) => Promise<unknown>).bind(cp);
    (cp as unknown as Record<string, unknown>)[m] = async (...a: unknown[]) => { look("before " + m); const r = await was(...a); look("after " + m); return r; };
  }
}

describe("a plan's files", () => {
  const PLANS: [string, Change[]][] = [
    ["a rename", [{ path: "a", before: "A", after: null }, { path: "b", before: null, after: "A", from: "a" }]],
    ["a chain", [{ path: "a", before: "A", after: null }, { path: "b", before: "B", after: "A", from: "a" }, { path: "c", before: "C", after: "B", from: "b" },
      { path: "d", before: null, after: "C", from: "c" }]],
    ["a swap", [{ path: "a", before: "A", after: "B", from: "b" }, { path: "b", before: "B", after: "A", from: "a" }]],
    ["a ring with a file that leaves it", [{ path: "a", before: "A", after: "B", from: "b" }, { path: "b", before: "B", after: "C", from: "c" },
      { path: "c", before: "C", after: "A", from: "a" }, { path: "d", before: null, after: "C", from: "c" }, { path: "e", before: "E", after: null },
      { path: "f", before: null, after: "E", from: "e" }]],
    ["a file renamed to its own name", [{ path: "a", before: "A", after: "A", from: "a" }]],
  ];
  const begin = (changes: readonly Change[]): Record<string, string> => Object.fromEntries(changes.flatMap(c => c.before === null ? [] : [[c.path, c.before]]));
  for (const [what, changes] of PLANS) test(`${what}: every text is somewhere at every step, and /undo brings all back`, async () => {
    const before = begin(changes), wanted = Object.values(before);
    for (const [p, s] of Object.entries(before)) write(p, s);
    let steps = 0;
    atEveryStep(step => { steps++; const there = Object.values(files()); for (const s of wanted) expect(there, step).toContain(s); });
    expect(await plan(...changes)).toBeNull();
    expect(files()).toEqual(Object.fromEntries(changes.flatMap(c => c.after === null ? [] : [[c.path, c.after]])));
    expect(steps).toBeGreaterThan(4);
    const r = await cp.restore(0, false);
    expect(r.done, message(r)).toBe(true);
    expect(files()).toEqual(before);
  });
  for (const [what, changes] of PLANS) test(`${what}: a failure at any file puts all back`, async () => {
    const before = begin(changes);
    for (const at of [...changes.map(c => c.path), "x"]) {
      for (const p of Object.keys(files())) rmSync(fx.path(p));
      for (const [p, s] of Object.entries(before)) write(p, s);
      cp = fx.checkpoints();
      const was = cp.beforeChange.bind(cp);
      cp.beforeChange = (turn, file, ...more) => file === fx.path(at) ? Promise.reject(new Error("no room")) : was(turn, file, ...more);
      expect(await plan(...changes, { path: "x", before: null, after: "X" }), at).toContain("no room");
      expect(files(), at).toEqual(before);
      expect((await cp.restore(0, false)).done, at).toBe(true);
      expect(files(), at).toEqual(before);
    }
  });

  test("a renamed file stays when someone else put another at its old name", async () => {
    await call("writeFile", ["p/a", "agent"]);
    write("p/a", "agent mine");
    onSaved("x", () => { write("x", "theirs"); write("p/a", "stub"); });
    expect(await plan({ path: "p/a", before: "agent mine", after: null }, { path: "o/b", before: null, after: "agent mine", from: "p/a" },
      { path: "x", before: null, after: "X" })).toEndWith("appeared while the edit waited); o/b stays, as only it has the text that p/a had before the edit");
    expect([read("p/a"), read("o/b")]).toEqual(["stub", "agent mine"]);
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, r.only], message(r)).toEqual([false, ["p/a", "o/b"], [{ file: "o/b", from: "p/a" }]]);
  });
  /** The first old name is removed; right before the second goes, `wrong` keeps that one from going and the first from coming back. */
  async function halfWay(wrong: () => void): Promise<string | null> {
    for (const f of ["p/a", "q/b"]) await call("writeFile", [f, "agent"]);
    write("p/a", "agent mine");
    let removed = 0;
    const was = cp.beforeChange.bind(cp);
    cp.beforeChange = async (turn, file, ...more) => {
      const r = await was(turn, file, ...more);
      if (file === fx.path("q/b") && removed++ === 0) { expect(read("p/a")).toBeNull(); chmodSync(fx.path("q"), 0o555); wrong(); }
      return r;
    };
    const error = await plan({ path: "p/a", before: "agent mine", after: null }, { path: "o/a", before: null, after: "agent mine", from: "p/a" },
      { path: "q/b", before: "agent", after: null }, { path: "o/b", before: null, after: "agent", from: "q/b" });
    for (const d of ["p", "q"]) chmodSync(fx.path(d), 0o755);
    expect([read("o/a"), read("q/b"), read("o/b")]).toEqual(["agent mine", "agent", null]);
    return error;
  }
  test("a renamed file stays when its old name can't be written any more", async () => {
    const error = await halfWay(() => chmodSync(fx.path("p"), 0o555));
    expect(error).toEndWith("; these couldn't be put back: p/a; /undo has their checkpoints;"
      + " o/a stays, as only it has the text that p/a had before the edit");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts], message(r)).toEqual([false, ["o/a"]]);
  });
  test("a renamed file stays when someone put another at the name it had, after that was removed", async () => {
    const error = await halfWay(() => write("p/a", "stub"));
    expect(error).toEndWith("; the other files it touched were put back; someone else put something at these names after the edit removed them, and it stays: p/a;"
      + " o/a stays, as only it has the text that p/a had before the edit");
    expect(read("p/a")).toBe("stub");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts], message(r)).toEqual([false, ["p/a", "o/a"]]);
  });
  test("two swapped names that can't be put back keep both texts, and the error says where", async () => {
    write("a", "A mine");
    write("b", "B mine");
    write("c", "C");
    onSaved("c", () => { for (const f of ["a", "b", "c"]) write(f, "changed since"); });
    const error = await plan({ path: "a", before: "A mine", after: "B mine", from: "b" }, { path: "b", before: "B mine", after: "A mine", from: "a" },
      { path: "c", before: "C", after: null }, { path: "d", before: null, after: "C", from: "c" });
    const spare = Object.keys(files()).find(f => f.startsWith(".jh-"))!;
    expect(read(spare)).toBe("A mine");
    expect(error).toContain(`were left with both changes: b, a; d stays, as only it has the text that c had before the edit; ${spare} has the text that a had`);
  });
});

/** Another program that acts as soon as a file changes, before the record of the change. */
describe("what someone changes right after the agent", () => {
  const theirs = (rel: string, f: () => void): void => {
    const was = cp.afterChange.bind(cp);
    let once = true;
    cp.afterChange = (turn, file, left) => { if (once && file === fx.path(rel)) { once = false; f(); } return was(turn, file, left); };
  };
  const named = async (...files: string[]): Promise<void> => {
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts], message(r)).toEqual([false, files]);
  };
  test("a write", async () => { theirs("a", () => write("a", "agent, formatted")); await call("writeFile", ["a", "agent"]); await named("a"); });
  test("its permission bits, then another write", async () => {
    theirs("a", () => chmodSync(fx.path("a"), 0o700));
    await call("writeFile", ["a", "agent"]);
    await call("writeFile", ["a", "agent 2"]);
    await named("a");
  });
  test("a deletion", async () => { write("a", "v0"); theirs("a", () => write("a", "theirs")); await call("deleteFile", ["a"]); await named("a"); });
  test("both ends of a move", async () => {
    write("a", "v0");
    theirs("b", () => write("b", "v0, formatted"));
    await call("moveFile", ["a", "b"]);
    await named("b");
    await cp.restore(0, true);
    theirs("a", () => write("a", "theirs"));
    await call("moveFile", ["a", "b"]);
    await named("a");
  });
  test("a rename by a language server", async () => {
    write("a", "v0");
    theirs("b", () => write("b", "v0, formatted"));
    expect(await plan({ path: "a", before: "v0", after: null }, { path: "b", before: null, after: "v0", from: "a" })).toBeNull();
    await named("b");
  });
});
