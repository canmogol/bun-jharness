import { expect, test } from "bun:test";
import { existsSync, writeFileSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import { Rpc } from "./mcp.ts";

const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "1" } };

test("one call to the exchange rate server", async () => {
  const c = new Rpc(["python3", "-I", "/srv/rates.py"], ["--ro-bind", resolve("third_party/jharness/evals/tasks/mcp-exchange-rate/server/rates.py"), "/srv/rates.py"]);
  await c.call("initialize", init);
  c.notify("notifications/initialized");
  expect(JSON.stringify(await c.call("tools/list", {}))).toContain('"rate"');
  const r = await c.call("tools/call", { name: "rate", arguments: { from: "EUR", to: "USD" } });
  expect(r).toEqual({ content: [{ type: "text", text: "1.0873" }], isError: false });
  expect(c.call("nope")).rejects.toThrow("-32601");
  c.close();
});

test("a language server's framing, against a stub: split headers, notifications and an answer out of order", async () => {
  const dir = mkdtempSync(resolve("work") + "/lsp-");
  writeFileSync(dir + "/ls.py", `
import sys, json, time
def read():
    n = 0
    while True:
        l = sys.stdin.buffer.readline()
        if l in (b"\\r\\n", b""): break
        if l.lower().startswith(b"content-length"): n = int(l.split(b":")[1])
    return json.loads(sys.stdin.buffer.read(n)) if n else None
def send(m):
    b = json.dumps(m, ensure_ascii=False).encode(); h = b"Content-Length: %d\\r\\n\\r\\n" % len(b)
    for x in (h[:9], h[9:] + b[:5], b[5:]): sys.stdout.buffer.write(x); sys.stdout.flush(); time.sleep(.01)
a = read(); b = read()
send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": {"uri": "file:///ä", "diagnostics": []}})
send({"jsonrpc": "2.0", "id": b["id"], "result": "second ü"}); send({"jsonrpc": "2.0", "id": a["id"], "result": "first"})
`);
  const c = new Rpc(["python3", "-I", "/srv/ls.py"], ["--ro-bind", dir + "/ls.py", "/srv/ls.py"], "headers");
  expect(await Promise.all([c.call("initialize", { rootUri: null }), c.call("shutdown")])).toEqual(["first", "second ü"]);
  c.close();
});

// Without weights the helper answers one JSON line with an error; that is as far as it goes without the 449 MB model.
test.skipIf(!existsSync("tools/jharness/jharness-model-helper"))("today's jharness-model-helper starts from Bun", async () => {
  const c = new Rpc(["/srv/helper", "serve", "--weights", "/nope", "--kernel-cache", "/tmp/k"], ["--ro-bind", resolve("tools/jharness/jharness-model-helper"), "/srv/helper"]);
  const line = await c.firstLine;
  console.log("the helper said:", line);
  expect(typeof JSON.parse(line)).toBe("object");
  c.close();
});
