// Spec 234: what the git calls of the running turns left on disk, from the `git` object of their api.call events: a call that the user stops gives its agent
// no result, and a file that git changed has no file.changed. One for a session; what a foreground subagent's calls left counts for the main agent too,
// inside whose step it works.
import type { Event } from "../events/bus.ts";
import { isObject, type Fields } from "../events/json.ts";
import { asBool, asText, items } from "../net/jsonfields.ts";

interface Call {
  readonly agent: string;
  readonly op: string;
  readonly stopped: boolean;
  /** Whether it may have changed files that /undo can't bring back. */
  readonly files: boolean;
  /** For a stopped call, what there is to say of it for the user; may be empty. */
  readonly left: string;
  /** The same for the agent. */
  readonly leftForAgent: string;
  /** Files it restored, which /undo can bring back. */
  readonly restored: readonly string[];
}
const call = (agent: string, g: Fields): Call => ({
  agent, op: asText(g["op"]), stopped: asBool(g["stopped"]), files: asBool(g["files"]), left: asText(g["left"]), leftForAgent: asText(g["leftForAgent"]),
  restored: items(g["restored"]).map(f => asText(f)),
});
/** git switch, or for another agent's call sub-1's git switch. */
const name = (c: Call, reader: string): string => `${c.agent === reader ? "" : c.agent + "'s "}git ${c.op}`;
const unique = (names: readonly string[]): string => [...new Set(names)].sort().join(" and ");

export class GitSteps {
  readonly #turns = new Map<string, Call[]>();
  readonly #steps = new Map<string, Call[]>();
  readonly #foreground = new Set<string>();
  constructor(private readonly main: string) {}

  readonly onEvent = ({ type, agent, body: b }: Event): void => {
    switch (type) {
      case "turn.started": this.#turns.delete(agent); this.#steps.delete(agent); break;
      case "loop.code": this.#steps.delete(agent); break;
      case "subagent.started": case "subagent.continued": if (!asBool(b["background"])) this.#foreground.add(agent); break;
      case "subagent.completed": this.#foreground.delete(agent); break;
      case "api.call": {
        const g = b["git"];
        if (!isObject(g)) break;
        for (const of of this.#foreground.has(agent) ? [agent, this.main] : [agent]) for (const all of [this.#turns, this.#steps])
          all.set(of, [...all.get(of) ?? [], call(agent, g)]);
      }
    }
  };
  /** The calls of the agent's turn, the running one or the last. */
  ofTurn(agent: string): readonly Call[] { return this.#turns.get(agent) ?? []; }
  /** What the agent is told of the calls in the step that the user stopped: a sentence for each, after a space. */
  ofStoppedStep(agent: string): string {
    const calls = this.#steps.get(agent) ?? [], ended = unique(calls.filter(c => !c.stopped).map(c => (c.agent === agent ? "its " : "") + name(c, agent)));
    return (ended === "" ? "" : ` Before that ${ended} had ended.`)
      + calls.filter(c => c.stopped).map(c => ` ${name(c, agent)} was stopped${c.leftForAgent === "" ? "." : ": " + c.leftForAgent}`).join("");
  }
}
/**
 * What the user is told of a turn's calls, after the line on its file changes.
 *
 * @param changed whether that line names any
 */
export function forUser(calls: readonly Call[], agent: string, changed: boolean): string {
  const ended = unique(calls.filter(c => !c.stopped && c.files).map(c => (c.agent === agent ? "The agent's " : "") + name(c, agent)))
    .replaceAll(" and The agent's", " and the agent's");
  const stopped = calls.filter(c => c.stopped && c.left !== "").map(c => (c.agent === agent ? "" : name(c, agent) + " was stopped: ") + c.left);
  return [...ended === "" ? [] : [`${ended} may have changed files${changed ? " too" : ""}, which /undo doesn't revert.`], ...stopped].join(" ");
}
