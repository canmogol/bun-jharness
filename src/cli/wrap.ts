// Text wrapped at words for the window (specs 117, 123 and 186). A word wider than the window, such as a long path, stays whole: the terminal wraps it, and
// copying it still gives one path.
import { strip, stripLeading } from "../events/paths.ts";
import { GROUPED, RESET, width, withoutColors } from "./width.ts";

const indentOf = (line: string): string => line.slice(0, line.length - stripLeading(line).length);
/** Words up to `wide` characters on a line, the first after `head` and the others after `hang`. */
function fill(words: readonly string[], head: string, hang: string, wide: number): string[] {
  const out: string[] = [];
  let line = head, fresh = true;
  for (const w of words) {
    if (!fresh && line.length + 1 + w.length > wide) { out.push(line); line = hang; fresh = true; }
    line += (fresh ? "" : " ") + w;
    fresh = false;
  }
  return [...out, line];
}
/** As Java's split(" +"): a line's spaces at its start give an empty word. */
const words = (s: string): string[] => s.replace(/ +$/, "").split(/ +/);
const lines = (text: string, columns: number, wrap: (line: string, wide: number) => string[]): string =>
  columns <= 0 ? text : text.split("\n").flatMap(l => l.length <= columns - 1 ? [l] : wrap(l, columns - 1)).join("\n");

/** Prose: a continuation keeps its line's indent. No columns (a dumb terminal) leave it as it is. */
export const wrapText = (text: string, columns: number): string => lines(text, columns, (l, wide) => fill(words(strip(l)), indentOf(l), indentOf(l), wide));
/** /help: a description goes on under itself; one that starts past half the window is wrapped as a whole, two spaces further in. */
export const wrapHelp = (text: string, columns: number): string => lines(text, columns, (l, wide) => {
  const indent = indentOf(l), row = /^( {2}\S.*?\s{2,})(\S.*)$/.exec(l), [head, body] = row && row[1]!.length <= wide / 2 ? [row[1]!, row[2]!] : [indent,
    stripLeading(l)];
  return fill(words(body), head, " ".repeat(head.length > indent.length ? head.length : indent.length + 2), wide).map(x => x.trimEnd());
});

/** One line of a command's output, with its colors, which stay with their words. One with another sequence than colors, such as a link, is left as it is. */
export function wrapColored(line: string, columns: number): string {
  const wide = columns - 1;
  if (columns <= 0 || line.includes("\x1b]") || width(line, GROUPED) <= wide) return line;
  /** Where each character of the plain text is in the line, and the colors it has. */
  const at: number[] = [], colors: string[] = [];
  let now = "";
  for (const m of line.matchAll(/\x1b\[[0-9;]*m|[^\x1b]/g)) {
    if (m[0].length === 1) { at.push(m.index); colors.push(now); }
    else now = m[0] === RESET || m[0] === "\x1b[m" ? "" : now + m[0];
  }
  const plain = withoutColors(line), indent = /^ */.exec(plain)![0], out: string[] = [];
  const row = (from: number, to: number): void => { out.push(indent + colors[from]! + line.slice(at[from], at[to - 1]! + 1) +
    (colors[to - 1] === "" ? "" : RESET)); };
  let start = -1, last = -1, used = indent.length;
  for (const { 0: word, index } of plain.matchAll(/[^ ]+/g)) {
    const w = width(word, GROUPED);
    if (start >= 0 && used + 1 + w > wide) { row(start, last); start = -1; used = indent.length; }
    if (start < 0) { start = index; used += w; } else used += 1 + w;
    last = index + word.length;
  }
  if (start >= 0) row(start, last);
  return out.join("\n");
}
