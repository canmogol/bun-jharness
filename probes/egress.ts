// Step C, network: JHarness's network rules and a host proxy that checks each connection by name and by address, and then
// connects to the very address it checked.
import { lookup } from "node:dns/promises";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { timingSafeEqual } from "node:crypto";
import type { Duplex } from "node:stream";

interface Rule { allow: boolean; host?: string; suffix?: string; net?: BlockList; port: number; line: string }
export interface Rules { list: Rule[]; default: string }
export interface Address { address: string; family: number }

const range = (cidr: string): BlockList => {
  const [a, bits] = cidr.split("/"), v = isIP(a!), b = new BlockList();
  if (!v) throw new Error("bad address");
  const n = bits === undefined ? (v === 6 ? 128 : 32) : Number(bits);
  if (!/^\d+$/.test(bits ?? "0") || n > (v === 6 ? 128 : 32)) throw new Error("bad range");
  b.addSubnet(a!, n, v === 6 ? "ipv6" : "ipv4");
  return b;
};
const has = (b: BlockList, ip: string): boolean => b.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
/** ::ffff:1.2.3.4 is 1.2.3.4, in each of its spellings. */
export function unmap(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const s = new URL(`http://[${ip}]/`).hostname.slice(1, -1), m = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(s);
  if (!m) return s;
  const a = parseInt(m[1]!, 16), b = parseInt(m[2]!, 16);
  return [a >> 8, a & 255, b >> 8, b & 255].join(".");
}
const INTERNAL = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10", "0.0.0.0/8", "::1/128", "::/128", "fc00::/7", "fe80::/10"].map(range);

function address(s: string): [host: string, port: number] {
  const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(s) ?? /^([^:]+)(?::(\d+))?$/.exec(s);
  if (!m) return [s, 0]; // a bare IPv6 address
  const port = m[2] === undefined ? 0 : Number(m[2]);
  if (m[2] !== undefined && (port < 1 || port > 65535)) throw new Error("bad port");
  return [m[1]!, port];
}

/** `allow|deny TARGET[:PORT]`, `default allow|deny|ask`, # comments. */
export function parse(text: string): Rules {
  const r: Rules = { list: [], default: "ask" };
  text.split("\n").forEach((given, i) => {
    const f = given.replace(/#.*/, "").trim().split(/\s+/);
    if (f[0] === "") return;
    const bad = (why: string): never => { throw new Error(`line ${i + 1}: ${why}: ${given}`); };
    const [action, target] = f;
    if (f.length !== 2 || !target) return bad("expected two words");
    if (action === "default") { r.default = ["allow", "deny", "ask"].includes(target) ? target : bad("unknown default"); return; }
    if (action !== "allow" && action !== "deny") return bad("unknown action");
    let host = "", port = 0;
    try { [host, port] = address(target.toLowerCase()); } catch (e) { bad((e as Error).message); }
    const rule: Rule = { allow: action === "allow", port, line: f.join(" ") };
    if (isIP(host.split("/")[0]!)) { try { rule.net = range(host); } catch (e) { bad((e as Error).message); } }
    else if (host.startsWith("*.")) rule.suffix = host.slice(1);
    else if (/[*/ ]/.test(host)) bad("bad host");
    else rule.host = host;
    r.list.push(rule);
  });
  return r;
}

/** NetworkRules.decide for one file: a deny wins, internal addresses need an allow that names them, then allow, then the default. "ask" is a no here. */
export function decide(r: Rules, given: string, port: number, address: string): [allowed: boolean, why: string] {
  const host = given.toLowerCase().replace(/\.$/, ""), ip = unmap(address);
  let allow: Rule | undefined, named = false;
  for (const x of r.list) {
    if ((x.port && x.port !== port) || !(x.host ? x.host === host : x.suffix ? host.endsWith(x.suffix) : has(x.net!, ip))) continue;
    if (!x.allow) return [false, x.line];
    allow ??= x;
    named ||= !x.suffix;
  }
  if (!named && INTERNAL.some((n) => has(n, ip))) return [false, `built-in deny of internal addresses (${ip})`];
  return allow ? [true, allow.line] : [r.default === "allow", "default " + r.default];
}

/** An HTTP forward proxy (CONNECT and plain HTTP) with a password for each session. */
export class Proxy {
  readonly pass = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
  readonly log: string[] = [];
  readonly server: Server;
  lookup = async (host: string): Promise<Address[]> => lookup(host, { all: true });

  constructor(private readonly rules: Rules) {
    this.server = createServer((q, s) => {
      if (!this.#known(q)) { s.writeHead(407, { "Proxy-Authenticate": 'Basic realm="jharness"' }).end("proxy password missing\n"); return; }
      let u: URL;
      try { u = new URL(q.url ?? ""); } catch { s.writeHead(400).end("this is a proxy\n"); return; }
      if (u.protocol !== "http:") { s.writeHead(400).end("this is a proxy\n"); return; }
      this.#dial(u.hostname.replace(/^\[|\]$/g, ""), Number(u.port || 80)).then((up) => {
        const { "proxy-authorization": _a, "proxy-connection": _c, ...headers } = q.headers;
        const out = request({ createConnection: () => up, method: q.method, path: u.pathname + u.search, headers: { ...headers, host: u.host, connection: "close" } }, (r) => {
          s.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(s);
        });
        out.on("error", () => { if (!s.headersSent) s.writeHead(502); s.end(); });
        s.on("close", () => up.destroy());
        q.pipe(out);
      }, (e: Error) => { s.writeHead(403).end(e.message + "\n"); });
    });
    this.server.on("connect", (q: IncomingMessage, down: Duplex, head: Buffer) => {
      down.on("error", () => {});
      if (!this.#known(q)) { down.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="jharness"\r\n\r\n'); return; }
      const open = async (): Promise<Socket> => { const [host, port] = address(q.url ?? ""); return this.#dial(host, port); };
      open().then((up) => {
        down.write("HTTP/1.1 200 Connection established\r\n\r\n");
        up.write(head);
        up.pipe(down); down.pipe(up);
        up.on("close", () => down.destroy()); down.on("close", () => up.destroy());
      }, (e: Error) => { down.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n" + e.message + "\n"); });
    });
  }

  #known(q: IncomingMessage): boolean {
    const want = Buffer.from("Basic " + btoa("jharness:" + this.pass)), got = Buffer.from(q.headers["proxy-authorization"] ?? "");
    return got.length === want.length && timingSafeEqual(got, want);
  }

  /** Looks the name up once, checks every address, and connects to an address it checked: the name isn't looked up again. */
  async #dial(host: string, port: number): Promise<Socket> {
    if (!port) throw new Error("bad address");
    const ips = isIP(host) ? [{ address: host, family: isIP(host) }] : await this.lookup(host);
    let why = "no address";
    for (const { address: ip } of ips) {
      const [ok, reason] = decide(this.rules, host, port, ip);
      this.log.push(`${host}:${port} ${ip}: ${ok} (${reason})`);
      if (!ok) throw new Error(`denied by network rules: ${host}: ${reason}`);
      try {
        return await new Promise<Socket>((done, fail) => {
          const s = connect({ host: unmap(ip), port, timeout: 10_000 }, () => { s.setTimeout(0); s.removeListener("error", fail); s.on("error", () => {}); done(s); });
          s.once("error", fail); s.once("timeout", () => s.destroy(new Error("timeout")));
        });
      } catch (e) { why = (e as Error).message; }
    }
    throw new Error(`can't connect to ${host}: ${why}`);
  }

  listen(at: number | string): Promise<string> {
    return new Promise((done) => this.server.listen(at as number, typeof at === "number" ? "127.0.0.1" : undefined as unknown as string, () => {
      const a = this.server.address();
      done(typeof a === "object" && a ? `127.0.0.1:${a.port}` : String(at));
    }));
  }
}
