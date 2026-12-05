import { describe, expect, it } from "bun:test";
import type { HerdrPane } from "../shared/protocol.ts";
import { ownStatuses, type OwnStatus, type OwnStatusKind } from "./own-status.ts";

const pane = (id: string, agent: string | null): HerdrPane => ({
  pane_id: id, workspace_id: "w1", tab_id: "w1:t1", focused: false, cwd: "/p", foreground_cwd: "/p", agent, agent_status: "working",
} as HerdrPane);

/** A reader that found `found` and reads the record of `read`, naming what it found as an OmoStatus does. */
function reader(agent: string, wraps: boolean, found: string[], read: string[], log: string[] = []): OwnStatusKind {
  const status: OwnStatus = {
    runs: (paneId) => found.includes(paneId),
    tracks: (paneId) => read.includes(paneId),
    apply: (snapshot) => ({ ...snapshot, panes: snapshot.panes.map((entry) => found.includes(entry.pane_id) ? { ...entry, agent, ...(read.includes(entry.pane_id) ? { agent_status: "idle" as const } : {}) } : entry) }),
    ended: (paneId) => { log.push(`${agent} ended ${paneId}`); },
    start: () => { log.push(`${agent} start`); },
    backgroundOf: (paneId) => found.includes(paneId) ? agent.length : 0,
  };
  return { agent, status, wraps };
}

describe("the agents that tell their own status, asked together", () => {
  it("names the agent that runs another's program in a pane, the first of them, and none for one herdr names as itself", () => {
    const own = ownStatuses([reader("omo", true, ["a", "both"], []), reader("gjc", true, ["b", "both"], []), reader("letta", false, ["c"], ["c"])]);
    expect(own.wrapper("a")?.agent).toBe("omo");
    expect(own.wrapper("b")?.agent).toBe("gjc");
    expect(own.wrapper("both")?.agent).toBe("omo");
    expect(own.wrapper("c")).toBeNull();
    expect(["a", "b", "both", "c", "none"].map((paneId) => own.wraps(paneId))).toEqual([true, true, true, false, false]);
    expect(own.wrapper("b")?.status.backgroundOf("b")).toBe(3);
  });

  it("says a pane's status is read from a record only once one of them reads it, not when it is only found", () => {
    const own = ownStatuses([reader("omo", true, ["found", "read"], ["read"]), reader("letta", false, ["letta"], ["letta"])]);
    expect(["found", "read", "letta", "none"].map((paneId) => own.tracks(paneId))).toEqual([false, true, true, false]);
  });

  it("gives a snapshot to each in their order, and tells each of a pane that ended and of the start", () => {
    const log: string[] = [];
    const own = ownStatuses([reader("omo", true, ["a"], ["a"], log), reader("gjc", true, ["a", "b", "d"], [], log), reader("letta", false, ["d"], [], log)]);
    // the later reader names a pane two found: what `letta.apply(gjc.apply(omo.apply(snapshot)))` gave
    const applied = own.apply({ panes: [pane("a", "claude"), pane("b", "codex"), pane("c", "claude"), pane("d", "letta")] });
    expect(applied.panes.map((entry) => [entry.agent, entry.agent_status])).toEqual([["gjc", "idle"], ["gjc", "working"], ["claude", "working"], ["letta", "working"]]);
    own.start();
    own.ended("a");
    expect(log).toEqual(["omo start", "gjc start", "letta start", "omo ended a", "gjc ended a", "letta ended a"]);
  });
});
