// What may be connected to (D-012, D-025): the rules files, and the decision for one connection.
//
// A file has one rule per line, # comments, and the keywords default, allow and deny. A missing file is empty; a bad line stops
// the start (AC-01).
import * as Paths from "../events/paths.ts";
import { fail } from "../config/check.ts";
import * as ProjectFolder from "../config/projectfolder.ts";
import { isNotFound } from "../events/files.ts";
import { readText, reason } from "../events/readtext.ts";
import * as A from "./address.ts";

export type Action = "allow" | "deny" | "ask";
/** What a rule names: an exact host, a *.suffix, or an address range. */
export type Target = { readonly host: string } | { readonly suffix: string } | { readonly range: A.Range; readonly text: string };
export interface Rule {
  readonly action: Action;
  readonly target: Target;
  /** 0 for any. */
  readonly port: number;
  /** Where the rule came from, such as ~/.jharness/network.rules:3. */
  readonly source: string;
}
export const targetText = (t: Target): string => "host" in t ? t.host : "suffix" in t ? "*." + t.suffix : t.text;
/** Whether the rule names a connection by exact host or address, not by a wildcard. */
const explicit = (r: Rule): boolean => !("suffix" in r.target);

export function matches({ action, target: t, port: p }: Rule, host: string, port: number, ip: A.Address): boolean {
  if (p !== 0 && p !== port) return false;
  if ("range" in t) return A.contains(t.range, ip);
  let h = host.toLowerCase();
  // evil.com. is evil.com to every resolver, so a deny rule covers it; an allow rule still names only what it says.
  if (action === "deny" && h.endsWith(".")) h = h.slice(0, -1);
  return "host" in t ? t.host === h : h.endsWith("." + t.suffix);
}
/** The line as written in a rules file. */
export function line({ action, target, port }: Rule): string {
  const t = targetText(target);
  return `${action} ${port === 0 ? t : ("range" in target && t.includes(":") ? `[${t}]` : t) + ":" + port}`;
}

export interface RulesFile { readonly path: string; readonly defaultAction: Action | null; readonly rules: readonly Rule[] }
export const empty = (path: string): RulesFile => ({ path, defaultAction: null, rules: [] });

export function load(path: string): RulesFile {
  let text: string;
  try { text = readText(path); }
  catch (e) { return isNotFound(e) ? empty(path) : fail(`cannot read ${path}: ${reason(e, path)}`); }
  return parse(text, path);
}
/** The same for a project's file, which may lead anywhere. */
export function loadProject(path: string): RulesFile {
  const text = ProjectFolder.read(path);
  return text === null ? empty(path) : parse(text, path);
}

/** The words of a line without its comment. */
export const words = (line: string): string[] => { const s = Paths.strip(line.split("#", 1)[0]!); return s === "" ? [] : s.split(/[ \t\n\v\f\r]+/); };

export function parse(text: string, path: string): RulesFile {
  let defaultAction: Action | null = null;
  const rules: Rule[] = [];
  for (const [i, l] of text.split("\n").entries()) {
    const where = `${path}:${i + 1}`, w = words(l), [word = "", x = ""] = w;
    if (w.length === 0) continue;
    if (w.length !== 2) fail(`${where}: expected "default ask|allow|deny", "allow X" or "deny X", got "${Paths.strip(l.split("#", 1)[0]!)}"`);
    const keyword = word.toLowerCase();
    if (keyword === "default") {
      const a = x.toLowerCase();
      if (a !== "allow" && a !== "deny" && a !== "ask") fail(`${where}: default must be ask, allow or deny, got "${x}"`);
      if (defaultAction !== null) fail(where + ": a second default line");
      defaultAction = a;
    } else if (keyword === "allow" || keyword === "deny") {
      try { rules.push(rule(keyword, x, where)); }
      catch (e) { if (e instanceof RangeError) fail(`${where}: ${e.message}`); throw e; }
    } else fail(`${where}: unknown keyword "${word}" (known: default, allow, deny)`);
  }
  return { path, defaultAction, rules };
}

/** Reads host, *.suffix, an address or a range, each with an optional :port; a RangeError says what is wrong. */
export function rule(action: Action, text: string, source: string): Rule {
  const no = (why: string): never => { throw new RangeError(why); };
  const portOf = (p: string): number => /^[0-9]{1,5}$/.test(p) && Number(p) >= 1 && Number(p) <= 65535 ? Number(p) : no("bad port in " + text);
  const range = (t: string): Target => {
    try { return { range: A.range(t), text: t }; }
    catch (e) { return no(`bad address or range "${t}": ${(e as Error).message}`); }
  };
  const host = (h: string): string => h.split(".").every(l => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l)) ? h : no(`bad host "${text}"`);
  const t = text.toLowerCase();
  if (t.startsWith("[")) {
    const close = t.indexOf("]"), rest = t.slice(close + 1);
    if (close < 0) no("missing ] in " + text);
    if (rest !== "" && !rest.startsWith(":")) no("expected :port after ] in " + text);
    const port = rest === "" ? 0 : portOf(rest.slice(1));
    return { action, target: range(t.slice(1, close)), port, source };
  }
  const [name = "", p, more] = t.split(":", 3);
  if (more !== undefined) return { action, target: range(t), port: 0, source };
  const port = p === undefined ? 0 : portOf(p);
  if (/^[0-9.]+(\/[0-9]+)?$/.test(name)) return { action, target: range(name), port, source };
  return { action, target: name.startsWith("*.") ? { suffix: host(name.slice(2)) } : { host: host(name) }, port, source };
}

/** Loopback, private, link-local (and cloud metadata), unique-local, CGNAT and unspecified ranges. */
export const BUILT_IN_DENY = [
  "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10", "0.0.0.0/8", "::1/128", "::/128", "fc00::/7", "fe80::/10",
];
const BUILT_IN = BUILT_IN_DENY.map(A.range);
const internal = (ip: A.Address): boolean => BUILT_IN.some(r => A.contains(r, ip));

export interface NetworkRules {
  readonly general: RulesFile;
  readonly project: RulesFile;
  readonly trusted: boolean;
  /** Allows that JHarness adds itself, such as the model's endpoint. */
  readonly automatic?: readonly Rule[];
  /** Offline mode (D-033, D-055): what no rule allows is denied, and the files' default lines don't apply. */
  readonly offline?: boolean;
  /** Whether the default of a project whose allow lines don't count applies when it is the stricter one (D-263). */
  readonly stricterDefault?: boolean;
}
export interface Decision { readonly action: Action; readonly reason: string }

/**
 * Whether a host is on this machine or a private network: localhost, or an address in the built-in ranges. In offline mode only
 * such model endpoints are allowed automatically.
 */
export function isLocal(host: string): boolean {
  const h = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host, name = h.toLowerCase();
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  const ip = /^([0-9.]+|[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*)$/.test(h) ? A.parse(h) : null;
  return ip !== null && internal(ip);
}

/** Whether `a` lets less through than `b`: deny before ask before allow. */
const stricter = (a: Action, b: Action): boolean => a !== b && (a === "deny" || b === "allow");

/**
 * Decides one connection (AC-02). The built-in denies hold unless an allow names the host or address exactly. The project's file
 * comes first, with every line when trusted and only its deny lines when not; then the general file with the automatic allows.
 * Within a file deny beats allow. Where nothing matches, the default decides (the project's when trusted), else ask.
 */
export function decide(r: NetworkRules, host: string, port: number, ip: A.Address): Decision {
  const project = r.trusted ? r.project.rules : r.project.rules.filter(x => x.action === "deny"), general = [...r.automatic ?? [], ...r.general.rules];
  const first = (rules: readonly Rule[], action: Action, only = (_: Rule): boolean => true): Rule | undefined =>
    rules.find(x => x.action === action && only(x) && matches(x, host, port, ip));
  const by = (x: Rule): Decision => ({ action: x.action, reason: `${line(x)} (${x.source})` });

  const projectDeny = first(project, "deny");
  if (projectDeny) return by(projectDeny);
  const generalDeny = first(general, "deny");
  if (internal(ip) && !first(project, "allow", explicit) && (generalDeny || !first(general, "allow", explicit)))
    return { action: "deny", reason: `built-in deny of internal addresses (${A.text(ip)})` };
  const decided = first(project, "allow") ?? generalDeny ?? first(general, "allow");
  if (decided) return by(decided);
  if (r.offline) return { action: "deny", reason: "offline mode: no allow rule matches " + host };
  const own = r.project.defaultAction, users = r.general.defaultAction;
  const file = own !== null && (r.trusted || r.stricterDefault && stricter(own, users ?? "ask")) ? r.project : r.general;
  return file.defaultAction === null ? { action: "ask", reason: "no rule matched" }
    : { action: file.defaultAction, reason: `default ${file.defaultAction} (${file.path})` };
}
