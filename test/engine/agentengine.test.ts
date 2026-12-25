import { afterEach, describe, expect, test } from "bun:test";
import { forModel, type AgentEngine } from "../../src/engine/agentengine.ts";
import { Clock, type Host } from "../../src/engine/engine.ts";
import { MB } from "../../src/engine/wire.ts";
import { engine, files } from "../support/engine.ts";

const open: AgentEngine[] = [];
const make = (...a: Parameters<typeof engine>): ReturnType<typeof engine> => { const m = engine(...a); open.push(m.e); return m; };
afterEach(() => { for (const e of open.splice(0)) e.close(); });

describe("AgentIsolateTest", () => {
  test("valuesOutputAndErrors", async () => {
    const { e, types } = make(), value = async (js: string): Promise<string | null> => (await e.run(js, files)).value;
    expect([await value("1 + 1"), await value("'hi'"), await value("({a:[1,2]})"), await value("undefined")]).toEqual(["2", "hi", '{"a":[1,2]}', null]);
    expect((await e.run("console.log('hello'); 3", files)).output).toBe("hello\n");
    const thrown = await e.run("const a = 1;\nconst b = 2;\nthrow new Error('boom');\n", files);
    expect([thrown.status, thrown.line]).toEqual(["error", 3]);
    expect(thrown.error).toContain("boom");
    expect(forModel(thrown)).toContain("Error at line 3");
    const syntax = await e.run("let x = ;", files);
    expect([syntax.status, syntax.line]).toEqual(["error", 1]);
    expect(types()).toContain("sandbox.run_started");
    expect(types()).toContain("sandbox.run_completed");
  });
  test("freshContextPerRunOnTheSameEngine", async () => {
    const { e } = make();
    expect((await e.run("globalThis.leftover = 1; leftover", files)).value).toBe("1");
    expect((await e.run("typeof leftover", files)).value).toBe("undefined");
  });
  test("noHostAccessBeyondApi", async () => {
    const { e } = make();
    for (const name of ["Java", "Polyglot", "Bun", "process", "require", "fetch"]) expect((await e.run("typeof " + name, files)).value, name).toBe("undefined");
    expect((await e.run("Object.isFrozen(api)", files)).value).toBe("true");
    expect((await e.run("api.readFile = () => 'x'; 'use strict'; (function(){'use strict'; api.x = 1})()", files)).status).toBe("error");
    expect((await e.run("new Worker('x')", files)).status).toBe("error");
  });
  test("cpuLimitTripsAndTheNextRunWorks", async () => {
    const { e, types } = make({ cpuMs: 1000 }, { "sandbox.MaxCPUTime": "1s" }), r = await e.run("while (true) {}", files);
    expect([r.status, r.limit, r.error]).toEqual(["limit", "sandbox.MaxCPUTime", "Maximum CPU time limit of 1s exceeded."]);
    expect(types()).toContain("sandbox.limit_exceeded");
    expect((await e.run("api.readFile('src/App.java').length > 0", files)).value).toBe("true");
  });
  // JavaScriptCore gives up on a slow pattern by itself; in a loop the limit ends it (product/differences.md).
  test("cpuLimitInsideRegexBacktrackingIsNamed", async () => {
    const { e } = make({ cpuMs: 1000 }), r = await e.run("for (;;) /^(a+)+\\1$/.test('a'.repeat(60) + '!')", files);
    expect([r.status, r.limit]).toEqual(["limit", "sandbox.MaxCPUTime"]);
    expect(r.error).toContain("CPU time");
    expect((await e.run("/^a+$/.test('a'.repeat(5000) + '!')", files)).status).toBe("ok");
  });
  test("heapLimitTripsAndTheNextRunWorks", async () => {
    const { e } = make({ heap: 64 * MB, memory: 256 * MB }), r = await e.run("const a = []; while (true) { a.push(new Array(100000).fill(1)); }", files);
    expect([r.status, r.limit]).toEqual(["limit", "sandbox.MaxHeapMemory"]);
    expect((await e.run("1 + 2", files)).value).toBe("3");
  });
  test("outputLimitTrips", async () => {
    const r = await make({ output: 1024 }).e.run("for (let i = 0; i < 1000; i++) console.log('x'.repeat(100));", files);
    expect(r.status).toBe("limit");
    expect(r.output.length).toBeLessThanOrEqual(2048);
  });
  test("wallClockCancelsAndTheNextRunWorks", async () => {
    const { e, events } = make({ wallMs: 1000 }), t0 = performance.now(), r = await e.run("while (true) {}", files);
    expect([r.status, r.limit]).toEqual(["cancelled", "wallClock"]);
    expect(performance.now() - t0).toBeLessThan(8000);
    expect(events.some(x => x.type === "sandbox.watchdog" && x.body["step"] === "context_close")).toBe(true);
    expect((await e.run("1", files)).status).toBe("ok");
  });
  test("permissionWaitsDoNotCountTowardTheWallClock", async () => {
    const slow: Host = async (_, __, clock) => {
      clock.pause();
      await Bun.sleep(700);
      clock.resume();
      return '{"value":"x"}';
    };
    expect((await make({ wallMs: 1000 }).e.run("api.readFile('src/App.java'); api.readFile('src/App.java'); 'done'", slow)).value).toBe("done");
  });
});

describe("WatchdogTest", () => {
  test("pausedTimeIsNotCounted", async () => {
    const c = new Clock();
    c.pause();
    c.pause();
    await Bun.sleep(150);
    c.resume();
    expect(c.isPaused).toBe(true);
    c.resume();
    expect(c.isPaused).toBe(false);
    expect(c.wall).toBeLessThan(100);
  });
});

// What the original tests through its agents, hooks and functions, or not at all.
describe("what a block starts with", () => {
  const calls = (): { host: Host; seen: string[] } => {
    const seen: string[] = [];
    return { seen, host: (m, a) => { seen.push(m + " " + a.join()); return '{"value":"{}"}'; } };
  };
  test("helpers are there, and run once even when the block declares a built-in's name", async () => {
    const { e } = make(), { host, seen } = calls();
    e.helpers = "api.stat('from helpers'); const Set = 'mine'; function twice(n) { return 2 * n; }";
    expect((await e.run("const Map = 1; [twice(4), Set, Map].join()", host)).value).toBe("8,mine,1");
    expect(seen).toEqual(["stat from helpers"]);
  });
  test("a mistake in the helpers, and a limit in them, say where it was", async () => {
    const { e } = make({ cpuMs: 1000 });
    e.helpers = "null.x";
    const r = await e.run("1", files);
    expect([r.status, r.line]).toEqual(["error", 0]);
    expect(r.error).toStartWith("in the agent's helpers.js: TypeError");
    e.helpers = "for (;;);";
    expect((await e.run("1", files)).error).toBe("in the agent's helpers.js: Maximum CPU time limit of 1s exceeded.");
  });
  test("a skill's broken helpers don't stop the block", async () => {
    const { e } = make();
    e.skillHelpers = () => [{ name: "bad", code: "nope()" }, { name: "good", code: "const fromSkill = 5" }];
    const r = await e.run("fromSkill", files);
    expect(r.value).toBe("5");
    expect(r.output).toStartWith("[the skill bad's helpers.js failed: ReferenceError");
  });
  test("saved functions load when used, and a broken one fails only then", async () => {
    const { e } = make();
    e.functions = () => [{ name: "add", code: "// Adds\nfunction add(a, b) { return a + b; }" }, { name: "bad", code: "function bad( {" }];
    expect((await e.run("fn.add(1, 2)", files)).value).toBe("3");
    expect((await e.run("fn.bad()", files)).error).toContain("fn.bad failed to load: ");
    expect((await e.run("fn.nope()", files)).error).toContain("there is no fn.nope; api.functions() lists the saved ones");
    e.functions = () => { throw new Error("the folder is gone"); };
    expect((await e.run("1", files)).value).toBe("1");
  });
  test("a block that only parses doesn't run", async () => {
    const { e } = make();
    expect(await e.check("while (true) {}")).toBeNull();
    expect(await e.check("let a;\nlet b = ;")).toEqual({ error: expect.stringContaining("SyntaxError"), line: 2 });
  });
  test("Esc ends a run, and one that waits for the host", async () => {
    const { e } = make();
    for (const js of ["for (;;);", "api.stat('x')"]) {
      setTimeout(() => e.cancel(), 100);
      const r = await e.run(js, () => new Promise<string>(() => {}));
      expect([r.status, r.error]).toEqual(["cancelled", "interrupted"]);
    }
  });
});
