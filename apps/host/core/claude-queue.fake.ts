import { spyOn } from "bun:test";
import type { HerdrPane, PendingMessage, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { claudeShowing } from "../agents/claude/claude-box.fake.ts";
import { selectedClaudePane } from "../agents/claude/claude-selection.ts";
import * as herdr from "../herdr/client.ts";
import { connectionData, type Client } from "./connections.ts";
import { createPendingDelivery } from "./pending.ts";

/** One attached writer and a pane whose serialized lane the test can release. */
export function claudeQueue(paneId: string, lane: Promise<void>, beforeWrite?: (step: "paste" | "Enter") => void | string, busy = false) {
  const settled = Promise.withResolvers<void>();
  const writes: string[] = [];
  /** the generation each message sent at once was bound to */
  const bound: (string | undefined)[] = [];
  let refusal: string | undefined;
  const visible = new Map<string, PendingMessage>();
  let reply: Extract<ServerMessage, { type: "pending-result" }> | undefined;
  let screen = "";
  spyOn(herdr, "paneScrollInfo").mockResolvedValue(null);
  spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen, pane_id: paneId, tab_id: "t", workspace_id: "w",
    revision: 0, truncated: false, source: "visible", format: "text" }));
  spyOn(herdr, "paneSendText").mockImplementation(async (_id, text, _socket, guard, confirm) => {
    if (beforeWrite && ((confirm && !await confirm()) || (guard && !guard()))) throw new herdr.HerdrError("cancelled", "Admission refused");
    const given = beforeWrite?.("paste");
    screen = given ?? screen;
    if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "Paste refused");
    writes.push("paste");
    // Claude draws the paste in its box
    if (given === undefined) screen = claudeShowing(text);
  });
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_id, keys, _socket, guard, confirm) => {
    screen = beforeWrite?.("Enter") ?? screen;
    if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "Enter refused");
    writes.push(...keys);
  });
  const row: HerdrPane = { pane_id: paneId, terminal_id: paneId, workspace_id: "w", tab_id: "t", agent: "claude",
    agent_status: "working", cwd: "/tmp", focused: false, revision: 0 };
  const owner = {
    data: connectionData({ deviceId: undefined, readOnly: false }),
    getBufferedAmount: () => 0,
    send: (value: string) => {
      const frame = JSON.parse(value) as ServerMessage;
      if (frame.type === "pending-result") reply = frame;
      if (frame.type === "submit-result" && !frame.ok) refusal = frame.code;
      if (frame.type === "pending-messages") {
        for (const item of frame.messages) visible.set(item.id, item);
        for (const item of frame.removed ?? []) visible.delete(item.id);
        if (frame.removed?.length || frame.messages.some(message => message.state === "held" || message.state === "uncertain")) settled.resolve();
      }
      return 1;
    },
  } as Client;
  owner.data.attached.set(paneId, { keepSize: false });
  let tail: Promise<unknown> = lane;
  const serialize = <T>(_pane: string, task: () => T | Promise<T>): Promise<T> => {
    const run = tail.then(task);
    tail = run;
    return run;
  };
  const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true,
    member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 120 };
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
    sight: (() => ({ facts: () => facts, write: () => {} })) as unknown as Parameters<typeof createPendingDelivery>[0]["sight"],
    laneBusy: () => busy, serialize, lastTyped: new Map(), submitText: async (...[, , , , , , submission]) => { writes.push("immediate"); bound.push(submission?.submittedClaude); }, authorizeSocket: () => {},
    clientSnapshot: async (): Promise<SessionSnapshot> => ({ panes: [await selectedClaudePane(row)], agents: [], layouts: [],
      tabs: [], workspaces: [], protocol: 1, version: "test" }),
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  });
  return {
    occupy: (until: Promise<void>) => {
      busy = true;
      return serialize(paneId, () => until.finally(() => { busy = false; }));
    },
    steer: async () => {
      const held = [...visible.values()].find(row => row.state === "held");
      if (!held) throw new Error("Expected a held message");
      await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 3, pane_id: paneId, pending_id: held.id, action: "steer", resend_generation: 0 });
      return reply;
    },
    first: () => delivery.queueFirstMessage(paneId, "FIRST", "claude", owner.data.connectionId),
    submit: () => delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: paneId, text: "FOLLOWUP", payload: "FOLLOWUP", delivery: "queue" }),
    refusal: () => refusal,
    now: async () => {
      await delivery.pendingFrames.submit(owner, { type: "submit", id: 4, pane_id: paneId, text: "AT ONCE", payload: "AT ONCE" });
      return bound;
    },
    resend: async () => {
      await delivery.pendingFrames.submit(owner, { type: "submit", id: 2, pane_id: paneId, text: "FOLLOWUP", payload: "FOLLOWUP", resend_id: "old-copy" });
      return writes;
    },
    list: () => delivery.pending.list(owner, paneId),
    drain: async () => {
      row.agent_status = "idle";
      delivery.pending.status(paneId, "idle");
      delivery.drainPending(paneId);
      await settled.promise;
      return writes;
    },
  };
}
