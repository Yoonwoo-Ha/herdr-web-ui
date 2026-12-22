import { afterEach, beforeEach, expect, it, jest, mock, setSystemTime, spyOn } from "bun:test";
import { crossingMs, OUTPUT_HARD_BYTES, OUTPUT_HIGH_BYTES, OUTPUT_JOIN_BYTES_PER_SECOND, OUTPUT_PAUSE_MAX_MS, OUTPUT_STALL_MS, OutputWindow, ReplayBuffer, wireBytes } from "../terminal/output-window.ts";
import { connectionData, send, type Client } from "./connections.ts";
import { codexResumeHint } from "../agents/codex/codex-resume-hint.ts";
import { createInputLane } from "./input.ts";
import type { PaneAttachment } from "./terminal-process.ts";
import * as terminalProcess from "./terminal-process.ts";
import { ATTACH_BATCH_MAX_MS, ATTACH_STREAM_COALESCE_MS } from "./attach-batch.ts";
import * as pty from "../pty/session.ts";
import * as coreAttach from "../herdr-core/attach-session.ts";
import type { CoreAttachOptions } from "../herdr-core/attach-session.ts";
import { HcConnection } from "../../../packages/hc/connection.ts";
import * as coreRuntime from "../herdr-core/runtime.ts";
import * as herdr from "../herdr/client.ts";
import { HERDR_CORE, serveRuntime } from "../runtime/capabilities.ts";
import type { ServerMessage } from "../../../packages/protocol/protocol.ts";
import { LIMITS_V1 } from "../../../packages/mux/relay-mux.ts";
import { TERMINAL_ZSTD, TERMINAL_ZSTD_MIN_BYTES, zstdStream } from "../../../packages/protocol/terminal-zstd.ts";
import { inputLedger, ovisWriter, typingOf } from "../terminal/input-ledger.ts";
import { MIRROR_ACTIVE_MS } from "../terminal/mirror.ts";
import { LEASE_MARGIN_MS, LEASE_TTL_MS, typingLeases } from "../terminal/typing-lease.ts";
import type { LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";

/** What a replay's stamp says, whatever was written: the screen it draws holds writes no ledger here can name. */
const REPLAYED = { through: expect.any(Number) as unknown as number, foreign: true as const, unknown: true as const };

let attachment: PaneAttachment;
beforeEach(() => {
  spyOn(terminalProcess, "createSpawnAttachment").mockImplementation(({ attachments }) => ({
    spawnAttachment: async (pane: string) => { attachments.set(pane, attachment); return attachment; },
  }));
});
const { createTerminalRegistry } = await import("./terminals.ts");

afterEach(() => mock.restore());

it("drops a failed conversation delta without closing the socket and resets the preview before the next delta", () => {
  const frames: ServerMessage[] = [];
  const closed: (number | undefined)[] = [];
  let accept = true;
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: true }), readyState: WebSocket.OPEN,
    getBufferedAmount: () => 0,
    send: (text: string) => {
      if (!accept) return 0;
      frames.push(JSON.parse(text));
      return text.length;
    },
    close(code?: number) { closed.push(code); },
  };
  const registry = createTerminalRegistry({
    options: {}, clients: new Set([client]), stopped: () => false, terminalAttach: async () => true,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
  });
  const pane = "watched";
  client.data.conversationWatches.add(pane);
  const delta = (text: string) => ({ type: "conversation-delta", pane_id: pane, kind: "text", delta: text } as const);
  registry.notifyConversationDelta(delta("first"));
  accept = false;
  registry.notifyConversationDelta(delta("missed"));
  accept = true;
  registry.drainOutput(client);
  expect(closed).toEqual([]);
  expect(frames).toEqual([delta("first"), { type: "conversation-delta", pane_id: pane, reset: true, resync: true }]);
  registry.notifyConversationDelta(delta("next"));
  expect(frames.at(-1)).toEqual(delta("next"));
});

it("sights a pane whose attachment carries herdr's Windows control as a native Windows pane, though chat mode holds no control session", async () => {
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
    getBufferedAmount: () => 0, send: () => 1, close() {},
  };
  const registry = createTerminalRegistry({
    options: {}, clients: new Set([client]), stopped: () => false, terminalAttach: async () => true,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
  });
  const common = () => ({ ready: true, cols: 80, rows: 24, clients: new Set(), grids: new Map(), stalled: new Map(), replay: new ReplayBuffer(1024) });
  const process = { exited: Promise.resolve(), pause() {}, resume() {}, resize() {}, winch() {}, kill() {}, write() {}, poke() {} };
  const fit = () => ({ command: "herdr", terminal: "t", socket: "s", epoch: 0, blocked: new Map(), passiveMirrors: new Set() });
  const sighted = async (made: object): Promise<boolean | undefined> => {
    attachment = made as unknown as PaneAttachment;
    await registry.terminalFrames.attach(client, { type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true });
    const windows = registry.sight(client, "p").windows;
    registry.closeAttachment("p");
    return windows;
  };
  try {
    expect(await sighted({ ...common(), kind: "mirror", unscreened: new Set(), process, fit: fit() })).toBe(true);
    expect(await sighted({ ...common(), kind: "mirror", unscreened: new Set(), process })).toBe(false);
    expect(await sighted({ ...common(), kind: "pty", process })).toBe(false);
  } finally {
    registry.conversations.stop();
  }
});

async function join({ readOnly = false, ready, recovering, times = 1, receiptResumeId, verifyResume, replayPrefix, retained = "retained screen" }: { readOnly?: boolean; ready: boolean; recovering?: boolean; times?: number; receiptResumeId?: string; verifyResume?: (id: string | undefined) => void; replayPrefix?: string; retained?: string }): Promise<ServerMessage[]> {
  const frames: ServerMessage[] = [];
  const client = {
    data: connectionData({ deviceId: undefined, readOnly }), readyState: WebSocket.OPEN,
    getBufferedAmount: () => 0, send: (text: string) => { frames.push(JSON.parse(text)); return text.length; },
    close() {},
  };
  const replay = new ReplayBuffer(1024);
  replay.append(retained);
  attachment = {
    kind: "pty", ready, ...(recovering === undefined ? {} : { recovering }), cols: 80, rows: 24, clients: new Set(), grids: new Map(), stalled: new Map(), replay,
    process: { exited: Promise.resolve(), pause() {}, resume() {}, resize() {}, winch() {}, kill() {}, write() {}, ...(replayPrefix === undefined ? {} : { replayPrefix }) } as unknown as Extract<PaneAttachment, { kind: "pty" }>["process"],
  };
  const registry = createTerminalRegistry({
    options: {}, clients: new Set([client]), stopped: () => false, terminalAttach: async () => true,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
  });
  for (let attach = 0; attach < times; attach++) await registry.terminalFrames.attach(client, { type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true, receipt_resume_id: receiptResumeId });
  verifyResume?.(client.data.attached.get("p")?.receiptResumeId);
  registry.closeAttachment("p");
  registry.conversations.stop();
  return frames;
}

it("pauses a pane whose output waits behind a large frame queued after its attach, and starts its stall clock once that frame has crossed (#2573)", async () => {
  let buffered = 0;
  const ended: string[] = [];
  const flow: string[] = [];
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
    getBufferedAmount: () => buffered, send: (text: string) => { buffered += Buffer.byteLength(text); return -1; },
    close() {},
  };
  attachment = {
    kind: "pty", ready: true, cols: 80, rows: 24, clients: new Set(), grids: new Map(), stalled: new Map(), replay: new ReplayBuffer(1024),
    process: { exited: Promise.resolve(), pause() { flow.push("pause"); }, resume() { flow.push("resume"); }, resize() {}, winch() {}, kill() {}, write() {} } as unknown as Extract<PaneAttachment, { kind: "pty" }>["process"],
  };
  const registry = createTerminalRegistry({
    options: {}, clients: new Set([client]), stopped: () => false, terminalAttach: async () => true,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end: (_client, reason) => { ended.push(reason); },
  });
  const start = Date.now();
  try {
    await registry.terminalFrames.attach(client, { type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true, flow_control: "ack" });
    expect(send(client, { type: "error", code: "x", message: "x".repeat(OUTPUT_HARD_BYTES) })).toBe(-1);
    const snapshot = buffered;
    client.data.output.get("p")!.write(OUTPUT_HIGH_BYTES, 10);
    buffered += OUTPUT_HIGH_BYTES;
    for (let at = 0; at < 5000; at += 500) { setSystemTime(start + at); registry.reconcileOutput("p"); }
    expect(flow.at(-1)).toBe("pause");
    expect(ended).toEqual([]);
    buffered -= snapshot;
    const crossed = start + 5000;
    const deadline = OUTPUT_STALL_MS + Math.ceil(10 * 1000 / OUTPUT_JOIN_BYTES_PER_SECOND);
    setSystemTime(crossed); registry.reconcileOutput("p");
    setSystemTime(crossed + deadline - 1); registry.reconcileOutput("p");
    expect(ended).toEqual([]);
    setSystemTime(crossed + deadline); registry.reconcileOutput("p");
    expect(ended).toEqual(["stalled"]);
  } finally {
    setSystemTime();
    registry.closeAttachment("p");
    registry.conversations.stop();
  }
});

for (const [peers, core, target] of [
  [0, true, "the only viewer of a herdr-core pane"],
  [1, true, "a viewer sharing a herdr-core pane"],
  [0, false, "the only viewer of a herdr attach"],
] as const) {
  // A core pane with no peer can wait. The legacy PTY host drops held output 15 s after exit.
  const kept = core && peers === 0;
  it.each(["slow", "silent"] as const)(`${kept ? "pauses" : "stops"} ${target} with %s ACKs`, async (acks) => {
    const ended: string[] = [];
    const flow: string[] = [];
    const viewer = () => ({
      data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0, send: (text: string) => text.length, close() {},
    });
    const slow = viewer();
    attachment = {
      kind: "pty", ready: true, cols: 80, rows: 24, clients: new Set(), grids: new Map(), stalled: new Map(), replay: new ReplayBuffer(1024),
      process: Object.assign(Object.create(core ? coreAttach.CoreAttachSession.prototype : Object.prototype), { exited: Promise.resolve(), pause() { flow.push("pause"); }, resume() { flow.push("resume"); }, resize() {}, winch() {}, kill() {}, write() {} }) as Extract<PaneAttachment, { kind: "pty" }>["process"],
    };
    const clients = new Set([slow, ...Array.from({ length: peers }, viewer)]);
    const registry = createTerminalRegistry({
      options: {}, clients, stopped: () => false, terminalAttach: async () => true,
      holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
      holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end: (client, reason) => { if (client === slow) ended.push(reason); },
    });
    const start = Date.now();
    try {
      for (const client of clients) await registry.terminalFrames.attach(client, { type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true, flow_control: "ack" });
      const window = slow.data.output.get("p")!;
      window.write(OUTPUT_HIGH_BYTES);
      if (acks === "slow") {
        let acknowledged = 0;
        for (let at = 0; at <= OUTPUT_PAUSE_MAX_MS; at += OUTPUT_STALL_MS / 2) {
          setSystemTime(start + at);
          registry.terminalFrames["pty-ack"](slow, { type: "pty-ack", pane_id: "p", stream_id: window.id, offset: acknowledged += 1024 });
        }
        expect(ended).toEqual(kept ? [] : ["stalled"]);
        if (kept) expect(flow.at(-1)).toBe("pause");
        return;
      }

      let stoppedAt: number | null = null;
      for (let at = 0; at <= 5 * OUTPUT_STALL_MS && stoppedAt === null; at += OUTPUT_STALL_MS / 2) {
        setSystemTime(start + at);
        registry.reconcileOutput("p");
        if (ended.length > 0) stoppedAt = at;
      }
      expect({ ended, stoppedAt }).toEqual(kept ? { ended: [], stoppedAt: null } : { ended: ["stalled"], stoppedAt: OUTPUT_STALL_MS });
      if (!kept) return;
      expect(flow.at(-1)).toBe("pause");
      registry.terminalFrames["pty-ack"](slow, { type: "pty-ack", pane_id: "p", stream_id: window.id, offset: OUTPUT_HIGH_BYTES });
      expect(flow.at(-1)).toBe("resume");
      expect(ended).toEqual([]);
    } finally {
      setSystemTime();
      registry.closeAttachment("p");
      registry.conversations.stop();
    }
  });
}

it("keeps the pane paused for an away client that the stall of its only peer left alone, inside the reconcile that ended that peer", async () => {
  const ended: string[] = [];
  const flow: string[] = [];
  const viewer = () => ({
    data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
    getBufferedAmount: () => 0, send: (text: string) => text.length, close() {},
  });
  const away = viewer();
  const silent = viewer();
  attachment = {
    kind: "pty", ready: true, cols: 80, rows: 24, clients: new Set(), grids: new Map(), stalled: new Map(), replay: new ReplayBuffer(1024),
    process: { exited: Promise.resolve(), pause() { flow.push("pause"); }, resume() { flow.push("resume"); }, resize() {}, winch() {}, kill() {}, write() {} } as unknown as Extract<PaneAttachment, { kind: "pty" }>["process"],
  };
  const registry = createTerminalRegistry({
    options: {}, clients: new Set([away, silent]), stopped: () => false, terminalAttach: async () => true,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {},
    // as the server's (connections.ts end): a stalled client leaves every pane it watched at once, which reconciles them without it
    end: (client, reason) => { ended.push(reason); registry.detachClaimed(client); registry.dropClaims(client); },
  });
  const start = Date.now();
  try {
    for (const client of [away, silent]) await registry.terminalFrames.attach(client, { type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true, flow_control: "ack" });
    // a relay device whose session waits for a resume: its pause holds the pane only while it is the pane's one client
    away.data.away = true;
    const window = away.data.output.get("p")!;
    window.write(OUTPUT_HIGH_BYTES);
    silent.data.output.get("p")!.write(OUTPUT_HIGH_BYTES);
    let acknowledged = 0;
    for (let at = 0; at <= OUTPUT_STALL_MS && ended.length === 0; at += OUTPUT_STALL_MS / 2) {
      setSystemTime(start + at);
      // the away client acknowledges a little each time, slow and never silent: its ACK runs the reconcile
      registry.terminalFrames["pty-ack"](away, { type: "pty-ack", pane_id: "p", stream_id: window.id, offset: acknowledged += 1024 });
    }
    expect(ended).toEqual(["stalled"]);
    expect(attachment.clients.size).toBe(1);
    expect(flow.at(-1)).toBe("pause");
  } finally {
    setSystemTime();
    registry.closeAttachment("p");
    registry.conversations.stop();
  }
});

for (const [how, name] of [
  ["detach", "delivers the letter and wheel reports a viewer was answered for, in order, before its own detach lets the attach go, and takes nothing after it"],
  ["disconnect", "ends the attach at once, with what it had not passed on, when its last viewer's connection is taken out"],
  ["remove during drain", "kills a draining attach at once when its last viewer's connection is removed"],
  ["force close during drain", "kills a draining attach at once when its pane attachment is forced closed"],
  ["shutdown during drain", "kills a draining attach at once when the server closes all attachments"],
] as const) {
  it(`${name} (#4174)`, async () => {
    const passed: string[] = [];
    const gate = Promise.withResolvers<void>();
    const gone = Promise.withResolvers<void>();
    let taking = true;
    let running = true;
    const told: ServerMessage[] = [];
    const client = {
      data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0, send: (text: string) => { told.push(JSON.parse(text)); return text.length; }, close() {},
    };
    // an attach that takes bytes at once and passes them on only once the gate opens: killed, it ends with what still
    // waits; asked to leave, it takes no more and goes after all of it
    attachment = {
      kind: "pty", ready: true, cols: 80, rows: 24, clients: new Set(), grids: new Map(), stalled: new Map(), replay: new ReplayBuffer(1024),
      process: {
        exited: gone.promise, pause() {}, resume() {}, resize() {}, winch() {},
        write(data: string) {
          if (!taking) return false;
          void gate.promise.then(() => { if (running) passed.push(data); });
          return true;
        },
        kill() {
          if (!running) return;
          taking = running = false; passed.push("gone"); gone.resolve();
        },
        leave() {
          taking = false;
          void gate.promise.then(() => {
            if (running) { running = false; passed.push("gone"); gone.resolve(); }
          });
        },
      } as unknown as Extract<PaneAttachment, { kind: "pty" }>["process"],
    };
    const clients = new Set([client]);
    const registry = createTerminalRegistry({
      options: {}, clients, stopped: () => false, terminalAttach: async () => true,
      holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
      holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
    });
    const { inputFrames } = createInputLane({
      TYPED_SETTLE_MS: 0, KEY_SETTLE_MS: 0, clients, sight: registry.sight, poke: registry.poke,
      terminalAttach: async () => true, terminalAttachKnown: () => true, captureLifetime: () => () => true, mayType: () => true, authorizeSocket() {},
    });
    try {
      await registry.terminalFrames.attach(client, { type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true });
      const typed = ["a", ...Array.from({ length: 6 }, (_, wheel) => `\x1b[<64;10;${wheel + 1}M`)];
      typed.forEach((text, id) => inputFrames.input(client, { type: "input", pane_id: "p", text, id }));
      if (how === "disconnect") registry.detachClaimed(client);
      else registry.terminalFrames.detach(client, { type: "detach", pane_id: "p" });
      inputFrames.input(client, { type: "input", pane_id: "p", text: "b", id: typed.length });
      if (how !== "disconnect") expect(passed).toEqual([]);
      if (how === "remove during drain") {
        clients.delete(client);
        registry.detachClaimed(client);
      }
      if (how === "force close during drain") registry.closeAttachment("p");
      if (how === "shutdown during drain") registry.closeAttachments();
      if (how !== "detach") expect(passed).toEqual(["gone"]);
      gate.resolve();
      await gone.promise;
      expect(passed).toEqual(how === "detach" ? [...typed, "gone"] : ["gone"]);
      expect(told.filter((frame) => frame.type === "input-result")).toEqual([
        ...typed.map((_, id) => ({ type: "input-result" as const, id, pane_id: "p", ok: true })),
        { type: "input-result" as const, id: typed.length, pane_id: "p", ok: false, code: "input_not_ready" },
      ]);
    } finally { gate.resolve(); registry.conversations.stop(); }
  });
}

it("starts one attachment for two clients whose attaches arrive while its creation is still pending", async () => {
  let spawned = 0;
  const creating = Promise.withResolvers<void>();
  spyOn(terminalProcess, "createSpawnAttachment").mockImplementation(({ attachments }) => ({
    spawnAttachment: async (pane: string) => { spawned++; await creating.promise; attachments.set(pane, attachment); return attachment; },
  }));
  const client = () => ({
    data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
    getBufferedAmount: () => 0, send: (text: string) => text.length, close() {},
  });
  const first = client();
  const second = client();
  attachment = {
    kind: "pty", ready: true, cols: 80, rows: 24, clients: new Set(), grids: new Map(), stalled: new Map(), replay: new ReplayBuffer(1024),
    process: { exited: Promise.resolve(), pause() {}, resume() {}, resize() {}, winch() {}, kill() {}, write() {} } as unknown as Extract<PaneAttachment, { kind: "pty" }>["process"],
  };
  const registry = createTerminalRegistry({
    options: {}, clients: new Set([first, second]), stopped: () => false, terminalAttach: async () => true,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
  });
  try {
    // the handler reaches the creation before its first await: both attaches are in while it is pending
    const attaches = [first, second].map((each) => registry.terminalFrames.attach(each, { type: "attach", pane_id: "p", cols: 80, rows: 24 }));
    expect(spawned).toBe(1);
    creating.resolve();
    await Promise.all(attaches);
    expect(spawned).toBe(1);
    expect([...attachment.clients]).toEqual([first, second]);
  } finally { registry.conversations.stop(); }
});

it("retains only a bounded opaque resume ID on an attach claim", async () => {
  const valid = crypto.randomUUID();
  for (const value of [valid, "", "not-a-resume-id", "x".repeat(4096), "-".repeat(36),
    "00000000-0000-0000-0000-000000000000", "12345678-1234-1234-8234-123456789abc", valid.toUpperCase()]) {
    await join({ ready: true, receiptResumeId: value, verifyResume: (id) => expect(id).toBe(value === valid ? valid : undefined) });
  }
});

for (const readOnly of [false, true]) for (const ready of [false, true]) {
  it(`preserves input readiness ${ready} after replay for an ${readOnly ? "observer" : "owner"} joining a shared attach`, async () => {
    const frames = await join({ readOnly, ready });
    expect(frames.filter((frame) => frame.type === "pty-data")).toEqual([
      { type: "pty-data", pane_id: "p", data: "retained screen", replay: true, writes: REPLAYED },
    ]);
    expect(frames.filter((frame) => frame.type === "input-ready")).toEqual(
      ready ? [{ type: "input-ready", pane_id: "p" }] : [],
    );
    if (ready) expect(frames.findIndex((frame) => frame.type === "input-ready"))
      .toBeGreaterThan(frames.findIndex((frame) => frame.type === "pty-data"));
    expect(frames.some((frame) => frame.type === "output-recovering")).toBe(false);
    // a joiner that does not size the pty takes its grid before the replay drawn for it
    expect(frames.filter((frame) => frame.type === "pane-geometry")).toEqual([{ type: "pane-geometry", pane_id: "p", cols: 80, rows: 24 }]);
    expect(frames.findIndex((frame) => frame.type === "pane-geometry"))
      .toBeLessThan(frames.findIndex((frame) => frame.type === "pty-data"));
  });
}

for (const [stream, cleared] of [
  [`${coreAttach.CLEAR_HISTORY}whole stream`, "none"],
  [`${coreAttach.CLEAR_HISTORY}${"h".repeat(2048)}main tail`, "ahead"],
  [`\x1b[?1049h${"a".repeat(2048)}alternate tail`, "none"],
  [`\x1b[?1049h${"a".repeat(2048)}\x1b[?1049lshell after`, "where it leaves"],
] as const) {
  it(`clears a herdr-core joiner's kept history once in its cut tail (${cleared}): ${stream.slice(-14)}`, async () => {
    const frames = await join({ ready: true, replayPrefix: coreAttach.CLEAR_JOINER_HISTORY, retained: stream });
    const tail = new ReplayBuffer(1024);
    tail.append(stream);
    expect(frames.filter((frame) => frame.type === "pty-data")).toEqual([
      { type: "pty-data", pane_id: "p", data: cleared === "ahead" ? coreAttach.CLEAR_JOINER_HISTORY + tail.text()
        : cleared === "where it leaves" ? tail.text().replace("\x1b[?1049l", coreAttach.CLEAR_JOINER_HISTORY) : tail.text(), replay: true, writes: REPLAYED },
    ]);
    expect(coreAttach.CLEAR_JOINER_HISTORY).not.toMatch(/\x1b\[[02]?J|\x1b\[H/);
  });
}

for (const readOnly of [false, true]) {
  it(`tells an ${readOnly ? "observer" : "owner"} joining a recovering attach that its replay is the screen from before, once`, async () => {
    const frames = await join({ readOnly, ready: false, recovering: true, times: 2 });
    expect(frames.filter((frame) => frame.type === "output-recovering")).toEqual([{ type: "output-recovering", pane_id: "p" }]);
    expect(frames.findIndex((frame) => frame.type === "output-recovering"))
      .toBeLessThan(frames.findIndex((frame) => frame.type === "pty-data"));
    expect(frames.filter((frame) => frame.type === "input-ready")).toEqual([]);
  });
}

async function firstAttach() {
  mock.restore();
  spyOn(herdr, "sessionSnapshot").mockResolvedValue({
    panes: [{ pane_id: "p", terminal_id: "term_0", workspace_id: "w", tab_id: "t", cwd: "/fixture", focused: false, revision: 0, agent_status: "idle" as const }],
    layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture",
  } as unknown as Awaited<ReturnType<typeof herdr.sessionSnapshot>>);
  spyOn(Bun, "which").mockReturnValue("/fixture/herdr");
  const attempts: pty.PtySessionOptions[] = [];
  const RealPtySession = pty.PtySession;
  await mock.module("../pty/session.ts", () => ({
    PtySession: class {
      readonly exited = Promise.withResolvers<void>().promise;
      constructor(options: pty.PtySessionOptions) { attempts.push(options); }
      kill() {}
      pause() {}
      resume() {}
      resize() {}
      winch() {}
      write() { return true; }
    },
  }));
  const frames: ServerMessage[] = [];
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
    getBufferedAmount: () => 0, send(raw: string) { frames.push(JSON.parse(raw)); return raw.length; }, close() {},
  };
  const registry = createTerminalRegistry({
    options: {}, clients: new Set([client]), stopped: () => false,
    terminalAttach: async () => true, holdFor: 60_000, heldRetry: 60_000, retryFor: 0, relookupFor: 5_000,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
  });
  return {
    frames,
    async start(keepSize = false) {
      await registry.terminalFrames.attach(client, { type: "attach", pane_id: "p", cols: 80, rows: 24, ...(keepSize && { keep_size: true }) });
      const attach = attempts[0];
      if (!attach) throw new Error("no attach was started");
      return attach;
    },
    resize: () => registry.terminalFrames.resize(client, { type: "resize", pane_id: "p", cols: 91, rows: 27 }),
    ready: () => frames.some((frame) => frame.type === "input-ready" && frame.ready !== false),
    painted: () => frames.flatMap((frame) => frame.type === "pty-data" ? [frame.data] : []).join(""),
    async [Symbol.asyncDispose]() {
      registry.closeAttachment("p");
      registry.conversations.stop();
      await mock.module("../pty/session.ts", () => ({ PtySession: RealPtySession }));
    },
  };
}

const REFUSAL = "herdr: server shut down: terminal attach failed: terminal term_0 already has an attached client; retry with --takeover\r\n";
for (const [name, reads, screen] of [
  ["an OSC cut across reads before the refusal", ["\x1b[?1049h", "\x1b]", `0;title\x07${REFUSAL}`], ""],
  ["a non-CSI escape before the refusal", ["\x1b[?1049h\x1b7", `\x1b8${REFUSAL}`], ""],
  ["a refusal after the screen it released", ["\x1b[?1049h\x1b[2J\x1b[1;1Hpane text", `\r\n${REFUSAL}`], "pane text"],
] as const) {
  it(`never paints herdr's refusal: ${name}`, async () => {
    await using pane = await firstAttach();
    const attach = await pane.start(true);
    for (const read of reads) attach.onData(read);
    if (screen === "") expect(pane.painted()).toBe("");
    else expect(pane.painted()).toContain(screen);
    expect(pane.ready()).toBe(screen !== "");
    attach.onExit(1);
    expect(pane.painted()).not.toContain("terminal attach failed");
    expect(pane.painted()).not.toContain("title");
    expect(pane.frames.flatMap((frame) => frame.type === "error" ? [frame.code] : [])).toEqual(["attach_held"]);
  });
}

for (const resized of [false, true]) {
  it(resized ? "keeps the hold for an attach resized before its screen" : "settles an attach on its first screen", async () => {
    await using pane = await firstAttach();
    const attach = await pane.start();
    if (resized) await pane.resize();
    attach.onData("\x1b[?1049h\x1b[2J\x1b[1;1Hpane text");
    expect(pane.ready()).toBe(!resized);
  });
}

/** herdr 0.9.5's whole screen, shaped as captured through the PTY host: one synchronized update that starts every row and fills it to the width */
function herdrScreen(cols: number, rows: number, text: string, first = false): string {
  let rest = "";
  for (let row = 2; row <= rows; row++) rest += `\x1b[${row};1H${" ".repeat(cols)}`;
  return `\x1b[?2026h\x1b[?25l\x1b]8;;\x1b\\${first ? "\x1b[2J" : ""}\x1b[1;1H\x1b[0;39;49m${text.padEnd(cols)}${rest}\x1b[0m\x1b[1;${text.length + 1}H\x1b[?25h\x1b[?2026l\x1b[1;${text.length + 1}H\x1b[?25h`;
}

async function resizableAttach() {
  mock.restore();
  spyOn(herdr, "sessionSnapshot").mockResolvedValue({
    panes: [{ pane_id: "p", terminal_id: "term_0", workspace_id: "w", tab_id: "t", cwd: "/fixture", focused: false, revision: 0, agent_status: "idle" as const }],
    layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture",
  } as unknown as Awaited<ReturnType<typeof herdr.sessionSnapshot>>);
  spyOn(Bun, "which").mockReturnValue("/fixture/herdr");
  const attempts: pty.PtySessionOptions[] = [];
  const RealPtySession = pty.PtySession;
  const writes: string[] = [];
  const coreAttaches: CoreAttachOptions[] = [];
  const RealCoreAttachSession = coreAttach.CoreAttachSession;
  await mock.module("../herdr-core/attach-session.ts", () => ({
    CoreAttachSession: class {
      readonly exited = Promise.withResolvers<void>().promise;
      constructor(options: CoreAttachOptions) { coreAttaches.push(options); }
      kill() {}
      pause() {}
      resume() {}
      resize() {}
      winch() {}
      write(data: string) { writes.push(data); return true; }
    },
  }));
  await mock.module("../pty/session.ts", () => ({
    PtySession: class {
      readonly exited = Promise.withResolvers<void>().promise;
      constructor(options: pty.PtySessionOptions) { attempts.push(options); }
      kill() {}
      pause() {}
      resume() {}
      resize() {}
      winch() {}
      write(data: string) { writes.push(data); return true; }
    },
  }));
  const frames: ServerMessage[] = [];
  const ended: string[] = [];
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0,
    send(raw: string) {
      const frame = JSON.parse(raw) as ServerMessage;
      frames.push(frame);
      if (frame.type === "pty-data" && frame.flow) registry.terminalFrames["pty-ack"](client, { type: "pty-ack", pane_id: "p", stream_id: frame.flow.stream_id, offset: frame.flow.offset });
      return raw.length;
    },
    close() {},
  };
  jest.useFakeTimers();
  const clients = new Set<Client>([client]);
  const registry = createTerminalRegistry({
    options: {}, clients, stopped: () => false,
    terminalAttach: async () => true, holdFor: terminalProcess.ATTACH_HOLD_MS, heldRetry: 60_000, retryFor: 0, relookupFor: 5_000,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end(_client, reason) { ended.push(reason); },
  });
  await registry.terminalFrames.attach(client, { type: "attach", pane_id: "p", cols: 80, rows: 24, flow_control: "ack" });
  const attach = attempts[0] ?? coreAttaches[0];
  if (!attach) throw new Error("no attach was started");
  const viewer = () => {
    const seen: ServerMessage[] = [];
    const peer: Client = {
      data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0,
      send(raw: string) {
        const frame = JSON.parse(raw) as ServerMessage;
        seen.push(frame);
        if (frame.type === "pty-data" && frame.flow) registry.terminalFrames["pty-ack"](peer, { type: "pty-ack", pane_id: "p", stream_id: frame.flow.stream_id, offset: frame.flow.offset });
        return raw.length;
      },
      close() {},
    };
    clients.add(peer);
    return { client: peer, frames: seen };
  };
  return {
    attach, pty: attempts[0], core: coreAttaches[0], ended, writes, registry, client, frames, viewer,
    ready: (): boolean => frames.some((frame) => frame.type === "input-ready" && frame.ready !== false),
    painted: (): string => frames.flatMap((frame) => frame.type === "pty-data" ? [frame.data] : []).join(""),
    sent: (): string[] => frames.flatMap((frame) => frame.type === "pty-data" ? [frame.data] : []),
    resize: (cols: number, rows: number) => registry.terminalFrames.resize(client, { type: "resize", pane_id: "p", cols, rows }),
    async [Symbol.asyncDispose]() {
      jest.useRealTimers();
      registry.closeAttachment("p");
      registry.conversations.stop();
      await mock.module("../pty/session.ts", () => ({ PtySession: RealPtySession }));
      await mock.module("../herdr-core/attach-session.ts", () => ({ CoreAttachSession: RealCoreAttachSession }));
    },
  };
}

const TAKEOVER = "\x1b[?1049l\x1b[?25h\x1b[0 qherdr: server shut down: terminal attach taken over\r\n";

it("never paints herdr's takeover diagnostic when the displaced attach exits after the hold", async () => {
  await using pane = await resizableAttach();
  pane.attach.onData(herdrScreen(80, 24, "pane text", true));
  expect(pane.ready()).toBe(true);
  pane.attach.onData(TAKEOVER);
  jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS * 10);
  pane.attach.onExit(1);
  expect(pane.painted()).not.toContain("terminal attach taken over");
  expect(pane.painted().endsWith("\x1b[?1049l\x1b[?25h\x1b[0 q")).toBe(true);
});

it("passes on the start of a takeover diagnostic that never completes once the exit wait runs out", async () => {
  await using pane = await resizableAttach();
  pane.attach.onData(herdrScreen(80, 24, "pane text", true));
  const partial = TAKEOVER.slice(0, TAKEOVER.indexOf("taken"));
  pane.attach.onData(partial);
  jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS + terminalProcess.ATTACH_TAKEOVER_EXIT_MS - 1);
  expect(pane.painted()).not.toContain("herdr: server shut down");
  jest.advanceTimersByTime(1);
  expect(pane.painted().endsWith(partial)).toBe(true);
});

for (const cut of [TAKEOVER.indexOf("herdr"), TAKEOVER.indexOf(" down"), 3]) {
  it(`never paints herdr's takeover diagnostic split ${cut} bytes in, its reads far apart`, async () => {
    await using pane = await resizableAttach();
    pane.attach.onData(herdrScreen(80, 24, "pane text", true));
    jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS * 10);
    pane.attach.onData(TAKEOVER.slice(0, cut));
    jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS * 5);
    pane.attach.onData(TAKEOVER.slice(cut));
    jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS * 5);
    pane.attach.onExit(1);
    expect(pane.painted()).not.toContain("herdr");
    expect(pane.painted().endsWith("\x1b[?1049l\x1b[?25h\x1b[0 q")).toBe(true);
  });
}

it("waits one bounded time from the diagnostic's first byte, however many line ends follow it", async () => {
  await using pane = await resizableAttach();
  pane.attach.onData(herdrScreen(80, 24, "pane text", true));
  jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS * 10);
  pane.attach.onData(TAKEOVER);
  jest.advanceTimersByTime(terminalProcess.ATTACH_TAKEOVER_EXIT_MS - 500);
  pane.attach.onData("\r\n");
  jest.advanceTimersByTime(499);
  expect(pane.painted()).not.toContain("terminal attach taken over");
  jest.advanceTimersByTime(1);
  expect(pane.painted().endsWith(TAKEOVER + "\r\n")).toBe(true);
});

it("passes on a pane's own takeover words when no exit follows them", async () => {
  await using pane = await resizableAttach();
  pane.attach.onData(herdrScreen(80, 24, "pane text", true));
  pane.attach.onData(TAKEOVER);
  jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS + terminalProcess.ATTACH_TAKEOVER_EXIT_MS - 1);
  expect(pane.painted()).not.toContain("terminal attach taken over");
  jest.advanceTimersByTime(1);
  expect(pane.painted().endsWith(TAKEOVER)).toBe(true);
});

for (const onCore of [true, false]) {
  it(`isolates ${onCore ? "a core stream from herdr probes, with no PTY" : "herdr attach startup probes and socket env"}`, async () => {
    const previousSocketPath = process.env["HERDR_SOCKET_PATH"];
    serveRuntime(onCore ? HERDR_CORE : null);
    process.env["HERDR_SOCKET_PATH"] = "/fixture/inherited-herdr.sock";
    try {
      await using pane = await resizableAttach();
      const query = "\x1b[c";
      const setup = "\x1b[?1049h";
      pane.attach.onData(query + setup);
      if (onCore) {
        jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
        expect(pane.painted()).toBe(query + setup);
        expect(pane.ready()).toBe(true);
        expect(pane.writes).toEqual([]);
        expect(pane.pty).toBeUndefined();
        expect(pane.core).toMatchObject({ terminal: "term_0", cols: 80, rows: 24 });
      } else {
        expect(pane.painted()).toBe("");
        expect(pane.ready()).toBe(false);
        expect(pane.writes).toEqual(["\x1b[?1;2c"]);
        expect(pane.pty?.env).toEqual({ HERDR_SOCKET_PATH: herdr.herdrSocketPath() });
        expect(pane.pty?.args).toEqual(["terminal", "attach", "term_0"]);
        expect(pane.pty?.leaveAt).toBe(process.platform === "win32" ? undefined : terminalProcess.ATTACH_LEAVE);
        pane.attach.onData("screen");
        expect(pane.painted()).toBe(setup + "screen");
      }
    } finally {
      serveRuntime(null);
      if (previousSocketPath === undefined) delete process.env["HERDR_SOCKET_PATH"];
      else process.env["HERDR_SOCKET_PATH"] = previousSocketPath;
    }
  });
}

it("sends a herdr-core attach's history replay as one frame once hc's paint ends, so a viewer opens it at its newest rows, then output as it comes", async () => {
  serveRuntime(HERDR_CORE);
  try {
    await using pane = await resizableAttach();
    for (const chunk of ["\x1b[3Jhistory 1\r\n", "history 2\r\n", "screen"]) {
      pane.attach.onData(chunk);
      jest.advanceTimersByTime(20);
    }
    expect(pane.ready()).toBe(true);
    expect(pane.sent()).toEqual([]);
    pane.core!.onPaintEnd();
    expect(pane.sent()).toEqual(["\x1b[3Jhistory 1\r\nhistory 2\r\nscreen"]);
    pane.attach.onData("live");
    expect(pane.sent().at(-1)).toBe("live");
  } finally {
    serveRuntime(null);
  }
});

function corePane() {
  mock.restore();
  serveRuntime(HERDR_CORE);
  jest.useFakeTimers();
  const pane = { pane_id: "p", terminal_id: "term_0", workspace_id: "w", tab_id: "t", cwd: "/fixture", focused: false, revision: 0, agent_status: "idle" as const };
  const snapshot = { panes: [pane], layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture" };
  const lookup = spyOn(herdr, "sessionSnapshot").mockResolvedValue(snapshot);
  spyOn(Bun, "which").mockReturnValue("/fixture/hc");
  const hc = new HcConnection(() => { throw new Error("fixture must not open a real transport"); });
  const closed = Promise.withResolvers<void>();
  const close = mock(() => closed.promise);
  const reply = {
    result: { channel: 1, automatic_input: false, resize_notifications: false, terminal: {
      address: "term_0", argv: [], cols: 80, created_ms: 0, cwd: pane.cwd, labels: {}, rows: 24, screen: "", state: "running",
    } },
    channel: { id: 1, automaticInput: false, close, credit() {}, resize() {}, write() {}, writeAutomatic() {}, focus() {}, facts() {} },
  };
  const open = spyOn(hc, "open").mockResolvedValue(reply);
  let opening = Promise.withResolvers<void>();
  spyOn(coreRuntime, "coreConnection").mockImplementation(() => {
    opening.resolve();
    opening = Promise.withResolvers<void>();
    return hc;
  });
  const channel = () => {
    const handlers = open.mock.calls.at(-1)?.[2];
    if (!handlers) throw new Error("no core stream was opened");
    return handlers;
  };
  const viewer = () => {
    const frames: ServerMessage[] = [];
    const exited = Promise.withResolvers<void>();
    return {
      frames, exited: exited.promise,
      data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0, close() {},
      send(raw: string) {
        const frame = JSON.parse(raw) as ServerMessage;
        frames.push(frame);
        if (frame.type === "pty-exit") exited.resolve();
        return Buffer.byteLength(raw);
      },
    };
  };
  const client = viewer();
  const clients = new Set([client]);
  const inputReady = mock((_pane: string) => {});
  const registry = createTerminalRegistry({
    options: {}, clients, stopped: () => false, terminalAttach: async () => true,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 5_000,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady, end() {},
  });
  const join = (member = client, compress?: "zstd") => {
    clients.add(member);
    return registry.terminalFrames.attach(member, { type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true, flow_control: "ack", ...(compress ? { compress } : {}) });
  };
  return {
    client, registry, viewer, join, close, open, channel, reply, inputReady,
    data: (text: string | Uint8Array) => channel().onData(typeof text === "string" ? Buffer.from(text) : text),
    async replace(previous = channel()) {
      const opened = opening.promise;
      previous.onClose({ exit_code: 0 });
      await opened;
    },
    removePane(previous = channel(), reason: Record<string, unknown> = { exit_code: 0 }) {
      lookup.mockResolvedValue({ ...snapshot, panes: [] });
      previous.onClose(reason);
    },
    [Symbol.dispose]() {
      registry.closeAttachments();
      registry.conversations.stop();
      closed.resolve();
      jest.useRealTimers();
      serveRuntime(null);
    },
  };
}

const coreOutput = (frames: readonly ServerMessage[]) => frames.filter((frame) => frame.type === "pty-data");

async function cutCoreScreen(pane: ReturnType<typeof corePane>) {
  await pane.join();
  const primary = pane.channel();
  pane.data("\x1b[?1049h\x1b[24;1HMODEL 59% remaining\x1b[?9001l");
  pane.data("\x1b[2;1Hx".repeat(20_000));
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  return primary;
}

const nativeId = "01a278a1-c871-7bd3-a2a7-56de00127cc1";
const nativeReport = `\x1b]7577;pid=456:time=1700000000:argv=${["/bin/codex", "resume", nativeId].map(word => Buffer.from(word).toString("base64")).join(",")}:mac=${"a".repeat(64)}\x1b\\`;

it("observes only live hc reports across a split first paint, leaving the terminal stream intact", async () => {
  using pane = corePane();
  await pane.join();
  const read = () => codexResumeHint("p", "term_0");
  pane.data(nativeReport + "\x1b[?90");
  expect(read()).toBeNull();
  pane.data("01l" + nativeReport.slice(0, 21));
  expect(read()).toBeNull();
  pane.data(nativeReport.slice(21));
  expect(read()).toEqual({ pid: 456, time: 1700000000, threadId: nativeId });
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  expect(coreOutput(pane.client.frames).map(frame => frame.data).join("")).toContain(nativeReport + "\x1b[?9001l" + nativeReport);
  const previous = pane.channel();
  await pane.replace();
  expect(read()).toBeNull();
  previous.onData(Buffer.from(nativeReport));
  expect(read()).toBeNull();
  pane.data("\x1b[?9001h" + nativeReport);
  expect(read()?.threadId).toBe(nativeId);
  pane.registry.terminalFrames.detach(pane.client, { type: "detach", pane_id: "p" });
  expect(read()).toBeNull();
});

it("a late viewer's private stream cannot supply or cancel the primary's report", async () => {
  using pane = corePane();
  const primary = await cutCoreScreen(pane);
  await pane.join(pane.viewer());
  pane.data("\x1b[?9001l" + nativeReport);
  expect(codexResumeHint("p", "term_0")).toBeNull();
  primary.onData(Buffer.from(nativeReport));
  pane.data("\x1b]7577;clear=1\x07");
  expect(codexResumeHint("p", "term_0")?.threadId).toBe(nativeId);
});

it("ignores OSC 7577 reports from another hc machine", async () => {
  using pane = corePane();
  spyOn(coreRuntime, "hcMachine").mockReturnValue({ id: "other", name: "vps" });
  await pane.join();
  pane.data("\x1b[?9001l" + nativeReport);
  expect(codexResumeHint("p", "term_0")).toBeNull();
});

it("a late hc viewer sees the whole screen before new output, without replaying a cut tail or resizing the owner", async () => {
  using pane = corePane();
  const primary = await cutCoreScreen(pane);
  const late = pane.viewer();
  pane.inputReady.mockClear();
  await pane.join(late);
  expect(pane.open.mock.calls.at(-1)?.[1]).toMatchObject({ terminal: "term_0", observe: true });
  const view = pane.channel();
  expect(view).not.toBe(primary);
  expect(coreOutput(late.frames)).toHaveLength(0);
  expect(late.frames.some(f => f.type === "input-ready")).toBe(false);
  expect(pane.registry.sight(late, "p").facts().ready).toBe(false);
  expect(pane.inputReady).not.toHaveBeenCalled();
  expect(pane.registry.sight(pane.client, "p").facts().ready).toBe(true);
  primary.onData(Buffer.from("old stream only"));
  view.onData(Buffer.from("\x1b[?1049h\x1b[24;1HMODEL 59% remaining\x1b[?90"));
  view.onData(Buffer.from("01l"));
  primary.onData(Buffer.from("\x1b[24;7H60"));
  view.onData(Buffer.from("\x1b[24;7H60"));
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  const fresh = coreOutput(late.frames);
  expect(fresh.filter(f => !f.data.includes("\x1b]10;?")).map(frame => frame.data).join("")).toBe(coreAttach.CLEAR_HISTORY + "\x1b[?1049h\x1b[24;1HMODEL 59% remaining\x1b[?9001l\x1b[24;7H60");
  expect(fresh[0]).toMatchObject({ replay: true, writes: REPLAYED });
  expect(fresh.at(-1)?.replay).toBeUndefined();
  expect(late.frames.findIndex(f => f.type === "input-ready")).toBeGreaterThan(late.frames.indexOf(fresh[0]!));
  expect(pane.registry.sight(late, "p").facts().ready).toBe(true);
  expect(pane.inputReady).toHaveBeenCalledWith("p");
  const owner = coreOutput(pane.client.frames).map(frame => frame.data).join("");
  expect(owner.split("MODEL")).toHaveLength(2);
  expect(owner).toContain("old stream only");
  pane.registry.terminalFrames.detach(late, { type: "detach", pane_id: "p" });
  view.onData(Buffer.from("after detach"));
  expect(coreOutput(late.frames)).toEqual(fresh);
  expect(pane.close).toHaveBeenCalledTimes(1);
});

it("counts a viewer's automatic cursor report for output stamps but excludes it from draft changes", async () => {
  using pane = corePane();
  await pane.join();
  const terminal = pane.registry.sight(pane.client, "p");
  const before = inputLedger.mark("p");
  const draft = inputLedger.inputMark("p");
  terminal.write("\x1b[12;24R", true);
  expect(inputLedger.mark("p")).toBeGreaterThan(before);
  expect(inputLedger.inputMark("p")).toBe(draft);
  terminal.write("\x1b[12;24R", false);
  expect(inputLedger.inputMark("p")).toBeGreaterThan(draft);
});

it("queries the remaining hc viewer on focus without splitting its escape sequence or stamping a write", async () => {
  using pane = corePane();
  await cutCoreScreen(pane);
  const late = pane.viewer();
  await pane.join(late);
  const view = pane.channel();
  view.onData(Buffer.from("snapshot\x1b[?9001l"));
  pane.registry.terminalFrames.detach(pane.client, { type: "detach", pane_id: "p" });
  const first = coreOutput(late.frames).at(-1)!;
  expect(first.data).toContain("\x1b[?1004h");
  expect(first.replay).toBeUndefined();
  const after = late.frames.length;
  view.onData(Buffer.from("\x1b]0;window"));
  pane.registry.sight(late, "p").write("\x1b[I", true);
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS * 2);
  const received = () => coreOutput(late.frames.slice(after));
  expect(received().map(frame => frame.data).join("")).toBe("\x1b]0;window");
  view.onData(Buffer.from(" title\x07"));
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS * 2);
  expect(received().map(frame => frame.data).join("")).toStartWith("\x1b]0;window title\x07\x1b]10;?");
  const query = received().at(-1)!;
  expect(query.data).not.toContain("\x1b[?1004h");
  expect(query.writes).toBeUndefined();
  expect(query.replay).toBeUndefined();
});

it("drains a late viewer independently and orders each resize before its repaint", async () => {
  using pane = corePane();
  await pane.join();
  pane.data("first\x1b[?9001l");
  const primary = pane.channel();
  await pane.registry.terminalFrames.resize(pane.client, { type: "resize", pane_id: "p", cols: 87, rows: 25 });
  const late = pane.viewer();
  const credit = mock((_bytes: number) => {});
  pane.open.mockResolvedValueOnce({ ...pane.reply, channel: { ...pane.reply.channel, credit } });
  await pane.join(late, TERMINAL_ZSTD);
  const view = pane.channel();
  expect(view).not.toBe(primary);
  view.onResize!(87, 25);
  view.onData(Buffer.from("snapshot\x1b[?9001l"));
  view.onData(Buffer.from("before"));
  view.onData(Buffer.from("pending"));
  await pane.registry.terminalFrames.resize(pane.client, { type: "resize", pane_id: "p", cols: 90, rows: 30 });
  expect(pane.client.frames.at(-1)).toMatchObject({ type: "pane-geometry", cols: 90, rows: 30 });
  expect(late.frames.some(f => f.type === "pane-geometry" && f.cols === 90)).toBe(false);
  view.onResize!(90, 30);
  view.onData(Buffer.from("new\x1b[?9001l"));
  const frames = late.frames;
  const resized = frames.findIndex(f => f.type === "pane-geometry" && f.cols === 90);
  expect(frames[resized - 1]).toMatchObject({ type: "pty-data", data: "pending" });
  expect(frames[resized + 1]).toMatchObject({ type: "pty-data", data: "new\x1b[?9001l", replay: true });
  expect(frames.filter(f => f.type === "input-ready")).toHaveLength(1);
  for (let i = 0; i < 8; i++) view.onData(Buffer.alloc(40 * 1024, 65));
  expect(coreOutput(frames).at(-1)?.zstd).toBeDefined();
  const granted = credit.mock.calls.length;
  view.onData(Buffer.from("last"));
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  expect(credit).toHaveBeenCalledTimes(granted);
  primary.onData(Buffer.from("independent"));
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  expect(coreOutput(pane.client.frames).at(-1)?.data).toBe("independent");
  const flow = coreOutput(frames).at(-1)!.flow!;
  pane.registry.terminalFrames["pty-ack"](late, { type: "pty-ack", pane_id: "p", ...flow });
  expect(credit.mock.calls.length).toBeGreaterThan(granted);
});

it("retires a cancelled hc screen even if the channel opens after the same client has joined again", async () => {
  using pane = corePane();
  await cutCoreScreen(pane);
  const late = pane.viewer();
  const deferred = Promise.withResolvers<typeof pane.reply>();
  pane.open.mockReturnValueOnce(deferred.promise);
  await pane.join(late);
  const cancelled = pane.channel();
  pane.registry.terminalFrames.detach(late, { type: "detach", pane_id: "p" });
  await pane.join(late);
  const replacement = pane.channel();
  deferred.resolve(pane.reply);
  await deferred.promise;
  cancelled.onData(Buffer.from("old\x1b[?9001l"));
  cancelled.onClose(null);
  replacement.onData(Buffer.from("replacement\x1b[?9001l"));
  await Promise.resolve();
  expect(pane.close).toHaveBeenCalledTimes(1);
  expect(coreOutput(late.frames).map(frame => frame.data)).toEqual([coreAttach.CLEAR_HISTORY + "replacement\x1b[?9001l", expect.stringContaining("\x1b]10;?")]);
  expect(late.frames.filter(f => f.type === "input-ready")).toHaveLength(1);
});

it("returns an hc viewer to the shared replacement paint on runtime recovery", async () => {
  using pane = corePane();
  const primary = await cutCoreScreen(pane);
  const late = pane.viewer();
  await pane.join(late);
  const view = pane.channel();
  view.onData(Buffer.from("old\x1b[?9001l"));
  view.onData(Buffer.from("last"));
  view.onData(Buffer.from(" words"));
  view.onClose({ reason: "connection_lost" });
  await pane.replace(primary);
  pane.data("recovered\x1b[?9001l");
  expect(late.frames.filter(f => f.type === "error")).toEqual([]);
  expect(coreOutput(late.frames).map(frame => frame.data).join("")).toContain("last words");
  expect(coreOutput(late.frames).at(-1)?.data).toContain("recovered");
  expect(late.frames.filter(f => f.type === "input-ready").map(f => f.ready !== false)).toEqual([true, false, true]);
});

for (const first of ["primary", "observer"]) {
  it(`keeps the last line when the ${first} receives the program's exit first`, async () => {
    using pane = corePane();
    const primary = await cutCoreScreen(pane);
    const late = pane.viewer();
    await pane.join(late);
    const view = pane.channel();
    view.onData(Buffer.from("snapshot\x1b[?9001l"));
    const exit = { reason: "exited", exit_code: 0, signal: null, finished_ms: 1 };
    if (first === "primary") pane.removePane(primary, exit);
    else {
      view.onData(Buffer.from("last line"));
      view.onClose(exit);
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(late.frames.some(f => f.type === "error" || f.type === "pty-exit")).toBe(false);
    if (first === "primary") {
      view.onData(Buffer.from("last line"));
      view.onClose(exit);
    } else pane.removePane(primary, exit);
    await pane.client.exited;
    expect(coreOutput(late.frames).at(-1)?.data).toBe("last line");
    expect(late.frames.at(-1)).toMatchObject({ type: "pty-exit", code: 0 });
    expect(late.frames.some(f => f.type === "error")).toBe(false);
  });
}

it("a stalled observer cannot hold the terminal past its recovery deadline", async () => {
  using pane = corePane();
  const primary = await cutCoreScreen(pane);
  const late = pane.viewer();
  await pane.join(late);
  const view = pane.channel();
  pane.removePane(primary, { reason: "signaled", exit_code: null, finished_ms: 1 });
  view.onData(Buffer.from("last paint\x1b[?9001l"));
  expect(late.frames.some(f => f.type === "input-ready" && f.ready !== false)).toBe(false);
  jest.advanceTimersByTime(5_000);
  expect(late.frames.at(-1)).toMatchObject({ type: "pty-exit" });
  expect(coreOutput(late.frames).at(-1)?.data).toContain("last paint");
});

it("a failed private screen offers retry without exposing the cut tail or ending the existing terminal", async () => {
  using pane = corePane();
  const primary = await cutCoreScreen(pane);
  pane.open.mockRejectedValueOnce(new Error("could not observe"));
  const late = pane.viewer();
  await pane.join(late);
  await Promise.resolve();
  expect(late.frames.some(frame => frame.type === "pty-data" || (frame.type === "input-ready" && frame.ready !== false))).toBe(false);
  expect(late.frames.at(-1)).toMatchObject({ type: "error", code: "terminal_screen_unavailable" });
  expect(late.data.attached.has("p")).toBe(false);
  primary.onData(Buffer.from("still here"));
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  expect(coreOutput(pane.client.frames).at(-1)?.data).toBe("still here");
});

/** Past the first paint: the frames from here on are live output. */
function streaming(pane: ReturnType<typeof corePane>) {
  pane.data("first");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  return () => coreOutput(pane.client.frames);
}
const UNKNOWN = expect.objectContaining({ foreign: true, unknown: true });

// finding 3: hc's first paint holds the terminal's history, written before this server ran
it("stamps the first paint, and a recovering attach's, unknown", async () => {
  using pane = corePane();
  await pane.join();
  pane.registry.sight(pane.client, "p").write("w", false);
  pane.data("history");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  const painted = coreOutput(pane.client.frames);
  expect(painted.length).toBeGreaterThan(0);
  expect(painted.map((frame) => frame.writes)).toEqual(painted.map(() => UNKNOWN));
  const before = painted.length;
  await pane.replace();
  pane.data("history again");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  const recovered = coreOutput(pane.client.frames).slice(before).filter((frame) => frame.replay !== true);
  expect(recovered.length).toBeGreaterThan(0);
  expect(recovered.map((frame) => frame.writes)).toEqual(recovered.map(() => UNKNOWN));
});

/** A core pane past its first paint, ready for input, and the count of `input-ready` its viewer heard. */
async function readyPane(pane: ReturnType<typeof corePane>) {
  await pane.join();
  pane.data("history");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  return () => pane.client.frames.filter((frame) => frame.type === "input-ready" && frame.ready !== false).length;
}

it("ends a pane's typing lease when its attach stops being ready, keeps others' writes out until its permission surely ran out, and grants again only once the new attach is (#7, r3)", async () => {
  using pane = corePane();
  const readies = await readyPane(pane);
  expect(readies()).toBe(1);
  const connection = pane.client.data.connectionId;
  const told: LeaseServerFrame[] = [];
  try {
    typingLeases.request("p", connection, (frame) => told.push(frame));
    const grant = told.at(-1)!;
    expect(grant.type).toBe("lease-grant");
    await pane.replace();
    expect(told.at(-1)).toEqual({ type: "lease-end", pane_id: "p", seq: (grant as { seq: number }).seq, reason: "ended" });
    // the browser may not have heard that yet: its grant still keeps other writers out until it surely ran out
    expect(typingLeases.opens("p", ovisWriter("http"))).toBe(false);
    jest.advanceTimersByTime(LEASE_TTL_MS + LEASE_MARGIN_MS);
    expect(typingLeases.opens("p", ovisWriter("http"))).toBe(true);
    pane.data("history again");
    jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
    expect(readies()).toBe(2);
    typingLeases.request("p", connection, (frame) => told.push(frame));
    expect(told.at(-1)).toMatchObject({ type: "lease-grant" });
    expect((told.at(-1) as { seq: number }).seq).toBeGreaterThan((grant as { seq: number }).seq);
  } finally {
    // the holder's own word ends each grant now: leaving would keep the pane shut on a timer this test's clock owns
    for (const frame of told) if (frame.type === "lease-grant") typingLeases.release("p", connection, frame.seq);
  }
});

it("grants no lease on a pane after a write of unknown outcome until a fresh attach of it is ready (#3)", async () => {
  using pane = corePane();
  const readies = await readyPane(pane);
  const connection = pane.client.data.connectionId;
  const told: string[] = [];
  const grants: number[] = [];
  const tell = (frame: LeaseServerFrame) => { told.push(frame.type); if (frame.type === "lease-grant") grants.push(frame.seq); };
  try {
    (await typingLeases.admit("p", ovisWriter("http"))).unsure();
    typingLeases.request("p", connection, tell);
    expect(told).toEqual(["lease-end"]);
    await pane.replace();
    pane.data("history again");
    jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
    expect(readies()).toBe(2);
    typingLeases.request("p", connection, tell);
    expect(told).toEqual(["lease-end", "lease-grant"]);
  } finally {
    for (const seq of grants) typingLeases.release("p", connection, seq);
    typingLeases.fresh("p");
  }
});

// finding 8: the bridge's own question to the viewer's terminal is no PTY read
it("sends the bridge's own display query unstamped, so it spends no hand-over's mark", async () => {
  using pane = corePane();
  await pane.join();
  const frames = streaming(pane);
  inputLedger.record("p", ovisWriter("http"));
  const before = frames().length;
  pane.registry.sight(pane.client, "p").write("\x1b[I", false);
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS * 2);
  pane.data("echo");
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS * 2);
  const after = frames().slice(before);
  expect(after.map((frame) => [frame.data.includes("\x1b]10;?") ? "query" : frame.data, frame.writes?.foreign, "writes" in frame]))
    .toEqual([["query", undefined, false], ["echo", true, true]]);
});

// a recovering attach asks its display query as the new channel opens, before any paint: alone in the batch the
// first-paint deadline flushes, it is no read, so the viewer's next read still sees the write before it
it("sends a first batch holding only the bridge's display query unstamped, so the viewer's next read still sees a write before it", async () => {
  using pane = corePane();
  await pane.join();
  const frames = streaming(pane);
  const before = frames().length;
  inputLedger.record("p", ovisWriter("http"));
  await pane.replace();
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  pane.data("x");
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS * 2);
  expect(frames().slice(before).map((frame) => [frame.data.includes("\x1b]10;?") ? "query" : frame.data.slice(-1), "writes" in frame, frame.writes?.unknown ?? false]))
    .toEqual([["query", false, false], ["x", true, false]]);
});

// 32 KiB held, then a 16 KiB chunk ending in the paint's end: the 40 KiB frame flushes mid-hold, the rest after the mark
it("stamps every piece of the first paint unknown, also the rest a mid-hold flush left behind", async () => {
  using pane = corePane();
  await pane.join();
  pane.data("h".repeat(16 * 1024));
  pane.data("h".repeat(16 * 1024));
  pane.data("t".repeat(16 * 1024 - coreAttach.PAINT_END.length - 1) + coreAttach.PAINT_END + "l");
  // the join's replay of the retained screen (the bridge's query) is a replay; what follows is the paint, flushed twice
  const frames = coreOutput(pane.client.frames).filter((frame) => frame.replay !== true);
  expect(frames.map((frame) => frame.data).join("")).toEndWith("t".repeat(1024) + coreAttach.PAINT_END + "l");
  expect(frames.length).toBe(2);
  expect(frames.map((frame) => frame.writes)).toEqual(frames.map(() => UNKNOWN));
});

// a page cannot tell a paint's pieces from live output on the same stream by themselves: each piece says it is one
it("marks every piece of the first paint `paint`, and no live output after it", async () => {
  using pane = corePane();
  await pane.join();
  pane.data("h".repeat(16 * 1024));
  pane.data("h".repeat(16 * 1024));
  pane.data("t".repeat(16 * 1024 - coreAttach.PAINT_END.length - 1) + coreAttach.PAINT_END + "l");
  pane.data("live");
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  const frames = coreOutput(pane.client.frames).filter((frame) => frame.replay !== true);
  expect(frames.map((frame) => frame.paint === true)).toEqual([true, true, false]);
  expect(frames.at(-1)!.data).toBe("live");
});

it("stamps each chunk with the ledger's number at its PTY read, also one the batch held past a hand-over, and calls only another's write foreign", async () => {
  using pane = corePane();
  await pane.join();
  pane.data("first");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  const frames = () => coreOutput(pane.client.frames);
  const stamps = (from: number) => frames().slice(from).map((frame) => [frame.data, frame.writes]);
  // "a" goes at once and opens a coalescing spell; "old" is read in it and waits for the spell's end
  pane.data("a");
  pane.data("old");
  const before = frames().length;
  inputLedger.record("p", ovisWriter("http"));
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  pane.data("echo");
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  const [old, echo] = frames().slice(before);
  expect(stamps(before)).toEqual([["old", { through: old!.writes!.through, foreign: true, unknown: true }], ["echo", { through: old!.writes!.through + 1, foreign: true }]]);

  // the viewer's own key in the same gap: output read before it never carries its number, and its own key says nothing
  pane.data("older");
  const own = frames().length;
  pane.registry.sight(pane.client, "p").write("k", false);
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  pane.data("k");
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  expect(stamps(own)).toEqual([["older", { through: echo!.writes!.through, foreign: true, unknown: true }], ["k", { through: echo!.writes!.through + 1, foreign: true, unknown: true }]]);
});

it("keeps a herdr first paint tail held past another viewer's write at its read-time mark so the echo still reads as known foreign", async () => {
  await using pane = await resizableAttach();
  const before = inputLedger.mark("p");
  // herdr's screen ends in \x1b[?25h; guard holds the trailing "h" for ATTACH_HOLD_MS while waiting for a possible "herdr: " refusal
  pane.attach.onData(herdrScreen(80, 24, "ready>", true));
  expect(pane.ready()).toBe(true);
  const d = pane.viewer();
  await pane.registry.terminalFrames.attach(d.client, { type: "attach", pane_id: "p", cols: 80, rows: 24, flow_control: "ack" });
  const mark = coreOutput(d.frames).length;

  expect(pane.registry.sight(pane.client, "p").write("a", false)).toBe(true);
  // The refusal-guard timer flushes the held "h" from the first paint before the echo of "a" arrives.
  jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS);
  pane.attach.onData("<a>");

  const after = coreOutput(d.frames).slice(mark);
  expect(after.map((frame) => [frame.data, frame.paint ?? false, frame.writes])).toEqual([
    ["h", true, { through: before, foreign: true, unknown: true }],
    ["<a>", false, { through: before + 1, foreign: true }],
  ]);
});

it("keeps a herdr-core first paint held in AttachBatch past another viewer's write at its read-time mark so the echo still reads as known foreign", async () => {
  using pane = corePane();
  await pane.join();
  const d = pane.viewer();
  await pane.join(d);
  const before = inputLedger.mark("p");
  // First paint chunk arrives while AttachBatch is still holding until PAINT_END / ATTACH_BATCH_MAX_MS.
  pane.data("ready>");
  const mark = coreOutput(d.frames).length;

  expect(pane.registry.sight(pane.client, "p").write("a", false)).toBe(true);
  // First paint flushes after the write, before the echo of "a" arrives.
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  pane.data("<a>");
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);

  const after = coreOutput(d.frames).slice(mark);
  expect(after.map((frame) => [frame.data.endsWith("ready>") ? "paint" : frame.data, frame.paint ?? false, frame.writes])).toEqual([
    ["paint", true, { through: before, foreign: true, unknown: true }],
    ["<a>", false, { through: before + 1, foreign: true }],
  ]);
});

it("compresses a stream only for a viewer that offered zstd, keeps echo-sized output plain, and counts the payload in its offsets", async () => {
  using pane = corePane();
  await pane.join(pane.client, TERMINAL_ZSTD);
  const plain = pane.viewer();
  await pane.join(plain);
  const other = pane.viewer();
  await pane.join(other, "gzip" as "zstd");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  let seq = "";
  for (let n = 1; n <= 5_000; n++) seq += `${n}\r\n`;
  pane.data(seq);
  pane.data("한글 출력 🚀 ".repeat(300));
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS * 3);
  pane.data("x");

  const zstd = coreOutput(pane.client.frames);
  const app = zstdStream();
  const text = (frames: ReturnType<typeof coreOutput>) => frames.map((frame) => frame.data).join("");
  let offset = 0;
  const decoded = zstd.map((frame) => {
    const bytes = frame.flow!.offset - offset;
    offset = frame.flow!.offset;
    if (frame.zstd === undefined) return frame.data;
    expect(frame.data).toBe("");
    return app(frame.zstd, bytes);
  });
  expect(decoded.join("")).toBe(text(coreOutput(plain.frames)));
  expect(text(coreOutput(plain.frames))).toEndWith(`${seq}${"한글 출력 🚀 ".repeat(300)}x`);
  expect(zstd.filter((frame) => frame.zstd !== undefined).length).toBeGreaterThan(0);
  expect(zstd.at(-1)).toMatchObject({ data: "x" });
  expect(zstd.at(-1)).not.toHaveProperty("zstd");
  expect(zstd.filter((frame) => frame.zstd === undefined).every((frame) => Buffer.byteLength(frame.data) < TERMINAL_ZSTD_MIN_BYTES)).toBe(true);
  for (const viewer of [plain, other]) expect(coreOutput(viewer.frames).some((frame) => "zstd" in frame)).toBe(false);
  expect(zstd.at(-1)?.flow?.offset).toBe(coreOutput(plain.frames).at(-1)?.flow?.offset);
});

it("replays pre-join core bytes only to the joining viewer and delivers post-join bytes live", async () => {
  using pane = corePane();
  await pane.join();
  pane.client.frames.length = 0;
  pane.data("before join");
  const peer = pane.viewer();
  await pane.join(peer);
  pane.data("after join");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);

  const [before, after, ...rest] = coreOutput(peer.frames);
  expect(before).toMatchObject({ replay: true });
  expect(before?.data).toEndWith("before join");
  expect(after?.data).toBe("after join");
  expect(after?.replay).toBeUndefined();
  expect(rest).toEqual([]);
  expect(coreOutput(pane.client.frames).map(({ replay }) => replay)).toEqual([undefined, undefined]);
});

it("delivers held core output before changing the viewer's grid", async () => {
  using pane = corePane();
  await pane.join();
  const peer = pane.viewer();
  await pane.join(peer);
  peer.frames.length = 0;
  pane.data("old grid");
  await pane.registry.terminalFrames.resize(pane.client, { type: "resize", pane_id: "p", cols: 40, rows: 24 });
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);

  expect(peer.frames.map((frame) => frame.type)).toEqual(["pty-data", "pane-geometry"]);
  expect(coreOutput(peer.frames)[0]?.data).toEndWith("old grid");
});

it("publishes replacement core output before input-ready and includes it in a joiner's replay", async () => {
  using pane = corePane();
  await pane.join();
  pane.data("old screen");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  await pane.replace();
  pane.client.frames.length = 0;
  pane.data("replacement screen");
  const peer = pane.viewer();
  await pane.join(peer);

  expect(pane.client.frames.map((frame) => frame.type)).toEqual(["pty-data", "input-ready"]);
  expect(coreOutput(peer.frames)[0]).toMatchObject({ replay: true });
  expect(coreOutput(peer.frames)[0]?.data).toEndWith("replacement screen");
});

it("holds hc's first paint through pauses until its 9001 mark, though a frame splits the mark, then passes output on as it comes", async () => {
  using pane = corePane();
  await pane.join();
  jest.advanceTimersByTime(20);
  pane.data("\x18history one\r\n");
  jest.advanceTimersByTime(20);
  pane.data("history two\r\nscreen\x1b[0m\x1b[?90");
  jest.advanceTimersByTime(20);
  const historyFrames = () => coreOutput(pane.client.frames).filter(({ data }) => data.includes("history") || data.includes("screen"));
  expect(historyFrames()).toEqual([]);
  pane.data("01lprompt");
  expect(historyFrames().map(({ data }) => data.slice(data.indexOf("\x18")))).toEqual(["\x18history one\r\nhistory two\r\nscreen\x1b[0m\x1b[?9001lprompt"]);
  pane.data("live");
  expect(coreOutput(pane.client.frames).at(-1)?.data).toBe("live");
});

it("gathers a burst of live core output into a few frames, every byte once and in order, and sends a chunk after a quiet spell at once", async () => {
  using pane = corePane();
  await pane.join();
  pane.data("screen");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  pane.client.frames.length = 0;

  const lines = Array.from({ length: 2000 }, (_, at) => `${at}\r\n`);
  for (const line of lines) pane.data(line);
  expect(coreOutput(pane.client.frames).map(({ data }) => data)).toEqual(["0\r\n"]);
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  expect(coreOutput(pane.client.frames).map(({ data }) => data)).toEqual(["0\r\n", lines.slice(1).join("")]);

  const chunk = "x".repeat(1000);
  for (let at = 0; at < 100; at++) pane.data(chunk);
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  const burst = coreOutput(pane.client.frames).slice(2).map(({ data }) => data);
  expect(burst.join("")).toBe(chunk.repeat(100));
  expect(burst.length).toBeLessThanOrEqual(4);
  expect(Math.max(...burst.map((data) => Buffer.byteLength(data)))).toBeLessThanOrEqual(40 * 1024);

  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
  pane.data("typed");
  expect(coreOutput(pane.client.frames).at(-1)?.data).toBe("typed");
  pane.data(" echo");
  expect(coreOutput(pane.client.frames).at(-1)?.data).toBe("typed");
  jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS - 1);
  expect(coreOutput(pane.client.frames).at(-1)?.data).toBe("typed");
  jest.advanceTimersByTime(1);
  expect(coreOutput(pane.client.frames).at(-1)?.data).toBe(" echo");
});

it("passes gathered core output on before a newcomer's replay and before the pane ends", async () => {
  using pane = corePane();
  await pane.join();
  pane.data("screen");
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  pane.data("first");
  pane.data(" gathered");
  const peer = pane.viewer();
  await pane.join(peer);
  expect(coreOutput(pane.client.frames).slice(-2).map(({ data }) => data)).toEqual(["first", " gathered"]);
  expect(coreOutput(peer.frames).map(({ replay }) => replay)).toEqual([true]);
  expect(coreOutput(peer.frames)[0]?.data).toEndWith("first gathered");

  pane.data("last");
  pane.data(" words");
  pane.removePane();
  await pane.client.exited;
  expect(pane.client.frames.filter((frame) => frame.type === "pty-data" || frame.type === "pty-exit").slice(-2))
    .toMatchObject([{ type: "pty-data", data: "last words" }, { type: "pty-exit" }]);
});

it("splits control-heavy core batches below the legacy relay limit without losing a UTF-8 character", async () => {
  using pane = corePane();
  await pane.join();
  // Leave one byte after hc's clear so the next character straddles the 40 KiB split.
  const beforeEmoji = 40 * 1024 - Buffer.byteLength(coreAttach.CLEAR_HISTORY) - 1;
  const history = Buffer.from("\x1b".repeat(beforeEmoji) + "🍏" + "\0".repeat(OUTPUT_HIGH_BYTES));
  for (let at = 0; at < history.length; at += 16 * 1024) pane.data(history.subarray(at, at + 16 * 1024));
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  const frames = coreOutput(pane.client.frames);

  expect(Math.max(...frames.map((frame) => Buffer.byteLength(JSON.stringify(frame))))).toBeLessThan(LIMITS_V1.max_ws_message_bytes);
  expect(Math.max(...frames.map(({ data }) => Buffer.byteLength(data)))).toBeLessThanOrEqual(40 * 1024);
  expect(frames.map(({ data }) => data).join("")).toEndWith(history.toString());
});

it("lets a healthy shared viewer drain an ANSI-heavy core batch before the pause limit", async () => {
  using pane = corePane();
  await pane.join();
  const line = "\x1b[31m" + "text".repeat(2) + "\r\n";
  const history = Buffer.from(line.repeat(Math.ceil(OUTPUT_HIGH_BYTES / line.length)).slice(0, OUTPUT_HIGH_BYTES));
  for (let at = 0; at < history.length; at += 16 * 1024) pane.data(history.subarray(at, at + 16 * 1024));
  jest.advanceTimersByTime(ATTACH_BATCH_MAX_MS);
  const window = new OutputWindow();
  const acks = coreOutput(pane.client.frames).map(({ data }) => ({
    offset: window.write(Buffer.byteLength(data), wireBytes(data)), wire: wireBytes(data),
  }));
  expect(window.check(0)).toBe("pause");
  let crossed = 0;
  let elapsed = 0;
  for (const { offset, wire } of acks) {
    crossed += wire;
    const next = crossingMs(crossed);
    if (next >= OUTPUT_PAUSE_MAX_MS) break;
    jest.advanceTimersByTime(next - elapsed);
    elapsed = next;
    window.acknowledge(window.id, offset);
  }
  jest.advanceTimersByTime(OUTPUT_PAUSE_MAX_MS - elapsed);
  expect(window.check(0)).toBe("flow");
});

for (const action of ["detach", "disconnect"] as const) {
  it(`cancels held core output timers on last-viewer ${action} without waiting for hc`, async () => {
    using pane = corePane();
    await pane.join();
    pane.data("held");
    // 1 held AttachBatch deadline timer + 1 coalesced CoreAttachSession FRAME_CREDIT timer.
    expect(jest.getTimerCount()).toBe(2);

    if (action === "detach") pane.registry.terminalFrames.detach(pane.client, { type: "detach", pane_id: "p" });
    else pane.registry.detachClaimed(pane.client);
    expect(pane.close).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
}

it("passes on a herdr-core attach's first output at its deadline when hc never marks the paint's end", async () => {
  using pane = corePane();
  await pane.join();
  pane.client.frames.length = 0;
  const interval = 10;
  for (let at = 0; at < ATTACH_BATCH_MAX_MS; at += interval) {
    pane.data("line\r\n");
    jest.advanceTimersByTime(Math.min(interval, ATTACH_BATCH_MAX_MS - 1 - at));
  }
  expect(coreOutput(pane.client.frames)).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(coreOutput(pane.client.frames).map(({ data }) => data.slice(data.indexOf("line"))))
    .toEqual(["line\r\n".repeat(Math.ceil(ATTACH_BATCH_MAX_MS / interval))]);
  pane.data("next");
  expect(coreOutput(pane.client.frames).at(-1)?.data).toBe("next");
});

it("passes on a herdr-core attach's held output before pty-exit when the pane is gone", async () => {
  using pane = corePane();
  await pane.join();
  pane.client.frames.length = 0;
  pane.data("last words");
  pane.removePane();
  await pane.client.exited;
  expect(coreOutput(pane.client.frames).map(({ data }) => data.endsWith("last words"))).toEqual([true]);
  expect(pane.client.frames.filter((frame) => frame.type === "pty-data" || frame.type === "pty-exit").map(({ type }) => type))
    .toEqual(["pty-data", "pty-exit"]);
});

it("attaches with herdr's own command where OVIS_RUNTIME names herdr-core but no runtime was started", async () => {
  const previous = process.env["OVIS_RUNTIME"];
  process.env["OVIS_RUNTIME"] = "herdr-core";
  try {
    await using pane = await resizableAttach();
    expect(pane.core).toBeUndefined();
    expect(pane.pty?.args).toEqual(["terminal", "attach", "term_0"]);
  } finally {
    if (previous === undefined) delete process.env["OVIS_RUNTIME"];
    else process.env["OVIS_RUNTIME"] = previous;
  }
});

for (const ordering of ["a resize back to the start size", "a redraw later than the hold", "a screen queued from before a round trip"] as const) {
  it(`keeps a resized attach held until herdr draws the current grid: ${ordering}`, async () => {
    await using pane = await resizableAttach();
    const { attach, ready, painted, resize } = pane;
    await resize(91, 27);
    let current = herdrScreen(91, 27, "current");
    if (ordering === "a screen queued from before a round trip") {
      await resize(80, 24);
      attach.onData(herdrScreen(80, 24, "old", true) + herdrScreen(91, 27, "between").replaceAll("\x1b[1;8H", "\x1b[2;1H"));
      expect(ready()).toBe(false);
      current = herdrScreen(80, 24, "current");
    } else {
      attach.onData(herdrScreen(80, 24, "old", true));
      expect(ready()).toBe(false);
      if (ordering === "a resize back to the start size") {
        await resize(80, 24);
        attach.onData(herdrScreen(91, 27, "between"));
        expect(ready()).toBe(false);
        current = herdrScreen(80, 24, "current");
      } else {
        jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS);
        expect(ready()).toBe(false);
        expect(painted()).toBe("");
      }
    }
    const end = current.indexOf("\x1b[?2026l") + "\x1b[?2026l".length;
    for (let at = 0; at < current.length; at += 5) {
      expect([at, ready()]).toEqual([at, false]);
      attach.onData(current.slice(at, at + 5));
      if (at + 5 >= end) break;
    }
    expect(ready()).toBe(true);
    attach.onData(current.slice(Math.ceil(end / 5) * 5));
    jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS);
    expect(painted().endsWith(current)).toBe(true);
  });
}

it("lets a resized attach go when herdr never draws its current grid", async () => {
  await using pane = await resizableAttach();
  await pane.resize(91, 27);
  pane.attach.onData(herdrScreen(80, 24, "old", true));
  jest.advanceTimersByTime(terminalProcess.ATTACH_RESIZE_REDRAW_MS - 1);
  expect(pane.ready()).toBe(false);
  jest.advanceTimersByTime(1);
  expect(pane.ready()).toBe(true);
});

for (const late of [false, true]) {
  it(`lets a resized attach go before a busy pane's held output is too much for one frame, ${late ? "after" : "in"} the hold (#2289 review)`, async () => {
    await using pane = await resizableAttach();
    await pane.resize(91, 27);
    pane.attach.onData(herdrScreen(80, 24, "old", true));
    if (late) jest.advanceTimersByTime(terminalProcess.ATTACH_HOLD_MS);
    const stale = herdrScreen(80, 24, "busy");
    for (let read = 0; read < 600 && !pane.ready(); read++) pane.attach.onData(stale);
    expect(pane.ready()).toBe(true);
    pane.attach.onData(herdrScreen(91, 27, "current"));
    expect(pane.ended).toEqual([]);
    expect(pane.painted()).toContain("current");
  });
}

it("settles on the redraw when a diff of the top row follows it in the same read (#2289 review)", async () => {
  await using pane = await resizableAttach();
  await pane.resize(91, 27);
  pane.attach.onData(herdrScreen(80, 24, "old", true));
  pane.attach.onData(`${herdrScreen(91, 27, "current")}\x1b[?2026h\x1b[1;1H${"x".repeat(91)}\x1b[?2026l`);
  expect(pane.ready()).toBe(true);
});

it("marks a newcomer recovering after a ready stream ends and clears it when the next attach takes", async () => {
  mock.restore();
  const snapshot = (terminalId: string) => ({
    panes: [{ pane_id: "p", terminal_id: terminalId, workspace_id: "w", tab_id: "t", cwd: "/fixture", focused: false, revision: 0, agent_status: "idle" as const }],
    layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture",
  });
  const lookup = Promise.withResolvers<ReturnType<typeof snapshot>>();
  spyOn(herdr, "sessionSnapshot").mockResolvedValueOnce(snapshot("old")).mockImplementation(() => lookup.promise);
  spyOn(Bun, "which").mockReturnValue("/fixture/herdr");
  const attempts: pty.PtySessionOptions[] = [];
  const restarted = Promise.withResolvers<pty.PtySessionOptions>();
  const RealPtySession = pty.PtySession;
  await mock.module("../pty/session.ts", () => ({
    PtySession: class {
      private readonly exit = Promise.withResolvers<void>();
      readonly exited = this.exit.promise;
      constructor(options: pty.PtySessionOptions) {
        attempts.push(options);
        if (attempts.length === 2) restarted.resolve(options);
      }
      kill() { this.exit.resolve(); }
      pause() {}
      resume() {}
      resize() {}
      winch() {}
      write() { return true; }
    },
  }));
  const record = () => {
    const frames: ServerMessage[] = [];
    const client = {
      data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0, send(raw: string) { frames.push(JSON.parse(raw)); return raw.length; }, close() {},
    };
    return { client, frames };
  };
  const owner = record(), recovering = record(), recovered = record();
  let ready = Promise.withResolvers<void>();
  const registry = createTerminalRegistry({
    options: {}, clients: new Set([owner.client, recovering.client, recovered.client]), stopped: () => false,
    terminalAttach: async () => true, holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 5_000,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() { ready.resolve(); }, end() {},
  });
  const attach = { type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true } as const;
  try {
    await registry.terminalFrames.attach(owner.client, attach);
    const first = attempts[0];
    if (!first) throw new Error("initial PTY was not started");
    first.onData("retained screen");
    await ready.promise;

    first.onExit(0);
    await registry.terminalFrames.attach(recovering.client, attach);
    expect(recovering.frames.filter((frame) => ["output-recovering", "pty-data", "input-ready"].includes(frame.type))).toEqual([
      { type: "output-recovering", pane_id: "p" },
      { type: "pty-data", pane_id: "p", data: "retained screen", replay: true, writes: REPLAYED },
    ]);

    ready = Promise.withResolvers<void>();
    lookup.resolve(snapshot("new"));
    const next = await restarted.promise;
    expect(next.args).toEqual(["terminal", "attach", "new"]);
    next.onData("current screen");
    await ready.promise;
    await registry.terminalFrames.attach(recovered.client, attach);
    expect(recovered.frames.filter((frame) => ["output-recovering", "pty-data", "input-ready"].includes(frame.type))).toEqual([
      { type: "pty-data", pane_id: "p", data: "retained screencurrent screen", replay: true, writes: REPLAYED },
      { type: "input-ready", pane_id: "p" },
    ]);
  } finally {
    registry.closeAttachment("p");
    registry.conversations.stop();
    await mock.module("../pty/session.ts", () => ({ PtySession: RealPtySession }));
  }
});

it("makes the new ID's first attach wait for the old ID's process, also while it is created and across a second move (#1503)", async () => {
  let retiring: Map<string, Promise<void>> | undefined;
  const created = Promise.withResolvers<PaneAttachment>();
  const exited = Promise.withResolvers<void>();
  const killed: string[] = [];
  mock.restore();
  spyOn(terminalProcess, "createSpawnAttachment").mockImplementation(({ attachments, retiringAttachments }) => {
    retiring = retiringAttachments;
    return { spawnAttachment: async (pane: string) => { const made = await created.promise; attachments.set(pane, made); return made; } };
  });
  const frames: ServerMessage[] = [];
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
    getBufferedAmount: () => 0, send: (text: string) => { frames.push(JSON.parse(text)); return text.length; },
    close() {},
  };
  const registry = createTerminalRegistry({
    options: {}, clients: new Set([client]), stopped: () => false, terminalAttach: async () => true,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
  });
  try {
    const attaching = registry.terminalFrames.attach(client, { type: "attach", pane_id: "A", cols: 80, rows: 24 });
    registry.paneMoved("A", "B");
    const waitB = retiring?.get("B");
    expect(waitB).toBeDefined();
    created.resolve({
      kind: "pty", ready: true, cols: 80, rows: 24, clients: new Set(), grids: new Map(), stalled: new Map(), replay: new ReplayBuffer(1024),
      process: { exited: exited.promise, pause() {}, resume() {}, resize() {}, winch() {}, kill() { killed.push("A"); }, write() {} } as unknown as Extract<PaneAttachment, { kind: "pty" }>["process"],
    });
    await attaching;
    await Promise.resolve();
    registry.paneMoved("B", "C");
    const waitC = retiring?.get("C");
    expect(waitC).toBeDefined();
    let settled = false;
    void Promise.all([waitB, waitC]).then(() => { settled = true; });
    await created.promise.then(() => undefined);
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    expect(killed).toEqual(["A"]);
    expect(frames).toContainEqual({ type: "pty-exit", pane_id: "A", code: null });
    expect(client.data.attached.has("A")).toBe(false);
    expect(settled).toBe(false);
    exited.resolve();
    await Promise.all([waitB, waitC]);
    expect(retiring?.has("B")).toBe(false);
    expect(retiring?.has("C")).toBe(false);
  } finally { registry.conversations.stop(); }
});

it("does not poll pane.read when a mirrored attach is abandoned before viewers join, and resumes screen delivery after WebSocket reconnect (#5616)", async () => {
  mock.restore();
  jest.useFakeTimers();
  let screen = "mirror-screen-1";
  let reads = 0;
  const snapshotGate = Promise.withResolvers<void>();
  let holdSnapshot = true;
  spyOn(herdr, "sessionSnapshot").mockImplementation(async () => {
    if (holdSnapshot) await snapshotGate.promise;
    return {
      workspaces: [],
      tabs: [],
      panes: [{ pane_id: "m1", workspace_id: "w1", tab_id: "t1", terminal_id: "term-m1", grid: { cols: 80, rows: 24 }, revision: 1 }],
      agents: [],
      layouts: [],
    } as unknown as Awaited<ReturnType<typeof herdr.sessionSnapshot>>;
  });
  spyOn(herdr, "paneRead").mockImplementation(async () => {
    reads++;
    return { pane_id: "m1", workspace_id: "w1", tab_id: "t1", source: "visible", format: "ansi", text: screen, revision: reads, truncated: false };
  });

  const makeClient = () => {
    const frames: ServerMessage[] = [];
    const client = {
      data: connectionData({ deviceId: undefined, readOnly: false }),
      readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0,
      send: (raw: string) => { frames.push(JSON.parse(raw)); return raw.length; },
      close() {},
    };
    return { client, frames };
  };

  const abandoned = makeClient();
  const first = makeClient();
  const reconnected = makeClient();
  const clients = new Set([abandoned.client, first.client, reconnected.client]);
  const registry = createTerminalRegistry({
    options: {}, clients, stopped: () => false, terminalAttach: async () => false,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
  });

  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  try {
    // 1. Client detaches while mirror attachment creation is in flight -> zero pane.read calls.
    const pendingAttach = registry.terminalFrames.attach(abandoned.client, { type: "attach", pane_id: "m1", cols: 80, rows: 24, flow_control: "ack" });
    registry.terminalFrames.detach(abandoned.client, { type: "detach", pane_id: "m1" });
    snapshotGate.resolve();
    await pendingAttach;
    jest.advanceTimersByTime(500);
    await flush();
    expect(reads).toBe(0);

    // 2. First viewer attaches -> receives initial mirrored screen.
    holdSnapshot = false;
    await registry.terminalFrames.attach(first.client, { type: "attach", pane_id: "m1", cols: 80, rows: 24, flow_control: "ack" });
    await flush();
    expect(first.frames.some((frame) => frame.type === "pty-data" && frame.data.includes("mirror-screen-1"))).toBe(true);

    // 3. Backpressure pauses mirror polling completely.
    first.client.data.output.get("m1")!.write(OUTPUT_HIGH_BYTES);
    registry.reconcileOutput("m1");
    await flush();
    const readsWhilePaused = reads;
    screen = "mirror-screen-2";
    jest.advanceTimersByTime(1_000);
    await flush();
    expect(reads).toBe(readsWhilePaused);

    // 4. First viewer disconnects and a reconnected WebSocket client attaches -> delivery resumes immediately.
    registry.detachClaimed(first.client);
    registry.dropClaims(first.client);
    await registry.terminalFrames.attach(reconnected.client, { type: "attach", pane_id: "m1", cols: 80, rows: 24, flow_control: "ack" });
    await flush();
    expect(reconnected.frames.some((frame) => frame.type === "pty-data" && frame.data.includes("mirror-screen-2"))).toBe(true);
    expect(reads).toBeGreaterThan(readsWhilePaused);
  } finally {
    snapshotGate.resolve();
    registry.closeAttachments();
    registry.conversations.stop();
    jest.useRealTimers();
  }
});

it("keeps an unscreened mirror viewer's first live frame at its read-time mark so a concurrent write's echo still reads as known foreign", async () => {
  mock.restore();
  jest.useFakeTimers();
  const paneId = "m-unscreened";
  let reads = 0;
  const firstRead = Promise.withResolvers<void>();
  spyOn(herdr, "sessionSnapshot").mockImplementation(async () => ({
    workspaces: [],
    tabs: [],
    panes: [{ pane_id: paneId, workspace_id: "w1", tab_id: "t1", terminal_id: "term-m-unscreened", grid: { cols: 80, rows: 24 }, revision: 1 }],
    agents: [],
    layouts: [],
  }) as unknown as Awaited<ReturnType<typeof herdr.sessionSnapshot>>);
  spyOn(herdr, "paneRead").mockImplementation(async () => {
    const step = ++reads;
    if (step === 1) {
      await firstRead.promise;
      return { pane_id: paneId, workspace_id: "w1", tab_id: "t1", source: "visible", format: "ansi", text: "mirror-before", revision: step, truncated: false };
    }
    return { pane_id: paneId, workspace_id: "w1", tab_id: "t1", source: "visible", format: "ansi", text: "mirror-after-<a>", revision: step, truncated: false };
  });

  const makeClient = () => {
    const frames: ServerMessage[] = [];
    const client = {
      data: connectionData({ deviceId: undefined, readOnly: false }),
      readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0,
      send: (raw: string) => { frames.push(JSON.parse(raw)); return raw.length; },
      close() {},
    };
    return { client, frames };
  };

  const viewer = makeClient();
  const other = makeClient();
  const clients = new Set([viewer.client, other.client]);
  const registry = createTerminalRegistry({
    options: {}, clients, stopped: () => false, terminalAttach: async () => false,
    holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 0,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
  });

  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  try {
    const before = inputLedger.mark(paneId);
    await registry.terminalFrames.attach(viewer.client, { type: "attach", pane_id: paneId, cols: 80, rows: 24, flow_control: "ack" });
    await flush();
    expect(reads).toBe(1);

    // Another viewer writes while the unscreened viewer's first live read is still in flight.
    inputLedger.record(paneId, typingOf(other.client.data.connectionId));
    firstRead.resolve();
    await flush();

    // The next mirror read picks up the echo of that write.
    jest.advanceTimersByTime(MIRROR_ACTIVE_MS);
    await flush();
    expect(reads).toBeGreaterThanOrEqual(2);

    const output = coreOutput(viewer.frames);
    expect(output.map((frame) => [
      frame.data.includes("mirror-before") ? "before" : frame.data.includes("mirror-after-<a>") ? "after" : frame.data,
      frame.replay ?? false,
      frame.writes,
    ])).toEqual([
      ["before", true, { through: before, foreign: true, unknown: true }],
      ["after", false, { through: before + 1, foreign: true }],
    ]);
  } finally {
    firstRead.resolve();
    registry.closeAttachments();
    registry.conversations.stop();
    jest.useRealTimers();
  }
});
