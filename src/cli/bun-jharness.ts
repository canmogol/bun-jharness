// bun-jharness is a thin drop-in for JHarness's headless mode with recorded replies: just enough for scripts/eval.py --replay
// and scripts/perf-bench.py measure-cli. It has no model client: without --replay it stops with exit code 2.
import { readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Api, type Mode } from "../api.ts";
import { Engine, PROFILES } from "../engine.ts";
import { Events } from "../events.ts";
import { loadReplay, Loop } from "../loop.ts";
import { Policy } from "../policy.ts";

const VERSION = "jharness 0.0.4-bun-spike";
const say = (fd: number, s: string): void => { const b = Buffer.from(s + "\n"); for (let at = 0; at < b.length; ) at += writeSync(fd, b, at); };

interface Options { cwd: string; home: string; output: string; mode: Mode; replay: string; prompt: string | null }

function parse(args: string[]): Options {
  const o: Record<string, string> = { "--cwd": ".", "--home": "", "--output": "text", "--mode": "ask", "--replay": "" };
  let prompt: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!, eq = a.startsWith("--") ? a.indexOf("=") : -1, name = eq < 0 ? a : a.slice(0, eq);
    if (!Object.hasOwn(o, name) && name !== "-p" && name !== "--print") throw new Error(`unknown option: '${a}'`);
    const value = eq < 0 ? args[++i] : a.slice(eq + 1);
    if (value === undefined) throw new Error(`missing value for option '${name}'`);
    if (name === "-p" || name === "--print") prompt = value;
    else o[name] = value;
  }
  if (!["text", "json", "stream-json"].includes(o["--output"]!)) throw new Error("--output must be text, json or stream-json");
  if (!["plan", "ask", "accept-edits", "auto"].includes(o["--mode"]!)) throw new Error("--mode must be plan, ask, accept-edits or auto");
  if (prompt === null) throw new Error("this spike only runs with -p PROMPT");
  if (!o["--home"]) throw new Error("this spike always needs --home, so that it never touches a real ~/.jharness");
  if (!o["--replay"]) throw new Error("this spike has no model client: pass --replay FILE");
  return { cwd: o["--cwd"]!, home: o["--home"], output: o["--output"]!, mode: o["--mode"] as Mode, replay: o["--replay"], prompt };
}

async function run(args: string[]): Promise<number> {
  let o: Options, engine: Engine | null = null;
  try { o = parse(args); } catch (e) { say(2, (e as Error).message); return 2; }
  const started = performance.now();
  let bus: Events, pol: Policy, replay;
  try {
    replay = loadReplay(o.replay);
    let deny: string[] = [];
    try {
      const s = JSON.parse(readFileSync(join(o.home, ".jharness", "settings.json"), "utf8")) as { files?: { deny?: string[] } };
      deny = s.files?.deny ?? [];
    } catch (e) { if ((e as { code?: string }).code !== "ENOENT") throw new Error("settings.json: " + (e as Error).message); }
    pol = new Policy(o.cwd, [], deny, [o.home, homedir()]);
    bus = new Events(o.home, pol.root, o.output === "stream-json");
  } catch (e) { say(2, "jharness: " + (e as Error).message); return 2; }
  engine = new Engine(PROFILES.main);
  bus.publish("session.started", { workspace: pol.root, provider: "replay", model: "replay", trusted: false, offline: false });
  const api = new Api(bus, pol, o.mode), loop = new Loop(bus, engine, api, replay);
  let signalled = 0;
  for (const [s, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.on(s, () => { signalled ||= code; loop.interrupt(); });
  const r = await loop.turn(o.prompt!);
  engine.close();
  api.close();
  const exitCode = signalled ? signalled : r.stop === "done" ? 0 : 1;
  if (o.output === "text") {
    say(1, r.reply);
    if (r.error) say(2, r.error);
  } else {
    say(1, JSON.stringify({ type: "result", session: bus.session, stopReason: r.stop, reply: r.reply, steps: r.steps, ...(r.error ? { error: r.error } : {}), exitCode,
      durationMs: Math.trunc(performance.now() - started), usage: loop.usage(), filesChanged: bus.changed, denied: bus.denied, subagents: [] }));
  }
  bus.close();
  return exitCode;
}

const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === "--version" || args[0] === "-V")) {
  say(1, VERSION);
  process.exit(0);
}
// Not a top-level await: --bytecode builds CommonJS, which has none.
void run(args).catch((e: unknown) => { say(2, "jharness crashed: " + (e instanceof Error ? e.stack : String(e))); return 3; }).then((status) => process.exit(status));
