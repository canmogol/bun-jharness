// Step C, MCP and language servers: JSON-RPC over the pipes of a child in bubblewrap without a network. MCP sends a message a
// line; language servers put a length header before each.
type Pending = { ok: (v: unknown) => void; no: (e: Error) => void };

export class Rpc {
  readonly proc;
  #id = 0;
  readonly #open = new Map<number, Pending>();
  readonly firstLine: Promise<string>;

  constructor(argv: string[], binds: string[], readonly framing: "lines" | "headers" = "lines") {
    const usr = ["--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"];
    this.proc = Bun.spawn(["/usr/bin/bwrap", "--die-with-parent", "--new-session", "--unshare-all", ...usr, ...binds, "--", ...argv], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { PATH: "/usr/bin" }, timeout: 20_000, killSignal: "SIGKILL" });
    let first: (s: string) => void;
    this.firstLine = new Promise((ok) => { first = ok; });
    void this.#read((s) => { first(s); this.#got(s); }).finally(() => { for (const p of this.#open.values()) p.no(new Error("the server ended")); });
  }

  async #read(got: (s: string) => void): Promise<void> {
    let b = Buffer.alloc(0);
    for await (const piece of this.proc.stdout) {
      b = Buffer.concat([b, piece]);
      if (b.length > 16 << 20) { this.close(); return; }
      for (;;) {
        if (this.framing === "lines") {
          const nl = b.indexOf(10);
          if (nl < 0) break;
          got(b.toString("utf8", 0, nl));
          b = b.subarray(nl + 1);
        } else {
          const end = b.indexOf("\r\n\r\n"), n = Number(/content-length: *(\d+)/i.exec(b.toString("latin1", 0, Math.max(end, 0)))?.[1] ?? NaN);
          if (end < 0 || Number.isNaN(n) || b.length < end + 4 + n) break;
          got(b.toString("utf8", end + 4, end + 4 + n));
          b = b.subarray(end + 4 + n);
        }
      }
    }
  }

  #got(s: string): void {
    let m: { id?: unknown; result?: unknown; error?: { code: number; message: string } };
    try { m = JSON.parse(s) as typeof m; } catch { return; }
    const p = typeof m?.id === "number" ? this.#open.get(m.id) : undefined;
    if (!p) return; // a notification, or a late answer
    this.#open.delete(m.id as number);
    if (m.error) p.no(new Error(`${m.error.code}: ${m.error.message}`)); else p.ok(m.result);
  }

  #send(m: object): void {
    const s = JSON.stringify({ jsonrpc: "2.0", ...m });
    this.proc.stdin.write(this.framing === "lines" ? s + "\n" : `Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`);
    void this.proc.stdin.flush();
  }

  notify(method: string, params?: unknown): void { this.#send({ method, params }); }
  call(method: string, params?: unknown): Promise<unknown> {
    const id = ++this.#id;
    return new Promise((ok, no) => { this.#open.set(id, { ok, no }); this.#send({ id, method, params }); });
  }
  close(): void { this.proc.kill("SIGKILL"); }
}
