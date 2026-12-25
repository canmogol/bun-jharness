import { describe, expect, test } from "bun:test";
import { lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beside, BodyLog, MAX_BODY, MAX_FILE, NONE, SLACK, type Exchange, type HeaderList } from "../../src/events/bodylog.ts";
import { parse, write, type Fields } from "../../src/events/json.ts";
import { MIN_SECRET, REDACTED, redactStream } from "../../src/events/redact.ts";
import { pathFor } from "../../src/events/sessionlog.ts";
import { atOnce } from "../../src/events/slices.ts";
import { chmod, dir, file, link, mode, temp } from "../support/help.ts";

const ANTHROPIC_KEY = "sk-ant-api03-Zq9w8e7r6t5y4u3i2o1p-AAAA", OPENAI_KEY = "sk-proj-Hh7Gg6Ff5Ee4Dd3Cc2Bb1Aa0";
/** A key with characters JSON and URLs escape. */
const ODD_KEY = 'k/ey+with"quote==';

const place = (): string => join(temp(), "home/.jharness/sessions/p-1234567/s-1.bodies.jsonl");
const lines = (f: string): any[] => readFileSync(f, "utf8").replace(/\n$/, "").split("\n").map(l => JSON.parse(l));
interface Given { agent?: string; attempt?: number; url?: string; headers?: HeaderList; body?: string | null; secrets?: string[] }
const ask = (log: BodyLog, { body = "{}", ...g }: Given = {}): Exchange =>
  log.request({ agent: "main", profile: "p", attempt: 1, method: "POST", url: "http://localhost:1/v1", headers: [], body, ...g });
/** Reads a response through the exchange, as a provider does. */
async function read(x: Exchange, text: string): Promise<string> {
  const out: Uint8Array[] = [];
  for await (const b of x.capture(new Blob([text]).stream())) out.push(b);
  return Buffer.concat(out).toString();
}
const noted = (log: BodyLog): string[] => { const n: string[] = []; log.onNotice(s => n.push(s)); return n; };

const anthropicDelta = (index: number, type: string, field: string, text: string): string =>
  `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"${type}","${field}":${write(text)}}}\n\n`;
const openAiDelta = (delta: Fields): string => `data: {"id":"c","choices":[{"index":0,"delta":${write(delta)}}]}\r\n\r\n`;
const strings = (v: unknown): string[] => typeof v === "string" ? [v] : typeof v === "object" && v !== null ? Object.values(v).flatMap(strings) : [];

describe("BodyLogTest", () => {
  test("secretHeadersAreRedactedByName", async () => {
    const f = place(), log = new BodyLog(f), secret = ["x-api-key", "authorization", "proxy-authorization", "cookie", "x-goog-api-key", "x-auth-token", "x-client-secret"];
    const x = ask(log, { secrets: [ANTHROPIC_KEY, OPENAI_KEY], headers: [["x-api-key", ANTHROPIC_KEY], ["Authorization", "Bearer " + OPENAI_KEY], ["proxy-authorization", "Basic dXNlcjpwYXNz"], ["cookie", "a=b"],
      ["x-goog-api-key", "g"], ["x-auth-token", "t"], ["x-client-secret", "s"], ["content-type", "application/json"], ["x-echo", "my key is " + ANTHROPIC_KEY]] });
    x.received(200, new Headers({ "set-cookie": "sid=1", "request-id": "req_1", "anthropic-ratelimit-tokens-remaining": "9" }));
    await x.ended("complete");
    await log.close();
    for (const s of [ANTHROPIC_KEY, OPENAI_KEY, "dXNlcjpwYXNz"]) expect(readFileSync(f, "utf8")).not.toContain(s);
    const [request, response] = lines(f);
    for (const h of secret) expect(request.headers[h], h).toBe(REDACTED);
    expect(request.headers).toMatchObject({ "content-type": "application/json", "x-echo": "my key is [redacted]" });
    expect(response.headers, "also a name holding token").toEqual({ "anthropic-ratelimit-tokens-remaining": REDACTED, "request-id": "req_1", "set-cookie": REDACTED });
  });
  test("keysAreRedactedInBodiesStreamsAndUrlsForEveryProvider", async () => {
    for (const key of [ANTHROPIC_KEY, OPENAI_KEY, ODD_KEY]) {
      const f = join(temp(), ".jharness/s.bodies.jsonl"), escaped = write(key), encoded = encodeURIComponent(key), log = new BodyLog(f);
      const stream = `event: x\ndata: {"echo":${escaped},"raw":"${key}"}\n\n`;
      const x = ask(log, { agent: "sub-1", attempt: 2, secrets: [key], body: `{"messages":[{"role":"user","content":${escaped}}],"note":${escaped.replaceAll("/", "\\/")}}`,
        url: `https://user:${encoded}@h.example/v1/m?key=${encoded}&access_token=abc123&x_signature=zz&model=m&q=${encoded}` });
      expect(await read(x, stream)).toBe(stream);
      x.received(200, []);
      await x.ended("complete");
      await log.close();
      const text = readFileSync(f, "utf8"), [request, response] = lines(f);
      for (const s of [key, encoded, escaped.slice(1, -1), "abc123", "zz&"]) expect(text).not.toContain(s);
      expect(request).toMatchObject({ kind: "request", agent: "sub-1", attempt: 2 });
      expect(request.url).toBe("https://[redacted]@h.example/v1/m?key=[redacted]&access_token=[redacted]&x_signature=[redacted]&model=m&q=[redacted]");
      expect(request.body.messages[0].content, "the body stays JSON").toBe(REDACTED);
      expect(response.stream).toContain('"raw":"[redacted]"');
    }
  });
  test("aKeySplitAcrossStreamEventsIsRedactedInEveryPiece", async () => {
    const k = ANTHROPIC_KEY, o = ODD_KEY, p = OPENAI_KEY, q = o.indexOf('"');
    const args = (s: string): string => openAiDelta({ tool_calls: [{ index: 0, function: { arguments: s } }] });
    const streams = [
      // Anthropic: two text deltas; three, the middle one all key.
      anthropicDelta(0, "text_delta", "text", "here: " + k.slice(0, 20)) + anthropicDelta(0, "text_delta", "text", k.slice(20) + " done"),
      anthropicDelta(0, "text_delta", "text", "a " + k.slice(0, 6)) + anthropicDelta(0, "text_delta", "text", k.slice(6, 30)) + anthropicDelta(0, "text_delta", "text", k.slice(30) + " b"),
      // Thinking, and a tool's input JSON, with another block's delta between the pieces.
      anthropicDelta(1, "input_json_delta", "partial_json", '{"k":"' + k.slice(0, 15)) + anthropicDelta(0, "thinking_delta", "thinking", "hm " + k.slice(0, 9))
        + anthropicDelta(1, "input_json_delta", "partial_json", k.slice(15) + '"}') + anthropicDelta(0, "thinking_delta", "thinking", k.slice(9)),
      // Split at an escape: the key's quote starts the second piece.
      anthropicDelta(0, "text_delta", "text", "x " + o.slice(0, q)) + anthropicDelta(0, "text_delta", "text", o.slice(q) + " y"),
      // OpenAI-compatible: content, reasoning and a tool call's arguments.
      openAiDelta({ content: p.slice(0, 10) }) + openAiDelta({ content: p.slice(10, 20) }) + openAiDelta({ content: p.slice(20) }),
      openAiDelta({ reasoning_content: "r " + p.slice(0, 12) }) + args(p.slice(0, 8)) + openAiDelta({ reasoning_content: p.slice(12) }) + args(p.slice(8)),
      // Not JSON: the data lines are joined as they come.
      `data: ${k.slice(0, 11)}\n\ndata: ${k.slice(11)}\n\n`,
    ];
    for (const stream of streams) {
      const f = place(), log = new BodyLog(f), x = ask(log, { secrets: [k, o, p] });
      await read(x, stream);
      await x.ended("complete");
      await log.close();
      const logged = lines(f)[1].stream as string, decoded = [logged];
      for (const l of logged.split("\n")) if (l.startsWith("data: ")) try { decoded.push(...strings(parse(l.slice(6)))); } catch { /* not JSON */ }
      // No 4 characters of a key in a row, in the raw text or in any decoded data line.
      for (const key of [k, o, p]) for (let i = 0; i + MIN_SECRET <= key.length; i++) expect(decoded.join("\n")).not.toContain(key.slice(i, i + MIN_SECRET));
      expect(logged).toContain(REDACTED);
    }
  });
  test("aFullStreamOfSplitKeysRedactsQuickly", () => {
    const k = ANTHROPIC_KEY, unit = anthropicDelta(0, "text_delta", "text", "x " + k.slice(0, 20)) + anthropicDelta(0, "text_delta", "text", k.slice(20));
    const stream = unit.repeat(Math.ceil(MAX_BODY / unit.length)), t0 = performance.now(), out = atOnce(redactStream(stream, [k])), ms = performance.now() - t0;
    expect(out.includes(k.slice(0, 20)) || out.includes(k.slice(20))).toBe(false);
    // Well under a second here; a pass per character and span would take minutes. The bound leaves room for slow CI machines.
    expect(ms).toBeLessThan(10_000);
  }, 30_000);
  test("a long stream doesn't hold up the prompt", async () => {
    const unit = anthropicDelta(0, "text_delta", "text", "some words of a reply "), log = new BodyLog(place()), x = ask(log, { secrets: [ANTHROPIC_KEY] });
    x.bytes(Buffer.from(unit.repeat(Math.ceil(2 ** 21 / unit.length))));
    let turns = 0;
    const t = setInterval(() => { turns++; }, 1), done = x.ended("complete");
    await done;
    clearInterval(t);
    await log.close();
    expect(turns).toBeGreaterThan(1);
  });
  test("theSessionsSecretsAreRedactedInEveryExchange", async () => {
    const f = place(), log = new BodyLog(f), token = "ghp_sessionToken1234";
    log.secrets([token, null, " "]);
    await ask(log, { body: `{"t":"${token}"}` }).ended("error", "boom " + token);
    await log.close();
    expect(readFileSync(f, "utf8")).not.toContain(token);
    expect(lines(f)[1].reason).toBe("boom [redacted]");
  });
  test("aKeyCutByTheCaptureLeavesNothingOfItself", async () => {
    const key = "sk-" + "Q".repeat(197), unit = key + "x", captured = MAX_BODY + SLACK;
    // Pad so that the capture ends 50 characters into a key.
    const pad = (unit.length - captured % unit.length + 50) % unit.length;
    const text = "p".repeat(pad) + unit.repeat(Math.ceil((captured + 10_000 - pad) / unit.length));
    expect(text[captured - 1]).toBe("Q");
    const f = place(), log = new BodyLog(f), x = ask(log, { secrets: [key] });
    await read(x, text);
    await x.ended("complete");
    await log.close();
    const r = lines(f)[1];
    expect([r.truncated, r.size]).toEqual([true, text.length]);
    expect(r.stream.includes("sk-QQ"), "a key's start was left at the cut").toBe(false);
    expect(r.stream.slice(-11)).toBe("[redacted]x");
  });
  test("shortSecretValuesStayButTheirHeadersDont", async () => {
    const f = place(), log = new BodyLog(f);
    ask(log, { headers: [["authorization", "Bearer abc"]], body: '{"text":"abc"}', secrets: ["abc"] });
    await log.close();
    expect(lines(f)[0]).toMatchObject({ headers: { authorization: REDACTED }, body: { text: "abc" } });
  });
  test("theFileIsMadeOwnerOnlyInItsPrivateFolders", async () => {
    const t = temp(), home = join(t, "home"), ws = dir(t, "ws"), id = "s-2026-12-20T100000Z-abcd", log = BodyLog.open(home, ws, id);
    expect(log.exists, "nothing is made until a body is logged").toBe(false);
    ask(log, { body: null });
    expect(log.exists).toBe(true);
    expect(log.path).toBe(join(dirname(pathFor(home, ws, id)), id + ".bodies.jsonl"));
    expect(mode(log.path)).toBe("600");
    expect(mode(dirname(log.path))).toBe("700");
    expect(mode(join(home, ".jharness"))).toBe("700");
    await log.close();
    expect("body" in lines(log.path)[0]).toBe(false);
  });
  test("aPlantedLinkIsNeverFollowed", async () => {
    const f = place(), target = file(join(temp(), "elsewhere.txt"), "theirs\n");
    dir(dirname(f));
    link(f, target);
    const log = new BodyLog(f), notices = noted(log);
    expect(ask(log, { body: '{"secret":1}' }).id, "nothing logged through a link").toBeNull();
    ask(log, { attempt: 2 });
    await log.close();
    expect(readFileSync(target, "utf8")).toBe("theirs\n");
    expect(notices, "said once").toEqual([`cannot write the model body log ${f}: Too many levels of symbolic links; bodies are not being logged`]);
    // A dangling link: O_EXCL refuses it, so nothing is made where it points.
    const g = place(), missing = join(temp(), "made-by-us.txt");
    dir(dirname(g));
    link(g, missing);
    const second = new BodyLog(g);
    expect(ask(second).id).toBeNull();
    await second.close();
    expect(lstatSync(missing, { throwIfNoEntry: false })).toBeUndefined();
  });
  test("anExistingFileOthersCanReadIsRefused", async () => {
    const f = file(place(), "");
    chmod(f, 0o644);
    const log = new BodyLog(f), notices = noted(log);
    expect(ask(log).id).toBeNull();
    await log.close();
    expect(statSync(f).size).toBe(0);
    expect(notices[0]).toContain("others may read it (mode rw-r--r--); delete it");
    const folder = place();
    dir(folder);
    const other = new BodyLog(folder), said = noted(other);
    expect(ask(other).id).toBeNull();
    expect(said.length).toBe(1);
  });
  test("aResumedSessionAppendsAfterATornLine", async () => {
    const f = file(place(), '{"kind":"request","id":"old-1"}\n{"kind":"resp');
    chmod(f, 0o600);
    const log = new BodyLog(f);
    expect(ask(log).id).not.toBeNull();
    await log.close();
    const l = readFileSync(f, "utf8").trimEnd().split("\n");
    expect(l.length).toBe(3);
    expect(JSON.parse(l[2]!).kind).toBe("request");
  });
  test("aBodyOverTheCapIsCutAndSaysItsSize", async () => {
    const f = place(), log = new BodyLog(f), big = `{"t":"${"a".repeat(MAX_BODY)}"}`, x = ask(log, { body: big });
    await read(x, big);
    await x.ended("complete");
    await log.close();
    const [request, response] = lines(f);
    expect([request.truncated, request.size, request.body.length]).toEqual([true, big.length, MAX_BODY]);
    expect([response.truncated, response.size, response.stream.length]).toEqual([true, big.length, MAX_BODY]);
  });
  test("theFileStopsAtItsCapWithOneNotice", async () => {
    const f = place(), log = new BodyLog(f, 4096), notices = noted(log), body = `{"t":"${"x".repeat(200)}"}`;
    const logged = Array.from({ length: 40 }, () => ask(log, { body }).id).filter(id => id !== null).length;
    await log.close();
    expect(logged).toBeGreaterThan(3);
    expect(logged).toBeLessThan(40);
    const l = lines(f);
    expect(l.at(-1)).toMatchObject({ kind: "notice", notice: "the model body log reached 4096 bytes; later bodies aren't logged" });
    expect(l.filter(n => n.kind === "notice").length).toBe(1);
    expect(notices.length).toBe(1);
    expect(statSync(f).size).toBeLessThanOrEqual(4096 + 200);
  });
  test("theCapsAreTheSpecs", () => expect([MAX_FILE, MAX_BODY]).toEqual([256 * 1024 * 1024, 8 * 1024 * 1024]));
  test("aFolderThatCantBeMadeIsSaidOnceAndTheCallerGoesOn", async () => {
    const blocker = file(join(temp(), "home"), "a file where a folder goes"), log = new BodyLog(join(blocker, ".jharness/s.bodies.jsonl")), notices = noted(log);
    for (let i = 0; i < 3; i++) {
      const x = ask(log);
      expect(x).toBe(NONE);
      await x.ended("complete");
      expect(await read(x, "abc")).toBe("abc");
    }
    await log.close();
    expect(notices.length).toBe(1);
  });
  test("aResponseLineIsWrittenOnce", async () => {
    const f = place(), log = new BodyLog(f), x = ask(log);
    await x.ended("error", "first");
    await x.ended("complete");
    await log.close();
    const [request, response, ...more] = lines(f);
    expect(more).toEqual([]);
    expect(response).toMatchObject({ id: request.id, status: null, end: "error", reason: "first" });
  });
  test("besideNamesTheBodyLogOfASessionLog", () => expect(beside("/x/s-1.jsonl")).toBe("/x/s-1.bodies.jsonl"));
  test("closing waits for a response that has ended, and nothing is written later", async () => {
    const f = place(), log = new BodyLog(f), x = ask(log), late = ask(log);
    const ending = x.ended("cancelled", "interrupted");
    await log.close();
    await Promise.all([ending, late.ended("complete")]);
    expect(ask(log)).toBe(NONE);
    expect(lines(f).map(l => l.end)).toEqual([undefined, undefined, "cancelled"]);
  });
  test("what is captured is a copy", async () => {
    const f = place(), log = new BodyLog(f), x = ask(log), b = Buffer.from("first");
    x.bytes(b);
    b.fill("x");
    await x.ended("complete");
    await log.close();
    expect(lines(f)[1].stream).toBe("first");
    writeFileSync(f, "");
  });
});
