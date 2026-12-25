// Started by processblock.test.ts as its own process: hides its block when told to, says what it still sees, then waits.
import * as ProcessBlock from "../../src/config/processblock.ts";
import * as Environment from "../../src/events/environment.ts";

const at = process.execArgv.length; // read before, as a program may
if (process.argv.includes("hide")) { ProcessBlock.hide(); ProcessBlock.hide(); }
console.log(`sees ${Environment.get("JH_TEST_KEY")} ${process.argv.at(-1)}`);
const child = Bun.spawnSync(["/usr/bin/env"], { env: { ...Environment.all() } }).stdout.toString();
console.log(`child ${child.includes("JH_TEST_KEY=" + Environment.get("JH_TEST_KEY"))} ${at}`);
for await (const _ of Bun.stdin.stream()) { /* until it closes */ }
