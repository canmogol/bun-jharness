// The code in a reply, a failed model request in words, and the rules on other small data.
import { describe, expect, test } from "bun:test";
import { command, done, pending, singular, type ExtensionChange } from "../../src/agent/extensionchange.ts";
import { find, unrun } from "../../src/agent/jsblocks.ts";
import * as Trouble from "../../src/agent/modeltrouble.ts";
import { TurnCounter } from "../../src/agent/turncounter.ts";
import { Gen } from "../support/gen.ts";

const first = async (reply: string | null): Promise<string | null> => (await find(reply))?.code ?? null;
describe("JsBlocksTest", () => {
  test("a run of fence characters one short of the fence that opened the block takes no time", async () => {
    for (const c of ["`", "~"]) {
      const n = 300_000, reply = `${c.repeat(n)}js\n${c.repeat(n - 1)}\n${"x".repeat(n)}`, t0 = performance.now();
      expect(await find(reply), c).toEqual({ code: `${c.repeat(n - 1)}\n${"x".repeat(n)}`, ignored: 0 });
      expect(await unrun(`${c.repeat(n)}text\n${c.repeat(n - 1)}\n${"x".repeat(n)}`)).toBeNull();
      expect(performance.now() - t0, c).toBeLessThan(1000);
    }
    expect(await find("````js\na\n```\nb\n`````\n```js\nc\n```"), "a longer one closes, a shorter one doesn't").toEqual({ code: "a\n```\nb", ignored: 1 });
  });
  test("firstJsBlock", async () => {
    expect(await first("Let me look.\n```js\napi.readFile('a')\n```\nthen more")).toBe("api.readFile('a')");
    expect(await first("```javascript\n1\n2\n```")).toBe("1\n2");
    expect(await first("```JS\nx\n```")).toBe("x");
    expect(await first("```js\na\n```\n```js\nb\n```")).toBe("a");
  });
  test("skipsOtherBlocks", async () => {
    expect(await first("```json\n{\"a\":1}\n```\n```\nplain\n```\n```ts\nlet x: number\n```\n```js\nrun()\n```")).toBe("run()");
    for (const none of ["All done: I fixed the bug.", "```python\nprint(1)\n```", null]) expect(await first(none)).toBeNull();
  });
  test("longerFencesAndTildes", async () => {
    expect(await first("````js\nconst s = \"```\";\n````")).toBe('const s = "```";');
    expect(await first("~~~js\ny\n~~~")).toBe("y");
  });
  test("countsLaterJsBlocks", async () => {
    expect(await find("```js\na\n```")).toEqual({ code: "a", ignored: 0 });
    expect(await find("```js\na\n```\ntext\n```javascript\nb\n```\n~~~JS\nc\n~~~")).toEqual({ code: "a", ignored: 2 });
    expect(await find("```json\n{}\n```\n```js\na\n```\n```ts\nb\n```\n```\nc\n```\n```python\nd\n```")).toEqual({ code: "a", ignored: 0 });
    expect(await find("```js\na\n```\n```js\nb\n"), "an unclosed last block counts").toEqual({ code: "a", ignored: 1 });
    expect(await find("````js\nconst s = \"```js\";\n````")).toEqual({ code: 'const s = "```js";', ignored: 0 });
    expect(await find("```ts\nx\n```")).toBeNull();
    expect(await find(null)).toBeNull();
  });
  test("unclosedBlockRunsToTheEnd", async () => {
    expect(await first("```js\napi.grep({pattern: 'x'})\n")).toBe("api.grep({pattern: 'x'})");
    expect(await first("```js\n```")).toBe("");
  });
  test("a fence at the reply's very end is no block", async () => expect(await first("text\n```js")).toBeNull());
  test("a line ends as Java has it", async () => {
    expect(await first("```js\r\nx\r\n```\r\ny")).toBe("\nx\r");
    expect(await first("a\u0085```js\nx\n```\u2028b")).toBe("x");
  });
  test("unrunCode", async () => {
    const user = "const r = api.readFile(\"/w/README.md\");\nr.length > 6000 ? r.slice(0, 6000) : r;\n```\n```", outside = "code outside a code block";
    expect(await unrun(user), "the reply from the report").toBe(outside);
    expect(await unrun('Let me look.\napi.listFiles({glob: "*.md"})')).toBe(outside);
    expect(await unrun('JSON.parse(api.grep({pattern: "TODO"})).matches')).toBe(outside);
    expect(await unrun("```\napi.readFile('a.txt')\n```")).toBe("a code block with no js label");
    expect(await unrun("```ts\nconst x: string = api.readFile('a.txt');\n```")).toBe("a code block marked ts, not js");
    for (const fine of ["```js\napi.readFile('a.txt')\n```", "I read it with api.readFile and changed two lines.", "Use `api.readFile(path)` to read a file.",
      '```json\n{"a": 1}\n```\nDone.',
      "All done: a.txt says new.", null]) expect(await unrun(fine), String(fine)).toBeNull();
  });
  test("unrunIsLinearOnLongLines", async () => {
    const start = performance.now(), blanks = " ".repeat(200_000);
    expect(await unrun(`const a=${blanks}x`)).toBeNull();
    expect(await unrun(`const${blanks}x`)).toBeNull();
    expect(await unrun("let " + "a ".repeat(100_000))).toBeNull();
    expect(await unrun(`const a =${blanks}api.readFile('x')`)).toBe("code outside a code block");
    for (const hostile of ["```", "~~~\n", "```\n", " ```x\n", "`", "api.", "   ", "```js\n````\n"]) for (const f of [find,
      unrun]) await f(hostile.repeat(200_000));
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
/** Asks about each edge case, then about made texts. */
async function asked(edges: string[], make: (g: Gen) => string, check: (s: string) => Promise<void>): Promise<void> {
  const g = new Gen(1212);
  for (const s of [...edges, ...Array.from({ length: 3000 }, () => make(g))]) await check(s);
}
describe("JsBlocksFuzzTest", () => {
  test("findingCodeNeverThrowsAndReturnsPartOfTheReply", async () => asked(["", "```js", "```js\n"], g => Array.from({ length: g.below(12) }, () =>
    g.of(["```", "~~~", "````", "js", "json", "\n", "\r\n", " ", "\t", "x", "api.y(", "\u2028", "\u0085", "`", "    "])).join(""), async s => {
    const f = await find(s);
    if (f) expect(s).toContain(f.code);
    await unrun(s);
  }));
});

describe("ModelTroubleTest", () => {
  test("eachCause", () => {
    for (const [reason, message, says] of [
      ["HTTP 502", "x returned HTTP 502: <html>bad gateway</html>", "isn't answering properly (HTTP 502)"],
        ["HTTP 503", null, "isn't answering properly (HTTP 503)"],
      ["HTTP 504", null, "isn't answering properly (HTTP 504)"], ["HTTP 500", null, "had an internal error (HTTP 500)"],
        ["HTTP 529", null, "is overloaded (HTTP 529)"],
      ["HTTP 429", "anthropic returned HTTP 429: slow down", "is rate limiting requests (HTTP 429)"], ["HTTP 408", null, "timed out the request (HTTP 408)"],
      ["HTTP 401", "anthropic returned HTTP 401: invalid x-api-key", "refused the API key (HTTP 401: invalid x-api-key)"],
      ["HTTP 404", "openai-compatible returned HTTP 404: model not found (gave up after 2 attempts)",
        "doesn't know this model or address (HTTP 404: model not found)"],
      ["HTTP 400", null, "refused the request (HTTP 400)"], ["connection: ConnectException", null,
        "can't be reached; is the server running? (connection refused)"],
      ["connection: HttpConnectTimeoutException", null, "didn't accept a connection in time (HttpConnectTimeoutException)"],
      ["connection: HttpTimeoutException", null, "didn't answer within responseTimeout (HttpTimeoutException)"],
        ["connection: IOException", null, "can't be reached (IOException)"],
      ["stream: EOFException", null, "cut the reply off (EOFException)"], ["stream error", null, "cut the reply off (stream error)"],
      ["unreachable: Connection refused", null, "can't be reached; is the server running? (connection refused)"],
        ["unreachable: Connection reset", null, "can't be reached (Connection reset)"],
      ["stalled", null, "stopped sending for longer than responseTimeout (stream stalled)"],
        ["connection: constructor", null, "can't be reached (constructor)"],
    ] as const) expect(Trouble.what(reason, message)).toBe(says);
  });
  test("of a page that a server sent only the start is gone through", () => {
    const start = performance.now();
    expect(Trouble.said("x returned HTTP 404: " + "no page ".repeat(1_000_000))).toBe("no page ".repeat(10) + "…");
    expect(performance.now() - start).toBeLessThan(50);
  });
  test("whoNamesTheProfileAndTheServer", () => {
    expect(Trouble.who("qwen3.5-9b-mlx", "localhost:1234")).toBe("qwen3.5-9b-mlx at localhost:1234");
    expect(Trouble.who("sonnet", "")).toBe("sonnet");
    expect(Trouble.who(null, "h:1")).toBe("the model at h:1");
    expect(Trouble.who("", null)).toBe("the model");
  });
  test("retryAndFailureLines", () => {
    const retry = { profile: "qwen3.5-9b-mlx", server: "localhost:1234", reason: "HTTP 502", attempt: 3, attempts: 5, waitMs: 1500 };
    expect(Trouble.retryLine(retry)).toBe("qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502); trying again in 2 s (attempt 3 of 5)");
    expect(Trouble.retryLine({ ...retry, reason: "HTTP 429", fromServer: true, waitMs: 20_000 }))
      .toBe("qwen3.5-9b-mlx at localhost:1234 is rate limiting requests (HTTP 429); trying again in 20 s, as it asks (attempt 3 of 5)");
    expect(Trouble.failed({ profile: "qwen", server: "localhost:1234", reason: "connection: ConnectException", attempts: 5 }))
      .toBe("qwen at localhost:1234 can't be reached; is the server running? (connection refused), after 5 attempts.");
    expect(Trouble.failed({ message: "set the environment variable K for model profile p" })).toBe("Set the environment variable K for model profile p.");
    expect(Trouble.shortCause(retry)).toBe("qwen3.5-9b-mlx at localhost:1234 (HTTP 502)");
  });
});

describe("ExtensionChangeTest", () => {
  const change = (kind: string, what: ExtensionChange["what"], scope = "user"): ExtensionChange => ({ kind, name: "x", scope, what, detail: "why" });
  test("words before and after a reload", () => {
    expect(pending(change("hooks", "start-only"))).toBe("Hook x (user) changed since start; hooks load only at start, so restart jharness to use it.");
    expect(pending(change("plugins", "changed"))).toBe("Changed plugin x (user) since it loaded; /plugins reload restarts it.");
    expect(pending(change("mcp", "broken", ""))).toBe("MCP server x can't load: why. Fix it, then /extensions reload.");
    expect(done(change("tools", "changed"))).toBe("changed tool x (user), loaded again");
    expect([singular("constructor"), command("tools")]).toEqual(["constructor", "/extensions reload"]);
  });
});
test("a subagent's counter carries its parent's turn", () => {
  const main = new TurnCounter("main"), sub = new TurnCounter("sub-1", main);
  main.startAt(4);
  expect([main.next(), sub.next(), sub.current]).toEqual([5, 5, 5]);
  expect(sub.origin()).toEqual({ agent: "sub-1", turn: 5 });
});
