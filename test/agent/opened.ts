// An agent for the tests of the loop: a home, a workspace, a model that plays given replies, and the events.
import { join } from "node:path";
import { AgentLoop, type TurnOptions } from "../../src/agent/agentloop.ts";
import { HookRunner } from "../../src/agent/hookrunner.ts";
import { build } from "../../src/agent/systemprompt.ts";
import { TurnCounter } from "../../src/agent/turncounter.ts";
import type { TurnResult } from "../../src/agent/turnstop.ts";
import { parse } from "../../src/config/settings.ts";
import type { Event, EventBus, Origin } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { agentEngine } from "../../src/host/hostapi.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import type { ModelProvider } from "../../src/llm/modelprovider.ts";
import { defaultGate, PermissionEngine, type PermissionGate, type Prompter } from "../../src/security/permissions.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { ENGINE } from "../support/engine.ts";
import { Fixture } from "../support/fixture.ts";

export const js = (code: string): string => "```js\n" + code + "\n```";
/** Runs each call of a list and gives what it ended in, one a line. */
export const tries = (...calls: string[]): string =>
  js(`const out = [];\nfor (const f of [${calls.map(c => `() => ${c}`).join(", ")}]) {\n  try { f(); out.push('ok'); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')`);
export type Claims = Parameters<ReplayProvider["claim"]>[0];
export interface Setup {
  readonly settings?: string;
  readonly replies?: readonly (string | Fields)[];
  readonly claims?: Claims;
  /** Another model than one that plays replies. */
  readonly provider?: (bus: EventBus, origin: () => Origin) => ModelProvider;
  readonly gate?: PermissionGate;
  readonly prompter?: Prompter;
  /** Writes what has to be there before the agent starts. */
  readonly before?: (f: Fixture) => void;
  readonly trusted?: boolean;
}
export interface Opened extends AsyncDisposable {
  readonly loop: AgentLoop;
  readonly bus: EventBus;
  readonly replay: ReplayProvider;
  readonly events: Event[];
  readonly root: string;
  readonly home: string;
  turn(prompt: string, o?: TurnOptions): Promise<TurnResult>;
  of(type: string): Fields[];
  /** The last message of the i-th request. */
  asked(i: number): string;
  close(): Promise<void>;
}
export async function open(o: Setup = {}): Promise<Opened> {
  const f = await Fixture.create(), settings = parse(o.settings ?? "{}", "test"), turns = new TurnCounter("main"), { bus } = f;
  o.before?.(f);
  const lines = (o.replies ?? []).map(r => typeof r === "string" ? { reply: r } : r), replay = new ReplayProvider(lines, bus, turns.origin, o.claims);
  const gate = o.gate ?? (o.prompter ? new PermissionEngine("ask", ProjectRules.load(f.home, f.root), o.prompter, bus, turns.origin)
    : defaultGate);
  const engine = agentEngine("main", settings.sandbox.main, bus, turns.origin, { program: ENGINE, cgroup: "none" });
  const checkpoints = f.checkpoints(), base = f.services(gate, { origin: turns.origin, checkpoints });
  const hooks = await HookRunner.load({ home: f.home, workspace: f.root, trusted: o.trusted ?? false }, turns, base,
    (agent, t) => agentEngine(agent, settings.sandbox.subagent, bus, t.origin, { program: ENGINE, cgroup: "none" }));
  const loop = new AgentLoop({ provider: o.provider?.(bus, turns.origin) ?? replay, engine, services: { ...base, hooks: hooks.any ? hooks : null }, turns,
    system: build("{}"), maxSteps: settings.agent.maxSteps, resultChars: settings.timeouts.outputChars, tracksStops: true });
  loop.checkpoints = checkpoints;
  loop.autoCompact = settings.agent.autoCompact;
  loop.compactAt = settings.agent.compactAt;
  if (hooks.any) loop.stopHook = hooks;
  const close = async (): Promise<void> => { loop.cancel(); hooks.close(); engine.close(); f.close(); };
  return { loop, bus, replay, events: f.events, root: f.root, home: f.home, turn: (p, t) => loop.turn(p, t), of: type => f.of(type),
    asked: i => replay.requests[i]!.messages.at(-1)!.content, close, [Symbol.asyncDispose]: close };
}
export const jh = (base: string, ...path: string[]): string => join(base, ".jharness", ...path);
