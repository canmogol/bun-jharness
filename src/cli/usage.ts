// Token use and cost (spec 049), added up from model.completed events.
import { rounded } from "../config/units.ts";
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
/** Dollars to four places. */
export const dollars = (n: number): string => "$" + rounded(n, 4);
