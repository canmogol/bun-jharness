// Events with JHarness's envelope, each appended to the session's log before publish() returns.
import { closeSync, constants as c, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";

export type Fields = Record<string, unknown>;

/** Names a workspace's folder as SessionLog.folderFor does, so that old and new sessions lie together. */
export function projectFolder(real: string): string {
  let s = real.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  if (s.length > 80) s = s.slice(-80).replace(/^[-.]+/, "");
  return (s || "root") + "-" + new Bun.CryptoHasher("sha256").update(real).digest("hex").slice(0, 7);
}

const hex = (n: number): string => Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString("hex");

/** EventLevel.of, for the types used here. */
function level(type: string, f: Fields): string {
  switch (type) {
    case "model.completed": case "turn.started": case "file.changed": case "context.compact_failed": case "context.compacted": case "model.error": return "none";
    case "loop.code": case "loop.result": return "steps";
    case "turn.completed": return f["stopReason"] === "done" ? "steps" : "none";
    case "api.call": case "permission.decided": return "details";
  }
  return "all";
}

export class Events {
  readonly session: string;
  turn = 0;
  readonly changed: string[] = [];
  readonly denied: Fields[] = [];
  readonly #log: number;
  readonly #live: boolean;
  #last = 0;
  #seq = 0;

  constructor(home: string, workspace: string, live: boolean) {
    this.session = "s-" + new Date().toISOString().slice(0, 19).replaceAll(":", "") + "Z-" + hex(2);
    const dir = join(home, ".jharness", "sessions", projectFolder(workspace));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#log = openSync(join(dir, this.session + ".jsonl"), c.O_CREAT | c.O_EXCL | c.O_WRONLY | c.O_APPEND, 0o600);
    this.#live = live;
  }

  close(): void { closeSync(this.#log); }

  publish(type: string, f: Fields, source = "host"): string {
    const now = new Date(), ms = now.getTime();
    if (ms <= this.#last) this.#seq++;
    else { this.#last = ms; this.#seq = 0; }
    const id = this.#last.toString(16).padStart(12, "0") + (this.#seq & 0xffff).toString(16).padStart(4, "0") + hex(3);
    const e = { id, ts: now.toISOString().replace("Z", "000000Z"), session: this.session, agent: "main", turn: this.turn, source, type, level: level(type, f), ...f };
    const line = JSON.stringify(e) + "\n";
    writeSync(this.#log, line);
    if (this.#live) writeSync(1, line);
    return id;
  }
}
