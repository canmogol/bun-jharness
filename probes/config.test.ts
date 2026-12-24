import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Engine, PROFILES, type Host, type Limits } from "../src/engine.ts";
import { Policy } from "../src/policy.ts";

const EX = "third_party/jharness/examples/";
const read = (p: string): string => readFileSync(EX + p, "utf8");

/** Types end where data from outside begins: this checks shape and unknown keys while the program runs. */
type Shape = "text" | "number" | "any" | "texts" | { [key: string]: Shape };
function check(v: unknown, s: Shape, at = "settings"): void {
  const no = (what: string): never => { throw new Error(`${at} must be ${what}`); };
  if (s === "any") return;
  if (s === "text") { if (typeof v !== "string") no("text"); return; }
  if (s === "number") { if (typeof v !== "number") no("a number"); return; }
  if (s === "texts") { if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) no("a list of texts"); return; }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return no("an object");
  for (const [k, x] of Object.entries(v)) {
    const t = Object.hasOwn(s, k) ? s[k] : s["*"];
    if (t === undefined) throw new Error(`${at}.${k} is unknown`);
    check(x, t, `${at}.${k}`);
  }
}
const SETTINGS: Shape = {
  model: "text", models: { "*": { provider: "text", model: "text", notes: "text", baseUrl: "text", apiKeyEnv: "text", contextWindow: "number", responseTimeout: "text" } },
  permissions: { mode: "text" }, agent: { maxSteps: "number", subagentsRunning: "number" }, files: { deny: "texts", checkpointDays: "number" },
  ui: { events: "text", thinking: "text", statusLine: "any" }, git: { credentials: { "*": "text" } },
  mcp: { servers: { "*": { command: "text", url: "text", args: "texts", writable: "texts", tokenSecret: "text" } } },
};

test("examples/settings.json loads, every key known, and its deny globs work", () => {
  const s = JSON.parse(read("settings.json")) as { model: string; models: Record<string, { model: string }>; files: { deny: string[] } };
  check(s, SETTINGS);
  expect(() => check({ ...s, modle: "x" }, SETTINGS)).toThrow("settings.modle is unknown");
  expect(() => check({ ...s, model: 1 }, SETTINGS)).toThrow("settings.model must be text");
  expect(s.models[s.model]!.model).toBe("claude-opus-5-6");
  const ws = mkdtempSync("/var/tmp/config-");
  for (const f of ["cert.p12", "a/b/cert.p12", "secrets/x/y.txt", "sub/secrets/z.txt", "fine.txt"]) { mkdirSync(dirname(join(ws, f)), { recursive: true }); writeFileSync(join(ws, f), ""); }
  const p = new Policy(ws, [], s.files.deny, []);
  for (const f of ["cert.p12", "a/b/cert.p12", "secrets/x/y.txt", "sub/secrets/z.txt"]) expect(() => p.read(f)).toThrow("deny list");
  expect(p.read("fine.txt").rel).toBe("fine.txt");
  rmSync(ws, { recursive: true });
});

test("every JSON file among the examples parses", () => {
  let n = 0;
  for (const f of new Bun.Glob("**/*.json").scanSync({ cwd: EX, dot: true })) { JSON.parse(read(f)); n++; }
  expect(n).toBeGreaterThan(4);
});

// JHarness's example extensions, unchanged, in the locked engine: functions, a hook, a command, a plugin, helpers of an agent
// and a skill, and a status line script.
const host: Host = (m, a) => {
  const v = m === "listFiles" ? '{"files":["src/A.java","src/B.java"],"truncated":false}' : m === "readFile" ? "one\ntwo\n"
    : m === "grep" ? '{"matches":[{"path":"src/A.java","line":1,"text":"TODO a"},{"path":"x.md","line":2,"text":"TODO b"}],"truncated":false}'
    : a[0]?.includes('"log"') ? '{"exitCode":0,"output":"abc123 Add a thing\\ndef456 Fix it\\n"}' : a[0]?.includes('"diff"') ? '{"exitCode":0,"output":"+x\\n"}'
    : '{"exitCode":0,"output":"## main...origin/main\\n M src/A.java\\nR  old.txt -> new.txt\\n"}';
  return JSON.stringify({ value: v });
};
const engines: Engine[] = [];
afterAll(() => engines.forEach((e) => e.close()));
const go = async (l: Limits, js: string, functions: { name: string; code: string }[] = []): Promise<string | null> => {
  const e = new Engine(l, { functions, spare: false, program: "bin/jharness-engine" });
  engines.push(e);
  const r = await e.run(js, host);
  return r.status === "ok" ? r.value : `${r.status}: ${r.error}`;
};
test("the example extensions run unchanged", async () => {
  const fns = ["files", "lines", "matches"].map((name) => ({ name, code: read(`.jharness/functions/${name}.js`) }));
  expect(await go(PROFILES.main, `fn.matches("TODO", fn.files("**/*.java")).length + fn.lines("a").join("|")`, fns)).toBe("1one|two");
  expect(await go(PROFILES.main, `fn.nope()`, fns)).toBe("error: Error: there is no fn.nope; api.functions() lists the saved ones");
  expect(await go(PROFILES.main, `fn.bad()`, [{ name: "bad", code: "function bad( {" }])).toStartWith("error: Error: fn.bad failed to load:");
  expect(await go(PROFILES.subagent, read(".jharness/hooks/guard.js") + `;JSON.stringify([preTool({api: "git", detail: {op: "push", ref: "main"}}).block, preTool({api: "readFile", detail: {path: "a"}}), stop({calls: [{api: "writeFile", status: "ok"}], continued: 0, agent: "main"}).continue.length > 20])`))
    .toBe('["pushing to main is not allowed; push a branch and open a pull request",null,true]');
  expect(await go(PROFILES.subagent, read(".jharness/commands/changed.js") + ";run('').print")).toBe(" M src/A.java\nR  old.txt -> new.txt");
  expect(await go(PROFILES.plugin, read(".jharness/plugins/changes/plugin.js") + `;const r = onEvents([{type: "file.changed", path: "a.txt"}], init({}).state); r.display.line + r.emit[0].files`)).toBe("main · 1 file changed1");
  expect(await go(PROFILES.subagent, read(".jharness/agents/reviewer/helpers.js") + `;changedFiles().join() + diffOf("a")`)).toBe("src/A.java,new.txt+x\n");
  expect(await go(PROFILES.main, read(".jharness/skills/release-notes/helpers.js") + `;commitsSince()[1].subject`)).toBe("Fix it");
  expect(await go(PROFILES.subagent, read("statusline.js") + `;status({model: "m", context: {percent: 5, estimated: true}, plan: false, agents: {running: 0, held: 0}, costUsd: 1.5, busy: false, turn: 2, branch: "main", detached: false})`)).toBe("m | 5%~ | $1.50 | turn 2 | on main");
}, 20_000);
