import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { decide, parse, Proxy } from "./egress.ts";

const good = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("allowed server") });
const bad = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("denied server") });
const p = new Proxy(parse(`default deny\nallow 127.0.0.1:${good.port}\nallow good.test:${good.port}\nallow *.wild.test\nallow mixed.test\ndeny bad.test\n`));
let looked = 0;
p.lookup = async (h) => {
  looked++;
  if (h === "mixed.test") return [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }];
  return [{ address: looked > 1 && h === "rebind.test" ? "127.0.0.1" : h.endsWith(".test") ? "127.0.0.1" : "93.184.216.34", family: 4 }];
};
const at = await p.listen(0);
afterAll(() => { good.stop(true); bad.stop(true); p.server.close(); });
const via = (url: string, pass = p.pass) => fetch(url, { proxy: `http://jharness:${pass}@${at}`, signal: AbortSignal.timeout(5000) });
const tunnel = (target: string): Promise<string> => new Promise((done) => {
  const [h, port] = at.split(":");
  let got = "", sent = false;
  const s = connect(Number(port), h!, () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${btoa("jharness:" + p.pass)}\r\n\r\n`));
  s.on("data", (d) => { got += d; if (!sent && got.startsWith("HTTP/1.1 200")) { sent = true; s.write("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"); } });
  s.on("close", () => done(got)); s.on("error", () => done(got));
});

test("one server is allowed, by address and by name", async () => {
  expect(await (await via(`http://127.0.0.1:${good.port}/`)).text()).toBe("allowed server");
  expect(await (await via(`http://good.test:${good.port}/`)).text()).toBe("allowed server");
  expect(await tunnel(`127.0.0.1:${good.port}`)).toContain("allowed server");
  expect(await tunnel(`good.test:${good.port}`)).toContain("allowed server");
});
test("the other is denied, in every spelling", async () => {
  for (const h of ["127.0.0.1", "bad.test", "x.wild.test", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "2130706433", "0x7f.1", "127.1", "0"]) {
    const r = await via(`http://${h}:${bad.port}/`);
    expect([h, r.status]).toEqual([h, 403]);
    expect(await r.text()).toContain("denied");
    expect(await tunnel(`${h}:${bad.port}`)).not.toContain("denied server");
  }
});
test("a name with one internal address among others is refused", () => {
  const r = parse("allow *.x.test\nallow 10.1.0.0/16:80\n");
  expect(decide(r, "a.x.test", 443, "93.184.216.34")[0]).toBe(true);
  expect(decide(r, "a.x.test", 443, "10.2.0.1")[0]).toBe(false);
  expect(decide(r, "a.x.test", 443, "::ffff:a02:1")[0]).toBe(false);
  expect(decide(r, "10.1.2.3", 80, "10.1.2.3")[0]).toBe(true);
  expect(decide(r, "10.1.2.3", 81, "10.1.2.3")[0]).toBe(false);
  expect(decide(r, "169.254.169.254", 80, "169.254.169.254")[0]).toBe(false);
});
test("no password, no proxy", async () => {
  expect((await via(`http://127.0.0.1:${good.port}/`, "wrong")).status).toBe(407);
});
test("the name is looked up once for each connection, and the checked address is the one connected to", async () => {
  const before = looked;
  await via(`http://good.test:${good.port}/`);
  expect(looked).toBe(before + 1);
  expect(p.log.at(-1)).toStartWith(`good.test:${good.port} 127.0.0.1: true`);
});
test("JHarness's example rules load", () => {
  expect(parse(readFileSync("third_party/jharness/examples/network.rules", "utf8")).list.length).toBeGreaterThan(9);
  for (const t of ["allow", "maybe x", "allow a*b", "allow x:0", "allow 1.2.3.4/40", "default no"]) expect(() => parse(t)).toThrow("line 1");
});
