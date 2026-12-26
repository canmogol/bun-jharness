// This run's events as one feed for the browser, the stream of `--output stream-json` (D-082): what the session's log holds from this run's session.started on,
// then each live event, a stream's pieces too, each once.
import type { Session } from "../agent/session.ts";
import { toJson, type Event } from "../events/bus.ts";
import { write } from "../events/json.ts";
import { asText } from "../net/jsonfields.ts";
import { EventFeed } from "../web/eventfeed.ts";
import { eachEvent } from "./logevents.ts";

/**
 * Gives `sink` each JSON line, in order; it has caught up when this ends. Events that come while the log is read wait until then, and those that the log had
 * already are dropped, by their ids. Spec 169: which ones they were is then forgotten, so that nothing grows with the session.
 */
export async function follow(s: Session, sink: (line: string) => void): Promise<{ readonly remembered: number }> {
  let held: Event[] | null = [], logged = new Map<string, string>();
  const live = (e: Event): void => { if (held !== null) held.push(e); else sink(write(toJson(e))); };
  s.bus.subscribe(live);
  await eachEvent(s.logPath, (e, line) => {
    if (e["type"] === "session.started") logged = new Map();
    logged.set(asText(e["id"]), line);
  });
  for (const line of logged.values()) sink(line);
  const early = held.filter(e => !logged.has(e.id));
  held = null;
  logged.clear();
  for (const e of early) live(e);
  return { get remembered() { return logged.size; } };
}
export async function feedOf(s: Session): Promise<EventFeed> {
  const feed = new EventFeed();
  await follow(s, line => feed.add(line));
  return feed;
}
