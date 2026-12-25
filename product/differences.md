# Where the port differs from JHarness 0.0.4

Every difference a user, a model or a script could notice, with its reason. One that isn't here is a bug.

| Area | 0.0.4 | Here | Why |
| --- | --- | --- | --- |
| Agent code: slow patterns | Linear time, or the CPU limit | After about a second of backtracking the engine reports "no match", even if there is one | JavaScriptCore gives up without an error |
| Agent code: errors | GraalJS's wording | JavaScriptCore's wording, the same types | Another engine |
| Agent code: call over several lines | An error names the first line | It names the line of the call | Another engine |
| Agent code: a result over 4 MB, an error over 64 KB | Whole | Cut; a cut result says so | The model never sees that much; it keeps the host's memory bounded |
| Agent code: a script that made too large arguments for `api` | The method's own answer | Over 64 MB as JSON: an error that says they are too large | One message to the host has a limit |
| Agent code: a built-in replaced under a computed name, such as `globalThis['M' + 'ap'] = f` | Seen by later uses of `Map` | Not seen in that same block | Names a block only uses are bound for speed |
| Agent code: nesting | 15,322 calls; syntax tree limit of 100 | About 53,000 calls; no tree limit, too deep source is a `RangeError` | Another engine |
| Agent code: heap limit | Counts live objects | Counts the process's memory above idle, garbage included | It is measured from outside |
| Hard memory limit | Always | Linux with a systemd user session only | D-302 |
| `engine.IsolateMemoryProtection` setting | Used | Accepted, no effect | D-301 |
| File names that aren't valid Unicode | Sometimes usable | Refused | Bun would open another name than the one checked |
| Tool files: `env` | Any name but the listed ones | Names that start with `BUN_`, in any case, are refused too | On Linux the proxy bridge that starts the tool is a Bun program and would obey them; `BUN_BE_BUN` makes it another program |
| Names that aren't UTF-8 in the workspace: deny-listed files | The run gets a rule for another name, so a process can read them | Hidden with the folder they are in; directly in the workspace, or where a deny-listed link leads, nothing runs until they are renamed | No rule can name them |
| Names that aren't UTF-8: another program's socket in a process's reach | A process can connect to it | Nothing runs until it is renamed or gone | The same |
| A process's arguments that aren't valid Unicode | Passed on, changed | Refused | The program would get another text than the one checked |
| Start-up notice about binding by descriptor | Also for glibc before 2.34, and says so | Only for bubblewrap before 0.8 | Bun hands descriptors on without glibc's help |
| Messages that quote the system (`cannot start …`, `cannot list …`) | The JDK's words for the reason | Bun's, such as `EACCES: permission denied` | Another runtime |
| Output of a program that left another holding its pipe (macOS) | Read until the program ends | Read until 0.3 s after it ends, or 5 s while more comes | The host has one thread and can't drain a pipe in one step |
| Names and patterns compared without case | Unicode as in Java 25 | A few letters added to Unicode since also count as the same in either case | Bun's Unicode version is newer. It can only hide or refuse more names, and only ones with those letters |
| Times in logs | Microseconds or nanoseconds | Milliseconds, in the same format (`2026-01-01T00:00:00.120Z`, no fraction when it is zero) | The clock here gives milliseconds; both versions read both |
| Numbers and names in a guest's or plugin's event | As the text had them: `1.0`, integers over 2^53, names in order | As `JSON.stringify` would write them: `1`, rounded, names like `"1"` first | Bodies are plain objects; the engine's own `JSON.stringify` never sends the others |
| Reading JSON | Refuses numbers over 1,000 digits, names over 50,000 characters and strings over 20 million | Reads them | Nothing depends on it |
| Notices about a log that can't be written | Java's wording, at times with the path twice | The system's words once | Another runtime |
| Browser view: an error in the host's own code | The connection ends | `500 internal error`, with the same headers | A browser shows it better than a dropped connection |
| Browser view: requests Bun can't parse (two `Host` headers, an unknown method) | Judged by the viewer | Refused by Bun with 400 or 501 before the viewer sees them | Another server |
| Model body log: a stream that ends inside the JSON of its last `data:` line (Esc, a lost connection) | That line as it came, so a key split between it and the line before could be read in the log | `data: (unfinished line, left out)`, when there is a key to look for | Security: what can't be read as JSON can't be searched for the key's pieces |
| Model body log: a reply that was cancelled or broke off, and ends in the first 4 or more characters of a key | They stay in the log | They are left out | Security: nearly a whole key could be read there |
| Settings, themes and secrets that aren't valid UTF-8 | Refused with `Input length = 1` | Refused with "it isn't valid UTF-8" | It says what is wrong |
| The user's settings, a theme or the secrets as a pipe | Waits for the other end, for ever | Refused | One thread: nothing else would run |
| `files.mounts` with a NUL character or invalid Unicode | An internal error ends JHarness | The setting is refused by name | A settings mistake is reported as one |
| Unknown key in a model profile | Lists the known ones in another order in each run | In one order | Java's sets have none |
| A glob whose `[...]` doesn't end, such as `[]` | The refusal shows the regular expression made from it | It shows the glob | There is no such expression here |
| A glob with a range up to `\`, such as `[A-\é]` | Sometimes read as a range up to the character after it | Refused | A deny rule that means something else than it says is worse than none |
| Secrets file of another user: that user's name | Always the name | The number, where `/etc/passwd` doesn't have it (macOS, LDAP) | Only a message; ids are what is compared |
| `timeouts` above 285,000 years (2^53 ms) | Exact | Rounded by up to a second | They are numbers of milliseconds |
| Trust answers written by hand as `"true"` or `1` | Count as trusted | Only `true` counts | Safer, and JHarness writes nothing else |
| Project files: another user's name in a message | Always the name | The number, where `/etc/passwd` doesn't have it (macOS, LDAP) | Asking the system would mean starting a program |
| A glob with an emoji in a range, such as `[😀-😂]` | Refused as an invalid range | Works | Java reads it as two halves |
| Tool files: a `pattern` with a back-reference, a possessive repeat (`a++`), an atomic group, looking back, a class in a class or `&&`, `\R \X \N \G \b{g}`, the flags m, d, x, c and U, a `\p{...}` Java alone has, or more than 2,000 steps when written out | Works | The tool isn't loaded, and the message names the part | Patterns come from projects nobody has vouched for and the host has one thread, so they are matched in linear time by code of our own; none of the shipped files uses these |
| Tool files: a counted group that may be empty, such as `(a?){2,3}b` | `java.util.regex` misses some matches | Matches | A mistake of Java's; the pattern means the same otherwise |
| Search without `rg`: the same patterns | Work | Refused with a message that names the part (`rg` refuses most of them too); up to 10,000 steps | The same |
| Search without `rg`: `\B` alone | Also found between the two halves of an emoji | Not there | Texts are read by characters |
| Search without `rg`: `**` in a glob, and a name with a line break | Doesn't match past it | Does, as `rg` and the deny list do | One reading of globs |
| Search without `rg`: a file replaced by a link, a pipe or a device since it was listed | Read, or waited for | Named in `unsearched` | Security, and one thread |
| Git: a path or clone folder with `\` in it | Shown and passed with `/` | Kept | Java's code for Windows; on Linux and macOS it names another file |
| Git: Bitbucket's encoded credentials in git's output | Shown if git prints them | Hidden as the token is | Security |
| `package.json` over 10 MB, a wrapper's properties over 1 MB | Read | Refused; the wrapper counts as not pinned | They are project files, read in one step |
| `requirements.txt` and `.yarnrc.yml` that aren't valid UTF-8 | `Input length = 1` | "it isn't valid UTF-8" | It says what is wrong |
| Tool files and requests: a path with invalid Unicode in `reads` | Accepted, never matches | Refused | As for file names |
| A tool's `folder` with a NUL character | An internal error's text | A refusal that names the field | It is a wrong field |
| Background processes: the limit | Two started at the same moment could both pass it | One that is starting counts | Calls overlap here in another way |
| Local reviewer: the session ends during a review | Waits for the answer or the review's timeout | The review ends with "the session is closing" | Nothing would read the answer |
| `api.readBytes`: charsets | All 173 of the JDK | 137: those whose characters stand alone in one or two bytes, EUC-JP, GB18030 and the UTFs. The others, such as ISO-2022-JP, Big5-HKSCS, EUC-TW and IBM's mixed ones, are "unknown charset" | Bun has no such decoders, and the JDK's code for each would have to be ported; the bytes can still be read as base64 |
| A new file in a new folder, while another process swaps the folder above for a link | An empty folder may be made where the link leads | Nothing is made there | Security: the folder is made inside the open one, which Java can't |
| Errors of file calls and checkpoints | At times a Java class in front (`java.nio.file.AccessDeniedException: a.txt`), `null` for a folder that isn't empty | The same without the class, `d: Directory not empty` | Another runtime |
| `/diff` of a turn that changed a file that wasn't UTF-8 | Ends in an error with `Input length = 1` | Ends in an error that names the file and says "it isn't valid UTF-8" | It says what is wrong |
| `api.readFile` and `api.readBytes`: numbers over 2^53 | Exact, and over 2^63 cut to 64 bits | Rounded, and over 2^63 refused | They are JavaScript numbers; no file is that large |
| Undo: a file over 64 MB that the agent's change left (by git, say) | Compared by its text, and over 2 GB not at all, so a user's change to it is lost without a word | Compared by size, file and the time of its last change of any kind: whoever touches it, even only its permission bits, makes it a conflict that `--force` overrules | Hashing it would keep every other write waiting |
| `/diff`: a file that is over 10 MB now | Its diff, however long that takes | `NAME: over 10 MB now, no diff` | The same limit as for saving a file |
| A copy in the checkpoint folder that became a FIFO, a link or too large | A FIFO is waited on for ever, a link followed | An error that says so | One thread: nothing else would run |
| `api.readFile` by lines: a line over 1 MB | Read to its end, so bad bytes in it are the error | The error that it is too long, or the lines before it, at once | Its end may be terabytes away |
| Linux without `/proc` | No file can be opened | The same, with a message that says to mount `/proc` | Names in an open folder are reached through it |
