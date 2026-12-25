import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { DenyList } from "../../src/security/denylist.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { Executable, resolve } from "../../src/process/executables.ts";
import { hidden } from "../../src/process/hiding.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { NO_GRANTS } from "../../src/process/policy.ts";
import { BLOCKED, clip, GRANTS, grantsFor, inBuildFolder, RipgrepSearch, search, type Search } from "../../src/process/search.ts";
import { MAX_FILE_BYTES, WalkSearch } from "../../src/process/walksearch.ts";
import { FILES, RG_ALSO_FINDS, TABLE } from "../support/denytable.ts";
import { gitIn, repository, sh } from "../support/git.ts";
import { cleanUp, dir, file, link } from "../support/help.ts";
import { box, failure, policyOf, runner, sandbox, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(120_000);

const RG = resolve("rg", null), NONE = new DenyList([]);
let b: Box, ws: Workspace;
const rg = async (deny = NONE, exe = RG!): Promise<RipgrepSearch> => new RipgrepSearch(runner(await sandbox(policyOf(b))), exe, ws, 60_000, deny);
/** Both engines, or the one that is here. */
const engines = async (deny = NONE): Promise<Search[]> => [new WalkSearch(ws, deny), ...RG ? [await rg(deny)] : []];
beforeEach(() => { b = box(); ws = new Workspace(b.ws); });
const refused = async (call: () => unknown): Promise<string> => { const e = await failure(call); expect(e).toBeInstanceOf(OperationException); return e.message;
  };
/** Runs it while nobody may read the folders. */
async function locked(folders: string[], call: () => Promise<void>): Promise<void> {
  for (const d of folders) chmodSync(d, 0);
  try { await call(); }
  finally { for (const d of folders) chmodSync(d, 0o700); }
}

describe("SearchTest", () => {
  beforeEach(() => {
    const files = { "src/main/App.java": "class App {\n  // TODO fix\n  void run() {}\n}\n", "src/main/Util.java": "class Util { /* todo later */ }\n",
      "README.md": "# Readme\nTODO: docs\n", ".hidden/secret.txt": "TODO hidden\n",
      "bin.dat": "TODO\0\x01\x02", "keys/server.pem": "TODO secret key\n" };
    for (const [f, text] of Object.entries(files)) file(`${ws.root}/${f}`, text);
  });
  const APP = "src/main/App.java", UTIL = "src/main/Util.java";
  async function sameShape(s: Search): Promise<void> {
    const all = await s.grep("TODO", ws.root, { max: 100 });
    expect(all).toEqual({ matches: [{ path: "README.md", line: 2, text: "TODO: docs" }, { path: APP, line: 2, text: "  // TODO fix" }], truncated: false });
    expect((await s.grep("todo", ws.root + "/src", { glob: "*.java", ignoreCase: true })).matches.map(m => m.path)).toEqual([APP, UTIL]);
    expect(await s.grep("TODO", ws.root, { max: 1 })).toMatchObject({ matches: [{ path: "README.md" }], truncated: true });
    expect((await s.grep("TODO", ws.root + "/README.md")).matches.length).toBe(1);
    expect((await s.grepOutside("TODO", ["src", "none"], 100)).matches.map(m => m.path)).toEqual(["README.md"]);
    expect((await s.grepOutside("class", ["App.java", "none"], 1)).matches.length).toBe(1); // folders, not files, of that name
    expect(await s.listFiles(ws.root)).toEqual({ files: ["README.md", "bin.dat", APP, UTIL], truncated: false });
    expect((await s.listFiles(ws.root + "/src", { glob: "*.java" })).files).toEqual([APP, UTIL]);
    expect((await s.listFiles(ws.root, { glob: "!*.java" })).files).toEqual(["README.md", "bin.dat"]);
    expect(await s.listFiles(ws.root, { max: 2 })).toEqual({ files: ["README.md", "bin.dat"], truncated: true });
  }
  test("javaFallback", async () => {
    const s = new WalkSearch(ws, NONE);
    await sameShape(s);
    expect(await refused(() => s.grep("(", ws.root))).toBe("bad pattern: Unclosed group");
    expect(await refused(() => s.grep("(a)\\1",
      ws.root))).toBe("bad pattern: it uses \\1, which the search doesn't take where rg isn't installed; write it another way");
  });
  test.if(RG !== null)("ripgrepSameResults", async () => { await sameShape(await rg()); });
  test("the engine is rg where it can run", async () => {
    const r = runner(await sandbox(policyOf(b)));
    expect(search(ws, r, { rg: 1000 }, NONE).engine).toBe(RG ? "rg" : "java");
    expect(["a\r\n", "a\n\r", "a\r\r\n", "a\n\n", "x".repeat(501)].map(clip)).toEqual(["a", "a\n", "a\r", "a\n", "x".repeat(500) + "…"]);
  });

  // Spec 225: a file that isn't UTF-8 is searched as rg does, and one that can't be looked into is named, so a caller knows the matches may not be all.
  test("javaFallbackSaysWhatItDidntSearch", async () => {
    writeFileSync(ws.root + "/latin.txt", Buffer.from("caf\u00e9\nTODO \u00e9\n", "latin1"));
    const s = new WalkSearch(ws, NONE);
    expect(await s.grep("TODO", ws.root, { glob: "*.txt" })).toEqual({ matches: [{ path: "latin.txt", line: 2, text: "TODO \u00e9" }], truncated: false });
    truncateSync(file(ws.root + "/big.txt", "TODO\n".repeat(2000)), MAX_FILE_BYTES + 1); // text at its start, so not binary
    for (const max of [1, 100]) expect((await s.grep("TODO", ws.root, { max })).unsearched).toEqual(["big.txt"]);
  });
  test("javaFallbackReadsUtf16AndNamesFoldersItCantList", async () => {
    const wide = Buffer.from("\ufeffone\nTODO \u00e9\n", "utf16le");
    writeFileSync(ws.root + "/le.txt", wide);
    writeFileSync(ws.root + "/be.txt", Buffer.from(wide).swap16());
    const s = new WalkSearch(ws, NONE), m = await s.grep("TODO", ws.root, { glob: "*.txt" });
    expect(m.matches).toEqual(["be.txt", "le.txt"].map(path => ({ path, line: 2, text: "TODO \u00e9" })));
    if (RG) expect((await (await rg()).grep("TODO", ws.root, { glob: "*.txt" })).matches).toEqual(m.matches);
    file(ws.root + "/.git/closed/x", "TODO");
    await locked([dir(ws.root, "closed"), ws.root + "/.git"], async () => { expect((await s.grep("TODO", ws.root)).unsearched).toEqual(["closed"]); });
    // not the hidden one
  });
  test("the walk takes no link, pipe or other odd file, and orders names by their bytes", async () => {
    const s = new WalkSearch(ws, NONE), at = dir(ws.root, "odd");
    link(at + "/link", b.outside);
    link(at + "/file", file(b.outside + "/x", "TODO"));
    Bun.spawnSync(["/usr/bin/mkfifo", at + "/pipe"]);
    for (const n of ["\u{1f600}", "\uff5e", "a b", "a", "a/b", "é"].filter(n => n !== "a")) file(`${at}/${n}`, "TODO\r\nTODO\rx");
    expect((await s.listFiles(at)).files).toEqual(["a b", "a/b", "é", "\uff5e", "\u{1f600}"].map(n => "odd/" + n));
    expect((await s.grep("^TODO$", at, { glob: "é" })).matches.map(m => m.line)).toEqual([1, 2]);
    expect((await s.listFiles(ws.root + "/none")).files).toEqual([]);
  });
  test("a hostile pattern or file can't hold up the host", async () => {
    file(ws.root + "/long.txt", "a".repeat(3 << 20));
    file(ws.root + "/lines.txt", "aaaa aaaa\n".repeat(200_000));
    const s = new WalkSearch(ws, NONE);
    for (const p of ["(a+)+b", "(a|aa)+$b", "(?=(a+)+b)a+", "\\bxx\\b", "zz"]) {
      let longest = 0, last = performance.now();
      const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 1);
      expect((await s.grep(p, ws.root, { glob: "l*.txt" })).matches, p).toEqual([]);
      clearInterval(beat);
      expect(longest, p).toBeLessThan(100);
    }
  });

  test("ripgrepArgumentsNeverCarryBlockedFlags", async () => {
    const s = await rg(NONE, new Executable("rg", "/nonexistent/rg")), a = s.grepArgs("--pre=sh", ws.root, { glob: "--follow" });
    expect(a).toEqual(["--json", "--no-config", "--sort=path", "--no-messages", "-g", "--follow", ...a.slice(6, -4), "-e", "--pre=sh", "--", "."]);
    for (const [i, x] of a.slice(0, -2).entries()) if (a[i - 1] !== "-e" && a[i - 1] !== "-g") expect(BLOCKED.has(x)).toBeFalse();
    const l = s.listArgs(ws.root + "/src");
    expect(l.slice(0, 6)).toEqual(["--files", "--no-config", "--sort=path", "--null", "--no-messages", "--no-ignore-messages"]);
    expect(l.slice(-2)).toEqual(["--", "src"]);
    expect(l[l.indexOf("!*.pem") - 1]).toBe("-g"); // deny globs become exclusions
  });

  // Spec 179 (D-215): its arguments exclude the deny-listed files, the host checks its folder and filters its results by the file policy.
  test("ripgrepRunsWithoutTheWorkspaceWalk", async () => {
    const env = file(ws.root + "/.env", "TODO=secret\n"), p = policyOf(b), seen = (g: typeof GRANTS): readonly string[] => hidden(p, g, false).paths;
    expect(seen(GRANTS)).not.toContain(env);
    expect(seen(NO_GRANTS)).toContain(env);
    expect(seen(GRANTS)).toEqual(p.hidden); // the home list stays hidden from rg
    if (!RG) return;
    const s = await rg();
    expect(JSON.stringify(await s.grep("secret", ws.root))).not.toContain("server.pem");
    expect((await s.listFiles(ws.root, { glob: "*.pem" })).files).toEqual([]); // a glob that names them doesn't bring them back
  });

  // Spec 212: a folder rg can't read (macOS's denied ~/.jharness in a home workspace) leaves the rest of a listing, which says it isn't whole.
  test.if(RG !== null)("anUnreadableFolderLeavesTheRestListed", async () => {
    const s = await rg();
    file(ws.root + "/locked/x.txt");
    await locked([ws.root + "/locked"], async () => {
      const l = await s.listFiles(ws.root, { glob: "**/*" });
      expect(l.files).toContain(APP);
      expect([l.files.join().includes("locked"), l.truncated]).toEqual([false, true]);
      expect((await s.listFiles(ws.root + "/src")).truncated).toBeFalse();
    });
  });
  // An error's text is never a file name.
  test.if(RG !== null)("anRgErrorFailsTheListing", async () => {
    const s = await rg();
    for (const at of [ws.root, ws.root + "/src"]) expect(await refused(() => s.listFiles(at, { glob: "{a" }))).toMatch(/^rg failed: .*glob/);
    expect(await refused(() => s.grep("(", ws.root))).toStartWith("rg failed: ");
  });
  test.if(RG !== null)("aFileNameWithANewlineIsOneFile", async () => {
    const s = await rg();
    file(ws.root + "/a\nb");
    const whole = await s.listFiles(ws.root);
    expect([whole.files.includes("a\nb"), whole.files.includes("a"), whole.files.includes("b"), whole.truncated]).toEqual([true, false, false, false]);
    await locked([dir(ws.root, "locked")], async () => {
      const part = await s.listFiles(ws.root, { glob: "**/*" });
      expect([part.files.includes("a\nb"), part.truncated]).toEqual([true, true]);
    });
    expect(await refused(() => s.listFiles(ws.root + "/missing"))).toBe("rg failed: no such folder: missing");
  });
});

// Spec 213.
describe("BuildFoldersSearchTest", () => {
  let deny: DenyList;
  beforeEach(() => {
    const files = { "node_modules/pkg/test/server.key": "TEST-KEY\n", "node_modules/pkg/index.js": "// TEST-KEY\n",
      "app/target/classes/out.pem": "TEST-KEY built\n", "secrets/prod.key": "TEST-KEY SECRET\n", "vault/target/v.txt": "TEST-KEY VAULT\n" };
    for (const [f, text] of Object.entries(files)) file(`${ws.root}/${f}`, text);
    link(ws.root + "/target", ws.root + "/secrets");
    deny = new DenyList(["vault"]);
  });
  const at = (p: string): string => `${ws.root}/${p}`;
  const paths = async (s: Search, d: string): Promise<string> => (await s.listFiles(d, { givenInBuildFolder: true })).files.join();
  const found = async (s: Search, d: string): Promise<string> => JSON.stringify((await s.grep("TEST-KEY", d, { givenInBuildFolder: true })).matches);

  test("aSearchInABuildFolderShowsItsDenyListedFiles", async () => {
    for (const s of await engines(deny)) {
      const nm = at("node_modules"), all = await paths(s, ws.root);
      expect(await paths(s, nm), s.engine).toContain("node_modules/pkg/test/server.key");
      expect(await paths(s, nm + "/pkg")).toContain("server.key");
      expect(await found(s, nm)).toContain("server.key");
      for (const d of ["app/target", "app/target/classes"]) expect(await found(s, at(d))).toContain("out.pem");
      // From above a build folder the deny list still applies (one search, with no walk of the workspace).
      expect(all).toContain("node_modules/pkg/index.js");
      expect(all).not.toMatch(/server\.key|out\.pem|prod\.key/);
      expect(await found(s, ws.root)).not.toMatch(/SECRET|VAULT/);
    }
    // A folder the deny list names above a target, and a link named target, are no build folders.
    expect(["vault/target", "target", "secrets", "app/target/classes"].map(d => inBuildFolder(ws, deny, at(d)))).toEqual([false, false, false, true]);
    expect(inBuildFolder(ws, deny, ws.root)).toBeFalse();
  });
  test("theShortCallsApplyTheDenyListInABuildFolder", async () => {
    for (const s of await engines(deny)) {
      expect((await s.listFiles(at("node_modules/pkg"))).files, s.engine).toEqual(["node_modules/pkg/index.js"]);
      expect((await s.grep("TEST-KEY", at("node_modules/pkg"))).matches.map(m => m.path)).toEqual(["node_modules/pkg/index.js"]);
    }
  });
  test("ripgrepInABuildFolderRunsWithoutExclusionsAndWithTheWalk", async () => {
    const s = await rg(deny, new Executable("rg", "/nonexistent/rg")), nm = at("node_modules"), excludes = (a: string[]): boolean =>
      a.some(x => x.startsWith("!"));
    expect([excludes(s.grepArgs("x", nm)), excludes(s.listArgs(nm, "*.key"))]).toEqual([false, false]);
    expect(s.grepArgs("x", ws.root)).toContain("!*.key");
    expect(s.listArgs(at("target"))).toContain("!*.key"); // a link named target
    expect(grantsFor(true)).toBe(NO_GRANTS);
    expect([grantsFor(true).reads.deniedFiles, grantsFor(false).reads.deniedFiles]).toEqual([false, true]);
  });
  // rg, given no exclusions, reads nothing hidden, since the OS sandbox hides what children may not read. On Linux the hidden file is an empty stand-in (its
  // name may show, which the file policy drops); on macOS rg can't read it, and a search that read nothing fails.
  test.if(RG !== null)("aBuildFolderSwappedForALinkBeforeRgRunsShowsNothingHidden", async () => {
    const s = await rg(deny);
    s.inBuildFolder = () => true;
    expect(await found(s, at("target")).catch(e => { if (e instanceof OperationException) return e.message; throw e; })).not.toContain("SECRET");
    expect(await paths(s, at("target"))).not.toContain("SECRET");
  });
  // A known limit: the OS sandbox's walk hides a deny-listed link where it leads, a build folder included, so rg doesn't find what the other search does.
  // Nothing hidden shows either way.
  test("ripgrepMissesABuildFolderFileThatADenyListedLinkLeadsTo", async () => {
    dir(at("certs"));
    link(at("certs/prod.key"), at("node_modules/pkg/test/server.key"));
    for (const s of await engines(deny)) {
      const f = await found(s, at("node_modules"));
      expect(f).toContain("index.js");
      expect(f.includes("server.key"), s.engine).toBe(s.engine === "java");
    }
  });
  // rg takes a glob with a slash from the workspace's root only, while the deny list matches vault/** at any depth. So rg shows a file in target/vault, which
  // is an ordinary file to the agent there; the same folder outside a build folder is left to the file policy's `hidden`.
  test("aFolderGlobFromAboveABuildFolderDiffersBetweenTheEngines", async () => {
    file(at("app/target/keep/v.txt"), "TEST-KEY\n");
    for (const s of await engines(new DenyList(["keep/**"]))) {
      const all = await paths(s, ws.root);
      expect(all.includes("app/target/keep/v.txt"), s.engine).toBe(s.engine === "rg");
      expect(all).not.toMatch(/server\.key|out\.pem/);
    }
  });
});

// Everything that reads the deny list gives one answer (D-255).
describe("DenyListAgreementTest", () => {
  const plant = (at: string): void => { for (const f of FILES) file(`${at}/${f}`, "TEXT\n"); };
  beforeEach(() => { rmSync(b.ws, { recursive: true }); plant(b.ws); });
  const policy = (glob: string, mounts: string[] = []): FilePolicy => new FilePolicy(ws, { mounts, deny: [glob], home: b.home });
  const without = (denied: readonly string[]): string[] => FILES.filter(f => !denied.includes(f));
  async function found(s: Search, d: string): Promise<string[]> {
    const { files } = await s.listFiles(d), { matches } = await s.grep("TEXT", d);
    expect(matches.map(m => m.path), s.engine).toEqual(files);
    return files.sort();
  }
  test("theJavaSearch", async () => {
    for (const [glob, denied] of TABLE) expect(await found(new WalkSearch(ws, policy(glob).denyList), ws.root), glob).toEqual(without(denied));
  });
  test.if(RG !== null)("ripgrep", async () => {
    for (const [glob, denied] of TABLE) {
      const p = policy(glob), raw = await found(await rg(p.denyList), ws.root), also = RG_ALSO_FINDS.get(glob) ?? [];
      expect(raw, glob).toEqual(FILES.filter(f => !denied.includes(f) || also.includes(f)));
      expect(raw.filter(f => !p.hidden(f)), glob).toEqual(without(denied)); // what the agent gets
    }
  });
  test("gitOutput", async () => {
    repository(ws.root);
    sh(ws.root, "add", "-A");
    sh(ws.root, "commit", "-q", "-m", "files");
    const g = await gitIn(ws.root);
    for (const [glob, denied] of TABLE) {
      const p = policy(glob), r = await g.run({ op: "show", rev: "HEAD" }, x => p.hidden(x));
      expect(r.exitCode, r.output).toBe(0);
      expect(Array.from(r.full.matchAll(/^\+\+\+ b\/(.+)$/gm), m => m[1]!), glob).toEqual(without(denied));
    }
  });
  // In a mount the globs count from the mount's top, also for a search of a folder in it.
  test("aMountedFolder", async () => {
    const mount = dir(b.tmp, "docs");
    plant(mount);
    for (const [glob, denied] of TABLE) {
      const p = policy(glob, [mount]), s = new WalkSearch(ws, p.denyList, () => p.mounts);
      expect(FILES.filter(f => p.hidden(`${mount}/${f}`)), glob).toEqual(denied);
      for (const d of ["", "/a", "/b"]) {
        if (d && p.hidden(mount + d)) continue;
        expect(await found(s, mount + d), `${glob} in ${d}`).toEqual(without(denied).map(f => `${mount}/${f}`).filter(f => f.startsWith(mount + d + "/")));
      }
    }
  });
});
