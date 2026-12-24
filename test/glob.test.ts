import { expect, test } from "bun:test";
import { glob } from "../src/glob.ts";
import { findJs } from "../src/loop.ts";
import { denyGlob } from "../src/policy.ts";

test.each([
  ["**/*.txt", "a.txt", true], ["**/*.txt", "x/y/a.txt", true], ["src/**", "src/a/b", true], ["src/**", "srcs/a", false], ["src/*.java", "src/a/B.java", false], ["src/*.java", "src/B.java", true],
  ["*.{js,md}", "a.md", true], ["*.{js,md}", "a.ts", false], ["[A-R]*", "README", true], ["[!A-R]*", "README", false], ["a?c", "abc", true], ["a?c", "a/c", false], ["a/**/b", "a/b", true], ["a/**/b", "a/x/y/b", true],
  ["a/**/b", "ab", false], ["*", "", true], ["a\\*", "a*", true], ["a\\*", "ab", false], ["**", "a/b", true], ["ä*", "äö", true], ["x[", "x[", true],
])("glob %s on %s", (g, s, want) => { expect(glob(g, true)(s)).toBe(want); });

test("a hostile glob takes linear time", () => {
  const t = performance.now();
  expect(glob("*a".repeat(200) + "b", true)("a".repeat(4000))).toBe(false);
  expect(performance.now() - t).toBeLessThan(1000);
});

test.each([
  [".env", ".env", true], [".env", "a/b/.env", true], [".env", "a.env", false], [".env.*", "x/.env.local", true], [".git/**", ".git/config", true], [".git/**", "sub/.git/hooks/x", true], [".git/**", ".gitignore", false], [".git/**", ".git", true],
  ["*.pem", "certs/server.pem", true], ["/top.txt", "top.txt", true], ["/top.txt", "a/top.txt", false], ["a/b", "a/b/c", true], ["a/b", "x/a/b", false], ["**/a/b", "x/a/b", true], ["secrets/", "x/secrets/k", true],
])("deny %s on %s", (g, s, want) => { expect(denyGlob(g)!(s)).toBe(want); });

test("the first js block", () => {
  expect(findJs("a\n```js\n1\n```\nb\n```js\n2\n```")).toEqual({ code: "1", more: 1 });
  expect(findJs("````js\n```\nx\n````")).toEqual({ code: "```\nx", more: 0 });
  expect(findJs("```json\n1\n```")).toBeNull();
  expect(findJs("```js\n1")).toEqual({ code: "1", more: 0 });
});
