// Token use and cost (spec 049), added up from model.completed events.
import { double, Num, type Fields } from "../events/json.ts";
import { grouped } from "../agent/javatext.ts";
import { asCount, asText } from "../net/jsonfields.ts";
import { eachEvent } from "./logevents.ts";
import { textTable } from "./table.ts";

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

/** Half up on the shortest digits that give the number, as Java's %.4f: toFixed takes the exact value, which for 0.00015 is just below. */
function fixed(n: number, places: number): string {
  const [digits = "", exponent = "0"] = n.toExponential().split("e"), [whole = "", part = ""] = digits.split("."), more = part.length - Number(exponent) - places;
  let units = BigInt(whole + part);
  if (more <= 0) units *= 10n ** BigInt(-more); else { const by = 10n ** BigInt(more); units = (units + by / 2n) / by; }
  const one = 10n ** BigInt(places);
  return `${(units / one).toLocaleString("en-US")}.${String(units % one).padStart(places, "0")}`;
}
/** Four places below a dollar, two from there. */
export const dollars = (d: number): string => "$" + fixed(d, d < 1 ? 4 : 2);
/** Always four places, as --max-cost's end is told. */
export const exactDollars = (d: number): string => "$" + fixed(d, 4).replaceAll(",", "");
/** $0.0123 or $4.56; - without a price; with a + when some requests had none. */
const costText = (t: Tally): string => t.requests > t.unpriced ? dollars(t.cost) + (t.unpriced > 0 ? "+" : "") : "-";

/** A session's use, in all and by agent in the order they first asked a model. */
export class Usage {
  readonly total = new Tally();
  readonly agents = new Map<string, Tally>();
  add(type: string, agent: string, body: Fields): void {
    if (type !== "model.completed") return;
    this.total.add(body);
    const who = agent === "" ? "main" : agent;
    let t = this.agents.get(who);
    if (!t) this.agents.set(who, t = new Tally());
    t.add(body);
  }
  /** That of a session's log, or an error when it can't be read. */
  static async ofLog(path: string): Promise<Usage> {
    const u = new Usage();
    await eachEvent(path, e => u.add(asText(e["type"]), asText(e["agent"], "main"), e));
    return u;
  }
}
/** A row for each key, and one for all of them when there are several. */
export function usageTable(first: string, rows: ReadonlyMap<string, Tally>, total: Tally): string[] {
  const row = (name: string, t: Tally): string[] => [name, ...[t.requests, t.input, t.output, t.cacheRead, t.cacheWrite].map(grouped), costText(t)];
  return textTable([first, "REQUESTS", "INPUT", "OUTPUT", "CACHE-READ", "CACHE-WRITE", "COST"], ...[...rows].map(([k, t]) => row(k, t)), ...rows.size > 1 ? [row("total", total)] : []);
}
/** What INPUT counts, and how to give requests a price. */
export const usageNotes = ({ unpriced }: Tally): string[] => ["INPUT is the whole prompt, cached tokens included.", ...unpriced === 0 ? [] : [unpriced === 1
  ? '1 request has no price: set "price" in its model profile, in US dollars per million tokens.'
  : `${unpriced} requests have no price: set "price" in their model profiles, in US dollars per million tokens.`]];
