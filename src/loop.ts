// One turn with recorded replies: ask, run the first js block, send the result back, until a reply has no block.
import { readFileSync } from "node:fs";
import type { Api } from "./api.ts";
import type { Engine, Result } from "./engine.ts";
import type { Events, Fields } from "./events.ts";
import apiText from "./prompt/api.txt" with { type: "text" };
import promptText from "./prompt/system-prompt.md" with { type: "text" };

const WINDOW = 32768, COMPACT_AT = 26214, MAX_STEPS = 100, RESULT_CHARS = 30000;

interface Recorded { reply?: string; error?: string; inputTokens?: number; outputTokens?: number }
interface Message { role: "user" | "assistant"; content: string }
export interface TurnResult { reply: string; stop: string; error: string; steps: number }

export function loadReplay(file: string): Recorded[] {
  return readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => {
    const r = JSON.parse(l) as Recorded;
    if (typeof r.reply !== "string" && typeof r.error !== "string") throw new Error(file + ': each line needs "reply" or "error"');
    return r;
  });
}

const chars = (s: string): number => { let n = s.length; for (let i = 0; i < s.length; i++) if ((s.charCodeAt(i) & 0xfc00) === 0xd800) n--; return n; };
const estimate = (s: string): number => Math.trunc(chars(s) / 3.5);

export class Loop {
  readonly #bus: Events;
  readonly #engine: Engine;
  readonly #api: Api;
  readonly #replay: Recorded[];
  readonly #system = promptText.replace("{{API}}", () => apiText);
  #next = 0;
  #talk: Message[] = [];
  #known = 0; // the last reply's token counts, and how long the conversation was then
  #size = 0;
  #in = 0;
  #out = 0;
  #interrupted = false;

  constructor(bus: Events, engine: Engine, api: Api, replay: Recorded[]) {
    this.#bus = bus;
    this.#engine = engine;
    this.#api = api;
    this.#replay = replay;
  }

  interrupt(): void {
    this.#interrupted = true;
    this.#engine.cancel();
  }

  usage(): Fields {
    return { requests: this.#next, inputTokens: this.#in, outputTokens: this.#out, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedRequests: this.#next };
  }

  #now(): number {
    const since = this.#known ? this.#talk.slice(this.#size) : this.#talk;
    return (this.#known || estimate(this.#system)) + since.reduce((n, m) => n + estimate(m.content), 0);
  }

  #ask(messages: number): Recorded & { reply: string } {
    this.#bus.publish("model.request", { provider: "replay", model: "replay", messages });
    const r = this.#replay[this.#next];
    if (!r) throw new Error("the recording has no more replies");
    this.#next++;
    if (r.error !== undefined || r.reply === undefined) {
      this.#bus.publish("model.error", { error: r.error });
      throw new Error(r.error);
    }
    const inputTokens = r.inputTokens ?? 0, outputTokens = r.outputTokens ?? 0;
    this.#in += inputTokens;
    this.#out += outputTokens;
    this.#bus.publish("model.completed", { provider: "replay", model: "replay", stopReason: "replay", inputTokens, outputTokens, text: r.reply });
    return { ...r, reply: r.reply };
  }

  /** Puts a summary, the next reply, in place of the older conversation, as AgentLoop.compact does within a first turn. */
  #compact(): boolean {
    const tokensBefore = this.#now(), messagesBefore = this.#talk.length;
    let summary = "";
    try { summary = this.#ask(1).reply.trim(); } catch { /* below */ }
    if (!summary) {
      this.#bus.publish("context.compact_failed", { by: "auto", error: "no summary" });
      return false;
    }
    let prompt = this.#talk[0]?.content ?? "";
    if (messagesBefore > 1) prompt += "\n\n(Your earlier steps in this turn are in the summary above; continue from there.)";
    this.#talk = [
      { role: "user", content: "Summary of the conversation so far (earlier messages were compacted to free context):\n\n" + summary },
      { role: "assistant", content: "Understood. I'll continue from this summary." }, { role: "user", content: prompt }];
    this.#known = 0;
    this.#bus.publish("context.compacted", { by: "auto", tokensBefore, tokensAfter: this.#now(), reason: "window", messagesBefore, messagesAfter: this.#talk.length, summaryChars: chars(summary), summary });
    return true;
  }

  async turn(prompt: string): Promise<TurnResult> {
    this.#bus.turn++;
    this.#bus.publish("turn.started", { prompt });
    this.#talk.push({ role: "user", content: prompt });
    let last = "", steps = 0, retry = 0;
    const end = (stop: string, error = ""): TurnResult => {
      this.#bus.publish("turn.completed", { steps, stopReason: stop, contextTokens: this.#now(), contextWindow: WINDOW, ...(error ? { error } : {}) });
      return { reply: last, stop, error, steps };
    };
    for (;;) {
      if (this.#interrupted) return end("interrupted");
      if (this.#now() >= Math.max(COMPACT_AT, retry) && (!this.#compact() || this.#now() >= COMPACT_AT)) retry = this.#now() + WINDOW / 10;
      let r: Recorded & { reply: string };
      try { r = this.#ask(this.#talk.length); } catch (e) { return end("error", (e as Error).message); }
      last = r.reply;
      this.#talk.push({ role: "assistant", content: last });
      if (r.inputTokens) {
        this.#known = r.inputTokens + (r.outputTokens ?? 0);
        this.#size = this.#talk.length;
      }
      const found = findJs(last);
      if (!found) return end("done");
      if (steps >= MAX_STEPS) return end("max_steps", `the turn reached agent.maxSteps (${MAX_STEPS})`);
      steps++;
      this.#bus.publish("loop.code", { step: steps, lines: found.code.split("\n").length, ...(found.more ? { ignoredBlocks: found.more } : {}) });
      this.#bus.publish("sandbox.run_started", { profile: "main" });
      const x = await this.#engine.run(found.code, this.#api.call);
      const failed = x.status === "ok" ? {} : { error: x.error, line: x.line };
      if (x.status === "limit") this.#bus.publish("sandbox.limit_exceeded", { limit: x.limit, message: x.error });
      this.#bus.publish("sandbox.run_completed", { status: x.status, durationMs: Math.trunc(x.ms), ...failed });
      this.#bus.publish("loop.result", { step: steps, status: x.status, ...(x.limit ? { limit: x.limit } : {}), ...failed });
      let content = "Result of your code:\n" + capped(forModel(x));
      if (found.more) content += `\n\nNote: your reply had ${found.more} more js block(s) after the first; they did not run. Send the next one in your next reply.`;
      this.#talk.push({ role: "user", content });
    }
  }
}

export function forModel(r: Result): string {
  const printed = r.output ? "Console output:\n" + r.output.replace(/\n$/, "") + "\n" : "";
  if (r.status === "ok") return printed + "Result: " + (r.value ?? "undefined");
  let s = printed + "Error" + (r.line > 0 ? " at line " + r.line : "") + ": " + r.error;
  if (r.limit && !s.includes(r.limit)) s += `\n(stopped by the ${r.limit} limit)`;
  return s;
}

/** Keeps the last RESULT_CHARS characters. */
function capped(s: string): string {
  if (s.length <= RESULT_CHARS) return s;
  const r = Array.from(s);
  return r.length <= RESULT_CHARS ? s : `[${r.length - RESULT_CHARS} characters cut]\n` + r.slice(-RESULT_CHARS).join("");
}

const closes = (line: string, mark: string): boolean => {
  const m = /^[ \t]{0,3}(`+|~+)[ \t\r]*$/.exec(line);
  return m !== null && m[1]!.startsWith(mark);
};

/** JsBlocks.find: the first js block of a reply, and how many more it has. */
export function findJs(reply: string): { code: string; more: number } | null {
  const lines = reply.split("\n");
  let code: string | null = null, more = 0;
  for (let i = 0; i < lines.length; i++) {
    const open = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)/.exec(lines[i]!);
    if (!open) continue;
    const mark = open[1]!, info = open[2]!.toLowerCase();
    let end = i + 1;
    while (end < lines.length && !closes(lines[end]!, mark)) end++;
    if (info === "js" || info === "javascript") {
      if (code === null) code = lines.slice(i + 1, end).join("\n");
      else more++;
    }
    i = end;
  }
  return code === null ? null : { code, more };
}
