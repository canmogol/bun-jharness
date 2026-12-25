// The questions of an agent that nobody watches, a background subagent or a plugin (specs 033, 054, 099, 120; D-072): each waits until the user turns to it,
// answers it in the browser, or its time is over.
//
// The original woke the waiting thread, which then looked at what had happened. Here the first of them ends the wait in one step, so that a second answer
// always finds the question taken.
import { SYSTEM } from "../events/clock.ts";
import type { HostType } from "../events/eventtypes.ts";
import type { Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import { Cancel } from "../process/cancel.ts";
import type { Operation } from "../security/operation.ts";
import type { Answer, Prompter, Reply } from "../security/permissions.ts";

type Ending = { readonly outcome: "asked" | "stopped" | "timeout" } | { readonly outcome: "answered"; readonly answer: Answer };
export const NO_ONE: Reply = { answer: "unattended" };
const word = (a: Answer): string => a === "once" ? "yes" : a === "always" ? "always" : "no";

export class HeldQuestions {
  /** One question at a time: a call's own, and those of the connections that its processes make. */
  readonly #one = new Mutex();
  #waiting: { readonly op: Operation; readonly end: (e: Ending) => void } | null = null;
  /** From when the user is to be asked in the terminal until the answer. */
  #asking: PromiseWithResolvers<void> | null = null;
  /** How the last one ended, for an answer that comes late. */
  #last: Ending | null = null;

  /**
   * @param publish in the agent's name
   * @param attended whether the user talks to the agent now, so that its questions are asked at once
   * @param over whether the agent ended, so that none is asked any more
   */
  constructor(readonly agent: string, private readonly publish: (type: HostType, body: Fields) => void, private readonly attended: () => boolean,
    private readonly over: () => boolean) {}

  /** The question that waits now, or null. */
  get waiting(): Operation | null { return this.#waiting?.op ?? null; }

  /** Holds a question for at most `ms`, those before it included. It ends with the call it is made in. */
  hold(op: Operation, real: Prompter, ms: number): Promise<Reply> {
    const until = SYSTEM.now() + ms, signal = Cancel.current();
    return this.#one.run(async () => {
      if (!this.attended() || signal?.aborted || this.over()) {
        const e = await this.#wait(op, until, signal);
        this.publish("subagent.wait_ended", { outcome: e.outcome });
        if (e.outcome === "answered") return { answer: e.answer, by: "browser" };
        if (e.outcome !== "asked") return NO_ONE;
      }
      return this.#ask(op, real, signal);
    });
  }
  async #wait(op: Operation, until: number, signal: AbortSignal | undefined): Promise<Ending> {
    const ended = Promise.withResolvers<Ending>(), stop = (): void => this.stop();
    this.#waiting = { op, end: ended.resolve };
    this.#last = null;
    this.publish("subagent.waiting", { api: op.api, summary: op.summary });
    const cancel = SYSTEM.after(Math.max(0, until - SYSTEM.now()), () => { this.#end({ outcome: "timeout" }); });
    signal?.addEventListener("abort", stop);
    if (signal?.aborted || this.over()) stop();
    try { return await ended.promise; }
    finally {
      cancel();
      signal?.removeEventListener("abort", stop);
    }
  }
  /** Asks the user. When the call ends first, nobody waits for the answer, and one that still comes counts for nothing. */
  async #ask(op: Operation, real: Prompter, signal: AbortSignal | undefined): Promise<Reply> {
    const answered = this.#asking ??= Promise.withResolvers<void>(), gone = Promise.withResolvers<Reply>(), stop = (): void => gone.resolve(NO_ONE);
    signal?.addEventListener("abort", stop);
    try {
      const r = await Promise.race([real(op), gone.promise]);
      return signal?.aborted ? NO_ONE : r;
    } finally {
      signal?.removeEventListener("abort", stop);
      this.#asking = null;
      answered.resolve();
    }
  }
  /** Ends the wait; false when nothing waits. */
  #end(e: Ending): boolean {
    const w = this.#waiting;
    if (w === null) return false;
    this.#waiting = null;
    this.#last = e;
    if (e.outcome === "asked") this.#asking = Promise.withResolvers<void>();
    w.end(e);
    return true;
  }

  /** Refuses the question that waits: the agent ended. */
  stop(): void { this.#end({ outcome: "stopped" }); }
  /** Has the question that waits asked now; false when none does. */
  askNow(): boolean { return this.#end({ outcome: "asked" }); }
  /** /answer (spec 054): the same, and ends once it was answered. */
  async answer(): Promise<boolean> {
    if (!this.askNow()) return false;
    await this.#asking?.promise;
    return true;
  }
  /** The browser's answer (spec 099); null when it was taken, else why not. */
  answerWith(answer: Answer): string | null { return this.#end({ outcome: "answered", answer }) ? null : this.refusal(); }
  /** Why the browser's answer can't be taken now (spec 120), or null when it can. */
  refusal(): string | null {
    if (this.#waiting) return null;
    if (this.#asking) return `${this.agent}'s question is being asked in the terminal; answer it there.`;
    switch (this.#last?.outcome) {
      case "answered": return `Already answered in the browser: ${word(this.#last.answer)}.`;
      case "asked": return "Already answered in the terminal.";
      default: return this.agent + " isn't waiting for an answer.";
    }
  }
}
