// Shows where the answers in OUT/java and OUT/bun differ. Ends with 1 when any do, or when there is nothing to compare.
import { join } from "node:path";

const lines = async (name: string): Promise<string[]> => (await Bun.file(join(process.argv[2]!, name)).text()).split("\n").slice(0, -1);
const [what, java, own] = [await lines("what"), await lines("java"), await lines("bun")];
if (own.length === 0 || java.length !== own.length || what.length !== own.length) throw new Error(`${java.length} answers from Java, ${own.length} from Bun`);
const differ = own.flatMap((a, i) => a === java[i] ? [] : [i]);
for (const i of differ.slice(0, 20)) console.log(`? ${what[i]}\n  java ${java[i]}\n  bun  ${own[i]}`);
console.log(`${own.length - differ.length} of ${own.length} answers are the same`);
process.exit(differ.length === 0 ? 0 : 1);
