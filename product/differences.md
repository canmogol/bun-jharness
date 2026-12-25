# Where the port differs from JHarness 0.0.4

Every difference a user, a model or a script could notice, with its reason. One that isn't here is a bug.

| Area | 0.0.4 | Here | Why |
| --- | --- | --- | --- |
| Agent code: slow patterns | Linear time, or the CPU limit | After about a second of backtracking the engine reports "no match", even if there is one | JavaScriptCore gives up without an error |
| Agent code: errors | GraalJS's wording | JavaScriptCore's wording, the same types | Another engine |
| Agent code: call over several lines | An error names the first line | It names the line of the call | Another engine |
| Agent code: nesting | 15,322 calls; syntax tree limit of 100 | About 53,000 calls; no tree limit, too deep source is a `RangeError` | Another engine |
| Agent code: heap limit | Counts live objects | Counts the process's memory above idle, garbage included | It is measured from outside |
| Hard memory limit | Always | Linux with a systemd user session only | D-302 |
| `engine.IsolateMemoryProtection` setting | Used | Accepted, no effect | D-301 |
| File names that aren't valid Unicode | Sometimes usable | Refused | Bun would open another name than the one checked |
| Tool files: `env` | Any name but the listed ones | `BUN_OPTIONS` and `BUN_JSC_*` are refused too | On Linux the proxy bridge that starts the tool is a Bun program and would obey them |
| Deny-listed files whose name isn't UTF-8 | The run gets a rule for another name, so a process can read them | Hidden with the folder they are in; directly in the workspace, nothing runs until they are renamed | No rule can name them |
| A process's arguments that aren't valid Unicode | Passed on, changed | Refused | The program would get another text than the one checked |
| Start-up notice about binding by descriptor | Also for glibc before 2.34, and says so | Only for bubblewrap before 0.8 | Bun hands descriptors on without glibc's help |
| Messages that quote the system (`cannot start …`, `cannot list …`) | The JDK's words for the reason | Bun's, such as `EACCES: permission denied` | Another runtime |
| Output of a program that left another holding its pipe (macOS) | Read until the program ends | Read until 0.3 s after it ends, or 5 s while more comes | The host has one thread and can't drain a pipe in one step |
