import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import type { HerdrPane, ServerMessage } from "../../shared/protocol.ts";
import { shownStatus } from "../../src/lib/sidebarOrder.ts";
import { AcpChildren } from "../acp/children.ts";
import { AgentToolHub } from "../agent-tools/hub.ts";
import type { Terminal } from "../herdr-core/hc-api.generated.ts";
import { paneAfterStatus } from "../machines.ts";
import { HERDR_CORE, serveRuntime } from "../runtime/capabilities.ts";
import { handlers, hub, root } from "./status.fake.ts";
import { SidebarTurns } from "./sidebar-turns.ts";

let tools: AgentToolHub | undefined;
beforeEach(() => serveRuntime(HERDR_CORE));
afterEach(() => { tools?.close(); tools = undefined; serveRuntime(null); jest.useRealTimers(); });

async function fixture(status: string) {
  let identity = "daemon-A";
  const h = hub(join(root, "no-background-session.jsonl"), undefined, undefined, () => identity);
  const pane: HerdrPane = { pane_id: "t4", terminal_id: "t4", workspace_id: "ws", tab_id: "tab", agent: "claude",
    focused: false, revision: 0, agent_status: status };
  h.herdrSays(pane);
  const first = (await h.snapshot()).panes[0];
  if (!first) throw new Error("Missing sidebar row");
  let pushed = first;
  const frames: string[] = [];
  const forward = h.client.send.bind(h.client);
  spyOn(h.client, "send").mockImplementation(data => {
    const frame: ServerMessage = JSON.parse(data);
    if (frame.type === "pane-status") {
      pushed = paneAfterStatus(pushed, frame);
      frames.push(shownStatus(pushed, null) ?? "unknown");
    }
    return forward(data);
  });
  const dir = mkdtempSync(join(root, "sidebar-"));
  const t: Terminal = { address: pane.pane_id, argv: ["claude"], cols: 80, rows: 24, created_ms: 0, cwd: dir, labels: {},
    screen: "", state: "live", status: { state: "idle" }, turn: 0 };
  const unused = async (): Promise<never> => { throw new Error("Unexpected terminal operation"); };
  const toolHub = tools = new AgentToolHub({ dir, acp: new AcpChildren(join(dir, "acp")), sidebar: h.status.sidebarTurns,
    setting: () => ({ level: "view", depth: 1, harnesses: [] }),
    core: { get: async () => ({ ...t }), events: () => () => {}, send: async () => ({ turn: 0, started: false, status: "idle" }), run: unused, kill: unused, interrupt: unused } });
  return { h, pane, frames, pushed: () => pushed, restart: () => { identity = "daemon-B"; },
    snapshot: async () => {
      const row = (await h.snapshot()).panes[0];
      if (!row) throw new Error("Missing sidebar row");
      return row;
    },
    chat: (agent = "claude") => toolHub.chatSent("t4", agent, "hello", "window", Date.now()),
    device: () => toolHub.device({ contract: "fap/1", verb: "send", args: { session: "t4", task: "hello" } }, { id: "phone", role: "drive" }, new AbortController().signal),
    end: async (id: string) => {
      toolHub.hookTurn("t4", { turn: "ended", prompt: "mine" });
      t.status = { state: "done" }; t.turn = 1;
      const result = await toolHub.device({ contract: "fap/1", verb: "read", args: { session: "t4", turn: id, what: "state" } }, { id: "window", role: "watch" }, new AbortController().signal);
      expect(result).toMatchObject({ state: { state: "done" } });
    } };
}

it.each(["idle", "done", "unknown"])("pushes work on a chat send over %s, until hc reports working", async status => {
  const f = await fixture(status);
  f.chat();
  expect(f.frames).toEqual(["working"]); // no poll or hc event between send and frame
  expect(shownStatus(await f.snapshot(), null)).toBe("working");
  expect((await f.h.status.deliverySnapshot()).panes[0]?.agent_status).toBe(status);
  expect(f.h.alerts).toEqual([]);
  handlers.onStatus("t4", "working", "claude");
  handlers.onStatus("t4", "idle", "claude");
  expect(f.frames.at(-1)).toBe("done");
});

it("pushes expiry of a confirmed device send even with no hc event or sidebar poll", async () => {
  const f = await fixture("idle");
  jest.useFakeTimers();
  expect(await f.device()).toMatchObject({ kind: "accepted" });
  jest.advanceTimersByTime(14_999);
  expect(f.frames).toEqual(["working"]);
  jest.advanceTimersByTime(1);
  expect(f.frames).toEqual(["working", "idle"]);
});

it("restores the same unread answer on FAP end and gives a new finish ID only to hc's next finish", async () => {
  const f = await fixture("done");
  const sent = f.chat();
  if (!sent) throw new Error("Missing send receipt");
  expect(shownStatus(f.pushed(), null)).toBe("working");
  expect(f.pushed()).toMatchObject({ agent_status: "done", finish_id: 1 });
  await f.end(sent.turn_id);
  expect(f.frames).toEqual(["working", "done"]);
  expect(shownStatus(f.pushed(), { t4: 1 })).toBe("idle");
  expect((await f.snapshot()).finish_id).toBe(1);
  expect(f.h.alerts).toEqual([]);
  handlers.onStatus("t4", "working", "claude");
  handlers.onStatus("t4", "done", "claude");
  expect(f.pushed().finish_id).toBe(2);
  expect(shownStatus(f.pushed(), { t4: 1 })).toBe("done");
});

it.each(["revision", "identity", "agent"])("drops the send window on a changed %s at the same pane address", async change => {
  const f = await fixture("idle");
  f.chat();
  expect(shownStatus(await f.snapshot(), null)).toBe("working");
  if (change === "identity") f.restart();
  if (change === "agent") {
    f.h.herdrSays({ ...f.pane, agent: "pi" });
    await f.snapshot();
    f.chat("pi"); // the replacement has no structured terminal turn end
    expect(shownStatus(await f.snapshot(), null)).toBe("idle");
  }
  f.h.herdrSays({ ...f.pane, revision: change === "revision" ? 1 : 0 });
  expect(shownStatus(await f.snapshot(), null)).toBe("idle");
  if (change === "revision") expect(f.frames.at(-1)).toBe("idle");
});

it("ends a shown hint when another send replaces it, though that send is never confirmed", () => {
  serveRuntime(HERDR_CORE);
  const frames: { pane_id: string; fap_working?: true }[] = [];
  const turns = new SidebarTurns({ now: () => 1_000, epoch: () => "e1", agent: () => "claude", revision: () => 0, publish: frame => frames.push(turns.frame(frame)) });
  turns.sending({ pane: "t4", id: "c5.1", agent: "claude", at: 1_000 })();
  expect(frames.at(-1)).toMatchObject({ pane_id: "t4", fap_working: true });
  // a device's send through its own row takes the window, then fails: the first hint must not outlive it
  turns.sending({ pane: "t4", id: "t4.1", agent: "claude", at: 1_000 });
  expect(frames).toHaveLength(2);
  expect(frames.at(-1)).not.toHaveProperty("fap_working");
  turns.clear();
});

it("ends the hint for good when a card makes the pane blocked, so it does not come back once the card is answered", () => {
  const frames: { pane_id: string; fap_working?: true }[] = [];
  const turns = new SidebarTurns({ now: () => 1_000, epoch: () => "e1", agent: () => "claude", revision: () => 0, publish: frame => frames.push(turns.frame(frame)) });
  turns.sending({ pane: "t4", id: "c5.1", agent: "claude", at: 1_000 })();
  expect(frames.at(-1)).toMatchObject({ fap_working: true });
  expect(turns.frame({ type: "pane-status", pane_id: "t4", agent_status: "blocked" })).not.toHaveProperty("fap_working");
  expect(turns.frame({ type: "pane-status", pane_id: "t4", agent_status: "unknown" })).not.toHaveProperty("fap_working");
  turns.clear();
});
