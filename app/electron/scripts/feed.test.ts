import { describe, expect, it } from "bun:test";
import { feedShare, mergeFeeds, ROLLOUT_FULL_AFTER_MS, rolloutStartedAt, scheduledShare, stageFeed } from "./feed.ts";

const feed = (arch: string, date: string, version = "0.5.0") => `version: ${version}
files:
  - url: Ovis-${version}-${arch}.zip
    sha512: zip-${arch}==
    size: 100
  - url: Ovis-${version}-${arch}.dmg
    sha512: dmg-${arch}==
    size: 200
path: Ovis-${version}-${arch}.zip
sha512: zip-${arch}==
releaseDate: '${date}'
`;

describe("mergeFeeds", () => {
  it("lists both Macs' files in one feed that still reads as YAML, with the later date", () => {
    const merged = Bun.YAML.parse(mergeFeeds([
      { name: "x64", text: feed("x64", "2026-11-05T01:00:00.000Z") },
      { name: "arm64", text: feed("arm64", "2026-11-05T02:00:00.000Z") },
    ])) as { version: string; files: { url: string }[]; path: string; releaseDate: string };
    expect(merged.version).toBe("0.5.0");
    expect(merged.files.map((file) => file.url)).toEqual(["Ovis-0.5.0-x64.zip", "Ovis-0.5.0-x64.dmg", "Ovis-0.5.0-arm64.zip", "Ovis-0.5.0-arm64.dmg"]);
    expect(merged.path).toBe("Ovis-0.5.0-x64.zip");
    expect(merged.releaseDate).toBe("2026-11-05T02:00:00.000Z");
  });

  it("refuses feeds for two versions", () => {
    expect(() => mergeFeeds([{ name: "a", text: feed("x64", "2026-11-05T01:00:00.000Z") }, { name: "b", text: feed("arm64", "2026-11-05T01:00:00.000Z", "0.4.22") }])).toThrow(/b is for 0.4.22, not 0.5.0/);
  });

  it("refuses one file with two hashes", () => {
    const other = feed("x64", "2026-11-05T01:00:00.000Z").replace("zip-x64==\n    size", "changed==\n    size");
    expect(() => mergeFeeds([{ name: "a", text: feed("x64", "2026-11-05T01:00:00.000Z") }, { name: "b", text: other }])).toThrow(/two different hashes/);
  });

  it("refuses a file that is not a feed", () => {
    expect(() => mergeFeeds([{ name: "empty.yml", text: "" }])).toThrow(/empty.yml is not an update feed/);
  });
});

describe("stageFeed", () => {
  const linux = feed("x64", "2026-11-05T01:00:00.000Z");

  it("offers a feed's version to every install until a share is set, and keeps the rest of the feed", () => {
    expect(feedShare(linux, "latest.yml")).toBe(100);
    const staged = stageFeed(linux, "latest.yml", 25);
    expect(feedShare(staged, "latest.yml")).toBe(25);
    expect(Bun.YAML.parse(staged)).toEqual({ ...(Bun.YAML.parse(linux) as object), stagingPercentage: 25 });
  });

  it("keeps when the rollout began across later changes of its share", () => {
    const started = new Date("2026-12-01T09:00:00.000Z");
    const first = stageFeed(linux, "latest.yml", 25, started);
    expect(rolloutStartedAt(first, "latest.yml")).toEqual(started);
    expect(rolloutStartedAt(stageFeed(first, "latest.yml", 0), "latest.yml")).toEqual(started);
    expect(rolloutStartedAt(linux, "latest.yml")).toBeNull();
  });

  it("refuses a share that is not a whole percent", () => {
    for (const share of [-1, 101, 2.5, Number.NaN]) expect(() => stageFeed(linux, "latest.yml", share)).toThrow(/whole percent/);
  });
});

describe("scheduledShare", () => {
  const published = new Date("2026-12-01T00:00:00.000Z");
  const after = (ms: number) => new Date(published.getTime() + ms);

  it("goes to every install once the release is a day old", () => {
    expect(scheduledShare(25, published, after(ROLLOUT_FULL_AFTER_MS - 1))).toBe(25);
    expect(scheduledShare(25, published, after(ROLLOUT_FULL_AFTER_MS))).toBe(100);
  });

  it("leaves a paused or finished rollout alone, and one with no start time", () => {
    expect(scheduledShare(0, published, after(ROLLOUT_FULL_AFTER_MS * 3))).toBe(0);
    expect(scheduledShare(100, published, after(ROLLOUT_FULL_AFTER_MS * 3))).toBe(100);
    expect(scheduledShare(25, null, after(ROLLOUT_FULL_AFTER_MS * 3))).toBe(25);
  });
});
