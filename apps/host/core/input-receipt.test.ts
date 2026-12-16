import { afterEach, expect, it, mock, spyOn } from "bun:test";
import * as client from "../herdr/client.ts";
import { type Client, connectionData } from "./connections.ts";
import { createInputLane } from "./input.ts";
import { KEY_SETTLE_MS, TYPED_SETTLE_MS } from "../index.ts";
import { CoreAttachSession } from "../herdr-core/attach-session.ts";
import { WindowsControl } from "../terminal/windows-control.ts";
import * as paneAgent from "../panes/pane-agent.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import { ovisWriter } from "../terminal/input-ledger.ts";

afterEach(() => mock.restore());

/**
 * A herdr-core attach whose keys Ovis leaves to hc (a mode it does not encode), so a key takes herdr's turn as elsewhere,
 * whose cursor mode is hc's latest (`cursorModeCurrent`) or may be stale (a paused stream), and which writes what is typed
 * into it literally to `typed` as the lane's pty writes go there.
 */
const heldKeysAttach = (cursorModeCurrent = true, typed: string[] = []): CoreAttachSession => Object.create(CoreAttachSession.prototype, {
  encodeKeys: { value: () => null },
  confirmInput: { value: async () => true },
  cursorModeCurrent: { value: cursorModeCurrent },
  typeLiterally: { value: (bytes: string) => { typed.push(`pty ${bytes}`); return true; } },
}) as CoreAttachSession;

type Told = { type: string; id?: number; pane_id?: string; ok?: boolean; code?: string; message?: string };

function connection(told: Told[]): Client {
  return { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, send: (raw: string) => { told.push(JSON.parse(raw)); return 1; }, getBufferedAmount: () => 0, close: () => {} } as unknown as Client;
}

function lane(ready = true, pty: unknown = "pty", typed: string[] = [], mirror = false, attachSupported = false) {
  const told: Told[] = [];
  const phone = connection(told);
  const other = connection([]);
  const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready, held: false, currentHeld: false, mirror, cols: 80 };
  const sighting = { origin: "attach", pty, claim: "claim", facts: () => facts, write: (data: string) => { typed.push(`pty ${data}`); return true; } };
  let started!: () => void;
  const keyStarted = new Promise<void>((resolve) => { started = resolve; });
  let answer!: () => void;
  const herdrAnswers = new Promise<void>((resolve) => { answer = resolve; });
  let first = true;
  spyOn(client, "paneSendKeys").mockImplementation(async (_pane, keys) => {
    if (first) { first = false; started(); await herdrAnswers; }
    typed.push(`keys ${keys.join(",")}`);
  });
  spyOn(client, "paneSendText").mockImplementation(async (_pane, text) => { typed.push(`text ${text}`); });
  const clients = new Set([phone, other]);
  // set: the connection may no longer send (it turned to observe, say), as authorizeSocket says at each turn
  const refusal = { code: null as string | null };
  const { inputFrames, typedInto, personTyped, serialize } = createInputLane({
    TYPED_SETTLE_MS, KEY_SETTLE_MS, clients, sight: () => sighting, poke: () => {},
    terminalAttach: async () => attachSupported, terminalAttachKnown: () => mirror ? null : true, captureLifetime: () => () => true, mayType: () => true,
    authorizeSocket: () => { if (refusal.code !== null) throw new client.HerdrError(refusal.code, "this connection can only watch"); },
  });
  const results = () => told.filter((frame) => frame.type === "input-result");
  return { typed, told, results, clients, phone, other, inputFrames, typedInto, personTyped, serialize, keyStarted, answer, refusal };
}

it("tells the person to reopen a mirrored pane whose herdr now attaches directly, and types nothing", async () => {
  const live = lane(true, "mirror", [], true, true);
  live.inputFrames.input(live.phone, { type: "input", pane_id: "w:p1", text: "x", id: 1 });
  await live.serialize("w:p1", () => {});
  expect(live.typed).toEqual([]);
  // input_not_ready also clears the pane's input-ready state in the web client, so it stops offering the dead mirror
  expect(live.told.find((frame) => frame.type === "error")).toMatchObject({ code: "input_not_ready", pane_id: "w:p1" });
  expect(live.told.find((frame) => frame.type === "error")?.message).toMatch(/reopen/i);
  expect(live.results()).toMatchObject([{ id: 1, ok: false, code: "input_not_ready" }]);
});

it("rechecks support before writing to an attached mirror after herdr changes", async () => {
  const live = lane(true, "mirror", [], true);
  live.inputFrames.input(live.phone, { type: "input", pane_id: "w:p1", text: "x", id: 1 });
  await live.serialize("w:p1", () => {});
  expect(live.typed).toEqual(["text x"]);
  expect(live.results()).toMatchObject([{ id: 1, ok: true }]);
});

it("brackets a fitted Windows agent's multiline paste before sending the following Enter", async () => {
  const pane = "w:p1";
  const live = lane(true, Object.create(WindowsControl.prototype));
  const agent = Promise.withResolvers<string>();
  const lookup = spyOn(paneAgent, "paneAgentOf").mockReturnValue(agent.promise);
  live.inputFrames.input(live.phone, { type: "input", pane_id: pane, text: "first\rsecond", id: 1 });
  live.inputFrames.input(live.phone, { type: "input", pane_id: pane, text: "\r", id: 2 });
  agent.resolve("omp");
  await live.serialize(pane, () => {});
  expect(lookup).toHaveBeenCalledWith(pane);
  expect(live.typed).toEqual(["pty \x1b[200~first\rsecond\x1b[201~", "pty \r"]);
  expect(live.results()).toMatchObject([{ id: 1, ok: true }, { id: 2, ok: true }]);
});

it("counts a fitted Windows keystroke queued behind another send, but not a mouse report", async () => {
  const pane = "w:p1";
  const live = lane(true, Object.create(WindowsControl.prototype));
  const blocked = Promise.withResolvers<void>();
  void live.serialize(pane, () => blocked.promise);
  live.inputFrames.input(live.phone, { type: "input", pane_id: pane, text: "a", id: 1 });
  live.inputFrames.input(live.phone, { type: "input", pane_id: pane, text: "\x1b[<0;10;5M" });
  const beforeTyping = live.typedInto(pane);
  blocked.resolve();
  await live.serialize(pane, () => {});
  expect(live.results()).toMatchObject([{ id: 1, ok: true }]);
  expect(live.typedInto(pane) - beforeTyping).toBe(1);
});

it("counts what a person types into a pane, by any way, and not the terminal's own answers or the mouse", async () => {
  const live = lane();
  expect(live.typedInto("w:p1")).toBe(0);
  live.inputFrames.input(live.phone, { type: "input", pane_id: "w:p1", text: "a" });
  expect(live.typedInto("w:p1")).toBe(1);
  live.inputFrames.input(live.phone, { type: "input", pane_id: "w:p1", text: "\u001b[12;40R", automatic: true });
  live.inputFrames.input(live.phone, { type: "input", pane_id: "w:p1", text: "\u001b[<0;10;5M" });
  expect(live.typedInto("w:p1")).toBe(1);
  const key = live.inputFrames.keys(live.phone, { type: "keys", pane_id: "w:p1", keys: ["left"] });
  await live.keyStarted;
  live.inputFrames.input(live.phone, { type: "input", pane_id: "w:p1", text: "b" });
  const barrier = live.inputFrames.keys(live.other, { type: "keys", pane_id: "w:p1", keys: ["right"] });
  live.answer();
  await key;
  await barrier;
  expect(live.typed).toEqual(["pty a", "pty \u001b[12;40R", "pty \u001b[<0;10;5M", "keys left", "text b", "keys right"]);
  expect(live.typedInto("w:p1")).toBe(4);
  expect(live.typedInto("w:p2")).toBe(0);
  live.personTyped("w:p1");
  expect([live.typedInto("w:p1"), live.typedInto("w:p2")]).toEqual([5, 0]);
  const typeInto = (pane: string) => live.inputFrames.input(live.phone, { type: "input", pane_id: pane, text: "a" });
  for (let pane = 0; pane < 255; pane++) typeInto(`other:p${pane}`);
  typeInto("w:p1");
  typeInto("other:p255");
  expect([live.typedInto("w:p1"), live.typedInto("other:p0")]).toEqual([6, 0]);
});

it("answers queued typing with an id only once herdr typed it, and a connection that ended before its turn gets nothing typed", async () => {
  for (const disconnect of [false, true]) {
    const { typed, results, clients, phone, other, inputFrames, keyStarted, answer } = lane();
    const key = inputFrames.keys(phone, { type: "keys", pane_id: "w:p1", keys: ["left"] });
    await keyStarted;
    inputFrames.input(phone, { type: "input", pane_id: "w:p1", text: "echo hi", id: 7 });
    expect(results()).toEqual([]);
    if (disconnect) clients.delete(phone);
    const barrier = inputFrames.keys(other, { type: "keys", pane_id: "w:p1", keys: ["right"] });
    answer();
    await key;
    await barrier;
    if (disconnect) {
      expect(typed).toEqual(["keys left", "keys right"]);
      expect(results()).toEqual([]);
    } else {
      expect(typed).toEqual(["keys left", "text echo hi", "keys right"]);
      expect(results()).toEqual([{ type: "input-result", id: 7, pane_id: "w:p1", ok: true }]);
    }
  }
});

it("types a lone cursor key queued behind a key into a herdr-core attach, which sends it in the program's mode then, and through herdr elsewhere", async () => {
  for (const [pty, arrow] of [[heldKeysAttach(), "pty \u001b[A"], ["pty", "text \u001b[A"]] as const) {
    const { typed, results, phone, other, inputFrames, typedInto, keyStarted, answer } = lane(true, pty);
    const key = inputFrames.keys(phone, { type: "keys", pane_id: "w:p1", keys: ["left"] });
    await keyStarted;
    inputFrames.input(phone, { type: "input", pane_id: "w:p1", text: "\u001b[A", id: 3 });
    const barrier = inputFrames.keys(other, { type: "keys", pane_id: "w:p1", keys: ["right"] });
    answer();
    await key;
    await barrier;
    expect(typed).toEqual(["keys left", arrow, "keys right"]);
    expect(results()).toEqual([{ type: "input-result", id: 3, pane_id: "w:p1", ok: true }]);
    expect(typedInto("w:p1")).toBe(3);
  }
});

it("sends a lone cursor key as hc's named key while the herdr-core attach is paused, in order with the typing after it", async () => {
  // the typing behind the named key stays on the person's attach, in its turn
  for (const [paused, sent] of [[true, ["pty a", "keys up", "pty b"]], [false, ["pty a", "pty \u001bOA", "pty b"]]] as const) {
    const written: string[] = [];
    const attach = heldKeysAttach(!paused, written);
    const { typed, results, phone, other, inputFrames, typedInto, answer } = lane(true, attach, written);
    inputFrames.input(phone, { type: "input", pane_id: "w:p1", text: "a" });
    inputFrames.input(phone, { type: "input", pane_id: "w:p1", text: "\u001bOA", id: 4 });
    inputFrames.input(phone, { type: "input", pane_id: "w:p1", text: "b" });
    const barrier = inputFrames.keys(other, { type: "keys", pane_id: "w:p1", keys: ["right"] });
    answer();
    await barrier;
    expect(typed).toEqual([...sent, "keys right"]);
    expect(results()).toEqual([{ type: "input-result", id: 4, pane_id: "w:p1", ok: true }]);
    expect(typedInto("w:p1")).toBe(4);
  }
});

it("answers numbered keys waiting in one batch each as refused with the reason when their connection may no longer send at their turn", async () => {
  const { typed, results, phone, inputFrames, keyStarted, answer, refusal } = lane();
  const first = inputFrames.keys(phone, { type: "keys", pane_id: "w:p1", keys: ["left"], id: 1 });
  await keyStarted;
  const waiting = inputFrames.keys(phone, { type: "keys", pane_id: "w:p1", keys: ["up"], id: 2 });
  const joined = inputFrames.keys(phone, { type: "keys", pane_id: "w:p1", keys: ["down"], id: 3 });
  refusal.code = "read_only";
  answer();
  const outcomes = await Promise.allSettled([first, waiting, joined]);
  expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  expect(typed).toEqual(["keys left"]);
  expect(results()).toEqual([
    { type: "input-result", id: 1, pane_id: "w:p1", ok: true },
    { type: "input-result", id: 2, pane_id: "w:p1", ok: false, code: "read_only" },
    { type: "input-result", id: 3, pane_id: "w:p1", ok: false, code: "read_only" },
  ]);
});

it("answers keys with an id once herdr took them, and keys joined to a waiting batch each with their own", async () => {
  const { typed, results, phone, inputFrames, keyStarted, answer } = lane();
  const first = inputFrames.keys(phone, { type: "keys", pane_id: "w:p1", keys: ["left"], id: 5 });
  await keyStarted;
  inputFrames.input(phone, { type: "input", pane_id: "w:p1", text: "echo hi", id: 6 });
  const second = inputFrames.keys(phone, { type: "keys", pane_id: "w:p1", keys: ["up"], id: 7 });
  const joined = inputFrames.keys(phone, { type: "keys", pane_id: "w:p1", keys: ["down"], id: 8 });
  expect(results()).toEqual([]);
  answer();
  await Promise.all([first, second, joined]);
  expect(typed).toEqual(["keys left", "text echo hi", "keys up,down"]);
  expect(results()).toEqual([5, 6, 7, 8].map((id) => ({ type: "input-result", id, pane_id: "w:p1", ok: true })));
});

it("answers keys with an id that are refused with the refusal's code, keys herdr cancelled as failed, and keys without an id not at all", async () => {
  const notReady = lane(false);
  await notReady.inputFrames.keys(notReady.phone, { type: "keys", pane_id: "w:p1", keys: ["left"], id: 1 });
  await notReady.inputFrames.keys(notReady.phone, { type: "keys", pane_id: "w:p1", keys: ["left"] });
  expect(notReady.results()).toEqual([{ type: "input-result", id: 1, pane_id: "w:p1", ok: false, code: "input_not_ready" }]);
  const cancelled = lane();
  spyOn(client, "paneSendKeys").mockRejectedValue(new client.HerdrError("cancelled", "the pane changed"));
  await cancelled.inputFrames.keys(cancelled.phone, { type: "keys", pane_id: "w:p1", keys: ["left"], id: 2 });
  expect(cancelled.results()).toEqual([{ type: "input-result", id: 2, pane_id: "w:p1", ok: false, code: "input_failed" }]);
});

it("answers typing written straight to the pty at once, a refusal with its code, and an input without an id not at all", () => {
  const live = lane();
  live.inputFrames.input(live.phone, { type: "input", pane_id: "w:p1", text: "a", id: 1 });
  live.inputFrames.input(live.phone, { type: "input", pane_id: "w:p1", text: "b" });
  expect(live.typed).toEqual(["pty a", "pty b"]);
  expect(live.results()).toEqual([{ type: "input-result", id: 1, pane_id: "w:p1", ok: true }]);
  const notReady = lane(false);
  notReady.inputFrames.input(notReady.phone, { type: "input", pane_id: "w:p1", text: "a", id: 2 });
  expect(notReady.typed).toEqual([]);
  expect(notReady.results()).toEqual([{ type: "input-result", id: 2, pane_id: "w:p1", ok: false, code: "input_not_ready" }]);
});

it("types the lease holder's own typing at once while another connection's typing waits for the holder to give the lease back (#8)", async () => {
  const live = lane();
  const pane = "w:p1";
  const holder = live.phone.data.connectionId;
  const revoked = Promise.withResolvers<number>();
  typingLeases.request(pane, holder, (frame) => { if (frame.type === "lease-revoke") revoked.resolve(frame.seq); });
  try {
    live.inputFrames.input(live.other, { type: "input", pane_id: pane, text: "b" });
    const seq = await revoked.promise;
    live.inputFrames.input(live.phone, { type: "input", pane_id: pane, text: "a", id: 1 });
    expect(live.typed).toEqual(["pty a"]);
    expect(live.results()).toEqual([{ type: "input-result", id: 1, pane_id: pane, ok: true }]);
    typingLeases.ack(pane, holder, seq);
    await live.serialize(pane, () => {});
    expect(live.typed).toEqual(["pty a", "pty b"]);
  } finally {
    typingLeases.leave(holder);
  }
});

it("keeps the lease holder's typing behind an earlier turn that waits on something of its own, though a revoke of its lease is out (r3 #6)", async () => {
  const live = lane();
  const pane = "w:p1";
  const holder = live.phone.data.connectionId;
  let seq = 0;
  typingLeases.request(pane, holder, (frame) => { if (frame.type === "lease-grant") seq = frame.seq; });
  try {
    // a turn ahead of the holder's key, held on its own read (a composer send, a secret's screen check)
    const earlier = Promise.withResolvers<void>();
    void live.serialize(pane, () => earlier.promise);
    // another writer, outside the lane, asks the holder to give the lease back
    const composer = typingLeases.admit(pane, ovisWriter("composer"));
    expect(typingLeases.revoking(pane, holder)).toBe(true);
    live.inputFrames.input(live.phone, { type: "input", pane_id: pane, text: "a", id: 1 });
    expect(live.typed).toEqual([]);
    earlier.resolve();
    await live.serialize(pane, () => {});
    // after the earlier turn, the way queued typing goes
    expect(live.typed).toEqual(["text a"]);
    typingLeases.ack(pane, holder, seq);
    (await composer).leave();
  } finally {
    typingLeases.leave(holder);
  }
});
