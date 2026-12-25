import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { connect } from "node:net";
import type { EventBus } from "../../src/events/bus.ts";
import { join, selfBridgeCommand } from "../../src/process/bridge.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { ProxyRoute } from "../../src/process/policy.ts";
import { LINUX, main } from "./sandbox.ts";

export const BODY = "hello from the stub\n";
const listen = (s: Server, at: object): Promise<void> => new Promise(done => s.listen(at, done));

/**
 * The egress proxy in small, until net's is there: it takes one request a connection, on 127.0.0.1 and on a Unix socket, refuses one
 * without the session's credentials, and lets through only the stub server's port.
 */
export class TestProxy {
  readonly password = "PW-" + crypto.randomUUID();
  readonly #stub = createServer(c => c.once("data",
    () => c.end(`HTTP/1.1 200 OK\r\nContent-Length: ${BODY.length}\r\nConnection: close\r\n\r\n${BODY}`)).on("error", () => {}));
  readonly #servers: Server[] = [];
  readonly #bus: EventBus;
  /** HOST:PORT of other servers on 127.0.0.1 that it lets through, by any name. */
  readonly hosts = new Set<string>();
  port = 0;
  stubPort = 0;
  sandbox!: ChildSandbox;
  private constructor(bus: EventBus) { this.#bus = bus; }

  /** @param folder where its socket goes, not under the session's temp folder */
  static async open(s: ChildSandbox, folder: string, bus: EventBus): Promise<TestProxy> {
    const p = new TestProxy(bus), socket = folder + "/proxy.sock";
    await listen(p.#stub, { host: "127.0.0.1", port: 0 });
    p.stubPort = (p.#stub.address() as AddressInfo).port;
    for (const at of [{ host: "127.0.0.1", port: 0 }, { path: socket }]) {
      const server = createServer(c => p.#serve(c));
      await listen(server, at);
      p.#servers.push(server);
    }
    p.port = (p.#servers[0]!.address() as AddressInfo).port;
    p.sandbox = s.withProxy(new ProxyRoute(p.port, socket, "jharness", p.password), LINUX ? selfBridgeCommand() : []);
    return p;
  }
  get url(): string { return `http://jharness:${this.password}@127.0.0.1:${this.port}`; }
  get target(): string { return `http://127.0.0.1:${this.stubPort}/`; }

  #serve(c: Socket): void {
    let head = Buffer.alloc(0);
    c.on("error", () => c.destroy());
    const more = (b: Buffer): void => {
      head = Buffer.concat([head, b]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      c.off("data", more);
      c.pause();
      const text = head.toString("latin1", 0, end), rest = head.subarray(end + 4), [method, to] = text.split(" ", 2);
      const auth = /^proxy-authorization: Basic (.*)$/im.exec(text)?.[1];
      if (auth !== Buffer.from("jharness:" + this.password).toString("base64")) {
        this.#bus.publish(main, "network.refused",
          { status: 407, reason: auth ? "the request's proxy credentials are not this session's" : "no proxy credentials" });
        return void c.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"x\"\r\nContent-Length: 0\r\n\r\n");
      }
      const url = new URL(method === "CONNECT" ? "http://" + to : to!), port = Number(url.port);
      if (port !== this.stubPort && !this.hosts.has(url.host)) {
        this.#bus.publish(main, "network.blocked", { host: url.hostname, port, reason: "test" });
        return void c.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      }
      this.#bus.publish(main, "network.allowed", { host: url.hostname, port, reason: "test" });
      const up = connect({ host: "127.0.0.1", port });
      if (method === "CONNECT") c.write("HTTP/1.1 200 OK\r\n\r\n");
      else up.write(`${method} ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\n\r\n`);
      up.write(rest);
      join(c, up);
    };
    c.on("data", more);
  }
  close(): void { for (const s of [this.#stub, ...this.#servers]) s.close(); }
}
