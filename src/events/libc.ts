// The host's calls into the C library that Bun has no function for.
import { dlopen, FFIType, ptr, read, toArrayBuffer, type Pointer } from "bun:ffi";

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

/**
 * macOS: moves the strings the environment was started with elsewhere and clears them and every argument but the program's
 * name, where the kernel lets any process of the same user read them. `environ` points at the copies from now on.
 */
export function clearStartBlock(): void {
  const { symbols: c } = dlopen("/usr/lib/libSystem.B.dylib", {
    _NSGetEnviron: { args: [], returns: FFIType.ptr },
    _NSGetArgv: { args: [], returns: FFIType.ptr },
    _NSGetArgc: { args: [], returns: FFIType.ptr },
    malloc: { args: [FFIType.u64], returns: FFIType.ptr },
    strdup: { args: [FFIType.ptr], returns: FFIType.ptr },
    strlen: { args: [FFIType.ptr], returns: FFIType.u64 },
  });
  const at = (p: number, i: number): Pointer => read.ptr(p as Pointer, i * 8) as Pointer;
  const got = (p: Pointer | bigint | null): Pointer => { if (!p) throw new Error("no memory"); return Number(p) as Pointer; };
  const clear = (s: Pointer): void => { const n = Number(c.strlen(s)); if (n > 0) new Uint8Array(toArrayBuffer(s, 0, n)).fill(0); };

  const environ = got(c._NSGetEnviron()), strings: Pointer[] = [];
  for (let old = at(environ, 0), s = at(old, 0); s; s = at(old, strings.length)) strings.push(s);
  // For the life of the process: libc keeps pointers into the copies.
  const copies = got(c.malloc(BigInt(8 * (strings.length + 1))));
  new BigUint64Array(toArrayBuffer(copies, 0, 8 * (strings.length + 1))).set([...strings.map(s => BigInt(got(c.strdup(s)))), 0n]);
  new BigUint64Array(toArrayBuffer(environ, 0, 8))[0] = BigInt(copies);
  strings.forEach(clear);
  const argc = read.i32(got(c._NSGetArgc()), 0), argv = at(got(c._NSGetArgv()), 0);
  for (let i = 1; i < argc; i++) clear(at(argv, i));
}
