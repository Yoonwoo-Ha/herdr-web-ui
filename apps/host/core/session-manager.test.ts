import { expect, it, spyOn } from "bun:test";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import { herdrLifetime } from "../panes/finishes.ts";
import * as caps from "../runtime/capabilities.ts";
import { SessionManager } from "./session-manager.ts";

const roster: SessionSnapshot = {
  version: "test", protocol: 1, agents: [], layouts: [], workspaces: [],
  tabs: [{ workspace_id: "w", tab_id: "t", label: "1", number: 3, pane_count: 1, focused: false, agent_status: "idle" }],
  panes: [{ workspace_id: "w", tab_id: "t", pane_id: "p", terminal_id: "tty", revision: 1, focused: false, agent_status: "idle" }],
};

it("keeps an attach probe and the live identity in the collector's lifetime", async () => {
  let runtime = "one";
  const sessions = new SessionManager(() => runtime);
  const probe = Promise.withResolvers<boolean>();
  const support = sessions.attachSupport(() => probe.promise, true);
  const live = sessions.herdrLive;
  expect(sessions.currentHerdrLifetime()).toBeUndefined();
  live.onChange(live.identity());
  expect(sessions.currentHerdrLifetime()).toBe(herdrLifetime("one"));
  const probing = support.terminalAttach();
  runtime = "two";
  probe.resolve(true);
  await expect(probing).rejects.toMatchObject({ code: "connect_failed" });
  expect(support.terminalAttachKnown()).toBeNull();
  expect(sessions.currentHerdrLifetime()).toBeUndefined();
  live.onChange(live.identity());
  expect(sessions.currentHerdrLifetime()).toBe(herdrLifetime("two"));
  expect(await support.terminalAttach()).toBe(true);
  expect(support.terminalAttachKnown()).toBe(true);
  runtime = "three";
  expect(support.terminalAttachKnown()).toBeNull();
});

it("never overlays a passive read crossing replacement, then retries the active read against the new runtime", async () => {
  let runtime = "one";
  const sessions = new SessionManager(() => runtime);
  const steps: string[] = [];
  sessions.lifetime.onReplace(() => steps.push("replace"));
  const reads = sessions.snapshots({
    stopped: false, orderSequence: undefined,
    read: async () => { steps.push("read " + runtime); runtime = "three"; return roster; },
    delivery: snapshot => { steps.push("delivery"); return snapshot; },
    passive: snapshot => { steps.push("passive"); return snapshot; },
    display: snapshot => { steps.push("display"); return snapshot; },
  });
  const raw = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => { runtime = "two"; return roster; });
  try {
    expect(await reads.passiveSnapshot()).toBe(roster);
    expect(steps).toEqual([]);
    expect((await reads.deliverySnapshot()).herdr_lifetime).toBe(herdrLifetime("three"));
    expect(steps).toEqual(["replace", "read two", "replace", "read three", "delivery"]);
    steps.length = 0;
    await reads.clientSnapshot();
    expect(steps).toEqual(["read three", "delivery", "display"]);
  } finally {
    raw.mockRestore();
  }
});

it("moves only the original runtime's one-pane tab and leaves an automatic label behind", async () => {
  let runtime = "one";
  const sessions = new SessionManager(() => runtime);
  const raw = spyOn(herdr, "sessionSnapshot").mockResolvedValue(roster);
  const move = spyOn(herdr, "paneMoveToNewTab").mockResolvedValue({ pane: { ...roster.panes[0]!, pane_id: "new", tab_id: "tab" } });
  try {
    expect(await sessions.moveTab("t", "other")).toEqual({ pane_id: "new", tab_id: "tab" });
    expect(move).toHaveBeenCalledWith("p", "other", null, undefined, expect.any(Function));
    raw.mockImplementationOnce(async () => { runtime = "two"; return roster; });
    await expect(sessions.moveTab("t", "other")).rejects.toMatchObject({ code: "connect_failed" });
    expect(move).toHaveBeenCalledTimes(1);
    move.mockImplementationOnce(async (_pane, _workspace, _label, _socket, guard) => {
      expect(guard?.()).toBe(true);
      runtime = "three";
      expect(guard?.()).toBe(false);
      return { pane: { ...roster.panes[0]!, pane_id: "stale", tab_id: "stale" } };
    });
    await expect(sessions.moveTab("t", "other")).rejects.toMatchObject({ code: "connect_failed" });
  } finally {
    raw.mockRestore();
    move.mockRestore();
  }
});

it("looks at all that ends with what is closed, before it closes it", async () => {
  const pane = (pane_id: string, tab_id: string, workspace_id: string) => ({ ...roster.panes[0]!, pane_id, tab_id, workspace_id }), space = (workspace_id: string, linked: boolean, repo_key = "shop") => ({ workspace_id, worktree: { is_linked_worktree: linked, repo_key } });
  // the repository's own workspace has two tabs, one worktree of it is open beside, and another repository
  const all = { ...roster, workspaces: [space("w1", false), space("w2", true), space("w3", false, "tools")], panes: [pane("w1:p1", "t1", "w1"), pane("w1:p2", "t2", "w1"), pane("w2:p1", "t3", "w2"), pane("w3:p1", "t4", "w3")] } as unknown as SessionSnapshot;
  let now = all;
  const looked: unknown[] = [], sessions = new SessionManager(() => "one", async (look) => { looked.push(await look()); return "locked"; });
  const read = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => now), closes = [spyOn(herdr, "paneClose"), spyOn(herdr, "tabClose"), spyOn(herdr, "workspaceClose")].map((spy) => spy.mockResolvedValue(undefined));
  const get = spyOn(herdr, "paneGet").mockImplementation(async (id) => { if (id === "w9:p9") return pane("w2:p1", "t3", "w2") as Awaited<ReturnType<typeof herdr.paneGet>>; throw new herdr.HerdrError("pane_not_found", "gone", true); });
  const ends = async (target: Parameters<typeof sessions.mayEnd>[0]): Promise<unknown> => { await expect(sessions.close({ changed: () => {}, ...target } as Parameters<typeof sessions.close>[0])).rejects.toMatchObject({ code: "agent_locked", message: "locked" }); return looked.pop(); };
  try {
    expect(await ends({ paneId: "w1:p1" })).toEqual({ panes: ["w1:p1"], places: [] });
    expect(await ends({ tabId: "t1" })).toEqual({ panes: ["w1:p1"], places: ["t1"] });
    // herdr knows a moved pane by the id it had before, and none that is gone
    expect(await ends({ paneId: "w9:p9" })).toEqual({ panes: ["w2:p1"], places: [] });
    expect(await ends({ paneId: "w1:p7" })).toEqual({ panes: [], places: [] });
    // what is all of the repository's own workspace takes those of its worktrees along
    const group = { panes: ["w1:p1", "w1:p2", "w2:p1"], places: ["w1", "w1", "w2"] };
    expect(await ends({ workspaceId: "w1", group: false })).toEqual(group);
    expect(await ends({ workspaceId: "w2", group: true })).toEqual({ ...group, places: ["w2", "w1", "w2"] });
    expect(await ends({ workspaceId: "w2", group: false })).toEqual({ panes: ["w2:p1"], places: ["w2"] });
    now = { ...all, panes: all.panes.filter(({ pane_id }) => pane_id !== "w1:p2") };
    expect(await ends({ paneId: "w1:p1" })).toEqual({ panes: ["w1:p1", "w2:p1"], places: ["w1", "w2"] });
    expect(await ends({ tabId: "t1" })).toEqual({ panes: ["w1:p1", "w2:p1"], places: ["t1", "w1", "w2"] });
    for (const close of closes) expect(close).not.toHaveBeenCalled();
    // a second workspace of its own keeps the worktrees where they are
    const one = now;
    now = { ...one, workspaces: [...all.workspaces, space("w4", false)] as unknown as SessionSnapshot["workspaces"], panes: [...one.panes, pane("w4:p1", "t5", "w4")] };
    expect(await ends({ paneId: "w1:p1" })).toEqual({ panes: ["w1:p1"], places: [] });
    expect(await ends({ workspaceId: "w1", group: false })).toEqual({ panes: ["w1:p1"], places: ["w1"] });
    now = one;
    // herdr-core ends what is named and nothing with it, but for a group that is asked for
    const core = spyOn(caps, "capabilities").mockReturnValue({ ...caps.capabilities(), attach: "hc" });
    try {
      expect(await ends({ paneId: "w1:p1" })).toEqual({ panes: ["w1:p1"], places: [] });
      expect(await ends({ workspaceId: "w1", group: false })).toEqual({ panes: ["w1:p1"], places: ["w1"] });
      expect(await ends({ workspaceId: "w1", group: true })).toEqual({ panes: ["w1:p1", "w2:p1"], places: ["w1", "w1", "w2"] });
    } finally { core.mockRestore(); }
  } finally { for (const spy of [read, get, ...closes]) spy.mockRestore(); }
});
