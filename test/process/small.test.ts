import { describe, expect, test } from "bun:test";
import { now, soon, type Steps } from "../../src/events/steps.ts";
import { callTimeout } from "../../src/process/calltimeout.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { MAX_LOOKS, NameChecks } from "../../src/process/namechecks.ts";
import { keychainMentioned } from "../../src/process/seatbelt.ts";

const LATER = performance.now() + 1e9;

// What the original asks of these through git and the build tools.
describe("name checks", () => {
  const checks = (max = MAX_LOOKS, deadline = LATER): NameChecks => new NameChecks(n => n.includes("secret"), deadline, max);
  const visible = (c: NameChecks) => (l: string): string | null => !c.fits(l) || c.hides(l) ? null : l;

  test("a name is looked at once, and past the bounds it counts as hidden", () => {
    let looks = 0;
    const c = new NameChecks(() => { looks++; return false; }, LATER, 2);
    expect([c.hides("a"), c.hides("a"), c.hides("b"), c.missed, c.hides("c"), c.missed, c.hides("a"), looks]).toEqual([false, false, false, false, true, true, false, 2]);
    expect([checks(9, performance.now() - 1).hides("a"), Cancel.by(AbortSignal.abort(), () => checks().hides("a"))]).toEqual([true, true]);
  });

  test("lines that can't be checked are counted in their place", () => {
    const long = "x".repeat(5000), n = " not shown: too much text to check for names of hidden files)\n";
    let c = checks();
    expect(c.lines("a\nsecret\nb\n", false, false, visible(c))).toBe("a\nb\n");
    expect(c.lines(`a\n${long}\n${long}\nb`, false, false, visible(c))).toBe(`a\n(2 lines${n}b`);
    expect(c.lines("a\nb\nc", true, true, visible(c))).toBe(`(1 line${n}b\n(1 line${n}`);
    expect(c.lines("a\nb\n", true, true, visible(c))).toBe(`(1 line${n}b\n`);
    expect(c.lines("", true, true, visible(c))).toBe("");
    c = checks(2);
    expect(c.lines("a\nb\nc\nd\n", false, false, visible(c))).toBe(`(2 lines${n}c\nd\n`); // the last lines go first
  });
});

test("a call's timeout", () => {
  expect([callTimeout({}, 5, 10), callTimeout({ timeoutMs: null }, 50, 10), callTimeout({ timeoutMs: 10 }, 5, 10)]).toEqual([5, 10, 10]);
  for (const timeoutMs of [0, 11, 1.5, "5", true, NaN]) expect(() => callTimeout({ timeoutMs }, 5, 10)).toThrow("\"timeoutMs\" must be a whole number of milliseconds from 1 to 10 (timeouts.processMax)");
});

test("output that may come from a keychain read, on macOS only", () => {
  for (const o of ["Can't get password from keychain: (-50, 'x')", "failed to get: -50", "A default keychain could not be found", "An unknown error occurred.", "error -25300"])
    expect([keychainMentioned("seatbelt", o), keychainMentioned("bubblewrap", o)], o).toEqual([true, false]);
  for (const o of ["x-50", "1-50", "-500", "all good"]) expect(keychainMentioned("seatbelt", o), o).toBeFalse();
});

test("work in steps gives others their turn", async () => {
  function* work(): Steps<number> {
    for (let i = 0; i < 10; i++) {
      for (const end = performance.now() + 5; performance.now() < end;);
      yield;
    }
    return 7;
  }
  expect(now(work())).toBe(7);
  let turns = 0;
  const other = setInterval(() => turns++, 1);
  expect(await soon(work())).toBe(7);
  clearInterval(other);
  expect(turns).toBeGreaterThan(1);
});
