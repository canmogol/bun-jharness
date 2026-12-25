// What the model body log leaves out: the values and forms of secrets, also where a stream has them in pieces (spec 206, D-235).
import { parseExact, Num, write, type Exact } from "./json.ts";
import { strip } from "./paths.ts";

export const REDACTED = "[redacted]";
/** Shorter secret values aren't replaced in text: a 1-character one would mask every match (as spec 193). */
export const MIN_SECRET = 4;

const SECRET_HEADERS: ReadonlySet<string> = new Set(["x-api-key", "authorization", "proxy-authorization", "cookie", "set-cookie"]);
const SECRET_QUERY_PARTS = ["key", "token", "secret", "auth", "password", "sig", "credential"];

/** x-api-key, authorization, proxy-authorization, cookies, and any name holding key, token or secret. */
export function secretHeader(name: string): boolean {
  const n = name.toLowerCase();
  return SECRET_HEADERS.has(n) || ["key", "token", "secret"].some(p => n.includes(p));
}

/** As URLEncoder.encode in UTF-8. */
const urlEncoded = (s: string): string => encodeURIComponent(s.replace(/\p{Surrogate}/gu, "?"))
  .replace(/[!'()~]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase()).replaceAll("%20", "+");

/** Each secret as it is, JSON-escaped and URL-encoded; longest first, so a longer form is replaced before a shorter one inside it. */
function variants(secrets: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const s of secrets) {
    if (s.length < MIN_SECRET) continue;
    const j = write(s).slice(1, -1);
    for (const f of [s, strip(s), j, j.replaceAll("/", "\\/"), urlEncoded(s)]) if (f.length >= MIN_SECRET) forms.add(f);
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

/** Every secret of at least MIN_SECRET characters replaced, in each of its forms. */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const v of variants(secrets)) out = out.replaceAll(v, () => REDACTED);
  return out;
}

/** The URL with its user part and secret-looking query values redacted, and secret values replaced. */
export function redactUrl(url: string, secrets: readonly string[]): string {
  let s = url;
  const user = /^[^:/?#]+:\/\/([^/?#]*)@/.exec(url)?.[1], q = /^[^?#]*\?([^#]*)/.exec(url)?.[1];
  if (user !== undefined) s = s.replaceAll(user + "@", () => REDACTED + "@");
  if (q !== undefined) {
    let b = "";
    for (const part of q.split("&")) {
      const eq = part.indexOf("="), name = part.slice(0, Math.max(0, eq)).toLowerCase();
      if (b !== "") b += "&";
      b += eq >= 0 && SECRET_QUERY_PARTS.some(p => name.includes(p)) ? part.slice(0, eq + 1) + REDACTED : part;
    }
    s = s.replaceAll("?" + q, () => "?" + b);
  }
  return redact(s, secrets);
}

/** Header values by lower-case name, in order; secret ones are redacted, the rest have secret values replaced. */
export function redactHeaders(headers: Iterable<readonly [string, string]>, secrets: readonly string[]): Map<string, string> {
  const all = new Map<string, string>();
  for (const [k, v] of headers) {
    const n = k.toLowerCase(), had = all.get(n);
    all.set(n, had === undefined ? v : `${had}, ${v}`);
  }
  return new Map([...all].sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, secretHeader(k) ? REDACTED : redact(v, secrets)]));
}

/** `text` without a tail that is the start of a secret. */
export function dropSecretPrefix(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const v of variants(secrets))
    for (let k = Math.min(v.length - 1, out.length); k > 0; k--)
      if (out.endsWith(v.slice(0, k))) { out = out.slice(0, -k); break; }
  return out;
}

/** One string in a stream: a JSON string value of a `data:` line, or a data line that isn't JSON (no root). */
interface Piece {
  readonly line: number;
  readonly root: Exact | undefined;
  readonly holder: Map<string, Exact> | Exact[] | undefined;
  readonly key: string | number;
  value: string;
  changed: boolean;
}
type Groups = Map<string, Piece[]>;
/** How many lines or pieces are handled between two pauses. */
const STEP = 256;

/**
 * Review F1 of #338: a key the model repeats comes split across stream events. Each `data:` line's JSON string values are joined,
 * in order, with the values at the same place in the other events (the JSON path, an object in a list or the event itself taken
 * by its `index` field when it has one: Anthropic's content blocks, OpenAI's choices and tool calls); data lines that aren't
 * JSON are joined with each other. A secret found in a joined text is cut out of every piece it spans, [redacted] going where it
 * starts; a joined text that ends in the first 4 or more characters of a secret loses them too. Other lines stay byte for byte.
 */
export function* redactStream(text: string, secrets: readonly string[]): Generator<void, string> {
  const forms = variants(secrets);
  if (forms.length === 0 || !text.includes("data:")) return text;
  const lines = text.split("\n"), groups: Groups = new Map();
  for (const [i, l] of lines.entries()) {
    if (i % STEP === 0) yield;
    if (!l.startsWith("data:")) continue;
    let payload = l.slice(5, l.endsWith("\r") ? -1 : undefined);
    if (payload.startsWith(" ")) payload = payload.slice(1);
    let root: Exact | undefined;
    if (/^[{[]/.test(payload)) try { root = parseExact(payload); } catch { /* joined as it is */ }
    if (root === undefined) add(groups, "raw", { line: i, root, holder: undefined, key: "", value: payload, changed: false });
    else walk(i, root, root, index(root), groups);
  }
  for (const g of groups.values()) yield* cutSecrets(g, forms);
  const changed = new Map<number, Piece>();
  for (const g of groups.values())
    for (const p of g) {
      if (!p.changed) continue;
      if (p.holder instanceof Map) p.holder.set(p.key as string, p.value);
      else if (p.holder) p.holder[p.key as number] = p.value;
      changed.set(p.line, p);
    }
  let n = 0;
  for (const [i, p] of changed) {
    if (n++ % STEP === 0) yield;
    lines[i] = `data: ${p.root === undefined ? p.value : write(p.root)}${lines[i]!.endsWith("\r") ? "\r" : ""}`;
  }
  return changed.size === 0 ? text : lines.join("\n");
}
function add(groups: Groups, place: string, p: Piece): void {
  const g = groups.get(place);
  if (g) g.push(p); else groups.set(place, [p]);
}
/** An object's whole-number `index` field, by which it is known instead of by its place in a list. */
function index(n: Exact): string {
  const i = n instanceof Map ? n.get("index") : undefined;
  return i instanceof Num && i.integral ? "#" + BigInt.asIntN(64, BigInt(i.text)) : "";
}
function walk(line: number, root: Exact, n: Exact, path: string, groups: Groups): void {
  const list = Array.isArray(n);
  if (!list && !(n instanceof Map)) return;
  for (const [key, c] of n.entries() as Iterable<[string | number, Exact]>) {
    if (typeof c === "string") { add(groups, `${path}/${key}`, { line, root, holder: n, key, value: c, changed: false }); continue; }
    const at = index(c);
    walk(line, root, c, list && at !== "" ? `${path}/${at}` : `${path}/${key}${at}`, groups);
  }
}

/** Cuts each secret out of the pieces of one joined text. */
function* cutSecrets(pieces: readonly Piece[], forms: readonly string[]): Generator<void, void> {
  const joined = pieces.map(p => p.value).join(""), spans: [from: number, to: number][] = [];
  for (const f of forms) {
    for (let at = joined.indexOf(f); at >= 0; at = joined.indexOf(f, at + 1)) spans.push([at, at + f.length]);
    for (let k = Math.min(f.length - 1, joined.length); k >= MIN_SECRET; k--)
      if (joined.endsWith(f.slice(0, k))) { spans.push([joined.length - k, joined.length]); break; }
  }
  if (spans.length === 0) return;
  yield;
  const merged: [number, number][] = [];
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  // Each piece's characters, kept or cut; [redacted] where a span starts. The spans are sorted and apart, and the pieces come in
  // order, so one cursor walks both (review R1 of #338: linear, not per character per span).
  let start = 0, cursor = 0;
  for (const [n, p] of pieces.entries()) {
    if (n % STEP === 0) yield;
    const end = start + p.value.length;
    let out = "", i = start;
    while (i < end) {
      while (cursor < merged.length && merged[cursor]![1] <= i) cursor++;
      const span = merged[cursor];
      if (span === undefined || span[0] >= end) { out += joined.slice(i, end); break; }
      if (i < span[0]) { out += joined.slice(i, span[0]); i = span[0]; }
      if (i === span[0]) out += REDACTED;
      i = Math.min(span[1], end);
    }
    if (out !== p.value) { p.value = out; p.changed = true; }
    start = end;
  }
}
