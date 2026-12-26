// Mistakes put into this side on purpose, to show that the comparison finds them.
import * as fs from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const PLANTS: Record<string, [file: string, from: string, to: string]> = {
  word: ["cli/editbuffer.ts", "*?_-.[]~=", "*?_-./[]~="],
  width: ["cli/width.ts", "within(cp, two) ? 2 : 1", "within(cp, two) ? 1 : 1"],
  margin: ["cli/display.ts", "(r.width < columns ? CLEAR_LINE : \"\")", "CLEAR_LINE"],
  undo: ["cli/editbuffer.ts", "UNDO_CHARS = 1000", "UNDO_CHARS = 10"],
};
export async function planted(out: string): Promise<{ plant: string; load(module: string): Promise<Record<string, unknown>> }> {
  const plant = process.env["PLANT"] ?? "";
  let base = join(root, "src/cli");
  if (plant !== "") {
    const [file, from, to] = PLANTS[plant]!, at = join(fs.realpathSync(out), "planted");
    fs.rmSync(at, { recursive: true, force: true });
    for (const d of ["src", "assets", "examples", "package.json"]) fs.cpSync(join(root, d), join(at, d), { recursive: true });
    const f = join(at, "src", file), text = fs.readFileSync(f, "utf8");
    if (text.split(from).length !== 2) throw new Error(`plant ${plant}: "${from}" is in ${file} ${text.split(from).length - 1} times`);
    fs.writeFileSync(f, text.replace(from, () => to));
    base = join(at, "src/cli");
  }
  return { plant, load: async m => await import(join(base, m + ".ts")) as Record<string, unknown> };
}
