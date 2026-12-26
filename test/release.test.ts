// What a release is made of: the installer against a stand-in release and a stand-in gh, the notices, the bill of materials, the version, and the workflows.
// The archives of the real programs are checked by scripts/release-check.sh, by hand.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json";
import { bench } from "./support/bench.ts";
import { cleanUp, file, temp } from "./support/help.ts";

afterEach(cleanUp);
const ROOT = join(import.meta.dir, ".."), text = (path: string): string => readFileSync(join(ROOT, path), "utf8"),
  env = { PATH: process.env["PATH"]!, HOME: "/nonexistent" };
const ran = (cmd: string[], cwd = ROOT): { code: number; out: string } => { const r = Bun.spawnSync(cmd, { cwd, env });
  return { code: r.exitCode ?? -1, out: r.stdout.toString() + r.stderr.toString() }; };

test("the installer takes only what is whole, attested as asked, and has both programs",
  () => { expect(ran(["sh", "scripts/install-check.sh"])).toEqual({ code: 0, out: "install-check: pass\n" }); }, 60_000);
test("the version is set and read in package.json, and a tag must match it and have notes", () => {
  const at = temp(), sh = (script: string, ...args: string[]): { code: number; out: string } => ran(["sh", join(at, "scripts", script), ...args], at);
  for (const f of ["package.json", "scripts/release-version.sh", "scripts/set-version.sh"]) file(join(at, f), text(f));
  Bun.spawnSync(["chmod", "+x", join(at, "scripts/release-version.sh")]);
  expect(sh("release-version.sh", "--current")).toEqual({ code: 0, out: pkg.version + "\n" });
  expect(sh("set-version.sh", "9.1.0")).toEqual({ code: 0, out: `${pkg.version} -> 9.1.0\n` });
  expect(JSON.parse(readFileSync(join(at, "package.json"), "utf8"))).toEqual({ ...pkg, version: "9.1.0" });
  for (const bad of ["9.1", "v9.1.0", "9.1.0\nx", "9.1.0|x", ""]) expect(sh("set-version.sh", bad).code, bad).toBe(2);
  expect(sh("release-version.sh", "v9.1.1").out).toContain("doesn't match");
  expect(sh("release-version.sh", "v9.1.0").out).toContain("the release notes, is missing");
  file(join(at, "docs/releases/v9.1.0.md"), "Notes.");
  expect(sh("release-version.sh", "v9.1.0")).toEqual({ code: 0, out: "9.1.0\n" });
});
test("the bill of materials names the pinned Bun and nothing else, as there is nothing else", () => {
  expect(pkg).not.toHaveProperty("dependencies");
  const at = join(temp(), "s.json"), bun = /^B=([0-9.]+);/m.exec(text("scripts/setup.sh"))![1]!;
  for (const t of ["linux-amd64", "linux-aarch64", "macos-aarch64"]) {
    const { code, out } = ran(["python3", "-I", "scripts/sbom.py", "write", t]), s = JSON.parse(out) as { components: { name: string; version: string;
      hashes: { content: string }[] }[] };
    expect(code).toBe(0);
    expect(s.components.map(c => [c.name, c.version])).toEqual([["bun", bun]]);
    expect(text("scripts/bun.sha256")).toContain(s.components[0]!.hashes[0]!.content);
    expect(ran(["python3", "-I", "scripts/sbom.py", "check", file(at, out)]).code).toBe(0);
    expect(ran(["python3", "-I", "scripts/sbom.py", "check", file(at, out.replace(bun, "0.0.1"))]).code).toBe(1);
  }
  expect(bun).toBe(Bun.version);
});
test("the notices name the pinned Bun and every theme, and link to files that are there", () => {
  const n = text("THIRD-PARTY-NOTICES.md");
  expect(n).toContain(`| ${Bun.version} |`);
  for (const [, f] of n.matchAll(/\((third-party-licenses\/[^)]+)\)/g)) expect(f!.endsWith("/") || existsSync(join(ROOT, f!)), f!).toBe(true);
  for (const f of readdirSync(join(ROOT, "assets/themes"))) expect(n, f).toContain("`" + f.replace(".json", "") + "`");
});

describe("BenchTest", () => {
  test("printsEveryCreationAndRunTime", async () => {
    const r = await bench(3);
    expect(r).toMatchObject({ bench: "isolates", runs: 3 });
    for (const times of [r.createMs, r.runMs]) { expect(times).toHaveLength(4); for (const t of times) expect(t).toBeGreaterThan(0); }
  });
  test("refusesNoRuns", async () => { for (const n of [0, NaN, 1.5]) await expect(bench(n)).rejects.toThrow("--bench needs at least 1 run"); });
});

describe("WorkflowSafetyTest", () => {
  const FOLDER = join(ROOT, ".github"), files = (readdirSync(FOLDER, { recursive: true }) as string[]).filter(f =>
    /(^workflows\/[^/]+|(^|\/)action)\.ya?ml$/.test(f)), read = (f: string): string => readFileSync(join(FOLDER, f), "utf8");
  /** The expressions inside `run:` blocks: what the shell sees pasted in. */
  function pasted(yaml: string): string[] {
    const lines = yaml.split("\n"), out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*)(- )?run:\s*(.*)$/.exec(lines[i]!);
      if (!m) continue;
      const indent = m[1]!.length + (m[2] ? 2 : 0), block = [m[3]!];
      while (i + 1 < lines.length && (lines[i + 1]!.trim() === "" || lines[i + 1]!.search(/\S/) > indent)) block.push(lines[++i]!);
      for (const [, e] of block.join("\n").matchAll(/\$\{\{([^}]*)}}/g)) out.push(e!.trim());
    }
    return out;
  }
  test("everyWorkflowNamesItsPermissionsAndNoneRunsOnPullRequestTarget", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) { if (f.startsWith("workflows/")) expect(read(f), f).toMatch(/^permissions:/m);
      expect(read(f), f).not.toContain("pull_request_target"); }
  });
  // Branch names, titles and the like are text of whoever opened the pull request: they go through env, quoted in the script.
  test("noRunBlockPastesGitHubContextIntoTheShell", () => { for (const f of files) expect(pasted(read(f)).filter(e => /\bgithub\s*\./.test(e)), f).toEqual([]);
    });
  test("theScanFindsRunBlockExpressions", () => {
    expect(pasted(`jobs:\n  a:\n    steps:\n      - name: one\n        run: echo "\${{ github.head_ref }}"\n      - name: two\n        env:\n          REF: \${{ github.head_ref }}\n        run: |\n          echo "$REF"
          echo "\${{ github.event.pull_request.title }}"\n          echo \${{ matrix.target }}\n      - uses: x/y@0123\n        with:\n          a: \${{ github.event.issue.body }}\n`)).toEqual(["github.head_ref", "github.event.pull_request.title", "matrix.target"]);
  });
  test("everyActionIsPinnedByItsCommit", () => {
    for (const f of files) for (const [, uses] of read(f).matchAll(/\buses:\s*(\S+)/g)) if (!uses!.startsWith("./")) expect(uses,
      f).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
  });
  test("whatIsFetchedToBuildWithIsChecked", () => {
    const at = temp(), other = join(at, "bin"), setup = file(join(at, "scripts/setup.sh"), text("scripts/setup.sh"));
    // A server that gives another file: setup ends before it is unpacked.
    file(join(at, "env.sh"), "");
    file(join(at, "scripts/bun.sha256"), text("scripts/bun.sha256"));
    for (const [name, body] of [["curl", 'while [ $# -gt 1 ]; do [ "$1" = -o ] && echo other > "$2"; shift; done'],
      ["unzip", `touch "${at}/unpacked"`]]) Bun.spawnSync(["chmod", "+x", file(join(other, name!), `#!/bin/sh\n${body}\n`)]);
    const r = Bun.spawnSync(["bash", setup], { env: { PATH: `${other}:${env.PATH}` } });
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout.toString()).toContain("has the wrong checksum");
    expect(existsSync(join(at, "unpacked"))).toBe(false);
  });
  test("noWorkflowUsesASecret", () => { for (const f of files) expect(read(f), f).not.toMatch(/\bsecrets\s*[.[]/); });
});
