import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DESKTOP_FEEDS } from "./desktop-feed.test-helpers.ts";

/**
 * An installed desktop app asks releases/latest/download/ for its feed, whatever release is the latest. While releases
 * come without the app, each carries v0.5.19's feeds, the last ones that had it (release.yml, publish): without them the
 * app would show a failed update check. They name the installers by their full addresses, since a bare name would be
 * looked for on the release that carries the feed. They go once a release has the app, and its own feeds, again.
 */
const LAST = "0.5.19";
const at = `https://github.com/ovis-sh/ovis/releases/download/v${LAST}/`;
const dir = join(import.meta.dir, "desktop-feed");
interface Feed { version: string; path: string; sha512: string; files: { url: string; sha512: string; size: number }[] }

test("holds one feed for each installed desktop app and nothing else", () => {
  expect(readdirSync(dir).sort()).toEqual([...DESKTOP_FEEDS].sort());
});

test.each(DESKTOP_FEEDS)("%s keeps the app on its last release, whose installers it names in full", (name) => {
  const feed = JSON.parse(readFileSync(join(dir, name), "utf8")) as Feed;
  expect(feed.version).toBe(LAST);
  expect(feed.files.length).toBeGreaterThan(0);
  for (const file of feed.files) {
    expect(file.url.startsWith(at), file.url).toBe(true);
    expect(file.url.slice(at.length)).toMatch(/^Ovis-(mac|win|linux)-(x64|arm64)\.(zip|exe|AppImage|deb)$/);
    expect(Buffer.from(file.sha512, "base64").length, file.url).toBe(64);
    expect(file.size, file.url).toBeGreaterThan(0);
  }
  expect(feed.files.find((file) => file.url === feed.path)?.sha512).toBe(feed.sha512);
});
