// Step C, dictation and native code in a finished program: records from ALSA's "null" device through bun:ffi (the machine has
// no sound card), and loads the Node-API module that the program carries inside.
import { dlopen, FFIType as T, ptr } from "bun:ffi";
import { constants as c, openSync } from "node:fs";
const out: Record<string, unknown> = {};
try {
  const { symbols: a } = dlopen("libasound.so.2", {
    snd_pcm_open: { args: [T.ptr, T.ptr, T.i32, T.i32], returns: T.i32 }, snd_pcm_set_params: { args: [T.ptr, T.i32, T.i32, T.u32, T.u32, T.i32, T.u32], returns: T.i32 },
    snd_pcm_readi: { args: [T.ptr, T.ptr, T.u64], returns: T.i64 }, snd_pcm_close: { args: [T.ptr], returns: T.i32 },
  });
  const handle = new BigUint64Array(1), pcm = new Int16Array(1600).fill(7);
  const open = a.snd_pcm_open(ptr(handle), ptr(Buffer.from("null\0")), 1, 0), pcmHandle = Number(handle[0]) as unknown as ReturnType<typeof ptr>;
  const set = a.snd_pcm_set_params(pcmHandle, 2, 3, 1, 16000, 1, 100000);
  const got = Number(a.snd_pcm_readi(pcmHandle, ptr(pcm), 1600));
  out["alsa"] = { open, set, frames: got, silence: pcm.every((x) => x === 0), close: a.snd_pcm_close(pcmHandle) };
} catch (e) { out["alsa"] = String(e); }
try {
  const native = require("./native/openat2.node") as { openat2(dir: number, name: string, flags: number): number };
  out["node-api"] = { inside: native.openat2(openSync("/etc", c.O_RDONLY), "hostname", 0) > 0, outside: native.openat2(openSync("/etc", c.O_RDONLY), "../etc/hostname", 0) };
} catch (e) { out["node-api"] = String(e); }
console.log(JSON.stringify(out));
