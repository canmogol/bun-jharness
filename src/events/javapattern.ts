// A regular expression of java.util.regex, for patterns that come from files and models: tool definitions, and a search without rg. It says whether
// a text matches, and nothing else.
//
// The host has one thread and a JavaScript pattern can't be stopped: "(a+)+b" holds one up for minutes. Here all ways through a pattern are followed
// at once, so the time is at most its size times the text's. What can't be answered that way is refused by name: references to a group's text,
// possessive and atomic parts, looking back, and a few rare constructs whose meaning only Java's own class has.
import { atOnce } from "./slices.ts";

/** Not a pattern; the message is PatternSyntaxException's description. */
export class PatternError extends Error {}
/** A pattern of Java's that isn't followed here; the message names the part. */
export class Unsupported extends Error {}

/** A counted repeat of more than one character is written out; past this many steps a pattern is refused. */
export const MAX_STEPS = 2000;
const MAX_DEPTH = 500;

// ---- Characters ----

type Test = (c: number) => boolean;
/** What one character may be. */
class Chars {
  readonly #ascii = new Uint8Array(128);
  readonly #test: Test;
  constructor(test: Test) {
    this.#test = test;
    for (let c = 0; c < 128; c++) this.#ascii[c] = test(c) ? 1 : 0;
  }
  has(c: number): boolean { return c < 128 ? this.#ascii[c] === 1 : this.#test(c); }
}
const ranges = (...rs: readonly (readonly [number, number])[]): Test => c => rs.some(([a, b]) => a <= c && c <= b);
/** Each pair of characters is a range. */
const of = (pairs: string): Test => {
  const cs = Array.from(pairs, c => c.codePointAt(0)!);
  return ranges(...Array.from({ length: cs.length / 2 }, (_, i) => [cs[2 * i]!, cs[2 * i + 1]!] as const));
};
const not = (t: Test): Test => c => !t(c);
const DIGIT = of("09"), WORD = of("azAZ09__"), SPACE = of("\t\r  "),
  WIDE = of("\t\t  \xa0\xa0\u1680\u1680\u180e\u180e\u2000\u200a\u202f\u202f\u205f\u205f\u3000\u3000"), BREAK = of("\n\r\x85\x85\u2028\u2029");
const LINE_END = of("\n\n\r\r\x85\x85\u2028\u2029");
const CLASSES: Readonly<Record<string, Test>> = { d: DIGIT, D: not(DIGIT), w: WORD, W: not(WORD), s: SPACE, S: not(SPACE), h: WIDE, H: not(WIDE), v: BREAK,
  V: not(BREAK) };
const POSIX: Readonly<Record<string, Test>> = {
  Lower: of("az"), Upper: of("AZ"), ASCII: of("\0\x7f"), Alpha: of("azAZ"), Digit: DIGIT, Alnum: of("azAZ09"), Punct: of("!/:@[`{~"), Graph: of("!~"),
    Print: of(" ~"), Blank: of("\t\t  "), Cntrl: of("\0\x1f\x7f\x7f"),
  XDigit: of("09afAF"), Space: SPACE,
};
/** General categories, and the few properties whose names Java and JavaScript share after "Is". */
const CATEGORY = /^(?:Is)?(L[ultmoC]?|M[nec]?|N[dlo]?|Z[slp]?|C[cfosn]?|P[dsecoif]?|S[mcko]?)$/, PROPERTY = /^Is(Alphabetic|Lowercase|Uppercase|Ideographic)$/;

const code = (c: string): number => c.codePointAt(0)!;
const isAscii = (c: number): boolean => c < 128;
const single = (s: string, otherwise: string): string => [...s].length === 1 ? s : otherwise;
export const cased = (c: number, how: "upper" | "lower", unicode: boolean): number => {
  if (!unicode && !isAscii(c)) return c;
  // Java's one character for it; the whole mapping has two.
  if (c === 0x130 && how === "lower") return 0x69;
  const s = String.fromCodePoint(c);
  return code(single(how === "upper" ? s.toUpperCase() : s.toLowerCase(), s));
};

// ---- Parsing ----

type Spot = "begin" | "end" | "last" | "word" | "inner";
type Node =
  | { readonly kind: "chars"; readonly chars: Chars; readonly literal: string | null }
  | { readonly kind: "spot"; readonly spot: Spot }
  | { readonly kind: "ahead"; readonly body: Node; readonly not: boolean }
  | { readonly kind: "all"; readonly parts: readonly Node[] }
  | { readonly kind: "any"; readonly ways: readonly Node[] }
  | { readonly kind: "repeat"; readonly body: Node; readonly min: number; readonly max: number };
const EMPTY: Node = { kind: "all", parts: [] };

interface Flags { ignoreCase: boolean; unicodeCase: boolean; dotAll: boolean }

class Parser {
  readonly #p: number[];
  #i = 0;
  #flags: Flags;
  #depth = 0;
  readonly #names = new Set<string>();

  constructor(source: string, flags: Flags) {
    // Every character of a \Q...\E stands for itself.
    this.#p = Array.from(unquoted(source), code);
    this.#flags = flags;
  }
  #fail(what: string): never { throw new PatternError(what); }
  #refuse(what: string): never { throw new Unsupported(what); }
  /** The character here, "" at the end. */
  #at(ahead = 0): string { const c = this.#p[this.#i + ahead]; return c === undefined ? "" : String.fromCodePoint(c); }
  #take(c: string): boolean {
    if (this.#at() !== c) return false;
    this.#i++;
    return true;
  }

  whole(): Node {
    const n = this.#either();
    if (this.#i < this.#p.length) this.#fail("Unmatched closing ')'");
    return n;
  }
  #either(): Node {
    const ways = [this.#sequence()];
    while (this.#take("|")) ways.push(this.#sequence());
    return ways.length === 1 ? ways[0]! : { kind: "any", ways };
  }
  #sequence(): Node {
    const parts: Node[] = [];
    for (let c = this.#at(); c !== "" && c !== "|" && c !== ")"; c = this.#at()) {
      const n = this.#atom(c);
      parts.push(n === null ? EMPTY : this.#repeats(n));
    }
    return parts.length === 1 ? parts[0]! : { kind: "all", parts };
  }
  /** One part before its repeat; null for flags, which a repeat can't follow. */
  #atom(c: string): Node | null {
    switch (c) {
      case "*": case "+": case "?": return this.#fail(`Dangling meta character '${c}'`);
      // A second repeat, as in a{2}{3}, repeats nothing.
      case "{": return EMPTY;
      case "(": return this.#group();
      case "[": this.#i++; return this.#chars(this.#set());
      case ".": this.#i++; return this.#chars(this.#flags.dotAll ? () => true : not(LINE_END));
      case "^": this.#i++; return { kind: "spot", spot: "begin" };
      case "$": this.#i++; return { kind: "spot", spot: "last" };
      case "\\": {
        const spot = ({ A: "begin", z: "end", Z: "last", b: "word", B: "inner" } as Record<string, Spot>)[this.#at(1)];
        if (spot !== undefined) {
          if (spot === "word" && this.#at(2) === "{") this.#refuse("\\b{g}");
          this.#i += 2;
          return { kind: "spot", spot };
        }
        const e = this.#escape();
        return typeof e === "number" ? this.#one(e) : this.#chars(e);
      }
      default: this.#i++; return this.#one(code(c));
    }
  }
  #chars(test: Test): Node { return { kind: "chars", chars: new Chars(test), literal: null }; }
  #one(c: number): Node {
    const { ignoreCase } = this.#flags, test = this.#range(c, c), alone = !ignoreCase || test(cased(c, "upper", true)) === test(cased(c, "lower", true))
      && cased(c, "upper", true) === cased(c, "lower", true);
    return { kind: "chars", chars: new Chars(test), literal: alone ? String.fromCodePoint(c) : null };
  }
  #range(from: number, to: number): Test {
    const { ignoreCase, unicodeCase } = this.#flags, within = (c: number): boolean => from <= c && c <= to;
    if (!ignoreCase) return within;
    return c => {
      if (within(c)) return true;
      const up = cased(c, "upper", unicodeCase);
      return within(up) || within(cased(unicodeCase ? up : c, "lower", unicodeCase));
    };
  }

  #repeats(body: Node): Node {
    let min: number, max: number;
    const c = this.#at();
    if (c === "*") [min, max] = [0, Infinity];
    else if (c === "+") [min, max] = [1, Infinity];
    else if (c === "?") [min, max] = [0, 1];
    else if (c !== "{") return body;
    else {
      if (!DIGIT(code(this.#at(1) || " "))) this.#fail("Illegal repetition");
      this.#i++;
      min = max = this.#count();
      if (this.#take(",")) max = this.#at() === "}" ? Infinity : this.#count(0);
      if (this.#at() !== "}") this.#fail("Unclosed counted closure");
      if (max < min) this.#fail("Illegal repetition range");
    }
    this.#i++;
    if (this.#at() === "+") this.#refuse(`a possessive repeat (${c === "{" ? "{...}" : c}+)`);
    this.#take("?"); // what matches as a whole is the same
    return { kind: "repeat", body, min, max };
  }
  #count(otherwise = NaN): number {
    let n = otherwise;
    for (; DIGIT(code(this.#at() || " ")); this.#i++) {
      n = (Number.isNaN(n) ? 0 : n) * 10 + Number(this.#at());
      if (n > 2 ** 31 - 1) this.#fail("Illegal repetition range");
    }
    return n;
  }

  #group(): Node | null {
    if (++this.#depth > MAX_DEPTH) this.#refuse(`more than ${MAX_DEPTH} groups in each other`);
    this.#i++;
    const before = { ...this.#flags };
    let look: { not: boolean } | null = null;
    if (this.#take("?")) {
      const c = this.#at();
      this.#i++;
      if (c === "=" || c === "!") look = { not: c === "!" };
      else if (c === ">") this.#refuse("an atomic group (?>...)");
      else if (c === "<") {
        if (this.#at() === "=" || this.#at() === "!") this.#refuse("looking back (?<...)");
        this.#name();
      } else if (c === "$" || c === "@") this.#fail("Unknown group type");
      else if (c !== ":") {
        this.#i--;
        this.#setFlags();
        if (this.#take(")")) { this.#depth--; return null; }
        if (!this.#take(":")) this.#fail("Unknown inline modifier");
      }
    }
    const body = this.#either();
    if (!this.#take(")")) this.#fail("Unclosed group");
    this.#flags = before;
    this.#depth--;
    return look ? { kind: "ahead", body, not: look.not } : body;
  }
  #name(): void {
    let name = "";
    if (!of("azAZ")(code(this.#at() || " "))) this.#fail("capturing group name does not start with a Latin letter");
    for (; of("azAZ09")(code(this.#at() || " ")); this.#i++) name += this.#at();
    if (!this.#take(">")) this.#fail("named capturing group is missing trailing '>'");
    if (this.#names.has(name)) this.#fail(`Named capturing group <${name}> is already defined`);
    this.#names.add(name);
  }
  #setFlags(): void {
    let on = true;
    for (; ; this.#i++) {
      const c = this.#at();
      if (c === "i") this.#flags.ignoreCase = on;
      else if (c === "s") this.#flags.dotAll = on;
      else if (c === "u") this.#flags.unicodeCase = on;
      else if (c === "-" && on) on = false;
      else if (c !== "" && "mdxcU".includes(c)) this.#refuse(`the flag (?${c})`);
      else return;
    }
  }

  /** One character, or the class it names. */
  #escape(): number | Test {
    const c = this.#at(1);
    this.#i += 2;
    if (c === "") this.#fail(this.#depth > 0 ? "Unclosed group" : "Unescaped trailing backslash");
    const named = CLASSES[c];
    if (named && Object.hasOwn(CLASSES, c)) return named;
    switch (c) {
      case "t": return 9;
      case "n": return 10;
      case "r": return 13;
      case "f": return 12;
      case "a": return 7;
      case "e": return 27;
      case "0": {
        const octal = /^(?:[0-3][0-7]{2}|[0-7]{1,2})/.exec(this.#at() + this.#at(1) + this.#at(2))?.[0] ?? this.#fail("Illegal octal escape sequence");
        this.#i += octal.length;
        return parseInt(octal, 8);
      }
      case "x": {
        if (!this.#take("{")) return this.#hex(2, "Illegal hexadecimal escape sequence");
        let n = 0, digits = 0;
        for (; /^[0-9a-fA-F]$/.test(this.#at()); this.#i++,
          digits++) if ((n = n * 16 + parseInt(this.#at(), 16)) > 0x10ffff) this.#fail("Hexadecimal codepoint is too big");
        if (digits === 0) this.#fail("Illegal hexadecimal escape sequence");
        return this.#take("}") ? n : this.#fail("Unclosed hexadecimal escape sequence");
      }
      case "u": {
        const n = this.#hex(4, "Illegal Unicode escape sequence");
        if (n < 0xd800 || n > 0xdbff || this.#at() !== "\\" || this.#at(1) !== "u") return n;
        const at = this.#i;
        this.#i += 2;
        const low = this.#hex(4, "Illegal Unicode escape sequence");
        if (low >= 0xdc00 && low <= 0xdfff) return (n - 0xd800) * 0x400 + low - 0xdc00 + 0x10000;
        this.#i = at;
        return n;
      }
      case "c": {
        const x = this.#at() || this.#fail("Illegal control escape sequence");
        this.#i++;
        return code(x) ^ 64;
      }
      case "p": case "P": {
        const t = this.#property();
        return c === "P" ? not(t) : t;
      }
      case "k": case "R": case "X": case "N": case "G": case "1": case "2": case "3": case "4": case "5": case "6": case "7": case "8": case "9": return this.#refuse("\\" + c);
    }
    return /^[A-Za-z]$/.test(c) ? this.#fail("Illegal/unsupported escape sequence") : code(c);
  }
  #hex(n: number, otherwise: string): number {
    const s = Array.from({ length: n }, (_, i) => this.#at(i)).join("");
    if (s.length !== n || !/^[0-9a-fA-F]+$/.test(s)) this.#fail(otherwise);
    this.#i += n;
    return parseInt(s, 16);
  }
  #property(): Test {
    let name = this.#at() || this.#fail("Unknown character property name {\0}");
    this.#i++;
    if (name === "{") {
      name = "";
      for (; this.#at() !== "}"; this.#i++) name += this.#at() || this.#fail("Unclosed character family");
      this.#i++;
      if (name === "") this.#fail("Empty character family");
    }
    if (this.#flags.ignoreCase) this.#refuse(`\\p{${name}} where case is ignored`);
    if (Object.hasOwn(POSIX, name)) return POSIX[name]!;
    const known = CATEGORY.exec(name)?.[1] ?? PROPERTY.exec(name)?.[1] ?? this.#refuse(`\\p{${name}}`), r = new RegExp(`^\\p{${known}}$`, "u");
    return c => r.test(String.fromCodePoint(c));
  }

  /** What stands in [...], after the bracket. */
  #set(): Test {
    const negated = this.#take("^"), any: Test[] = [];
    for (let first = true; ; first = false) {
      const c = this.#at();
      if (c === "") this.#fail("Unclosed character class");
      if (c === "]" && !first) break;
      if (c === "[") this.#refuse("a class in a class ([ in [...] is written \\[)");
      if (c === "&" && this.#at(1) === "&") this.#refuse("&& in a class");
      any.push(this.#member(c));
    }
    this.#i++;
    const test: Test = c => any.some(t => t(c));
    return negated ? not(test) : test;
  }
  #member(c: string): Test {
    let from: number;
    if (c === "\\") {
      const e = this.#escaped();
      if (typeof e !== "number") return e;
      from = e;
    } else { this.#i++; from = code(c); }
    const end = this.#at(1);
    if (this.#at() !== "-" || end === "]" || end === "[") return this.#range(from, from);
    if (end === "") this.#fail("Illegal character range");
    this.#i++;
    let to: number;
    if (end === "\\") {
      if (/^[pP]$/.test(this.#at(1))) this.#fail("Illegal/unsupported escape sequence");
      const e = this.#escaped();
      to = typeof e === "number" ? e : -1;
    } else { this.#i++; to = code(end); }
    if (to < from) this.#fail("Illegal character range");
    return this.#range(from, to);
  }
  /** An escape in a class, where the ones for a place stand for nothing. */
  #escaped(): number | Test {
    if (this.#at(1) === "") this.#fail("Unclosed character class");
    if (/^[bBAzZGRXk1-9]$/.test(this.#at(1))) this.#fail("Illegal/unsupported escape sequence");
    return this.#escape();
  }
}
/** Without \Q and \E: what stands between them is escaped. */
function unquoted(s: string): string {
  if (!s.includes("\\Q")) return s;
  let out = "", quote = false;
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (quote && two === "\\E") { quote = false; i++; }
    else if (quote) out += /[^A-Za-z0-9\x80-\uffff]/.test(s[i]!) ? "\\" + s[i] : s[i];
    else if (two === "\\Q") { quote = true; i++; }
    else if (s[i] === "\\") { out += two; i++; }
    else out += s[i];
  }
  return out;
}

// ---- Matching ----

/** Steps that lead on from each other: one takes a character, one asks where it is, and the others only lead on. The end is step 0. */
class Program {
  /** For each step: a set of `sets`, or -1 less a check of `checks`, or NONE. */
  readonly takes: number[] = [NONE];
  /** Where it leads, and where else, or -1. */
  readonly to: number[] = [-1];
  readonly or: number[] = [-1];
  /** How many characters of its set a step takes, when that isn't one. */
  readonly runs = new Map<number, { readonly min: number; readonly max: number }>();
  readonly start: number;
  constructor(readonly rules: Rules, body: Node, readonly backwards: boolean) { this.start = this.#build(body, 0); }

  #add(takes: number, to: number, or = -1): number {
    if (++this.rules.steps > this.rules.most) throw new Unsupported(`repeats and parts that make more than ${this.rules.most} steps`);
    this.takes.push(takes);
    this.to.push(to);
    this.or.push(or);
    return this.takes.length - 1;
  }
  #build(n: Node, after: number): number {
    switch (n.kind) {
      case "chars": return this.#add(this.rules.set(n.chars), after);
      case "spot": return this.#add(-1 - this.rules.check({ spot: n.spot }), after);
      // It is asked from the end of the text: where something it says begins.
      case "ahead": return this.#add(-1 - this.rules.check({ body: new Program(this.rules, n.body, true), not: n.not }), after);
      case "all": return (this.backwards ? n.parts : n.parts.toReversed()).reduce((at, p) => this.#build(p, at), after);
      case "any": return n.ways.map(w => this.#build(w, after)).reduce((a, b) => this.#add(NONE, a, b));
      case "repeat": {
        let at = after;
        if (n.max === 0) return at;
        if (n.body.kind === "chars") {
          at = this.#build(n.body, after);
          this.runs.set(at, n);
          return at;
        }
        if (n.max === Infinity) {
          at = this.#add(NONE, after);
          this.or[at] = this.#build(n.body, at);
        } else for (let i = n.min; i < n.max; i++) at = this.#add(NONE, this.#build(n.body, at), after);
        for (let i = 0; i < n.min; i++) {
          const before = this.rules.steps;
          at = this.#build(n.body, at);
          if (this.rules.steps === before) break; // nothing to take, however often
        }
        return at;
      }
    }
  }
}
const NONE = 1 << 30;
type Check = { readonly spot: Spot } | { readonly body: Program; readonly not: boolean };
class Rules {
  steps = 0;
  constructor(readonly most: number) {}
  readonly sets: Chars[] = [];
  readonly checks: Check[] = [];
  set(c: Chars): number {
    const at = this.sets.indexOf(c);
    return at >= 0 ? at : this.sets.push(c) - 1;
  }
  check(c: Check): number { return this.checks.push(c) - 1; }
}

/** How many steps and characters are followed between two places where the work may pause. */
const PAUSE = 100_000;

/** Whether `c` at `i` of a text ends its last line, or the text is at its end there. */
function isLast(text: Text, i: number): boolean {
  const left = text.length - i;
  if (left === 0) return true;
  if (left === 1) return LINE_END(text[i]!) && !(text[i] === 10 && text[i - 1] === 13);
  return left === 2 && text[i] === 13 && text[i + 1] === 10;
}
/** Which characters are part of a word: Java's \w, and a mark over a letter or digit. */
/** A text's code points. */
type Text = Uint32Array;
function* codes(s: string): Generator<void, Text> {
  const out = new Uint32Array(s.length);
  let n = 0;
  for (let i = 0; i < s.length; n++) {
    const c = s.codePointAt(i)!;
    out[n] = c;
    i += c > 0xffff ? 2 : 1;
    if (n % PAUSE === PAUSE - 1) yield;
  }
  return out.subarray(0, n);
}
function* words(text: Text): Generator<void, Uint8Array> {
  const out = new Uint8Array(text.length);
  let letter = false;
  for (let i = 0; i < text.length; i++) {
    if (i % PAUSE === PAUSE - 1) yield;
    const c = text[i]!, s = String.fromCodePoint(c), mark = c > 127 && /^\p{Mn}$/u.test(s);
    if (!mark) letter = WORD(c) && c !== 0x5f || c > 127 && /^[\p{L}\p{Nd}]$/u.test(s);
    out[i] = WORD(c) || mark && letter ? 1 : 0;
  }
  return out;
}
function holds(spot: Spot, text: Text, i: number, word: Uint8Array): boolean {
  switch (spot) {
    case "begin": return i === 0;
    case "end": return i === text.length;
    case "last": return isLast(text, i);
    default: return ((word[i - 1] ?? 0) !== (word[i] ?? 0)) === (spot === "word");
  }
}

/**
 * Follows a program through a text, forwards from its start, or backwards from its end.
 *
 * @param everywhere whether a match may start at any place; else only where the text does
 * @param each gets each place where a match may end, and says whether that is enough
 */
function* follow(p: Program, text: Text, word: Uint8Array, tables: readonly (Uint8Array | null)[], everywhere: boolean, each: (at: number) =>
  boolean): Generator<void, void> {
  const { takes, to, or, runs, rules: { sets, checks }, backwards } = p, seen = new Float64Array(takes.length).fill(-1), said = new Int8Array(sets.length),
    n = text.length;
  const inRun = new Map(Array.from(runs, ([s, r]) => [s, new Run(r.min, r.max)])), open: number[] = [];
  let now: number[] = [], next: number[] = [], work = 0, ended = false;
  /** Takes the steps that can be reached from one without a character, when `i` characters were read. */
  const reach = (step: number, i: number, into: number[]): void => {
    const at = backwards ? n - i : i;
    open.push(step);
    for (let s = open.pop(); s !== undefined; s = open.pop()) {
      if (s < 0 || seen[s] === i) continue;
      seen[s] = i;
      work++;
      const t = takes[s]!;
      if (s === 0) ended = true;
      else if (t === NONE) open.push(or[s]!, to[s]!);
      else if (t >= 0) {
        const run = inRun.get(s);
        if (!run?.active) into.push(s);
        if (run) {
          run.enter(i);
          if (run.min === 0) open.push(to[s]!);
        }
      } else {
        const c = checks[-1 - t]!;
        if ("spot" in c ? holds(c.spot, text, at, word) : tables[-1 - t]![at] === 1) open.push(to[s]!);
      }
    }
  };
  for (let i = 0; ; i++) {
    if (i === 0 || everywhere) reach(p.start, i, now);
    if (ended && each(backwards ? n - i : i)) return;
    ended = false;
    if (i === n || now.length === 0 && !everywhere) return;
    const c = text[backwards ? n - i - 1 : i]!;
    said.fill(-1);
    next.length = 0;
    for (const s of now) {
      const set = takes[s]!, run = inRun.get(s);
      if (said[set]! < 0) said[set] = sets[set]!.has(c) ? 1 : 0;
      if (said[set] === 0) {
        if (run?.leave(i + 1)) next.push(s);
        continue;
      }
      if (run) {
        // It stays for the next character first, so that one who enters it again there finds it.
        const done = run.took(i + 1);
        if (run.active) next.push(s);
        if (!done) continue;
      }
      reach(to[s]!, i + 1, next);
    }
    [now, next] = [next, now];
    work += now.length + 1;
    if (work > PAUSE) { yield; work = 0; }
  }
}
/** Those who are in a counted repeat of one character, by when they entered it: however many, each character costs the same. */
class Run {
  readonly #entered: number[] = [];
  #first = 0;
  constructor(readonly min: number, readonly max: number) {}
  get active(): boolean { return this.#first < this.#entered.length; }
  enter(i: number): void {
    // Without a largest count the first to enter has all that a later one has; the last stays, as it may come for the next character.
    if (this.max === Infinity && this.#entered.length - this.#first > 1) this.#entered.pop();
    this.#entered.push(i);
  }
  /** After a character that isn't theirs: whether one entered only for the next. */
  leave(i: number): boolean {
    const late = this.#entered.at(-1) === i;
    this.#entered.length = this.#first = 0;
    if (late) this.#entered.push(i);
    return late;
  }
  /** After another character: whether one of them may go on; those that can't take another one are gone. */
  took(i: number): boolean {
    const e = this.#entered, done = i - e[this.#first]! >= this.min;
    if (i - e[this.#first]! >= this.max) this.#first++;
    if (!this.active) e.length = this.#first = 0;
    return done;
  }
}

export interface PatternFlags {
  /** As Java's CASE_INSENSITIVE with UNICODE_CASE. */
  readonly ignoreCase?: boolean;
  /** The most steps it may have. */
  readonly most?: number;
}
export class JavaPattern {
  readonly #rules: Rules;
  readonly #program: Program;
  /** The text it is, when it is nothing else. */
  readonly literal: string | null;
  readonly #asksWords: boolean;

  /** Throws a PatternError or Unsupported. */
  constructor(readonly source: string, { ignoreCase = false, most = MAX_STEPS }: PatternFlags = {}) {
    this.#rules = new Rules(most);
    const n = new Parser(source, { ignoreCase, unicodeCase: ignoreCase, dotAll: false }).whole();
    this.#program = new Program(this.#rules, n, false);
    this.#asksWords = this.#rules.checks.some(c => "spot" in c && (c.spot === "word" || c.spot === "inner"));
    const parts = n.kind === "all" ? n.parts : [n], text = parts.map(p => p.kind === "chars" ? p.literal : null);
    this.literal = text.includes(null) || !text.join("").isWellFormed() ? null : text.join("");
  }

  /** Where each part that looks ahead holds, the inner ones first. */
  *#tables(text: Text, word: Uint8Array): Generator<void, (Uint8Array | null)[]> {
    const tables: (Uint8Array | null)[] = [];
    for (const [i, c] of this.#rules.checks.entries()) {
      if ("spot" in c) continue;
      const t = tables[i] = new Uint8Array(text.length + 1).fill(c.not ? 1 : 0);
      yield* follow(c.body, text, word, tables, true, at => { t[at] = c.not ? 0 : 1; return false; });
    }
    return tables;
  }
  *#asks(s: string, find: boolean): Generator<void, boolean> {
    if (this.literal !== null) return find ? s.includes(this.literal) : s === this.literal;
    const text = yield* codes(s), word = this.#asksWords ? yield* words(text) : new Uint8Array(), tables = yield* this.#tables(text, word);
    let found = false;
    yield* follow(this.#program, text, word, tables, find, at => found ||= find || at === text.length);
    return found;
  }
  /** Whether the whole text is what it says: Matcher.matches. */
  matching(s: string): Generator<void, boolean> { return this.#asks(s, false); }
  /** The same without a pause. */
  matches(s: string): boolean { return atOnce(this.matching(s)); }
  /** Whether it is anywhere in the text: Matcher.find. */
  finding(s: string): Generator<void, boolean> { return this.#asks(s, true); }
}
