import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStatus, HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { AgentChanges } from "./agent-changes.ts";

const pane = (id: string, agent_status: AgentStatus): HerdrPane => ({ pane_id: id, agent_status } as HerdrPane);
const snapshot = (panes: [string, AgentStatus, number][]): SessionSnapshot => ({
  panes: panes.map(([id, status]) => pane(id, status)),
  agents: panes.map(([pane_id, agent_status, state_change_seq]) => ({ pane_id, agent_status, state_change_seq })),
} as unknown as SessionSnapshot);
const repliedOf = (shown: SessionSnapshot, id: string) => shown.panes.find((one) => one.pane_id === id)?.replied_at;

describe("local 25: when an agent last answered", () => {
  let dir: string | null = null;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null; });

  it("dates a turn's end from a status frame, whatever it rests on, and keeps it while the agent works again", () => {
    let now = 1_000;
    const changes = new AgentChanges(null, () => now);
    changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "idle" });
    expect(changes.replied("pc", "p1")).toBeUndefined();
    now = 2_000; changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "working" });
    expect(changes.replied("pc", "p1")).toBeUndefined();
    now = 3_000; expect(changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "done" })).toBe(3_000);
    expect(changes.replied("pc", "p1")).toBe(3_000);
    now = 4_000; changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "idle" });
    now = 5_000; changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "working" });
    expect(changes.replied("pc", "p1")).toBe(3_000);
    now = 6_000; changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "blocked" });
    expect(changes.replied("pc", "p1")).toBe(6_000);
    expect(changes.replied("pc", "p2")).toBeUndefined();
  });

  it("dates a turn's end a snapshot shows, names it on the pane, and keeps it over a new herdr run and a restart", () => {
    dir = mkdtempSync(join(tmpdir(), "ovis-agent-changes-"));
    let now = 1_000;
    const changes = new AgentChanges(dir, () => now);
    expect(repliedOf(changes.snapshot("pc", snapshot([["p1", "working", 5], ["p2", "idle", 3]]), true), "p1")).toBeUndefined();
    now = 2_000;
    const ended = changes.snapshot("pc", snapshot([["p1", "done", 6], ["p2", "idle", 3]]), true);
    expect(repliedOf(ended, "p1")).toBe(2_000);
    expect(repliedOf(ended, "p2")).toBeUndefined();
    now = 3_000;
    expect(repliedOf(changes.snapshot("pc", snapshot([["p1", "working", 1], ["p2", "idle", 1]]), true), "p1")).toBe(2_000);
    // a roster from elsewhere names a time of its own clock: only this server's is told
    const theirs = { ...snapshot([["p1", "working", 1]]), panes: [{ ...pane("p1", "working"), replied_at: 99 }] } as SessionSnapshot;
    expect(repliedOf(changes.snapshot("pc", theirs, false), "p1")).toBe(2_000);
    changes.flush();
    const again = new AgentChanges(dir, () => now);
    expect(again.replied("pc", "p1")).toBe(2_000);
  });
});
