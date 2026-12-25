// The part of jharness-events' EventBus that the permission engine needs: the envelope and the order. Not ported here: the
// check of each type's fields, event levels, and events from scripts and plugins.
import type { Fields } from "./operation.ts";

/** Who an event is about: the agent name and the turn number. */
export interface Origin { readonly agent: string; readonly turn: number }
export interface Event extends Origin { readonly id: string; readonly ts: Date; readonly session: string; readonly type: string; readonly body: Fields }

export class EventBus {
  readonly #subscribers: ((e: Event) => void)[] = [];
  #sequence = 0;
  constructor(readonly session: string) {}

  subscribe(s: (e: Event) => void): void { this.#subscribers.push(s); }
  publish({ agent, turn }: Origin, type: string, body: Fields): Event {
    const ts = new Date(), id = ts.getTime().toString(16).padStart(12, "0") + (this.#sequence++ & 0xffff).toString(16).padStart(4, "0");
    const e = { id, ts, session: this.session, agent, turn, type, body: structuredClone(body) };
    for (const s of this.#subscribers) s(e);
    return e;
  }
}
