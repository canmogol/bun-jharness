// What starting a program needs of ToolDefinition; the rest is ported with the build tools.

/** A program name looked up on PATH. */
export const EXECUTABLE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

/** Executables a definition may never name: shells and programs that run another command (Article IV). */
export const REFUSED: ReadonlySet<string> = new Set([
  "sh", "bash", "dash", "zsh", "ksh", "mksh", "csh", "tcsh", "fish", "ash", "env", "sudo", "su", "doas", "xargs", "nohup", "nice", "timeout",
  "busybox", "script", "setsid", "chroot", "exec", "eval", "command", "stdbuf", "unbuffer", "watch", "strace", "ltrace", "gdb",
  // make runs each recipe line through /bin/sh -c (spec 118, D-152).
  "make", "gmake",
]);

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/**
 * Variables a definition may not set: the loader, the shell, the paths and the proxy wiring belong to JHarness. BUN_* is
 * the port's: the proxy bridge that starts the tool is a Bun program, and BUN_BE_BUN alone makes it the `bun` command, which
 * runs a script of package.json through a shell.
 */
const ENV_DENIED = new RegExp("^(?:LD_.*|DYLD_.*|PATH|HOME|TMPDIR|TMP|TEMP|LANG|LC_.*|IFS|ENV|BASH_ENV|BASH_FUNC_.*|SHELL|PS4|PROMPT_COMMAND|"
  + "JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|_JAVA_OPTIONS|JAVA_HOME|(HTTP|HTTPS|FTP|ALL|NO)_PROXY|(P?NPM)_CONFIG_(HTTPS?_)?PROXY|(P?NPM)_CONFIG_NOPROXY|"
  + "YARN_HTTPS?_PROXY|PIP_PROXY|CARGO_HTTP_PROXY|GIT_.*|SSH_.*|GNUPGHOME|NODE_OPTIONS|BUN_.*|"
  + "PYTHONSTARTUP|PYTHONPATH|PERL5OPT|PERL5LIB|RUBYOPT|RUBYLIB|XDG_.*)$", "i");

/** A variable a definition may set, and ProcessRunner may pass on. */
export const envNameAllowed = (name: string): boolean => ENV_NAME.test(name) && !ENV_DENIED.test(name);
