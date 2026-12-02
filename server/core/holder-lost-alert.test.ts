import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";

import type { HerdrPane } from "../../shared/protocol.ts";
import { TERMINALS_LOST_NOTIFICATION_BODY } from "../../shared/notify-policy.ts";
import { startFakePushService, type FakePushService } from "../push.fake.ts";
import { handlers, hub } from "./status.fake.ts";

let device: FakePushService;
beforeAll(async () => { device = await startFakePushService(); });
afterAll(() => device.stop());

const panes = ["w1:p1", "w1:p2", "w1:p3"].map((pane_id) => ({ pane_id, workspace_id: "w1", tab_id: "w1:t1", agent: "claude", agent_status: "working" }) as HerdrPane);

it("tells a lost holder once for the PC, and no pane's end", async () => {
  const h = hub(undefined, undefined, undefined, undefined, { short: 0, long: 0, longTurn: 0 });
  h.status.push.subscribe(device.subscription);
  h.herdrSays(...panes);
  handlers.onBaseline(panes);
  await h.snapshot();
  const told = spyOn(h.status.push, "onTerminalsLost");
  // hc 0.1.23 with its holder killed: each terminal reports the loss, a plain one then closes, a kept one comes back
  panes.forEach(() => handlers.onHolderLost());
  handlers.onPaneClosed(panes[2]!.pane_id);
  expect(told).toHaveBeenCalledTimes(1);
  await told.mock.results[0]!.value;
  expect(device.received.map(({ payload }) => ({ pane: payload.pane_id, title: payload.title, body: payload.body, tag: payload.tag, kind: payload.kind })))
    .toEqual([{ pane: null, title: expect.any(String), body: TERMINALS_LOST_NOTIFICATION_BODY, tag: "herdr-pc-terminals-lost", kind: "ended" }]);
  expect([h.terminalsLost(), h.ended()]).toEqual([1, { push: [], frames: 0 }]);
});
