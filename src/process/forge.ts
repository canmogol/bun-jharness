// What git operations need of the git hosts' adapters, which src/net holds (specs 172, 173, 200): which one serves a remote, what its
// product calls things, and how git sends it a token. An adapter there has all of a Forge's fields.
import { keysFor, type Target } from "../config/gitcredentials.ts";

export interface Forge {
  /** As git.hosts names it. */
  readonly kind: string;
  /** For messages: GitHub, GitLab. */
  readonly product: string;
  /** What the product calls it, and how it writes a number. */
  readonly noun: "pull request" | "merge request";
  readonly mark: "#" | "!";
  /** The hosts it serves without a git.hosts entry. */
  readonly hosts: readonly string[];
  /** Why a draft can't be opened and what to do instead; null when it can. */
  readonly noDrafts: string | null;
  /** The token's permissions, short, for a refused token. */
  readonly permissions: string;
  /** One sentence on what the token needs, for the message that says how to map one. */
  readonly tokenNeeds: string;
  /** The Authorization value that git sends with this host's token over https. */
  gitAuthorization(token: string): string;
}
/** A repository on a git host, as an adapter found it in a remote's URL. */
export interface ForgeRepo {
  /** In lower case, with a port when its web server isn't on 443; the token and git.hosts are keyed by it. */
  readonly host: string;
  /** OWNER, REPO; for GitLab GROUP, SUBGROUP..., PROJECT; for Bitbucket Data Center PROJECT, REPO without scm. */
  readonly path: readonly string[];
}
export interface Forges {
  forHost(host: string): Forge | null;
  /** A remote's adapter and repository; a RangeError says what is wrong with the URL, or which remotes work. */
  find(url: string): { readonly forge: Forge; readonly repo: ForgeRepo };
}

export const fullName = (r: ForgeRepo): string => r.path.join("/");
/** Everything before the repository's name: a GitLab group and its subgroups. */
export const namespace = (r: ForgeRepo): string => r.path.slice(0, -1).join("/");
/**
 * What git.credentials matches: HOST/OWNER/REPO for a two-part path, and HOST/GROUP (then HOST) for a longer one, so that a subgroup's
 * project never takes a sibling's token.
 */
export const target = ({ host, path }: ForgeRepo): Target => ({ host, owner: path[0]!, repo: path.length === 2 ? path[1]! : null });
/** The repository as a question names it: with its host unless the host is built in. */
export const shownRepo = (forge: Forge, repo: ForgeRepo): string => forge.hosts.includes(repo.host) ? fullName(repo) : `${repo.host}/${fullName(repo)}`;

/** Spec 114: the host whose git.credentials token opens pull requests, and the API it is sent to. */
export const GITHUB = "github.com";

/** The secret name to suggest for a host: GITHUB_TOKEN for github.com, GITLAB_TOKEN for gitlab.com. */
export const suggestedSecret = (host: string): string => host.split(/[.:]/, 1)[0]!.toUpperCase().replace(/[^A-Z0-9]/g, "_") + "_TOKEN";
/**
 * Spec 134: what the user does to map a token, with the exact keys for this target, where the secret goes, the token's permissions (`needs`,
 * a whole sentence) and the restart.
 */
export function setup(what: string, t: Target, needs: string): string {
  const [first, ...more] = keysFor(t), secret = suggestedSecret(t.host);
  const others = more.length === 0 ? "" : ` (or the key ${more.map(k => `"${k}"`).join(" or ")}${
    more.length === 2 ? ", for the owner's repositories or every repository on the host" : ", for every repository on the host"})`;
  return `${what}, and none is mapped for ${first}. The user (not the agent) sets one up: 1. add "git": {"credentials": {"${first}": "${secret}"}} to ~/.jharness/settings.json`
    + `${others}; 2. put ${secret}=<the token> in ~/.jharness/secrets (mode 0600) or in the environment; 3. restart JHarness, which reads settings and secrets only at start. ${needs}`;
}
const UNMAPPED = /^opening a (pull request|merge request) on [^ \t\n\v\f\r]+ needs a ([A-Za-z][A-Za-z ]{0,40}?) token, and none is mapped for ([^ \t\n\v\f\r]+?)\. /;
/** Spec 172: a pull request's "no token" message in parts: what it is called, the product and the target; null for any other message. */
export function unmapped(message: string | null): { readonly noun: string; readonly product: string; readonly target: string } | null {
  const m = UNMAPPED.exec(message ?? "");
  return m && { noun: m[1]!, product: m[2]!, target: m[3]! };
}
/** Spec 134: the target a GitHub pull request's "no token" message names, or null for any other message. */
export function unmappedGithubTarget(message: string | null): string | null {
  const u = unmapped(message);
  return u?.product === "GitHub" ? u.target : null;
}
