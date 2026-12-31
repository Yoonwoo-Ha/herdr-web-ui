/**
 * The update feed's files for one release. Each Mac build runs on its own CPU and writes its own
 * latest-mac.yml, while electron-updater reads one latest-mac.yml for both and picks the files
 * whose names say arm64 (or not), so the release carries the two merged. The Linux builds already
 * write one file each (latest-linux.yml, latest-linux-arm64.yml).
 */
interface FeedFile {
  url: string;
  sha512: string;
  size?: number;
  [key: string]: unknown;
}

interface Feed {
  version: string;
  files: FeedFile[];
  path?: string;
  sha512?: string;
  releaseDate?: string;
  [key: string]: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isFeedFile = (value: unknown): value is FeedFile => isRecord(value) && typeof value["url"] === "string" && typeof value["sha512"] === "string";
const isFeed = (value: unknown): value is Feed =>
  isRecord(value) && typeof value["version"] === "string" && Array.isArray(value["files"]) && value["files"].length > 0 && value["files"].every(isFeedFile);

function read(text: string, name: string): Feed {
  const feed: unknown = Bun.YAML.parse(text);
  if (!isFeed(feed)) throw new Error(`${name} is not an update feed (no version, or a file without url and sha512)`);
  return feed;
}

/**
 * One latest-mac.yml from each Mac build's: the same version, every file once. The top-level
 * path and sha512 (read only by old updaters) stay the first feed's. Written as JSON, which is
 * YAML too, so no value (a date, a version) changes type on the way back.
 */
export function mergeFeeds(feeds: { name: string; text: string }[]): string {
  if (feeds.length === 0) throw new Error("No update feeds to merge");
  const parsed = feeds.map(({ name, text }) => read(text, name));
  const [first] = parsed as [Feed, ...Feed[]];
  const files = new Map<string, FeedFile>();
  for (const [index, feed] of parsed.entries()) {
    if (feed.version !== first.version) throw new Error(`${feeds[index]!.name} is for ${feed.version}, not ${first.version}`);
    for (const file of feed.files) {
      const known = files.get(file.url);
      if (known && known.sha512 !== file.sha512) throw new Error(`${file.url} has two different hashes`);
      files.set(file.url, file);
    }
  }
  const releaseDate = parsed.map((feed) => feed.releaseDate).filter((date): date is string => typeof date === "string").sort().at(-1);
  return `${JSON.stringify({ ...first, files: [...files.values()], ...(releaseDate ? { releaseDate } : {}) }, null, 2)}\n`;
}

/**
 * A release reaches installed apps in stages: electron-updater compares a feed's stagingPercentage
 * with a number each install draws for itself and keeps on its own disk (`.updaterId`), and offers
 * the version only below it. A new release goes to ROLLOUT_START percent of installs, then to every
 * install ROLLOUT_FULL_AFTER_MS after its feeds were first staged (desktop-rollout.yml); the feed
 * keeps that time as rolloutStartedAt, which electron-updater does not read. 0 pauses it: no further
 * install takes the version, while the ones that took it wait for the next release (downgrades stay off).
 */
export const ROLLOUT_START = 25;
export const ROLLOUT_FULL_AFTER_MS = 24 * 60 * 60 * 1000;

/** The share of installs a feed offers its version to; a feed without one offers it to every install */
export function feedShare(text: string, name: string): number {
  const share = read(text, name)["stagingPercentage"];
  return share === undefined ? 100 : Number(share);
}

/** When the feed's rollout began, if it was staged by stageFeed with `startedAt` */
export function rolloutStartedAt(text: string, name: string): Date | null {
  const started = read(text, name)["rolloutStartedAt"];
  const date = typeof started === "string" ? new Date(started) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

/**
 * The feed with its version offered to `percent` of installs, and its rollout timed from `startedAt`
 * when given (else the time it already holds). Written as JSON, as mergeFeeds does.
 */
export function stageFeed(text: string, name: string, percent: number, startedAt?: Date): string {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new Error(`A rollout share is a whole percent from 0 to 100, not ${percent}`);
  return `${JSON.stringify({ ...read(text, name), stagingPercentage: percent, ...(startedAt ? { rolloutStartedAt: startedAt.toISOString() } : {}) }, null, 2)}\n`;
}

/**
 * The share a release's feed moves to on schedule: every install once its rollout is old enough.
 * Never lower, never out of a pause (only a person changes those), and nothing without a start time.
 */
export function scheduledShare(share: number, startedAt: Date | null, now: Date): number {
  if (share === 0 || share >= 100 || startedAt === null) return share;
  return now.getTime() - startedAt.getTime() >= ROLLOUT_FULL_AFTER_MS ? 100 : share;
}
