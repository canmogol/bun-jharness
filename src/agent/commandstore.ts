// Spec 069: api.commands, api.saveCommand and api.deleteCommand. A request is checked first, so the user is asked only about a change that can be made; the
// change is made after the gate's yes (a config change: always asked). The project's commands are saved only in a trusted project, since an untrusted one
// doesn't load them.
import type { EventBus, Origin } from "../events/bus.ts";
import { utf8, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { asText } from "../net/jsonfields.ts";
import type { PermissionGate } from "../security/permissions.ts";
import { MAX_FILE_BYTES, NAME, type Command, type CommandRunner } from "./commandrunner.ts";
import { folder, forChange, foundIn, isFile, look, notOther, put, request, scopeOf, shown, toShow, writable, type Places,
  type Scope } from "./extensionfiles.ts";

/** A checked change. */
export interface Change {
  readonly name: string;
  readonly kind: Command["kind"];
  readonly scope: Scope;
  readonly text: string;
  readonly remove: boolean;
  readonly summary: string;
  readonly path: string;
}
const FOLDER = [".jharness", "commands"], KINDS = ["md", "js"] as const;

export class CommandStore {
  /**
   * @param runner the loaded commands now
   * @param reload loads them again, after a change
   */
  constructor(private readonly at: Places, private readonly runner: () => CommandRunner | Promise<CommandRunner>, private readonly reload: () => Promise<void>,
    private readonly bus: EventBus,
    private readonly origin: () => Origin) {}
  #base(scope: Scope): string { return scope === "user" ? this.at.home : this.at.workspace; }

  /** api.commands(): every loaded command, and apart from them (spec 079) the files that didn't load, so that the model can fix them. */
  async list(): Promise<string> {
    const { commands, errors } = await this.runner();
    return write({
      commands: [...commands.values()].map(c => ({ name: c.name, command: "/c-" + c.name, kind: c.kind, source: c.source, description: c.description })),
      errors: [...errors].map(([path, error]) => ({ path, error })),
    });
  }

  /** Checks a save or delete request; throws for a bad one. */
  async check(json: string | null, remove: boolean, gate: PermissionGate): Promise<Change> {
    const q = await request(json, '{name: "review", text: "…"}', remove ? ["name", "scope"] : ["name", "text", "kind", "scope"], false),
      name = asText(q["name"]).replace(/^c-/, "");
    if (!NAME.test(name)) throw new Error("\"name\" uses lower-case letters, digits and '-', starting with a letter, at most 40 (it becomes /c-NAME)");
    const there = (base: string): boolean => KINDS.some(k => isFile(P.resolve(folder(base, "commands"), `${name}.${k}`)));
    const scope = scopeOf(this.at, "commands", asText(q["scope"], remove ? foundIn(this.at, there) : "project")),
      path = (kind: string): string => `${shown(scope, "commands")}${name}.${kind}`;
    if (remove) {
      using dir = forChange(this.#base(scope), FOLDER, false);
      const kind = KINDS.find(k => dir !== null && look(dir, `${name}.${k}`)?.isFile);
      if (kind === undefined) throw new Error(`there is no ${"scope" in q ? scope + " " : ""}command ${name}`);
      return { name, kind, scope, text: toShow(dir!, `${name}.${kind}`) ?? "", remove, summary: `delete /c-${name} (${path(kind)})`, path: path(kind) };
    }
    forChange(this.#base(scope), FOLDER, false)?.close();
    const kind = asText(q["kind"], "md"), { text } = q, file = `${name}.${kind}`, other = `${name}.${kind === "md" ? "js" : "md"}`;
    if (kind !== "md" && kind !== "js") throw new Error('"kind" is md (a prompt) or js (a run(args) function)');
    if (typeof text !== "string" || P.isBlank(text)) throw new Error('"text" is the command file\'s content');
    if (utf8(writable("text", text)).length > MAX_FILE_BYTES) throw new Error('"text" is larger than 64 KB');
    const replaces = (): boolean => {
      using dir = forChange(this.#base(scope), FOLDER, false);
      if (dir && look(dir, other)) throw new Error(`${other} already defines /c-${name}; delete it first`);
      return dir !== null && notOther(dir, file) !== null;
    };
    replaces();
    try { await (await this.runner()).check(name, kind, file, text, gate); }
    catch (e) { throw new Error("the command wouldn't load: " + (e as Error).message); }
    return { name, kind, scope, text, remove, summary: `${replaces() ? "replace" : "save"} /c-${name} (${path(kind)})`, path: path(kind) };
  }

  /** After the user's yes: makes the change, reloads the commands and says what happened, as JSON. */
  async apply({ name, kind, scope, text, remove, path }: Change): Promise<string> {
    const file = `${name}.${kind}`;
    let change = "deleted";
    {
      using dir = forChange(this.#base(scope), FOLDER, !remove);
      if (remove) {
        if (dir === null) throw new Error("there is no command " + name);
        dir.deleteFile(file);
      } else {
        change = notOther(dir!, file) ? "replaced" : "saved";
        put(dir!, file, text);
      }
    }
    await this.reload();
    this.bus.publish(this.origin(), "command.changed", { name, scope, kind, change });
    return write({ command: "/c-" + name, change, path, error: (await this.runner()).errors.get(path) });
  }
}
