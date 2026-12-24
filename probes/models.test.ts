import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse, Proxy } from "./egress.ts";
import { anthropic, ModelError, openai } from "./models.ts";

const DIR = "third_party/jharness/contracts/models/";
interface Contract {
  fixtures: { file: string; expect: { text?: string; thinking?: string; stopReason?: string; inputTokens?: number; outputTokens?: number; error?: string; retryable?: boolean } }[];
  errorBodies: { status: number; body: unknown; expect: string }[];
}
let body: Uint8Array = new Uint8Array(), status = 200, asked = 0;
// Pieces of 37 bytes, cut in the middle of lines and of characters.
const stub = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(q) {
  asked++;
  await q.json();
  if (q.headers.get("accept") !== "text/event-stream") return new Response("bad request", { status: 400 });
  const b = body;
  return new Response(new ReadableStream({ async pull(c) { for (let i = 0; i < b.length; i += 37) { c.enqueue(b.slice(i, i + 37)); await Bun.sleep(0); } c.close(); } }), { status });
} });
const p = new Proxy(parse(`default deny\nallow 127.0.0.1:${stub.port}`)), proxy = `http://jharness:${p.pass}@${await p.listen(0)}`;
afterAll(() => { stub.stop(true); p.server.close(); });

for (const [kind, ask] of [["anthropic-messages", anthropic], ["openai-chat", openai]] as const) {
  const c = JSON.parse(readFileSync(DIR + kind + "/contract.json", "utf8")) as Contract;
  for (const f of c.fixtures) test(`${kind}/${f.file}`, async () => {
    body = readFileSync(DIR + kind + "/" + f.file); status = 200;
    let streamed = "";
    const go = ask(`http://127.0.0.1:${stub.port}`, proxy, "hi", (s) => { streamed += s; }, AbortSignal.timeout(5000));
    if (f.expect.error) {
      const e = await go.then(() => null, (x: unknown) => x as ModelError);
      expect([e?.message, e?.retryable]).toEqual([f.expect.error, f.expect.retryable]);
    } else {
      expect(await go).toEqual(f.expect as never);
      expect(streamed).toBe(f.expect.text!);
    }
  });
  for (const f of c.errorBodies) test(`${kind}, status ${f.status}`, async () => {
    body = Buffer.from(JSON.stringify(f.body)); status = f.status;
    expect(ask(`http://127.0.0.1:${stub.port}`, proxy, "hi", () => {}, AbortSignal.timeout(5000))).rejects.toThrow(f.expect);
  });
}
test("a stream can be stopped in the middle", async () => {
  body = Buffer.from("data: {\"type\":\"ping\"}\n\n".repeat(20000)); status = 200;
  const stop = new AbortController(), t = performance.now();
  setTimeout(() => stop.abort(), 50);
  await expect(anthropic(`http://127.0.0.1:${stub.port}`, proxy, "hi", () => {}, stop.signal)).rejects.toThrow();
  expect(performance.now() - t).toBeLessThan(500);
});
test("every request went through the proxy", () => { expect(p.log.length).toBe(asked); expect(asked).toBeGreaterThan(9); });
