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
| Settings, themes and secrets that aren't valid UTF-8 | Refused with `Input length = 1` | Refused with "it isn't valid UTF-8" | It says what is wrong |
| The user's settings, a theme or the secrets as a pipe | Waits for the other end, for ever | Refused | One thread: nothing else would run |
| `files.mounts` with a NUL character or invalid Unicode | An internal error ends JHarness | The setting is refused by name | A settings mistake is reported as one |
| Unknown key in a model profile | Lists the known ones in another order in each run | In one order | Java's sets have none |
| A glob whose `[...]` doesn't end, such as `[]` | The refusal shows the regular expression made from it | It shows the glob | There is no such expression here |
| A glob with a range up to `\`, such as `[A-\é]` | Sometimes read as a range up to the character after it | Refused | A deny rule that means something else than it says is worse than none |
| Secrets file of another user: that user's name | Always the name | The number, where `/etc/passwd` doesn't have it (macOS, LDAP) | Only a message; ids are what is compared |
| `timeouts` above 285,000 years (2^53 ms) | Exact | Rounded by up to a second | They are numbers of milliseconds |
