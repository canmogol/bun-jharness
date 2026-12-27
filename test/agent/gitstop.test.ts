// Spec 234: what a turn stopped with Esc says of its git calls, to the user, to the agent and in turn.completed. Real git, in the real OS sandbox, on a repository
// whose branches differ in so many files that a switch is still at work when its first file has changed.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentLoop } from "../../src/agent/agentloop.ts";
import type { SubagentRunner } from "../../src/agent/subagentrunner.ts";
import { filesLine, type TurnResult } from "../../src/agent/turnstop.ts";
import type { Fields } from "../../src/events/json.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { repository, sh, tryGit } from "../support/git.ts";
import { cleanUp, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { js, jh, open, type Opened } from "./opened.ts";

afterEach(cleanUp);
setDefaultTimeout(120_000);

const FILES = 20_000, HALF = "HEAD is on main, and files may be half changed: look at ";
const name = (i: number): string => `f${String(i).padStart(5, "0")}.txt`;
let tmp: string, ws: string;
/** Branches `main`, checked out, and `other`, which differ in every file. */
beforeEach(() => {
  tmp = temp();
  ws = repository(join(tmp, "ws"));
  const commits = ["main", "other"].map(branch => `commit refs/heads/${branch}\ncommitter T <t@example.invalid> 1700000000 +0000\ndata 1\nx\n`
    + (branch === "other" ? "from refs/heads/main\n" : "")
    + Array.from({ length: FILES }, (_, i) => `M 644 inline ${name(i)}\ndata ${branch.length}\n${branch}\n`).join("") + "\n").join("");
  expect(tryGit(ws, ["fast-import", "--quiet"], commits).code).toBe(0);
  sh(ws, "reset", "-q", "--hard");
});
const opened = (...replies: string[]): Promise<Opened> => open({ tmp, replies: replies.map(js), gate: allowAll });
const holds = (file: number, text: string): boolean => { try { return readFileSync(join(ws, name(file)), "utf8") === text; } catch { return false; } };
/** Presses Esc once `when` is so. */
async function esc(s: Opened, when: () => boolean): Promise<TurnResult> {
  let ended = false;
  const turn = s.turn("go").finally(() => { ended = true; });
  await until("the point to stop at", () => when() || ended, 60_000);
  expect(ended, "the turn ended").toBeFalse();
  s.loop.interrupt();
  return turn;
}
const completed = (s: Opened): Fields => s.events.findLast(e => e.type === "turn.completed" && e.agent === "main")!.body;
const lastSaid = (l: AgentLoop): string => l.conversation.at(-1)!.content;
const calls = (s: Opened, api = "git"): number => s.of("api.call").filter(e => e["api"] === api).length;
const SWITCH = "api.git({op: 'switch', branch: 'other'})";

describe("GitStopTest", () => {
  test("escDuringASwitchSaysWhatItLeft", async () => {
    await using s = await opened(SWITCH);
    const r = await esc(s, () => holds(0, "other"));
    expect(sh(ws, "symbolic-ref", "HEAD"), "the switch was still at work").toBe("refs/heads/main");
    expect(r.notice).toBe("Stopped step 1 while git ran; git was stopped.");
    expect(r.after).toBe(HALF + "git status before you go on.");
    expect(completed(s)).toMatchObject({ notice: `${r.notice} ${r.after}`, gitMayHaveChangedFiles: true, filesChanged: 0 });
    expect(lastSaid(s.loop)).toContain(`The user stopped this code with Esc. git switch was stopped: ${HALF}api.git({op: "status"}) before you go on.`);
    expect(await s.loop.lastTurnDiff()).toBe("");
    expect(await s.loop.lastTurnNote("")).toBe(
      "The agent's git switch may have changed files in the last turn, which /diff doesn't show: look at git status and git log.");
  });

  test("escDuringASubagentsSwitchSaysItToo", async () => {
    await using s = await opened("api.spawnAgent('switch to other')", SWITCH);
    const r = await esc(s, () => holds(0, "other"));
    expect(r.notice).toBe("Stopped while sub-1 worked; it was stopped too.");
    expect(r.after).toBe(`sub-1's git switch was stopped: ${HALF}git status before you go on.`);
    expect(completed(s)["gitMayHaveChangedFiles"]).toBeTrue();
    expect(lastSaid(s.loop)).toContain("sub-1's git switch was stopped: " + HALF);
    expect(lastSaid((s.session.subagents as SubagentRunner).loopOf("sub-1")!)).toContain("Esc. git switch was stopped: " + HALF);
  });

  // What the agent's own file calls changed is still told, and what a subagent's did.
  test("escAfterASwitchWasDoneNamesIt", async () => {
    const wait = "\nconst t = Date.now(); while (Date.now() - t < 60000) {}";
    await using s = await opened(`${SWITCH};\napi.writeFile('a.txt', 'x');${wait}`, `${SWITCH};${wait}`);
    const first = await esc(s, () => existsSync(join(ws, "a.txt")) && calls(s, "writeFile") === 1);
    expect(first.notice).toBe("Stopped step 1 while its code ran.");
    expect(first.after).toBe("The file change from this turn is kept; /undo reverts it. The agent's git switch may have changed files too, which /undo doesn't revert.");
    expect(completed(s)).toMatchObject({ filesChanged: 1, gitMayHaveChangedFiles: true });
    expect(lastSaid(s.loop)).toContain("Before that its git switch had ended.");
    // The branch is there already now, so this switch changes nothing.
    const before = calls(s), second = await esc(s, () => calls(s) > before);
    expect(second.after).toBe("No files changed.");
    expect(completed(s)).not.toHaveProperty("gitMayHaveChangedFiles");
  });

  test("escDuringARestoreCountsTheFilesItChanged", async () => {
    // Of the 1,000 files a restore may change, enough take long enough.
    const mine = Buffer.alloc(300_000);
    for (let i = 0; i < 400; i++) writeFileSync(join(ws, name(i)), mine);
    await using s = await opened("api.git({op: 'restore', paths: ['.']})");
    const r = await esc(s, () => holds(0, "main")), changed = completed(s)["filesChanged"] as number;
    expect(changed, r.after).toBeGreaterThan(0);
    expect(r.after).toBe(filesLine(changed, 1));
    expect(completed(s)).not.toHaveProperty("gitMayHaveChangedFiles");
    if (changed < 400) expect(lastSaid(s.loop)).toContain(`git restore was stopped: ${changed} of 400 files`);
    expect((await s.loop.undo()).done).toBeTrue();
    for (let i = 0; i < 400; i++) expect(readFileSync(join(ws, name(i))).equals(mine), name(i)).toBeTrue();
  });

  // The copies are saved before git starts: nothing is restored without its copy, and none of them stays.
  test("escWhileCopiesAreSavedRestoresNothing", async () => {
    for (let i = 0; i < 400; i++) writeFileSync(join(ws, name(i)), Buffer.alloc(1_000_000));
    await using s = await opened("api.git({op: 'restore', paths: ['.']})");
    const r = await esc(s, () => s.of("checkpoint.saved").length > 0);
    expect(s.of("checkpoint.saved").length, "it went on to save all").toBeLessThan(400);
    expect(r).toMatchObject({ notice: "Stopped step 1 while its code ran.", after: "No files changed." });
    expect(lastSaid(s.loop)).toContain("with Esc. git restore was stopped: Nothing was changed.");
    expect(sh(ws, "status", "--porcelain", "-uno").split("\n")).toHaveLength(400);
    expect(await s.loop.lastTurnDiff()).toBe("");
    expect(readdirSync(jh(s.home, "checkpoints"), { recursive: true }).filter(n => /blobs\/\d+$/.test(String(n)))).toEqual([]);
  });

  // The call's own end is waited for, however long git takes to go: else the turn would be told without it.
  test("a git that takes its time to end is waited for", async () => {
    await using s = await opened(SWITCH);
    let was = 0;
    s.bus.subscribe(e => { if (e.type === "sandbox.run_completed" && was === 0) was = calls(s); });
    const real = s.session.services.git!.run.bind(s.session.services.git!);
    // As when git needs its two seconds and the lookups are slow too.
    s.session.services.git!.run = async (...a) => { try { return await real(...a); } finally { await Bun.sleep(3500); } };
    const r = await esc(s, () => holds(0, "other"));
    expect(was, "the call has ended before its run").toBe(1);
    expect(r.after).toContain(HALF);
  });
});
