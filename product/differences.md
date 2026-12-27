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
| Numbers and names in a guest's or plugin's event, in an agent the model saves, and in a case for a hook made from a rule | As the text had them: `1.0`, integers over 2^53, names in order | As `JSON.stringify` would write them: `1`, rounded, names like `"1"` first | Bodies are plain objects; the engine's own `JSON.stringify` never sends the others |
| Reading JSON | Refuses numbers over 1,000 digits, names over 50,000 characters and strings over 20 million | Reads them | Nothing depends on it |
| Notices about a log that can't be written | Java's wording, at times with the path twice | The system's words once | Another runtime |
| Browser view: an error in the host's own code | The connection ends | `500 internal error`, with the same headers | A browser shows it better than a dropped connection |
| Browser view: requests Bun can't parse (two `Host` headers, an unknown method) | Judged by the viewer | Refused by Bun with 400 or 501 before the viewer sees them | Another server |
| Model body log: a stream that ends inside the JSON of its last `data:` line (Esc, a lost connection) | That line as it came, so a key split between it and the line before could be read in the log | `data: (unfinished line, left out)`, when there is a key to look for | Security: what can't be read as JSON can't be searched for the key's pieces |
| Model body log: a reply that was cancelled or broke off, and ends in the first 4 or more characters of a key | They stay in the log | They are left out | Security: nearly a whole key could be read there |
| Settings, themes, network rules and secrets that aren't valid UTF-8 | Refused with `Input length = 1` | Refused with "it isn't valid UTF-8" | It says what is wrong |
| The user's settings, a theme, network rules or the secrets as a pipe | Waits for the other end, for ever | Refused | One thread: nothing else would run |
| `files.mounts` with a NUL character or invalid Unicode | An internal error ends JHarness | The setting is refused by name | A settings mistake is reported as one |
| Unknown key in a model profile | Lists the known ones in another order in each run | In one order | Java's sets have none |
| A glob whose `[...]` doesn't end, such as `[]` | The refusal shows the regular expression made from it | It shows the glob | There is no such expression here |
| A glob with a range up to `\`, such as `[A-\é]` | Sometimes read as a range up to the character after it | Refused | A deny rule that means something else than it says is worse than none |
| Secrets file of another user: that user's name | Always the name | The number, where `/etc/passwd` doesn't have it (macOS, LDAP) | Only a message; ids are what is compared |
| `timeouts` above 285,000 years (2^53 ms) | Exact | Rounded by up to a second | They are numbers of milliseconds |
| Trust answers written by hand as `"true"` or `1` | Count as trusted | Only `true` counts | Safer, and JHarness writes nothing else |
| Project files: another user's name in a message | Always the name | The number, where `/etc/passwd` doesn't have it (macOS, LDAP) | Asking the system would mean starting a program |
| Git: a refusal because a link in git's own folder leads elsewhere, or because `.git` leads to another repository | There is none | It names the place only when the agent may see it | Security: whoever made the link chose where it leads |
| A glob with an emoji in a range, such as `[😀-😂]` | Refused as an invalid range | Works | Java reads it as two halves |
| Tool files: a `pattern` with a back-reference, a possessive repeat (`a++`), an atomic group, looking back, a class in a class or `&&`, `\R \X \N \G \b{g}`, the flags m, d, x, c and U, a `\p{...}` Java alone has, or more than 2,000 steps when written out | Works | The tool isn't loaded, and the message names the part | Patterns come from projects nobody has vouched for and the host has one thread, so they are matched in linear time by code of our own; none of the shipped files uses these |
| Tool files: a counted group that may be empty, such as `(a?){2,3}b` | `java.util.regex` misses some matches | Matches | A mistake of Java's; the pattern means the same otherwise |
| Search without `rg`: the same patterns | Work | Refused with a message that names the part (`rg` refuses most of them too); up to 10,000 steps | The same |
| Search without `rg`: `\B` alone | Also found between the two halves of an emoji | Not there | Texts are read by characters |
| Search without `rg`: `**` in a glob, and a name with a line break | Doesn't match past it | Does, as `rg` and the deny list do | One reading of globs |
| Search without `rg`: a file, or a folder above it, replaced by a link, a pipe or a device since it was listed | Read, or waited for | Named in `unsearched` | Security, and one thread |
| Search without `rg`: time, and Esc | No limit | Ends after `timeouts.rg`, or when the call is cancelled | As `rg` does |
| Search without `rg`: patterns over 10,000 characters, globs over 500 | Work | Refused | They would hold the one thread up |
| Search without `rg`: hundreds of parts that look ahead, or counted repeats, on a line of a million characters | Work, slowly | Refused by name | Memory |
| `\p{...}`, `\b` and letters without case in patterns | Unicode as in Java 25 | A few characters added to Unicode since count too | Bun's Unicode version is newer |
| A project's tool file that changes after the user confirmed it | The new one is used, and may even be the one whose hash was kept | It isn't used until the user is asked again | Security |
| Git: a path or clone folder with `\` in it | Shown and passed with `/` | Kept | Java's code for Windows; on Linux and macOS it names another file |
| Git: Bitbucket's encoded credentials in git's output | Shown if git prints them | Hidden as the token is | Security |
| Git: filter drivers in the repository's configuration whose name is empty, not UTF-8 or has `=` in it, or more than 200 of them | Stay on, so git runs them | Refused, and the message names the key to remove from `.git/config` | Security: they run beside the files that every other process has hidden |
| Git: a configuration of over 1 MB, included files too | Cut, so what comes after isn't seen | Refused | Security |
| Git: hooks in the configuration (`hook.NAME.command`, newer gits) | Run | Refused | Security: `core.hooksPath` doesn't turn them off |
| Git: `fetch`, `pull` and `push` with settings of the repository's own for `http`, `credential`, `protocol`, `remote.NAME.proxy`, `remotes`, `bundle`, `promisor` and others that git reads | Most are used | Refused by one rule: allowed is what is known to be harmless, and what git doesn't read. That includes an `http.extraHeader` that GitHub's checkout action leaves | Security: a redirect, a check left out or another host gets the token |
| Git: redirects, certificate checks, cookies and the proxy for the remote's own URL | `http.URL.KEY` wins over what JHarness sets | Set for the exact URL too. Only the user's own `http.sslVerify` counts | The same |
| Git: what `push` sends | What `remote.NAME.push`, `remote.NAME.mirror`, `push.default` and others make of it | The branch or tag that the question names, never forced; without `ref` the current branch; a tag is shown as `tag NAME` | The question said something else |
| Git: `push` to a remote with several URLs | Goes to all, and the question names one | Refused | The same |
| Git: a remote whose `fetch` writes to other places than `refs/remotes/REMOTE/` and new tags, or whose branch there is a symbolic ref to another | Moves or overwrites the user's branches | Refused, with the line for `.git/config`; tags are never pruned | A fetch is a read |
| Git: a remote that only a file in `.git/remotes` or `.git/branches` names | Used | Refused | Its settings show in no listing |
| Git: the remote, commit, branch, staged contents, files or changes to throw away are others than when the user was asked | Goes ahead with the new ones | Refused, and says what it would do now | The user approved something else |
| Git: links, pipes and hard links where git writes in its own folder (`FETCH_HEAD`, `COMMIT_EDITMSG`, `refs/`, `logs/`, the folders of `objects/` and others), and a `.git` that leads to a repository that doesn't name this folder as its own | git writes through them, over the user's files or branches | Every operation that writes is refused, before the question, and says what to remove. Folders made of links by `git-new-workdir` count too | Security: nobody is asked about it |
| Git: what `fetch`, `push`, `add`, `commit` and `restore --staged` may write | The whole workspace | The repository's own folder | The same, for a link that comes after the check |
| Git: the remote's settings while `fetch`, `pull` and `push` run | git reads them again | git gets the URL and fetch lines that were checked, under a name that only this run knows. A git from 2.48 on then doesn't make `refs/remotes/REMOTE/HEAD` where it is missing | A change in between could choose another place |
| Git: an object that a partial clone lacks | Fetched when it is needed, if the repository's settings allow a protocol | Never; the message says how the user gets them all | It starts programs that the repository names |
| Git: `add`, `commit` and `switch` where another repository lies inside this one | git runs that one's own filters | git isn't asked to look into it; a commit with nothing staged, and a switch, print a shorter text of ours then | Security |
| Git: a fast-forward with `merge.autoStash`, or with options in `branch.NAME.mergeOptions` | They count | They don't | A stash put back starts merge programs of the repository |
| Git: `push` with `setUpstream` (0.0.5), when the time runs out once the push is done | The same git sets the upstream: "The remote may have taken the push" | A git of its own sets it, so the push counts as done, and the result says whether the upstream was set | See the remote's settings above |
| Git: a `commit` that ran out of time or was killed (0.0.5), while someone else committed | "The commit was made", with the other one's hash | Said only of a commit on top of the earlier HEAD that has the call's message; else "HEAD moved to … meanwhile, and that commit isn't known to be this call's" | It named the user's commit as the agent's |
| Git: `pull` without `ref` (0.0.5), when looking up the current branch runs out of time | It isn't looked up before the fetch | The call fails with "ran out of time" before the fetch | The branch chooses what is merged |
| Git: a repository's names that take long to check | JHarness stands still | Checked in slices, and refused after the check's time | One thread |
| Git: a file whose name has `\` in it, in `status`, `diff` and `show` | The deny list is asked about it with `/` instead, so `prod*.env` doesn't hide `prod\eu.env` | Asked about both | Security: it is another file |
| Git: names that git writes with escapes (`"m\303\274.txt"`) in what `commit`, `switch` and `pull` say | Compared as written, so no glob matches them | Compared without the escapes | Security: they named hidden files |
| Git: a hidden name with a line break in the list of a refused `switch` or `pull` | Its first line is left out, the rest shown | Left out whole, as `(a file hidden from the agent)`; where a name ends is where such a file is | The same |
| Git: why `status`, `diff` or `show` failed | Kept back when a hidden name stands in quotes, before a colon or as a word | Also when it stands in another way, or can't be checked. `.git/config` and the like don't count, as in `commit` | The same |
| Git: a message about a name that the call itself gave, such as a `rev` that the deny list matches | Left out | Kept: `log` with an unknown `release-9` says so | The agent knows it, and learns why the call failed |
| Git: `log` with a `rev` that isn't a commit's (`HEAD:PATH`, a file's name) | Handed to git, whose answer tells whether there is such a path | Refused as `diff` and `show` do; any other name that isn't a commit's is a "bad revision" | Security: hidden paths too |
| Git: a file that a switch would change and whose name is over 4096 bytes or has more than 8 line breaks | Checked at each line break | Counts as hidden | One thread; no disk holds the one, and nobody has the other |
| Searches: `max` and `truncated` | Count hidden matches and files that `rg` returned | Count what is shown | Security: `max: 1` told whether a hidden file in a mount, or with an accent in its name, has a text |
| Searches: the event of `rg`'s run | `rg`'s own counts, and in its arguments the hidden places of a home as the workspace | Counts of what it shows, and `!(a place hidden from the agent)` for each | The same |
| Searches: a pattern or folder `rg` fails on | Its error, unless a hidden file matched | Its error, unless a file that is shown matched; without `rg`'s counts | The same |
| `package.json` over 10 MB, a wrapper's properties over 64 KB | Read | Refused; the wrapper counts as not pinned | They are project files, read in one step |
| `requirements.txt` and `.yarnrc.yml` that aren't valid UTF-8 | `Input length = 1` | "it isn't valid UTF-8" | It says what is wrong |
| Tool files and requests: a path with invalid Unicode in `reads` | Accepted, never matches | Refused | As for file names |
| A tool's `folder` with a NUL character | An internal error's text | A refusal that names the field | It is a wrong field |
| Background processes: the limit | Two started at the same moment could both pass it | One that is starting counts | Calls overlap here in another way |
| Local reviewer: the session ends during a review | Waits for the answer or the review's timeout | The review ends with "the session is closing" | Nothing would read the answer |
| A `deny` line for `evil.com`, and the host written `evil.com.` | Not covered: the default or a wider `allow` decides | Covered | Security: both names are the same host. An `allow` still names only what it says |
| A name whose answer is an IPv4 address inside an IPv6 one (`::ffff:127.0.0.1`) | May be compared as an IPv6 address, which no built-in deny covers | Compared as the IPv4 address | Security |
| A host with characters beyond ASCII, asked of the proxy | Looked up | "cannot resolve" | The system would look up another name than the rules saw |
| Without an egress proxy | The HTTP client connects by itself; only `api.http` and `api.fetch` refuse | No request at all: "no egress proxy in this session, so no request can be sent" | Article V |
| Proxy credentials of JHarness's own requests | Sent after a 407, which is in the log as `network.refused` | Sent at once | One request less; only other tools still show a 407 |
| Connections of model requests | Kept for the next request | One for each request, so a `network.allowed` event for each | A small client of our own (D-307) |
| `User-Agent` of requests that name none (git hosts, reviewer) | `Java-http-client/25…` | `JHarness/VERSION` | Another client |
| Errors of TLS | Java's wording | OpenSSL's, with the same start | Another library |
| Trailers after a chunked answer | An error | Read and left out | The standard allows them |
| Answers with bytes their charset doesn't have, or in a charset only Java knows | As many � as Java counts; that charset | As many as a browser shows; UTF-8 | Bun's decoder |
| A request to the proxy that is only empty lines | The connection ends | 407 | It is a request without credentials |
| `jar:`, `jrt:` and `jmod:` links in a page | Read as Java's own URLs | As the page has them | Nothing here opens them |
| An answer of a System One server over 1 MB | Read whole | A failed review | Nothing may fill the memory; an answer has a few hundred bytes |
| Esc during an action review | The review ends at once, as failed | It ends with its answer or its time limit | `ActionReviewer` has no signal yet |
| A request that JHarness gives up, such as by Esc, to a server that says nothing | The egress proxy keeps its connection until the server speaks or closes | Closed at once | A local model stops working on a reply no one waits for |
| A model server's 401 without `WWW-Authenticate` | "returned HTTP 401" | With the server's own message | Java's client hid the answer |
| An API key with a character no header can hold, such as a line end | The call fails with an internal error that shows the key | A message that names its variable | Security |
| An error answer whose body stalls, when bodies aren't logged | Waits without a limit | Its status is reported after `responseTimeout` | No fault may hang a turn |
| Esc during the question for a model's context size | "The server didn't say" is kept for the session | Asked again the next time | It wasn't the server's answer |
| `retry-after` with a date that doesn't exist, such as 30 Feb, or `NaN` milliseconds | The nearest date; no wait | JHarness's own back-off | The header says nothing usable |
| Token counts and context sizes past 2^31, or whose sum is | Wrap, often to a negative number, when written as whole numbers | The largest such number; the sum | A negative count would switch compaction and prices off |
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
| An answer of a System One server over 64 KB | Read whole | A failed review | Nothing may fill the memory; an answer has a few hundred bytes |
| Redirects of `api.http` and `api.fetch` to another scheme, host or port | `Authorization`, `Cookie` and the like go along | Every header whose name sounds like a secret stays behind | Security: any server could collect them |
| A redirect from https to http | Followed | "refused a redirect from https to http" | Security, as the model download always did |
| An "always" for a host that a line can't name exactly (`my_host`, `x.com.`, `x.com#y`, `*.com`) | Saved: the next start fails, or a wider rule counts | It counts for the session, and a notice says so | Security |
| Names with other characters than letters, digits, `.`, `-` and `_` | Looked up | "cannot resolve" | The rules and a resolver could read two names |
| A name with more than 64 addresses | All are checked | Refused | Bounded work; no real name has so many |
| `api.fetch`: `timeoutMs` and Esc | End the request only | Also the reading of the page | A hostile page could go on for long |
| `api.fetch`: a link whose address, or whose page's `<base>`, is over 8192 characters | With its address | Its text only | A small page could become gigabytes; api.fetch takes no longer URL |
| More than 20 interim (1xx) answers | Read for ever | An error | An endless answer |
| A header that can't be sent, or came broken | The error quotes its value | It names the header | The value may be a secret, and errors are logged |
| A client of the proxy that ends its side while its plain HTTP/1.1 request waits | Nothing until the server answers | `100 Continue` first | Only writing tells whether the client is gone; every client has to pass over it |
| A client of the proxy that ended its side, or a server that takes nothing | Waited for without end | Cut after 10 minutes in which the server neither says nor takes anything | Else each killed client could leave a connection |
| A model's stream that breaks off | "broke: IOException closed", whatever happened | The reason, such as "Connection reset" | It says more |
| An error without a message, over 4 KB | Shown whole | Its first 4 KB | It goes into the log and onto the screen |
| A model server's list of over 10,000 models or loaded instances | Searched to its end | The first 10,000 are | One thread |
| MCP and language servers: one that doesn't read what it is sent | The call, the step or the request waits for ever | It ends at its time limit | No fault may hang a turn |
| An MCP server's list of tools | Up to 50 pages of 8 MB each | The first 10,000 tools; over 8 MB in all, the server isn't available and says why | Nothing may fill the memory |
| MCP and language servers: an error's text over 64 KB | Whole | Its first 64 KB | It goes into the log and to the model |
| An MCP server's error whose message is a number with the server's secret in it, such as `7.3519024` | Shown | `***` | Security |
| MCP: what is wrong with an answer that isn't HTTP | Java's words | JHarness's own client's | Another client |
| MCP: the end of the session while a server starts | It goes on until its time limit | It ends at once | No process is left behind |
| A language server with `network: true` that sends the proxy's password back | Shown | `***` | Security: an MCP server's was hidden already |
| A language server that publishes without end | Every diagnostic is kept | 10,000 for a file, and of files that aren't open the latest 10,000 files or 100,000 diagnostics at most; a message is read to its first 64 KB, a source or a code has 200 characters | Nothing may fill the memory |
| A language server that asks by itself to edit files, again and again | `code.refused` each time | For its first 100 | Nothing may fill the log |
| A language server that asks for more than 10 edits during a command | The later ones are refused in their turn | At once | They needn't wait in memory while the user is asked |
| `api.code`: a URI over 12 KB from a server, or a path over 4,096 bytes | Looked at, however long that takes | Refused: "isn't a file: URI", "File name too long" | One thread; there is no such file |
| `api.code` rename: a name over 1,000 characters | In the title, and searched for | "the symbol", and the note says to search for the old name | One thread |
| `api.code`: a server's column near 2^31 | Wraps when the line's start is added: refused with a misleading reason | The line's end, as for any column past it | They are JavaScript numbers |
| `api`: Esc, or a limit, while a call is under way | The call goes on until it notices | It ends at its next step, also while it waits for a file or for git that another agent is changing. A late answer to its question does nothing: an "always" saves no rule, a yes to a plan leaves plan mode on. Its processes end and no other starts, but a background process that runs already stays, as it does at a run's normal end. A folder's deletion stops at the next file or folder (/undo brings back the files that went, not the empty folders). No hook runs for it. A change that has begun is finished, both halves of a move too, so no file is half changed. A request that was sent can't be taken back | One thread; nothing may go on in the name of a run that is over |
| `api`: a result over 16,777,216 characters | Whole, as far as the memory goes | An error that says how long it is | One message to the engine has a limit |
| `api`: a path, pattern or other text of the agent's over 65,536 characters | Whole in the call's summary and errors, several times in the log | Cut there; what is done keeps the whole | The host's memory and the log |
| `api`: a request that agent code writes as JSON text itself: `1.0`, whole numbers over 2^53 | `1.0` isn't a whole number; large ones are exact | `1.0` is one; large ones are rounded, in what is shown and in what is done | JavaScript's numbers, as in the agent's own code |
| `api.mcp` with a `server` or `tool` that isn't text | An error of the host's own, and no event | The error that other wrong fields give, with its `api.call` | A mistake of the original's |
| `api.tool`: while the question waits, or while the run is set up, the tool's definition is loaded anew, or its folder, program (such as a wrapper) or arguments become others | What is there then runs | Refused, up to the moment before the start. On Linux the sandbox makes sure once more that it is in the very folder that was checked, by its number, not its name; the program is looked at right before it starts there, by its name. On macOS a swap in the instant between the last look and the start isn't seen. What the question shows is the program and its arguments: the content of a wrapper, or of a script in `package.json`, isn't part of it, as in the original | The user approved something else |
| A tool's run in a folder of the workspace, or through a wrapper, with `proxy: none` (Linux) | Started by the sandbox itself | Started through the bridge in the sandbox, as runs with network are | It checks the folder and the program |
| `api.git`: while the question waits, what the operation would do becomes something else (the index of a commit, the files a restore or a reset overwrites, a remote's URL) | It does what there is to do then | Refused: "nothing was done: what it would do changed since the question" | The user approved something else |
| `api.git` `pr`: the remote or the branch changes between the question's text and the request | The request goes to the new one | The request is the very one that the question shows | The same |
| `api.deleteFolder`: a folder with names that aren't valid Unicode | Deleted | Refused | As for file names |
| Errors of the file system that no check foresaw, such as an unreadable folder | Java's name for them and its words, or `null` for a folder that isn't empty any more | The same names where the same call failed, else the system's words | Another runtime |
| `api.editFile`, `api.moveFile`, `api.code`: another program writes the file in the moment between its reading and its writing | Overwritten | Refused: the file "changed meanwhile", or the target "already exists". If a move has written its target when the old name gets another text, that stays, and the error says that the target has the text from before | It is someone's work |
| `api`: two agents change one file at once | The later one overwrites the other, or `/undo` takes their texts for someone else's and refuses the file | One change after the other, each with its copy for `/undo` | Agents take turns on one thread, so the moment is longer |
| `api`: a change that was refused or stopped after its file was saved for `/undo` | The copy stays, and a forced `/undo` puts it over what the user wrote since | The copy goes when nothing was written. It stays where the system failed, as in the original, and where the old text is gone, as someone swapped the file right after it was written | It is the user's text; where the old text is gone, the copy is the only one |
| A file swapped right after `api.writeFile`, another change or `/undo` wrote it | "its old text was put back", though it was the new one | "the text written was put there again"; `api` says that someone else changed the file, not that nothing was written | It is what happened |
| `api.writeFile`: a text over 10,485,760 bytes | Refused after the user's yes | Refused before the diff and the question, with the same message | One thread; nobody should be asked for what can't be done |
| `api.git`: two agents write with git at once | Side by side, so one's `add` may get into the other's `commit` | One after the other, from the check that git does what its question said to its end | The user approved the commit as it was shown |
| `api.code`: an edit fails when some of its files are written, and someone else changed one of those since | The old text is put over theirs | That file stays, and the error names it; the others are put back | It is someone's work |
| `api.code`: a language server's title, kind or reason over 500 characters; a command's name over 500 | Whole in results and events | Cut, with `…`; the action is refused | They are a server's own text, in the log and in the model's context |
| `api.mcp`: the server is another one after the question, as its settings changed | The new one is called | Refused: "the MCP server X changed while its question waited; nothing was called" | The user approved something else |
| `api`: a path over 4,096 bytes | Each part is asked of the disk; at the end an error of the system's | Refused before anything: "the path has N bytes; the longest path there is has 4096" | One thread: a path of 400 KB held it for over 15 seconds |
| `api`: a request over 65,536 characters with over 1,000 fields; `api.git` with over 4,096 `paths` | Looked at whole, before the question | Refused before the question | One thread |
| `api.deleteFolder`: a folder with over 10,000 folders in it | Deleted | Refused: "delete smaller ones" | One thread, before the question and after it |
| `api.code` actions: the diagnostics of one action; the lines when a name has many symbols in a file | All of them | The first 100; the first 20 and how many more | Neither the model nor one thread has use for a million |
| `api.code`: a language server that doesn't take the text after an edit of its command within `request` | The command waits for ever | The edit stays applied, and the command's later ones are refused | They would be made for the text before, and garble the file |
| `api.code`: a language server that sends another edit of the same file before it has the text that the one before left, without a version | Applied to the new text, whatever it was made for | Refused, and `code.refused` says so. With the right version, or for other files, it is applied | It would garble the file without a word |
| Skills, functions, commands, agents and mounts asked for with a request over 1 MB | The message for the field that is too large | "the request is larger than 1 MB" | One thread; nothing that large can be saved |
| Text with half a surrogate pair, saved as a skill, function, command or agent | An error after the user's yes; at times with some files written | Refused before the question: `"body" isn't valid Unicode text` | No file can hold it |
| `files.deny` of a project and the user's own agents, commands, functions and skills | The project's globs turn them off too, whether or not it is trusted | Only the user's own globs and the built-in ones do; a project's count for the project's definitions (D-309) | A repository doesn't decide what of the user's loads |
| Why a definition on the deny list doesn't load | `is on the deny list (files.deny), so it doesn't load` | Says whose list: `(files.deny in ~/.jharness/settings.json)`, `(files.deny in the project's .jharness/settings.json)` or the built-in one | The user has to find it |
| A glob of `files.deny` with over 1000 choices in braces, or choices of over 50,000 characters together, that matches a definition by its path in the workspace | Each choice is asked | Counts as one glob for the definition, which doesn't load | One thread |
| The length of a project's `files.deny` | No limit | At most 500 globs, 500 characters in one and 20,000 in all; more is an error in the settings (D-309) | It is matched before anyone trusts the project, and one thread does it |
| A name that starts with `\`, as the deny list reads it with `/` | A path from the disk's top, so `secrets/**` doesn't match `\secrets\x` | A path in the folder | Security: it is a file in the workspace |
| A session's saved state whose conversation has half a surrogate pair | Can't be written, so the session can't be resumed | Written with `?` in its place | A model's reply may end inside a pair |
| `agent.json` over 256 KB | Read | An error | One thread; the file may be a stranger's |
| A folder of functions, skills, commands, plugins or agents with over 10,000 entries (other names don't count), or over 100,000 names | Read whole | Nothing in it loads, and but for agents an error says so. The question whether to trust a project says it too; a project's folder stays out until the next start | One thread; a million files would hold it for a second before every block |
| A skill's files, where its folders hold over 100,000 names or 10,000 entries that aren't files | The first 200 of all | The first 200 of those looked at | One thread |
| A folder of commands or plugins that can't be listed | Nothing is said | An error says why | As for functions and skills |
| A question about deleting a file over 256 KB, or a function's old text in a diff | The whole text | Its size | One thread |
| Functions and skills: a link to nothing in the folder | No later change in the folder is seen | It is seen | The original can't tell the folder's state then |
| Functions and skills: a file changed to one of the same size and time | Isn't seen | It is | More is compared: which file it is and its last change of any kind |
| A project's extension or instruction file, or a mentioned file, swapped for a link between the check and the reading | Read through the link | Refused | Security: what is read is at the path that was checked |
| `@` mentions: over 1,000 different ones, one over 4,096 characters, or over 20 punctuation marks at a path's end | All are looked at, and each shorter form | The first 1,000; "File name too long"; 20 marks | One thread; a paste may have a million |
| A mentioned folder, or Tab completion in one, with over 10,000 entries the agent may see, or over 100,000 names | Read whole, and counted exactly | "… and N more" for those looked at, then "… and maybe others: the folder is too large to list" | One thread |
| Tab completion after `@` in a folder with over 200 matches | 200 as the disk gives them | The first 200 by name | It is the same each time |
| A plan the user approves after changing the mode while the question waited | The mode from before plan mode | The mode the user chose | It could be a looser one |
| A mount added or removed while someone else changes the settings file | Their change is lost | The file stays as they left it: an added mount lasts the session, and an error or the answer says that the file changed | It is the user's file |
| `/mount` list: a settings file with over 1,000 mounts | Each mount shown with where it is saved | One that only a later entry saves is shown as for the session | Each is asked of the disk |
| `/checks`: a check's answer whose exit code is text, such as `"0"` | Read as a number | The check failed | Only an agent's helpers could make such an answer |
| Plugins' display text: characters newer than Unicode 16 | Dropped | Shown | Bun's Unicode version is newer |
| A file whose name holds `\`, such as `secrets\prod.key` | Named with `/` in results and rules, so a file that lies elsewhere | Named as it is; a deny rule covers it when it covers either reading, for processes too | Such files come out of archives made on Windows |
| Esc between two requests of a turn, or between a reply and its code | The turn goes on until the next wait | It ends there | What the user stopped shouldn't act once more |
| Esc while files named with `@` are read, or commands load | Waits for the read | Stops it | The same |
| A turn after a model switch that waited for a compaction | The first request may be sent twice | Sent once | A mistake of the original's |
| A hooks folder that can't be listed, or has more than 10,000 entries | Nothing is said | The start says so, and no hook of it runs | A guard that is silently off is worse than none |
| An agents folder that can't be listed | Nothing is said | It is named among the agents that didn't load | The same |
| Hooks of several agents at the same moment | One after the other in one isolate | Each call in a process of its own, so at once | Each run of agent code has its own process (D-301) |
| Reloading extensions while agents work | Waits for the main agent's turn | Waits for that and for the blocks that all agents run now, and new blocks wait for the reload. A block whose question is held doesn't count; one that waits for a connection's question does, until its call's time limit. The reload says for whom it waits | No block sees half of the old and half of the new, and neither blocks that overlap nor an unanswered question put it off |
| A command's file that asks for the commands while they load | Waits for itself | An error that says so | It would never end |
| Command line: `@FILE` arguments | Read more arguments from the file | A plain argument | Only the Java parser had them; a prompt such as `@README.md` was taken for one |
| Crash reports | Name the Java version and thread | Name Bun's version, and `main` or what ran | Another runtime |
| The `api.call` event's contract | `folders` is sent but isn't in `contracts/events` | It is in the schema | A gap in the original's file |
| Subagents: a hook that asks something during a background subagent's or a plugin's call | Asked in the terminal at once, as if by main | Held with that agent's own questions, and it names the hook. A no to it doesn't count as one of the three that silence a plugin | Nobody watches those calls; the hook is the user's |
| Subagents and plugins: the browser's answer to a held question | Names the agent, and answers whatever it asks by then | Names the question too; one that is over is refused: "That question of NAME is over; it asks another one now." | Security: a yes given as one question runs out would go to the next |
| Subagents and plugins: several connections to one host while the first one's question waits | Each asks | The first yes answers all of the same agent | It is the same question |
| Plugins: a connection of a process that a removed plugin left behind | Asked in the terminal as main's, with "always" | Refused | Security: nobody owns it |
| Subagents: a custom main agent's subagent that saves an agent | May give it methods that main itself may not use, after the user's yes | Held to what both main and the subagent may use | No agent has more rights than the one that started it |
| Subagents: the block that waits for one ends for another reason than Esc, such as its process dying | The subagent goes on | It ends too | Nothing may go on in the name of a run that is over |
| Subagents: a question about a connection of a background subagent's process, asked after its turn | `/answer` and the browser don't find it, until its time is over | They answer it as any other; it ends when the subagent is closed | Someone has to be able to answer it |
| Subagents and plugins: two questions of one at the same moment, such as for two connections | The later one takes the place of the first | One after the other, each within its own time | An answer could go to the wrong one |
| Subagents and plugins: the browser answers while the terminal asks | "Already answered in the terminal." | "NAME's question is being asked in the terminal; answer it there." | It isn't answered yet |
| Subagents: `http.request` and `http.response` of `api.http` and `api.fetch` in a subagent or a plugin | Carry main's name | Carry its own | The log says who sent it |
| Subagents: the card's reply line, when the first 64 KB of a reply hold no text | The first line after them | Empty | One thread |
| Plugins: turned off in the middle of a run | The run goes on, its calls too, and what it returns counts | The run ends and changes nothing | The user said stop |
| Plugins: a run cut short by a reload or the session's end | `plugins.failed` with "interrupted" | Only `plugins.ran` | It didn't fail |
| Plugins: events for one run | Up to 200, however long | Up to 200, and no more once they pass 1 MB; the rest go to the next run | One message to the engine has a limit |
| Plugins: actions the user picked that wait for a run | Any number | 100, then the pick is refused | Nothing may fill the memory |
| Plugins: a plugin silenced by three refused questions, with others already waiting | Those are still asked | Refused | Silenced is silenced |
| The saved state of a fork that had no turn yet: `profile` | `null` | The profile the session runs with | Set a moment too late in the original; its next turn writes it |
| Terminal UI: a key's sequence that nothing is bound to, such as F5 or Ctrl+Up | Its letters are typed as text, `[15~` | Nothing happens | Nobody means them |
| Terminal UI: arrow keys in the sequence of the terminal's other mode | Only the one of the mode that was asked for; else `[B` is typed | Both | Some terminals ignore the mode |
| Terminal UI: `!!`, `!$`, `!TEXT`, `^A^B` and the like in what is sent, and before Tab | Replaced from the history, as in a shell | Sent as typed | A prompt is text: "!!" in it means "!!" |
| Terminal UI: a backslash in what is sent | Dropped: `\d+` goes as `d+` | Sent as typed. `/mount` and `/unmount` still read `\ ` as a space, as Tab writes it | Patterns and Windows paths reached the model wrong |
| Terminal UI: Tab on `@` and a name with a space | `@my\ file.txt`, of which only `@my` is looked up | `@"my file.txt"`, which is attached | The form that a mention takes |
| Terminal UI: Ctrl-Z at the prompt | Does nothing | Stops the program as in a shell; `fg` brings the prompt back with what was typed | A shell's job control |
| Terminal UI: JLine's vi mode, its editor, `find`, character info and its other widgets that no key of JHarness's help names | There, some bound | Left out | Not JHarness's |
| Terminal UI: a list of completions longer than the screen | The first screenful, then nothing | Shown whole, as output | What is offered can be read |
| Terminal UI: a window that gets narrower | Pieces of the old rule stay under the prompt; a line of the conversation above it may go | The prompt's rows are taken away whole | The original counts the rows as they were before the terminal wrapped them again |
| Terminal UI: typed text wider than the window | Each row ends with a line end | The terminal wraps it | Copied, it is one line again |
| Terminal UI: characters in the input that don't show: C1 controls, DEL, bidi controls, spaces without a width, tags | Written to the terminal, or left out | Shown by number, `\u202e`, `\x9b`, `\u{e0041}`; joiners and variation selectors stay as they are, as letters and emoji need them | What is sent should be what is seen |
| Terminal UI: a paste with Windows line ends | Each becomes two line ends | One | A mistake of the original's |
| Terminal UI: a question that comes up while something is pasted | What is left of the paste is typed into the question, and a `y` with its line end answers it | It waits for the end of the paste, however long that pauses, and the paste comes back in the prompt | Security: nothing typed before a question may answer it |
| Terminal UI: keys typed while the program starts | Lost | Kept for the first prompt, where Enter sends; when a question comes first, they are text in the prompt after it | No typed key is lost (D-190), and none answers a question that didn't show yet |
| Terminal UI: a question that a terminal which stopped reading lost, with over 8 MB of output waiting | Can still be answered, unseen | Asked again; no answer counts until all of the question went out. The status and the prompt are drawn anew too | Security: nobody can approve what they didn't see |
| Terminal UI: the window is closed at the trust question | Saved as "not trusted" | Nothing is saved, and the next start asks again. Ctrl-C and Ctrl-D still mean no | Nobody answered |
| Terminal UI: the end on a terminal that takes nothing for 2 s | What gives it back waits behind the rest, and may never come | The rest is dropped for it | The shell gets a terminal that works |
| Terminal UI: line ends in a question's summary, in the names of agents and folders | Left out, or a line of their own | Shown as `\n` | Security: a name can't look like a question of JHarness's |
| Terminal UI: questions of subagents and plugins | The agent is named when `/answer` or `/switch` asks | Always named | Who asks is part of the question |
| Terminal UI: a file, plan or diff over 256 KB in a question | Whole | Without its middle, and it says how much | It would hold the terminal for long |
| Terminal UI: Shift+Tab while a question is asked | The mode changes, and the main prompt is drawn in the question's place, though the question goes on | The question stays | A mistake of the original's |
| Terminal UI: Esc or Ctrl-C while a command of the user's own or `/compact` runs | Nothing, until it ends by itself | Ends it | Nothing should run that can't be stopped |
| Terminal UI: Ctrl-C while a session opens | Ends the program at once | In order, with 130: what was started ends | Nothing is left behind |
| Terminal UI: an Esc just before a turn starts, or as one ends with a message queued | May stop the turn that comes next | Stops only the turn that ran when the key came in | The user meant that one, or none |
| Terminal UI: the trust question when a folder of the project can't be listed | Not said | It names the folders, and a yes isn't kept, so the next start asks again | Nobody could see what is in them |
| Terminal UI: `/extensions reload` while agents work | "… when this turn ends" | Names the agents it waits for too | It waits for them |
| Terminal UI: a crash report's line while the screen is up | Written over it | A line above the prompt | One screen, one writer |
| `--replay` with `--home` | The model keys come from the user's own `~/.jharness/secrets` | From the home that was given | A test must not find real keys |
| A turn that background replies started, and that fails in a `-p` run | The raw error | The words that the prompt's own turn has, such as what to check | The user can do something with those |
| Command line: `--help=false`, `--version=false` | Show the help or the version | Count as not given | It is what they say |
| Command line: a number in hexadecimal, as in `--max-cost=0x1p3` | Read | Refused as not a number | Only Java writes numbers so |
| Command line: a lone `-` | `Unmatched argument` | `Unknown option` | Another parser; both are usage errors |
| `jharness log`, `usage`: a line that isn't UTF-8 | Ends the command with `Input length = 1` | The line counts as not JSON, the others show | One torn write shouldn't hide a session |
| `jharness log`, `usage`: a log named after a time that doesn't exist, such as month 13 | Ends the command | Left out, as other files there | A file that JHarness didn't write shouldn't hide the sessions |
| `jharness log`: a reader that goes away (`\| head`) | The rest is still made | It ends, with the same exit code | A log may be large |
| `jharness view`: a terminal that reads too slowly | What waits for it is kept without a limit | Past 200,000 events, the rest isn't printed, and a line says how many | Bounded memory |
| `jharness tools` when `trusted.json` isn't JSON | A stack trace, exit code 1 | The same message as a line, exit code 2; only for `list` and `show`, which need it | As the other commands do |
| `jharness models pull`: a server that stops sending | Waits for ever | Ends after 60 seconds without a byte | It could never end by itself |
| `jharness models pull` ended by Ctrl-C or a signal | Leaves the part that was downloaded in the models folder | Takes it away | It would never be used |
| Letters of options together that end in `=`, such as `view -qh=` | Takes the next argument as the value | The same as without the `=`, as `-h=` alone does in both | Nobody writes it |
| Numbers of options in digits other than 0 to 9 | Read | Refused, as other text | The same |
| A session that is open in another jharness | Opened again, by `--resume` too: both number their turns, copies and saved states alike, so `/undo` in one can write the other's text and say "restored" | Refused: "session … is open in another jharness", and `--fork` goes on from a copy. 0.0.4 doesn't know the lock, so it can still open a session that this program has. Without locks in the file system there is a notice | Data loss |
| A session that is resumed | From the state that was read when it was looked for | From the state when it is this program's | Another program may have ended a turn in between |
| A saved copy for `/undo` whose number is taken | Replaces the one that is there | Takes the next number | The same |
| A project's `network.rules` of more than 128 KB, about 6,000 lines | Read, however long it takes | Refused with "is larger than 128 KB". The user's own file has no limit | Each start and reload reads it in one go, on the one thread |
| Browser: an answer to a subagent's question | Names the agent: the answer counts for whatever it asks by then, and the page went on showing the old question when a new one took its place | Names the question that was shown; one that is over is refused with who answered. The page's own file sends the id | A yes must be for what the user saw |
| Browser: whose question it is | Said for background subagents only | Also for one that works inside the main agent's step | The same |
| Browser: a question's words | As they are | Control characters, and those that reorder text, are shown as codes, as in the terminal | The page would hide or reorder them |
| Browser: Undo while background subagents run | Goes on | Refused until they end, as Rewind and Compact | It would race what they write |
| Browser: Stop while one of the user's commands runs for the page and no turn does | "No turn is running." | Stops the command | A script that hangs had nothing else to stop it |
| Browser: the state while the user's commands are read, whose scripts may take long | Waits for them | After 0.3 s it is sent with the commands as they were read last | Questions don't wait for a script |
| Browser: the user's commands | In the folder's order | By name | The folder's order is chance |
| Dictation from the browser: a page that goes away | Its recording is dropped at the next request | After 30 seconds by itself | No audio stays in memory |
| Dictation from the browser: a second `stop` while the first one runs | Gives the same text, and logs it twice | Refused: the recording is stopping | One end for each recording |
| Dictation: what whisper-cli writes | All of its text file, also through a link | Up to 256 KB of a plain file, without control characters | It runs in the sandbox, and may have written anything |
| Dictation: where it records | In the program itself, a thread waits for the sound system | In a process of its own (`jharness __record`), which gets no key of the environment and ends with JHarness; one that a sound system holds is ended by the kernel after 15 s at most | There is one thread, and a stuck sound server held it, with Esc and signals |
| Dictation: a microphone that takes long to open | `recording` from the start, for as long as it takes | After a second `opening the microphone · 3s · Esc cancels`; Esc gives it up, and so does JHarness after 10 seconds | The user would speak to nobody |
| Browser: Stop while a command's file is still read | "No turn is running." | Stops the command | The file's own code may hang too |
| `install.sh`: what is checked | The attestation's tag, when a version is named | That `release.yml` built it on `master`, and that the archive says it is the version that was named | Releases are built before there is a tag |
| `install.sh`: a folder in a program's place, or a copy that fails | The program goes into the folder; `.new` files stay | Installs nothing; nothing stays | A half install looks like a whole one |
| Dictation: ALSA's own messages | On stderr, across the screen | Left out; the reason is in the notice | They garble the prompt |
| Release archives | `jharness`, `jharness-model-helper` | `jharness-engine` too, and `sbom.cdx.json`; `install.sh` puts both programs in place or none | D-301; the bill of materials was inside the binary |
| Browser: an answer to a question that a stop ended while the terminal asked it | "Already answered in the terminal: no." | "That question was stopped." | Nobody answered it |
| The session log on a busy disk | Each event is forced to the disk before anything goes on; a thread waits, and the prompt goes on | Each event is written at once, and forced to the disk right after, beside the work and once for all that came meanwhile; at the end the program waits for it. Only a power cut can lose the last events, no crash | There is one thread, and on a disk that others keep busy every event held up the keys, Esc too, for a quarter of a second |
| Processes that a killed jharness leaves (`kill -9`, a crash) | On Linux a tool that was just starting runs on, and a bubblewrap can wait for ever, which only `kill -9` ends; on macOS all that ran goes on | A small process beside jharness, `jharness __guard`, ends them within moments and then itself. It uses about 6 MB and no time while it waits | bubblewrap's `--die-with-parent` counts only once it is set, and macOS has nothing like it |
| `/undo` with something after it, such as `/undo 1` or `/undo force` | Undoes the last turn, whatever it says; `--force` counts anywhere in it | `Usage: /undo [--force]`, and nothing is undone | An undone turn can't be had back (release test, F-03) |
| The status line after `/undo` and `/rewind` | The size of the conversation before it, until the next request | The size that `/context` says | Release test, F-04 |
| `/copy` and a code block that the reply didn't close | Unknown until the next message; `/copy code` takes the one before | Known when the turn ends | It put the wrong text on the clipboard (release test, F-05) |
| The waiting line's row | Goes at the next frame, up to 0.1 s after the wait; it stays empty under a prompt that was drawn meanwhile | Goes before a reply and before the turn's end are printed; between two steps as in the original | Release test, F-08 |
| Notices of a queued message and of subagents | Broken by the terminal, inside a word | Broken between words | As other notices (release test, F-07) |
| `/network allow https://HOST`, also in a rules file | "bad port", or "Invalid IP address literal: https:" | "give the host alone, without https:// and a path" | Release test, F-09 |
| `jharness -p` with an empty prompt | Sent to the model, whose server refuses it | "the prompt after -p is empty", exit code 2 | A script's unset variable (release test, F-10) |
| Linux where bubblewrap is missing or can't start | The agent's code runs, and only processes are refused | A notice at the start, on stderr with `-p`, says that no agent code can run and why; each step says it too | The engine is a process in bubblewrap (D-301; release test, F-12) |
| "cannot save the session" and the session log's notices after a reply | On the reply's last line | On a line of its own | Release test, F-16 |
| A host that no rule refuses and that has no address, such as without a network | "blocked by the network rules", 403, `network.blocked`; a model's request isn't tried again | 502, and `network.failed` says "cannot resolve HOST"; a model's request is tried again | No rule did it (release test, F-13) |
