import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import type { SlashCommand } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { clearDialogCache } from "./dialogCache.ts";
import { SKILLS_MS, useAgentSkills, type AgentSkills } from "./useAgentSkills.ts";

const t = (key: string) => key;

describe("useAgentSkills", () => {
  let page: Page;
  let shown: AgentSkills = null;
  let calls: Array<{ agent: string; cwd: string | null }> = [];
  let timers: Array<{ ms: number; run: () => void; cleared: boolean }> = [];
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;

  const skill = (name: string): SlashCommand => ({ name, description: name, source: "skill" });

  beforeEach(() => {
    clearDialogCache();
    page = openPage();
    shown = null;
    calls = [];
    timers = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      const entry = { ms: ms ?? 0, run: fn, cleared: false };
      timers.push(entry);
      return timers.length as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
      const entry = timers[Number(id) - 1];
      if (entry) entry.cleared = true;
    }) as typeof clearTimeout;
  });

  afterEach(async () => {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    clearDialogCache();
    await page.close();
  });

  const fetcher = async (agent: string, cwd: string | null): Promise<SlashCommand[]> => {
    calls.push({ agent, cwd });
    return [skill(`${agent}:${cwd ?? "home"}`)];
  };

  function Probe({ open, agent, folder }: { open: boolean; agent: string; folder: string | null }) {
    [shown] = useAgentSkills(open, agent, folder, fetcher, t, "local");
    return null;
  }

  it("fetches immediately (0ms) on initial open, serves cached skills synchronously on reopen, and debounces folder typing", async () => {
    await page.render(<Probe open agent="claude" folder="/repo" />);
    // 0ms delay on initial open: fetched immediately without scheduling SKILLS_MS timer.
    expect(calls).toEqual([{ agent: "claude", cwd: "/repo" }]);
    expect(timers).toHaveLength(0);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(shown?.rows.map((row) => row.name)).toEqual(["claude:/repo"]);

    // Typing a folder path while dialog stays open debounces by SKILLS_MS.
    await page.render(<Probe open agent="claude" folder="/repo/sub" />);
    expect(calls).toHaveLength(1);
    expect(timers).toHaveLength(1);
    expect(timers[0]?.ms).toBe(SKILLS_MS);
    await act(async () => {
      timers[0]!.run();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toEqual([
      { agent: "claude", cwd: "/repo" },
      { agent: "claude", cwd: "/repo/sub" },
    ]);
    expect(shown?.rows.map((row) => row.name)).toEqual(["claude:/repo/sub"]);

    // Closing and reopening serves cached skills immediately before revalidation settles.
    await page.render(<Probe open={false} agent="claude" folder="/repo" />);
    shown = null;
    await page.render(<Probe open agent="claude" folder="/repo" />);
    const reopened = shown as AgentSkills;
    expect(reopened?.rows.map((row) => row.name)).toEqual(["claude:/repo"]);
  });
});
