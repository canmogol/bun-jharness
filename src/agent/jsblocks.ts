// Finds the code to run in a model reply: the first fenced block whose info string is js or javascript, with three or more backticks or tildes. Other blocks
// (json, ts, unlabelled) are ignored. `find` also counts the later js blocks, which don't run.
//
// The original's patterns are walked by hand, from fence to fence: a line starts and ends where Java's do, and the time is linear in the reply.
import { LINE_ENDS } from "./javatext.ts";

/** The code to run and how many later js blocks the reply had. */
export interface Found { readonly code: string; readonly ignored: number }

const isLineEnd = (c: string | undefined): boolean => c === "\n" || c === "\r" || c === "\u0085" || c === "\u2028" || c === "\u2029";
const isBlank = (c: string | undefined): boolean => c === " " || c === "\t";
/** Where the line of the fence at `at` starts, when at most three blanks are before it and it starts at `from` or later; else -1. */
function lineStart(text: string, at: number, from: number): number {
  let s = at;
  while (s > from && at - s < 3 && isBlank(text[s - 1])) s--;
  return s === 0 || isLineEnd(text[s - 1]) ? s : -1;
}
interface Opening { readonly start: number; readonly fence: string; readonly info: string; readonly end: number }
/** The next line at or after `from` that opens a block, up to where Java's $ holds. */
function opening(text: string, from: number): Opening | null {
  const run = /`{3,}|~{3,}/g, info = /[ \t]*([^ \t\n\x0b\f\r`]*)/y;
  run.lastIndex = from;
  for (let m = run.exec(text); m; m = run.exec(text)) {
    const start = lineStart(text, m.index, from);
    if (start < 0) continue;
    info.lastIndex = run.lastIndex;
    const lf = text.indexOf("\n", run.lastIndex), end = lf < 0 ? text.length : text[lf - 1] === "\r" ? lf - 1 : lf;
    return { start, fence: m[0], info: info.exec(text)![1]!, end };
  }
  return null;
}
/** The line at or after `from` that closes the block of `fence`. */
function closing(text: string, fence: string, from: number): { start: number; end: number } | null {
  const run = new RegExp(`${fence[0]}{${fence.length},}`, "g");
  run.lastIndex = from;
  for (let m = run.exec(text); m; m = run.exec(text)) {
    const start = lineStart(text, m.index, from);
    if (start < 0) continue;
    let end = run.lastIndex;
    while (isBlank(text[end])) end++;
    if (end === text.length || isLineEnd(text[end])) return { start, end };
  }
  return null;
}
interface Block { readonly start: number; readonly info: string; /** Null when the reply ends in the fence's own line. */ readonly body: string | null; readonly end: number }
/** The fenced blocks in order; one that isn't closed runs to the end of the reply (the stream may have stopped at max tokens). */
function* blocks(text: string): Generator<Block> {
  for (let from = 0; from < text.length;) {
    const o = opening(text, from);
    if (o === null) return;
    if (o.end === text.length) return yield { start: o.start, info: o.info, body: null, end: text.length };
    const c = closing(text, o.fence, o.end + 1);
    yield { start: o.start, info: o.info, body: text.slice(o.end + 1, c?.start), end: from = c?.end ?? text.length };
  }
}

export function find(reply: string | null): Found | null {
  let code: string | null = null, ignored = 0;
  for (const b of blocks(reply ?? "")) {
    if (b.body === null || !/^(js|javascript)$/i.test(b.info)) continue;
    if (code === null) code = b.body.endsWith("\n") ? b.body.slice(0, -1) : b.body;
    else ignored++;
  }
  return code === null ? null : { code, ignored };
}
export const first = (reply: string | null): string | null => find(reply)?.code ?? null;

const API_CALL = /\bapi\.\w+\(/;
/** Spec 083: a line that starts like code calling the api, such as `const r = api.readFile(...)`. Each blank belongs to one part only (spec 160). */
const ASSIGNS = /^[ \t]*(?:const|let|var)[ \t]+(?![ \t])[\w$[\]{}, ]+=/, CALLS = /^[ \t]*(?:(?:await[ \t]+)?api\.\w+\(|JSON\.parse\([ \t]*api\.\w+\()/;
const TO_LINE_END = new RegExp(`[^${LINE_ENDS}]*`, "y");
function isCode(line: string): boolean {
  const m = ASSIGNS.exec(line);
  if (m === null) return CALLS.test(line);
  TO_LINE_END.lastIndex = m[0].length;
  return API_CALL.test(TO_LINE_END.exec(line)![0]);
}
/**
 * Spec 083: why a reply with no js block looks like it meant to run code, or null when it doesn't. Two cases: a fenced block with another label or none that
 * calls the api, and lines outside any block that start like code calling the api. Prose that only names a call doesn't count.
 */
export function unrun(reply: string | null): string | null {
  if (reply === null || find(reply) !== null) return null;
  let outside = "", from = 0;
  for (const b of blocks(reply)) {
    outside += reply.slice(from, b.start);
    if (API_CALL.test(b.body ?? "")) return b.info === "" ? "a code block with no js label" : `a code block marked ${b.info}, not js`;
    from = b.end;
  }
  return (outside + reply.slice(from)).split("\n").some(isCode) ? "code outside a code block" : null;
}
