// Step C, terminal: a prompt that stays usable while output streams above it into the terminal's own scrollback. Written
// here, without a library: Bun brings raw mode and the width of wide characters. Enter sends, Alt+Enter is a new line, Esc
// stops the stream, Ctrl+C twice quits. The commands "parse" and "parse apart" parse 5 MB of JSON over and over while you
// type, in this thread or in another.
import { writeSync } from "node:fs";

const { stdin, stdout } = process;
const say = (s: string): void => { const b = Buffer.from(s); for (let at = 0; at < b.length; ) { try { at += writeSync(1, b, at); } catch (e) { if ((e as { code?: string }).code !== "EAGAIN") throw e; } } };
/** Drops control characters, so a model's text can't move the cursor or clear the screen. */
const safe = (s: string): string => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
const HEIGHT = 3;

let text: string[] = [], at = 0, part = "", status = "", run = 0, lines = 0, streaming = false, quitting = false;
let above = 0; // rows between the top of the prompt's area and the cursor
let queued: string[] = [], pending = false;

/** The prompt's text as rows of the terminal's width, and where the cursor is in them. */
function layout(width: number): { rows: string[]; row: number; col: number } {
  const rows = [""];
  let used = 2, row = 0, col = 2;
  for (let i = 0; i <= text.length; i++) {
    if (i === at) { row = rows.length - 1; col = used; }
    const c = text[i];
    if (c === undefined) break;
    const w = c === "\n" ? 0 : Bun.stringWidth(c);
    if (c === "\n" || used + w > width - 1) { rows.push(""); used = 2; }
    if (c !== "\n") { rows[rows.length - 1] += c; used += w; }
  }
  return { rows, row, col };
}

/** Writes what has finished above the prompt and draws the prompt again, in one write that the terminal shows at once. */
function draw(): void {
  pending = false;
  const width = stdout.columns || 80, l = layout(width);
  const from = Math.max(0, Math.min(l.row - HEIGHT + 1, l.rows.length - HEIGHT)), shown = l.rows.slice(from, from + HEIGHT);
  while (shown.length < HEIGHT) shown.push("");
  let tail = part;
  while (Bun.stringWidth(tail) > width - 1) tail = tail.slice(Math.max(1, tail.length - width + 1));
  const area = [tail, ...shown.map((s) => "│ " + s), `[${streaming ? "streaming, Esc stops" : "idle"} · ${status}]`.slice(0, width - 1)];
  const up = above ? `\x1b[${above}A` : "";
  const row = 1 + l.row - from;
  say("\x1b[?2026h" + up + "\r\x1b[J" + queued.map((s) => s + "\r\n").join("") + area.join("\r\n") + `\x1b[${area.length - 1 - row}A\r\x1b[${l.col}C` + "\x1b[?2026l");
  above = row;
  queued = [];
}
const soon = (): void => { if (!pending) { pending = true; setTimeout(draw, 8); } };
const print = (s: string): void => { queued.push(...s.split("\n")); soon(); };

async function stream(id: number): Promise<void> {
  for (let i = 1; i <= 400; i++) {
    for (const w of [`line ${String(i).padStart(3, "0")} `, "of the answer ", "with \x1b[31mescape\x1b[2J ", "and wide 漢字 text", "\n"]) {
      await Bun.sleep(5);
      if (run !== id || !streaming) return;
      part += safe(w);
      const done = part.split("\n");
      part = done.pop()!;
      lines += done.length;
      if (done.length) queued.push(...done);
      soon();
    }
  }
  stop("done");
}
function stop(why: string): void {
  if (!streaming) return;
  streaming = false;
  print(part + `\n[${why} after ${lines} lines]`);
  part = "";
}

const json = (): string => { const row = JSON.stringify({ id: 4711, name: 'Widget "large"', tags: ["a", "b", "c"], price: 12.5, stock: { berlin: 3, paris: 0 }, ok: true }); return "[" + Array(Math.ceil(5e6 / row.length)).fill(row).join(",") + "]"; };
function parseLoop(apart: boolean): void {
  let n = 0;
  if (apart) {
    const w = new Worker(URL.createObjectURL(new Blob([`self.onmessage = (e) => { const t = JSON.parse(e.data); postMessage(t.length); };`])));
    const s = json();
    w.onmessage = () => { status = `parsed ${++n} times apart`; soon(); setTimeout(() => w.postMessage(s), 50); };
    w.postMessage(s);
  } else {
    const s = json();
    const again = (): void => { JSON.parse(s); status = `parsed ${++n} times here`; soon(); setTimeout(again, 50); };
    again();
  }
}

function send(): void {
  const s = text.join("").trim();
  if (!s) return;
  text = []; at = 0;
  const n = Array.from(s).length;
  print(`> ${JSON.stringify(Array.from(s).slice(0, 60).join("") + (n > 60 ? "…" : ""))} (${n} characters)`);
  if (s === "parse" || s === "parse apart") { parseLoop(s === "parse apart"); return; }
  if (!streaming) { streaming = true; lines = 0; void stream(++run); }
}
function insert(s: string): void { const l = Array.from(s); text.splice(at, 0, ...l); at += l.length; }
function quit(): void {
  streaming = false;
  draw();
  say(`\x1b[${HEIGHT + 1 - above}B\r\n\x1b[?2004l`);
  stdin.setRawMode(false);
  say("bye\r\n");
  process.exit(0);
}
function key(k: string): void {
  if (k !== "\x03") quitting = false;
  if (k === "\r") send();
  else if (k === "\x1b\r" || k === "\n") insert("\n");
  else if (k === "\x1b" || k === "\x03") {
    if (streaming) stop("interrupted");
    else if (k === "\x03") { if (quitting) quit(); quitting = true; status = "Ctrl+C again to quit"; }
  } else if (k === "\x7f" || k === "\b") { if (at) text.splice(--at, 1); }
  else if (k === "\x1b[D") at = Math.max(0, at - 1);
  else if (k === "\x1b[C") at = Math.min(text.length, at + 1);
  else if (k === "\x01" || k === "\x1b[H") at = 0;
  else if (k === "\x05" || k === "\x1b[F") at = text.length;
  else if (!k.startsWith("\x1b") && k >= " ") insert(k);
}

// Input in whatever pieces it comes: keys, escape sequences and pastes may be cut anywhere.
const utf8 = new TextDecoder();
let rest = "", lone: ReturnType<typeof setTimeout> | undefined;
function input(end: boolean): void {
  while (rest) {
    if (rest.startsWith("\x1b[200~")) {
      const e = rest.indexOf("\x1b[201~");
      if (e < 0) break;
      insert(safe(rest.slice(6, e).replace(/\r\n?/g, "\n")));
      rest = rest.slice(e + 6);
      continue;
    }
    if (rest[0] === "\x1b" && !end && (rest.length === 1 || /^\x1b\[[\d;]*$/.test(rest))) { lone = setTimeout(() => { input(true); soon(); }, 30); break; }
    const k = /^\x1b\[[\d;]*[A-Za-z~]|^\x1b\r|^[^]/u.exec(rest)![0];
    rest = rest.slice(k.length);
    key(k);
  }
}
stdin.setRawMode(true);
say("\x1b[?2004h");
stdin.on("data", (b: Buffer) => { clearTimeout(lone); rest += utf8.decode(b, { stream: true }); input(false); draw(); });
stdout.on("resize", () => { status = `width ${stdout.columns}`; say("\r\x1b[J"); draw(); });
status = `width ${stdout.columns}`;
draw();
