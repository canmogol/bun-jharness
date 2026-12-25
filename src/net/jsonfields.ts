// Fields of an answer or an action's detail, read as the original's JSON library reads them: one that is missing or of another
// kind has a default instead of an error.
type Step = string | number;
/** A field, or an item of a list, some levels down; undefined when it isn't there. */
export function at(v: unknown, ...path: Step[]): unknown {
  for (const p of path) v = typeof v === "object" && v !== null && Object.hasOwn(v, p) && Array.isArray(v) === (typeof p === "number")
    ? (v as Record<Step, unknown>)[p] : undefined;
  return v;
}
/** Text, or a number or a boolean as text; else `otherwise`, and "" for a list or an object. */
export const asText = (v: unknown, otherwise = ""): string => v === undefined || v === null ? otherwise : typeof v === "object" ? "" : String(v);
export function asInt(v: unknown): number {
  const n = typeof v === "boolean" ? Number(v) : typeof v === "string" && /^[+-]?[0-9]+$/.test(v.trim()) ? Number(v) : typeof v === "number" ? v : 0;
  return Math.trunc(n) | 0;
}
export const asBool = (v: unknown, otherwise = false): boolean => typeof v === "boolean" ? v : typeof v === "number" ? Math.trunc(v) !== 0
  : typeof v === "string" && ["true", "false"].includes(v.trim()) ? v.trim() === "true" : otherwise;
/** Only text; "" for anything else. */
export const str = (v: unknown): string => typeof v === "string" ? v : "";
/** The items of a list, or the values of an object; none for anything else. */
export const items = (v: unknown): unknown[] => typeof v === "object" && v !== null ? Object.values(v) : [];
