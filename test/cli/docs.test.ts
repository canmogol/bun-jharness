// What the documents say about the program is so (specs 063 and 065).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { build, guide } from "../../src/agent/systemprompt.ts";
import { COMMANDS } from "../../src/cli/helptext.ts";
import { help } from "../../src/cli/options.ts";
import { TOP } from "../../src/config/settings.ts";
import { shipped } from "../../src/host/apidocs.ts";

const ROOT = join(import.meta.dir, "../.."), GUIDES = ["docs/user-guide.md", "docs/extensions.md"], DOCS = [...GUIDES, "docs/api.md", "README.md"];
const text = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

describe("DocsTest", () => {
  /** GitHub's heading anchors: lower case, punctuation dropped, spaces to dashes. */
  const anchors = (md: string): string[] => md.replace(/^```[^]*?^```/gm, "").split("\n").filter(l => l.startsWith("#"))
    .map(l => l.replace(/^#+\s*/, "").toLowerCase().replace(/[^a-z0-9 _-]/g, "").replaceAll(" ", "-"));
  test("linksPointAtFilesAndHeadingsThatExist", () => {
    for (const doc of DOCS) for (const [, target = ""] of text(doc).replace(/```[^]*?```/g, "").replace(/`[^`\n]*`/g, "").matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(target)) continue;
      const [to = "", anchor] = target.split("#"), path = to === "" ? doc : normalize(join(dirname(doc), to));
      expect(existsSync(join(ROOT, path)), `${doc} links to ${target}`).toBe(true);
      if (anchor !== undefined && path.endsWith(".md")) expect(anchors(text(path)), `${doc} links to ${target}`).toContain(anchor);
    }
  });
  test("examplePathsExist", () => {
    for (const doc of GUIDES) for (const [path] of text(doc).matchAll(/examples\/[A-Za-z0-9_./-]*[A-Za-z0-9_/-]/g)) expect(existsSync(join(ROOT, path)),
      `${doc} names ${path}`).toBe(true);
  });
  test("quotedExamplesAreTheFilesAsTheyAre", () => {
    const quoted = GUIDES.flatMap(doc => [...text(doc).matchAll(/<!-- file: (\S+) -->\n```\w*\n([^]*?)\n```/g)]);
    for (const [, path = "", said] of quoted) expect(said, path).toBe(text(path).trimEnd());
    expect(quoted.length).toBeGreaterThanOrEqual(7);
  });
  test("theSettingsReferenceNamesEveryKey", () => {
    const reference = text("docs/user-guide.md").split("## Settings reference")[1]!;
    for (const key of TOP) expect(reference, key).toContain(`| \`${key}\` |`);
  });
  test("theReadmeLinksTheGuides", () => { for (const doc of [...GUIDES, "docs/api.md"]) expect(text("README.md")).toContain(`](${doc})`); });
});

describe("GuideTest", () => {
  test("everySlashCommandHasALine", () => { for (const c of COMMANDS.keys()) expect(guide(), c).toMatch(new RegExp(`\\| \`${c}[\` ]`)); });
  test("everyCommandAndOptionOfTheCliIsNamed", () => {
    const h = help(false);
    for (const [, c] of h.split("Commands:")[1]!.matchAll(/^ {2}(\w+)/gm)) expect(guide()).toContain(`\`jharness ${c}\``);
    for (const [, o] of h.matchAll(/^ {2,6}(?:-\w, +)?(--[a-z-]+)/gm)) expect(guide()).toContain("`" + o);
  });
  test("theAgentGetsIt", () => {
    const prompt = build("{}");
    expect(prompt).toContain("# JHarness itself");
    // Spec 086: the guide is behind api.help("jharness"), not in every prompt.
    expect(prompt).not.toContain(guide());
    expect(prompt).toContain('api.help("jharness")');
    expect(shipped().help("jharness", guide())).toEndWith(guide());
  });
});
