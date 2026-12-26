// The constitution's quality gates, as the original's ArchitectureTest: what only its owning module may do.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

const SRC = import.meta.dir + "/../src/";
const ORDER: Record<string, string[]> = { events: [], engine: ["events"], config: ["events"], security: ["config", "events"], web: ["events"] };
ORDER["net"] = ["security", ...ORDER["security"]!];
ORDER["process"] = ["net", ...ORDER["net"]];
ORDER["llm"] = ORDER["process"];
ORDER["mcp"] = ORDER["lsp"] = ["process", ...ORDER["process"]];
ORDER["host"] = ["engine", "mcp", "lsp", "llm", "process", ...ORDER["process"]];
ORDER["agent"] = ["host", ...ORDER["host"]];
ORDER["cli"] = ["agent", "web", ...ORDER["agent"]];

const files = (readdirSync(SRC, { recursive: true }) as string[]).filter(f => /\.[tj]s$/.test(f)).sort();
/** Without comments, so that prose may name what code may not. */
const code = (f: string): string => readFileSync(SRC + f, "utf8").replace(/\/\*[^]*?\*\//g, "").replace(/(^|[\s;{}(,])\/\/.*$/gm, "$1");

const RULES: { name: string; pattern: RegExp; allowed: string[] }[] = [
  { name: "process start", pattern: /\bBun\s*\.\s*(spawn|spawnSync|\$)|node:child_process|\bimport\s*\{[^}]*\b(spawn|spawnSync|\$)\b[^}]*\}\s*from\s*"bun"/,
    allowed: ["engine/engine.ts", "process/runner.ts", "process/bridge.ts", "process/guard.ts"] },
  { name: "HTTP client", pattern: /(?<![.\w])fetch\s*\(|node:https?\b|new\s+WebSocket\b/, allowed: ["net/httpclient.ts"] },
  { name: "socket", pattern: /\bBun\s*\.\s*(connect|listen|serve|udpSocket)\b|node:(net|tls|dgram|dns)\b/,
    allowed: ["net/egressproxy.ts", "net/httpclient.ts", "process/bridge.ts", "process/portforward.ts", "web/viewer.ts"] },
  { name: "agent code in a context", pattern: /node:vm\b|\bnew\s+Function\b|(?<![.\w])eval\s*\(/, allowed: ["engine/worker/worker.ts", "engine/worker/realm.js"] },
  { name: "shell name", pattern: /"(\/bin\/|\/usr\/bin\/)?(sh|bash|dash|zsh|ksh|mksh|csh|tcsh|fish|ash|cmd|cmd\.exe|powershell|powershell\.exe|pwsh)"/, allowed: ["process/tooldefinition.ts"] },
  { name: "TLS checks", pattern: /rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity/, allowed: [] },
  { name: "environment", pattern: /\bprocess\s*\.\s*env\b|\bBun\s*\.\s*env\b/, allowed: ["events/environment.ts"] },
  { name: "native calls", pattern: /bun:ffi/, allowed: ["engine/mac.ts", "engine/worker/lock.ts", "events/libc.ts", "cli/alsa.ts", "cli/macrecorder.ts"] },
  { name: "libc process start", pattern: /\b(posix_spawnp?|v?fork|fexecve|popen|execv[ep]*|execl[ep]*|system|execveat)\s*:\s*\{\s*args/, allowed: [] },
  { name: "home by $HOME", pattern: /\bhomedir\s*\(/, allowed: [] },
];

describe("ArchitectureTest", () => {
  for (const r of RULES)
    test(r.name, () => expect(files.filter(f => !r.allowed.includes(f) && r.pattern.test(code(f)))).toEqual([]));
  test("each folder imports only what lies below it", () => {
    const wrong = files.flatMap(f => {
      const from = f.split("/")[0]!;
      return [...code(f).matchAll(/from\s*"(\.\.\/[^"]+)"/g)].map(m => new URL(m[1]!, "file:///" + f).pathname.split("/")[1]!)
        .filter(to => to !== from && ORDER[to] !== undefined && !ORDER[from]?.includes(to)).map(to => `${f} -> ${to}`);
    });
    expect(wrong).toEqual([]);
  });
  test("no package at run time", () => {
    const wrong = files.flatMap(f => [...code(f).matchAll(/(?:\bfrom|\bimport)\s*\(?\s*"([\w@][\w@\/:.-]*)"/g)].map(m => m[1]!).filter(m => !/^(node:|bun(:|$))/.test(m)).map(m => `${f}: ${m}`));
    expect(wrong).toEqual([]);
  });
});
