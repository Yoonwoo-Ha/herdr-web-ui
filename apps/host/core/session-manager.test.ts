import { expect, it, spyOn } from "bun:test";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import { herdrLifetime } from "../panes/finishes.ts";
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
