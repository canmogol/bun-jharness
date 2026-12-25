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
| Names compared without case | Unicode as in Java 25 | A few letters added to Unicode since also count as the same in either case | Bun's Unicode version is newer. It can only hide or refuse more names, and only ones with those letters |
