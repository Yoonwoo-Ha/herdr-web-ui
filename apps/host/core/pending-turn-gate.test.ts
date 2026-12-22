import { foregroundChoice, forgetAbsentClaudePanes } from "../agents/claude/claude-selection.ts";
import * as claudeSessions from "../agents/claude/claude-sessions.ts";
// The queue's turn gate (#4118): once the queue has typed a message and its Enter, it types no further message of the
// pane until statuses that came after that Enter have shown the turn to start and to finish. A pane with Codex in
// front and one page, as in pending-left-lease.test.ts: the real createPendingDelivery, PendingInputs and
// interruptCodexSteering, with herdr's client faked. `on.keys` is what herdr and the agent do as a key lands.
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import * as codexRuntime from "../approvals/codex.ts";
import * as codexSend from "../agents/codex/codex-send.ts";
import { CodexServers } from "../approvals/codex-servers.ts";
import { ApprovalHub } from "../approvals/hub.ts";
import type { StatusCollectorDeps } from "../herdr-host/collector.ts";
import * as gjc from "../agents/gjc/gjc-status.ts";
import * as herdr from "../herdr/client.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { TaskOutcome } from "../../../packages/protocol/session-turn.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { PendingInputs } from "../panes/pending-input.ts";
import * as processStart from "../platform/process-start.ts";
import { connectionData } from "./connections.ts";
import { holdingCore, PAINTS } from "./holding-core.fake.ts";
import { serialLane } from "./pending.fake.ts";
import { createPendingDelivery } from "./pending.ts";
import { useStatusFixtures, claude, handlers, originalCollector } from "./status.fake.ts";

const { hub, root } = useStatusFixtures();

afterEach(() => { forgetAbsentClaudePanes([]); mock.restore(); });

type Row = { id: string; state: string; text: string; error?: { code: string } };
const steeringPanel = (entry: string) => `• Working (2s • esc to interrupt)\n• Messages to be submitted after next tool call (press esc to interrupt and send immediately)\n  ↳ ${entry}\n› Ask Codex to do anything\n  gpt-6.1 default · /workspace\n`;

/** `argv`: the Codex process herdr reports in front; `options`: added to createPendingDelivery's options. */
function pane(argv: string[] = ["codex"], options: Record<string, unknown> = {}) {
  const typed: string[] = [];
  const now = { status: "working", screen: "", session: null as HerdrPane["agent_session"] };
  const on: { keys?: ((keys: string[]) => void) | undefined; read?: (count: number) => void; frame?: (() => void) | undefined; submit?: () => { over: Promise<boolean> }; beforeWrite?: (write: "paste" | "key") => void } = {};
  let reads = 0;
  spyOn(processStart, "processStartedAtAsync").mockImplementation(async () => 1000);
  spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv }] }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
  spyOn(herdr, "paneRead").mockImplementation(async () => { on.read?.(++reads); return { text: now.screen } as Awaited<ReturnType<typeof herdr.paneRead>>; });
  // As on the connected socket, confirm ownership before the synchronous guard.
  const beforeWrite = async (write: "paste" | "key", guard?: () => boolean, confirm?: () => Promise<boolean>) => {
    on.beforeWrite?.(write);
    if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "the write was withheld");
  };
  spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _socket, guard, confirm) => {
    await beforeWrite("paste", guard, confirm);
    typed.push(text.replace("\u001b[200~", "paste:").replace("\u001b[201~", ""));
  });
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard, confirm) => {
    await beforeWrite("key", guard, confirm);
    typed.push(keys.join(","));
    on.keys?.(keys);
  });
  const frames: { type: string; removed?: unknown[] }[] = [];
  const page = { data: connectionData({ deviceId: undefined, readOnly: false }), getBufferedAmount: () => 0, send: (value: string) => { frames.push(JSON.parse(value)); queueMicrotask(() => on.frame?.()); return 1; } };
  const { serialize, settled } = serialLane();
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0, currentLifetime: () => "runtime", ...options }, clients: new Set<unknown>([page]), attachments: new Map(), serialize, lastTyped: new Map(),
    sight: () => ({ facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true,
      ready: true, held: false, currentHeld: false, mirror: false, cols: 80 }), write: () => {} }),
    submitText: async () => { typed.push("immediate"); return on.submit?.(); },
    authorizeSocket: () => {},
    clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "codex", agent_status: now.status, agent_session: now.session, focused: false, revision: 0 }] }),
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  } as unknown as Parameters<typeof createPendingDelivery>[0]);
  page.data.attached.set("p", { keepSize: false });
  /** what status.ts does with a status event of herdr's: pending.status, then drainPending */
  const event = (status: "working" | "idle"): void => { delivery.pending.status("p", status); delivery.drainPending("p"); };
  let id = 0;
  /** a chat message sent while the agent works: pendingFrames.submit with delivery "queue" */
  const queue = async (text: string): Promise<void> => { await delivery.pendingFrames.submit(page as never, { type: "submit", id: ++id, pane_id: "p", text, payload: text, delivery: "queue" } as never); };
  const rows = (): string[] => (delivery.pending.list(page as never, "p") as Row[]).map((row) => `${row.text} ${row.state}`);
  /** Send now on a pending row: pendingFrames["pending-action"], action "steer" */
  const sendNow = (text: string): Promise<void> => {
    const row = (delivery.pending.list(page as never, "p") as Row[]).find((candidate) => candidate.text === text);
    if (!row) throw new Error(`no row ${text}`);
    return delivery.pendingFrames["pending-action"](page as never, { type: "pending-action", id: ++id, pane_id: "p", pending_id: row.id, action: "steer" } as never);
  };
  /** herdr reads the turn the queue's last Enter started, and its end: the queue goes on */
  const turnSeen = async (): Promise<void> => {
    on.keys = undefined;
    now.status = "working"; event("working");
    now.status = "idle"; event("idle");
    await settled();
  };
  /** a chat message sent at once: pendingFrames.submit with no delivery */
  const send = async (text: string): Promise<void> => { await delivery.pendingFrames.submit(page as never, { type: "submit", id: ++id, pane_id: "p", text, payload: text } as never); };
  return { delivery, typed, now, on, settled, event, queue, send, rows, sendNow, turnSeen, frames, page };
}

const selectedThread = (selection: string) => ({ agent: "codex", source: "ovis:codex", kind: "id", value: "thread", selection });
const selectedTarget = (selection: string) => sessionBinding({ pane_id: "p", terminal_id: "p", agent: "codex", agent_session: selectedThread(selection) }, "runtime")!;

it.each([
  { delivery: "queue", status: "working" }, { delivery: "queue", status: "idle" }, { delivery: "hold", status: "working" },
] as const)("rejects a Codex $delivery if the selection changes before the pane's serialized turn ($status)", async ({ delivery, status }) => {
  const d = pane();
  let selection = "first";
  d.now.status = status;
  d.now.session = selectedThread(selection);
  spyOn(codexRuntime, "servedSelection").mockImplementation(() => ({ threadId: "thread", selection }));
  const frame = { type: "submit" as const, id: 1, pane_id: "p", text: "follow-up", payload: "follow-up", delivery, agent_only: true as const, pending_target: selectedTarget(selection) };
  const sending = d.delivery.pendingFrames.submit(d.page as never, frame);
  selection = "resumed";
  d.now.session = selectedThread(selection);
  await sending;
  expect(d.frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
  expect(d.rows()).toEqual([]);
  expect(d.typed).toEqual([]);
});

it.each(["›", "»"])("keeps a native Codex follow-up out of an unstyled draft with a shortcuts footer (%s)", async marker => {
  const d = pane();
  d.now.screen = `• Working (2s • esc to interrupt)\n${marker} unfinished draft\n  ? for shortcuts`;
  await d.delivery.pendingFrames.submit(d.page as never, { type: "submit", id: 1, pane_id: "p", text: "later", payload: "later",
    delivery: "queue", agent_only: true, queue_agent: "codex" });
  expect(d.typed).toEqual([]);
  expect(d.rows()).toEqual(["later queued"]);
  await d.turnSeen();
  expect(d.typed).toEqual([]);
  expect(d.rows()).toEqual(["later held"]);
});

it.each(["working", "idle", "other-thread", "turn-wait"] as const)("uses the current Codex queue binding at commit (%s)", async mode => {
  const d = pane();
  d.now.session = selectedThread("first");
  d.now.screen = "• Working (2s • esc to interrupt)\n›\n  ? for shortcuts";
  spyOn(codexRuntime, "servedSelection").mockReturnValue({ threadId: "thread", selection: "first" });
  spyOn(codexSend, "confirmCodexMessage").mockImplementation(async () => mode !== "other-thread" || !d.typed.length);
  if (mode === "turn-wait") d.delivery.pending.awaitTurn("p");
  d.on.beforeWrite = step => { if (step === "paste" && mode === "idle") d.now.status = "idle"; };
  await d.delivery.pendingFrames.submit(d.page as never, { type: "submit", id: 1, pane_id: "p", text: "later", payload: "later",
    delivery: "queue", agent_only: true, queue_agent: "codex", pending_target: selectedTarget("first") });
  expect(d.typed).toEqual(mode === "turn-wait" ? [] : mode === "other-thread" ? ["paste:later"] : ["paste:later", mode === "working" ? "Tab" : "Enter"]);
  expect(d.rows()).toEqual(mode === "turn-wait" ? ["later queued"] : []);
});

it.each(["standalone", "missing", "unverified", "appeared"] as const)("checks a Codex native queue request without a supplied session target (%s)", async mode => {
  const d = pane();
  d.now.screen = "• Working (2s • esc to interrupt)\n›\n  ? for shortcuts";
  let managed = mode === "missing";
  if (managed) d.now.session = selectedThread("first");
  if (mode === "unverified") d.now.session = { agent: "codex", source: "ovis:codex", kind: "id", value: "thread" };
  spyOn(codexRuntime, "servedSelection").mockImplementation(() => managed ? { threadId: "thread", selection: "first" } : null);
  if (mode === "appeared") d.on.beforeWrite = step => { if (step === "key") managed = true; };
  await d.delivery.pendingFrames.submit(d.page as never, { type: "submit", id: 1, pane_id: "p", text: "later", payload: "later",
    delivery: "queue", agent_only: true, queue_agent: "codex" });
  expect(d.typed).toEqual(mode === "standalone" ? ["paste:later", "Tab"] : mode === "appeared" ? ["paste:later"] : []);
  expect(d.frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: mode === "standalone" });
});

it("rejects a held Codex message when the live selection has moved ahead of the snapshot", async () => {
  const d = pane();
  d.now.session = selectedThread("first");
  spyOn(codexRuntime, "servedSelection").mockReturnValue({ threadId: "thread", selection: "resumed" });
  await d.delivery.pendingFrames.submit(d.page as never, { type: "submit", id: 1, pane_id: "p", text: "hold", payload: "hold",
    delivery: "hold", agent_only: true, pending_target: selectedTarget("first") });
  expect(d.frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
  expect(d.rows()).toEqual([]);
});

it("keeps a guarded Codex queue receipt with its original selection through Send now", async () => {
  const d = pane();
  let selection = "first";
  d.now.session = selectedThread(selection);
  spyOn(codexRuntime, "servedSelection").mockImplementation(() => ({ threadId: "thread", selection }));
  const frame = { type: "submit" as const, id: 1, pane_id: "p", text: "follow-up", payload: "follow-up", delivery: "hold" as const, agent_only: true as const, pending_target: selectedTarget(selection) };
  await d.delivery.pendingFrames.submit(d.page as never, frame);
  expect(d.rows()).toEqual(["follow-up held"]);
  selection = "resumed";
  d.now.session = selectedThread(selection);
  await d.delivery.pendingFrames.submit(d.page as never, { ...frame, pending_target: selectedTarget(selection) });
  expect(d.frames.at(-1)).toMatchObject({ type: "submit-result", ok: false, code: "invalid_submit_id" });
  await d.sendNow("follow-up");
  expect(d.frames.find(frame => frame.type === "pending-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
  expect(d.typed).toEqual([]);
});

it("does not retarget a saved held copy after its owner disconnects", async () => {
  const d = pane();
  let selection = "first";
  d.now.session = selectedThread(selection);
  spyOn(codexRuntime, "servedSelection").mockImplementation(() => ({ threadId: "thread", selection }));
  const original = selectedTarget(selection);
  const frame = { type: "submit" as const, pane_id: "p", text: "saved", payload: "saved", agent_only: true as const };
  await d.delivery.pendingFrames.submit(d.page as never, { ...frame, id: 1, delivery: "hold", pending_target: original });
  const saved = d.delivery.pending.list(d.page as never, "p")[0]!;
  expect(saved.pending_target).toBe(original);
  d.delivery.pending.close(d.page as never);
  const another = { ...d.page, data: connectionData({ deviceId: undefined, readOnly: false }) };
  selection = "other";
  d.now.session = selectedThread(selection);
  for (const [i, pending_target] of [original, selectedTarget(selection), undefined].entries()) {
    await d.delivery.pendingFrames.submit(another as never, { ...frame, id: i + 2, delivery: "immediate", resend_id: saved.id,
      ...(pending_target ? { pending_target } : {}) });
    expect(d.frames.at(-1)).toMatchObject({ ok: false, code: "pending_target_changed" });
  }
  expect(d.typed).toEqual([]);
});

it("replays a held command on an immediate retry only for the original selection", async () => {
  const d = pane();
  d.now.session = selectedThread("first");
  spyOn(codexRuntime, "servedSelection").mockReturnValue({ threadId: "thread", selection: "first" });
  d.page.data.deviceId = "device";
  d.page.data.commandBrowser = crypto.randomUUID();
  const frame = { type: "submit" as const, command_key: crypto.randomUUID(), pane_id: "p", text: "continue", payload: "continue", agent_only: true as const };
  await d.delivery.pendingFrames.submit(d.page as never, { ...frame, id: 1, delivery: "hold", pending_target: selectedTarget("first") });
  await d.delivery.pendingFrames.submit(d.page as never, { ...frame, id: 2, expected_target: selectedTarget("first") });
  await d.delivery.pendingFrames.submit(d.page as never, { ...frame, id: 3, expected_target: selectedTarget("resumed") });
  expect(d.frames.filter(frame => frame.type === "submit-result")).toMatchObject([
    { ok: true, pending: { state: "held" } }, { ok: true, replayed: true, pending: { state: "held" } }, { ok: false, code: "invalid_submit_id" },
  ]);
  expect(d.typed).toEqual([]);
});

it.each(["unchanged", "resumed", "unknown", "paste", "key", "learned before Enter", "native"])("keeps a queued message with its Codex selection (%s)", async when => {
  const d = pane();
  const learned = when === "learned before Enter";
  if (!learned) d.now.session = selectedThread("first");
  let selection = "first";
  spyOn(codexRuntime, "servedSelection").mockImplementation(() => selection ? { threadId: "thread", selection } : null);
  spyOn(codexSend, "confirmCodexMessage").mockImplementation(async (_pane, identity) => !!selection && identity.codexSelection === selection);
  d.event("working");
  await d.queue("follow-up");
  if (when === "resumed") { selection = "resumed"; d.now.session = selectedThread(selection); }
  if (when === "unknown") { d.now.session = null; selection = ""; }
  d.on.beforeWrite = write => {
    if (learned && write === "paste") d.now.session = selectedThread("first");
    if (when === write || (learned && write === "key")) selection = "resumed";
  };
  if (when === "native") {
    spyOn(herdr, "paneGet").mockResolvedValue({ pane_id: "p", terminal_id: "p", agent: "codex", agent_session: d.now.session } as HerdrPane);
    spyOn(codexRuntime, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
    spyOn(codexRuntime, "servedTurn").mockImplementation(async (_pane, _thread, _text, _id, mayWrite) => {
      selection = "resumed";
      if (!mayWrite()) return "unsent";
      d.typed.push("turn/start");
      return { turn: "started", over: Promise.resolve(true) };
    });
  }
  d.now.status = "idle";
  d.event("idle");
  await d.settled();
  const pasted = when === "key" || learned;
  expect(d.typed).toEqual(when === "unchanged" ? ["paste:follow-up", "Enter"] : pasted ? ["paste:follow-up"] : []);
  expect(d.rows()).toEqual(when === "unchanged" ? [] : [pasted ? "follow-up uncertain" : "follow-up held"]);
});

it("tells the receipt of a queued message the turn the queue started for it, and how that turn ended", async () => {
  const d = pane();
  d.page.data.deviceId = "device";
  d.page.data.commandBrowser = crypto.randomUUID();
  d.now.session = selectedThread("first");
  spyOn(codexRuntime, "servedSelection").mockImplementation(() => ({ threadId: "thread", selection: "first" }));
  spyOn(codexSend, "confirmCodexMessage").mockImplementation(async () => true);
  spyOn(herdr, "paneGet").mockResolvedValue({ pane_id: "p", terminal_id: "p", agent: "codex", agent_session: d.now.session } as HerdrPane);
  spyOn(codexRuntime, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
  const ended = Promise.withResolvers<TaskOutcome>();
  spyOn(codexRuntime, "servedTurn").mockImplementation(async (_pane, _thread, _text, _id, mayWrite) => {
    if (!mayWrite()) return "unsent";
    d.typed.push("turn/start");
    return { turn: "started", over: ended.promise.then(() => true), task: { id: "turn-7", outcome: ended.promise } };
  });
  const key = crypto.randomUUID();
  const receipt = () => {
    d.delivery.pendingFrames["task-lookup"](d.page as never, { type: "task-lookup", pane_id: "p", request_id: key });
    return d.frames.findLast(frame => frame.type === "task-receipt");
  };
  d.event("working");
  await d.delivery.pendingFrames.submit(d.page as never, { type: "submit", id: 1, pane_id: "p", text: "follow-up", payload: "follow-up", delivery: "queue", command_key: key });
  expect(receipt()).toMatchObject({ state: "accepted" });
  d.now.status = "idle";
  d.event("idle");
  await d.settled();
  expect(d.typed).toEqual(["turn/start"]);
  expect(d.rows()).toEqual([]);
  expect(receipt()).toMatchObject({ state: "started", turn_id: "turn-7" });
  ended.resolve("failed");
  await ended.promise;
  expect(receipt()).toMatchObject({ state: "failed", turn_id: "turn-7" });
});

it("cancels Send now if the Codex selection changes during the server's steer lookup", async () => {
  let selection = "first";
  spyOn(codexRuntime, "servedSelection").mockImplementation(() => ({ threadId: "thread", selection }));
  const d = pane(["codex"], { codexServers: {
    steerTarget: () => ({
      threadId: "thread",
      send: async (_text: string, _id: string, checkPane: () => Promise<void>, writing: () => void) => {
        await checkPane();
        selection = "resumed";
        writing();
        d.typed.push("turn/steer");
        return "accepted";
      },
    }),
  } });
  d.now.session = selectedThread(selection);
  d.event("working");
  await d.queue("now");
  await d.sendNow("now");
  expect(selection).toBe("resumed");
  expect(d.typed).toEqual([]);
  expect(d.frames.find(frame => frame.type === "pending-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
});

it("refuses a first message on Send now once Codex no longer reports its selected thread", async () => {
  const d = pane();
  d.now.session = selectedThread("first");
  const first = await d.delivery.queueFirstMessage("p", "first", "codex", null, 41001);
  await d.settled();
  d.now.session = null;
  d.now.status = "idle";
  await d.delivery.pendingFrames["pending-action"](d.page as never, { type: "pending-action", id: 2, pane_id: "p", pending_id: first.id, action: "steer" });
  expect(d.typed).toEqual([]);
  expect(d.frames.find(frame => frame.type === "pending-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
});

describe("the queue's turn gate (#4118)", () => {
  it("A: types nothing behind a Send now whose Enter landed as the turn ended, until that Enter's own turn is seen", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    await d.queue("Y");
    // every read of X's send says working; its Enter lands as the turn ends, and that turn's idle is applied right after
    d.on.keys = (keys) => {
      if (!keys.includes("Enter") || d.typed.filter((key) => key === "Enter").length !== 1) return;
      d.now.status = "idle";
      d.event("idle");
    };
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.rows()).toEqual(["X uncertain", "Y queued"]);
    await d.turnSeen();
    expect(d.typed).toEqual(["paste:X", "Enter", "paste:Y", "Enter"]);
  });

  it("A': a ready told just before a Send now's Enter makes that Enter a turn of its own, which a later submit's idle reading does not end", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    await d.queue("Y");
    // the 6th screen read of a Send now is the last before its Enter (noMaskedPrompt), after the read that said working
    d.on.read = (count) => { if (count === 6) { d.now.status = "idle"; d.delivery.pending.status("p", "idle"); } };
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.delivery.pending.current("p")).toBe("idle");
    // herdr still reads idle (X's turn has begun, herdr has not said so); the user queues Z
    await d.queue("Z");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.rows()).toEqual(["X uncertain", "Y queued", "Z queued"]);
    await d.turnSeen();
    expect(d.typed).toEqual(["paste:X", "Enter", "paste:Y", "Enter"]);
    await d.turnSeen();
    expect(d.typed).toEqual(["paste:X", "Enter", "paste:Y", "Enter", "paste:Z", "Enter"]);
    expect(d.rows()).toEqual(["X uncertain"]);
  });

  // B stays open (#4118): no herdr event carries its order against a snapshot, and every rule that takes an event as older
  // than a snapshot held the queue when herdr never sent the event a snapshot's reading was waiting for (#4158)
  it("B (open, #4118): status events that a snapshot overtook still pass for the turn the queue's Enter started", async () => {
    const d = pane();
    // herdr's working event is still on its way when X is queued from a snapshot that says working
    await d.queue("X");
    // the turn ends, and the snapshot of Y's submit says so before the events do: the queue takes up X
    d.now.status = "idle";
    // as X's Enter is written, the two events of the old turn are applied
    d.on.keys = (keys) => {
      if (!keys.includes("Enter") || d.typed.filter((key) => key === "Enter").length !== 1) return;
      d.event("working");
      d.event("idle");
    };
    await d.queue("Y");
    await d.settled();
    // once fixed: ["paste:X", "Enter"], with Y queued until X's own turn is seen
    expect(d.typed).toEqual(["paste:X", "Enter", "paste:Y", "Enter"]);
  });

  // hc holds a key sent by name until nobody has typed for 3 s, our own paste included, and the attach a key goes on at
  // once takes time as well. Codex can have moved on by then: Escape is "No" on an approval, and ends a turn.
  const APPROVAL = "Would you like to run the following command?\n\n  $ npm test\n\n› 1. Yes, proceed (y)\n  2. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel\n";
  it.each([
    ["kitty's keys", PAINTS.kitty, '"\\u001b[27u" on the paste'], ["no keyboard mode", PAINTS.legacy, '"\\u001b" on the paste'],
    ["Windows", PAINTS.conpty, '"\\u001b" on the paste'],
  ])("Send now on herdr-core presses Codex's Escape right after the last look at its queued message (%s)", async (_, paint, escape) => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    using core = holdingCore(join(root, "codex"), { paint, held: () => { d.now.screen = APPROVAL; },
      reached: (key) => { d.now.screen = key === '"\\r"' ? steeringPanel("X") : ""; } });
    await d.sendNow("X");
    await d.settled();
    expect(core.input).toEqual(['"\\r" on the paste', escape]);
    expect(d.rows()).toEqual(["X uncertain"]);
  });

  it.each([
    ["asks for an approval", APPROVAL],
    ["has taken the message into a new turn", "› X\n\n• Working (1s • esc to interrupt)\n› Ask Codex to do anything\n  gpt-6.1 default · /workspace\n"],
    ["asks for a password", "[sudo] password for user:"],
  ])("Send now on herdr-core presses no Escape once Codex %s while the key's attach opens", async (_, screen) => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    using core = holdingCore(join(root, "codex"), {
      reached: (key) => { d.now.screen = key === '"\\r"' ? steeringPanel("X") : ""; },
      painted: () => { if (core.input.length === 1) d.now.screen = screen; } });
    await d.sendNow("X");
    await d.settled();
    expect(core.input).toEqual(['"\\r" on the paste']);
    expect(d.rows()).toEqual(["X uncertain"]);
    expect(d.frames.findLast((frame) => frame.type === "pending-result")).toMatchObject({ ok: false, code: "submit_changed" });
  });

  it("Send now on herdr-core presses no Escape, and lets go of the pane, when the last look at Codex is never answered", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    const limits: (number | undefined)[] = [];
    using core = holdingCore(join(root, "codex"), {
      reached: (key) => { d.now.screen = key === '"\\r"' ? steeringPanel("X") : ""; },
      // as the client does: a read ends at its own limit
      painted: () => { if (core.input.length === 1) spyOn(herdr, "paneRead").mockImplementation((options) => {
        limits.push(options.timeoutMs);
        return Promise.reject(new herdr.HerdrError("timeout", "herdr pane.read timed out"));
      }); } });
    await d.sendNow("X");
    await d.settled();
    expect(core.input).toEqual(['"\\r" on the paste']);
    expect(limits).toEqual([2_000]);
    expect(d.rows()).toEqual(["X uncertain"]);
  });

  it("C: a second Send now during a Codex restart keeps waiting for the restarted turn to start", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    await d.queue("Y");
    await d.queue("Z");
    // Send now on X: after its Enter Codex shows it in the steering panel, and Escape is pressed
    d.on.keys = (keys) => {
      if (keys.includes("Enter")) d.now.screen = steeringPanel("X");
      if (keys.includes("Escape")) d.now.screen = "";
    };
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter", "Escape"]);
    // Send now on Y while herdr still reads working; herdr's idle for the interruption is applied after Y's Enter
    d.on.keys = (keys) => {
      if (!keys.includes("Enter")) return;
      d.now.status = "idle";
      d.event("idle");
    };
    await d.sendNow("Y");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter", "Escape", "paste:Y", "Enter"]);
    expect(d.rows()).toEqual(["X uncertain", "Y uncertain", "Z queued"]);
    await d.turnSeen();
    expect(d.typed).toEqual(["paste:X", "Enter", "Escape", "paste:Y", "Enter", "paste:Z", "Enter"]);
  });

  it("C control: without the second Send now, the interruption's idle types nothing", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    await d.queue("Y");
    d.on.keys = (keys) => {
      if (keys.includes("Enter")) d.now.screen = steeringPanel("X");
      if (keys.includes("Escape")) d.now.screen = "";
    };
    await d.sendNow("X");
    await d.settled();
    d.now.status = "idle";
    d.event("idle");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter", "Escape"]);
    expect(d.rows()).toEqual(["X uncertain", "Y queued"]);
  });

  it("E: a message sent to the queue right behind the queue's Enter waits behind that Enter's turn", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    // the turn ends and the queue types X; herdr has not read X's turn yet
    d.now.status = "idle";
    d.event("idle");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    await d.queue("Y");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.rows()).toEqual(["Y queued"]);
    await d.turnSeen();
    expect(d.typed).toEqual(["paste:X", "Enter", "paste:Y", "Enter"]);
  });

  it("E': a message sent to the queue right behind one the queue typed at once on a pane at rest waits behind its turn", async () => {
    const d = pane();
    d.now.status = "idle";
    d.event("idle");
    await d.queue("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    await d.queue("Y");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.rows()).toEqual(["Y queued"]);
    await d.turnSeen();
    expect(d.typed).toEqual(["paste:X", "Enter", "paste:Y", "Enter"]);
  });

  it("D: a reconcile's older idle snapshot, told after the working event of the turn just started, does not end that turn's wait", async () => {
    const PANE = "w1:p1";
    const shown = (status: string) => ({ pane_id: PANE, workspace_id: "w1", tab_id: "w1:t1", agent: "pi", agent_status: status, cwd: root });
    const pending = new PendingInputs<string, null>(() => {});
    const h = hub(undefined, pending);
    // the real collector, with herdr's two channels faked: the status subscription, and a snapshot that can be held
    type Callbacks = Parameters<StatusCollectorDeps["subscribe"]>[1];
    const subscriptions: { types: string[]; callbacks: Callbacks }[] = [];
    let panes = [shown("working")];
    let held: Promise<void> | null = null;
    let released = false;
    const asked = Promise.withResolvers<void>(), reconciled = Promise.withResolvers<void>();
    const collector = originalCollector({ ...handlers, onReconciled: (read: readonly HerdrPane[]) => { handlers.onReconciled(read); if (released) reconciled.resolve(); } } as never, {
      reconnectMinMs: 5, reconnectMaxMs: 40, backstopMs: 60_000, debounceMs: 5, snapshotRetryMs: 5, replaySettleMs: 5,
      subscribe: (subs, callbacks) => { subscriptions.push({ types: subs.map((sub) => sub.type), callbacks }); queueMicrotask(() => callbacks.onStarted?.()); return { close() {} }; },
      snapshot: async () => { const read = { panes: structuredClone(panes) }; if (held) { asked.resolve(); await held; } return read as never; },
    });
    const emit = (status: string) => subscriptions.filter((sub) => sub.types.includes("pane.agent_status_changed")).at(-1)?.callbacks.onEvent({ event: "pane.agent_status_changed", data: { pane_id: PANE, agent_status: status, agent: "pi" } });
    try {
      h.herdrSays(shown("working"));
      await collector.ready;
      emit("working");
      const x = pending.enqueue("a", PANE, 1, "X", null, { agent: "pi", terminalId: PANE, session: null });
      const y = pending.enqueue("a", PANE, 2, "Y", null, { agent: "pi", terminalId: PANE, session: null });
      // the turn ends; the queue types X, as drainPending and dispatchPending do with the class
      panes = [shown("idle")]; h.herdrSays(shown("idle"));
      emit("idle");
      expect(pending.next(PANE)).toBe(x);
      expect(pending.claim(x, true)).toBe(true);
      pending.committing(x);
      pending.settle(x);
      // a reconcile reads its snapshot while herdr still reads the pane at rest, and the read takes a while
      const release = Promise.withResolvers<void>();
      held = release.promise;
      collector.refresh();
      await asked.promise;
      // herdr reads X's turn; then the reconcile goes on with the snapshot it read before that event
      emit("working");
      held = null;
      released = true;
      release.resolve();
      await reconciled.promise;
      expect(pending.next(PANE)).toBeNull();
      emit("idle");
      expect(pending.next(PANE)).toBe(y);
    } finally { collector.stop(); }
  });

  it("keeps the queue behind a running turn, held by nothing, when a reconcile reads that turn however long it runs", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    const identity = { agent: "codex", terminalId: "p", session: null };
    pending.status("p", "working");
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    const y = pending.enqueue("a", "p", 2, "Y", null, identity);
    pending.status("p", "idle");
    expect(pending.claim(x, true)).toBe(true);
    pending.committing(x);
    pending.settle(x);
    pending.status("p", "working");
    clock = 5;
    pending.baseline("p", "working", 5);
    clock = 60;
    expect(pending.expire()).toEqual([]);
    expect(y.message.state).toBe("queued");
    pending.status("p", "idle");
    expect(pending.next("p")).toBe(y);
  });

  it("B (open, #4118): the older events a reconcile's ready duplicates still pass for the turn of the Enter before it", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    const identity = { agent: "codex", terminalId: "p", session: null };
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    pending.enqueue("a", "p", 2, "Y", null, identity);
    pending.observe("p", "working", pending.mark("p"));
    pending.observe("p", "idle", pending.mark("p"));
    expect(pending.claim(x, true)).toBe(true);
    pending.committing(x);
    pending.settle(x);
    clock = 1;
    pending.baseline("p", "idle", 1);
    pending.status("p", "working");
    pending.status("p", "idle");
    // once fixed: null, until X's own turn is seen
    expect(pending.next("p")?.message.text).toBe("Y");
  });

  it("gives a Send now over a Codex restart whose start timeout passed a start timeout of its own", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    const identity = { agent: "codex", terminalId: "p", session: null };
    pending.status("p", "working");
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    const y = pending.enqueue("a", "p", 2, "Y", null, identity);
    expect(pending.claim(x, false)).toBe(true);
    pending.committing(x, true, true);
    clock = 10;
    expect(pending.expire()).toEqual([]);
    pending.settle(x);
    expect(pending.claim(y, false)).toBe(true);
    pending.committing(y);
    pending.settle(y);
    expect(pending.expire()).toEqual([]);
    pending.enqueue("a", "p", 3, "Z", null, identity);
    pending.status("p", "idle");
    expect(pending.next("p")).toBeNull();
  });

  it("takes a Send now's read at rest after a Codex restart's Escape as that restart's ready, so the turn after it ends the wait", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    const identity = { agent: "codex", terminalId: "p", session: null };
    pending.status("p", "working");
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    const y = pending.enqueue("a", "p", 2, "Y", null, identity);
    const z = pending.enqueue("a", "p", 3, "Z", null, identity);
    expect(pending.claim(x, false)).toBe(true);
    pending.committing(x, true, true);
    pending.settle(x);
    expect(pending.claim(y, false)).toBe(true);
    pending.committing(y);
    pending.settle(y);
    pending.status("p", "working");
    clock = 10;
    expect(pending.expire()).toEqual([]);
    expect(z.message.state).toBe("queued");
    pending.status("p", "idle");
    expect(pending.next("p")).toBe(z);
  });

  it("takes a Send now's read at work after a Codex restart's ready as the restarted turn it joins, and waits for that turn's end", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    const identity = { agent: "codex", terminalId: "p", session: null };
    pending.status("p", "working");
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    const y = pending.enqueue("a", "p", 2, "Y", null, identity);
    const z = pending.enqueue("a", "p", 3, "Z", null, identity);
    expect(pending.claim(x, false)).toBe(true);
    pending.committing(x, true, true);
    pending.settle(x);
    pending.status("p", "idle");
    expect(pending.claim(y, false)).toBe(true);
    // read at work after that ready, with no status since
    pending.committing(y, true, false, pending.mark("p"));
    pending.settle(y);
    clock = 10;
    expect(pending.expire()).toEqual([]);
    expect(z.message.state).toBe("queued");
    pending.status("p", "working");
    pending.status("p", "idle");
    expect(pending.next("p")).toBe(z);
  });

  it("takes a Send now's read at work made before a Codex restart's ready as the turn Escape ended, not the restarted one", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    const identity = { agent: "codex", terminalId: "p", session: null };
    pending.status("p", "working");
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    const y = pending.enqueue("a", "p", 2, "Y", null, identity);
    pending.enqueue("a", "p", 3, "Z", null, identity);
    expect(pending.claim(x, false)).toBe(true);
    pending.committing(x, true, true);
    pending.settle(x);
    expect(pending.claim(y, false)).toBe(true);
    // Y's read at work begins; the interruption's ready comes before its Enter
    const readMark = pending.mark("p");
    pending.status("p", "idle");
    pending.committing(y, true, false, readMark);
    pending.settle(y);
    // a ready well after Y's Enter, the restarted turn never seen
    clock = 11;
    pending.status("p", "idle");
    expect(pending.next("p")).toBeNull();
  });

  it("takes a reconcile's ready asked for after the Enter but before a later reading of the turn as no end of that turn", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    const identity = { agent: "codex", terminalId: "p", session: null };
    pending.status("p", "idle");
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    pending.enqueue("a", "p", 2, "Y", null, identity);
    expect(pending.claim(x, true)).toBe(true);
    pending.committing(x);
    pending.settle(x);
    clock = 2;
    pending.observe("p", "working", pending.mark("p"));
    pending.baseline("p", "idle", 1);
    expect(pending.next("p")).toBeNull();
  });

  it("takes the status events after a first baseline asked before a submit's read, and opens the queue at the turn's end", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    const identity = { agent: "claude", terminalId: "p", session: null };
    // a send to the queue reads the agent at work before the collector's first baseline; that baseline was asked before it
    clock = 2;
    pending.observe("p", "working", pending.mark("p"));
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    const y = pending.enqueue("a", "p", 2, "Y", null, identity);
    pending.baseline("p", "working", 1);
    // the turn at work ends: the queue types X, and herdr reads X's turn start and end
    pending.status("p", "idle");
    expect(pending.next("p")).toBe(x);
    expect(pending.claim(x, true)).toBe(true);
    pending.committing(x);
    pending.settle(x);
    pending.status("p", "working");
    pending.status("p", "idle");
    expect(pending.next("p")).toBe(y);
  });

  it("leaves the pane's status alone for a reconcile's baseline asked before a reading already taken", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    pending.status("p", "idle");
    clock = 2;
    pending.observe("p", "working", pending.mark("p"));
    pending.baseline("p", "idle", 1);
    expect(pending.current("p")).toBe("working");
  });

  it("ends a Send now's wait without holding the queue when no turn of its own starts after the ready that came right behind it", () => {
    let clock = 0;
    const pending = new PendingInputs<string, null>(() => {}, () => clock, 10);
    const identity = { agent: "codex", terminalId: "p", session: null };
    pending.status("p", "working");
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    const y = pending.enqueue("a", "p", 2, "Y", null, identity);
    expect(pending.claim(x, false)).toBe(true);
    pending.committing(x, true);
    pending.status("p", "idle");
    pending.settle(x);
    expect(pending.next("p")).toBeNull();
    clock = 10;
    expect(pending.expire()).toEqual(["p"]);
    expect(pending.next("p")).toBe(y);
    expect(y.message.state).toBe("queued");
  });
});

// herdr's status subscription lost or replaced: what the collector reads back from its snapshot is a snapshot, and one asked for
// before the queue's Enter says nothing of that Enter's turn. The real collector and status hub, with herdr's channels faked.
const reconnectPane = "w1:p1";
const shownAt = (status: string, agent: string | null = "pi") => ({ pane_id: reconnectPane, workspace_id: "w1", tab_id: "w1:t1", agent, agent_status: status, cwd: root }) as HerdrPane;

function reconnectQueue(now: () => number) {
  const pending = new PendingInputs<string, null>(() => {}, now, 10);
  const identity = { agent: "pi", terminalId: reconnectPane, session: null };
  const first = pending.enqueue("a", reconnectPane, 1, "X", null, identity);
  const followup = pending.enqueue("a", reconnectPane, 2, "Y", null, identity);
  const enter = () => {
    expect(pending.next(reconnectPane)).toBe(first);
    expect(pending.claim(first, true)).toBe(true);
    pending.committing(first);
    pending.settle(first);
  };
  return { pending, followup, enter };
}

it("a resync after lost events takes a snapshot asked for before the Enter as no start of its turn (#4118)", async () => {
  let clock = Date.now();
  const { pending, enter } = reconnectQueue(() => clock);
  const status = hub(undefined, pending);
  let panes = [shownAt("idle")];
  let held: Promise<void> | undefined;
  const asked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const resynced = Promise.withResolvers<void>();
  type Callbacks = Parameters<StatusCollectorDeps["subscribe"]>[1];
  let statusCallbacks: Callbacks | undefined;
  let subscriptions = 0;
  const collector = originalCollector({ ...handlers, onResync: (read: readonly HerdrPane[], newer: ReadonlySet<string>, askedAt: number) => {
    handlers.onResync(read, newer, askedAt);
    resynced.resolve();
  } } as never, {
    reconnectMinMs: 5, reconnectMaxMs: 40, backstopMs: 60_000, debounceMs: 5, snapshotRetryMs: 5, replaySettleMs: 5,
    subscribe: (subs, callbacks) => {
      if (subs.some(sub => sub.type === "pane.agent_status_changed")) {
        statusCallbacks = callbacks;
        if (++subscriptions === 2) {
          panes = [shownAt("working")];
          held = release.promise;
        }
        queueMicrotask(() => callbacks.onStarted?.());
      }
      return { close() {} };
    },
    snapshot: async () => {
      const read = { panes: structuredClone(panes) };
      if (held) { asked.resolve(); await held; }
      return read;
    },
  });
  try {
    status.herdrSays(shownAt("idle"));
    await collector.ready;
    statusCallbacks!.onClose?.();
    await asked.promise;
    expect(subscriptions).toBe(2);
    clock = Date.now() + 1;
    panes = [shownAt("idle")];
    enter();
    held = undefined;
    release.resolve();
    await resynced.promise;
    expect(pending.next(reconnectPane)).toBeNull();
    statusCallbacks!.onEvent({ event: "pane.agent_status_changed", data: { pane_id: reconnectPane, agent: "pi", agent_status: "idle" } });
    expect(pending.next(reconnectPane)).toBeNull();
  } finally { release.resolve(); collector.stop(); }
});

it("a replay when the subscription is replaced takes a status read before the Enter as no start of its turn (#4118)", async () => {
  let clock = Date.now();
  const { pending, enter } = reconnectQueue(() => clock);
  const status = hub(undefined, pending);
  let panes = [shownAt("idle")];
  let held: Promise<void> | undefined;
  const asked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const replaced = Promise.withResolvers<void>();
  const replayed: string[] = [];
  type Callbacks = Parameters<StatusCollectorDeps["subscribe"]>[1];
  let statusCallbacks: Callbacks | undefined;
  let subscriptions = 0;
  const collector = originalCollector({ ...handlers, onStatus: (...args: Parameters<typeof handlers.onStatus>) => {
    const [id, phase, , replay] = args;
    handlers.onStatus(...args);
    if (replay) replayed.push(`${id}:${phase}`);
  } } as never, {
    backstopMs: 60_000, debounceMs: 1, replaySettleMs: 1,
    subscribe: (subs, callbacks) => {
      if (subs.some(sub => sub.type === "pane.agent_status_changed")) {
        statusCallbacks = callbacks;
        if (++subscriptions === 1) queueMicrotask(() => callbacks.onStarted?.());
        else replaced.resolve();
      } else queueMicrotask(() => callbacks.onStarted?.());
      return { close() {} };
    },
    snapshot: async () => {
      const read = { panes: structuredClone(panes) };
      if (held) { asked.resolve(); await held; }
      return read;
    },
  });
  try {
    status.herdrSays(shownAt("idle"));
    await collector.ready;
    panes = [shownAt("working"), { ...shownAt("idle"), pane_id: "w1:p2" }];
    held = release.promise;
    collector.refresh();
    await asked.promise;
    clock = Date.now() + 1;
    enter();
    held = undefined;
    release.resolve();
    await replaced.promise;
    expect(replayed).toEqual([`${reconnectPane}:working`]);
    expect(pending.next(reconnectPane)).toBeNull();
    panes = [shownAt("idle"), panes[1]!];
    statusCallbacks!.onStarted?.();
    statusCallbacks!.onEvent({ event: "pane.agent_status_changed", data: { pane_id: reconnectPane, agent: "pi", agent_status: "idle" } });
    expect(pending.next(reconnectPane)).toBeNull();
  } finally { release.resolve(); collector.stop(); }
});

// a status only the collector's second pass of a snapshot tells (a Codex finish, codex/unknown at rest) reaches the queue:
// the reading the baseline of that snapshot took is no newer than the snapshot itself (#4158's stalled Codex finish)
describe("a snapshot told twice", () => {
  const PANE = "w1:p1";
  const shown = (id: string, status: string) => ({ pane_id: id, workspace_id: "w1", tab_id: "w1:t1", agent: "codex", agent_status: status, cwd: root });
  type Callbacks = Parameters<StatusCollectorDeps["subscribe"]>[1];
  const start = (onPass: (kind: "replay" | "resync") => void) => {
    const pending = new PendingInputs<string, null>(() => {});
    const h = hub(undefined, pending);
    const subscribed = [Promise.withResolvers<Callbacks>(), Promise.withResolvers<Callbacks>()] as const;
    let count = 0;
    const read = { panes: [shown(PANE, "working")] };
    const collector = originalCollector({ ...handlers,
      onResync: (...args: Parameters<typeof handlers.onResync>) => { handlers.onResync(...args); onPass("resync"); },
      onStatus: (...args: Parameters<typeof handlers.onStatus>) => { handlers.onStatus(...args); if (args[3]) onPass("replay"); },
    } as never, {
      reconnectMinMs: 5, reconnectMaxMs: 40, backstopMs: 60_000, debounceMs: 5, snapshotRetryMs: 5, replaySettleMs: 5,
      subscribe: (types, callbacks) => {
        if (types.some((sub) => sub.type === "pane.agent_status_changed")) subscribed[count++]?.resolve(callbacks);
        else queueMicrotask(() => callbacks.onStarted?.());
        return { close() {} };
      },
      snapshot: async () => structuredClone(read) as never,
    });
    h.herdrSays(read.panes[0]);
    return { pending, collector, subscribed, read };
  };

  it("takes a Codex finish told by the collector's replay after a re-subscription", async () => {
    const replayed = Promise.withResolvers<void>();
    const { pending, collector, subscribed, read } = start((kind) => { if (kind === "replay") replayed.resolve(); });
    try {
      const first = await subscribed[0].promise;
      first.onStarted?.();
      await collector.ready;
      first.onEvent({ event: "pane.agent_status_changed", data: { pane_id: PANE, agent_status: "working", agent: "codex" } });
      const x = pending.enqueue("a", PANE, 1, "X", null, { agent: "codex", terminalId: PANE, session: null });
      expect(pending.next(PANE)).toBeNull();
      // another pane opens and the collector subscribes again; Codex finishes before that subscription starts
      read.panes = [shown(PANE, "working"), shown("w1:p2", "idle")];
      collector.refresh();
      const second = await subscribed[1].promise;
      read.panes = [shown(PANE, "unknown"), shown("w1:p2", "idle")];
      second.onStarted?.();
      await replayed.promise;
      expect(pending.next(PANE)).toBe(x);
    } finally { collector.stop(); }
  });

  it("takes a Codex finish told by the collector's resync after lost events", async () => {
    const resynced = Promise.withResolvers<void>();
    const { pending, collector, subscribed, read } = start((kind) => { if (kind === "resync") resynced.resolve(); });
    try {
      const first = await subscribed[0].promise;
      first.onStarted?.();
      await collector.ready;
      first.onEvent({ event: "pane.agent_status_changed", data: { pane_id: PANE, agent_status: "working", agent: "codex" } });
      const x = pending.enqueue("a", PANE, 1, "X", null, { agent: "codex", terminalId: PANE, session: null });
      expect(pending.next(PANE)).toBeNull();
      // herdr closes the subscriber; Codex finishes while nobody listens
      read.panes = [shown(PANE, "unknown")];
      first.onClose?.();
      (await subscribed[1].promise).onStarted?.();
      await resynced.promise;
      expect(pending.next(PANE)).toBe(x);
    } finally { collector.stop(); }
  });
});

it("keeps a resting GJC pane's queue ready through a reconcile that reads its provider child at work", async () => {
  const pending = new PendingInputs<string, null>(() => {});
  const h = hub(undefined, pending);
  const pane = { ...claude, agent: "gjc", agent_status: "working", agent_session: null, focused: false, revision: 0, terminal_id: "test" } as unknown as HerdrPane;
  const message = (role: string, stopReason?: string) => JSON.stringify({ type: "message", id: "x", parentId: null, timestamp: "2026-10-02T00:00:10.000Z", message: { role, content: [{ type: "text", text: "" }], ...(stopReason ? { stopReason } : {}) } });
  const path = join(root, "gjc-rest.jsonl");
  writeFileSync(path, `${message("user")}\n`);
  spyOn(gjc, "gjcPanes").mockResolvedValue(new Map([[pane.pane_id, { path, startedAt: null }]]));
  h.herdrSays(pane);
  const tracker = h.status.gjc;
  try {
    await tracker.refresh([pane]);
    // GJC's own turn ends; herdr still reads its provider child at work
    writeFileSync(path, `${message("user")}\n${message("assistant", "stop")}\n`);
    await tracker.poll();
    const x = pending.enqueue("a", pane.pane_id, 1, "X", null, { agent: "gjc", terminalId: pane.pane_id, session: null });
    expect(pending.next(pane.pane_id)).toBe(x);
    // a reconcile's baseline, asked after the queue's last reading
    const onBaseline = handlers.onBaseline as (panes: readonly HerdrPane[], newer: ReadonlySet<string>, askedAt: number) => void;
    onBaseline([pane], new Set(), Date.now() + 1);
    expect(pending.next(pane.pane_id)).toBe(x);
  } finally { tracker.stop(); }
});

describe("a collector snapshot is judged by when it was asked", () => {
  const identity = { agent: "codex", terminalId: "p", session: null };
  const setup = () => {
    const clock = { now: 0 };
    const pending = new PendingInputs<string, null>(() => {}, () => clock.now, 10);
    const x = pending.enqueue("a", "p", 1, "X", null, identity);
    const y = pending.enqueue("a", "p", 2, "Y", null, identity);
    return { clock, pending, x, y };
  };

  it.each([2, 3])("ignores a replay of the snapshot at 2 after a new reading at %d", (observedAt) => {
    const { clock, pending, x } = setup();
    pending.status("p", "idle");
    expect(pending.claim(x, true)).toBe(true);
    clock.now = 1;
    pending.committing(x);
    pending.settle(x);
    // a reconcile asked after the Enter reads the pane at rest, before X's turn starts
    clock.now = 2;
    pending.baseline("p", "idle", 2);
    // The reading is newer even if the clock still shows the same millisecond.
    clock.now = observedAt;
    pending.observe("p", "working", pending.mark("p"));
    pending.baseline("p", "idle", 2);
    expect(pending.next("p")).toBeNull();
  });

  it("leaves a read under way alone when a snapshot older than the last reading is refused", () => {
    const { clock, pending, x, y } = setup();
    pending.status("p", "idle");
    expect(pending.claim(x, true)).toBe(true);
    clock.now = 1;
    pending.committing(x);
    pending.settle(x);
    clock.now = 3;
    pending.status("p", "working");
    // a submit starts reading the pane; a snapshot asked before X's working is told and refused
    const mark = pending.mark("p");
    pending.baseline("p", "idle", 2);
    clock.now = 4;
    pending.observe("p", "idle", mark);
    expect(pending.next("p")).toBe(y);
  });

  it("judges a Send now's joined window by when the snapshot was asked, not when it came", () => {
    const { clock, pending, x } = setup();
    pending.status("p", "working");
    expect(pending.claim(x, false)).toBe(true);
    pending.committing(x, true);
    pending.settle(x);
    // a snapshot asked inside the window reads the pane at rest between the joined turn and the Send now's own; it
    // reaches the queue after the window
    clock.now = 11;
    pending.baseline("p", "idle", 5);
    expect(pending.next("p")).toBeNull();
  });
});

it("takes no tracker's remembered working from a reconcile that reads no status as the start of the queue's turn", () => {
  const pending = new PendingInputs<string, null>(() => {});
  hub(undefined, pending);
  const PANE = "w1:p1";
  const shown = (status: string) => ({ pane_id: PANE, workspace_id: "w1", tab_id: "w1:t1", agent: "codex", agent_status: status, cwd: root }) as unknown as HerdrPane;
  const onBaseline = handlers.onBaseline as (panes: readonly HerdrPane[], newer: ReadonlySet<string>, askedAt: number) => void;
  const now = Date.now();
  handlers.onStatus(PANE, "working", "codex");
  const x = pending.enqueue("a", PANE, 1, "X", null, { agent: "codex", terminalId: PANE, session: null });
  pending.enqueue("a", PANE, 2, "Y", null, { agent: "codex", terminalId: PANE, session: null });
  onBaseline([shown("idle")], new Set(), now + 1000);
  expect(pending.next(PANE)).toBe(x);
  expect(pending.claim(x, true)).toBe(true);
  pending.committing(x);
  pending.settle(x);
  // herdr's snapshot reads no status (codex/unknown): the tracker still remembers the turn before as working
  onBaseline([shown("unknown")], new Set(), now + 2000);
  onBaseline([shown("idle")], new Set(), now + 3000);
  expect(pending.next(PANE)).toBeNull();
});

it("keeps a Codex restart's wait when a second Send now steers through Codex's app server after the interruption's idle", async () => {
  let useServer = false;
  const d: ReturnType<typeof pane> = pane(["codex", "--remote", "unix:///tmp/codex.sock"], {
    pendingStartTimeoutMs: 0,
    codexServers: {
      steerTarget: () => !useServer ? null : {
        threadId: "th-1",
        send: async (_input: string, _clientId: string, checkPane: () => Promise<void>, writing: () => void) => {
          await checkPane();
          // Between checkPane's working read and turn/steer, Escape's interruption reaches the queue as idle.
          d.now.status = "idle";
          d.delivery.pending.status("p", "idle");
          writing();
          d.typed.push("rpc:Y");
          return "accepted";
        },
      },
    },
  });
  d.delivery.pending.status("p", "working");
  await d.queue("X");
  await d.queue("Y");
  await d.queue("Z");
  d.on.keys = (keys) => {
    if (keys.includes("Enter")) d.now.screen = steeringPanel("X");
    if (keys.includes("Escape")) d.now.screen = "";
  };
  await d.sendNow("X");
  await d.settled();
  expect(d.typed).toEqual(["paste:X", "Enter", "Escape"]);
  useServer = true;
  await d.sendNow("Y");
  await d.settled();
  expect(d.typed).toEqual(["paste:X", "Enter", "Escape", "rpc:Y"]);
  // With pendingStartTimeoutMs: 0, the joined window has already passed: a bare idle still cannot release Z before the restarted turn was seen at work.
  d.event("idle");
  await d.settled();
  expect(d.typed).toEqual(["paste:X", "Enter", "Escape", "rpc:Y"]);
  d.now.status = "working";
  d.event("working");
  d.now.status = "idle";
  d.event("idle");
  await d.settled();
  expect(d.typed).toEqual(["paste:X", "Enter", "Escape", "rpc:Y", "paste:Z", "Enter"]);
});

it("treats an uncertain row as waiting so a queued submit is refused instead of typed at once", async () => {
  const typed: string[] = [];
  const sentFrames: unknown[] = [];
  let failPasteAfterWrite = false;
  spyOn(processStart, "processStartedAtAsync").mockImplementation(async () => 1000);
  spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "claude", argv: ["claude"] }] }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
  spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: "" }) as Awaited<ReturnType<typeof herdr.paneRead>>);
  const refused = (guard?: () => boolean): void => { if (guard && !guard()) throw new herdr.HerdrError("cancelled", "the write was withheld"); };
  spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _socket, guard) => {
    refused(guard);
    typed.push(text.replace("\u001b[200~", "paste:").replace("\u001b[201~", ""));
    if (failPasteAfterWrite) throw new herdr.HerdrError("socket_error", "lost reply after paste");
  });
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard) => { refused(guard); typed.push(keys.join(",")); });
  const page = { data: connectionData({ deviceId: undefined, readOnly: false }), getBufferedAmount: () => 0, send: (raw: string) => { sentFrames.push(JSON.parse(raw)); return 1; } };
  const { serialize } = serialLane();
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 },
    clients: new Set<unknown>([page]), attachments: new Map(), serialize, lastTyped: new Map(),
    sight: () => ({ facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true,
      ready: true, held: false, currentHeld: false, mirror: false, cols: 80 }), write: () => {} }),
    submitText: async () => { typed.push("immediate"); },
    authorizeSocket: () => {},
    clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "claude", agent_status: "idle", focused: false, revision: 0 }] }),
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  } as unknown as Parameters<typeof createPendingDelivery>[0]);
  page.data.attached.set("p", { keepSize: false });
  spyOn(claudeSessions, "claudeForegroundSession").mockResolvedValue("session-a");
  await foregroundChoice("p");
  // Queue X while held, then Send now fails right after paste (before committing), leaving X uncertain with no committed gate.
  await delivery.pendingFrames.submit(page as never, { type: "submit", id: 1, pane_id: "p", text: "X", payload: "X", delivery: "hold" } as never);
  const xRow = (delivery.pending.list(page as never, "p") as Row[])[0]!;
  failPasteAfterWrite = true;
  await delivery.pendingFrames["pending-action"](page as never, { type: "pending-action", id: 2, pane_id: "p", pending_id: xRow.id, action: "steer" } as never);
  expect((delivery.pending.list(page as never, "p") as Row[])[0]?.state).toBe("uncertain");
  expect(delivery.pending.waiting("p")).toBe(true);
  expect(typed).toEqual(["paste:X"]);

  failPasteAfterWrite = false;
  await delivery.pendingFrames.submit(page as never, { type: "submit", id: 3, pane_id: "p", text: "Y", payload: "Y", delivery: "queue" } as never);
  // Y must be refused with pending_uncertain, never typed at once onto the half-pasted terminal.
  expect(typed).toEqual(["paste:X"]);
  expect(sentFrames.find((frame) => (frame as { type?: string; id?: number }).type === "submit-result" && (frame as { id?: number }).id === 3))
    .toMatchObject({ ok: false, code: "pending_uncertain" });
});

it("keeps a committed turn gate when an uncertain send is confirmed from the native transcript", () => {
  const pending = new PendingInputs<string, null>(() => {}, () => 1_000, 10_000);
  const identity = { agent: "codex", terminalId: "p", session: null };
  pending.status("p", "idle");
  const x = pending.enqueue("a", "p", 1, "X", null, identity);
  expect(pending.claim(x, true)).toBe(true);
  pending.committing(x);
  pending.settle(x, { code: "submit_changed", message: "Outcome not confirmed" }, true, false);
  expect(x.message.state).toBe("uncertain");
  expect(pending.confirmRecorded(x, () => true)).toBe(true);
  // X's turn has not been seen to start and finish yet: Y queued afterwards must wait for X's turn evidence.
  expect(pending.waiting("p")).toBe(true);
  const y = pending.enqueue("a", "p", 2, "Y", null, identity);
  expect(pending.next("p")).toBeNull();
  pending.status("p", "working");
  expect(pending.next("p")).toBeNull();
  pending.status("p", "idle");
  expect(pending.next("p")).toBe(y);
});

// A Codex on the server Ovis started for it tells its turns itself (apps/host/approvals/codex.ts). Where that server took a
// message as a turn, the queue goes by that turn's own end, and it types nothing into a turn the server says runs.
// The real CodexServers and its connection, on a stand-in for Codex's server that answers as 0.171.0 does.
describe("a Codex whose own server tells its turns", () => {
  type Message = Record<string, unknown>;
  const stops: (() => void | Promise<void>)[] = [];
  afterEach(async () => { for (const stop of stops.splice(0)) await stop(); });

  const thread = (method: string, params: Message): Message => ({ method, params: { threadId: "t1", ...params } });
  const status = (type: "active" | "idle"): Message => thread("thread/status/changed", { status: type === "active" ? { type, activeFlags: [] } : { type } });
  const started = (id: string): Message => thread("turn/started", { turn: { id, rootTurnId: id } });
  const completed = (id: string): Message => thread("turn/completed", { turn: { id, status: "completed", error: null } });

  /** Codex's app server on the socket of `program` (a CodexServers launch), with thread `t1` loaded: the test sends as Codex. */
  function codexServer(program: string) {
    const received: Message[] = [];
    const waiting: { match: (message: Message) => boolean; resolve: (message: Message) => void }[] = [];
    let client: ServerWebSocket<undefined> | null = null;
    let barriers = 0;
    const server: Server<undefined> = Bun.serve({
      unix: join(dirname(program), "codex.sock"),
      fetch: (request, bun) => bun.upgrade(request) ? undefined : new Response("no", { status: 400 }),
      websocket: {
        open(socket) { client = socket; },
        message(socket, data) {
          const message = JSON.parse(String(data)) as Message;
          received.push(message);
          for (const wait of [...waiting]) if (wait.match(message)) { waiting.splice(waiting.indexOf(wait), 1); wait.resolve(message); }
          const answer = (result: Message): void => { socket.send(JSON.stringify({ id: message["id"], result })); };
          if (message["method"] === "initialize") answer({ userAgent: "ovis/0.171.0 (Ubuntu; x86_64) xterm (ovis; 0)" });
          if (message["method"] === "thread/loaded/list") answer({ data: ["t1"], nextCursor: null });
          if (message["method"] === "thread/resume") answer({});
        },
      },
    });
    const send = (message: Message): void => { client!.send(JSON.stringify(message)); };
    const next = (match: (message: Message) => boolean): Promise<Message> => new Promise<Message>((resolve) => {
      const found = received.find(match);
      if (found) resolve(found);
      else waiting.push({ match, resolve });
    });
    return {
      received, send, next, drop: () => client!.close(), stop: () => server.stop(true),
      /** Resolves once Ovis has read everything sent before: it subscribes to a subagent's thread only after reading it. */
      async read(): Promise<void> {
        const id = `b${++barriers}`;
        send({ method: "thread/started", params: { thread: { id, parentThreadId: "x", ephemeral: false } } });
        send({ method: "thread/status/changed", params: { threadId: id, status: { type: "active", activeFlags: [] } } });
        await next((message) => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === id);
      },
    };
  }

  /** Pane "p" with Codex on the server Ovis started for it: its own thread `t1` at rest, Ovis subscribed to it. */
  async function served(options: Record<string, unknown> = {}) {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "cq-")));
    const hub = new ApprovalHub(join(tmp, "h"), [], {});
    const servers = new CodexServers(hub, { tmp });
    const codex = codexServer(servers.launch("p", [], "0.171.0")!);
    stops.push(async () => { await codex.stop(); servers.stop(); hub.stop(); rmSync(tmp, { recursive: true, force: true }); });
    const d = pane(["codex"], { codexHome: join(tmp, "codex"), ...options });
    spyOn(herdr, "paneGet").mockImplementation(async () => ({ pane_id: "p", terminal_id: "p", agent: "codex", agent_status: d.now.status, agent_session: null }) as unknown as HerdrPane);
    await codex.next((message) => message["method"] === "thread/loaded/list");
    codex.send({ method: "thread/started", params: { thread: { id: "t1", parentThreadId: null, ephemeral: false } } });
    await codex.next((message) => message["method"] === "thread/resume");
    codex.send(status("idle"));
    await codex.read();
    const starts = (): Message[] => codex.received.filter((message) => message["method"] === "turn/start");
    /** Codex takes its next turn/start as turn `id`; resolves with what it was sent. */
    const takes = async (id: string): Promise<{ clientUserMessageId: string; input: { text: string }[] }> => {
      const before = starts().length;
      const request = await codex.next((message) => message["method"] === "turn/start" && starts().indexOf(message) >= before);
      codex.send({ id: request["id"], result: { turn: { id, rootTurnId: id, status: "inProgress" } } });
      return request["params"] as { clientUserMessageId: string; input: { text: string }[] };
    };
    /** What the queue asked of Codex's server, in order. */
    const asked = (): unknown[] => codex.received.map((message) => message["method"]).filter((method) => method === "thread/loaded/list" || method === "turn/start");
    /** Resolves once the page's rows are `expected`: now, or as a later frame tells them. */
    const rowsBecome = (expected: string[], later = false): Promise<void> => new Promise<void>((resolve) => {
      const look = (): void => { if (JSON.stringify(d.rows()) === JSON.stringify(expected)) { d.on.frame = undefined; resolve(); } };
      d.on.frame = look;
      if (!later) look();
    });
    return { ...d, codex, starts, takes, asked, rowsBecome };
  }

  it.each(["statuses of the turn before that pass for it (#4118 case B)", "a start no status showed in time"])("sends a queued message with its number as a turn, and keeps the next one behind that turn until its own end is told: %s", async (order) => {
    const stale = order !== "a start no status showed in time";
    const d = await served({ pendingStartTimeoutMs: 0 });
    d.event("working");
    await d.queue("X");
    await d.queue("Y");
    // herdr reads the pane at rest and the queue sends X as a turn of the thread
    const first = d.takes("u1");
    d.now.status = "idle";
    d.event("idle");
    // status events of the turn before arrive behind X's commit
    if (stale) void d.codex.next((message) => message["method"] === "turn/start").then(() => { d.event("working"); d.event("idle"); });
    const sent = await first;
    expect(sent.input[0]!.text).toBe("X");
    expect(sent.clientUserMessageId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);
    await d.rowsBecome(["Y queued"]);
    // the start timeout has passed: nothing of the pane is held for a start herdr did not read
    d.delivery.pending.expire();
    expect(d.rows()).toEqual(["Y queued"]);
    // and the queue takes nothing up: once Codex's server has read all it was sent, it was asked for X alone
    await d.codex.read();
    expect(d.asked()).toEqual(["thread/loaded/list", "thread/loaded/list", "thread/loaded/list", "turn/start"]);
    const second = d.takes("u2");
    d.codex.send(started("u1"));
    d.codex.send(status("idle"));
    d.codex.send(completed("u1"));
    expect((await second).input[0]!.text).toBe("Y");
    // between X's turn and its end the queue took nothing up: it asked Codex's server only for X and then for Y
    expect(d.asked()).toEqual([
      "thread/loaded/list",
      "thread/loaded/list", "thread/loaded/list", "turn/start",
      "thread/loaded/list", "thread/loaded/list", "turn/start",
    ]);
    await d.rowsBecome([]);
    expect(d.typed).toEqual([]);
  });

  it.each(["a queued message the queue takes up", "a message sent to the queue"])("types nothing into a turn the TUI started that herdr has not read yet: %s waits for that turn's end", async (kind) => {
    const d = await served();
    if (kind === "a queued message the queue takes up") { d.event("working"); await d.queue("Y"); }
    // a turn runs, as Codex's server says; herdr reads the pane at rest
    d.codex.send(status("active"));
    d.codex.send(started("u1"));
    await d.codex.read();
    d.now.status = "idle";
    if (kind === "a message sent to the queue") { d.event("idle"); await d.queue("Y"); }
    else {
      // taken up, it asks the server, and is put off behind the turn the server names
      const taken = d.rowsBecome(["Y sending"], true);
      d.event("idle");
      await taken;
      await d.rowsBecome(["Y queued"], true);
    }
    expect(d.typed).toEqual([]);
    expect(d.rows()).toEqual(["Y queued"]);
    expect(d.starts()).toEqual([]);
    expect(d.delivery.pending.next("p")).toBeNull();
    const sent = d.takes("u2");
    d.codex.send(status("idle"));
    d.codex.send(completed("u1"));
    expect((await sent).input[0]!.text).toBe("Y");
    await d.rowsBecome([]);
    expect(d.typed).toEqual([]);
  });

  it("keeps a message sent to the queue behind the turn a message sent at once became, until that turn's own end is told", async () => {
    const d = await served();
    d.now.status = "idle";
    d.event("idle");
    const over = Promise.withResolvers<boolean>();
    // the composer's answer for a message Codex's server took as a turn (composer.ts submitText)
    d.on.submit = () => ({ over: over.promise });
    await d.send("X");
    expect(d.typed).toEqual(["immediate"]);
    await d.queue("Y");
    expect(d.rows()).toEqual(["Y queued"]);
    expect(d.delivery.pending.next("p")).toBeNull();
    expect(d.starts()).toEqual([]);
    const sent = d.takes("u2");
    over.resolve(true);
    expect((await sent).input[0]!.text).toBe("Y");
    await d.rowsBecome([]);
    expect(d.typed).toEqual(["immediate"]);
  });

  it("holds what waits when Codex's server can no longer tell the turn's end and no status showed that turn to start", async () => {
    const d = await served({ pendingStartTimeoutMs: 0 });
    d.event("working");
    await d.queue("X");
    await d.queue("Y");
    const first = d.takes("u1");
    d.now.status = "idle";
    d.event("idle");
    await first;
    await d.rowsBecome(["Y queued"]);
    d.delivery.pending.expire();
    expect(d.rows()).toEqual(["Y queued"]);
    // the connection to Codex's server ends: the turn's wait is by herdr's readings again, with their start timeout
    const ended = Promise.withResolvers<void>();
    stops.push(codexRuntime.onServedStatus((paneId) => { if (paneId === "p" && codexRuntime.servedStatus("p") === null) ended.resolve(); }));
    d.codex.drop();
    await ended.promise;
    expect(d.delivery.pending.next("p")).toBeNull();
    d.delivery.pending.expire();
    expect(d.rows()).toEqual(["Y held"]);
    expect(d.typed).toEqual([]);
  });

  it("keeps a message Codex's server did not answer, types it never, and holds what waits behind it", async () => {
    const d = await served();
    d.event("working");
    await d.queue("X");
    await d.queue("Y");
    d.now.status = "idle";
    const kept = d.rowsBecome(["X uncertain", "Y held"], true);
    d.event("idle");
    // the connection ends with the request sent and no answer to it
    await d.codex.next((message) => message["method"] === "turn/start");
    d.codex.drop();
    await kept;
    // whatever herdr reads of the pane from here on, the queue gives out nothing
    d.event("working");
    d.event("idle");
    expect(d.delivery.pending.next("p")).toBeNull();
    expect(d.typed).toEqual([]);
  });
});
