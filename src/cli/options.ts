// The command line: which options there are and what is said about a wrong one, as the original's picocli says it. A program or a script that starts JHarness
// reads the exit code and these words.
import HELP from "../../assets/help.txt" with { type: "text" };
import { strip } from "../events/paths.ts";
import { escape } from "./terminalsafe.ts";

export interface Options {
  readonly cwd?: string;
  readonly model?: string;
  readonly agent?: string;
  readonly offline: boolean;
  readonly logModelBodies: boolean;
  readonly noPlugins: boolean;
  /** -p. */
  readonly prompt?: string;
  /** The session to go on with or to copy: `last` when none is named. */
  readonly resume?: string;
  readonly fork?: string;
  readonly output?: string;
  readonly mode?: string;
  readonly maxCost?: number;
  readonly debug: boolean;
  /** For tests: a file of recorded replies, and a folder instead of the home. */
  readonly replay?: string;
  readonly home?: string;
}
/** What the command line asks for: a run, the help or the version, a subcommand with its own arguments, or what is wrong with it. */
export type Command = { readonly run: Options } | { readonly show: "help" | "version" } | { readonly sub: string; readonly args: readonly string[]; readonly options: Options }
  | { readonly error: string; /** Shown after it: suggestions, or null for the usage. */ readonly suggestions: string | null };

const SUBCOMMANDS = ["log", "models", "tools", "usage", "view"];
interface Option { readonly key: string; readonly names: readonly string[]; readonly param?: string; readonly optional?: string; readonly hidden?: boolean; readonly number?: boolean }
/** In the order that suggestions name them. */
const OPTIONS: readonly Option[] = [
  { key: "help", names: ["-h", "--help"] }, { key: "version", names: ["-V", "--version"] }, { key: "cwd", names: ["--cwd"], param: "DIR" },
  { key: "model", names: ["--model"], param: "NAME" }, { key: "agent", names: ["--agent"], param: "NAME" }, { key: "offline", names: ["--offline"] },
  { key: "logModelBodies", names: ["--log-model-bodies"] }, { key: "noPlugins", names: ["--no-plugins"] },
    { key: "prompt", names: ["-p", "--print"], param: "PROMPT" },
  { key: "resume", names: ["--resume"], param: "ID", optional: "last" }, { key: "fork", names: ["--fork"], param: "ID", optional: "last" },
  { key: "output", names: ["--output"], param: "FORMAT" }, { key: "mode", names: ["--mode"], param: "MODE" },
    { key: "maxCost", names: ["--max-cost"], param: "USD", number: true },
  { key: "debug", names: ["--debug"] }, { key: "replay", names: ["--replay"], param: "FILE", hidden: true },
    { key: "home", names: ["--home"], param: "DIR", hidden: true },
];
const BY_NAME = new Map(OPTIONS.flatMap(o => o.names.map(n => [n, o] as const)));
/** The name that a message gives an option: its longest. */
const shown = (o: Option): string => o.names.at(-1)!;

class Wrong extends Error { constructor(message: string, readonly suggestions: string | null = null) { super(message); } }
/** As Double.valueOf reads it, but for numbers in hexadecimal. */
function double(s: string): number | null {
  const m = /^([+-]?)(?:(NaN|Infinity)|((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)[fFdD]?)$/.exec(strip(s));
  return m === null ? null : Number(m[1]! + (m[2] ?? m[3]!));
}

export function parse(args: readonly string[]): Command {
  try { return parsing(args); }
  catch (e) { if (e instanceof Wrong) return { error: e.message, suggestions: e.suggestions }; throw e; }
}
function parsing(given: readonly string[]): Command {
  const args = [...given];
  const got = new Map<string, string | number | true>(), unmatched: { at: number; arg: string }[] = [];
  const put = (o: Option, v: string | number | true): void => {
    if (got.has(o.key)) throw new Wrong(`option '${shown(o)}'${o.param ? ` (${o.param})` : ""} should be specified only once`);
    got.set(o.key, v);
  };
  const value = (o: Option, v: string): string | number => {
    if (!o.number) return v;
    const n = double(v);
    if (n === null) throw new Wrong(`Invalid value for option '${shown(o)}': '${v}' is not a double`);
    return n;
  };
  /** Whether an argument is an option of ours, so not another one's value. */
  const isOption = (a: string): boolean => BY_NAME.has(a) || BY_NAME.has(a.slice(0, Math.max(0, a.indexOf("=")))) || /^-[hVp]/.test(a);
  let rest: { sub: string; args: readonly string[] } | null = null;
  for (let i = 0; i < args.length && rest === null; i++) {
    const arg = args[i]!;
    if (arg === "--") { for (let j = i + 1; j < args.length; j++) unmatched.push({ at: j - (args.length - given.length), arg: args[j]! }); break; }
    /** One option, with the text attached to it if any; takes the next argument as its value when it needs one. */
    const take = (o: Option, attached: string | null): void => {
      if (o.param === undefined) {
        // Nothing after the "=" is a yes.
        if (attached === "") attached = null;
        if (attached !== null && !/^(true|false)$/i.test(attached)) throw new Wrong(`Invalid value for option '${shown(o)}': '${attached}' is not a boolean`);
        return put(o, attached === null || attached.toLowerCase() === "true" ? true : "false");
      }
      if (attached !== null) {
        // Its value is left out then, and the option it looks like comes next: --resume=-V.
        if (isOption(attached) && o.optional !== undefined) { args.splice(i + 1, 0, attached); return put(o, o.optional); }
        if (isOption(attached)) throw new Wrong(`Expected parameter for option '${shown(o)}' but found '${attached}'`);
        return put(o, value(o, attached));
      }
      const next = args[i + 1];
      if (o.optional !== undefined) return put(o, next === undefined || next === "--" || isOption(next) ? o.optional : args[++i]!);
      if (next === undefined) throw new Wrong(`Missing required parameter for option '${shown(o)}' (${o.param})`);
      if (next === "--" || isOption(next)) throw new Wrong(`Expected parameter for option '${shown(o)}' but found '${next}'`);
      put(o, value(o, args[++i]!));
    };
    const eq = arg.indexOf("="), whole = BY_NAME.get(arg), named = eq > 0 ? BY_NAME.get(arg.slice(0, eq)) : undefined;
    if (whole) take(whole, null);
    else if (named) take(named, arg.slice(eq + 1));
    else if (/^-[hVp]/.test(arg)) {
      // Short options together, such as -Vp PROMPT; what follows -p is its prompt.
      for (let j = 1; j < arg.length; j++) {
        const o = BY_NAME.get("-" + arg[j]);
        if (o === undefined) { unmatched.push({ at: i - (args.length - given.length), arg: "-" + arg.slice(j) }); break; }
        if (o.param === undefined) { put(o, true); continue; }
        const own = arg.slice(j + 1);
        take(o, own === "" ? null : own.replace(/^=/, ""));
        break;
      }
    } else if (SUBCOMMANDS.includes(arg)) rest = { sub: arg, args: args.slice(i + 1) };
    else unmatched.push({ at: i - (args.length - given.length), arg });
  }
  if (got.get("help") === true) return { show: "help" };
  if (got.get("version") === true) return { show: "version" };
  if (unmatched.length > 0) throw unknown(unmatched);
  const { help: _h, version: _v, offline, logModelBodies, noPlugins, debug, ...others } = Object.fromEntries(got), on = (v: unknown): boolean => v === true;
  const options = { ...others, offline: on(offline), logModelBodies: on(logModelBodies), noPlugins: on(noPlugins), debug: on(debug) } as Options;
  return rest === null ? { run: options } : { ...rest, options };
}
/** Arguments that nothing takes: an option that isn't one of ours, with those that start like it, or a word, with the subcommands most like it. */
function unknown(all: readonly { readonly at: number; readonly arg: string }[]): Wrong {
  const first = all[0]!, list = all.map(u => `'${u.arg}'`).join(", "), s = all.length === 1 ? "" : "s";
  if (first.arg.startsWith("-")) {
    const start = first.arg.replace(/^--?/, "").slice(0, 2);
    const like = OPTIONS.filter(o => !o.hidden).flatMap(o => o.names).filter(n => start !== "" && n.replace(/^--?/, "").startsWith(start));
    return new Wrong(`Unknown option${s}: ${list}`, like.length === 0 ? null : "Possible solutions: " + like.join(", "));
  }
  const like = similar(first.arg).slice(0, 3).map(c => "jharness " + c);
  return new Wrong(`Unmatched argument${s} ${s === "" ? "at" : "from"} index ${first.at}: ${list}`,
    like.length === 0 ? null : `Did you mean: ${like.length === 1 ? like[0] : `${like.slice(0, -1).join(", ")} or ${like.at(-1)}`}?`);
}
/** The subcommands that share pairs of letters with a word, the most alike first; of two as alike the later one. */
function similar(word: string): string[] {
  const pairs = (w: string): Map<string, number> => {
    const m = new Map<string, number>();
    for (let i = 0; i + 2 <= w.length; i++) m.set(w.slice(i, i + 2), (m.get(w.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const dot = (a: Map<string, number>, b: Map<string, number>): number => [...a].reduce((n, [k, v]) => n + v * (b.get(k) ?? 0), 0);
  const w = pairs(word.toLowerCase()), scores = new Map<number, string>();
  for (const c of SUBCOMMANDS) { const x = pairs(c), score = dot(w, x) / Math.sqrt(dot(w, w) * dot(x, x)); if (score > 0) scores.set(score, c); }
  return [...scores].sort(([a], [b]) => b - a).map(([, c]) => c);
}

const YELLOW = "\x1b[33m", END = "\x1b[39m\x1b[0m";
/** The help's option names in yellow, their values in italics and the commands in bold. */
export function help(color: boolean): string {
  if (!color) return HELP;
  const names = (s: string): string => s.replace(/(?<![\w-])-{1,2}[a-zA-Z][a-zA-Z-]*/g, n => YELLOW + n + END).replace(/=([A-Z]+)/g, "=\x1b[3m$1\x1b[23m\x1b[0m");
  const bold = (s: string): string => `\x1b[1m${s}\x1b[21m\x1b[0m`;
  let part = "usage";
  return HELP.split("\n").map(l => {
    if (l === "") { part = part === "usage" ? "" : part; return l; }
    if (l === "Options:" || l === "Commands:") { part = l; return l; }
    if (part === "usage") return names(l).replace(/^Usage: jharness/, "Usage: " + bold("jharness"));
    if (part === "Options:" && /^ {2,6}-/.test(l)) return names(l.slice(0, 27)) + l.slice(27);
    return part === "Commands:" ? l.replace(/^ {2}(\w+)/, (_, c: string) => "  " + bold(c)) : l;
  }).join("\n");
}
/** What a wrong command line is answered with, on stderr. */
export const complaint = ({ error, suggestions }: { error: string; suggestions: string | null }, color: boolean): string => {
  const said = escape(error);
  return `${color ? `\x1b[31m\x1b[1m${said}\x1b[21m\x1b[39m\x1b[0m` : said}\n${suggestions === null ? help(color) : suggestions + "\n"}`;
};
