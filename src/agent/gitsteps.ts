// Spec 234: what the git calls of the running turns left on disk, from the `git` object of their api.call events: a call that the user stops gives its agent
// no result, and a file that git changed has no file.changed. One for a session; what a foreground subagent's calls left counts for the main agent too,
// inside whose step it works. One that hasn't ended when its run does is told as such, by the `git` object of the run's end; what it left is told once it has.
import type { Event } from "../events/bus.ts";
import { isObject, type Fields } from "../events/json.ts";
import { asBool, asText, items } from "../net/jsonfields.ts";

interface Call {
  readonly agent: string;
  readonly op: string;
  readonly stopped: boolean;
  /** For a stopped call, whether its git goes on all the same. */
  readonly running: boolean;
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
  agent, op: asText(g["op"]), stopped: asBool(g["stopped"]), running: asBool(g["running"]), files: asBool(g["files"]), left: asText(g["left"]), leftForAgent: asText(g["leftForAgent"]),
  restored: items(g["restored"]).map(f => asText(f)),
});
/** git switch, or for another agent's call sub-1's git switch. */
const name = (c: Call, reader: string): string => `${c.agent === reader ? "" : c.agent + "'s "}git ${c.op}`;
const unique = (names: readonly string[]): string => [...new Set(names)].sort().join(" and ");

export class GitSteps {
  readonly #turns = new Map<string, Call[]>();
  readonly #steps = new Map<string, Call[]>();
  readonly #foreground = new Set<string>();
  /** An agent whose git went on when its run ended, to those who were told so. */
  readonly #goingOn = new Map<string, readonly string[]>();
  /** What each agent is still to be told of such calls. */
  readonly #late = new Map<string, string[]>();
  /** Gets what the user is told of one that has ended. */
  onLate: (said: string) => void = () => {};
  constructor(private readonly main: string) {}

  readonly onEvent = ({ type, agent, body: b }: Event): void => {
    switch (type) {
      case "turn.started": this.#turns.delete(agent); this.#steps.delete(agent); break;
      case "loop.code": this.#steps.delete(agent); break;
      case "subagent.started": case "subagent.continued": if (!asBool(b["background"])) this.#foreground.add(agent); break;
      case "subagent.completed": this.#foreground.delete(agent); break;
      case "api.call": case "sandbox.run_completed": {
        const g = b["git"];
        if (!isObject(g)) break;
        const c = call(agent, g);
        // Nothing of a step or turn that runs now.
        if (asBool(b["late"])) { this.#ended(c); break; }
        const readers = this.#foreground.has(agent) ? [agent, this.main] : [agent];
        if (type === "sandbox.run_completed") this.#goingOn.set(agent, readers);
        for (const of of readers) for (const all of [this.#turns, this.#steps]) all.set(of, [...all.get(of) ?? [], c]);
      }
    }
  };
  /** A call whose run ended before it. */
  #ended(c: Call): void {
    const readers = this.#goingOn.get(c.agent) ?? [];
    this.#goingOn.delete(c.agent);
    const says = (reader: string, left: string): string => `${name(c, reader)}, which was told to stop earlier, `
      + (c.running ? left : `has ended now${left === "" ? "." : ": " + left}`);
    for (const r of readers) this.#late.set(r, [...this.#late.get(r) ?? [], `[${says(r, c.leftForAgent)}]`]);
    if (readers.length > 0) this.onLate(says(this.main, c.left));
  }
  /** What the agent hasn't been told yet of calls that ended after their turn; each is told once. */
  late(agent: string): string {
    const said = this.#late.get(agent) ?? [];
    this.#late.delete(agent);
    return said.join("\n");
  }
  /** The calls of the agent's turn, the running one or the last. */
  ofTurn(agent: string): readonly Call[] { return this.#turns.get(agent) ?? []; }
  /** What the agent is told of the calls in the step that the user stopped: a sentence for each, after a space. */
  ofStoppedStep(agent: string): string {
    const calls = this.#steps.get(agent) ?? [], ended = unique(calls.filter(c => !c.stopped).map(c => (c.agent === agent ? "its " : "") + name(c, agent)));
    return (ended === "" ? "" : ` Before that ${ended} had ended.`) + this.stoppedOf(agent, agent).map(s => " " + s).join("");
  }
  /** A sentence for each call that was stopped in the agent's last step, for the agent `reader`. */
  stoppedOf(agent: string, reader: string): string[] {
    return (this.#steps.get(agent) ?? []).filter(c => c.stopped)
      .map(c => name(c, reader) + (c.running ? " " + c.leftForAgent : ` was stopped${c.leftForAgent === "" ? "." : ": " + c.leftForAgent}`));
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
  const stopped = calls.filter(c => c.stopped && c.left !== "").map(c =>
    (c.running ? name(c, agent) + " " : c.agent === agent ? "" : name(c, agent) + " was stopped: ") + c.left);
  return [...ended === "" ? [] : [`${ended} may have changed files${changed ? " too" : ""}, which /undo doesn't revert.`], ...stopped].join(" ");
}
