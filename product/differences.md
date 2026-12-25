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
| Times in logs | Microseconds or nanoseconds | Milliseconds, in the same format (`2026-01-01T00:00:00.120Z`, no fraction when it is zero) | The clock here gives milliseconds; both versions read both |
| Numbers and names in a guest's or plugin's event | As the text had them: `1.0`, integers over 2^53, names in order | As `JSON.stringify` would write them: `1`, rounded, names like `"1"` first | Bodies are plain objects; the engine's own `JSON.stringify` never sends the others |
| Reading JSON | Refuses numbers over 1,000 digits, names over 50,000 characters and strings over 20 million | Reads them | Nothing depends on it |
| Notices about a log that can't be written | Java's wording, at times with the path twice | The system's words once | Another runtime |
| Browser view: an error in the host's own code | The connection ends | `500 internal error`, with the same headers | A browser shows it better than a dropped connection |
| Browser view: requests Bun can't parse (two `Host` headers, an unknown method) | Judged by the viewer | Refused by Bun with 400 or 501 before the viewer sees them | Another server |
| Model body log: a stream that ends inside the JSON of its last `data:` line (Esc, a lost connection) | That line as it came, so a key split between it and the line before could be read in the log | `data: (unfinished line, left out)`, when there is a key to look for | Security: what can't be read as JSON can't be searched for the key's pieces |
| Model body log: a reply that was cancelled or broke off, and ends in the first 4 or more characters of a key | They stay in the log | They are left out | Security: nearly a whole key could be read there |
