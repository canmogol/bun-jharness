import { describe, expect, test } from "bun:test";
import { lock, locked } from "../../src/host/filelocks.ts";

describe("the lock of files", () => {
  test("two that want the same files in another order don't block each other", async () => {
    const order: string[] = [], both = (name: string, ...paths: string[]) => locked(paths, async () => { order.push(name); await Bun.sleep(1); order.push(name);
      });
    await Promise.all([both("1", "/a", "/b"), both("2", "/b", "/a"), both("3", "/b", "/b"), both("4", "/a")]);
    expect(order.length).toBe(8);
    // Whoever has a file has it alone.
    const with12 = order.filter(n => n === "1" || n === "2");
    expect(with12[0]).toBe(with12[1]!);
  }, 5000);
  test("a file is free again after a failure, and letting go twice lets no one else's go", async () => {
    await expect(locked(["/a"], async () => { throw new Error("no"); })).rejects.toThrow("no");
    const first = await lock(["/a"]);
    first();
    const second = await lock(["/a"]);
    first();
    let third = false;
    const waiting = lock(["/a"]).then(go => { third = true; return go; });
    await Bun.sleep(5);
    expect(third).toBe(false);
    second();
    (await waiting)();
  });
});
