// Asks this port and JHarness's own Java classes the same random questions and shows where the answers differ.
//   port/compare/run.sh runs both sides and compares them.
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DenyList } from "../../src/security/denylist.ts";
import { FilePolicy, type Target } from "../../src/security/filepolicy.ts";
import { GlobError } from "../../src/events/glob.ts";
import * as Spelling from "../../src/security/spelling.ts";
import { PathError, Workspace } from "../../src/security/workspace.ts";
import { Gen } from "../../test/support/gen.ts";

const [out = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
const many = (min: number, max: number, of: readonly string[]): string[] => Array.from({ length: min + g.below(max - min + 1) }, () => g.of(of));
mkdirSync(out, { recursive: true });
const base = realpathSync(out) + "/tree";

const GLOB = ["a", "b", "c", "K", "x", ".", "-", "^", "!", "/", "/", "*", "**", "**/", "/**", "./", "?", "[", "]", "[ab]", "[!a]", "[a-c]", "[^a]", "[-a]", "[a-]",
  "[.-0]", "{", "}", ",", "{a,b}", "{a,*b/}", "\\", "\\/", "\\*", "\\[", "&&", "[a&&b]", "[a[b]", "é", "e\u0301", "ß", "ſ", "ﬁ", "İ", "ı", "ς", "Σ", "\u212a", "\u0958", "😀", "\n",
  "target", "node_modules", "vault", "$", "(", ")", "|", "+", "#", " ", "\u200d", "\uf000"];
const NAME = ["a", "b", "c", "k", "K", "x", ".", "-", "^", "!", "ab", "A", "é", "e\u0301", "E\u0301", "ß", "SS", "ss", "ſ", "s", "ﬁ", "fi", "İ", "i", "ı", "I", "ς", "Σ", "σ", "\u212a", "\u0958", "😀", "\n",
  "[", "]", "{", ",", "}", "\\", "*", "?", "&", "$", "(", "+", "#", " ", "\u200d", "\uf000", "\ufeff", ".env", ".git", "id_rsa", ".key", "target", "node_modules", "vault"];
const nameOf = (): string => many(1, 3, NAME).join("");
const lists = Array.from({ length: 6000 * k }, () => ({
  globs: Array.from({ length: 1 + g.below(2) }, () => many(1, 5, GLOB).join("")), ignoreCase: g.below(2) === 0,
  paths: Array.from({ length: 40 }, () => g.below(12) === 0 ? g.of(["", ".", "/", "a//b", "./target/a", "/a/b", "a/../b", "a/"]) : Array.from({ length: 1 + g.below(4) }, nameOf).join("/").replaceAll("\\", "-")), // a "\\" denies more here than there (product/differences.md)
}));
const names = Array.from({ length: 20_000 * k }, () => g.below(3) === 0
  ? String.fromCodePoint(...Array.from({ length: 3 }, () => { const c = 0x80 + g.below(0x2fff); return c; }), 0x2f, 0x10000 + g.below(0x1ffff)).normalize(g.of(["NFC", "NFD"]))
  : Array.from({ length: 1 + g.below(3) }, () => many(1, 3, [...NAME, ".jharness", ".JHARNE\u1e9e", ".jharne\u017fs"]).join("")).join("/")).filter(s => !s.includes("\n"));

if (!existsSync(base)) {
  const home = "ws/home/me", files = ["ws/a/f.txt", "ws/a/.env", "ws/.env", "ws/target/x.key", "ws/target/d/y.pem", "ws/a/node_modules/p/k.key", "ws/vault/s", "ws/a/vault/s", "ws/.git/config",
    "ws/sub/.git/HEAD", "ws/.jharness/settings.json", "ws/sub/.jharness/x", "ws/Target/z.key", "docs/d.txt", "docs/.env", "docs/vault/x", "out/secret", "ws/xdg/gh/hosts.yml",
    ...[".jharness/secrets", ".aws/credentials", ".netrc", ".config/gh/hosts.yml", "notes.txt", ".jharness-x"].map(f => `${home}/${f}`), "ws/dot/ssh/config"];
  for (const f of files) { mkdirSync(join(base, dirname(f)), { recursive: true }); writeFileSync(join(base, f), "x"); }
  for (const [l, to] of [["ws/in", "a"], ["ws/up", ".."], ["ws/esc", "../out"], ["ws/gone", "nowhere"], ["ws/loop", "loop"], ["ws/env", ".env"], ["ws/cfg", ".jharness"], ["ws/a/target", "../vault"],
    ["ws/tl", "target"], ["ws/pub.txt", "target/x.key"], [`${home}/.ssh`, "../../dot/ssh"], ["ws/me", "home/me"], ["dl", "docs"], ["wl", "ws"]] as const) symlinkSync(to, join(base, l));
}
const PART = ["a", "f.txt", ".env", ".ENV", "target", "Target", "TARGET", "node_modules", "p", "k.key", "x.key", "vault", "Vault", "s", "..", "..", ".", "", ".git", ".GIT", "config", ".jharness", ".JHARNESS",
  ".jharne\u017fs", "settings.json", "home", "me", "ME", ".aws", ".AWS", "credentials", ".netrc", ".config", "gh", "hosts.yml", ".ssh", "dot", "ssh", "in", "up", "esc", "gone", "loop", "env", "cfg", "tl", "pub.txt",
  "sub", "xdg", "new", "docs", "d.txt", "ws", "notes.txt", ".jharness-x", "\n", " "];
const START = ["", "", "", "", "./", base + "/ws/", base + "/ws/", base + "/docs/", base + "/dl/", base + "/wl/", base + "/out/", base + "/", "/", base + "/ws/home/me/", "home/me/"];
const policies = [["ws", ["docs"], []], ["ws", ["docs"], ["vault", "/a/f.txt", "d.*"]], ["ws/home/me", [], ["notes.txt/"]], ["", [], ["**/vault/**"]], ["docs", ["ws/home/me", "ws"], []], ["wl", ["dl"], ["target"]]].map(
  ([ws, mounts, deny]) => ({ workspace: join(base, ws as string), mounts: (mounts as string[]).map(m => join(base, m)), deny: deny as string[], home: base + "/ws/home/me",
    paths: ["", " ", ".", "/", "..", ...Array.from({ length: 2500 * k }, () => g.of(START) + many(1, 5, PART).join("/"))] }));

const tried = (f: () => string): string => {
  try { return f(); }
  catch (e) { return e instanceof PathError ? "no: " + e.message : "error"; }
};
const show = (t: Target): string => `${t.path} ${t.display} ${t.relative} ${t.mounted}`, bit = (b: boolean): number => b ? 1 : 0;
const answers: [string, string][] = [];
for (const q of lists) {
  const what = JSON.stringify(q);
  let d: DenyList, only: DenyList;
  try { d = new DenyList(q.globs, { ignoreCase: q.ignoreCase }); only = DenyList.only(q.globs); }
  catch (e) {
    if (!(e instanceof GlobError)) throw e;
    answers.push([what, "bad glob"]);
    continue;
  }
  const yes = (): boolean => true;
  answers.push([what, `rg [${d.ripgrepGlobs().join(", ")}] ` + q.paths.map(p => [d.denied(p), only.denied(p), d.deniedInWorkspace(p, yes), d.deniedInWorkspace(p, x => x.length % 2 === 0),
    only.deniedInWorkspace(p, yes), d.inBuildFolder(p, yes)].map(bit).join("") + tried(() => String(bit(d.deniedEntry(p)))) + " ").join("")]);
}
for (const s of names) answers.push([JSON.stringify(s), [Spelling.key(s), Spelling.fold(Spelling.withoutIgnored(s)), Spelling.inAnyProjectFolder(s), Spelling.inProjectFolder(s)].join("|")]);
for (const q of policies) {
  const p = new FilePolicy(new Workspace(q.workspace), q);
  for (const x of q.paths) {
    const what = `${q.workspace.slice(base.length)} ${JSON.stringify(x)}`;
    for (const c of ["read", "write", "stage", "delete"] as const) answers.push([`${c} ${what}`, tried(() => show(p[c](x)))]);
    answers.push(["hidden, keepsFolder, givenInBuildFolder, readsPlain " + what, [p.hidden(x), p.keepsFolder(x), p.givenInBuildFolder(x), p.readsPlain(x)].join(" ")]);
  }
}
writeFileSync(join(out, "questions.json"), JSON.stringify({ lists, names, policies }));
writeFileSync(join(out, "bun"), answers.map(([, a]) => a.replaceAll("\n", "\\n")).join("\n") + "\n");
writeFileSync(join(out, "what"), answers.map(([w]) => w).join("\n") + "\n");
console.log(`${answers.length} questions: ${lists.length} glob lists with 40 paths each, ${names.length} names, ${answers.length - lists.length - names.length} policy calls; ${answers.filter(([, a]) => a === "bad glob").length} lists with a bad glob`);
