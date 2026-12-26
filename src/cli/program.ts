// The jharness command. Exit codes: 0 done, 1 a turn that failed or was stopped, 2 a wrong command line, settings or files, 3 an internal error with a crash
// report (spec 021), and 128 and its number for a signal.
import type { AgentDefinition } from "../agent/agentdefinition.ts";
import { resolve as agentNamed } from "../agent/agentdefinition.ts";
import { Ended, Opening } from "../agent/opening.ts";
import type { Session } from "../agent/session.ts";
import { openSession, type SessionOptions } from "../agent/sessionopen.ts";
import { find, type Resume } from "../agent/sessionstate.ts";
import { ConfigError, fail } from "../config/check.ts";
import { MODES } from "../config/permissionsettings.ts";
import { layered as layers, type Layered, type Settings } from "../config/settings.ts";
import type { ModelPrice } from "../config/modelprice.ts";
import { main as ofMain, type Event } from "../events/bus.ts";
import { Interrupted } from "../events/cancel.ts";
import * as Environment from "../events/environment.ts";
import { SYSTEM, within } from "../events/clock.ts";
import * as F from "../events/files.ts";
import { lastEnded } from "../events/kin.ts";
import { JsonError } from "../events/json.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { VERSION } from "../events/version.ts";
import { ReplayProvider } from "../llm/replay.ts";
import { userHome } from "../process/hostpaths.ts";
import { changed as changedTools, projectHashes } from "../process/tooldefinitions.ts";
import { TrustStore } from "../security/truststore.ts";
import * as Crash from "./crashreport.ts";
import { Ending } from "./ending.ts";
import { headless, jsonLine, OUTPUTS, startFailed, type Format } from "./headless.ts";
import { complaint, help, parse, type Options } from "./options.ts";
import { output, type Output } from "./output.ts";
import * as Safe from "./terminalsafe.ts";

export interface Program {
  readonly out: Output;
  readonly err: Output;
  /** Whether help may use colors; by default when it goes to a terminal and there is no NO_COLOR. */
  readonly color?: boolean;
  /** Whether signals end a session in order: in the program, not in tests that run it in their process. */
  readonly signals?: boolean;
  /** For tests: more for the session, and what runs once it is open, before the first turn. */
  readonly session?: Partial<SessionOptions>;
  readonly afterOpen?: (s: Session, crashed: (e: unknown, where: string) => void) => void | Promise<void>;
}
/** Runs the program and ends it. */
export async function main(args: readonly string[]): Promise<never> {
  const p: Program = { out: output(process.stdout), err: output(process.stderr), signals: true };
  const code = await run(args, p);
  await Promise.all([p.out.flushed(), p.err.flushed()]);
  // Those that were just stopped are gone in a moment, and then there is nothing left to guard.
  await within(SYSTEM, 100, lastEnded());
  process.exit(code);
}
const colors = (): boolean => (process.stdout.isTTY ?? false) && !Environment.get("NO_COLOR") && Environment.get("TERM") !== "dumb";

/** A failure of the user's files, settings or disk, which has a message for them; anything else is a mistake of ours. */
const isTheirs = (e: unknown): e is Error => e instanceof ConfigError || e instanceof Error &&
  (e.constructor === Error || typeof (e as { code?: unknown }).code === "string");

export async function run(args: readonly string[], p: Program): Promise<number> {
  const { out, err, color = colors() } = p, c = parse(args);
  if ("error" in c) { err.write(complaint(c, color)); return 2; }
  if ("show" in c) { out.write(c.show === "help" ? help(color) : `jharness ${VERSION}\n`); return 0; }
  const say = (line: string): void => err.write(`jharness: ${line}\n`);
  if ("sub" in c) { say(`the ${c.sub} command isn't in this version yet`); return 2; }
  return new Main(c.run, p, say).call();
}

class Main {
  readonly #opening = new Opening();
  #session: Session | null = null;
  readonly #home: string;
  constructor(private readonly o: Options, private readonly p: Program, private readonly say: (line: string) => void) {
    this.#home = RealPath.shorter(P.absolute(o.home ?? userHome()));
  }
  /** What is wrong with the options themselves, or null. */
  #wrong(): string | null {
    const { output, prompt, maxCost, mode, resume, fork } = this.o;
    if (output !== undefined && !(OUTPUTS as readonly string[]).includes(output)) return `--output must be text, json or stream-json, not ${Safe.escape(output)}`;
    if (output !== undefined && prompt === undefined) return "--output works with -p";
    if (maxCost !== undefined && prompt === undefined) return "--max-cost works with -p";
    if (maxCost !== undefined && !(maxCost > 0 && Number.isFinite(maxCost))) return "--max-cost must be a positive number of US dollars";
    if (mode !== undefined && !(MODES as readonly string[]).includes(mode)) return `--mode must be ask, accept-edits, plan or auto, not ${Safe.escape(mode)}`;
    return resume !== undefined && fork !== undefined ? "use --resume or --fork, not both" : null;
  }
  async call(): Promise<number> {
    const { o: { cwd = "", prompt, output }, say } = this, workspace = RealPath.shorter(P.normalize(P.absolute(cwd)));
    const unnamed = unnamedFolder([this.#home, workspace, userHome()]);
    if (unnamed !== null) { say(Safe.escape(unnamed)); return 2; }
    if (!F.isDirectory(workspace)) { say(Safe.text(workspace) + " is not a folder"); return 2; }
    const wrong = this.#wrong();
    if (wrong !== null) { say(wrong); return 2; }
    if (prompt === undefined) { say("the terminal UI isn't in this version yet; -p PROMPT runs one prompt without it"); return 2; }
    const ending = this.p.signals ? new Ending(() => this.#session, this.#opening) : null, format = (output ?? "text") as Format;
    /** A promise nobody waited for, or an event's handler: a report and a line, and the session goes on. */
    const beside = (e: unknown): void => this.#beside(e, "main");
    if (ending) for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, beside);
    // A signal says the exit code, whenever it comes: also while the session closes, or while a slow reader takes the rest. That reader is waited for here, as
    // an ending waits only so long.
    try {
      const code = await this.#outcome(workspace, prompt, format, ending);
      if (ending) await Promise.all([this.p.out.flushed(), this.p.err.flushed()]);
      return ending?.code || code;
    } finally { ending?.finished(); }
  }
  async #outcome(workspace: string, prompt: string, format: Format, ending: Ending | null): Promise<number> {
    const { say } = this;
    try { return await this.#headless(workspace, prompt, format, ending); }
    catch (e) {
      if (e instanceof Ended || e instanceof Interrupted && ending?.code) return 1;
      if (!isTheirs(e)) return this.#crashed(e);
      say(Safe.text(e.message));
      if (this.o.debug && !(e instanceof ConfigError)) this.p.err.write(Safe.text(Crash.trace(e)));
      if (format !== "text") this.p.out.write(jsonLine(startFailed(e.message)));
      return 2;
    } finally { this.#session = null; }
  }

  async #headless(workspace: string, prompt: string, format: Format, ending: Ending | null): Promise<number> {
    const { o, p, say } = this, home = this.#home, resume = await this.#resume(workspace);
    // Such a run never asks: a folder that isn't marked trusted is untrusted (D-043).
    const store = TrustStore.load(home), trusted = store.trusted(workspace) ?? false;
    const { agent, layered: { settings, ignored, reason } } = await this.#settings(workspace, trusted), price = priceOf(settings);
    // Spec 214 (D-252): a limit needs every request priced.
    if (o.maxCost !== undefined && price === null) fail('--max-cost needs a "price" in the model profile, to count what the run costs');
    // New or changed project tools are left out until the user confirms them in the UI (D-066).
    const hashes = trusted ? await projectHashes(home, workspace) : new Map<string, string>(), changed = changedTools(hashes, store.confirmedTools(workspace));
    if (changed.length > 0) say(`the project's tools ${Safe.text(changed.join(", "))} are new or changed since you confirmed them; they are left out (start ` +
      "jharness in this folder to review them)");
    // Ctrl+C too: there is no key handling here.
    ending?.on("HUP", "TERM", "INT");
    const before: Event[] = [];
    let opened = false;
    const s = await openSession({
      home, workspace, settings, trusted, agent, resume, projectTools: changed.length === 0 && trusted ? hashes : null, opening: this.#opening,
      listener: e => { if (!opened) before.push(e); }, ...o.replay !== undefined && { provider: this.#replay(o.replay, price) }, ...p.session,
    });
    this.#session = s;
    try {
      if (ignored.length > 0) s.bus.publish(ofMain(0), "settings.ignored", { keys: ignored, reason });
      if (changed.length > 0) s.bus.publish(ofMain(0), "tools.project_ignored", { reason: "headless runs can't ask about changed project tools",
        tools: changed });
      opened = true;
      try {
        await p.afterOpen?.(s, (e, where) => this.#beside(e, where));
        return await headless(s, { prompt, format, debug: o.debug, maxCost: o.maxCost ?? null, out: p.out, err: p.err, before,
          ended: () => ending?.code ?? 0 });
      } catch (e) {
        if (e instanceof ConfigError || typeof (e as { code?: unknown }).code === "string") throw e;
        return this.#crashed(e);
      }
    } finally { await s.close(); }
  }
  /** The saved session to start from, found before anything opens (spec 043). */
  async #resume(workspace: string): Promise<Resume | null> {
    const { resume, fork } = this.o;
    return resume === undefined && fork === undefined ? null : { state: await find(this.#home, workspace, resume ?? fork!), fork: fork !== undefined };
  }
  /**
   * The user's, the project's and the command line's settings (D-043), and the custom agent, whose model profile counts unless --model names another (D-032).
   */
  async #settings(workspace: string, trusted: boolean): Promise<{ agent: AgentDefinition | null; layered: Layered }> {
    const { o } = this, agent = o.agent === undefined ? null : await agentNamed(this.#home, workspace, trusted, o.agent),
      model = o.model ?? agent?.model ?? undefined;
    const layered = layers(this.#home, workspace, trusted, { ...model !== undefined && { model }, ...o.offline && { offline: true }, ...o.mode !== undefined &&
      { permissions: { mode: o.mode } } });
    // Spec 206 (D-235): every profile's requests and responses, and the reviewer's, go to the body log in this run.
    return { agent, layered: o.logModelBodies ? { ...layered, settings: { ...layered.settings, models: layered.settings.models.logAllBodies() } } : layered };
  }
  /** Spec 214: replies are priced as the default profile when it has a price, so that --max-cost can be tested. */
  #replay(given: string, price: ModelPrice | null): NonNullable<SessionOptions["provider"]> {
    const file = P.absolute(given);
    return (bus, origin) => {
      try { return ReplayProvider.load(file, bus, origin).claim(price === null ? {} : { price }); }
      catch (e) {
        if (F.isNotFound(e)) throw new Error(`--replay ${file}: no such file`, { cause: e });
        if (e instanceof RangeError || e instanceof JsonError) throw new Error(`--replay ${file}: not a recording: each line is a JSON object with "reply" or "error"`, { cause: e });
        throw e;
      }
    };
  }

  // ---- Mistakes of ours

  /** Writes a report, and says so in the session's log if there is one; null when it can't be written. */
  #report(e: unknown, where: string): string | null {
    const s = this.#session;
    let report: string | null = null;
    try { report = Crash.write(this.#home, e, where, s ? { session: s.id, log: s.logPath } : Crash.NOWHERE); }
    catch (x) { this.say("could not write a crash report: " + Safe.text((x as Error).message)); }
    try { s?.bus.publish(ofMain(0), "session.crashed", { exception: e instanceof Error ? e.name : typeof e, report: report ?? "" }); }
    catch { /* the session's log may be what failed */ }
    return report;
  }
  #crashed(e: unknown): number {
    const report = this.#report(e, "main");
    this.say(`internal error (${Safe.text(Crash.summary(e))})${report === null ? "" : "; crash report: " + report}`);
    if (this.o.debug) this.p.err.write(Safe.text(Crash.trace(e))); else this.say("--debug prints the stack trace.");
    return 3;
  }
  #beside(e: unknown, where: string): void {
    const report = this.#report(e, where);
    this.say(`internal error in thread ${where} (${Safe.text(Crash.summary(e))})${report === null ? "" : "; crash report: " + report}`);
    if (this.o.debug) this.p.err.write(Safe.text(Crash.trace(e)));
  }
}
/** Why one of these folders can't be used by the path given, or null when all can. */
function unnamedFolder(folders: readonly string[]): string | null {
  for (const f of folders) {
    try { RealPath.ofExisting(P.absolute(f)); }
    catch (e) { if (e instanceof RealPath.Reserved) return e.message; /* else said where it is opened */ }
  }
  return null;
}
/** The price of the default profile, or null when it has none or there is none. */
function priceOf({ models }: Settings): ModelPrice | null {
  try { return models.resolve(null).price; }
  catch (e) { if (e instanceof ConfigError) return null; throw e; }
}
