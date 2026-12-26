// What Java kept apart with locks and threads is kept apart by waiting here, so everything may come in every order: prompts, Esc, answers, other models and modes,
// reloads, compactions, undo and the end of the session, against a model that is slow, fails or never answers. Each seed is one order.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { reloadExtensions } from "../../src/agent/extensionreload.ts";
import { parse as parseState, pathFor } from "../../src/agent/sessionstate.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { descendants, stillRuns } from "../../src/process/runner.ts";
import type { Prompter } from "../../src/security/permissions.ts";
import { cleanUp, file } from "../support/help.ts";
import { Gen } from "../support/gen.ts";
import { validLog } from "../support/logcheck.ts";
import * as Streams from "../support/streams.ts";
import { until } from "../support/until.ts";
import { jh, js, open } from "./opened.ts";

afterEach(cleanUp);
const CODE = ["api.readFile('src/App.java')", "api.writeFile('a.txt', String(Math.random()))", "api.editFile('src/App.java', 'class', 'class ')", "while (true) {}", "api.git({op: 'status'})", "api.tool('nap', {op: 'x'})",
  "throw new Error('mine')", "api.todos([{text: 'x', status: 'in_progress'}])", "greeting()", "api.grep({pattern: 'answer'})", "for (let i = 0; i < 20; i++) api.writeFile('n' + i, 'x')"];
/** Known ends of what the user asked for: the session closed under it, or there was nothing to do. */
const FINE = /closed|closing|interrupted|cancelled|stopped|nothing to compact|ended|no turn|changed since/i;

async function play(seed: number): Promise<void> {
  const g = new Gen(seed), nap = (most: number): Promise<void> => Bun.sleep(g.below(most)), wrong: string[] = [], tag = `seed ${seed}`;
  let requests = 0, answering = 0, asking = 0;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async r => {
    if (!r.url.endsWith("/chat/completions")) return new Response(null, { status: 404 });
    const { messages } = await r.json() as { messages: { role: string; content: string }[] }, roles = messages.map(m => m.role).join(" ");
    requests++;
    // Two of the user in a row are what a stopped block leaves: its result, and the next prompt.
    if (!/^system( user)+( assistant( user)+)*$/.test(roles)) wrong.push("a request's roles: " + roles);
    answering++;
    r.signal.addEventListener("abort", () => { answering--; }, { once: true });
    // The server hears a little later that the one before was cut off.
    for (let i = 0; i < 50 && answering > 1; i++) await Bun.sleep(20);
    if (answering > 1) wrong.push("a request that was given up is still open");
    const over = (x: Response): Response => { if (!r.signal.aborted) answering--; return x; }, kind = g.below(12);
    await nap(40);
    if (kind === 0) return over(Response.json({ error: { message: "busy" } }, { status: 500 }));
    if (kind === 1) { await Bun.sleep(60_000); return new Response(); }
    return over(new Response(Streams.openAiReply(kind < 9 ? js(g.of(CODE)) : g.of(["Done.", "", "A summary."])), { headers: { "content-type": "text/event-stream" } }));
  } });
  const prompter: Prompter = async () => {
    asking++;
    const cancelled = Cancel.current();
    try {
      await Promise.race([nap(60), new Promise<void>(f => { cancelled?.addEventListener("abort", () => f(), { once: true }); })]);
      return { answer: cancelled?.aborted ? "deny" : g.of(["once", "once", "deny", "always"]) };
    } finally { asking--; }
  };
  const profile = (model: string): Fields => ({ provider: "openai-compatible", baseUrl: `http://127.0.0.1:${server.port}/v1`, model, retries: 1, retryMaxWait: "1s", contextWindow: g.of([32768, 100_000]) });
  // On macOS the list names the program that makes it, which is over by the time it is read.
  const before = new Set(descendants(process.pid).map(p => p.pid)), left = (): number[] => descendants(process.pid).filter(p => !before.has(p.pid) && stillRuns(p)).map(p => p.pid);
  const s = await open({ provider: null, prompter, settings: write({ model: "a", models: { a: profile("a"), b: profile("b") }, agent: { maxSteps: 5 } }), before: p => {
    file(jh(p.home, "functions/greeting.js"), "function greeting() { return 'hi'; }");
    file(jh(p.home, "hooks/note.js"), "function postTool(c) { return c.api === 'readFile' ? {message: 'seen'} : null; }");
    file(jh(p.home, "tools/nap.json"), '{"description": "naps", "executable": "sleep", "proxy": "none", "operations": {"x": {"args": ["0.05"]}}}');
  } });
  let waiting = false;
  s.bus.subscribe(({ type }) => {
    if (type === "model.request") { if (waiting) wrong.push("two requests at once"); waiting = true; }
    if (/^model\.(completed|error|retry)$/.test(type)) waiting = false;
  });
  const { session, loop } = s, asked: Promise<unknown>[] = [], did: string[] = [];
  const act: Record<string, () => unknown> = {
    turn: () => s.turn("go"), turn2: () => s.turn("and this"), esc: () => loop.interrupt(), late: () => { const now = loop.turnGeneration; return nap(80).then(() => loop.interrupt(now)); },
    compact: () => loop.compact(), clear: () => session.clear(), undo: () => loop.undo(g.below(2) === 0), model: () => session.switchModel(g.of(["a", "b"]), g.below(2) === 0),
    mode: () => session.switchMode(g.of(["ask", "accept-edits", "auto", "plan"]), "user"), snapshot: () => loop.snapshot(), commands: () => session.commands(), stopCommands: () => session.stopCommands(),
    reload: () => { file(jh(s.home, "functions/more.js"), `function more() { return ${g.below(99)}; }`); return reloadExtensions(session, "user"); }, diff: () => loop.lastTurnDiff(),
  };
  const names = [...Object.keys(act), "turn", "turn", "esc"];
  for (let i = 0; i < 14; i++) {
    const name = g.of(names);
    did.push(name);
    asked.push((async () => act[name]!())().catch((e: Error) => { if (!FINE.test(e.message)) wrong.push(`${name}: ${e.stack}`); }));
    if (g.below(3) > 0) await nap(60);
  }
  const all = Promise.all(asked);
  let over = false;
  void all.then(() => { over = true; });
  // Half of the time the end comes in the middle of it all.
  if (g.below(2) === 0) { while (!over) { loop.interrupt(); await Bun.sleep(20); } await session.reloaded(); }
  const t0 = performance.now(), closing = session.close(), again = session.close();
  await Promise.all([closing, again]);
  expect(performance.now() - t0, `${tag}: the close takes no longer than what it stops`).toBeLessThan(8000);
  const events = s.events.length, sent = s.of("model.request").length;
  await until(`${tag}: the end of ${did.join(" ")}`, () => over, 8000);
  await all;
  await until(`${tag}: no process is left`, () => left().length === 0, 5000);
  await Bun.sleep(80);
  expect(wrong, `${tag}: ${did.join(" ")}`).toEqual([]);
  expect([s.events.length, asking], `${tag}: no event or question after the close`).toEqual([events, 0]);
  // The server may hear of one a little after it was sent, but each was announced before the close.
  expect(requests, `${tag}: no request after the close`).toBeLessThanOrEqual(sent);
  validLog(session.logPath);
  const state = pathFor(s.home, s.root, session.id);
  if (existsSync(state)) {
    const roles = (await parseState(readFileSync(state, "utf8"))).conversation.map(m => m.role).join(" ");
    expect(roles, tag).toMatch(/^(user( user)*( assistant( user)+)*( assistant)?)?$/);
  }
  expect(existsSync(join(s.root, ".git/index.lock"))).toBeFalse();
  await server.stop(true);
}
describe("every order", () => {
  const from = Number(process.env["ORDERS_FROM"] ?? 1), many = Number(process.env["ORDERS"] ?? 12);
  for (let i = 0; i < 4; i++) test(`of what a user can do, part ${i + 1}`, async () => { for (let seed = from + i; seed < from + many; seed += 4) await play(seed); }, 60_000 + many * 5000);
});
