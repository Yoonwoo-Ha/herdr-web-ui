import { expect, test } from "bun:test";
import type { HerdrPane } from "../../shared/protocol.ts";
import { fc } from "../../shared/property.test-helpers.ts";
import { recentResumeEnded, type RecentResume } from "./sessionHistory.ts";

test("a listed pane without a session keeps a pending resume through agent startup (#1497)", () => {
  const observations = fc.array(fc.constantFrom(null, "pi", "claude", "omo"), { minLength: 1, maxLength: 12 });
  fc.assert(fc.property(observations, fc.nat(600_000), (agents, elapsed) => {
    const record: RecentResume = { machineId: "local", workspaceId: "w1", agent: "omo", id: "session", paneId: "w1:p1", at: 500, seen: true };
    for (const agent of agents) {
      const pane: HerdrPane = {
        pane_id: record.paneId, workspace_id: record.workspaceId, tab_id: "w1:t1",
        terminal_id: "terminal", revision: 1, focused: false, agent_status: "idle", agent, agent_session: null,
      };
      expect(recentResumeEnded(record, [pane], record.at + elapsed)).toBe(false);
    }
  }));
});
