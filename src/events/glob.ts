// A glob as the JDK's default file system reads it on Linux and macOS, as a regular expression. Spec 216: unlike there, '**'
// goes on past a line break, so vault/** holds vault/a\nb too.
export class GlobError extends Error {
  /** @param at an index in `glob`, which a second line points at */
  constructor(what: string, glob: string, at: number) {
    super(`${what} near index ${at}\n${glob}${at < glob.length ? `\n${glob.slice(0, at).replace(/[^\t]/g, " ")}^` : ""}`);
  }
}
/** Every character by its number, so none has a meaning of its own, in a class or out of it. */
const literal = (c: string): string => `\\u{${c.codePointAt(0)!.toString(16)}}`;

export const pattern = (regex: string, ignoreCase: boolean): RegExp => new RegExp(`^(?:${regex})$`, ignoreCase ? "usi" : "us");
export const glob = (g: string, ignoreCase = false): RegExp => pattern(source(g), ignoreCase);

/** The regular expression of a glob, without its ends. */
export function source(g: string): string {
  const cs = [...g];
  const fail = (what: string, at: number): never => { throw new GlobError(what, g, at < cs.length ? cs.slice(0, at + 1).join("").length - 1 : g.length); };
  let out = "", inGroup = false, i = 0, unclosed = -1;
  while (i < cs.length) {
    const c = cs[i++]!;
    switch (c) {
      case "\\":
        if (i === cs.length) fail("No character to escape", i - 1);
        out += literal(cs[i++]!);
        break;
      case "[": {
        let set = "", not = false;
        if (cs[i] === "^") { set += literal("^"); i++; }
        else {
          if (cs[i] === "!") { not = true; i++; }
          if (cs[i] === "-") { set += literal("-"); i++; }
        }
        let start: string | null = null, closed = false;
        while (i < cs.length && !closed) {
          const m = cs[i++]!;
          if (m === "]") { closed = true; break; }
          if (m === "/") fail("Explicit 'name separator' in class", i - 1);
          if (m !== "-") { set += literal(m); start = m; continue; }
          if (start === null) fail("Invalid range", i - 1);
          const end = cs[i++];
          if (end === undefined || end === "]") { set += literal("-"); closed = end === "]"; break; }
          if (end.codePointAt(0)! < start!.codePointAt(0)!) fail("Invalid range", i - 3);
          // The JDK leaves both as they are in its regular expression, where the class then doesn't end.
          if (end === "[" || end === "\\") unclosed = i - 1;
          set += "-" + literal(end);
          start = null;
        }
        if (!closed) fail("Missing ']", i - 1);
        if (set === "") unclosed = i - 1;
        // Not as the JDK's intersection with [^/]: Bun 1.5.0 takes milliseconds to compile one.
        out += not ? `[^\\/${set}]` : `(?!\\/)[${set}]`;
        break;
      }
      case "{":
        if (inGroup) fail("Cannot nest groups", i - 1);
        out += "(?:(?:";
        inGroup = true;
        break;
      case "}":
        out += inGroup ? "))" : literal(c);
        inGroup = false;
        break;
      case ",": out += inGroup ? ")|(?:" : literal(c); break;
      case "*":
        if (cs[i] === "*") { out += ".*"; i++; }
        else out += "[^\\/]*";
        break;
      case "?": out += "[^\\/]"; break;
      default: out += literal(c);
    }
  }
  if (inGroup) fail("Missing '}", i - 1);
  if (unclosed >= 0) fail("Unclosed character class", unclosed);
  return out;
}
