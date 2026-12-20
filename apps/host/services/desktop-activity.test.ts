import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blockedPanes, busyPanes, desktopActivityCounts, trackDesktopActivity } from "./desktop-activity.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-desktop-activity-"));
  dirs.push(dir);
  return dir;
}

describe("desktopActivityCounts", () => {
  it("counts working and blocked panes separately", () => {
    const panes = [
      { agent_status: "working" as const },
      { agent_status: "blocked" as const },
      { agent_status: "blocked" as const, background_tasks: 1 },
      { agent_status: "idle" as const, background_wait: true as const },
      { agent_status: "done" as const },
    ];
    expect(busyPanes(panes)).toBe(3);
    expect(blockedPanes(panes)).toBe(2);
    expect(desktopActivityCounts(panes)).toEqual({ working: 3, blocked: 2 });
  });
});

describe("trackDesktopActivity", () => {
  it("writes working and blocked counts and removes the file on stop", async () => {
    const path = join(folder(), "desktop-activity.json");
    let current = { working: 1, blocked: 2 };
    const tracker = trackDesktopActivity({ path, counts: async () => current });
    try {
      await tracker.refresh();
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ working: 1, blocked: 2 });
      current = { working: 0, blocked: 1 };
      await tracker.refresh();
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ working: 0, blocked: 1 });
    } finally {
      tracker.stop();
    }
    expect(existsSync(path)).toBe(false);
  });
});
