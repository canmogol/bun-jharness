// The host's calls into the C library that Bun has no function for.
import { dlopen, FFIType, read, toArrayBuffer, type Pointer } from "bun:ffi";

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
