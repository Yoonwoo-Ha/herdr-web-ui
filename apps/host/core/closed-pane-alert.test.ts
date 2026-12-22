import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn, type Mock } from "bun:test";

import type { AgentStatus, HerdrPane } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import { startFakePushService, type FakePushService } from "../services/notify/push.fake.ts";
import { useStatusFixtures, handlers } from "./status.fake.ts";

const { hub } = useStatusFixtures();

let device: FakePushService;
beforeAll(async () => { device = await startFakePushService(); });
afterAll(() => device.stop());
beforeEach(() => { device.received.length = 0; });

const pane = { pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_1", agent: "gemini", agent_status: "working" } as HerdrPane;
const moved = { ...pane, pane_id: "w2:p1", workspace_id: "w2", tab_id: "w2:t1" } as HerdrPane;
const bodies: Record<"blocked" | "done", string> = { blocked: "waiting for your input", done: "work finished" };

it.each(["client", "alert timer"])("cancels a queued finish when the %s first observes a replacement herdr", async (first) => {
  let identity = "old";
  const h = hub(undefined, undefined, undefined, () => identity, { short: 0, long: 0, longTurn: 0 });
  (h.status.push.onStatus as Mock<typeof h.status.push.onStatus>).mockRestore();
  h.status.push.subscribe(device.subscription);
  h.herdrSays(pane);
  handlers.onBaseline([pane]);
  await h.snapshot();
  handlers.onStatus(pane.pane_id, "done", "gemini");
  identity = "new";
  const replacement = { ...pane, terminal_title: "replacement title", agent_status: "idle" };
  h.herdrSays(replacement);
  const lookup = spyOn(herdr, "paneGet").mockResolvedValue(replacement);
  try {
    if (first === "client") await h.status.clientSnapshot();
    await h.status.push.settled();
    expect(device.received).toEqual([]);
    expect(lookup).not.toHaveBeenCalled();
  } finally { lookup.mockRestore(); }
});

it.each(["destination status", "destination roster", "repeated destination roster", "destination's first blocked reading"] as const)("keeps a question when the %s arrives before the move (#4709)", async (first) => {
  const h = hub(undefined, undefined, undefined, undefined, { short: 0, long: 0, longTurn: 0 });
  (h.status.push.onStatus as Mock<typeof h.status.push.onStatus>).mockRestore();
  h.status.push.subscribe(device.subscription);
  h.herdrSays(pane);
  handlers.onBaseline([pane]);
  await h.snapshot();

  if (first === "destination status") {
    await h.status.push.onStatus(moved.pane_id, "working");
    await h.status.push.onStatus(moved.pane_id, "blocked");
    handlers.onPaneMoved(pane.pane_id, moved.pane_id, "working");
  } else {
    await h.status.push.onStatus(pane.pane_id, "blocked");
    const roster = [{ ...moved, agent_status: "blocked" }];
    if (first === "destination's first blocked reading") {
      // A transcript tracker can report blocked during the snapshot before B has a push baseline.
      await h.status.push.onStatus(moved.pane_id, "blocked");
    }
    if (first === "repeated destination roster") handlers.onBaseline(roster, new Set([pane.pane_id]));
    handlers.onBaseline(roster);
    handlers.onPaneMoved(pane.pane_id, moved.pane_id, "blocked");
  }

  await h.status.push.settled();
  expect(device.received.map(({ payload }) => ({ id: payload.pane_id, body: payload.body })))
    .toEqual([{ id: moved.pane_id, body: bodies.blocked }]);
});

it("does not move a queued finish into a roster showing the terminal already blocked", async () => {
  const h = hub(undefined, undefined, undefined, undefined, { short: 0, long: 0, longTurn: 0 });
  (h.status.push.onStatus as Mock<typeof h.status.push.onStatus>).mockRestore();
  h.status.push.subscribe(device.subscription);
  h.herdrSays(pane);
  handlers.onBaseline([pane]);
  await h.snapshot();

  await h.status.push.onStatus(pane.pane_id, "done");
  handlers.onBaseline([{ ...moved, agent_status: "blocked" }]);
  handlers.onPaneMoved(pane.pane_id, moved.pane_id, "done");

  await h.status.push.settled();
  // the question nobody had heard of is told, and the finish before it is not
  expect(device.received.map(({ payload }) => ({ id: payload.pane_id, body: payload.body }))).toEqual([{ id: moved.pane_id, body: bodies.blocked }]);
});

it("does not cancel a tracked agent's question when the move describes its provider", async () => {
  const h = hub(undefined, undefined, undefined, undefined, { short: 0, long: 0, longTurn: 0 });
  (h.status.push.onStatus as Mock<typeof h.status.push.onStatus>).mockRestore();
  h.status.push.subscribe(device.subscription);
  h.herdrSays(pane);
  handlers.onBaseline([pane]);
  await h.snapshot();
  await h.status.push.onStatus(pane.pane_id, "blocked");
  const tracks = spyOn(h.status.gjc, "tracks").mockImplementation((id) => id === pane.pane_id);
  try { handlers.onPaneMoved(pane.pane_id, moved.pane_id, "working"); }
  finally { tracks.mockRestore(); }
  handlers.onBaseline([moved]);
  await h.status.push.settled();
  expect(device.received.map((sent) => sent.payload.pane_id)).toEqual([moved.pane_id]);
});

it("names the window a local pane is in, as the browser's own alert does", async () => {
  const h = hub(undefined, undefined, undefined, undefined, { short: 0, long: 0, longTurn: 0 });
  (h.status.push.onStatus as Mock<typeof h.status.push.onStatus>).mockRestore();
  h.status.push.subscribe(device.subscription);
  const titled = { ...pane, terminal_title: "\u03c0 - distark_config", terminal_title_stripped: "\u03c0 - distark_config" } as HerdrPane;
  h.herdrSays(titled);
  handlers.onBaseline([titled], undefined, undefined, undefined, [{ tab_id: "w1:t1", workspace_id: "w1", label: "ovis", number: 7 }]);
  await h.snapshot();
  await h.status.push.onStatus(titled.pane_id, "blocked");
  await h.status.push.settled();
  // the fresh pane.get the local alert reads says "distark_config": the seeded window names it
  expect(device.received.map((sent) => sent.payload.title)).toEqual(["distark_config \u00b7 ovis"]);
});

// #4217: the hub's real push service, driven through the collector handlers the hub registers
describe.each(["blocked", "done"] as const)("a %s alert still waiting when its pane goes away", (status: AgentStatus & keyof typeof bodies) => {
  const move = (agent_status: AgentStatus) => {
    const destination = { ...moved, agent_status };
    handlers.onPaneMoved(pane.pane_id, destination.pane_id, agent_status);
    handlers.onBaseline([destination]);
  };
  it.each([
    ["is delivered when the pane stays", () => {}, [pane.pane_id]],
    ["is called off when the pane closes", () => handlers.onPaneClosed(pane.pane_id), []],
    ["is called off when a snapshot no longer lists the pane (its tab, workspace or worktree closed)", () => handlers.onBaseline([]), []],
    ["is delivered under the new ID when the pane moves without a status change", () => move(status), [moved.pane_id]],
    ["calls off only the question when the pane moves and is already working", () => move("working"), status === "blocked" ? [] : [moved.pane_id]],
  ] as const)("%s", async (_label, away, expected) => {
    // no wait: the alert's timer still fires only after the synchronous close, move or snapshot below
    const h = hub(undefined, undefined, undefined, undefined, { short: 0, long: 0, longTurn: 0 });
    (h.status.push.onStatus as Mock<typeof h.status.push.onStatus>).mockRestore();
    h.status.push.subscribe(device.subscription);
    h.herdrSays(pane);
    handlers.onBaseline([pane]);
    await h.snapshot();
    handlers.onStatus(pane.pane_id, status, "gemini");
    away();
    await h.status.push.settled();
    expect(device.received.map((push) => ({ pane: push.payload.pane_id, body: push.payload.body })))
      .toEqual(expected.map((id) => ({ pane: id, body: bodies[status] })));
  });
});

// a status names no conversation: the finish may be the next one's own, a question that is gone is not
it.each([["blocked", "calls off", []], ["done", "keeps", [bodies.done]]] as const)("on a verified conversation switch a pending %s alert: %s it", async (status, _does, expected) => {
  const h = hub(undefined, undefined, undefined, undefined, { short: 1000, long: 1000, longTurn: 0 });
  (h.status.push.onStatus as Mock<typeof h.status.push.onStatus>).mockRestore();
  h.status.push.subscribe(device.subscription);
  const selected = (value: string) => ({ ...pane, agent_session: { agent: "gemini", kind: "id", source: "hook", value } });
  h.herdrSays(selected("first"));
  handlers.onBaseline([selected("first")]);
  await h.snapshot();
  handlers.onStatus(pane.pane_id, status, "gemini");
  h.herdrSays(selected("next"));
  await h.snapshot();
  await h.status.push.settled();
  expect(device.received.map((sent) => sent.payload.body)).toEqual([...expected]);
});
