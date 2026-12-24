// Globs, matched in linear time: the host has one thread, so a pattern that backtracks would stop every agent and the screen.
//
// ** crosses folders, * and ? don't, [..] and {a,b} as in Java's. With `topToo`, a leading or inner `**/` also matches nothing.
type Token = { t: "char"; c: string } | { t: "any" } | { t: "star" } | { t: "all" } | { t: "dirs" } | { t: "dirs2" } | { t: "set"; not: boolean; ranges: [string, string][] };

/** {a,b} written out, at most 64 ways. */
function expand(g: string): string[] {
  const open = g.indexOf("{"), close = g.indexOf("}", open);
  if (open < 0 || close < 0) return [g];
  const out: string[] = [];
  for (const x of g.slice(open + 1, close).split(",")) for (const rest of expand(g.slice(close + 1))) out.push(g.slice(0, open) + x + rest);
  if (out.length > 64) throw new Error("bad glob: too many alternatives");
  return out;
}

function parse(g: string, topToo: boolean): Token[] {
  const l: Token[] = [], chars = Array.from(g);
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (c === "*" && chars[i + 1] === "*") {
      i++;
      if (topToo && chars[i + 1] === "/") { l.push({ t: "dirs" }, { t: "dirs2" }); i++; } else l.push({ t: "all" });
    } else if (c === "*") l.push({ t: "star" });
    else if (c === "?") l.push({ t: "any" });
    else if (c === "\\" && i + 1 < chars.length) l.push({ t: "char", c: chars[++i]! });
    else if (c === "[" && chars.indexOf("]", i + 2) > 0) {
      const end = chars.indexOf("]", i + 2);
      let set = chars.slice(i + 1, end);
      i = end;
      const not = set[0] === "!";
      if (not) set = set.slice(1);
      const ranges: [string, string][] = [];
      for (let k = 0; k < set.length; k++) {
        if (set[k + 1] === "-" && k + 2 < set.length) { ranges.push([set[k]!, set[k + 2]!]); k += 2; } else ranges.push([set[k]!, set[k]!]);
      }
      l.push({ t: "set", not, ranges });
    } else l.push({ t: "char", c });
  }
  return l;
}

/** Every position in the pattern that the text so far can stand at, moved on by one character at a time. */
function matches(l: Token[], text: string): boolean {
  let now = new Uint8Array(l.length + 1), next = new Uint8Array(l.length + 1);
  const reach = (s: Uint8Array, i: number): void => {
    for (; !s[i]; i++) {
      s[i] = 1;
      const t = l[i]?.t;
      if (t === "dirs") i++; // and on to what follows both halves
      else if (t !== "star" && t !== "all") return;
    }
  };
  reach(now, 0);
  for (const c of text) {
    next.fill(0);
    for (let i = 0; i < l.length; i++) {
      if (!now[i]) continue;
      const t = l[i]!;
      switch (t.t) {
        case "char": if (c === t.c) reach(next, i + 1); break;
        case "any": if (c !== "/") reach(next, i + 1); break;
        case "star": if (c !== "/") reach(next, i); break;
        case "all": reach(next, i); break;
        case "dirs": next[i + 1] = 1; if (c === "/") reach(next, i + 2); break;
        case "dirs2": next[i] = 1; if (c === "/") reach(next, i + 1); break;
        case "set": if (c !== "/" && t.ranges.some(([a, b]) => c >= a && c <= b) !== t.not) reach(next, i + 1); break;
      }
    }
    [now, next] = [next, now];
  }
  return now[l.length] === 1;
}

export function glob(g: string, topToo: boolean): (text: string) => boolean {
  const all = expand(g).map((x) => parse(x, topToo));
  return (text) => all.some((l) => matches(l, text));
}
