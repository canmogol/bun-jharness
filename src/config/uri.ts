// A URL as java.net.URI reads it, which decides what baseUrl and a git remote may be: stricter than the URL class, which
// repairs what it is given, so that what is checked and what is used could differ.
export interface Uri {
  readonly scheme: string | null;
  readonly userInfo: string | null;
  /** Null when there is none, or when it isn't a server's name, such as my_host. An IPv6 address has its brackets. */
  readonly host: string | null;
  /** -1 when there is none. */
  readonly port: number;
  readonly path: string;
}
/** An escaped byte, or a character beyond ASCII that is neither a control character nor a space. */
const OTHER = String.raw`%[0-9a-fA-F]{2}|[^\0-\x9f\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]`;
const only = (chars: string): RegExp => new RegExp(`^(?:[a-zA-Z0-9_.!~*'()${chars}-]|${OTHER})*$`);
const PATH = only(":@&=+$,;/"), URIC = only(String.raw`;/?:@&=+$,\[\]`), REGISTRY = only("$,;:@&=+"), USER = only(";:&=+$,"), SERVER = only(String.raw`;:&=+$,@\[\]%`);

const LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", BYTE = "0*(?:[0-9]{1,2}|1[0-9]{2}|2[0-4][0-9]|25[0-5])";
const IPV4 = new RegExp(`^${BYTE}(?:\\.${BYTE}){3}$`);
/** One label, or several of which the last starts with a letter. */
const NAME = new RegExp(`^(?:${LABEL}|(?:${LABEL}\\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?)\\.?$`, "i");

function isIpv6(s: string): boolean {
  const halves = s.split("::").map(h => h === "" ? [] : h.split(":"));
  let bytes = 0;
  for (const half of halves) for (const [i, group] of half.entries()) {
    if (/^[0-9a-f]{1,4}$/i.test(group)) bytes += 2;
    else if (IPV4.test(group) && half === halves.at(-1) && i === half.length - 1) bytes += 4;
    else return false;
  }
  return halves.length === 1 ? bytes === 16 : halves.length === 2 && bytes < 16;
}
/** The server an authority names, or null when it doesn't have that form. */
function server(authority: string): Pick<Uri, "userInfo" | "host" | "port"> | null {
  const [, user, rest = ""] = /^(?:([^@]*)@)?(.*)$/s.exec(authority)!, m = /^(\[([^\]%]*)(?:%[a-zA-Z0-9_.]+)?\]|[^:]*)(?::([0-9]*))?$/.exec(rest);
  if (!m || user !== undefined && !USER.test(user)) return null;
  const host = m[1]!, port = m[3] ? Number(m[3]) : -1;
  if (m[2] !== undefined ? !isIpv6(m[2]) : !IPV4.test(host) && !NAME.test(host)) return null;
  return port < 2 ** 31 ? { userInfo: user ?? null, host, port } : null;
}

/** The parts of a URI, or null when it isn't one. */
export function parse(s: string): Uri | null {
  const [, scheme = null, authority, path = "", query, fragment] = /^(?:([^/?#:]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/s.exec(s)!;
  const none = { scheme, userInfo: null, host: null, port: -1, path };
  if (scheme !== null && !/^[a-z][a-z0-9+.-]*$/i.test(scheme) || !URIC.test(query ?? "") || !URIC.test(fragment ?? "")) return null;
  if (scheme !== null && authority === undefined && !path.startsWith("/")) return (path !== "" || query !== undefined) && URIC.test(path) ? { ...none, path: "" } : null;
  if (!PATH.test(path) || authority === "" && path === "" && query === undefined && fragment === undefined) return null;
  if (!authority) return none;
  // An escape that isn't one is refused, but for what follows a bracket.
  if (/%(?![0-9a-fA-F]{2})/.test(authority.replace(/\[.*$/s, ""))) return null;
  const found = SERVER.test(authority) ? server(authority) : null;
  return found ? { ...none, ...found } : REGISTRY.test(authority) ? none : null;
}
