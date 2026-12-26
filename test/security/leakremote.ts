// The git operations that reach a remote (spec 220). A session reaches https hosts by their real addresses and trusts the system's certificates only, so these run
// api.git in an engine of their own, with a proxy that knows the test's server and a git that trusts it.
import { existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import * as Sandbox from "../../src/config/sandboxsettings.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import { toLine, type Event } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { agentEngine, runJs } from "../../src/host/hostapi.ts";
import { search } from "../../src/process/search.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { allow } from "../../src/security/permissions.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { TEST_ENGINE } from "../agent/opened.ts";
import { sh } from "../support/git.ts";
import { GitServer } from "../support/gitserver.ts";
import { dir, temp } from "../support/help.ts";
import { main } from "../support/sandbox.ts";
import { pathFrom, Plants, textOf, versionOf } from "./leakplants.ts";
import { PRELUDE, rowOf, type Row } from "./leakprobes.ts";
import { namesOf, output, Scene } from "./leakscene.ts";
import { judge, type Result } from "./leaksuite.ts";

export const COVERS = ["git.fetch", "git.pull", "git.push", "git.clone"];

function cloned(bare: string, to: string): string {
  // Not by git clone: the sandbox has made the .jharness it keeps from processes.
  sh(dir(to), "init", "-q", "-b", "main");
  sh(to, "remote", "add", "origin", bare);
  sh(to, "fetch", "-q", "origin");
  sh(to, "switch", "-q", "--discard-changes", "-C", "main", "--track", "origin/main");
  sh(to, "config", "user.email", "t@example.invalid");
  sh(to, "config", "user.name", "T");
  return to;
}
export async function remote(): Promise<Result> {
  const srv = await GitServer.open(), scene = new Scene(), plants = new Plants(), rows = new Map<string, Row>(), bare = srv.root + "/repo.git";
  let now = "opening";
  const event = (e: Event): void => {
    scene.add(output(now, "EVENT", toLine(e), namesOf(e.type, e.body)));
    if (e.type !== "api.call") return;
    const all = scene.seen.get(now) ?? [];
    scene.seen.set(now, all);
    all.push({ agent: "main", api: "git", gitOp: String(e.body["summary"]).split(" ")[1] ?? null, ok: e.body["status"] === "ok" });
  };
  // What git's own runner publishes goes to the row that runs then.
  const events: Event[] = Object.assign([] as Event[], { push: (...all: Event[]) => { all.forEach(event); return 0; } });
  srv.bus.subscribe(event);
  const tmp = temp(), theirs = cloned(bare, join(tmp, "theirs")), ws = cloned(bare, srv.ws);
  sh(ws, "remote", "set-url", "origin", srv.url());
  plants.plant(theirs, false);
  sh(theirs, "add", "-f", ".");
  sh(theirs, "commit", "-q", "-m", "more");
  sh(theirs, "push", "-q", "origin", "main");
  const workspace = new Workspace(ws), files = new FilePolicy(workspace, { deny: [...plants.userDeny, ...plants.projectDeny], home: temp() });
  const runner = new ProcessRunner(srv.bus, () => main, 30_000, srv.sandbox), services: ApiServices = {
    files, bus: srv.bus, origin: () => main, git: await srv.ops(ws, { events }),
    search: search(workspace, runner, Timeouts.DEFAULTS, files.denyList, () => files.mounts, { places: () => files.hiddenPlaces(), hidden: p => files.hidden(p) }),
    gate: { decide: async op => { scene.add(output(now, "QUESTION", `${op.summary} ${write(op.detail)}`, "NONE")); return allow("the test allows it"); } },
  };
  const engine = agentEngine("main", Sandbox.parse(undefined, "test").main, srv.bus, () => main, TEST_ENGINE);
  /** Runs one operation through api.git, and checks that it did what it is for. */
  const row = async (id: string, request: Fields, ran: () => boolean, ...proof: string[]): Promise<void> => {
    now = id;
    rows.set(id, rowOf(id, ["api.git", id.replace(/^git (\w+).*/, "git.$1")], [...proof, '"exitCode"']));
    scene.ran.add(id);
    const r = await runJs(engine, `${PRELUDE}t(() => api.git(${write(request)}));\nend()`, services);
    scene.answers(id, r.status === "ok" ? r.value ?? "" : r.error ?? r.status, "NONE", false);
    if (!ran()) throw new Error(`${id} did nothing, so it proves nothing: ${(r.value ?? r.error ?? "").slice(0, 2000)}`);
  };
  try {
    const o = plants.ordinary[0]!, name = pathFrom(theirs, o), change = (side: string, mark: string): void => {
      for (const s of plants.secrets) if (!s.file.includes("/.git/")) writeFileSync(join(side, pathFrom(theirs, s)), textOf(s, 0) + mark);
    };
    await row("git fetch", { op: "fetch" }, () => true, "origin/main");
    await row("git pull", { op: "pull" }, () => existsSync(join(ws, name)));
    await row("git clone", { op: "clone", url: srv.url(), dir: "cloned" }, () => existsSync(join(ws, "cloned", name)));
    // Every file changes on both sides, so git names what a pull would overwrite.
    for (const side of [theirs, ws]) {
      change(side, basename(side));
      writeFileSync(join(side, name), versionOf(o, 2) + basename(side));
    }
    sh(theirs, "commit", "-q", "-a", "-m", "theirs");
    sh(theirs, "push", "-q", "origin", "main");
    await row("git pull over changes", { op: "pull" }, () => true, o.name);
    sh(ws, "checkout", "-q", "--", ".");
    sh(ws, "merge", "-q", "--ff-only", "origin/main");
    change(ws, "again");
    sh(ws, "commit", "-q", "-a", "-m", "ours");
    const head = sh(ws, "rev-parse", "HEAD");
    await row("git push", { op: "push" }, () => sh(bare, "rev-parse", "main") === head);
  } finally { engine.close(); srv.close(); }
  return { outcomes: judge("remote", theirs, rows, plants, scene), covered: new Set(COVERS), api: null };
}
