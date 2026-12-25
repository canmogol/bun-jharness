import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import * as C from "../../src/host/checkpoints.ts";
import { bits, isLink, isThere, mkfifo, text, toLink, watching } from "../support/files.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";

let top = "", ws = "", root = "", cp: C.Checkpoints, events: Event[] = [];
beforeEach(() => {
  top = temp();
  ws = dir(top, "ws");
  events = [];
  const bus = new EventBus("s-cp");
  bus.subscribe(e => void events.push(e));
  root = C.rootFor(join(top, "home"), ws, "s-cp");
  cp = new C.Checkpoints(root, ws, bus, () => main(1));
});
afterEach(cleanUp);
const at = (name: string): string => join(ws, name);
const put = (name: string, content: string): string => file(at(name), content);
/** What HostApi does around a write. */
async function agentWrites(turn: number, name: string, content: string): Promise<void> {
  await cp.beforeChange(turn, at(name), name);
  put(name, content);
  await cp.afterChange(turn, at(name));
}
/** Files that hold "v0", which the agent changes to "v1" in turn 1. */
async function changed(...names: string[]): Promise<void> {
  for (const n of names) { put(n, "v0"); await agentWrites(1, n, "v1"); }
}
const elsewhere = (content: string): string => file(join(top, "outside/o"), content);
const restoredEvents = (): Event[] => events.filter(e => e.type === "checkpoint.restored");

/**
 * Restores while a race goes on: once src/<after> is back to "v0", at the next open (the next file's folder, after its type was read)
 * the folder src is renamed away and a FIFO takes its name, so that open is refused; `release` puts the folder back.
 */
async function restoreHeld(keep: number, force: boolean, after: string): Promise<C.Restore> {
  let done = false;
  const start = performance.now();
  const r = await watching(() => {
    if (done || text(at("src/" + after)) !== "v0") return;
    done = true;
    renameSync(at("src"), at("src.held"));
    mkfifo(at("src"));
  }, () => cp.restore(keep, force));
  expect(performance.now() - start).toBeLessThan(3000);
  expect(done).toBe(true);
  return r;
}
function release(): void { rmSync(at("src")); renameSync(at("src.held"), at("src")); }

describe("CheckpointsTest", () => {
  test("undoRestoresTheLastTurnAndRemovesCreatedFiles", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    await agentWrites(2, "a.txt", "v2");
    await agentWrites(2, "a.txt", "v2b");
    await agentWrites(2, "new.txt", "created");
    const r = await cp.restore(1, false);
    expect([r.done, r.restored, text(at("a.txt")), isThere(at("new.txt")), cp.turns()]).toEqual([true, ["a.txt", "new.txt"], "v1", false, [1]]);
    expect(C.message(r)).toBe("Undid turn 2. Restored a.txt, new.txt.");
    expect(restoredEvents().map(e => e.body)).toEqual([{ files: ["a.txt", "new.txt"], turns: [2], forced: false }]);
  });

  test("rewindRestoresSeveralTurns", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    await agentWrites(2, "b.txt", "b");
    await agentWrites(3, "a.txt", "v3");
    const r = await cp.restore(0, false);
    expect([r.done, r.turns, text(at("a.txt")), isThere(at("b.txt"))]).toEqual([true, [1, 2, 3], "v0", false]);
    expect(C.message(await cp.restore(0, false))).toBe("Nothing to undo.");
  });

  test("userEditsBlockUndoUnlessForced", async () => {
    await changed("a.txt");
    put("a.txt", "user edit");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, text(at("a.txt"))]).toEqual([false, ["a.txt"], "user edit"]);
    expect(C.message(r)).toContain("--force");
    expect((await cp.restore(0, true)).done).toBe(true);
    expect(text(at("a.txt"))).toBe("v0");
  });

  test("gitIsNotUndoneAndSaysSo", async () => {
    await agentWrites(1, "a.txt", "x");
    await cp.touchedGit(1, "commit");
    expect(C.message(await cp.restore(0, false))).toEndWith(" Git state was not undone (the undone turns ran git commit).");
  });

  test("largeFilesAreReportedNotSaved", async () => {
    writeFileSync(at("big.bin"), new Uint8Array(C.MAX_BYTES + 1));
    await cp.beforeChange(1, at("big.bin"), "big.bin");
    put("big.bin", "small now");
    await cp.afterChange(1, at("big.bin"));
    expect(await cp.diff(1)).toBe("big.bin: over 10 MB, no diff\n");
    const r = await cp.restore(0, false);
    expect([r.notRestorable, C.message(r)]).toEqual([["big.bin"], "Undid turn 1. No files to restore. Not restorable: big.bin. big.bin was over 10 MB, so it wasn't saved."]);
  });

  test("storageIsPrivateAndDiffShowsTheTurn", async () => {
    put("a.txt", "one\ntwo\n");
    await agentWrites(1, "a.txt", "one\nTWO\n");
    for (const [path, mode] of [["", 0o700], ["1", 0o700], ["1/blobs", 0o700], ["1/blobs/1", 0o600], ["1/manifest.json", 0o600]] as const) expect(bits(join(root, path)), path).toBe(mode);
    const sha = new Bun.CryptoHasher("sha256").update("one\nTWO\n").digest("hex");
    expect(text(join(root, "1/manifest.json"))).toBe(`{"files":[{"path":"a.txt","existed":true,"tooLarge":false,"blob":"1","after":"${sha}"}]}`);
    expect(await cp.diff(1)).toBe("--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n");
  });

  // A file the agent wrote, swapped for a link to an outside file with the same text, counts as a link, not as the outside file; /undo
  // sees a conflict, and even forced never writes through the link.
  test("aLinkInPlaceOfAWrittenFileIsAConflictAndUndoNeverWritesThroughIt", async () => {
    await changed("a.txt");
    const outside = elsewhere("v1");
    toLink(at("a.txt"), outside);
    let r = await cp.restore(0, false);
    expect([r.done, r.conflicts]).toEqual([false, ["a.txt"]]);
    r = await cp.restore(0, true);
    expect([text(outside), isLink(at("a.txt")), r.restored, r.again, cp.turns()]).toEqual(["v1", true, [], ["a.txt"], [1]]);
    expect(C.message(r)).toBe("Not undone: nothing was restored, and the turns are kept as they were. Not restored until you act: a.txt: move away the link now at a.txt."
      + " Once you have done that, run the same command again to finish.");
  });

  test("undoOfACreatedFileSwappedForALinkLeavesTheTarget", async () => {
    await agentWrites(1, "new.txt", "created");
    const outside = elsewhere("keep");
    toLink(at("new.txt"), outside);
    const r = await cp.restore(0, true);
    expect([text(outside), isLink(at("new.txt")), r.restored, r.again]).toEqual(["keep", true, [], ["new.txt"]]);
    expect(C.message(r)).toContain("new.txt: move away the link now at new.txt");
    expect(C.message(r)).not.toContain("over 10 MB");
  });

  // A file the agent wrote that has a second name (a hard link, here outside) is restored by replacing this name only.
  test("undoRestoresAFileWithASecondNameWithoutWritingTheOther", async () => {
    await changed("a.txt");
    const other = join(dir(top, "outside"), "other");
    linkSync(at("a.txt"), other);
    const r = await cp.restore(0, false);
    expect([r.done, r.restored, r.notRestorable, text(at("a.txt")), text(other)]).toEqual([true, ["a.txt"], [], "v0", "v1"]);
    expect(C.message(r)).toContain("a.txt had a second name (a hard link); only a.txt was restored, and the other name keeps the text it had.");
  });

  // A build step leaves a FIFO where the folder of 20 checkpointed files was. /diff and a forced /undo refuse those files at once, and
  // an unrelated file is still checkpointed and written afterwards.
  test("aFifoAtAFolderNameCostsNothingAndOtherFilesStillWork", async () => {
    for (let i = 0; i < 20; i++) await agentWrites(1, `src/f${i}.txt`, "v1");
    put("other.txt", "o0");
    rmSync(at("src"), { recursive: true });
    mkfifo(at("src"));
    const start = performance.now();
    expect(await cp.diff(1)).toContain("src/f0.txt: not a plain file any more, no diff\n");
    await agentWrites(2, "other.txt", "o1");
    expect((await cp.restore(1, false)).done).toBe(true);
    expect(text(at("other.txt"))).toBe("o0");
    // The files the agent created are gone with their folder, so a forced /undo has nothing to remove.
    const r = await cp.restore(0, true);
    expect([r.done, r.conflicts.length]).toEqual([true, 20]);
    expect(performance.now() - start).toBeLessThan(4000);
  });

  // The open is refused at once; /undo restores the files before it, never drops the turn while a file wasn't restored, keeps the turn
  // exactly as it was, and names what is in the way. The same /undo again, not forced, finishes it.
  test("aFifoSwappedInForAFolderDuringUndoKeepsTheTurnAsItWas", async () => {
    const names = ["src/a.txt", "src/b.txt", "src/c.txt", "src/d.txt", "src/e.txt"];
    await changed(...names);
    let r = await restoreHeld(0, false, "b.txt");
    expect([r.done, r.restored, r.again, cp.turns()]).toEqual([false, names.slice(0, 2), names.slice(2), [1]]);
    const said = C.message(r);
    for (const s of ["run the same command again", "kept as they were", "src/d.txt: move away what is now at src (it isn't a plain file)"]) expect(said).toContain(s);
    expect(said).not.toContain("--force");
    expect(restoredEvents().at(-1)!.body["again"]).toEqual(names.slice(2));
    release();
    r = await cp.restore(0, false);
    expect([r.done, names.map(n => text(at(n))), cp.turns()]).toEqual([true, names.map(() => "v0"), []]);
  });

  /** A rewind over two turns that ends in part. */
  async function partialRewindOfTwoTurns(): Promise<void> {
    put("src/a.txt", "v0");
    put("src/z.txt", "z0");
    await agentWrites(1, "src/a.txt", "v1");
    await agentWrites(2, "src/a.txt", "v2");
    await agentWrites(2, "src/z.txt", "z2");
    const r = await restoreHeld(0, false, "a.txt");
    expect([r.done, r.again]).toEqual([false, ["src/z.txt"]]);
    release();
  }

  // The next /undo (turn 2 only) sees a.txt as changed and writes nothing, so it never puts back turn 1's text; the same rewind again
  // finishes it.
  test("aPartialRewindIsKeptAsItWasAndNeverPutsBackWrongText", async () => {
    await partialRewindOfTwoTurns();
    expect([text(at("src/a.txt")), cp.turns()]).toEqual(["v0", [1, 2]]);
    let r = await cp.restore(1, false);
    expect([r.done, r.conflicts, text(at("src/a.txt")), text(at("src/z.txt"))]).toEqual([false, ["src/a.txt"], "v0", "z2"]);
    r = await cp.restore(0, false);
    expect([r.done, r.turns, text(at("src/a.txt")), text(at("src/z.txt"))]).toEqual([true, [1, 2], "v0", "z0"]);
    expect(C.message(r)).toContain("Undid turns 1, 2");
  });

  // A file left as it is (setuid) next to one not restored keeps its entry, so it doesn't show as changed.
  test("aFileLeftAsItIsKeepsItsEntry", async () => {
    await changed("src/s.txt", "src/a.txt", "src/z.txt");
    chmodSync(at("src/s.txt"), 0o4644);
    let r = await restoreHeld(0, false, "a.txt");
    expect(r.again).toEqual(["src/s.txt", "src/z.txt"]);
    release();
    r = await cp.restore(0, false);
    expect([r.done, r.conflicts, r.again, text(at("src/s.txt")), text(at("src/z.txt")), cp.turns()]).toEqual([false, [], ["src/s.txt"], "v1", "v0", [1]]);
    expect(C.message(r)).toContain("setuid");
    chmodSync(at("src/s.txt"), 0o644);
    expect((await cp.restore(0, false)).done).toBe(true);
    expect(text(at("src/s.txt"))).toBe("v0");
  });

  // A forced /undo leaves a link alone. The user then puts a plain file of their own where the link was; a plain /undo reports it as
  // changed and never overwrites it.
  test("aFileLeftAloneThatTheUserThenEditsIsNeverOverwritten", async () => {
    const outside = elsewhere("elsewhere");
    await changed("src/l.txt", "src/a.txt", "src/z.txt");
    toLink(at("src/l.txt"), outside);
    expect((await restoreHeld(0, true, "a.txt")).done).toBe(false);
    release();
    expect(isLink(at("src/l.txt"))).toBe(true);
    rmSync(at("src/l.txt"));
    put("src/l.txt", "mine");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, text(at("src/l.txt")), text(outside)]).toEqual([false, ["src/l.txt"], "mine", "elsewhere"]);
  });

  // After a partial undo the user edits a restored file and one not restored yet. A plain /undo names both as changed and writes
  // nothing; --force restores them and names the edits it overwrote.
  test("userEditsAfterAPartialUndoAreConflictsAndForceNamesThem", async () => {
    await changed("src/a.txt", "src/b.txt", "src/c.txt");
    expect((await restoreHeld(0, false, "a.txt")).again).toEqual(["src/b.txt", "src/c.txt"]);
    release();
    put("src/a.txt", "USER a");
    put("src/c.txt", "USER c");
    let r = await cp.restore(0, false);
    expect([r.done, r.conflicts, text(at("src/a.txt")), text(at("src/b.txt"))]).toEqual([false, ["src/a.txt", "src/c.txt"], "USER a", "v1"]);
    r = await cp.restore(0, true);
    expect([r.done, text(at("src/b.txt"))]).toEqual([true, "v0"]);
    expect(C.message(r)).toContain("Overwrote changes made since the agent's edit: src/a.txt, src/c.txt.");
  });

  // a.txt swapped for a link after its check and before its write: it isn't restored, so the turn is kept (its saved text stays
  // reachable); once a.txt is the agent's text again, the same /undo finishes.
  test("aFileSwappedBetweenCheckAndWriteKeepsTheTurn", async () => {
    const outside = elsewhere("elsewhere");
    await changed("a.txt", "b.txt");
    let calls = 0;
    let r = await watching(() => { if (++calls === 2) toLink(at("a.txt"), outside); }, () => cp.restore(0, false));
    expect([r.done, r.again, cp.turns(), text(outside)]).toEqual([false, ["a.txt"], [1], "elsewhere"]);
    rmSync(at("a.txt"));
    put("a.txt", "v1");
    r = await cp.restore(0, false);
    expect([r.done, text(at("a.txt")), text(at("b.txt"))]).toEqual([true, "v0", "v0"]);
  });

  // An entry with no "after" (the write failed) is undone only while the file is still as it was before.
  test("anEntryWithoutAnAfterIsAConflictOnceTheFileChanged", async () => {
    put("ro.txt", "v0");
    await cp.beforeChange(1, at("ro.txt"), "ro.txt");
    put("ro.txt", "USER EDIT");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, text(at("ro.txt"))]).toEqual([false, ["ro.txt"], "USER EDIT"]);
    put("ro.txt", "v0");
    expect((await cp.restore(0, false)).done).toBe(true);
    expect(text(at("ro.txt"))).toBe("v0");
  });

  // A file that can't be restored until the user acts is named with what to do first; the message never says a plain rerun finishes,
  // since it gives the same result.
  test("aFileOnlyTheUserCanUnblockSaysWhatToDoFirst", async () => {
    await changed("src/s.txt");
    await agentWrites(1, "src/new.txt", "created");
    chmodSync(at("src/s.txt"), 0o4644);
    rmSync(at("src/new.txt"));
    mkdirSync(at("src/new.txt"));
    let r = await cp.restore(0, false);
    expect([r.done, r.conflicts]).toEqual([false, ["src/new.txt"]]);
    expect(C.message(r)).toBe("Not undone: these files changed since the agent wrote them: src/new.txt. Even --force can't restore them until you act: src/new.txt: move away the folder now at src/new.txt.");
    for (let i = 0; i < 2; i++) {
      r = await cp.restore(0, true);
      expect([r.done, r.again, r.blocked.map(b => b.file)]).toEqual([false, ["src/s.txt", "src/new.txt"], ["src/s.txt", "src/new.txt"]]);
      const said = C.message(r);
      for (const s of ["src/s.txt: clear its setuid or setgid bit (chmod u-s,g-s src/s.txt)", "src/new.txt: move away the folder now at src/new.txt", "Once you have done that, run the same command again to finish."])
        expect(said).toContain(s);
      for (const s of ["kept as they were; run the same command again", "Not restored this time"]) expect(said).not.toContain(s);
    }
    expect(cp.turns()).toEqual([1]);
    chmodSync(at("src/s.txt"), 0o644);
    rmdirSync(at("src/new.txt"));
    expect((await cp.restore(0, false)).done).toBe(true);
    expect(text(at("src/s.txt"))).toBe("v0");
  });

  test("aLinkAtAFolderOnTheWayIsNamedAsWhatToMove", async () => {
    await changed("src/a.txt");
    renameSync(at("src"), at("src.real"));
    symlinkSync(at("src.real"), at("src"));
    const r = await cp.restore(0, true);
    expect([r.done, text(at("src.real/a.txt"))]).toEqual([false, "v1"]);
    expect(C.message(r)).toContain("src/a.txt: move away the link now at src");
    expect(C.message(r)).not.toContain("kept as they were; run the same command again");
  });

  // Turns 1 and 2 write src/a.txt, turn 2 src/z.txt; a partial /rewind 0 puts a.txt back and leaves z.txt; a forced /undo of turn 2 names
  // a.txt as overwritten without saying the user changed it.
  test("forceNeverBlamesTheUserForTextAnEarlierUndoPutBack", async () => {
    await partialRewindOfTwoTurns();
    const r = await cp.restore(1, true);
    expect([r.done, text(at("src/a.txt")), text(at("src/z.txt"))]).toEqual([true, "v1", "z0"]);
    expect(C.message(r)).toContain("Overwrote changes made since the agent's edit: src/a.txt.");
    expect(C.message(r)).not.toContain("your changes");
  });

  test("forceNamesTheUsersTextThoughATurnSavedIt", async () => {
    put("f.txt", "A");
    await agentWrites(1, "f.txt", "B");
    put("f.txt", "C");
    await agentWrites(2, "f.txt", "D");
    put("f.txt", "C");
    const r = await cp.restore(0, true);
    expect([r.done, text(at("f.txt"))]).toEqual([true, "A"]);
    expect(C.message(r)).toContain("Overwrote changes made since the agent's edit: f.txt.");
  });

  test("forceNamesADeletionThoughAKeptTurnCreatedTheFile", async () => {
    await agentWrites(1, "n.txt", "X");
    await agentWrites(2, "n.txt", "Y");
    rmSync(at("n.txt"));
    const r = await cp.restore(1, true);
    expect([r.done, text(at("n.txt"))]).toEqual([true, "X"]);
    expect(C.message(r)).toContain("Overwrote changes made since the agent's edit: n.txt.");
  });

  // An undo reads only the saved copies of the turns it undoes.
  test("aKeptTurnsMissingCopyNeverBreaksAnUndo", async () => {
    await partialRewindOfTwoTurns();
    for (const b of readdirSync(join(root, "1/blobs"))) rmSync(join(root, "1/blobs", b));
    const before = restoredEvents().length, r = await cp.restore(1, true);
    expect([r.done, text(at("src/a.txt")), text(at("src/z.txt")), restoredEvents().length]).toEqual([true, "v1", "z0", before + 1]);
  });

  // The browser can't force, so its message says to resolve the files or use --force in the terminal.
  test("theBrowsersConflictMessageSendsForceToTheTerminal", async () => {
    await changed("a.txt");
    put("a.txt", "user edit");
    const r = await cp.restore(0, false);
    expect(C.message(r)).toContain("Use --force to restore them anyway.");
    expect(C.browserMessage(r)).toBe("Not undone: these files changed since the agent wrote them: a.txt. Resolve them, or run the same command with --force in the terminal to restore them anyway.");
  });
});

describe("CheckpointPruneTest", () => {
  const DAY = 86_400_000;
  test("oldSessionsGoAndTheCurrentOneStays", async () => {
    const home = join(top, "home"), all = (d: string): string[] => [d, ...readdirSync(d, { recursive: true }).map(n => join(d, String(n)))];
    const session = (workspace: string, id: string, days: number): string => {
      const d = C.rootFor(home, workspace, id);
      file(join(d, "1/blobs/1"), "saved");
      file(join(d, "1/manifest.json"), "{}");
      for (const p of all(d)) utimesSync(p, new Date(), new Date(Date.now() - days * DAY));
      return d;
    };
    const old = session(ws, "s-old", 31), kept = [session(ws, "s-recent", 29), session(ws, "s-current", 90)];
    // A session that was old but wrote one file yesterday is still in use.
    const touched = session(ws, "s-touched", 60);
    utimesSync(join(touched, "1/blobs/1"), new Date(), new Date(Date.now() - DAY));
    // Another project's old checkpoints are not this project's to remove, and a link in the project folder is never followed.
    kept.push(touched, session(dir(top, "other"), "s-other", 400));
    const outside = dir(top, "outside");
    file(join(outside, "keep.txt"));
    utimesSync(outside, new Date(), new Date(Date.now() - 100 * DAY));
    symlinkSync(outside, join(old, "../s-link"));

    expect(await C.prune(home, ws, "s-current", 0)).toEqual({ sessions: 0, bytes: 0 });
    expect(isThere(old)).toBe(true);
    expect(await C.prune(home, ws, "s-current", 30)).toEqual({ sessions: 1, bytes: 7 });
    expect([isThere(old), ...kept.map(isThere), isThere(join(outside, "keep.txt"))]).toEqual([false, true, true, true, true, true]);
    expect(await C.prune(home, dir(top, "fresh"), "s-x", 30)).toEqual({ sessions: 0, bytes: 0 });
  });
});

describe("Checkpoints", () => {
  test("a hidden file is never named, nor its text shown", async () => {
    for (const n of ["build/.env", "build/key.pem"]) {
      put(n, "SECRET");
      await cp.beforeChange(1, at(n), n, true);
      rmSync(at(n));
      await cp.afterChange(1, at(n));
    }
    expect(await cp.diff(1)).toBe("build/(file on the deny list 1): on the deny list, no diff\nbuild/(file on the deny list 2): on the deny list, no diff\n");
    mkdirSync(at("build/.env"));
    const r = await cp.restore(0, true), everything = JSON.stringify([events, r]) + C.message(r) + text(join(root, "1/manifest.json"));
    expect(everything).not.toMatch(/\.env|key\.pem|SECRET/);
    expect(text(at("build/key.pem"))).toBe("SECRET");
  });
  // As in the original, whose diff ends in an error there.
  test("the diff of a turn that changed a file that wasn't text says so", async () => {
    writeFileSync(at("b"), Buffer.from([0xff, 0]));
    await agentWrites(1, "b", "x");
    await expect(cp.diff(1)).rejects.toThrow("b: it isn't valid UTF-8");
    expect((await cp.restore(0, false)).done).toBe(true);
    expect([...readFileSync(at("b"))]).toEqual([0xff, 0]);
  });
  // Spec 227: the agent's change of the bits is taken back; the user's stays.
  test("permission bits come back, but for the user's own", async () => {
    chmodSync(put("private", "k"), 0o600);
    await cp.beforeChange(1, at("private"), "private");
    rmSync(at("private"));
    await cp.afterChange(1, at("private"));
    await changed("a.txt");
    chmodSync(at("a.txt"), 0o755);
    expect((await cp.restore(0, false)).done).toBe(true);
    expect([bits(at("private")), bits(at("a.txt")), text(at("a.txt"))]).toEqual([0o600, 0o755, "v0"]);
  });
  test("forget, forgetUnchanged and changedSince", async () => {
    put("a", "1");
    expect(await cp.beforeChange(1, at("a"), "a")).toBe(true);
    expect(await cp.beforeChange(1, at("a"), "a")).toBe(false);
    expect(await cp.changedSince(1, at("a"))).toBe(true);
    await cp.afterChange(1, at("a"));
    expect(await cp.changedSince(1, at("a"))).toBe(false);
    put("a", "2");
    expect(await cp.changedSince(1, at("a"))).toBe(true);
    await cp.forgetUnchanged(1, at("a"));
    expect(cp.turns()).toEqual([1]);
    put("a", "1");
    await cp.forgetUnchanged(1, at("a"));
    expect([cp.turns(), isThere(join(root, "1/manifest.json")), isThere(join(root, "1/blobs/1"))]).toEqual([[], false, true]);
  });
  test("a change between two of the agent's makes the file a conflict", async () => {
    await changed("a.txt");
    put("a.txt", "user's");
    await agentWrites(1, "a.txt", "v2");
    expect((await cp.restore(0, false)).conflicts).toEqual(["a.txt"]);
    expect(await cp.changedSince(1, at("a.txt"))).toBe(true);
  });
  // Calls wait for each other: a write that begins during an undo is saved after it, in a turn that then exists.
  test("a change during an undo is saved after it", async () => {
    await changed(...Array.from({ length: 30 }, (_, i) => `f${i}`));
    const undo = cp.restore(0, false), saved = cp.beforeChange(1, at("f3"), "f3");
    expect([(await undo).done, await saved, cp.turns(), text(at("f3"))]).toEqual([true, true, [1], "v0"]);
  });
  test("an undo of large files leaves the thread free", async () => {
    const big = Buffer.alloc(8 << 20, "0123456789abcde\n");
    for (let i = 0; i < 6; i++) {
      writeFileSync(at("b" + i), big);
      await cp.beforeChange(1, at("b" + i), "b" + i);
      put("b" + i, "x");
      await cp.afterChange(1, at("b" + i));
    }
    let last = performance.now(), longest = 0;
    const timer = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 1);
    expect((await cp.restore(0, false)).done).toBe(true);
    clearInterval(timer);
    expect(readFileSync(at("b5")).equals(big)).toBe(true);
    expect(longest).toBeLessThan(150);
  });
});
