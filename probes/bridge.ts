// Runs inside the sandbox, as JHarness's __proxy-bridge does: listens on the sandbox's own loopback, forwards to the host
// proxy's Unix socket, and runs the command.
import { connect, createServer } from "node:net";
const [socket, ...argv] = process.argv.slice(2);
const server = createServer((c) => {
  const up = connect({ path: socket! });
  for (const [a, b] of [[c, up], [up, c]] as const) { a.pipe(b); a.on("error", () => b.destroy()); a.on("close", () => b.destroy()); }
});
server.listen(3128, "127.0.0.1", async () => {
  const p = Bun.spawn(argv, { stdio: ["ignore", "inherit", "inherit"] });
  process.exit(await p.exited);
});
