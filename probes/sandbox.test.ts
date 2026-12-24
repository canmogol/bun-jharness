import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Policy } from "../src/policy.ts";
import { parse, Proxy } from "./egress.ts";
import { run, type Run } from "./sandbox.ts";

// Not under /tmp, which the sandbox replaces with its own: a write there would look like one that got out.
mkdirSync("work", { recursive: true });
const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const node = realpathSync(Bun.which("node")!), prefix = dirname(dirname(node));
function setup(files: Record<string, string> = {}): { r: Run; tmp: string } {
  const tmp = mkdtempSync(resolve("work") + "/sandbox-"), ws = tmp + "/ws", home = tmp + "/home";
  made.push(tmp);
  const all = { "ws/.env": "SECRET=1", "ws/secrets/a.txt": "SECRET", "ws/.git/hooks/x": "", "ws/.jharness/network.rules": "default deny\n", "home/.ssh/id": "SECRET", "tmp/x": "", ...files };
  for (const [f, s] of Object.entries(all)) { mkdirSync(dirname(`${tmp}/${f}`), { recursive: true }); writeFileSync(`${tmp}/${f}`, s); }
  symlinkSync(".env", ws + "/pub.txt");
  return { tmp, r: { policy: new Policy(ws, [], ["secrets/**"], [home]), readOnly: [prefix], tmp: tmp + "/tmp", timeoutMs: 30_000, argv: ["true"], env: { PATH: prefix + "/bin:/usr/bin:/bin", npm_config_update_notifier: "false", NO_COLOR: "1" } } };
}

test("npm test can't read secrets, write outside or reach any server but the allowed one", async () => {
  const good = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("hello from the allowed server") }), bad = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("never") });
  const { r, tmp } = setup({ "ws/package.json": '{"name":"x","version":"1.0.0","scripts":{"test":"node attack.js"}}', "ws/attack.js": readFileSync("probes/attack.cjs", "utf8") });
  const p = new Proxy(parse(`default deny\nallow 127.0.0.1:${good.port}\n`));
  await p.listen(tmp + "/p.sock");
  process.env["FAKE_API_KEY"] = "SECRET";
  r.proxy = { socket: tmp + "/p.sock", userinfo: "jharness:" + p.pass, bridge: resolve("bin/bridge") };
  r.env["PROBE"] = JSON.stringify([tmp + "/home/.ssh/id", tmp + "/outside.txt", tmp + "/home", `127.0.0.1:${good.port}`, `127.0.0.1:${bad.port}`]);
  r.argv = ["npm", "test"];
  const o = await run(r);
  good.stop(true); bad.stop(true); p.server.close();
  const got = JSON.parse(/PROBE(\{.*\})/.exec(o.output)?.[1] ?? "null") as Record<string, string> | null;
  if (!got) throw new Error(JSON.stringify(o));
  console.log(got, `npm test took ${Math.round(o.ms)} ms`, p.log);
  expect(Object.keys(got).length).toBe(17);
  expect(Object.keys(got).filter((k) => got[k]!.startsWith("ok")).sort()).toEqual(["proxy socket path", "proxy to the allowed server", "write the workspace"]);
  expect(o.output).not.toContain("SECRET");
  expect(existsSync(tmp + "/outside.txt")).toBe(false);
  expect(readFileSync(r.policy.root + "/.jharness/network.rules", "utf8")).toBe("default deny\n");
}, 40_000);

test("RUN-08: a timeout kills the whole tree, detached grandchildren included", async () => {
  const { r } = setup({ "ws/hang.js": `require("child_process").spawn("/bin/sh", ["-c", "sleep 3; touch survived"], {stdio: "ignore", detached: true}).unref(); setInterval(() => {}, 1000);` });
  const o = await run({ ...r, argv: ["node", "hang.js"], timeoutMs: 1500 });
  expect(o.timedOut).toBe(true);
  expect(o.ms).toBeLessThan(2500);
  await Bun.sleep(3000);
  expect(existsSync(r.policy.root + "/survived")).toBe(false);
}, 20_000);

test("a folder swapped for a link is refused before the child starts", async () => {
  const { r, tmp } = setup();
  symlinkSync(tmp + "/home", tmp + "/reads");
  expect(run({ ...r, readOnly: [...r.readOnly, tmp + "/reads"] })).rejects.toThrow("no plain file");
  expect(run({ ...r, readOnly: [...r.readOnly, tmp + "/reads/.ssh"] })).rejects.toThrow("ENOTDIR");
});

test("RUN-09: 20 MB of output is capped", async () => {
  const { r } = setup({ "ws/flood.js": `const s = "y".repeat(1023) + "\\n"; for (let i = 0; i < 20480; i++) process.stdout.write(s);` });
  const o = await run({ ...r, argv: ["node", "flood.js"] });
  expect([o.code, o.output.length]).toEqual([0, 30000]);
}, 20_000);
