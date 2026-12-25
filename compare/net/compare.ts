// Asks this port and the original's own classes the same random questions about addresses, network rules, URLs, request heads,
// pages, git hosts' answers and action reviews. compare/net/run.sh runs both sides and compares them.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError } from "../../src/config/check.ts";
import * as Uri from "../../src/config/uri.ts";
import * as A from "../../src/net/address.ts";
import { ConnError, contentLength, parseHead } from "../../src/net/conn.ts";
import * as Proxy from "../../src/net/egressproxy.ts";
import * as Rules from "../../src/net/networkrules.ts";
import * as Editor from "../../src/net/ruleseditor.ts";
import { Gen } from "../../test/support/gen.ts";

const [out = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
mkdirSync(out, { recursive: true });
type Question = { kind: string; text?: string } & Record<string, unknown>;
const questions: Question[] = [], answers: string[] = [];
const times = (n: number, f: (i: number) => void): void => { for (let i = 0; i < n * k; i++) f(i); };
function tried(f: () => string): string {
  try { return f(); }
  catch (e) {
    if (e instanceof ConfigError || e instanceof RangeError || (e as Error).constructor === Error) return "no: " + (e as Error).message;
    return "crash: " + (e as Error).stack;
  }
}
const ask = (q: Question, answer: () => string): void => { questions.push(q); answers.push(tried(answer)); };
const some = <T>(from: readonly T[], min: number, max: number): T[] => Array.from({ length: min + g.below(max - min + 1) }, () => g.of(from));
/** A text with a few of `bits` put in, or characters taken out. */
function mutate(s: string, bits: readonly string[], most = 3): string {
  for (let n = g.below(most + 1); n > 0; n--) { const at = g.below(s.length + 1); s = s.slice(0, at) + (g.below(3) ? g.of(bits) : "") + s.slice(at + g.below(3)); }
  return s;
}

// --- addresses and rules

const byte = (): string => String(g.of([0, 1, 10, 100, 127, 169, 172, 192, 255, 256, 999, g.below(256)])), group = (): string => g.of(["0", "1", "ffff", "fe80", "fc00", "7f00", "ABCD", "00001", "12345", g.below(65536).toString(16)]);
function address(): string {
  switch (g.below(7)) {
    case 0: return some([0], 1, 5).map(byte).join(".");
    case 1: return some([0], 4, 4).map(byte).join(".");
    case 2: return g.of(["0x7f.1", "0177.0.0.1", "2130706433", "4294967295", "4294967296", "127.65536", "1.2.65535", "010.1.1.1", "0000000000000001", "127.0.0.00000001"]);
    case 3: return some([0], 7, 9).map(group).join(":");
    case 4: return some([0], 0, 5).map(group).join(":") + "::" + some([0], 0, 4).map(group).join(":");
    case 5: return g.of(["::ffff:", "::", "64:ff9b::", "1:2:3:4:5:6:", "::ffff:0:"]) + some([0], 3, 4).map(byte).join(".");
    default: return g.of(["::1", "::", "fe80::1", "::1%1", "fe80::1%2", "fe80::1%nope", "fe80::1%", "[::1]", "[]", "[1.2.3.4]", "::ffff:1.2.3.4%1", "fe80::1%2147483647", "fe80::1%2147483648", "fe80::1%01"]);
  }
}
const good = (): string => { for (;;) { const a = address(); if (A.parse(a)) return a; } };
const ODD = [":", "::", ".", "%", "[", "]", "/", "x", "0", " ", "é", "1"];
times(20_000, () => {
  const text = mutate(address(), ODD, g.below(3) ? 0 : 2);
  ask({ kind: "address", text }, () => { const a = A.literal(text); return `${A.text(a)} ${a.bytes.length} ${Rules.isLocal(text)}`; });
  ask({ kind: "local", text }, () => String(Rules.isLocal(text)));
});
times(10_000, () => {
  const text = address() + g.of(["", "/", "/0", "/8", "/" + g.below(140), "/033", "/1000", "/-1", "/x"]), other = good();
  ask({ kind: "range", text, other }, () => { const r = A.range(text); return `Range[[${[...Int8Array.from(r.base)].join(", ")}]/${r.bits}] ${A.contains(r, A.literal(other))}`; });
});
const HOSTS = ["example.com", "api.example.com", "API.Example.com", "x.y.example.com", "evil.com", "localhost", "a", "10.example", "a-b.c", "xn--e1afmkfd.com"];
const target = (): string => {
  const host = g.of([...HOSTS, "*.example.com", "*.com", "*.", "a*.b", "-a.com", "a-.com", "a..b", "a_b", ""]), range = address() + g.of(["", "", "/8", "/16", "/24", "/7", "/0"]);
  return g.of([host, host, range, `[${range}]`]) + g.of(["", "", ":443", ":80", ":0", ":65536", ":x", "]", ":0443"]);
};
times(15_000, () => { const text = mutate(target(), [...ODD, "*", "-", "A"], g.below(4) ? 0 : 2); ask({ kind: "rule", text }, () => Rules.line(Rules.rule("allow", text, "s"))); });
const action = (): string => g.of(["allow", "allow", "deny", "deny", "ALLOW", "Deny"]);
function rulesText(clean: boolean): string {
  const line = (): string => {
    const t = clean ? g.of(["example.com", "*.example.com", "evil.com", "*.com", "10.0.0.0/8", "10.1.0.0/16", "127.0.0.1", "[::1]", "93.184.216.0/24", "0.0.0.0/0", "::/0", "localhost", "fc00::/7", "api.example.com", "192.168.0.0/16"]) + "" : target();
    return `${g.of(["", "", "  ", "\t"])}${action()}${g.of([" ", " ", "  ", "\t", "\v"])}${clean && !t.includes(":") && g.below(3) === 0 ? t.replace(/(\/\d+)?$/, "$1:" + g.of([443, 80])) : t}${g.of(["", "", " ", " # why", "#x", "\r"])}`;
  };
  const lines = some([0], 0, 6).map(() => g.below(8) === 0 ? g.of(["", "# note", " ", "\u3000", "\u00a0", clean ? "" : "permit x", clean ? "" : "allow", clean ? "" : "allow a b"]) : line()).filter(l => !clean || l !== "\u00a0");
  if (g.below(3) === 0) lines.splice(g.below(lines.length + 1), 0, `${g.of(["default", "Default"])} ${g.of(["allow", "deny", "ask", "ASK", ...clean ? [] : ["maybe"]])}`);
  return lines.join("\n");
}
times(12_000, () => {
  const text = mutate(rulesText(false), ["\n", "#", "default ask", " ", "\0", "\u2003"], g.below(3) ? 0 : 2);
  ask({ kind: "file", text }, () => { const f = Rules.parse(text, "f"); return (f.defaultAction ?? "-") + f.rules.map(r => ` | ${Rules.line(r)} @${r.source}`).join(""); });
});
times(40_000, () => {
  const text = rulesText(true), project = rulesText(true), automatic = some(["api.example.com:443", "127.0.0.1", "localhost:80", "example.com"], 0, 2);
  const host = g.of([...HOSTS, "127.0.0.1", "::1"]), port = g.of([443, 443, 80, 8080]), ip = g.of(["93.184.216.34", "10.1.2.3", "10.2.2.3", "127.0.0.1", "192.168.1.1", "::1", "fd00::1", "2001:db8::1", "::ffff:10.1.1.1", "169.254.169.254", "0.0.0.0", "100.64.1.1", "172.32.0.1", "fec0::1"]);
  const trusted = g.below(2) === 0, offline = g.below(5) === 0, stricter = g.below(2) === 0;
  ask({ kind: "decide", text, project, automatic, host, port, ip, trusted, offline, stricter }, () => {
    const d = Rules.decide({ general: Rules.parse(text, "general"), project: Rules.parse(project, "project"), trusted, automatic: automatic.map(a => Rules.rule("allow", a, "auto")), offline, stricterDefault: stricter }, host, port, A.literal(ip));
    return `${d.action} ${d.reason}`;
  });
});
const tmp = join(out, "rules");
times(4000, () => {
  const text = rulesText(false), named = (): string => g.below(2) ? target() : g.of(text.split(/\s+/)) || "x", edits = some([0], 1, 3).map(() => `${g.of(["allow", "deny", "remove", "remove"])} ${named()}`);
  ask({ kind: "edit", text, edits }, () => {
    writeFileSync(tmp, text);
    const said = edits.map(e => {
      const at = e.indexOf(" "), what = e.slice(0, at), t = e.slice(at + 1);
      return tried(() => what === "remove" ? String(Editor.remove(tmp, t)) : Editor.add(tmp, what as Rules.Action, t)).replaceAll(tmp, "FILE") + " | ";
    });
    return said.join("") + readFileSync(tmp, "utf8");
  });
});

// --- URLs and requests

const AUTHORITIES = ["github.com", "h:80", "h:", "h:x", "h:99999999999", "u@h", "u:p@h:1", "u%40@h", "a@b@c", "@h", "[::1]", "[::1]:80", "[::1", "::1]", "[1:2]", "[1::2::3]", "[12345::]", "[::1.2.3.4]", "[::1.2.3]", "[::1%eth0]", "[::1%]", "[::1%a-b]", "[1:2:3:4:5:6:7:8]", "[1:2:3:4:5:6:7:8:9]", "[1:2:3:4:5:6:7::8]",
  "[::g]", "[]", "1.2.3.4", "1.2.3", "256.1.1.1", "1.2.3.4x", "a_b", "-a", "a-", "a.-b", "a.1", "a.b.", "é.com", "a%41", "%zz", "h;x", "", "a b", "h\\x", "a..b", "[1:2:3:4:5:6:1.2.3.4]", "[:1]", "[1:]", "[::1]x", "x[::1]"];
const PATHS = ["", "/", "/a", "/a/b", "/a/../b", "/a/./b/", "//a", "/a//b", "a", "a/b", "../x", "../../x", "./x", ".", "..", "/..", "/a/..", "/a/.", "a:b", "x/../a:b", "/%2e%2e/a", "/é", "/a b", "/a|b", "/%zz", "/%", "/a;b=c", "/~x/", "a/../..", "/a/b/../../../c", "...", "/.a/..b"];
const TAILS = ["", "", "", "?q=1", "?", "?a?b", "?[x]", "?a b", "?%4", "?é", "#f", "#", "#a#b", "?x#y", "?\\", "#^", "?\0"];
const url = (): string => mutate(g.of(["http://", "http://", "https://", "HTTP://", "ssh://", "//", "", "http:", "http:/", "mailto:", ":", "1x://", "a+b://", "é://", "x y://"]) + (g.below(4) ? g.of(AUTHORITIES) : "") + g.of(PATHS) + g.of(TAILS), [":", "/", "?", "#", "[", "]", "@", "%", " ", ".", "\u00a0", "\u007f", "\u0085", "-"], g.below(3) ? 0 : 2);
const parts = (u: Uri.Uri, text = false): string => [!text || u.authority === null ? "-" : Uri.text(u), u.scheme, u.authority, u.userInfo, u.host, u.port, u.opaque === null ? u.path : null, u.query, u.fragment].map(String).join(" ");
times(40_000, () => {
  const text = url();
  ask({ kind: "uri", text }, () => { try { const u = Uri.read(text); return `${parts(u, true)} ~ ${parts(Uri.normalize(u))}`; } catch (e) { if (e instanceof Uri.UriError) return "not one: " + e.message; throw e; } });
});
times(20_000, () => {
  let text = url(), other = url();
  while (!Uri.parse(text)) text = url();
  while (!Uri.parse(other)) other = url();
  ask({ kind: "resolve", text, other }, () => parts(Uri.resolve(Uri.read(text), Uri.read(other))));
});
times(8000, () => {
  const text = mutate(g.of([...AUTHORITIES, "a:443", "[::1]:443", "::1:443", "example.com:65535", "example.com:00443", "[a:b]:1", "a\nb:1"]), [":", "[", "]", "0", "9"]);
  ask({ kind: "hostport", text, port: -1 }, () => { const h = Proxy.hostPort(text); return h ? `HostPort[host=${h.host}, port=${h.port}]` : "null"; });
  const n = mutate(g.of(["0", "5", " 12\t", "000123456789012", "123456789012345", "-1", "+1", "1 2", ""]), [" ", "\t", "0", "x", "\v", "٣"], 2);
  ask({ kind: "length", text: n }, () => String(contentLength(n)));
  const r = mutate(g.of(["GET", "CONNECT", "POSTPOSTPOSTPOSTPOSTPOST", "", "get"]) + " " + url() + g.of([" HTTP/1.1", "", " x y"]), [" ", "@", "\x01", "\t", "\u2003", "\x7f"]);
  ask({ kind: "summary", text: r }, () => `${Proxy.requestSummary(r)} ${Proxy.summaryHost(r)}`);
  const head = mutate(["GET / HTTP/1.1", ...some(["A: b", "A:b", "a : b", " folded", "\tfolded", "nocolon", ": x", "Proxy-Authorization: x", "proxy-authorization: y", "X: \t v \t", "X-é: 1", "X: é\x01", "", "a(b: c", "x:"], 0, 4)].join("\r\n"), ["\r", "\n", "\r\n", ":", " ", "\0"], 1).replace(/(\r\n)+$/, "").replace(/\r\n\r\n[^]*/, "") || "x";
  ask({ kind: "head", text: head + "\r\n\r\nbody" }, () => { try { const h = parseHead(head); return h.start + h.headers.map(([a, b]) => ` | ${a}=${b}`).join(""); } catch (e) { if (e instanceof ConnError) return "bad: " + e.message; throw e; } });
});

rmSync(tmp, { force: true });
writeFileSync(join(out, "questions.json"), JSON.stringify(questions));
writeFileSync(join(out, "bun"), answers.map(a => a.replace(/[\\\n\r\ud800-\udfff]/g, c => "\\" + c.charCodeAt(0).toString(16))).join("\n") + "\n");
writeFileSync(join(out, "what"), questions.map(q => JSON.stringify(q)).join("\n") + "\n");
const kinds = Map.groupBy(questions.keys(), i => questions[i]!.kind);
console.log(`seed ${seed}: ${questions.length} questions: ` + [...kinds].map(([n, is]) => `${is.length} ${n} (${is.filter(i => /^(no|not one|bad): /.test(answers[i]!)).length} refused)`).join(", "));
