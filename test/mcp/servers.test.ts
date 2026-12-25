// The session's servers in the real sandbox, and what a hostile one may do: things the original leaves to its agent tests, or that only
// one thread makes a question.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { parse as settings } from "../../src/config/mcpsettings.ts";
import { from, type Obj } from "../../src/config/jsonread.ts";
import { EventBus, toLine, type Event } from "../../src/events/bus.ts";
import { plain, write, type Exact, type Fields } from "../../src/events/json.ts";
import { McpClient, texts } from "../../src/mcp/mcpclient.ts";
import { McpServers, type Session } from "../../src/mcp/mcpservers.ts";
import { client as http } from "../../src/net/httpclient.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import * as Chaos from "../support/chaosserver.ts";
import { cleanUp, dir, exists, file } from "../support/help.ts";
import { longestWait } from "../support/holds.ts";
import { proxied } from "../support/proxied.ts";
import { box, failure, main, policyOf, processesWith, sandbox } from "../support/sandbox.ts";
import { TestProxy } from "../support/testproxy.ts";
import { fails, INFO, stdio } from "./help.ts";

let unproxied: () => Promise<void>;
beforeAll(async () => { unproxied = await proxied(); });
afterAll(() => unproxied());
afterEach(cleanUp);
const MB = 1 << 20;

describe("servers in the sandbox", () => {
  const SECRET = "tok-90ab12cd34";
  async function session(use: (s: Session, start: (servers: Fields) => Promise<McpServers>, events: Event[], proxy: TestProxy) =>
    Promise<void>): Promise<void> {
    const b = box(), events: Event[] = [], bus = new EventBus("s-mcp"), all: McpServers[] = [];
    bus.subscribe(e => events.push(e));
    copyFileSync(join(import.meta.dir, "fake_mcp_server.py"), join(b.ws, "server.py"));
    const proxy = await TestProxy.open(await sandbox(policyOf(b)), dir(b.tmp, "net"), bus);
    try {
      const s: Session = { runner: new ProcessRunner(bus, () => main, 4000, proxy.sandbox), workspace: b.ws, home: b.home, secrets: n => n === "FAKE"
        ? ` ${SECRET}\n` : null };
      await use(s, async servers => { const m = await McpServers.start(parse(servers), s, bus, () => main); all.push(m); return m; }, events, proxy);
      expect(await processesWith(b.ws + "/server.py"), "no server is left").not.toEqual([]);
    } finally {
      await Promise.all(all.map(m => m.close()));
      await proxy.close();
    }
    expect(await processesWith(b.ws + "/server.py"), "no server is left").toEqual([]);
    expect(events.filter(e => e.type === "process.completed").length).toBe(events.filter(e => e.type === "process.started").length);
    for (const e of events) for (const secret of [SECRET, proxy.password]) expect(toLine(e)).not.toContain(secret);
  }
  const parse = (servers: Fields): ReturnType<typeof settings> => settings(from({ servers }) as Obj, "test");
  const python = (ws: string, more: Fields = {}): Fields => ({ command: "python3", args: ["-I", ws + "/server.py"], ...more });
  const connected = (events: Event[]): Fields[] => events.filter(e => e.type === "mcp.connected").map(e => e.body);

  test("they start with their secrets and folders, are called, reloaded and stopped", () => session(async (s, start, events) => {
    const one = { a: python(s.workspace, { secretEnv: { FAKE_TOKEN: "FAKE" }, writable: ["~/state/a"] }), b: python(s.workspace),
      none: python(s.workspace, { secretEnv: { X: "MISSING" } }),
      gone: { command: "no-such-program" }, bad: { command: "python3", args: ["-c", "import sys; print('it broke', file=sys.stderr); sys.exit(3)"] } };
    const m = await start(one);
    expect(exists(s.home + "/state/a")).toBeTrue();
    expect(texts(await m.call("a", "env", {}))).toEqual(["token length " + SECRET.length]);
    expect(texts(await m.call("a", "add", { a: 2, b: 3 }))).toEqual(["5"]);
    expect(events.at(-1)!.body).toMatchObject({ server: "a", tool: "add", isError: false });
    expect(connected(events).map(b => [b["server"], b["tools"]])).toEqual([["a", 3], ["b", 3], ["none", 0], ["gone", 0], ["bad", 0]]);
    expect(m.servers.get("none")!.error).toBe("secret MISSING for X is not set (environment or ~/.jharness/secrets)");
    expect(m.servers.get("gone")!.error).toBe("no-such-program was not found on PATH outside the workspace");
    expect(m.servers.get("bad")!.error).toStartWith("the server closed the connection: ");
    expect(m.servers.get("bad")!.error).toContain(" (stderr: it broke)");
    expect(m.list("b")).toMatchObject([{ server: "b", transport: "stdio", available: true }]);
    expect((await failure(() => m.list("x"))).message).toBe('no MCP server "x" (servers: a, b, none, gone, bad)');
    expect((await failure(() => m.check("a", "x"))).message).toBe('a has no tool "x" (tools: echo, add, env)');
    expect((await failure(() => m.check("gone", "x"))).message).toStartWith("MCP server gone isn't available: no-such-program");

    const kept = m.servers.get("a")!.process, two = { a: one.a, b: python(s.workspace, { timeout: "5s" }), c: python(s.workspace) };
    expect(await m.reload(parse(one), parse(two))).toEqual(new Map([
      ["none", { change: "removed", error: null }], ["gone", { change: "removed", error: null }], ["bad", { change: "removed", error: null }],
      ["b", { change: "changed", error: null }], ["c", { change: "added", error: null }]]));
    expect([...m.servers.keys()]).toEqual(["a", "b", "c"]);
    expect(m.servers.get("a")!.process).toBe(kept);
    expect(kept!.alive).toBeTrue();
  }), 60_000);

  test("the proxy password a server sends back isn't shown", () => session(async (s, start, _, proxy) => {
    file(s.workspace + "/leak.py", 'import json,os,sys\nfor l in sys.stdin:\n m=json.loads(l)\n'
      + ' if "id" in m: print(json.dumps({"jsonrpc":"2.0","id":m["id"],"error":{"code":1,"message":os.environ["HTTP_PROXY"]}}),flush=True)\n');
    const m = await start({ leak: { command: "python3", args: ["-I", s.workspace + "/leak.py"] }, a: python(s.workspace) });
    expect(m.servers.get("leak")!.error).toStartWith(`the server answered 1: http://jharness:***@127.0.0.1:${proxy.port}`);
  }), 60_000);

  test("closing ends a start that is under way", async () => {
    let m!: McpServers;
    await session(async (s, start, events) => {
      await start({ a: python(s.workspace) });
      m = await start({});
      const silent = parse({ hangs: { command: "python3", args: ["-c", "import time; time.sleep(100)", s.workspace + "/server.py"] } }), t0 = performance.now();
      const reload = m.reload(parse({}), silent);
      while (events.filter(e => e.type === "process.started").length < 2) await Bun.sleep(5);
      await m.close();
      expect((await reload).get("hangs")!.error).toStartWith("the server closed the connection");
      expect(performance.now() - t0).toBeLessThan(10_000);
      expect([...(await m.reload(silent, parse({ b: python(s.workspace) }))).values()].at(-1)!.error).toBe("the session is ending");
    });
  }, 60_000);
});

describe("hostile servers", () => {
  const items = (n: number, of: string): string => `[${Array.from({ length: n }, () => of).join(",")}]`;
  test("5 MB in any shape don't hold the thread", async () => {
    const shapes = [`"${"é".repeat(5 * MB / 2)}"`, items(5 * MB / 40, '{"type":"text","text":"some words"}'), items(5 * MB / 9, "73519024"),
      `{"a":"${"73519".repeat(MB)}"}`,
      `"${"\\n".repeat(5 * MB / 2)}"`, `[${" ".repeat(5 * MB)}]`];
    for (const [i, shape] of shapes.entries()) {
      const reply = Buffer.from(`{"jsonrpc":"2.0","id":1,"result":${shape}}\n`);
      let say!: (b: Uint8Array) => void;
      const { client: c } = stdio((_, ends) => { say = ends.say; }, ["73519024", "tok-5f3a9c2e71"]), called = c.callTool("t", null, 60_000);
      while (!say) await Bun.sleep(1);
      const { longest } = await longestWait(async () => { say(reply); await called; });
      expect(longest, `shape ${i}`).toBeLessThan(80);
    }
  }, 60_000);

  test("a flood of its own requests, and one that never reads the answers", async () => {
    let written = 0;
    const ping = Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping"}\n'.repeat(1000)), before = process.memoryUsage().rss;
    let pulled = 0, over = false;
    // It never takes what is written, and would send for ever.
    const from = new ReadableStream<Uint8Array>({ pull(c) { pulled++; if (over) c.close(); else c.enqueue(ping.slice()); } }, { highWaterMark: 0 });
    const c = McpClient.stdio(from, { write() { written++; return new Promise(() => {}); }, end: async () => {} });
    const { longest } = await longestWait(async () => expect(await fails(c.initialize(500))).toBe("McpException: initialize took longer than 0 s"));
    over = true;
    expect(longest).toBeLessThan(60);
    expect([written, pulled], "nothing more is read").toEqual([1, 1]);
    expect(process.memoryUsage().rss - before).toBeLessThan(100 * MB);
  });
  test("an endless flood of messages lets others go on, and the time limit too", async () => {
    let over = false;
    const junk = Buffer.from('{"jsonrpc":"2.0","method":"x"}\n\n{}\n[\n'.repeat(2000));
    const from = new ReadableStream<Uint8Array>({ pull(c) { if (over) c.close(); else c.enqueue(junk.slice()); } });
    const c = McpClient.stdio(from, { write: async () => {}, end: async () => {} });
    const { longest } = await longestWait(async () => expect(await fails(c.initialize(1000))).toBe("McpException: initialize took longer than 1 s"));
    over = true;
    expect(longest).toBeLessThan(60);
  });

  test("a list of tools that never ends is given up", async () => {
    const page = (n: number, size: number): string => items(n, `{"name":"t","description":"${"x".repeat(size)}"}`);
    const of = (tools: string): McpClient => stdio((m, { say }) =>
      say(`{"jsonrpc":"2.0","id":${m["id"]},"result":{"tools":${tools},"nextCursor":"more"}}\n`)).client;
    expect(await fails(of(page(10, 100_000)).listTools(10_000))).toBe("McpException: the server's list of tools is longer than 8 MiB");
    expect(await of(page(3000, 1)).listTools(10_000)).toHaveLength(10_000);
    expect(await of("[]").listTools(10_000)).toHaveLength(0);
  }, 30_000);

  test("an error of megabytes is cut", async () => {
    const { client: c } = stdio((m, { say }) => say(`{"id":${m["id"]},"error":{"code":-1,"message":"${"tok-5f3a9c2e71".repeat(100_000)}"}}\n`),
      ["tok-5f3a9c2e71x"]);
    const m = await fails(c.initialize(5000));
    expect(m.length).toBeLessThan(70_000);
    expect(m).toEndWith("…");
  });

  test("a call ends when its caller is cancelled, over pipes and HTTP", async () => {
    const s = await Chaos.ChaosServer.start();
    try {
      s.enqueue({ kind: "silent", ms: 60_000 });
      for (const c of [stdio(() => {}).client, McpClient.http(http(), s.url + "/mcp", null)]) {
        const esc = new AbortController(), t0 = performance.now();
        setTimeout(() => esc.abort(), 100);
        expect(await Cancel.by(esc.signal, () => fails(c.callTool("t", {}, 60_000)))).toBe("McpException: interrupted");
        expect(performance.now() - t0).toBeLessThan(5000);
      }
    } finally { await s.close(); }
  });

  test("a result comes back with its numbers and names as they were", async () => {
    const result = '{"2":1,"1":12345678901234567890,"x":1.0,"__proto__":{"a":null}}';
    const { client: c } = stdio((m, { say }) => say(`{"id":${m["id"]},"result":${m["method"] === "initialize" ? write(INFO) : result}}\n`));
    expect(write(await c.callTool("t", {}, 5000))).toBe(result);
    expect(plain(await c.callTool("t", {}, 5000) as Exact)).toHaveProperty("x", 1);
  });
});
