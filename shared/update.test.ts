import { describe, expect, it } from "bun:test";
import { readInstalledNotes, readUpdateNotes, type InstalledNotes, type UpdateNotes } from "./update.ts";

const revision = "a".repeat(40);
const release = { version: "0.5.14", date: "2026-12-01", notes: "### Fixed\n- One fix.\n\n…" };

describe("update notes wire parsers", () => {
  it("round-trips truncated on UpdateNotes and omits it when absent or not true", () => {
    const truncated: UpdateNotes = { revision, releases: [release], omitted: 0, truncated: true };
    expect(readUpdateNotes(JSON.parse(JSON.stringify(truncated)))).toEqual(truncated);

    // Older server payload with no truncated field stays backward compatible without adding the key.
    const legacy = readUpdateNotes({ revision, releases: [release], omitted: 0 });
    expect(legacy).toEqual({ revision, releases: [release], omitted: 0 });
    expect("truncated" in legacy).toBe(false);

    for (const value of [false, "true", 1, null, undefined]) {
      const parsed = readUpdateNotes({ revision, releases: [release], omitted: 0, truncated: value });
      expect("truncated" in parsed).toBe(false);
    }
  });

  it("round-trips truncated on InstalledNotes and omits it when absent or not true", () => {
    const installed: InstalledNotes = {
      revision, version: "0.5.14", previous_version: "0.5.13",
      installed_at: "2026-12-01T12:00:00.000Z", releases: [release], omitted: 0, truncated: true,
    };
    expect(readInstalledNotes(JSON.parse(JSON.stringify(installed)))).toEqual(installed);

    const legacy = readInstalledNotes({
      revision, version: "0.5.14", previous_version: "0.5.13",
      installed_at: "2026-12-01T12:00:00.000Z", releases: [release], omitted: 0,
    });
    expect(legacy).toEqual({
      revision, version: "0.5.14", previous_version: "0.5.13",
      installed_at: "2026-12-01T12:00:00.000Z", releases: [release], omitted: 0,
    });
    expect("truncated" in legacy).toBe(false);

    for (const value of [false, "true", 1, null, undefined]) {
      const parsed = readInstalledNotes({
        revision, version: "0.5.14", previous_version: "0.5.13",
        installed_at: "2026-12-01T12:00:00.000Z", releases: [release], omitted: 0, truncated: value,
      });
      expect("truncated" in parsed).toBe(false);
    }
  });
});
