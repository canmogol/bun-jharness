// Asks this port's api and the original's own HostApi the same random sessions: a made workspace, a scripted gate that may change the workspace while it
// decides, scripted hooks, and calls with good, wrong and odd arguments in any order. Compared are each result and error, what the gate and the hooks were
// asked, every event, and the workspace afterwards and after /undo. compare/api/run.sh runs both sides.
import * as fs from "node:fs";
import { dirname, join, relative } from "node:path";
import * as Timeouts from "../../src/config/timeouts.ts";
import { DEFAULTS as HTTP } from "../../src/config/httpsettings.ts";
import { Clock } from "../../src/engine/engine.ts";
import { EventBus, type Origin } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { Checkpoints, message } from "../../src/host/checkpoints.ts";
import { hostApi, METHODS } from "../../src/host/hostapi.ts";
import type { Planning } from "../../src/host/planning.ts";
import { LanguageServers } from "../../src/lsp/languageservers.ts";
import { McpServers, type Server } from "../../src/mcp/mcpservers.ts";
import { HttpOperations } from "../../src/net/httpoperations.ts";
import { forges } from "../../src/net/forges.ts";
import { BuildOperations, findOnPath } from "../../src/process/buildoperations.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { GitOperations } from "../../src/process/gitoperations.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { search } from "../../src/process/search.ts";
import * as Tools from "../../src/process/tooldefinitions.ts";
import { WalkSearch } from "../../src/process/walksearch.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import type { Operation } from "../../src/security/operation.ts";
import { Caller, type PermissionGate } from "../../src/security/permissions.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { settings } from "../../test/lsp/help.ts";
import { Gen } from "../../test/support/gen.ts";
import { GIT } from "../../test/support/git.ts";

const [given = "", seed = "1", size = "1", only = ""] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
fs.mkdirSync(given, { recursive: true });
/** Short for rg, which waits for a pipe that nobody writes to. */
const TIMEOUTS = { ...Timeouts.DEFAULTS, rg: 700 };
const out = fs.realpathSync(given), base = join(out, "tree"), ws = join(base, "ws");
interface Step { do: string; at?: string; text?: string; size?: number; n?: number; to?: string; bits?: string; latin1?: true; args?: string[] }
interface Session {
  kind: string; base: string; agent: string; home: string; make: Step[]; mounts: string[]; deny: string[]; gate: { allow: boolean; by?: string; then?: Step[] }[]; hooks?: (string | null)[];
  precheck?: boolean; has: string[]; walks?: boolean; servers?: string; calls: (string | null)[][];
}

// ---- The world, as Answers.java makes it too ----

function wipe(p: string): void {
  if (!fs.lstatSync(p, { throwIfNoEntry: false })) return;
  if (fs.lstatSync(p).isDirectory()) fs.chmodSync(p, 0o700);
  if (fs.lstatSync(p).isDirectory()) for (const n of fs.readdirSync(p)) wipe(join(p, n));
  if (fs.lstatSync(p).isDirectory()) fs.rmdirSync(p); else fs.unlinkSync(p);
}
const exec = (cwd: string, cmd: string[]): void => void Bun.spawnSync(cmd, { cwd, env: {
  PATH: "/usr/bin:/bin", HOME: "/nonexistent", LC_ALL: "C.UTF-8", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" } });
function make(s: Step): void {
  const p = join(base, s.at ?? "");
  switch (s.do) {
    case "dir": fs.mkdirSync(p, { recursive: true }); break;
    // A pipe would be waited on for ever.
    case "file": if (fs.statSync(p, { throwIfNoEntry: false })?.isFIFO()) return; fs.mkdirSync(dirname(p), { recursive: true }); fs.writeFileSync(p,
      s.size !== undefined ? Buffer.alloc(s.size) : Buffer.from(s.text!, s.latin1 ? "latin1" : "utf8")); break;
    case "many": fs.mkdirSync(p, { recursive: true }); for (let i = 0; i < s.n!; i++) fs.writeFileSync(join(p, "f" + i), "x"); break;
    case "link": fs.symlinkSync(s.to!, p); break;
    case "hard": fs.linkSync(join(base, s.to!), p); break;
    case "fifo": exec(base, ["/usr/bin/mkfifo", p]); break;
    case "rm": wipe(p); break;
    // As Java moves: no folder that may not be written.
    case "mv": if (fs.lstatSync(p).isDirectory()) fs.accessSync(p, fs.constants.W_OK); fs.renameSync(p, join(base, s.to!)); break;
    case "chmod": fs.chmodSync(p, [...s.bits!].reduce((n, c, i) => c === "-" ? n : n | 1 << 8 - i, 0)); break;
    case "git": exec(ws, [GIT.path, ...s.args!]); break;
  }
}
function tried(steps: readonly Step[]): void { for (const s of steps) try { make(s); } catch { /* not there any more, or already: the same on both sides */ } }
function snapshot(what: string): string {
  const lines = [what];
  const look = (d: string): void => {
    for (const n of fs.readdirSync(d).sort((a, b) => join(d, a) < join(d, b) ? -1 : 1)) {
      const p = join(d, n), rel = relative(base, p), s = fs.lstatSync(p);
      if (rel === "ws/.git" || rel === "tmp" || rel.endsWith(".jharness/checkpoints") || rel.endsWith("__pycache__")) continue;
      const bits = [...Array(9)].map((_, i) => s.mode >> 8 - i & 1 ? "rwx"[i % 3] : "-").join("");
      let open = true;
      try { fs.accessSync(p, fs.constants.R_OK); } catch { open = false; }
      lines.push(`${rel} ${s.isSymbolicLink() ? "-> " + fs.readlinkSync(p) : s.isDirectory() ? "folder" : !s.isFile() ? "other"
        : `${bits} ${open ? new Bun.CryptoHasher("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 6) : "closed"}`}`);
      if (s.isDirectory() && open) look(p);
    }
  };
  look(base);
  return lines.join("\n");
}

// ---- One session here ----

const boxes = new Map<string, ChildSandbox>();
async function answers(q: Session): Promise<string[]> {
  const said: string[] = [], home = join(base, q.home), has = (what: string): boolean => q.has.includes(what);
  for (const d of ["ws", "home", "mount", "outside", "tmp"]) { wipe(join(base, d)); fs.mkdirSync(join(base, d), { recursive: true }); }
  tried(q.make);
  fs.mkdirSync(join(home, ".jharness"), { recursive: true });
  const bus = new EventBus("s-compare"), turn = 3, origin = (): Origin => ({ agent: q.agent, turn }), w = new Workspace(ws);
  const files = new FilePolicy(w, { mounts: q.mounts.map(m => join(base, m)), deny: q.deny, home });
  let box = boxes.get(home);
  if (!box) boxes.set(home, box = await ChildSandbox.detect(sessionPolicy(ws, join(base, "tmp"), home)));
  if (!box.available) throw new Error(box.reason ?? "no sandbox");
  const runner = new ProcessRunner(bus, origin, 30_000, box), checkpoints = has("checkpoints")
    ? new Checkpoints(join(home, ".jharness/checkpoints/s"), ws, bus, origin) : null;
  let builds: BuildOperations | null = null;
  if (has("builds")) {
    const tools = await Tools.load(home, ws, null);
    builds = new BuildOperations({ runner, workspace: w, timeouts: Timeouts.DEFAULTS, trusted: true, tools, onPath: findOnPath(tools, ws), home });
  }
  const lsp = q.servers === undefined ? null : new LanguageServers({
    settings: settings((JSON.parse(q.servers) as { languageServers: Fields }).languageServers), runner, workspace: ws, home, trusted: true, bus, origin,
      readable: p => files.readsPlain(p),
  });
  bus.subscribe(e => { if (!/^(process|lsp)\./.test(e.type)) said.push(`! ${e.agent} ${e.turn} ${e.source} ${e.type} ${write(e.body)}`); });
  let asked = 0, hooked = 0;
  const gate: PermissionGate = {
    async decide(op: Operation) {
      const a = q.gate[asked++ % q.gate.length]!;
      said.push(`asked ${Caller.current()} ${op.api} ${op.kind} ${op.summary} ${op.detail === null ? "null" : write(op.detail)}`);
      tried(a.then ?? []);
      return { allowed: a.allow, reason: a.allow ? "yes" : "no", by: a.by ?? null };
    },
    precheck: op => q.precheck ? { allowed: false, reason: "prechecked " + op.api, by: null } : null,
  };
  const changed = (what: string, json: string | null): Fields => {
    if (json?.includes("bad")) throw new RangeError("a bad " + what);
    return { summary: "change a " + what, path: "p/" + what, scope: "project", text: String(json) };
  };
  const applied = (what: string, a: Fields): string => {
    said.push(`applied ${what} ${write(a)} as ${Caller.current()}`);
    if (String(a["text"]).includes("fails")) throw new RangeError(what + " failed");
    return `{"done":"${what}"}`;
  };
  const planning: Planning = {
    todos: (agent, json) => `${agent} ${json}`, proposePlan: (agent, plan) => `${agent} ${plan.length}`, guide: () => "the guide", mode: () => '{"mode":"ask"}',
      commands: () => '["commands"]',
    commandChange: (json, remove) => changed("command" + remove, json), applyCommandChange: (_, remove, _g, a) => applied("command" + remove, a),
    mountRequest: json => changed("mount", json), applyMount: (_, a) => applied("mount", a), customAgents: () => '["agents"]',
    agentChange: (json, remove, caller) => changed("agent" + remove + caller, json), applyAgentChange: (_, remove, caller, a) =>
      applied("agent" + remove + caller, a),
    functions: () => '["functions"]', functionChange: (json, remove) => ({ ...changed("function" + remove, json), user: json?.includes("user") ?? false }),
    applyFunctionChange: (_, remove, _g, a) => applied("function" + remove, a), skills: () => '["skills"]', skill: (agent, name, file) =>
      `${agent} ${name} ${file}`,
    skillChange: json => changed("skill", json), applySkillChange: (_, a) => applied("skill", a),
  };
  const server = (s: Partial<Server>): Server => ({ name: "", kind: "stdio", client: null, tools: [], error: null, timeout: 5000, process: null, ...s });
  const s: ApiServices = {
    files, gate, bus, origin, search: q.walks ? new WalkSearch(w, TIMEOUTS.rg, files.denyList) : search(w, runner, TIMEOUTS, files.denyList),
    git: has("git") ? new GitOperations(runner, GIT, w, { timeoutMs: 30_000, forges: forges() }) : null, checkpoints, builds,
    http: has("http") ? new HttpOperations(bus, origin, HTTP, Timeouts.DEFAULTS) : null,
    subagents: has("subagents") ? {
      spawn: async r => `spawned ${write(r)} as ${Caller.current()}`, models: () => '["models"]', agents: () => '["agents"]', stopAgent: async n => "stopped "
        + n,
      message: async r => { throw new RangeError("no idle agent " + r["agent"]); },
    } : null,
    hooks: q.hooks ? {
      preTool: async (agent, api, kind, summary, detail) =>
        { said.push(`pre ${agent} ${api} ${kind} ${summary} ${write(detail)}`); return q.hooks![hooked++ % q.hooks!.length]!; },
      postTool: async (agent, api, kind, summary, status, result, error) =>
        { said.push(`post ${agent} ${api} ${kind} ${summary} ${status} ${result} ${error}`); },
    } : null,
    planning: has("planning") ? planning : null, code: lsp?.code ?? null,
    mcp: has("mcp") ? McpServers.of(new Map([["fs", server({ name: "fs", tools: [new Map([["name", "read"], ["description", "Reads"]]),
      new Map([["name", "write"]])] })],
      ["gone", server({ name: "gone", kind: "http", error: "it is gone" })]]), bus, origin) : null,
  };
  const api = hostApi(s);
  for (const [name, ...args] of q.calls) {
    const r = await api(name!, args, new Clock(), new AbortController().signal);
    said.push("= " + (name === "emit" && r.startsWith('{"value"') ? "an id" : r));
  }
  await lsp?.close();
  said.push(snapshot("after"));
  if (checkpoints) {
    try { said.push("undo " + message(await checkpoints.restore(turn - 1, false))); }
    catch (e) { said.push("undo failed: " + (e as Error).message); }
    said.push(snapshot("undone"));
  }
  return said;
}

// ---- Making them ----

const chance = (one: number): boolean => g.below(one) === 0, some = <T>(n: number, f: () => T): T[] => Array.from({ length: n }, f);
const TEXTS = ["", "x", "one\ntwo\nthree\n", "alpha beta alpha\n", "a a a", "é€😀 TODO\n", "no newline at the end", "class A {\n  // TODO\n}\n",
  "\r\nwindows\r\nTODO\r\n", "\u0001\u001b[2Kodd\n",
  "aaaa", "\ufeffbom\n", Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n")];
const FILES = ["a.txt", "b.txt", "src/App.java", "src/deep/er/c.js", "é.txt", "sp ace.txt", ".env", "conf/prod.key", "node_modules/p/index.js",
  "node_modules/p/k.pem", "app/target/x.class", "vault/v.txt",
  "sub/.jharness/x.json", ".jharness/settings.json", "README", ".hidden/h.txt", "docs/a.md", "docs/b.md", "a\nb.txt"];
const FOLDERS = ["src", "docs", "node_modules", "app/target", "app", "conf", "sub", ".jharness", "empty/in/ner", "vault", ".git", "lnkdir", "many", "."];
const ODD = ["", " ", "..", "../out.txt", "/etc/passwd", "x\0y", "no/such/file", "n".repeat(300), "a.txt/", "./a.txt", "src//App.java", "src/../a.txt",
  "a.txt/b", ".JHARNESS/x", "SRC/App.java", "~", "/",
  "lnk", "lnkdir/a.md", "lnkout", "lnkout/o.txt", "broken", "pipe", "hard.txt", "big.bin", "latin.txt", "two.bin", "closed.txt", "new.txt", "new/deep/n.txt",
    "-x", "home", "node_modules/new.key"];
const path = (): string => {
  const p = chance(6) ? g.of(ODD) : chance(9) ? g.of(FOLDERS) : g.of(chance(3) ? FILES : [...FILES.slice(0, 6), "hard.txt"]);
  return chance(15) ? join(ws, p) : chance(25) ? join(base, g.of(["mount", "mount/m.txt", "mount/k.pem", "outside/o.txt", "home/.jharness/secrets",
    "home/.netrc"])) : p;
};
const maybe = (p: string): string | null => chance(60) ? null : p;
const odd = (): unknown => g.of<unknown>([null, true, false, "", "x", "5", 0, -1, 1.5, 7, 6000, [], {}, ["a"], 2 ** 31, 1e300]);
/** A request object with fields that fit, now and then one that doesn't, or no JSON at all. */
function request(fields: Record<string, () => unknown>, needed: readonly string[] = []): string | null {
  if (chance(25)) return g.of([null, "", " ", "null", "undefined", "{", "[1]", "5", '"text"', "x", '{"a":1} more', '{"a":1,}', "status", "p1", "{}"]);
  const o: Fields = {};
  for (const [f, v] of Object.entries(fields)) if (needed.includes(f) ? !chance(15) : chance(3)) o[f] = chance(12) ? odd() : v();
  if (chance(15)) o[g.of(["extra", "path", "op", "__proto__x", "1"])] = odd();
  return JSON.stringify(o);
}
const lines = { fromLine: () => 1 + g.below(5), lines: () => 1 + g.below(5) }, bytes = { offset: () => g.below(12), length: () => 1 + g.below(12) };
const max = (): unknown => g.of([1, 2, 5, 200, 5000, 5001, 0]);
const GLOBS = ["*.txt", "*.java", "**/*.md", "src/**", "[", "*", "", "{a,b}.txt", "*.key"],
  PATTERNS = ["TODO", "a", "^line 1", "(", "one|two", "\\bclass\\b", "", "é", "x{2}"];
const text = (): string => g.of(TEXTS);
/** A part of a text that is likely in a file. Whole characters, as the engine sends no halves. */
const part = (): string => { const t = [...text()], at = g.below(t.length + 1); return chance(3)
  ? g.of(["a", "alpha", "TODO", "one", "x", "line 1", "\n"]) : t.slice(at, at + 1 + g.below(6)).join(""); };
type Make = () => (string | null)[];
const CALLS: Record<string, Record<string, Make>> = {
  files: {
    readFile: () => [maybe(path()), chance(2) ? null : request(chance(2) ? lines : bytes)], readBytes: () =>
      [maybe(path()), chance(3) ? null : request({ ...bytes,
      encoding: () => g.of(["base64", "hex", "HEX", "UTF-8", "ISO-8859-1", "windows-1252", "UTF-16LE", "klingon", " "]) })],
    writeFile: () => [maybe(path()), maybe(text())], editFile: () => [maybe(path()), maybe(part()), maybe(g.of([text(), part(), "$1$&", "ALPHA"]))], stat: () =>
      [maybe(path())],
    moveFile: () => [maybe(path()), maybe(path())], deleteFile: () => [maybe(path())], deleteFolder: () => [maybe(chance(3) ? path() : g.of(FOLDERS))],
    listFiles: () => [request({ path: () => chance(2) ? g.of(FOLDERS) : path(), glob: () => g.of(GLOBS), max })],
    grep: () => [request({ pattern: () => g.of(PATTERNS), path, glob: () => g.of(GLOBS), max, ignoreCase: () => chance(2) }, ["pattern"])], readContext: () =>
      [],
    emit: () => [request({ type: () => g.of(["agent.note", "custom.x", "api.call", "plugin.p.x", "note"]), text, id: () => "mine", turn: () => 9 }, ["type"])],
  },
  git: {
    git: () => [request({
      op: () => g.of(["status", "status", "add", "add", "add", "commit", "commit", "restore", "restore", "restore", "diff", "log", "branch", "switch", "push",
        "show", "prList", "pr", "clone", "nope"]),
      paths: () => some(1 + g.below(2), () => chance(3) ? "." : chance(3) ? g.of(FOLDERS) : chance(6)
        ? g.of([".jharness/settings.json", "sub/.jharness", ".jharness"]) : path()), staged: () => chance(2), message: () => g.of(["Fix", " ", "a\nb"]),
        branch: () => g.of(["main", "side", "a..b"]),
      create: () => chance(2), rev: () => g.of(["HEAD", "HEAD~1", "-x"]), oneline: () => true, stat: () => chance(2),
    }, ["op", "paths"].filter(() => !chance(4)).concat("op"))],
    writeFile: () => [g.of(["a.txt", "docs/a.md", "src/App.java", "docs/n.md"]), text()], deleteFile: () => [g.of(["b.txt", "docs/b.md"])], readContext: () =>
      [],
  },
  services: {
    tool: () => [maybe(g.of(["py", "py", "py", "py", "maven", "nope", "", " "])), chance(6)
      ? g.of(["version", "say"]) : request({ op: () => g.of(["version", "say", "nope"]), word: () => g.of(["hi", "--x", "a b", "toolong"]),
      background: () => chance(2), waitFor: () => g.of(["ready", ""]), folder: () => g.of(["src", ".", "docs", "../x", "vault"]), timeoutMs: () =>
        g.of([1000, 0]) }, ["op"])],
    processes: () => [], processOutput: () => [request({ id: () => g.of(["p1", " "]), from: () => g.below(9) }, ["id"])], stopProcess: () =>
      [maybe(g.of(["p1", ""]))],
    http: () => [request({ url: () => g.of(["https://example.com/a", "http://x.test:8080/?q#f", "file:///etc/passwd", "https://u:p@e.com/", "nope",
      "https://e.com"]), method: () => g.of(["GET", "get", "POST", "DELETE", "TRACE"]),
      headers: () => g.of<unknown>([{}, { "X-A": "1" }, { Host: "evil" }, { "X A": "1" }]), body: () => g.of(["{}", ""]), timeoutMs: () => g.of([5, 0, 1e9]) },
        ["url"])],
    fetch: () => [request({ url: () => g.of(["https://example.com/a", "ftp://x/"]), timeoutMs: () => 50 }, ["url"])],
    spawnAgent: () => [request({ task: () => g.of(["do it", "  many \n lines\there ", "long ".repeat(30), " "]), agent: () => "tester", model: () => "small",
      background: () => true }, ["task"])],
    models: () => [], agents: () => [], stopAgent: () => [maybe(g.of(["sub-1", " "]))], messageAgent: () =>
      [request({ agent: () => g.of(["sub-1", ""]), message: () => g.of(["hi", "m ".repeat(60)]) }, ["agent"])],
    mcp: () => [request({ server: () => g.of(["fs", "fs", "fs", "gone", "x"]), tool: () => g.of(["read", "write", "nope"]), input: () =>
      g.of<unknown>([{}, { path: "a", deep: [1, { x: null }] }, { long: "y".repeat(100) }, [1]]),
      timeoutMs: () => g.of([1, 600_000, 600_001, 0]), list: () => true }, ["server", "tool"])],
    todos: () => [chance(3) ? null : g.of(["[]", '[{"text":"a"}]', "x"])], mode: () => [], commands: () => [], customAgents: () => [], functions: () => [],
      skills: () => [], tools: () => [],
    proposePlan: () => [maybe(g.of(["plan", " ", "# Plan\n1. x"]))], help: () =>
      [maybe(g.of(["git", "api.stat()", " stat ", "GitRequest", "jharness", "nope", "", "constructor"]))],
    skill: () => [maybe(g.of(["notes", " notes ", " "])), chance(2) ? null : request({ file: () => "a.md" })],
    ...Object.fromEntries(["saveCommand", "deleteCommand", "requestMount", "saveAgent", "deleteAgent", "saveFunction", "deleteFunction", "saveSkill"].map(m =>
      [m, (): (string | null)[] => [g.of([null, "{}", "a bad one", '{"scope":"user"}', "fails", '{"name":"x"}'])]])),
    emit: () => [request({ type: () => g.of(["agent.note", "plugin.p.x", "plugin.q.x"]) }, ["type"])], code: () => [request({ op: () => "rename" })],
  },
  code: {
    code: () => !chance(4) ? [JSON.stringify(g.of([
      { op: "rename", path: "a.fake", symbol: "foo", newName: "bar" }, { op: "rename", path: "Widget.fake", symbol: "Widget", newName: "Gadget" },
        { op: "rename", path: "src/b.fake", line: 1, column: 1, newName: "bar" },
      { op: "organizeImports", path: "src/b.fake" }, { op: "actions", path: "q.fake", line: 1 }, { op: "actions", path: "q.fake", line: 1 },
        ...[1, 2, 3, 3, 4, 5, 6].map(n => ({ op: "apply", id: "a" + n }))]))] : [request({ op: () =>
        g.of(["rename", "rename", "rename", "organizeImports", "nope"]), path: () =>
        g.of(["a.fake", "a.fake", "src/b.fake", "a.txt", "../x.fake", ".env", "no.fake", "mount/m.fake"]), symbol: () => g.of(["foo", "nope"]),
      newName: () => g.of(["bar", "foo", "", "ba$r"]), line: () => 1 + g.below(3), column: () => 1 + g.below(7), only: () => "quickfix", id: () => "a1",
        endLine: () => 2 }, chance(3) ? ["op", "path", "newName", "line", "column"] : ["op", "path", "newName", "symbol"])],
    writeFile: () => [g.of(["a.fake", "src/b.fake", "new.fake"]), g.of(["def foo\nfoo()\n", "foo()\n", "import b\nimport a\n\ndef foo\n", "bar\n"])],
      moveFile: () => ["src/b.fake", "src/c.fake"],
  },
};
/** What someone else does to the workspace while a question waits. */
const swap = (): Step[] => {
  const p = g.of(["a.txt", "b.txt", "src", "docs", "docs/a.md", "node_modules/p", "app/target", "src/deep", "a.fake", "src/b.fake"]), at = "ws/" + p;
  return g.of<() => Step[]>([() => [{ do: "file", at, text: "someone else's alpha\n" }], () => [{ do: "rm", at }], () =>
    [{ do: "mv", at, to: `ws/moved-${g.below(1000)}` }, { do: "link", at, to: join(base, "outside") }],
    () => [{ do: "rm", at }, { do: "fifo", at }], () => [{ do: "rm", at }, { do: "link", at, to: "conf" }], () =>
      [{ do: "file", at: "ws/new.txt", text: "new\n" }], () => [{ do: "chmod", at, bits: "r-xr-xr-x" }],
    () => [{ do: "rm", at }, { do: "dir", at }], () => [{ do: "file", at: "ws/docs/late.txt", text: "late\n" }]])();
};
function world(kind: string): Step[] {
  const out: Step[] = FILES.filter(() => !chance(5)).map(f => ({ do: "file", at: "ws/" + f, text: text() }));
  const extra: Step[] = [{ do: "dir", at: "ws/empty/in/ner" }, { do: "link", at: "ws/lnk", to: "a.txt" }, { do: "link", at: "ws/lnkdir", to: "docs" },
    { do: "link", at: "ws/lnkout", to: join(base, "outside") },
    { do: "link", at: "ws/broken", to: "nowhere" }, { do: "fifo", at: "ws/pipe" }, { do: "hard", at: "ws/hard.txt", to: "outside/o.txt" },
      { do: "file", at: "ws/latin.txt", text: "caf\u00e9 TODO", latin1: true },
    { do: "file", at: "ws/two.bin", size: (1 << 20) + 1 }, { do: "file", at: "ws/closed.txt", text: "c" },
      { do: "chmod", at: "ws/closed.txt", bits: "---------" }, { do: "link", at: "ws/src/in", to: "../docs" },
    { do: "chmod", at: "ws/a.txt", bits: g.of(["rwxr-xr-x", "rw-------", "r--r--r--"]) }];
  out.push({ do: "file", at: "outside/o.txt", text: "outside TODO\n" }, { do: "file", at: "mount/m.txt", text: "mounted TODO\n" },
    { do: "file", at: "mount/k.pem", text: "PEM\n" },
    { do: "file", at: "home/.jharness/secrets", text: "MARKER\n" }, { do: "file", at: "home/.netrc", text: "MARKER\n" }, ...extra.filter(() => chance(3)));
  if (chance(40)) out.push({ do: "file", at: "ws/big.bin", size: (10 << 20) + 1 });
  if (chance(40)) out.push({ do: "many", at: "ws/many", n: g.of([999, 1000, 1001]) });
  // Every session makes it before the first process, whose sandbox closes it.
  if (kind !== "files") out.push({ do: "dir", at: "ws/.jharness" });
  if (kind === "git") {
    const git = (...args: string[]): Step => ({ do: "git", args });
    out.push(git("init", "-q", "-b", "main"), git("config", "user.email", "t@example.invalid"), git("config", "user.name", "T"));
    if (!chance(6)) out.push(git("add", "-A", ...chance(2) ? ["-f"] : []), git("commit", "-q", "-m", "base"));
    if (chance(2)) out.push(git("branch", "side"));
    if (chance(3)) out.push(git("remote", "add", "origin", g.of(["https://github.com/acme/menu.git", "git@github.com:a/b.git"])));
    for (const f of FILES.filter(() => chance(4))) out.push(chance(4) ? { do: "rm", at: "ws/" + f } : { do: "file", at: "ws/" + f,
      text: text() + "changed\n" });
    if (chance(3)) out.push(git("add", "-A", "-f"));
  }
  if (kind === "services") out.push({ do: "file", at: "home/.jharness/tools/py.json",
    text: JSON.stringify({ description: "Python", executable: "python3", proxy: "none", folder: {},
    operations: { version: { args: ["--version"] }, say: { args: ["-c", "{word}"] } },
      fields: { word: { type: "string", pattern: "[a-z -]{1,6}", required: true, description: "A word" } } }) });
  if (kind === "code") out.push({ do: "file", at: "ws/Widget.fake", text: "def Widget\n" }, { do: "chmod", at: "ws/Widget.fake", bits: "rwx------" },
    { do: "file", at: "ws/q.fake", text: "an ERROR here\n" }, { do: "file", at: "ws/a.fake", text: "def foo\nfoo()\n" },
    { do: "file", at: "ws/src/b.fake", text: g.of(["foo()\n", "import z\nimport y\n\nfoo foo\n"]) },
    { do: "file", at: "ws/fake_lsp_server.py", text: SERVER }, { do: "file", at: "ws/extra.json", text: JSON.stringify(extras()) });
  return out;
}
const SERVER = fs.readFileSync(join(import.meta.dir, "../../test/lsp/fake_lsp_server.py"), "utf8");
const extras = (): unknown[] => chance(2) ? [] : [{ kind: "create", uri: g.of([`{root}made-${g.below(9)}.fake`, "{root}new/made.fake", "{root}.env",
  "file:///etc/x", "{root}docs/made.fake"]) }];

const questions: Session[] = [], own: string[][] = [];
async function sessions(kind: string, n: number): Promise<void> {
  if (only !== "" && only !== kind) return;
  const calls = CALLS[kind]!, names = Object.keys(calls);
  for (let i = 0; i < Math.ceil(n * k); i++) {
    const has = ["checkpoints", "git", "builds", "http", "subagents", "planning", "mcp"].filter(h => h === "git" ? kind === "git" || kind === "services"
      && chance(8) : h === "checkpoints" ? !chance(4) : kind === "services" && !chance(8));
    const args = ["-I", join(ws, "fake_lsp_server.py"), "--extra", join(ws, "extra.json"), ...chance(4) ? ["--rename-files"] : [], ...chance(3)
      ? ["--two-edits"] : [], ...chance(6) ? ["--empty-rename"] : []];
    const q: Session = {
      kind, base, agent: g.of(["main", "main", "main", "sub-1", "plugin-p"]), home: kind === "files" && chance(6) ? "ws/home" : "home", make: world(kind),
        mounts: chance(2) ? ["mount"] : [], deny: chance(2) ? ["vault/"] : [],
      gate: some(1 + g.below(5), () => ({ allow: !chance(5), ...chance(4) && { by: g.of(["terminal", "browser"]) },
        ...chance(kind === "git" ? 1e9 : 5) && { then: swap() } })),
      ...chance(4) && { hooks: some(1 + g.below(4), () => chance(5) ? "guard: not that" : null) }, ...chance(8) && { precheck: true }, has, ...chance(4)
        && { walks: true },
      ...kind === "code" && { servers: JSON.stringify({ languageServers: { fake: { command: "python3", args, files: ["*.fake"], settle: "100ms",
        wait: "2s" } } }) },
      calls: some(kind === "code" ? 6 : 8, () => { const name = g.of(names); return [name, ...calls[name]!()]; }),
    };
    questions.push(q);
    own.push(await answers(q));
  }
}
await sessions("files", 1200);
await sessions("services", 400);
await sessions("git", 240);
await sessions("code", 120);
const missing = only !== "" ? [] : [...METHODS.keys()].filter(m => !questions.some(q => q.calls.some(c => c[0] === m)));
if (missing.length > 0 && k >= 1) throw new Error("never asked: " + missing.join(", "));
wipe(base);
await Bun.write(join(out, "questions"), questions.map(q => JSON.stringify(q) + "\n").join(""));
await Bun.write(join(out, "bun"), own.map(a => JSON.stringify(a) + "\n").join(""));
process.exit(0);
