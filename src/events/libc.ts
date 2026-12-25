// The one call of the C library that the host needs and Bun has no function for.
import { dlopen, ptr } from "bun:ffi";

let make: ((at: Int32Array) => number) | null = null;

/**
 * A pipe: the end to read, then the end to write. Bun's own "pipe" for a child is a socket pair, and a program can't open a
 * socket by name: `echo x > /dev/stdout` fails there, and one end can't take both stdout and stderr.
 */
export function pipe(): [read: number, write: number] {
  if (make === null) {
    if (process.platform === "darwin") {
      // No pipe2. Bun starts children there with every other descriptor closed (POSIX_SPAWN_CLOEXEC_DEFAULT).
      const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", { pipe: { args: ["ptr"], returns: "i32" } });
      make = at => symbols.pipe(ptr(at));
    } else {
      const { symbols } = dlopen("libc.so.6", { pipe2: { args: ["ptr", "i32"], returns: "i32" } });
      make = at => symbols.pipe2(ptr(at), 0o2000000); // O_CLOEXEC
    }
  }
  const at = new Int32Array(2);
  if (make(at) !== 0) throw new Error("cannot make a pipe: too many open files");
  return [at[0]!, at[1]!];
}
