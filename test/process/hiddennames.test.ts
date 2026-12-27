// Ours: ways a hidden file's name, or that it is there, came out of git's messages and searches though specs 220 and 233 leave them out. Several are in the original too
// (product/differences.md).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import * as Timeouts from "../../src/config/timeouts.ts";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { resolve } from "../../src/process/executables.ts";
import type { GitOperations } from "../../src/process/gitoperations.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { search, type Search } from "../../src/process/search.ts";
import { WalkSearch } from "../../src/process/walksearch.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { boxOf, commitFile, gitIn, policyFor, repository, sh, stub, type Setup } from "../support/git.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { longestWait } from "../support/holds.ts";
import { box, failure, policyOf, runner, sandbox } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(120_000);

describe("git's names of hidden files", () => {
  let ws: string, home: string, at: Setup["sandbox"];
  beforeEach(async () => {
    const tmp = temp();
    [ws, home] = [repository(tmp + "/repo"), dir(tmp, "home")];
    at = await boxOf(ws, home);
    commitFile(ws, "a.txt", "one\n");
  });
  const git = (): Promise<GitOperations> => gitIn(ws, { sandbox: at! });
  /** What a call tells, an error too. */
  const told = async (req: Fields, ...deny: string[]): Promise<string> => {
    const hidden = policyFor(ws, home, deny), g = await git();
    let out = "";
    for (const f of [() => g.summary(req, hidden), async () => (await g.run(req, hidden)).full]) {
      try { out += await f() + "\n"; }
      catch (e) { if (!(e instanceof OperationException)) throw e; out += e.message + "\n"; }
    }
    return out;
  };

  // M1: the policy was asked about the rest of a name behind each of its line breaks, all in one go.
  test("a name of thousands of line breaks doesn't hold the thread", async () => {
    const parts = Array.from({ length: 1900 }, () => "\n").join("");
    // Such a path can't be made on the disk, but a commit can hold it.
    const name = `x/${"y\n".repeat(120)}/${parts.slice(0, 240)}z/.jharness/s.json`.replaceAll("\n\n", "\nq\n"), blob = sh(ws, "hash-object", "-w", "a.txt");
    const long = Array.from({ length: 120 }, () => name.slice(0, 250)).join("/") + "/.jharness/s.json", index = sh(ws, "write-tree");
    const p = Bun.spawnSync(["/usr/bin/git", "update-index", "--add", "-z", "--index-info"], { cwd: ws, env: { PATH: "/usr/bin:/bin" }, stdin: Buffer.from(`100644 ${blob}\t${long}\0`) });
    expect(p.exitCode, p.stderr.toString()).toBe(0);
    sh(ws, "branch", "other", sh(ws, "commit-tree", sh(ws, "write-tree"), "-p", "HEAD", "-m", "x"));
    sh(ws, "read-tree", index);
    let said = "";
    const { longest } = await longestWait(async () => { said = await told({ op: "switch", branch: "other" }); });
    expect(said).toContain("would change .jharness/ (a file hidden from the agent)");
    expect(said.length).toBeLessThan(2000);
    expect(longest).toBeLessThan(400);
  });

  // M3: a name with a backslash was asked about as if it were a path only.
  test("a name with a backslash is asked about as it is too", async () => {
    file(ws + "/prod\\eu.env", "K=canary\n");
    sh(ws, "add", "-A");
    sh(ws, "commit", "-q", "-m", "more");
    commitFile(ws, "b.txt", "x\n");
    file(ws + "/prod\\eu.env", "K=canary2\n");
    for (const req of [{ op: "show", rev: "HEAD~1" }, { op: "show", rev: "HEAD~1", stat: true }, { op: "show", rev: "HEAD:" }, { op: "diff" }, { op: "diff", rev: "HEAD~2..HEAD" }, { op: "status" }])
      expect(await told(req, "prod*.env"), JSON.stringify(req)).not.toMatch(/eu\.env|canary/);
    // And read as a path it is hidden as before.
    expect(await told({ op: "status" }, "prod/**")).not.toContain("eu.env");
  });

  // M4: git writes such names with escapes, which no glob matches.
  test("commit, switch and pull name no hidden file whose name git writes with escapes", async () => {
    const names = ["m\u00fcsteri/plan.txt", "tab\there.txt", "q\"uote.txt", "back\\slash.txt"], deny = ["m\u00fcsteri/**", "tab*", "q*", "back*"], leaks = /plan|here|uote|slash/;
    sh(ws, "switch", "-q", "-c", "other");
    for (const n of names) file(`${ws}/${n}`, "x\n");
    file(ws + "/ok.txt", "x\n");
    sh(ws, "add", "-A");
    const said = await told({ op: "commit", message: "m" }, ...deny);
    expect(said).toContain("create mode 100644 ok.txt");
    expect(said).not.toMatch(leaks);
    sh(ws, "mv", "m\u00fcsteri/plan.txt", "seen \u00fc.txt");
    expect(await told({ op: "commit", message: "a rename" }, ...deny)).not.toMatch(leaks);
    // Changes that a switch takes along are listed as "M\tNAME".
    sh(ws, "branch", "third");
    for (const n of names.slice(1)) file(`${ws}/${n}`, "y\n");
    const switched = await told({ op: "switch", branch: "third" }, ...deny);
    expect(switched).toContain("Switched to branch 'third'");
    expect(switched).not.toMatch(leaks);
  });

  // L1: in git's list of what a switch would overwrite, a name goes on behind its line break as if another began.
  test("a name with a line break is one name in a refused switch", async () => {
    sh(ws, "switch", "-q", "-c", "other");
    for (const n of ["first\nplan.txt", "tabbed\n\tplan.txt", "ok.txt"]) commitFile(ws, n, "x\n");
    sh(ws, "switch", "-q", "main");
    for (const n of ["first\nplan.txt", "tabbed\n\tplan.txt", "ok.txt"]) file(`${ws}/${n}`, "mine\n");
    const said = await told({ op: "switch", branch: "other" }, "first*", "tabbed*");
    expect(said).toContain("\tok.txt\n");
    expect(said).toContain("overwritten by checkout");
    expect(said).toContain("\t(a file hidden from the agent)\n");
    expect(said).not.toMatch(/plan|first|tabbed/);
  });

  // L2: why a listing failed went by an older check, which knew a name in quotes or as one word, and no escapes.
  test("a failed status, diff or show names no hidden file", async () => {
    const config = ws + "/.git/config", own = readFileSync(config, "utf8");
    for (const f of ["vault/my plan", ".git/modules/vault/x/config", "my plan.txt", "\\\"m\\\\303\\\\274-plan.txt\\\""]) for (const [op, command] of [["status", "status -z"], ["diff", "diff --name-only"], ["show", "show --format="]] as const) {
      writeFileSync(config, own);
      const g = await gitIn(ws, { sandbox: at!, exe: stub(ws, command, `echo "fatal: bad config line 1 in file ${f}" >&2; exit 128`) });
      const e = await failure(() => g.run({ op, ...op === "show" && { rev: "HEAD" } }, policyFor(ws, home, ["vault/**", "my plan.txt", "m\u00fc-*.txt"])));
      expect(e.message, `${op} ${f}`).toContain(`git ${op} failed (exit 128)`);
      expect(e.message, `${op} ${f}`).not.toMatch(/vault|plan/);
    }
  });

  // L3: the agent knows the name that it gave.
  test("a message keeps a name that the call gave", async () => {
    expect(await told({ op: "log", rev: "release-9" }, "release*")).toContain("release-9");
    expect(await told({ op: "log", rev: "main..release-9" }, "release*")).toContain("release-9");
    expect(await told({ op: "switch", branch: "release-9" }, "release*")).toContain("invalid reference: release-9");
    // But not one that only holds it.
    commitFile(ws, "plan b.key", "x\n");
    expect(await told({ op: "log", rev: "plan" }, "plan*")).not.toContain("plan b");
  });

  // L5: the answer told whether a hidden path was ever committed.
  test("log takes commits only, as diff does", async () => {
    commitFile(ws, "vault/k.txt", "x\n");
    const answers = await Promise.all(["HEAD:vault/k.txt", "HEAD:vault/none.txt", "HEAD~1..HEAD:vault/k.txt", "HEAD:a.txt", "HEAD^{/a}:a.txt"].map(rev => told({ op: "log", rev }, "vault/**")));
    for (const a of answers) expect(a).toContain("\"rev\" must name commits");
    expect(new Set(answers.slice(0, 2).map(a => a.replaceAll("none", "k"))).size).toBe(1);
    // Nor is a file's own name a path here, though git would take it for one where the file is there.
    expect(await told({ op: "log", rev: "vault/k.txt" }, "vault/**")).not.toMatch(/Author|commit [0-9a-f]{7}/);
    expect(await told({ op: "log", rev: "HEAD~1..HEAD" })).toContain("vault/k.txt");
    expect(await told({ op: "log", rev: "HEAD^{/a}" })).toContain("a.txt");
  });
});

describe("what a search tells of hidden files", () => {
  let root: string, mount: string, home: string, files: FilePolicy, events: Event[], all: Search[];
  beforeEach(async () => {
    const b = box();
    [root, home, mount, events] = [b.ws, b.home, dir(b.tmp, "mount"), []];
    file(root + "/a.txt", "word in a\n");
    file(root + "/creds/kube", "word in kube\nword again\n");
    file(mount + "/open.txt", "word in open\n");
    for (const n of ["prod.txt", "test.txt"]) file(`${mount}/certs/${n}`, `word in ${n}\nword again\n`);
    // One the glob names in another form of its letters, which rg doesn't match.
    for (const n of ["caf\u0065\u0301-1.txt", "caf\u0065\u0301-2.txt"]) file(`${root}/${n}`, "word in caf\n");
    const ws = new Workspace(root);
    files = new FilePolicy(ws, { mounts: [mount], deny: ["certs/*.txt", "caf\u00e9-*.txt"], home, envHidden: [root + "/creds/kube"] });
    const hides = { places: () => files.hiddenPlaces(), hidden: (p: string) => files.hidden(p) }, run = runner(await sandbox(policyOf(b)), events);
    all = [search(ws, run, Timeouts.DEFAULTS, files.denyList, () => files.mounts, hides),
      new (WalkSearch as any)(ws, 60_000, files.denyList, () => files.mounts, hides)];
  });
  const rg = resolve("rg", null) !== null;

  // M2: max and truncated counted what is then left out, so max: 1 answered whether a hidden file holds a text.
  test("hidden results count for nothing", async () => {
    for (const s of all) {
      for (const [pattern, at] of [["again", mount], ["prod", mount], ["again", root], ["in caf", root], ["kube", root]] as const)
        expect(await s.grep(pattern, at, { max: 1 }), `${s.engine} ${pattern}`).toEqual({ matches: [], truncated: false });
      expect(await s.grep("word", mount, { max: 1 }), s.engine).toMatchObject({ matches: [{ text: "word in open" }], truncated: false });
      expect(await s.grep("word", root, { max: 1 }), s.engine).toMatchObject({ matches: [{ text: "word in a" }], truncated: false });
      expect(await s.listFiles(mount, { max: 1 }), s.engine).toEqual({ files: [mount + "/open.txt"], truncated: false });
      expect(await s.listFiles(root, { max: 1 }), s.engine).toEqual({ files: ["a.txt"], truncated: false });
    }
  });
  test.skipIf(!rg)("the event's counts are those of what it shows", async () => {
    await all[0]!.grep("word", mount);
    const out = String(events.findLast(e => e.type === "process.completed")!.body["output"]), lines = out.trim().split("\n").map(l => JSON.parse(l));
    const { stats } = lines.find(l => l.type === "summary").data;
    expect([stats.matches, stats.matched_lines, stats.searches_with_match]).toEqual([1, 1, 1]);
    expect(Object.keys(stats).sort()).toEqual(["matched_lines", "matches", "searches_with_match"]);
  });
  // L4: rg still gets the exclusion.
  test.skipIf(!rg)("the start event names no hidden place", async () => {
    await all[0]!.grep("word", root);
    const args = events.findLast(e => e.type === "process.started")!.body["args"] as string[];
    expect(args.join("\n")).not.toContain("creds");
    expect(args).toContain("!(a place hidden from the agent)");
    expect((all[0] as unknown as { grepArgs(p: string, at: string): string[] }).grepArgs("word", root)).toContain("!/creds/kube");
    expect(args.length, "each exclusion is still told").toBe((all[0] as unknown as { grepArgs(p: string, at: string): string[] }).grepArgs("word", root).length);
  });
});
