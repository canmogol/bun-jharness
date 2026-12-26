// The program's first lines. Inside the Linux sandbox it is the proxy's bridge (D-049), which runs with an environment of its own and needs nothing else of
// JHarness; everywhere else it first hides what it was started with from other processes (D-262), before anything can start one.
import { hide } from "../config/processblock.ts";
import { FLAG, run as bridge } from "../process/bridge.ts";

async function start(args: readonly string[]): Promise<void> {
  if (args[0] === FLAG) process.exit(await bridge(args.slice(1)));
  try { hide(); }
  catch (e) {
    console.error("jharness: " + (e as Error).message);
    process.exit(1);
  }
  await (await import("./program.ts")).main(args);
}
// What fails in it is told there; nothing is left to await it.
void start(process.argv.slice(2));
