import { createServer, type AddressInfo } from "node:net";
import type { EventBus } from "../../src/events/bus.ts";
import { EgressProxy } from "../../src/net/egressproxy.ts";
import { empty, parse } from "../../src/net/networkrules.ts";
import { selfBridgeCommand } from "../../src/process/bridge.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { ProxyRoute } from "../../src/process/policy.ts";
import { LINUX, main } from "./sandbox.ts";

export const BODY = "hello from the stub\n";

/** The egress proxy on 127.0.0.1 and on a Unix socket, its rules allowing only the port of a stub server, and a sandbox that leads to it. */
export class TestProxy {
  private constructor(private readonly proxy: EgressProxy, private readonly stub: ReturnType<typeof createServer>, readonly sandbox: ChildSandbox) {}

  /** @param folder where its socket goes, not under the session's temp folder */
  static async open(s: ChildSandbox, folder: string, bus: EventBus): Promise<TestProxy> {
    const stub = createServer(c => c.once("data", () => c.end(`HTTP/1.1 200 OK\r\nContent-Length: ${BODY.length}\r\nConnection: close\r\n\r\n${BODY}`)).on("error", () => {}));
    await new Promise<void>(done => stub.listen(0, "127.0.0.1", done));
    const general = parse(`default deny\nallow 127.0.0.1:${(stub.address() as AddressInfo).port}`, "test"), socket = folder + "/proxy.sock";
    const proxy = await EgressProxy.start({
      rules: () => ({ general, project: empty("none"), trusted: true }), prompter: null, bus, origin: () => main, projectRules: "/nonexistent/network.rules",
    });
    await proxy.serveUnix(socket);
    const { user, password } = proxy.credentials;
    return new TestProxy(proxy, stub, s.withProxy(new ProxyRoute(proxy.address.port, socket, user, password), LINUX ? selfBridgeCommand() : []));
  }
  get port(): number { return this.proxy.address.port; }
  get stubPort(): number { return (this.stub.address() as AddressInfo).port; }
  get password(): string { return this.proxy.credentials.password; }
  get url(): string { return `http://jharness:${this.password}@127.0.0.1:${this.port}`; }
  get target(): string { return `http://127.0.0.1:${this.stubPort}/`; }
  async close(): Promise<void> { this.stub.close(); await this.proxy.close(); }
}
