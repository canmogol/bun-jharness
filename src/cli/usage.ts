// Token use and cost (spec 049), added up from model.completed events.
import { double, Num, type Fields } from "../events/json.ts";
import { asCount } from "../net/jsonfields.ts";

/** One agent's numbers, or all of them. */
export class Tally {
  requests = 0;
  input = 0;
  output = 0;
  cacheRead = 0;
  cacheWrite = 0;
  cost = 0;
  /** Requests of a profile that sets no price. */
  unpriced = 0;
  add(b: Fields): void {
    this.requests++;
    this.input += asCount(b["inputTokens"]);
    this.output += asCount(b["outputTokens"]);
    this.cacheRead += asCount(b["cacheReadTokens"]);
    this.cacheWrite += asCount(b["cacheWriteTokens"]);
    if (typeof b["costUsd"] === "number") this.cost += b["costUsd"]; else this.unpriced++;
  }
  json(): Fields {
    return { requests: this.requests, inputTokens: this.input, outputTokens: this.output, cacheReadTokens: this.cacheRead, cacheWriteTokens: this.cacheWrite,
      ...this.requests > this.unpriced && { costUsd: new Num(double(millionths(this.cost)), false) }, unpricedRequests: this.unpriced };
  }
}
/** Dollars to six places, as they go into JSON. */
export const millionths = (dollars: number): number => Math.round(dollars * 1e6) / 1e6;
/** Dollars to four places, half up on the shortest digits that give the number, as Java's %.4f: toFixed takes the exact value, which for 0.00015 is just below. */
export function dollars(n: number): string {
  const [digits = "", exponent = "0"] = n.toExponential().split("e"), [whole = "", part = ""] = digits.split("."), places = part.length - Number(exponent);
  let units = BigInt(whole + part);
  if (places <= 4) units *= 10n ** BigInt(4 - places);
  else { const by = 10n ** BigInt(places - 4); units = (units + by / 2n) / by; }
  return `$${units / 10_000n}.${String(units % 10_000n).padStart(4, "0")}`;
}
