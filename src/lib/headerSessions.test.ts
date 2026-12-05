import { describe, expect, it } from "bun:test";

import type { HerdrPane } from "../../shared/protocol.ts";
import { nextWaitingTarget, pageTitle, sessionCounts, sessionCountsAcross, setIconBadge } from "./headerSessions.ts";
import { paneStatus } from "./status.ts";

const pane = (id: string, fields: Partial<HerdrPane> = {}): HerdrPane =>
  ({ pane_id: id, workspace_id: "w1", tab_id: `t-${id}`, terminal_id: `${id}:term`, revision: 1, focused: false, agent_status: "idle", agent: "claude", ...fields });
const roster = [pane("ready"), pane("asks", { agent_status: "blocked" }), pane("failed", { turn_failed: true }), pane("works", { agent_status: "working" }), pane("done", { agent_status: "done" })];

describe("the count of agents that need the reader", () => {
  it("counts an agent that asks and one whose turn failed, and no other", () => {
    expect(sessionCounts(roster, paneStatus)).toEqual({ waiting: 2 });
    expect(sessionCountsAcross([{ machineId: "a", panes: roster, status: paneStatus }, { machineId: "b", panes: [pane("x", { turn_failed: true })], status: paneStatus }])).toEqual({ waiting: 3 });
    expect(sessionCounts([pane("ready"), pane("works", { agent_status: "working" })], paneStatus)).toEqual({ waiting: 0 });
  });

  it("leads to the failed agent as it leads to the one that asks", () => {
    const rosters = [{ machineId: "local", panes: roster, status: paneStatus }];
    expect(nextWaitingTarget(rosters, { machineId: "local", paneId: "asks" })).toEqual({ machineId: "local", paneId: "failed" });
    expect(nextWaitingTarget(rosters, { machineId: "local", paneId: "failed" })).toEqual({ machineId: "local", paneId: "asks" });
  });

  it("stands first in the page's title while some agent needs the reader, and leaves the title alone at none", () => {
    expect(pageTitle("Fix the build", "Ovis", 2)).toBe("(2) Fix the build · Ovis");
    expect(pageTitle(null, "Ovis", 1)).toBe("(1) Ovis");
    expect(pageTitle("Fix the build", "Ovis", 0)).toBe("Fix the build · Ovis");
    expect(pageTitle(null, "Ovis", 0)).toBe("Ovis");
  });

  it("is the installed app's icon badge where the browser has one, cleared at none, and nothing where it has none", async () => {
    const calls: string[] = [];
    const badge = { setAppBadge: async (count: number) => { calls.push(`set ${count}`); }, clearAppBadge: async () => { calls.push("clear"); } };
    setIconBadge(3, badge);
    setIconBadge(0, badge);
    expect(calls).toEqual(["set 3", "clear"]);
    expect(() => setIconBadge(2, {})).not.toThrow();
    expect(() => setIconBadge(2, { setAppBadge: () => Promise.reject(new Error("refused")) })).not.toThrow();
    await Promise.resolve();
  });
});
