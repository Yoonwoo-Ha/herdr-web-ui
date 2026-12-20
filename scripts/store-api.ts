/**
 * What the store release workflows (.github/workflows/ios-testflight.yml and android-play.yml) share when they call App
 * Store Connect and Google Play: a signed JWT, a JSON request with a deadline whose failure names the endpoint and the
 * status but never a credential, the step outputs GitHub reads, how an X.Y.Z version moves past a store's, and the
 * check that the tag being shipped is still the newest release.
 */
import { createPrivateKey, sign } from "node:crypto";
import { appendFileSync } from "node:fs";

export class StoreApiError extends Error {
  constructor(readonly status: number, readonly endpoint: string, readonly body: string) {
    super(`${endpoint} returned HTTP ${status}: ${body.slice(0, 2000)}`);
    this.name = "StoreApiError";
  }
}

const base64url = (value: Buffer | string): string => Buffer.from(value).toString("base64url");

/** A JWT signed with `pem`: ES256 for App Store Connect, RS256 for a Google service account. */
export function signJwt(alg: "ES256" | "RS256", pem: string, claims: Record<string, unknown>, header: Record<string, string> = {}): string {
  const unsigned = `${base64url(JSON.stringify({ alg, typ: "JWT", ...header }))}.${base64url(JSON.stringify(claims))}`;
  const key = createPrivateKey(pem);
  const signature = alg === "ES256" ? sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }) : sign("sha256", Buffer.from(unsigned), key);
  return `${unsigned}.${base64url(signature)}`;
}

export interface JsonRequest extends Omit<RequestInit, "signal"> {
  timeoutMs?: number;
}

/** Sends one request and returns its JSON body, or null for an empty one (204); any other status throws StoreApiError. */
export async function requestJson<T>(url: string, { timeoutMs = 60_000, ...init }: JsonRequest = {}): Promise<T | null> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  if (!response.ok) throw new StoreApiError(response.status, `${init.method ?? "GET"} ${new URL(url).pathname}`, text);
  return text === "" ? null : (JSON.parse(text) as T);
}

/** Hands `values` to later steps as this step's outputs ($GITHUB_OUTPUT), or prints them when run by hand. */
export function writeOutputs(values: Record<string, string>): void {
  const bad = Object.entries(values).find(([, value]) => /[\r\n]/.test(value));
  if (bad) throw new Error(`The output ${bad[0]} holds a line break, which a step output cannot carry`);
  const lines = Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join("");
  const file = process.env["GITHUB_OUTPUT"];
  if (file) appendFileSync(file, lines);
  else process.stdout.write(lines);
}

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** X, X.Y or X.Y.Z, as stores take a version; the parts left out are 0. */
const VERSION = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/;

export const isVersion = (text: string): boolean => VERSION.test(text);

function parts(version: string): [number, number, number] {
  const found = VERSION.exec(version);
  if (!found) throw new Error(`"${version}" is not an X.Y.Z version`);
  return [Number(found[1]), Number(found[2] ?? 0), Number(found[3] ?? 0)];
}

/** Orders versions by number, a missing part as 0: negative when `a` comes first. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** `version` as X.Y.Z, kept if its patch is above every patch of the same X.Y in `taken`, else one above the highest. */
export function nextPatch(version: string, taken: string[]): string {
  const [major, minor, patch] = parts(version);
  const highest = Math.max(-1, ...taken.filter(isVersion).map(parts).filter(([x, y]) => x === major && y === minor).map(([, , z]) => z));
  return `${major}.${minor}.${Math.max(patch, highest + 1)}`;
}

export interface GitHubRelease { tag_name: string; draft: boolean; prerelease: boolean; published_at: string | null }
/** At most this many pages of 100 releases are read: far more than the repository has. */
const RELEASE_PAGES = 50;

/** The newest published vX.Y.Z release among `releases`. */
export const newestRelease = (releases: GitHubRelease[]): GitHubRelease | undefined =>
  releases.filter((release) => !release.draft && !release.prerelease && /^v\d+\.\d+\.\d+$/.test(release.tag_name)).sort((a, b) => compareVersions(a.tag_name.slice(1), b.tag_name.slice(1))).at(-1);

/**
 * Refuses `tag` unless it is still the newest published release of GITHUB_REPOSITORY (an older release's store build
 * would go out as an update over the newer one's), and returns that release. Run by each job that changes a store, as
 * re-running a failed job skips the workflow's verify job. The repository is public, so GH_TOKEN needs no permission.
 * Reads every page, as other releases (remote-v*, prereleases) can fill the first ones.
 */
export async function requireNewestRelease(tag: string): Promise<GitHubRelease> {
  const token = process.env["GH_TOKEN"];
  const releases: GitHubRelease[] = [];
  for (let page = 1; page <= RELEASE_PAGES; page += 1) {
    const found = await requestJson<GitHubRelease[]>(`https://api.github.com/repos/${requiredEnv("GITHUB_REPOSITORY")}/releases?per_page=100&page=${page}`, {
      headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }) ?? [];
    releases.push(...found);
    if (found.length < 100) break;
  }
  const newest = newestRelease(releases);
  if (!newest || newest.tag_name !== tag) throw new Error(`${tag} is not the newest release (${newest?.tag_name ?? "none"}): its store build would replace that one's. Ship the newest release instead`);
  return newest;
}
