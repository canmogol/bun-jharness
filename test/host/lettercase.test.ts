import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import * as P from "../../src/events/paths.ts";
import { sameFile } from "../../src/host/api/files.ts";
import { Checkpoints, message, stampOf, type Restore } from "../../src/host/checkpoints.ts";
import { same } from "../../src/security/spelling.ts";
import { isThere, text } from "../support/files.ts";
import { Fixture } from "../support/fixture.ts";
import { cleanUp, mode } from "../support/help.ts";

setDefaultTimeout(60_000);
const HOW = "; to change only the letter case of a name, move the file to another name first, then to the new one";

/**
 * Spec 234: a file whose name gets another letter case. On a disk that ignores case (macOS) both names are one entry of the folder, and these tests see that
 * disk's own behaviour; on another, `disk` finds files for /undo as such a disk does, which shows what /undo does there. Only macOS shows the
 * rest: that the api refuses the move to the other letter case (aMoveToAnotherLetterCaseOfItsNameSaysHow), what git's restore does to such a name
 * (gitsSpellingIsntTakenForTheAgentsFile), and that the disk gives a file's real name (`#named` in checkpoints.ts), which all of them need there.
 */
describe("LetterCaseTest", () => {
  let fx: Fixture, root: string, cp: Checkpoints, ignoresCase: boolean;
  beforeEach(async () => {
    fx = await Fixture.create();
    ({ root } = fx);
    cp = new Checkpoints(join(fx.home, ".jharness/checkpoints/s-234"), root, fx.bus, fx.origin, disk);
    ignoresCase = isThere(fx.path("SRC/app.JAVA"));
    chmodSync(fx.write("price.js", "text\n"), 0o700);
  });
  afterEach(() => { fx.close(); cleanUp(); });

  /** Where a disk that ignores case finds a path: the entry whose name, and whose folders' names, spell the same. */
  function disk(p: string): string {
    if (ignoresCase || !P.startsWith(p, root) || p === root) return p;
    const folder = disk(dirname(p)), name = p.slice(p.lastIndexOf("/") + 1), at = join(folder, name);
    if (isThere(at) || !isThere(folder)) return at;
    const found = readdirSync(folder).find(n => same(n, name));
    return found === undefined ? at : join(folder, found);
  }
  const services = (): ReturnType<Fixture["services"]> => fx.services(undefined, { checkpoints: cp });
  const js = (code: string): Promise<string> => fx.ok(code, services()), refused = (code: string): Promise<string> => fx.fails(code, services());
  /** The files of the folder, but for the fixture's. */
  const names = (): string[] => readdirSync(root, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name).sort();
  const isBack = (): void => expect([names(), text(fx.path("price.js")), mode(fx.path("price.js"))]).toEqual([["price.js"], "text\n", "700"]);
  const undo = async (keep: number, force = false): Promise<Restore> => {
    const r = await cp.restore(keep, force);
    expect(r.done, message(r)).toBe(true);
    return r;
  };
  /** It stops first, as the old name seems changed since; nothing is touched. Forced, it is all back. */
  const stopsThenForced = async (keep: number): Promise<void> => {
    const before = names();
    expect((await cp.restore(keep, false)).done).toBe(false);
    expect(names()).toEqual(before);
    await undo(keep, true);
  };
  /** By a third name, as a plain move may take the two names for one file and do nothing. */
  const spell = (from: string, to: string): void => { renameSync(fx.path(from), fx.path("between.tmp")); renameSync(fx.path("between.tmp"), fx.path(to)); };
  const TWO_MOVES = "api.moveFile('price.js', 'tmp.js'); api.moveFile('tmp.js', 'Price.js');";

  test("aMoveToAnotherLetterCaseOfItsNameSaysHow", async () => {
    expect(sameFile(fx.path("Price.js"), fx.path("price.js"))).toBe("from and to are the same file" + HOW);
    if (!ignoresCase) {
      await js("api.moveFile('price.js', 'Price.js')");
      expect(names()).toEqual(["Price.js"]);
      return;
    }
    expect(await refused("api.moveFile('price.js', 'Price.js')")).toContain("from and to are the same file" + HOW);
    expect(cp.turns()).toEqual([]);
    isBack();
  });
  /** The way round helps none of these: they are the very name, another normalization of it, or a link. */
  test("anyOtherMoveToTheSameFileIsRefusedAsBefore", async () => {
    const file = fx.path("price.js"), said = "from and to are the same file";
    expect(sameFile(file, file)).toBe(said);
    expect(sameFile(fx.path("cafe\u0301.js"), fx.path("caf\u00e9.js"))).toBe(said);
    expect(await refused("api.moveFile('price.js', 'price.js')")).toContain(said);
    for (const link of ["link.js", ...ignoresCase ? [] : ["Price.js"]]) {
      symlinkSync(file, fx.path(link));
      const error = await refused(`api.moveFile('price.js', '${link}')`);
      expect(error).toContain(said);
      expect(error).not.toContain(HOW);
    }
    linkSync(file, fx.path("second.js"));
    expect(await refused("api.moveFile('price.js', 'second.js')")).toContain("already exists");
  });
  /** The two moves the message names. The new name must go before the old one is back, or the file goes with it. */
  test("twoMovesInOneTurnAreUndone", async () => {
    await js(TWO_MOVES);
    expect(names()).toEqual(["Price.js"]);
    expect((await undo(0)).restored).toEqual(["tmp.js", "price.js", "Price.js"]);
    isBack();
  });
  test("twoMovesInTwoTurnsAreUndone", async () => {
    for (const atOnce of [false, true]) {
      fx.turn = 1;
      await js("api.moveFile('price.js', 'tmp.js')");
      fx.turn = 2;
      await js("api.moveFile('tmp.js', 'Price.js')");
      if (!atOnce) {
        await undo(1);
        expect(names()).toEqual(["tmp.js"]);
      }
      await undo(0);
      isBack();
    }
  });
  test("twoMovesAndAnEditAreUndone", async () => {
    await js(TWO_MOVES + " api.writeFile('Price.js', 'edited\\n')");
    await stopsThenForced(0);
    isBack();
  });
  /** With the same text the old name seems back already; with another it seems changed since. */
  test("aFileMadeUnderTheOtherSpellingAfterADeleteIsUndone", async () => {
    await js("api.deleteFile('price.js'); api.writeFile('Price.js', 'text\\n')");
    chmodSync(fx.path("Price.js"), 0o700);
    await cp.afterChange(1, fx.path("Price.js"));
    await undo(0);
    isBack();
    await js("api.deleteFile('price.js'); api.writeFile('Price.js', 'another\\n')");
    await stopsThenForced(0);
    isBack();
  });
  /** The files of a folder whose name got another letter case. The folder may keep the new one; the files are all there. */
  test("aFolderSpelledAnewLosesNoFile", async () => {
    fx.write("lib/a.js", "a\n");
    fx.write("lib/b.js", "b\n");
    await js("['a', 'b'].forEach(n => api.moveFile('lib/' + n + '.js', 'tmp/' + n + '.js'));");
    rmdirSync(fx.path("lib"));
    await js("['a', 'b'].forEach(n => api.moveFile('tmp/' + n + '.js', 'Lib/' + n + '.js'));");
    await undo(0);
    for (const n of ["a", "b"]) expect(text(disk(fx.path(`lib/${n}.js`)))).toBe(n + "\n");
  });
  /** git's restore of the folder gives the file its index's name again, which the agent's new name then leads to. */
  test("gitsSpellingIsntTakenForTheAgentsFile", async () => {
    const git = (...args: string[]): void => expect(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode).toBe(0);
    git("add", "price.js");
    git("commit", "-q", "-m", "price");
    await js(TWO_MOVES);
    if (ignoresCase) {
      // git leaves a file alone, its name too, while the text is the index's; and in the turn of the moves api.git doesn't restore it, as it can't tell whose
      // change it is.
      await js("api.writeFile('Price.js', 'edited\\n')");
      fx.turn = 2;
      await js("api.git({op: 'restore', paths: ['.']})");
    } else {
      const p = fx.path("Price.js"), before = new Map([[p, stampOf(p)]]);
      await cp.beforeChange(1, p, "Price.js");
      spell("Price.js", "price.js");
      await cp.settle(1, before, new Set());
    }
    expect(names()).toEqual(["price.js"]);
    await stopsThenForced(0);
    isBack();
  });
  /** A spelling the user gave the file since: whose it is isn't known, so it isn't removed unasked. */
  test("theUsersSpellingIsAConflict", async () => {
    await js(TWO_MOVES);
    spell("Price.js", "PRICE.js");
    await stopsThenForced(0);
    isBack();
    fx.turn = 2;
    await js("api.writeFile('New.js', 'new\\n')");
    spell("New.js", "new.js");
    const r = await cp.restore(1, false);
    expect([r.done, r.conflicts], message(r)).toEqual([false, ["New.js"]]);
    expect(text(fx.path("new.js"))).toBe("new\n");
  });
  /** Run again, an undo that couldn't finish finds the old name back, which the new one leads to now. */
  test("anUndoThatStoppedPartWayIsFinished", async () => {
    fx.write("other.js", "other\n");
    await js(TWO_MOVES + " api.deleteFile('other.js')");
    mkdirSync(fx.path("other.js"));
    expect((await cp.restore(0, true)).done, "a folder is in the way").toBe(false);
    isBack();
    rmdirSync(fx.path("other.js"));
    await undo(0, true);
    expect(text(fx.path("other.js"))).toBe("other\n");
    rmSync(fx.path("other.js"));
    isBack();
  });
});
