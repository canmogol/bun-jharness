// Several agents, and the prompt, share the host's one thread: what one call may do while another waits, and for how long it may hold the thread.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { Clock } from "../../src/engine/engine.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { hostApi } from "../../src/host/hostapi.ts";
import { allow, allowAll, Caller } from "../../src/security/permissions.ts";
import { text } from "../support/files.ts";
import { Fixture } from "../support/fixture.ts";
import { cleanUp } from "../support/help.ts";

let fx: Fixture;
beforeEach(async () => { fx = await Fixture.create(); });
afterEach(() => { fx.close(); cleanUp(); });
const agent = (name: string, more: Partial<ApiServices> = {}) => {
  const api = hostApi({ ...fx.services(allowAll, more), origin: () => ({ agent: name, turn: 1 }) });
  return async (method: string, ...args: string[]): Promise<{ value?: string; error?: string }> =>
    JSON.parse(await api(method, args, new Clock(), new AbortController().signal));
};

describe("agents side by side", () => {
  test("two edits of one file both count, or the later one says that it didn't", async () => {
    const checkpoints = fx.checkpoints(), a = agent("main", { checkpoints }), b = agent("sub-1", { checkpoints });
    let refused = 0;
    for (let i = 0; i < 60; i++) {
      // Long enough that each edit is worked out in several turns of the event loop.
      fx.write("f.txt", "one\n" + "line\n".repeat(i % 2 === 0 ? 5 : 150_000) + "two\n");
      const [x, y] = await Promise.all([a("editFile", "f.txt", "one", "ONE"), b("editFile", "f.txt", "two", "TWO")]), now = text(fx.path("f.txt"));
      for (const [r, word] of [[x, "ONE"], [y, "TWO"]] as const) {
        expect(now.includes(word), `${i} ${word} ${r.error}`).toBe(r.error === undefined);
        if (r.error !== undefined) { refused++; expect(r.error).toBe("f.txt changed meanwhile; nothing was written"); }
      }
    }
    expect(refused).toBeGreaterThan(0);
  }, 60_000);
  test("two moves to one name don't lose a file", async () => {
    const a = agent("main", { checkpoints: fx.checkpoints() }), b = agent("sub-1", { checkpoints: fx.checkpoints() });
    for (let i = 0; i < 30; i++) {
      fx.write("a.txt", "a");
      fx.write("b.txt", "b");
      const all = await Promise.all([a("moveFile", "a.txt", `to-${i}.txt`), b("moveFile", "b.txt", `to-${i}.txt`)]);
      expect(all.filter(r => r.error === undefined).length).toBe(1);
      const lost = all[0]!.error === undefined ? "b" : "a";
      expect([text(fx.path(`to-${i}.txt`)), text(fx.path(lost + ".txt"))]).toEqual([lost === "b" ? "a" : "b", lost]);
    }
  });
  test("each call keeps its own caller, folders and turn", async () => {
    const callers: string[] = [], gate = { decide: async () => { await Bun.sleep(1); return allow("yes"); } };
    fx.write("docs/a.md");
    const commands = async (): Promise<string> => { await Bun.sleep(1); callers.push(Caller.current()); return "[]"; };
    const api = (name: string) => agent(name, { gate, planning: { commands } as unknown as NonNullable<ApiServices["planning"]> });
    await Promise.all(Array.from({ length: 40 }, (_, i) => api("sub-" + i)("commands")));
    expect(callers.sort()).toEqual(Array.from({ length: 40 }, (_, i) => "sub-" + i).sort());
    fx.events.length = 0;
    await Promise.all([api("x")("readFile", "src/App.java"), api("y")("readFile", "docs/a.md"), api("z")("stat", "nope")]);
    expect(Object.fromEntries(fx.events.filter(e => e.type === "api.call").map(e => [e.agent, e.body["folders"]]))).toEqual({ x: ["src"], y: ["docs"],
      z: undefined });
  });
});

describe("the one thread", () => {
  /** The longest time that nothing else could run while `work` went on, the best of a few tries, as the machine has other work too. */
  async function longest(work: () => Promise<{ error?: string }>, before: () => void = () => {}): Promise<number> {
    let best = Infinity;
    for (let i = 0; i < 4; i++) {
      before();
      let last = performance.now(), most = 0;
      const timer = setInterval(() => { const now = performance.now(); most = Math.max(most, now - last); last = now; }, 1);
      await Bun.sleep(5);
      const r = await work();
      await Bun.sleep(5);
      clearInterval(timer);
      expect(r.error).toBeUndefined();
      best = Math.min(best, most);
    }
    return best;
  }
  test("5 MB hold it for no longer than a blink", async () => {
    const api = agent("main", { checkpoints: fx.checkpoints() }), line = "a line with é in it, and some more\n",
      big = line.repeat(Math.ceil((5 << 20) / Buffer.byteLength(line)));
    writeFileSync(fx.path("big.txt"), big);
    let n = 0;
    const times: Record<string, number> = {
      write: await longest(() => api("writeFile", `new-${n++}.txt`, big)),
      overwrite: await longest(() => api("writeFile", "big.txt", big + n++)),
      edit: await longest(() => api("editFile", "big.txt", "START", "BEGIN " + n++), () => writeFileSync(fx.path("big.txt"), "START\n" + big)),
      lines: await longest(() => api("readFile", "big.txt", '{"fromLine":100000}')),
      bytes: await longest(() => api("readBytes", "big.txt")),
      move: await longest(() => api("moveFile", `new-0.txt`, "moved.txt").then(async r => { await api("moveFile", "moved.txt", "new-0.txt"); return r; })),
      request: await longest(() => api("listFiles", `{"pad":[${Array(500_000).fill('"abc"').join()}]}`)),
      folder: await longest(() => api("deleteFolder", "many"), () => { for (let i = 0; i < 900; i++) fx.write("many/f" + i, "x"); }),
    };
    for (const [what, ms] of Object.entries(times)) expect(ms, `${what}: ${ms.toFixed(0)} ms`).toBeLessThan(60);
    if (process.env["TIMES"]) console.log(times);
  }, 60_000);
});
