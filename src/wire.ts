// Frames between host and worker: 4 bytes of length, 1 byte of type, then UTF-8. The host trusts none of it.
export const enum Kind { Ready = 82, Call = 67, Output = 79, Done = 68, Job = 74, Answer = 65 }

export const MB = 1 << 20;
export const MAX_FRAME = 32 * MB; // the largest api argument is writeFile's 10 MB, which JSON can make longer
export const MAX_RESULT = 4 * MB;

export interface Job {
  code: string;
  parseOnly: boolean;
  outputLimit: number;
  functions: { name: string; code: string }[];
  /** For the tests of step A4: code that runs outside the context, with all of Bun in its hands. */
  owned: boolean;
}

export interface Done { ok: boolean; value: string | null; error: string; line: number }

export function frame(kind: Kind, text: string): Buffer {
  const n = Buffer.byteLength(text);
  const b = Buffer.allocUnsafe(5 + n);
  b.writeUInt32LE(n, 0);
  b[4] = kind;
  b.write(text, 5);
  return b;
}
