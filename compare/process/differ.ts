// Shows where the answers in OUT/java and OUT/bun differ, each at its first different part. Ends with 1 when any do, or when there is
// nothing to compare.
import { join } from "node:path";

// A commit has the time it was made in its hash. The stand-in of a policy without a session is in a folder with a random name on each side.
const lines = async (name: string): Promise<string[]> =>
  (await Bun.file(join(process.argv[2]!, name)).text()).replace(/\/tmp\/jharness-empty-\w+/g, "/tmp/jharness-empty-X").replace(/\/tree\/(one|two)\//g, "/tree/X/").replace(/\[(\w+)( \(root-commit\))? [0-9a-f]{12}\]/g, "[$1$2 HASH]").split("\n").slice(0, -1);
const [what, java, own] = [await lines("what"), await lines("java"), await lines("bun")];
if (own.length === 0 || java.length !== own.length || what.length !== own.length) throw new Error(`${java.length} answers from Java, ${own.length} from Bun`);

/** Where two values first differ: the way there, and what each has. */
function first(a: unknown, b: unknown, at = ""): string | null {
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = first((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`);
      if (d !== null) return d;
    }
    return null;
  }
  return a === b ? null : `${at}\n  java ${JSON.stringify(a)}\n  bun  ${JSON.stringify(b)}`;
}
const differ = own.flatMap((a, i) => { const d = first(JSON.parse(java[i]!), JSON.parse(a)); return d === null ? [] : [[i, d] as const]; });
for (const [i, d] of differ.slice(0, Number(process.argv[3] ?? 20))) console.log(`? ${what[i]}\n  at ${d}`);
console.log(`${own.length - differ.length} of ${own.length} answers are the same`);
process.exit(differ.length === 0 ? 0 : 1);
