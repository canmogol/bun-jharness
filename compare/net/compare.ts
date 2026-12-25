// Asks this port and the original's own classes the same random questions about addresses, network rules, URLs, request heads,
// pages, git hosts' answers and action reviews. compare/net/run.sh runs both sides and compares them.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import entities from "../../assets/entities.json" with { type: "json" };
import { ConfigError } from "../../src/config/check.ts";
import * as Uri from "../../src/config/uri.ts";
import * as A from "../../src/net/address.ts";
import { ConnError, contentLength, parseHead } from "../../src/net/conn.ts";
import * as Proxy from "../../src/net/egressproxy.ts";
import * as Rules from "../../src/net/networkrules.ts";
import * as Editor from "../../src/net/ruleseditor.ts";
import * as Http from "../../src/net/httpoperations.ts";
import { pageText } from "../../src/net/pagetext.ts";
import { resolveUrl } from "../../src/net/weburl.ts";
import { DEFAULTS as TIMEOUTS } from "../../src/config/timeouts.ts";
import { EventBus, main } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { strip } from "../../src/events/paths.ts";
import { Gen } from "../../test/support/gen.ts";
import { pages } from "./pages.ts";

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
  ask({ kind: "length", text: n }, () => String(BigInt(contentLength(n))));
  const r = mutate(g.of(["GET", "CONNECT", "POSTPOSTPOSTPOSTPOSTPOST", "", "get"]) + " " + url() + g.of([" HTTP/1.1", "", " x y"]), [" ", "@", "\x01", "\t", "\u2003", "\x7f"]);
  ask({ kind: "summary", text: r }, () => `${Proxy.requestSummary(r)} ${Proxy.summaryHost(r)}`);
  const head = mutate(["GET / HTTP/1.1", ...some(["A: b", "A:b", "a : b", " folded", "\tfolded", "nocolon", ": x", "Proxy-Authorization: x", "proxy-authorization: y", "X: \t v \t", "X-é: 1", "X: é\x01", "", "a(b: c", "x:"], 0, 4)].join("\r\n"), ["\r", "\n", "\r\n", ":", " ", "\0"], 1).replace(/(\r\n)+$/, "").replace(/\r\n\r\n[^]*/, "") || "x";
  ask({ kind: "head", text: head + "\r\n\r\nbody" }, () => { try { const h = parseHead(head); return h.start + h.headers.map(([a, b]) => ` | ${a}=${b}`).join(""); } catch (e) { if (e instanceof ConnError) return "bad: " + e.message; throw e; } });
});

// --- pages

const NAMES_OF_ENTITIES = entities.all.split(" ").filter((_, i) => i % 2 === 0);
const BASES = ["https://docs.example.com/guide/start.html", "http://h.test", "https://h.test/a/b/", "http://h.test:8080/x?q=1#f", "https://[::1]/a"];
const TAGS = ("a a a b i em strong code p p div div span h1 h2 h3 ul ol li li dl dt dd table table tr td th tbody thead tfoot caption colgroup col pre br hr img blockquote section article main aside nav header footer form button select option optgroup input textarea "
  + "script style title head body html template svg math iframe noscript noframes noembed frameset frame object applet marquee video audio picture source ruby rt rp rb rtc nobr font u s big small tt center address details summary figure figcaption plaintext xmp listing image base link meta "
  + "label canvas embed progress meter output datalist x-y mi mo mtext annotation-xml foreignObject desc font wbr keygen isindex menu dir hgroup search dialog fieldset legend abbr time").split(" ");
const LINKS = ["/docs", "../api/index.html", "x", "?q=1", "#top", "", "https://other.example/x", "//cdn.test/y", "mailto:a@b.c", "javascript:evil()", "JavaScript:x", "tel:+1", "http:x", "http:/x", "http://", "https://h.test/a b", "a/./b/../c", "../../../../x", "./", ".", "..", "a?b?c#d#e", " /sp ", "\tx\ny",
  "ftp://f/x", "file:///etc", "data:text/plain,x", "HTTP://UP.test/X", "https://u:p@h.test/x", "http://h.test:99999/", "http://h.test:x/", "é", "a&amp;b", "url:http://u.test/", "http://[::1]:80/x", "http://[zz]/", "x:y", "1x:y", "/a/../../b", "//", "///x", "http:///x", "?", "a#", "/%2e%2e/x", "http://a b/x"];
const attribute = (): string => {
  const quote = g.of(['"', '"', "'", ""]), value = g.of([g.of(LINKS), g.of(LINKS), "hidden", "true", "TRUE", " true ", "display: none", "color:red;DISPLAY:none", "language-java", "x language-c language-d", "Diagram", "&amp;x", "a&copy=1", "&notit;", "text/html", "5", ""]);
  return g.of([" ", "  ", "\n", "/", ""]) + g.of(["href", "href", "href", "hidden", "aria-hidden", "style", "class", "alt", "alt", "src", "type", "encoding", "color", "HREF", "x", "=", "a\"b"]) + g.of(["=", "=", "=", " = ", "", ""]) + quote + (quote === "" ? value.replace(/ /g, "") : value) + g.of([quote, quote, quote, quote, quote, ""]);
};
const reference = (): string => g.of(["&amp;", "&lt;", "&nbsp;", "&#65;", "&#x41;", "&#0;", "&#128;", "&#x110000;", "&#xD800;", "&#99999999999;", "&", "&;", "&#;", "&#x;", "&notit;", "&not", "&ampx", "&NotEqualTilde;", "&Tab;", "&NewLine;", "&#10", "&#32;", "&zwnj;", "&shy;", "&" + g.of(NAMES_OF_ENTITIES) + g.of([";", "", "x", "1"])]);
const words = (): string => g.of(["one", "two words", " lead", "trail ", " ", "\n", "  \n  ", "\t", "\u00a0", "a\u200bb", "x\u00ady", "é", "€", "😀", "\0", "\u3000", "\u2028", "\f", "\r\n", "\u000b", "`", "*", "[", reference(), reference(), "a < b", "<", "</", "< p>", "1.", "#"]);
const markup = (): string => g.of(["<!-- c -->", "<!-->", "<!--->", "<!-- a -- b --!>", "<!x>", "<?php x ?>", "<?xml version='1'?>", "<?", "<!DOCTYPE html>", "<!doctype>", "<![CDATA[ c<b>d ]]>", "<![CDATA[x", "</>", "</ x>", "<!--", "<!DOCTYPE html PUBLIC \"-//W3C//DTD\" \"x\">", "<!DOCTYPE HTML PUBLIC 'html'>",
  "<script>a<b</script>", "<script><!--<script></script>--></script>", "<script><!-- </script>", "<style>p{}</style>", "<title>T &amp; <b>x</title>", "<textarea>\nx</textarea>", "<base href='https://base.test/d/'>", "<base href=x>", "<svg><title>s</title><p>out", "<math><mi>x</mi></math>", "<svg/>", "<svg><script/>x</script></svg>"]);
const tag = (): string => {
  const name = g.of(TAGS), cased = g.below(9) === 0 ? name.toUpperCase() : name;
  return g.below(3) === 0 ? `</${cased}${g.of(["", "", "", " ", " x"])}>` : `<${cased}${some([0], 0, g.below(3)).map(attribute).join("")}${g.of(["", "", "", "", "/", " "])}${g.of([">", ">", ">", ">", ">", ">", ">", ""])}`;
};
const soup = (n: number): string => Array.from({ length: n }, () => [tag, tag, tag, words, words, words, markup][g.below(g.below(4) ? 6 : 7)]!()).join("");
/** Closes what it opens, mostly. */
function page(depth: number): string {
  if (depth === 0 || g.below(5) === 0) return words();
  const name = g.of(TAGS), inside = some([0], 0, 4).map(() => page(depth - 1)).join("");
  return `<${name}${g.below(3) ? "" : attribute()}>${inside}${g.below(12) ? `</${name}>` : ""}`;
}
const html = (i: number): string => {
  if (i % 4 === 0) return mutate(g.of(pages), [...some(TAGS, 2, 2).map(t => `<${t}>`), `</${g.of(TAGS)}>`, "<", ">", "&", '"', " ", "\n", "/", "=", "<!--"], 8);
  if (i % 4 === 1) return g.of(["", "<!DOCTYPE html>", "<html>", "<!DOCTYPE html><html><head><title>x</title></head><body>"]) + page(6);
  return g.of(["", "", "<!DOCTYPE html>", "<body>", "<table>", "<!DOCTYPE html><p>", "<svg>", "<math>", "<select>", "<frameset>", "<template>"]) + soup(1 + g.below(g.below(4) ? 12 : 60));
};
for (let i = 0; i < 60_000 * k; i++) {
  const text = html(i), base = g.of(BASES), { title, text: read } = await pageText(text, base);
  ask({ kind: "page", text, base }, () => `${title} ~ ${read}`);
}
for (const name of NAMES_OF_ENTITIES) {
  const text = `<p title="&${name}=">&${name};x &${name}x &${name.slice(0, -1)} <a href="?a&${name};&${name}b&${name}">l</a>`, { title, text: read } = await pageText(text, BASES[0]!);
  ask({ kind: "page", text, base: BASES[0] }, () => `${title} ~ ${read}`);
}
times(20_000, () => {
  const text = mutate(g.of(LINKS), ["/", "..", ".", ":", "#", "?", "@", "//", " ", "\\", "[", "x"], g.below(3)), base = mutate(g.of(BASES), ["/", "..", "?", "#", ":"], g.below(3) ? 0 : 2);
  ask({ kind: "link", text, base }, () => resolveUrl(base, text));
});

// --- api.http and api.fetch

const ops = new Http.HttpOperations(new EventBus("s"), () => main(1), { maxResponseBytes: 1 << 20, maxChars: 1000, logHeaders: false, logBodies: false, redactSecrets: true }, TIMEOUTS);
const shown = (r: Http.Request): string => `${Http.kindOf(r)} ${Http.summaryOf(r)} ${write(Http.detailOf(r))} ${r.headers.map(([n, v]) => `${n}=${v};`).join("")} ${r.body} ${r.timeout}`;
times(20_000, () => {
  const request: Record<string, unknown> = {}, maybe = (name: string, values: unknown[], n = 3): void => { if (g.below(n)) request[name] = g.of(values); };
  maybe("method", ["GET", "get", "POST", "Put", "DELETE", "HEAD", "PATCH", "TRACE", "", 1, null]);
  if (g.below(20)) request["url"] = g.below(3) ? "https://API.example.com/x?y#z" : g.of([url(), url(), ` ${url()} `, "", 5, null, "http://" + "a".repeat(9000)]);
  maybe("body", ["x", "é", "", {}, null, 1], 2);
  maybe("timeoutMs", [1, 1000, 0, -1, 120000, 120001, 1.5, "5", null], 2);
  if (g.below(2)) request["headers"] = g.below(8) === 0 ? g.of([[], "x", null, 1]) : Object.fromEntries(some([0], 0, 3).map(() => [g.of(["Accept", "accept", "X-A", "Host", "TE", "Proxy-X", "a b", "", "X:", "x".repeat(101), "Expect", "é"]), g.of(["v", "", "a\r\nb", "\0", 1, null])]));
  if (g.below(20) === 0) request["extra"] = 1;
  ask({ kind: "request", request }, () => shown(ops.check(request)));
  ask({ kind: "fetch", request: Object.fromEntries(Object.entries(request).filter(([n]) => n === "url" || n === "timeoutMs" || g.below(9) === 0)) }, () => shown(ops.checkFetch(questions.at(-1)!["request"] as Fields)));
  let text = url();
  while (!Uri.parse(text)) text = url();
  const to = g.of(["", " "]) + url();
  ask({ kind: "redirect", text, to }, () => { try { return Http.absolute(Uri.resolve(Uri.read(text), Uri.read(strip(to)))).url; } catch { return "bad redirect"; } });
});
times(10_000, () => {
  const text = Array.from({ length: g.below(12) }, () => String.fromCharCode(g.of([0xff, 0xfe, 0xef, 0xbb, 0xbf, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80, 0x41, 0x20, 0, 0xed, 0xa0, 0xc0, g.below(256)]))).join("");
  const type = g.of(["", "text/html", "text/plain; charset=", "text/plain;CHARSET=", 'x; charset="', "x;a=b; charset = "]) + g.of(["utf-8", "UTF-8", "utf8", "iso-8859-1", "ISO-8859-1", "latin1", "us-ascii", "ascii", "windows-1252", "cp1252", "utf-16", "UTF-16BE", "utf-16le", "iso-8859-15", "iso-8859-2", "koi8-r", "nope", "", "windows-1251"]) + g.of(["", '"', ";x"]);
  // Bytes that the charset doesn't have, and how many characters stand for them, differ on purpose.
  ask({ kind: "decode", text, type }, () => Http.decode(Uint8Array.from(text, c => c.charCodeAt(0)), type).replace(/[\x80-\x9f\ufffd]+/g, "\ufffd").replace(/^[^]*\ufffd[^]*$/, a => /utf-16/i.test(type) ? "malformed" : a));
  const name = mutate(g.of(["text/html", "application/json; charset=x", "image/svg+xml", "application/xml", "application/javascript", "application/octet-stream", "", "X-Api-Key", "Cookie", "WWW-Authenticate", "X-Session-Id", "Private-Token", "Accept"]), [" ", ";", "K", "/", "+json"], 1);
  ask({ kind: "type", text: name }, () => `${Http.isText(name)} ${Http.isSecret(name)}`);
});

rmSync(tmp, { force: true });
writeFileSync(join(out, "questions.json"), JSON.stringify(questions));
writeFileSync(join(out, "bun"), answers.map(a => a.replace(/[\\\n\r\ud800-\udfff]/g, c => "\\" + c.charCodeAt(0).toString(16))).join("\n") + "\n");
writeFileSync(join(out, "what"), questions.map(q => JSON.stringify(q)).join("\n") + "\n");
const kinds = Map.groupBy(questions.keys(), i => questions[i]!.kind);
console.log(`seed ${seed}: ${questions.length} questions: ` + [...kinds].map(([n, is]) => `${is.length} ${n} (${is.filter(i => /^(no|not one|bad): /.test(answers[i]!)).length} refused)`).join(", "));
