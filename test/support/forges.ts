// The git hosts' adapters in small, until net's are there: what git operations read of each, and which repository a remote names.
import type { Forge, ForgeRepo, Forges } from "../../src/process/forge.ts";

const basic = (user: string) => (token: string): string => "Basic " + Buffer.from(`${user}:${token}`).toString("base64");
const forge = (kind: string, product: string, hosts: string[], permissions: string, tokenNeeds: string, more: Partial<Forge> = {}): Forge =>
  ({ kind, product, noun: "pull request", mark: "#", hosts, noDrafts: null, permissions, tokenNeeds, gitAuthorization: basic("x-access-token"), ...more });

export const GITHUB = forge("github", "GitHub", ["github.com"], "Pull requests: read and write",
  "A fine-grained GitHub token needs Pull requests: read and write, and Contents: read and write (for the push before it) on the repository.");
export const GITLAB = forge("gitlab", "GitLab", ["gitlab.com"], "the api scope and the Developer role",
  "A GitLab personal, group or project access token needs the api scope.", { noun: "merge request", mark: "!" });
export const GITEA = forge("gitea", "Gitea", [], "the write:repository scope", "A Gitea access token needs the write:repository scope.",
  { noDrafts: "Gitea's API has no draft pull requests: open it without draft, with a title such as \"WIP: …\"" });
export const FORGEJO = forge("forgejo", "Forgejo", ["codeberg.org"], "the write:repository scope", "A Forgejo access token needs the write:repository scope.");
export const BITBUCKET = forge("bitbucket", "Bitbucket Cloud", ["bitbucket.org"], "the write:pullrequest:bitbucket scope",
  "A Bitbucket Cloud API token needs the write:pullrequest:bitbucket scope.",
  { gitAuthorization: basic("x-token-auth") });
export const DATA_CENTER = forge("bitbucket-datacenter", "Bitbucket Data Center", [], "Repository write permission",
  "A Bitbucket Data Center HTTP access token (personal, project or repository) needs Repository write permission.", { gitAuthorization: t => "Bearer " + t });
const ALL = [GITHUB, GITLAB, GITEA, FORGEJO, BITBUCKET, DATA_CENTER];

const no = (why: string): never => { throw new RangeError(why); };
function remote(url: string): { ssh: boolean; host: string; path: string[] } {
  const m = /^(https|ssh):\/\/(?:([^@/]*)@)?([^:/]+)(?::([0-9]+))?\/(.*)$/.exec(url)
    ?? (url.includes("://") ? null : /^()(?:([^@:/]*)@)?([^:/]+)()?:(.*)$/.exec(url));
  if (!m) return no("the remote isn't an https://, ssh:// or USER@HOST:PATH URL");
  const ssh = m[1] !== "https", path = m[5]!.replace(/\/$/, "").replace(/\.git$/, "").split("/");
  if (m[2]?.includes(":") || !ssh && m[2] !== undefined) no("the remote's URL has a user name or password in it");
  if (path.some(p => !/^[A-Za-z0-9_.~+-]{1,255}$/.test(p))) no("the remote's path has a part that isn't a plain name");
  return { ssh, host: m[3]!.toLowerCase() + (ssh || !m[4] || m[4] === "443" ? "" : ":" + m[4]), path };
}
/** The built-in hosts, and others by kind, as the user's git.hosts names them. */
export function forges(hosts: Record<string, string> = {}): Forges {
  const all = new Map(ALL.flatMap(f => f.hosts.map(h => [h, f] as const)).concat(Object.entries(hosts).map(([h, k]) =>
    [h, ALL.find(f => f.kind === k)!] as const)));
  return {
    forHost: h => all.get(h) ?? null,
    find(url) {
      const { ssh, host, path } = remote(url);
      const f = all.get(host) ?? no(`pull requests need a https://github.com/OWNER/REPO remote, or one on a host the user names: "git": {"hosts": {"${host}": "KIND"}} with KIND one of ${ALL.map(a => a.kind).join(", ")}`);
      const scm = f === DATA_CENTER && !ssh, of = scm ? path.slice(1) : path;
      if (f === GITLAB ? of.length < 2 : of.length !== 2 || scm && path[0] !== "scm") no(`${f.product} pull requests need another remote; one under a path isn't supported`);
      if (!of.every(p => /^~?[A-Za-z0-9_.-]{1,128}$/.test(p))) no("not a repository's name");
      return { forge: f, repo: { host, path: of } satisfies ForgeRepo };
    },
  };
}
