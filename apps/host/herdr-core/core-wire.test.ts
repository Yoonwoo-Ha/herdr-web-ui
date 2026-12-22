import { afterEach, describe, expect, it, jest, setSystemTime, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { HerdrError, herdrRpc, agentGet, paneFarProcesses, paneGet, paneProcessInfo, paneRead, paneSendKeys, paneSendText, sessionSnapshot, subscribeEvents, type EventFrame, paneClose, paneMoveBeside, paneMoveToNewTab, tabClose, tabCreate, tabMove, tabRename, workspaceClose, workspaceCreate, workspaceRename, agentManifests, agentPrompt, agentStart, ping, worktreeCreate, worktreeList, worktreeOpen, worktreeRemove } from "../herdr/client.ts";
import { forwarding, serveWire, wireAt } from "../herdr/wire.ts";
import { AGENT_INPUT_DRAFT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { claudeInputDraft, viewportShowsLive } from "../agents/claude/claude-input.ts";
import { type AdapterOptions, coreWire, type SeenObserver, sessionLabeler, startCoreWire } from "./core-wire.ts";
import { SeenMarker } from "../../../packages/hc/seen-label.ts";
import { AUTOMATIC_INPUT_FEATURE, encodeFrame, FRAME_AUTOMATIC_INPUT, FRAME_CLOSE, FRAME_DATA, HcConnection, HcError, type HcTransport, makeFrameReader } from "../../../packages/hc/connection.ts";
import { MachineScopedConnection } from "./machine-scope.ts";
import { adapterAddress } from "./pipe.ts";
import { parseCheckouts } from "../../../packages/hc/worktrees.ts";
import { readCore, SERVER_STATUS_TTL_MS } from "../../../packages/hc/layout-ops.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { ProcessRow } from "../platform/windows-processes.ts";
import { type HcTerminal, LAYOUT_DOC } from "../../../packages/hc/snapshot.ts";
import { sidebarAgents } from "../../../packages/protocol/agent-roster.ts";
import { SUPPORTED_AGENT_KINDS } from "../../../packages/protocol/supported-agents.ts";
import { hermesLauncherArgv } from "../fixtures/hermes-installed-launcher.ts";
import { opencodeRootSessions, opencodeSessionOnScreen, opencodeSessionsTitled } from "../agents/opencode/opencode.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { OPENCODE_LAST_SEEN_SOURCE } from "../../../packages/protocol/opencode-session.ts";
import { DRAFT_HOLD_MS, paintedScreen } from "./core-wire-parts.ts";
import { handlePromptRequest } from "../panes/prompt.ts";
import { inputLedger, ovisWriter, typingOf, inputController } from "../terminal/input-ledger.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import type { LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";
import { testGitEnv } from "../../../scripts/test-git.ts";
import { connectionData, type Client } from "../core/connections.ts";
import { createPendingDelivery, FIRST_MESSAGE_OWNER } from "../core/pending.ts";
import { omoPanes } from "../agents/omo/omo.ts";
import { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";
import { CODEX_STARTUP_TRUST } from "../fixtures/codex-startup-trust.ts";
import { waitingCard } from "../panes/prompt-read.ts";

type Handler = (params: Record<string, unknown>) => unknown;

class FakeCore implements HcTransport {
  readonly readable: ReadableStream<Uint8Array>;
  readonly exited: Promise<unknown>;
  readonly typed: { channel: number; text: string }[] = [];
  readonly automatic: { channel: number; text: string }[] = [];
  readonly closed: number[] = [];
  readonly calls: { id?: number | undefined; method: string; params: Record<string, unknown> }[] = [];
  replyTail: Uint8Array = new Uint8Array(0);
  killed = false;
  /** false: a viewer's CLOSE is left unanswered, as hc gone silent */
  answerClose = true;
  /** told when typed bytes arrive on a stream channel */
  onTyped?: () => void;
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private endExited!: () => void;
  private plain = true;
  private nextChannel = 1;
  private readonly frames = makeFrameReader((frame) => this.onFrame(frame.channel, frame.kind, frame.payload), () => {});

  constructor(readonly handlers: Record<string, Handler>, readonly answerHello = true) {
    this.readable = new ReadableStream({ start: (controller) => { this.controller = controller; } });
    const { promise, resolve } = Promise.withResolvers<unknown>();
    this.exited = promise;
    this.endExited = () => resolve(null);
  }

  write(bytes: Uint8Array): void {
    if (this.plain) {
      this.plain = false;
      if (!this.answerHello) return;
      this.controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ id: 0, jsonrpc: "2.0", result: { generation: 1, framed: true, version: "0.1.23", core: { id: "c1", name: "lab" }, methods: Object.keys(this.handlers), features: [], ...this.handlers["hello"]?.({}) as object | undefined } })}\n`));
      return;
    }
    this.frames(bytes);
  }

  kill(): void {
    this.killed = true;
    try { this.controller.close(); } catch { }
    this.endExited();
  }

  /** A notification on a stream channel, as hc sends events. */
  notify(channel: number, method: string, params: Record<string, unknown>): void {
    this.data(channel, `${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  data(channel: number, text: string): void {
    this.controller.enqueue(encodeFrame(channel, FRAME_DATA, text));
  }

  closeChannel(channel: number): void {
    this.controller.enqueue(encodeFrame(channel, FRAME_CLOSE, new Uint8Array(0)));
  }

  channel(): number {
    return this.nextChannel++;
  }

  private onFrame(channel: number, kind: number, payload: Uint8Array): void {
    if (channel !== 0) {
      if (kind === FRAME_DATA) { this.typed.push({ channel, text: new TextDecoder().decode(payload) }); this.onTyped?.(); }
      if (kind === FRAME_AUTOMATIC_INPUT) this.automatic.push({ channel, text: new TextDecoder().decode(payload) });
      if (kind === FRAME_CLOSE) {
        this.closed.push(channel);
        // hc answers a viewer's CLOSE with its own
        if (this.answerClose) this.controller.enqueue(encodeFrame(channel, FRAME_CLOSE, new Uint8Array(0)));
      }
      return;
    }
    const message = JSON.parse(new TextDecoder().decode(payload)) as { id?: number; method: string; params: Record<string, unknown> };
    this.calls.push({ id: message.id, method: message.method, params: message.params });
    // a notification ($/cancelRequest) is never answered
    if (message.id === undefined) return;
    const handler = this.handlers[message.method];
    const failed = (error: unknown) => ({ error: { code: -32000, message: String(error), data: { kind: (error as { kind?: string }).kind ?? "not_found" } } });
    const answer = (reply: object) => {
      this.controller.enqueue(Buffer.concat([encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: "2.0", id: message.id, ...reply })), this.replyTail]));
      this.replyTail = new Uint8Array(0);
    };
    if (!handler) { answer({ error: { code: -32601, message: `no ${message.method}`, data: { kind: "unknown_method" } } }); return; }
    let result: unknown;
    try { result = handler(message.params); } catch (error) { answer(failed(error)); return; }
    // a handler's promise is answered when it settles, as hc answers a send it held
    if (result instanceof Promise) void result.then((value: unknown) => answer({ result: value }), (error: unknown) => answer(failed(error)));
    else answer({ result });
  }
}

function terminal(address: string, extra: Partial<HcTerminal> = {}): HcTerminal {
  return { address, cols: 100, rows: 30, cwd: "/home/u", state: "live", ...extra };
}

const LAYOUT = { spaces: [{ id: "s1", name: "api", tabs: [{ id: "s1t1", name: "", root: { type: "row", id: "r", children: [{ type: "block", id: "b1", content: { terminal: "t1" } }] } }] }] };

let cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

const EMPTY_LIST = { terminals: [], hidden_finished: 0, machines: [] };

for (const method of ["call", "open"] as const) {
  it(`times out ${method} while hc never answers hello and reconnects on the next call`, async () => {
    const cores: FakeCore[] = [];
    const hc = new HcConnection(() => {
      const core = new FakeCore({ "terminal.list": () => EMPTY_LIST }, cores.length > 0);
      cores.push(core);
      return core;
    });
    jest.useFakeTimers();
    try {
      const pending = method === "call" ? hc.call("terminal.list", {}, 50)
        : hc.open("events.subscribe", {}, { onData() {}, onClose() {} }, 50);
      const failure = pending.then(() => "resolved", (error: unknown) => error instanceof HcError ? error.kind : "unexpected");
      jest.advanceTimersByTime(50);
      expect(cores[0]?.killed).toBe(true);
      expect(await failure).toBe("timeout");
      expect(await hc.call("terminal.list", {}, 50)).toEqual(EMPTY_LIST);
      expect(cores).toHaveLength(2);
    } finally {
      hc.close();
      jest.useRealTimers();
    }
  });
}
async function setup(terminals: HcTerminal[], extra: Record<string, Handler> = {}, observeSeen?: SeenObserver, machine?: string, pc: Pick<AdapterOptions, "platform" | "processTable" | "terminalEnv" | "opencodeRoots" | "opencodeTitled" | "codexSession"> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-"));
  const socket = join(dir, "herdr.sock");
  const cores: FakeCore[] = [];
  const handlers: Record<string, Handler> = {
    "terminal.list": () => ({ terminals, hidden_finished: 0 }),
    "doc.get": () => ({ value: LAYOUT, version: 1 }),
    "terminal.get": (params) => {
      // as hc: a machine's id in an address names the same terminal as its name, which the record keeps
      const asked = machine === undefined ? params["terminal"] : String(params["terminal"]).replace(`${machine}-id/`, `${machine}/`);
      const found = terminals.find((entry) => entry.address === asked);
      if (!found) throw new Error(`no terminal ${String(params["terminal"])}`);
      return found;
    },
    "terminal.attach": () => ({ channel: cores.at(-1)!.channel(), terminal: terminals[0] }),
    "terminal.keys": () => ({ turn: 0 }),
    "machine.list": () => ({ machines: machine === undefined ? [] : [{ name: machine, id: `${machine}-id`, host: machine, state: "connected", target: machine, version: "0.1.23" }] }),
    ...extra,
  };
  const spawn = () => {
    const core = new FakeCore(handlers);
    cores.push(core);
    return core;
  };
  const hc = machine === undefined ? new HcConnection(spawn) : new MachineScopedConnection(spawn, machine, `${machine}-id`);
  const opencodeStore = [..."first second third short".split(" ").map((title) => [`ses_${title}`, title]), ["ses_twinA", "twin"], ["ses_twinB", "twin"]];
  const opencodeTitled = (title: string) => opencodeStore.flatMap(([id, named]) => `OC | ${named}` === title ? [id!] : []);
  const adapter = startCoreWire(hc, socket, observeSeen, { otherMachine: machine !== undefined, opencodeTitled, ...pc });
  cleanups.push(async () => { await adapter.stop(); hc.close(); rmSync(dir, { recursive: true, force: true }); });
  return { socket, cores, hc };
}

const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error instanceof HerdrError ? error.code : String(error));

async function recordEvents(socket: string, events: Parameters<typeof subscribeEvents>[0]) {
  const frames: EventFrame[] = [];
  const started = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  const subscription = subscribeEvents(events, {
    onEvent: frame => frames.push(frame),
    onStarted: () => started.resolve(),
    onClose: () => ended.resolve(),
  }, socket);
  cleanups.push(() => subscription.close());
  await started.promise;
  return { frames, ended };
}

async function eventFeed(terminals: HcTerminal[], events: Parameters<typeof subscribeEvents>[0], initial: HcTerminal[] = [], machine?: string) {
  let channel = 0;
  const { socket, cores } = await setup(terminals, {
    "events.subscribe": () => {
      channel = cores.at(-1)!.channel();
      return { channel, seq: 1, terminals: initial };
    },
  }, undefined, machine);
  const recorded = await recordEvents(socket, events);
  return { ...recorded, channel, core: machine ? cores.at(-1)! : cores[0]! };
}

async function nextLayout(socket: string) {
  const started = Promise.withResolvers<void>();
  const updated = Promise.withResolvers<void>();
  const subscription = subscribeEvents([{ type: "layout.updated" }], {
    onEvent: frame => { if (frame.event === "layout.updated") updated.resolve(); },
    onStarted: () => started.resolve(), onClose() {},
  }, socket);
  cleanups.push(() => subscription.close());
  await started.promise;
  return updated;
}

describe("herdr-core adapter", () => {
  it("opens no hc stream for a subscription its wire stopped while hc was saying hello", async () => {
    const { cores, hc } = await setup([terminal("t1")]);
    const dir = mkdtempSync(join(tmpdir(), "ovis-wire-hello-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const core = startCoreWire(hc, join(dir, "herdr.sock"));
    core.wire.subscribe([{ type: "pane.agent_status_changed", pane_id: "t1" }], { onEvent: () => {} });
    void core.stop();
    await hc.hello();
    // a call after the hello goes out after anything the stopped subscription could still have sent
    await hc.call("terminal.list", {});
    expect(cores.flatMap((each) => each.calls.map((call) => call.method))).not.toContain("events.subscribe");
  });

  it("ends every open subscription when it stops, a focus-only one with no hc stream too, telling each subscriber once", async () => {
    const { hc } = await setup([terminal("t1")]);
    const dir = mkdtempSync(join(tmpdir(), "ovis-wire-stop-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const core = startCoreWire(hc, join(dir, "herdr.sock"));
    let closes = 0;
    const started = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const focus = subscribeEvents([{ type: "pane.focused" }], { onStarted: () => started.resolve(), onEvent: () => {}, onClose: () => { closes++; closed.resolve(); } }, core.address);
    cleanups.push(() => focus.close());
    await started.promise;
    await core.stop();
    await closed.promise;
    expect(closes).toBe(1);
  });

  it("refreshes the host logout warning from server.status after its 30s cache TTL instead of keeping the hello result", async () => {
    let safe: boolean | null = false;
    let failed = false;
    let statusCalls = 0;
    let now = Date.now();
    setSystemTime(new Date(now));
    cleanups.push(() => { setSystemTime(); });
    const advance = (ms: number) => { now += ms; setSystemTime(new Date(now)); };
    const { socket } = await setup([terminal("t1")], {
      hello: () => ({ version: "0.1.23", keeps_running_after_logout: false, logout_linger_user: "old-user" }),
      "server.status": () => {
        statusCalls++;
        if (failed) throw Object.assign(new Error("status timed out"), { kind: "timeout" });
        return { keeps_running_after_logout: safe, logout_linger_user: "current-user" };
      },
    });
    expect(await sessionSnapshot(socket)).toMatchObject({ logout_warning: { linger_user: "current-user" } });
    expect(statusCalls).toBe(1);
    // Within TTL: cached result is reused without calling server.status again.
    expect(await sessionSnapshot(socket)).toMatchObject({ logout_warning: { linger_user: "current-user" } });
    expect(statusCalls).toBe(1);
    // Past TTL with server.status failing: keeps last known warning and retries on next read.
    advance(SERVER_STATUS_TTL_MS);
    failed = true;
    expect(await sessionSnapshot(socket)).toMatchObject({ logout_warning: { linger_user: "current-user" } });
    expect(statusCalls).toBe(2);
    failed = false;
    safe = true;
    expect(await sessionSnapshot(socket)).not.toHaveProperty("logout_warning");
    expect(statusCalls).toBe(3);
    advance(SERVER_STATUS_TTL_MS);
    safe = null;
    expect(await sessionSnapshot(socket)).not.toHaveProperty("logout_warning");
    expect(statusCalls).toBe(4);
    advance(SERVER_STATUS_TTL_MS);
    failed = true;
    expect(await sessionSnapshot(socket)).not.toHaveProperty("logout_warning");
    expect(statusCalls).toBe(5);
  });
  it("keeps the line when the core says nothing for a while during a read with the logout probe", async () => {
    const held = Promise.withResolvers<void>();
    const later = <T>(value: T) => held.promise.then(() => value);
    const core = new FakeCore({
      hello: () => ({ version: "0.1.23" }),
      "terminal.list": () => later({ terminals: [], hidden_finished: 0 }),
      "doc.get": () => later({ value: null, version: 0 }),
      "server.status": () => later({ keeps_running_after_logout: false, logout_linger_user: "u" }),
    });
    const hc = new HcConnection(() => core);
    await hc.hello();
    jest.useFakeTimers();
    try {
      const read = readCore(hc, { host: null });
      // every call goes out synchronously once hello's answer is taken, a few microtasks on
      for (let turn = 0; turn < 20 && !core.calls.some((call) => call.method === "server.status"); turn++) await Promise.resolve();
      expect(core.calls.map((call) => call.method)).toContain("server.status");
      // a core busy for a second and a half answers every call late, as a stalled transport does
      jest.advanceTimersByTime(1500);
      held.resolve();
      expect((await read).shown.logout_warning).toEqual({ linger_user: "u" });
      expect(core.killed).toBe(false);
    } finally {
      jest.useRealTimers();
      hc.close();
    }
  });

  it("refuses a second wire at an address that serves one and leaves the first serving", async () => {
    const { socket, hc } = await setup([terminal("t1")]);
    await sessionSnapshot(socket);
    expect(() => {
      const second = startCoreWire(hc, socket);
      cleanups.push(() => second.stop());
    }).toThrow(/served at .* already/);
    expect((await sessionSnapshot(socket)).panes.map((pane) => pane.pane_id)).toEqual(["t1"]);
  });

  it("says it is herdr-core, so the browser offers only what herdr-core can do", async () => {
    const { socket } = await setup([terminal("t1")]);
    expect(await ping(socket)).toEqual({ version: "0.1.23", protocol: 22, terminal_attach: true, runtime: "herdr-core",
      ...(process.platform === "linux" || process.platform === "darwin" ? { restore_screen: true } : {}), layout: { rename: false, split: false, move: false, arrange: false, worktrees: false } });
  });

  it("offers Ovis's own layout calls only on a core whose Herdr app document was never written", async () => {
    const { socket } = await setup([terminal("t1")], { "doc.get": () => ({ value: null, version: 0 }) });
    expect((await ping(socket)).layout).toEqual({ rename: true, split: false, move: true, arrange: false, worktrees: true });
    // splits, zoom and order need a core that writes documents, as its hello says
    const writes = await setup([terminal("t1")], { "doc.get": () => ({ value: null, version: 0 }), "doc.set": () => ({ version: 1 }) });
    expect((await ping(writes.socket)).layout).toEqual({ rename: true, split: true, move: true, arrange: true, worktrees: true });
  });

  it("answers herdr's session snapshot with the app's spaces over hc's terminals", async () => {
    const { socket } = await setup([terminal("t1", { status: { app: "claude", state: "blocked" } }), terminal("t2")]);
    const snapshot = await sessionSnapshot(socket);
    expect(snapshot.workspaces.map((w) => w.label)).toEqual(["api", "Other terminals"]);
    expect(snapshot.panes.map((p) => [p.pane_id, p.agent, p.agent_status])).toEqual([["t1", "claude", "blocked"], ["t2", null, "unknown"]]);
  });

  it("shows agy's plan review at rest, whose input box takes the reply, and its question and approvals blocked", async () => {
    const agy = (msg: string, kind: string) => ({ app: "antigravity", state: "blocked", kind, msg });
    const { socket } = await setup([
      terminal("t1", { status: agy("Approve plan", "permission"), status_ms: 1000 }),
      terminal("t2", { status: agy("Which name would you like?", "question"), status_ms: 1000 }),
      terminal("t3", { status: agy("Run: rm -rf build", "permission"), status_ms: 1000 }),
      // a question asked in those very words is still a question
      terminal("t4", { status: agy("Approve plan", "question"), status_ms: 1000 }),
    ], { hello: () => ({ version: "0.1.23" }) });
    const snapshot = await sessionSnapshot(socket);
    expect(snapshot.panes.map((p) => [p.pane_id, p.agent_status, p.agent_kind ?? null, p.agent_message ?? null])).toEqual([
      ["t1", "done", null, null],
      ["t2", "blocked", "question", "Which name would you like?"],
      ["t3", "blocked", "permission", "Run: rm -rf build"],
      ["t4", "blocked", "question", "Approve plan"],
    ]);
    expect(snapshot.panes.map((pane) => pane.core_status_time)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("sends a prompt into agy's plan review with force, and into any other blocked program without", async () => {
    const blocked = (app: string, msg: string, kind = "permission") => ({ status: { app, state: "blocked", kind, msg } });
    const { socket, cores } = await setup([terminal("t1", blocked("antigravity", "Approve plan")), terminal("t2", blocked("antigravity", "Run: make")),
      terminal("t3", blocked("codex", "Approve plan")), terminal("t4", blocked("antigravity", "Approve plan", "question"))], { "terminal.send": () => ({ turn: 1 }) });
    for (const target of ["t1", "t2", "t3", "t4"]) await agentPrompt(target, "use option 2", socket);
    expect(cores.flatMap((core) => core.calls).filter((call) => call.method === "terminal.send").map((call) => call.params)).toEqual([
      { terminal: "t1", text: "use option 2", force: true },
      { terminal: "t2", text: "use option 2" },
      { terminal: "t3", text: "use option 2" },
      { terminal: "t4", text: "use option 2" },
    ]);
  });

  // hc 0.1.20+ holds a send while the terminal has a draft typed there, up to a minute; the person cannot send or
  // clear it from Ovis while the message holds the pane, so hc is asked to drop it, and its own answer decides
  for (const [held, outcome] of [["dropped", "input_draft"], ["begun typing", "sent"]] as const) {
    it(`asks hc to drop a prompt it still holds after DRAFT_HOLD_MS, and answers as hc does: ${held}, ${outcome}`, async () => {
      const arrived = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<{ turn: number }>();
      const { socket, cores } = await setup([terminal("t1", { status: { app: "claude", state: "idle" } })], {
        "terminal.send": () => { arrived.resolve(); return answer.promise; },
      });
      jest.useFakeTimers();
      try {
        const prompt = agentPrompt("t1", "hello from chat", socket).then(() => "sent", (error: unknown) => error);
        await arrived.promise;
        const core = cores.find((candidate) => candidate.calls.some((call) => call.method === "terminal.send"))!;
        const send = core.calls.find((call) => call.method === "terminal.send")!;
        const cancels = () => core.calls.filter((call) => call.method === "$/cancelRequest").map((call) => call.params);
        jest.advanceTimersByTime(DRAFT_HOLD_MS - 1);
        expect(cancels()).toEqual([]);
        jest.advanceTimersByTime(1);
        expect(cancels()).toEqual([{ id: send.id }]);
        if (outcome === "sent") answer.resolve({ turn: 1 });
        else answer.reject(Object.assign(new Error("send cancelled before typing"), { kind: "cancelled" }));
        const result = await prompt;
        if (outcome === "sent") expect(result).toBe("sent");
        else expect(result).toMatchObject({ code: "input_draft", message: AGENT_INPUT_DRAFT_MESSAGE, fromReply: true });
      } finally {
        jest.useRealTimers();
      }
    });
  }

  it("tells agy's plan review at rest in its status events as in the snapshot, done on the turn that counts it with nothing new to draw, and its question blocked", async () => {
    let channel = 0;
    const working = { app: "antigravity", state: "working" };
    const { socket, cores } = await setup([terminal("t1"), terminal("t2")], {
      hello: () => ({ version: "0.1.23" }),
      "events.subscribe": () => {
        channel = cores.at(-1)!.channel();
        return { channel, seq: 1, terminals: [terminal("t1", { status: working, turn: 1, labels: { "herdr.seen": "1" } }), terminal("t2", { status: working, turn: 1, labels: { "herdr.seen": "1" } })] };
      },
    });
    const frames: EventFrame[] = [];
    const started = Promise.withResolvers<void>();
    const told = Promise.withResolvers<void>();
    const subscription = subscribeEvents([{ type: "pane.updated" }, { type: "pane.agent_status_changed", pane_id: "t1" }, { type: "pane.agent_status_changed", pane_id: "t2" }], {
      // the reply that starts the next turn is the last event: what came before it is all told by then
      onEvent: (frame) => { frames.push(frame); if (frame.data?.["pane_id"] === "t1" && frame.data["agent_status"] === "working") told.resolve(); },
      onStarted: () => started.resolve(),
    }, socket);
    cleanups.push(() => subscription.close());
    await started.promise;
    const core = cores[0]!;
    const blocked = (kind: string, msg: string) => ({ status: { app: "antigravity", state: "blocked", kind, msg }, status_ms: 1000 });
    core.notify(channel, "event", { seq: 2, type: "status", terminal: "t1", data: blocked("permission", "Approve plan") });
    core.notify(channel, "event", { seq: 3, type: "turn", terminal: "t1", data: { turn: 2, state: "blocked" } });
    core.notify(channel, "event", { seq: 4, type: "labels", terminal: "t1", data: { labels: { "herdr.seen": "2" } } });
    core.notify(channel, "event", { seq: 5, type: "status", terminal: "t2", data: blocked("question", "Approve plan") });
    core.notify(channel, "event", { seq: 6, type: "status", terminal: "t1", data: { status: working } });
    await told.promise;
    const shown = (pane: string, status: string) => ({ event: "pane.agent_status_changed", data: { pane_id: pane, agent_status: status, agent: "agy" } });
    // the plan review's kind and message are not drawn, so neither it nor the reply after it asks for a fresh snapshot
    const updated = (pane: string) => ({ event: "pane.updated", data: { type: "pane_updated", pane_id: pane } });
    const layout = { event: "layout.updated", data: { type: "layout_updated" } };
    expect(frames).toEqual([shown("t1", "done"), shown("t1", "idle"), layout, updated("t2"), shown("t2", "blocked"), shown("t1", "working")]);
  });

  it("types send_text into an attach at the terminal's own grid, and answers once hc took the attach's close", async () => {
    const { socket, cores } = await setup([terminal("t1", { cols: 90, rows: 20 })]);
    await paneSendText("t1", "héllo 한글", socket);
    const core = cores[0]!;
    expect(core.calls.find((call) => call.method === "terminal.attach")?.params).toEqual({ terminal: "t1", cols: 90, rows: 20 });
    expect(core.typed).toEqual([{ channel: 1, text: "héllo 한글" }]);
    expect(core.closed).toEqual([1]);
  });

  it("reads the screen's colors from a watch-only first paint, so Claude's grey suggestion is no draft (#2609)", async () => {
    const rule = "\u2500".repeat(20);
    // as hc 0.1.17 paints a 4-row terminal with history: the history pushed up, a second clear, the
    // screen (Claude's suggestion dim under its own inverse cursor, the cursor row blank), then the
    // win32-input-mode state and the status report
    const paint = `\u0018\u001b[!p\u001b[?2026l\u001b[H\u001b[2Jolder 1\r\nolder 2\u001b[0m\r\n${"\n".repeat(4)}\u001b[H\u001b[2J`
      + `\u001b[?25l\u001b[3g\u001b[9G\u001bH\u001b[H\u001b[0m\u001b[38;2;136;136;136m${rule}\u001b[0m\r\n\u276f\u00a0\u001b[0m\u001b[7md\u001b[0m\u001b[2mo it\u001b[0m\r\n${rule}  \r\n`
      + "\u001b[4;1H\u001b[0m\u001b]2;claude\u001b\\\u001b[?9001l\u001b]7501;state=idle:app=claude-code\u001b\\";
    // hc's text read: each row's trailing spaces trimmed, the blank row dropped, a history line taken in
    const text = `older 2\n${rule}\n\u276f\u00a0do it\n${rule}`;
    const { socket, cores } = await setup([terminal("t1", { rows: 4 })], {
      "terminal.read": () => ({ text, complete: true, how: "screen" }),
      "terminal.attach": () => {
        const core = cores.at(-1)!;
        const channel = core.channel();
        core.replyTail = encodeFrame(channel, FRAME_DATA, paint);
        return { channel, terminal: terminal("t1", { rows: 4 }) };
      },
    });
    const live = (await paneRead({ paneId: "t1", source: "detection", format: "text" }, socket)).text;
    const colors = (await paneRead({ paneId: "t1", source: "visible", format: "ansi" }, socket)).text;
    expect(colors).toBe(`older 2\u001b[0m\n\u001b[0m\u001b[38;2;136;136;136m${rule}\u001b[0m\n\u276f\u00a0\u001b[0m\u001b[7md\u001b[0m\u001b[2mo it\u001b[0m\n${rule}`);
    const core = cores[0]!;
    expect(core.calls.find((call) => call.method === "terminal.attach")?.params).toEqual({ terminal: "t1", cols: 100, rows: 4, history: 4, observe: true });
    expect(core.closed).toEqual([1]);
    // the chat's box check: herdr-core reports no scroll, so the colors count once their text is the live screen's
    expect(viewportShowsLive(null, null, colors, live, live)).toBe(true);
    expect(claudeInputDraft(live, colors)).toBe(false);
  });

  it("reads the colors of a Claude Code a shell started on the alternate screen from that screen alone, never the shell's lines", async () => {
    const rule = "\u2500".repeat(20);
    // as hc 0.1.21 paints it: its reset, the main screen (the shell's modes, tab stops, the line that
    // typed `claude`, its cursor and title), the switch to the alternate screen, its own modes and tab
    // stops, then that screen: a blank row over Claude's box, its suggestion dim under its own inverse
    // cursor, the cursor row blank
    const paint = "\u0018\u001b[!p\u001b[?2026l\u001b[?1049l\u001b[?1047l\u001b[?47l\u001b[H\u001b[2J\u001b[?2004h\u001b[3g\u001b[9G\u001bH\u001b[H"
      + "\u001b[0m~/code \u276f claude\u001b[2;1H\u001b]2;claude\u001b\\\u001b[?1049h\u001b[!p\u001b[?1006h\u001b[?2004h\u001b[3g\u001b[9G\u001bH\u001b[H"
      + `\u001b[0m\r\n\u001b[38;2;136;136;136m${rule}\u001b[0m\r\n\u276f\u00a0\u001b[0m\u001b[7md\u001b[0m\u001b[2mo it\u001b[0m\r\n${rule}  \r\n`
      + "\u001b[5;1H\u001b[0m\u001b]2;claude\u001b\\\u001b[?9001l\u001b]7501;state=idle:app=claude-code\u001b\\";
    // hc's text read of the alternate screen: the blank row at the bottom dropped, nothing taken in at the top
    const text = `\n${rule}\n\u276f\u00a0do it\n${rule}`;
    const { socket, cores } = await setup([terminal("t1", { rows: 5 })], {
      "terminal.read": () => ({ text, complete: true, how: "screen" }),
      "terminal.attach": () => {
        const core = cores.at(-1)!;
        const channel = core.channel();
        core.replyTail = encodeFrame(channel, FRAME_DATA, paint);
        return { channel, terminal: terminal("t1", { rows: 5 }) };
      },
    });
    const live = (await paneRead({ paneId: "t1", source: "detection", format: "text" }, socket)).text;
    const colors = (await paneRead({ paneId: "t1", source: "visible", format: "ansi" }, socket)).text;
    expect(colors).toBe(`\u001b[0m\n\u001b[38;2;136;136;136m${rule}\u001b[0m\n\u276f\u00a0\u001b[0m\u001b[7md\u001b[0m\u001b[2mo it\u001b[0m\n${rule}`);
    expect(viewportShowsLive(null, null, colors, live, live)).toBe(true);
    expect(claudeInputDraft(live, colors)).toBe(false);
  });

  it("leaves out the main screen's history as well, which hc 0.1.21 paints before a full-screen program's screen when the attach asks for history", () => {
    // measured on hc 0.1.21, as a 3-row terminal: its reset, the shell's history pushed up, a second clear,
    // the shell's screen (the line that started the program), its title, the switch, then the alternate screen
    const paint = "\u0018\u001b[!p\u001b[?1049l\u001b[?1047l\u001b[?47l\u001b[H\u001b[2J\u001b[0mline1\r\nline2\u001b[0m\r\n\n\n\n\u001b[H\u001b[2J"
      + "\u001b[3g\u001b[9G\u001bH\u001b[H\u001b[0mline3\r\n$ claude\u001b[3;1H\u001b[0m\u001b]2;shell\u001b\\\u001b[?1049h\u001b[!p\u001b[3g\u001b[9G\u001bH\u001b[H"
      + "\r\n\u001b[0m\u276f\u00a0\u001b[2mdo it\u001b[0m\u001b[3;1H\u001b[0m\u001b]2;claude\u001b\\\u001b[?9001l";
    expect(paintedScreen(paint, 3)).toBe("\n\u001b[0m\u276f\u00a0\u001b[2mdo it\u001b[0m\u001b[0m");
  });

  it("reads no history of a terminal on the alternate screen, which hc would scroll and repaint for every viewer (#3128)", async () => {
    const preamble = "\u0018\u001b[!p\u001b[?2026l\u001b[?1004l\u001b[?1049l\u001b[?1047l\u001b[?47l\u001b[H\u001b[2J";
    // a program a shell started: hc 0.1.21 paints the shell's modes, tab stops and lines first, then switches
    const shell = "\u001b[?2004h\u001b[3g\u001b[9G\u001bH\u001b[H\u001b[0m$ codex\u001b[2;1H";
    // the terminal's own program: hc 0.1.21 paints the main screen it never wrote to first, then switches
    const own = "\u001b[3g\u001b[H\u001b[1;1H\u001b[0m";
    const before = { alternate: "\u001b[?1049h", "after a shell": `${shell}\u001b[?1049h\u001b[!p`, "on its own": `${own}\u001b[?1049h\u001b[!p`, main: "", refused: "" };
    for (const shown of ["alternate", "after a shell", "on its own", "main", "refused"] as const) {
      const full = shown !== "main";
      // as hc 0.1.14 paints with no history: its reset, the alternate screen if the program is on it, the screen
      const paint = `${preamble}${before[shown]}\u001b[H\u001b[0m\u203a Ask Codex\r\n\u001b[?9001l`;
      const { socket, cores } = await setup([terminal("t1", { rows: 4 })], {
        "terminal.read": (params) => ({ text: params["lines"] ? "older\n\u203a Ask Codex" : "\u203a Ask Codex", complete: true, how: params["lines"] ? "history" : "screen" }),
        "terminal.attach": () => {
          // a kept terminal whose program is lost: hc refuses its attach, yet reads its stored screen
          if (shown === "refused") throw Object.assign(new Error("lost"), { kind: "lost" });
          const core = cores.at(-1)!;
          const channel = core.channel();
          core.replyTail = encodeFrame(channel, FRAME_DATA, paint);
          return { channel, terminal: terminal("t1", { rows: 4 }) };
        },
      });
      const read = await paneRead({ paneId: "t1", source: "recent", lines: 400, stripAnsi: true }, socket);
      const core = cores[0]!;
      expect(core.calls.filter((call) => call.method === "terminal.read").map((call) => call.params["lines"])).toEqual([full ? 0 : 400]);
      expect(core.calls.find((call) => call.method === "terminal.attach")?.params).toEqual({ terminal: "t1", cols: 100, rows: 4, history: 0, observe: true });
      expect(read.text).toBe(full ? "\u203a Ask Codex" : "older\n\u203a Ask Codex");
      expect(read.truncated).toBe(full);
    }
  });

  it("reads only the paint hc sends again once another machine's line is back, never the one the drop cut short", async () => {
    const reset = "\u0018\u001b[!p\u001b[?2026l\u001b[?1049l\u001b[?1047l\u001b[?47l\u001b[H\u001b[2J";
    // the line drops in the middle of a full-screen program's paint; hc says so, then attaches again on the same
    // channel and paints afresh (remote/viewers.rs `reattach`), the program back on the main screen meanwhile
    const cut = `${reset}\u001b[3g\u001b[H\u001b[0m$ vim\u001b[2;1H\u001b[?1049h\u001b[!p\u001b[H\u001b[0mSTALE\r\n`;
    const lost = "\u0018\r\n[line to lab lost; reconnecting...]\r\n";
    const again = `${reset}\u001b[H\u001b[0m$ vim\r\n$ \u001b[32mback\u001b[0m\u001b[2;8H\u001b[?9001l`;
    const { socket, cores } = await setup([terminal("t1", { rows: 4 })], {
      "terminal.read": (params) => ({ text: params["lines"] ? "older\n$ vim\n$ back" : "$ vim\n$ back", complete: true, how: params["lines"] ? "history" : "screen" }),
      "terminal.attach": () => {
        const core = cores.at(-1)!;
        const channel = core.channel();
        core.replyTail = Buffer.concat([encodeFrame(channel, FRAME_DATA, cut), encodeFrame(channel, FRAME_DATA, lost + again)]);
        return { channel, terminal: terminal("t1", { rows: 4 }) };
      },
    });
    expect((await paneRead({ paneId: "t1", source: "visible", format: "ansi" }, socket)).text).toBe("\u001b[0m$ vim\n$ \u001b[32mback\u001b[0m");
    const read = await paneRead({ paneId: "t1", source: "recent", lines: 400, stripAnsi: true }, socket);
    expect(cores[0]!.calls.filter((call) => call.method === "terminal.read").map((call) => call.params["lines"])).toEqual([400]);
    expect(read.text).toBe("older\n$ vim\n$ back");
  });

  it("answers a colored read with hc's plain text when the watch-only attach brings no screen", async () => {
    for (const ends of [true, false]) {
      const { socket, cores } = await setup([terminal("t1", { rows: 4 })], {
        "terminal.read": () => ({ text: "\u276f do it", complete: true, how: "screen" }),
        "terminal.attach": () => {
          const core = cores.at(-1)!;
          const channel = core.channel();
          if (ends) core.replyTail = encodeFrame(channel, FRAME_CLOSE, JSON.stringify({ reason: "exited" }));
          return { channel, terminal: terminal("t1", { rows: 4 }) };
        },
      });
      expect((await paneRead({ paneId: "t1", source: "visible", format: "ansi" }, socket)).text).toBe("\u276f do it");
      expect(cores[0]!.closed).toEqual(ends ? [] : [1]);
    }
  });

  it("keeps a trailing space drawn in a color, as OpenCode draws the space Tab typed after a skill", () => {
    const paint = "\u001b[H\u001b[2J@effect\u001b[38;5;4m \u001b[48;5;0m  \u001b[0m\r\ntyped \u001b[0m\u001b[7m \u001b[0m\r\n\u001b[?9001l";
    expect(paintedScreen(paint, 3)).toBe("@effect\u001b[38;5;4m \u001b[48;5;0m  \u001b[0m\ntyped\u001b[0m\u001b[7m\u001b[0m");
  });

  it("coalesces concurrent visible ANSI pane.read calls before paint capture and evicts before channel close (#5616)", async () => {
    const firstPaint = "\u0018\u001b[!p\u001b[H\u001b[2J\u001b[0mfirst\r\n\u001b[?9001l";
    const secondPaint = "\u0018\u001b[!p\u001b[H\u001b[2J\u001b[0msecond\r\n\u001b[?9001l";
    const attachStarted = Promise.withResolvers<void>();
    const attachGate = Promise.withResolvers<void>();
    let attaches = 0;
    const { socket, cores } = await setup([terminal("t1", { rows: 4 })], {
      "terminal.attach": async () => {
        const core = cores.at(-1)!;
        const attempt = ++attaches;
        if (attempt === 1) {
          // Hold channel 1's close open so we can prove eviction happens on paint capture, before close completes.
          core.answerClose = false;
          attachStarted.resolve();
          await attachGate.promise;
        }
        const channel = core.channel();
        core.replyTail = encodeFrame(channel, FRAME_DATA, attempt === 1 ? firstPaint : secondPaint);
        return { channel, terminal: terminal("t1", { rows: 4 }) };
      },
    });
    const aPromise = paneRead({ paneId: "t1", source: "visible", format: "ansi" }, socket);
    const bPromise = paneRead({ paneId: "t1", source: "visible", format: "ansi" }, socket);
    await attachStarted.promise;
    const core = cores[0]!;
    attachGate.resolve();

    // Wait until channel 1's paint has been captured and channel.close() has been sent to hc.
    const deadline = Date.now() + 2_000;
    while (!core.closed.includes(1)) {
      if (Date.now() >= deadline) throw new Error("Timed out waiting for channel 1 close frame");
      await Bun.sleep(5);
    }

    // Channel 1 is still closing, yet already evicted from coloredReads: a fresh caller opens channel 2.
    core.answerClose = true;
    const cPromise = paneRead({ paneId: "t1", source: "visible", format: "ansi" }, socket);
    const c = await cPromise;
    expect(c.text).toBe("\u001b[0msecond");

    // Now answer channel 1's CLOSE so both original waiters settle cleanly after channel cleanup.
    core.closeChannel(1);
    const [a, b] = await Promise.all([aPromise, bPromise]);
    expect([a.text, b.text]).toEqual(["\u001b[0mfirst", "\u001b[0mfirst"]);
    expect(core.calls.filter((call) => call.method === "terminal.attach")).toHaveLength(2);
  });

  it("types an answer's text and keys as automatic input, which hc holds as no person's draft, and anything else as typed (#5518)", async () => {
    const { socket, cores } = await setup([terminal("t1")], {
      hello: () => ({ features: [AUTOMATIC_INPUT_FEATURE] }),
      "terminal.attach": () => ({ channel: cores.at(-1)!.channel(), terminal: terminal("t1"), automatic_input: true }),
    });
    await paneSendText("t1", "1", socket, undefined, undefined, true);
    await paneSendKeys("t1", ["2", "Enter"], socket, undefined, undefined, true);
    await paneSendText("t1", "half a thought", socket);
    const core = cores[0]!;
    expect(core.automatic.map((write) => write.text)).toEqual(["1", "2\r"]);
    expect(core.typed.map((write) => write.text)).toEqual(["half a thought"]);
  });

  it("presses keys in order: typed runs together, runs of mode-dependent keys through hc's encoder", async () => {
    const { socket, cores } = await setup([terminal("t1")]);
    await paneSendKeys("t1", ["Escape", "ctrl+shift+left", "x", "alt+|", "Enter", "c-c", "alt+x"], socket);
    const core = cores[0]!;
    expect(core.typed.map((write) => write.text)).toEqual(["x\x1b|\r"]);
    expect(core.calls.filter((call) => call.method === "terminal.keys").map((call) => call.params["keys"])).toEqual([
      ["escape", "ctrl+shift+left"],
      ["ctrl+c", "alt+x"],
    ]);
    const order = core.calls.map((call) => call.method).filter((method) => method === "terminal.attach" || method === "terminal.keys");
    expect(order).toEqual(["terminal.keys", "terminal.attach", "terminal.keys"]);
  });

  /** hc's first paint for a program that asked for kitty's keys or none, and the same two in Windows' ConPTY */
  const KITTY = "\u001b[=5;1u\u001b[?9001l", NO_MODE = "\u001b[=0;1u\u001b[?9001l", CONPTY_KITTY = "\u001b[=5;1u\u001b[?9001h", CONPTY = "\u001b[=0;1u\u001b[?9001h";
  /** `t1` with that first paint of an attach; null: none comes. */
  const paintedPane = async (paint: string | null, painted?: (core: FakeCore) => void) => {
    const steps: string[] = [];
    const made = await setup([terminal("t1")], {
      "terminal.attach": () => {
        const core = made.cores.at(-1)!, channel = core.channel();
        if (paint !== null) setTimeout(() => { steps.push("paint"); painted?.(core); core.data(channel, paint); }, 0);
        return { channel, terminal: terminal("t1") };
      },
      "terminal.keys": ({ keys }) => { steps.push(`by name: ${(keys as string[]).join(" ")}`); return { turn: 0 }; },
    });
    // through the ledger, as Ovis types: the sender's check runs before the call, at the write gate and once attached
    const press = (keys: string[], attached: (core: FakeCore) => boolean | Promise<boolean> = () => true) => {
      let checks = 0;
      return paneSendKeys("t1", keys, made.socket, undefined, async () => {
        steps.push("check");
        return ++checks < 3 || attached(made.cores[0]!);
      }, undefined, inputLedger.handOff("t1", ovisWriter("pending")), true);
    };
    const typed = () => made.cores[0]!.typed.map((write) => write.text);
    // hc's answer comes behind whatever it sent before
    const arrived = () => made.hc.call("terminal.list", {});
    return { steps, press, typed, arrived, cores: made.cores };
  };

  it.each([
    ["kitty's mode", KITTY, ["alt+enter"], "\u001b[13;3u"],
    ["no mode", NO_MODE, ["ctrl+q"], "\u0011"],
    ["OpenCode's two keys, in one write", KITTY, ["ctrl+x", "Enter"], "\u001b[120;5u\r"],
    // read there as Ctrl+Q and Ctrl+Enter; a key record loses the Ctrl of the second for a program that reads text
    ["Windows, no mode asked", CONPTY, ["ctrl+q"], "\u0011"],
    ["Windows, kitty's mode asked", CONPTY_KITTY, ["ctrl+enter"], "\u001b[13;5u"],
  ])("types direct keys as the bytes the program reads, after hc's paint said its mode and right after the last check (%s)", async (_, paint, keys, bytes) => {
    const { steps, press, typed } = await paintedPane(paint);
    await press(keys);
    expect(steps).toEqual(["check", "check", "paint", "check"]);
    expect(typed()).toEqual([bytes]);
  });

  it.each([
    ["Ctrl+Enter has no code without a keyboard mode", NO_MODE, ["ctrl+enter"]],
    ["kitty's report of every key as an escape code", "\u001b[=15;1u\u001b[?9001l", ["ctrl+q"]],
    ["modifyOtherKeys alone", "\u001b[=0;1u\u001b[>4;2m\u001b[?9001l", ["ctrl+q"]],
    ["Ctrl+Enter on Windows, no mode asked", CONPTY, ["ctrl+enter"]],
    ["no paint within a second", null, ["ctrl+q"]],
  ])("leaves direct keys without sure bytes to hc, checked there (%s)", async (_, paint, keys) => {
    const { steps, press, typed } = await paintedPane(paint);
    await press(keys);
    expect(steps.slice(-2)).toEqual(["check", `by name: ${keys.join(" ")}`]);
    expect(typed()).toEqual([]);
  });

  it("leaves a direct key to hc only once hc let go of the attach that gave it no bytes", async () => {
    const { steps, press, typed, arrived, cores } = await paintedPane(NO_MODE, (core) => { core.answerClose = false; });
    const pressed = press(["ctrl+enter"]);
    const deadline = Date.now() + 2_000;
    while (!cores[0]?.closed.length) { if (Date.now() > deadline) throw new Error("the attach was not closed"); await Bun.sleep(1); }
    await arrived();
    expect(steps.at(-1)).toBe("paint");
    cores[0]!.answerClose = true;
    cores[0]!.closeChannel(1);
    await pressed;
    expect(steps.slice(-2)).toEqual(["check", "by name: ctrl+enter"]);
    expect(typed()).toEqual([]);
  });

  it("types direct keys in the mode the program has once the last check is done", async () => {
    const { press, typed, arrived } = await paintedPane(KITTY);
    await press(["ctrl+q"], async (core) => { core.data(1, "\u001b[=0;1u"); await arrived(); return true; });
    expect(typed()).toEqual(["\u0011"]);
  });

  it("presses no direct key, by bytes or by name, once the last check refuses it or its stream ended", async () => {
    const refused = await paintedPane(KITTY);
    expect(await failure(refused.press(["ctrl+q"], () => false))).toBe("cancelled");
    expect([refused.steps, refused.typed()]).toEqual([["check", "check", "paint", "check"], []]);
    const ended = await paintedPane(KITTY);
    expect(await failure(ended.press(["ctrl+q"], async (core) => { core.closeChannel(1); await ended.arrived(); return true; }))).not.toBeNull();
    expect([ended.steps, ended.typed()]).toEqual([["check", "check", "paint", "check"], []]);
  });

  it("refuses what only the Herdr app does, and a pane hc does not have, in herdr's codes", async () => {
    const { socket } = await setup([terminal("t1")]);
    expect(await failure(herdrRpc("pane.split", { target_pane_id: "t1", direction: "right" }, socket))).toBe("unsupported");
    expect(await failure(workspaceRename("s1", "x", socket))).toBe("unsupported");
    expect(await failure(tabRename("s1t1", "x", socket))).toBe("unsupported");
    expect(await failure(paneMoveToNewTab("t1", "hc-other", null, socket))).toBe("unsupported");
    expect(await failure(herdrRpc("tab.move", { tab_id: "s1t1", insert_index: 0 }, socket))).toBe("unsupported");
    expect(await failure(paneGet("t9", socket))).toBe("pane_not_found");
    expect(await failure(paneSendText("t9", "x", socket))).toBe("pane_not_found");
  });

  it("tells nothing about another hc machine's terminals and types into none of them (#2768)", async () => {
    let channel = 0;
    const typed: unknown[] = [];
    const { socket, cores } = await setup([terminal("t1"), terminal("vps/t2")], {
      "events.subscribe": () => {
        channel = cores.at(-1)!.channel();
        return { channel, seq: 1, terminals: [terminal("vps/t2", { status: { app: "codex", state: "idle" } })] };
      },
      "terminal.attach": (params) => { typed.push(params["terminal"]); return { channel: cores.at(-1)!.channel(), terminal: terminal("vps/t2") }; },
    });
    expect(await failure(paneSendText("vps/t2", "x", socket))).toBe("pane_not_found");
    expect(typed).toEqual([]);
    const { frames, ended } = await recordEvents(socket, [{ type: "pane.created" }, { type: "layout.updated" }, { type: "pane.agent_status_changed", pane_id: "vps/t2" }]);
    const core = cores.at(-1)!;
    core.notify(channel, "event", { seq: 2, type: "created", terminal: "vps/t3", data: { address: "vps/t3", state: "live", turn: 0, labels: { "herdr.space": "spcRemote" } } });
    core.notify(channel, "event", { seq: 3, type: "status", terminal: "vps/t2", data: { status: { app: "codex", state: "working" } } });
    core.notify(channel, "event", { seq: 4, type: "labels", terminal: "vps/t2", data: { labels: { "herdr.seen": "0" } } });
    core.notify(channel, "event", { seq: 5, type: "finished", terminal: "vps/t2", data: { reason: "exited", exit_code: 0 } });
    // the other machine's own Herdr app document, as hc tells it: its machine, no terminal
    core.notify(channel, "event", { seq: 6, type: "doc", machine: "vps", data: { name: "herdr-app", version: 1 } });
    core.notify(channel, "event", { seq: 7, type: "created", terminal: "t4", data: { address: "t4", state: "live", turn: 0 } });
    core.notify(channel, "missed", { seq: 8, terminals: [] });
    await ended.promise;
    expect(frames).toEqual([{ event: "pane.created", data: { type: "pane_created", pane_id: "t4" } }]);
  });

  it("streams status for the subscribed panes only, a finish as herdr's exit and close (a kill as a close alone), and ends on hc's missed", async () => {
    const { frames, ended, core, channel } = await eventFeed(
      [terminal("t1"), terminal("t2")], [{ type: "pane.created" }, { type: "pane.agent_status_changed", pane_id: "t1" }],
      [],
    );
    core.notify(channel, "event", { seq: 2, type: "status", terminal: "t2", data: { status: { app: "codex", state: "working" } } });
    core.notify(channel, "event", { seq: 3, type: "status", terminal: "t1", data: { status: { app: "claude-code", state: "working" } } });
    core.notify(channel, "event", { seq: 4, type: "status", terminal: "t1", data: { status: { app: "omp", state: "error" } } });
    core.notify(channel, "event", { seq: 5, type: "title", terminal: "t1", data: { title: "spinner" } });
    core.notify(channel, "event", { seq: 6, type: "finished", terminal: "t1", data: { reason: "exited", exit_code: 0 } });
    // a terminal.kill (the Herdr app closing its tab) is herdr's pane.close: closed, never exited
    core.notify(channel, "event", { seq: 7, type: "finished", terminal: "t2", data: { reason: "killed", exit_code: null, signal: 1 } });
    core.notify(channel, "missed", { seq: 9, terminals: [] });
    await ended.promise;
    expect(frames).toEqual([
      // herdr-core's `claude-code` reaches the browser as herdr's `claude`, as in the snapshot
      { event: "pane.agent_status_changed", data: { pane_id: "t1", agent_status: "working", agent: "claude" } },
      { event: "pane.agent_status_changed", data: { pane_id: "t1", agent_status: "unknown", agent: "omp" } },
      { event: "pane.exited", data: { type: "pane_exited", pane_id: "t1" } },
      { event: "pane.closed", data: { type: "pane_closed", pane_id: "t1" } },
      { event: "pane.closed", data: { type: "pane_closed", pane_id: "t2" } },
    ]);
    expect(core.closed).toContain(channel);
  });

  // hc 0.1.17 on old-desktop, 2026-11-08: Letta Code reports nothing, and hc tells each new program in front as a `foreground` event
  it("names an agent that reports nothing from the process in front, in its status and as that process changes", async () => {
    const letta = { pid: 11, name: "node", argv: ["node", "/home/u/npm/node_modules/.bin/letta"] };
    const { frames, ended, core, channel } = await eventFeed(
      [terminal("t1")], [{ type: "pane.updated" }, { type: "pane.agent_status_changed", pane_id: "t1" }],
      [terminal("t1", { argv: ["bash"], foreground: letta })],
    );
    core.notify(channel, "event", { seq: 2, type: "status", terminal: "t1", data: { status: { state: "working" } } });
    core.notify(channel, "event", { seq: 3, type: "foreground", terminal: "t1", data: { ...letta, pid: 12 } });
    core.notify(channel, "event", { seq: 4, type: "foreground", terminal: "t1", data: { pid: 13, name: "bash", argv: ["bash"] } });
    core.notify(channel, "event", { seq: 5, type: "foreground", terminal: "t1", data: { pid: 14, name: "devin", argv: ["devin"] } });
    core.notify(channel, "missed", { seq: 9, terminals: [] });
    await ended.promise;
    expect(frames).toEqual([
      { event: "pane.agent_status_changed", data: { pane_id: "t1", agent_status: "working", agent: "letta" } },
      { event: "pane.updated", data: { type: "pane_updated", pane_id: "t1" } },
      { event: "pane.agent_status_changed", data: { pane_id: "t1", agent_status: "working", agent: null } },
      { event: "pane.updated", data: { type: "pane_updated", pane_id: "t1" } },
      { event: "pane.agent_status_changed", data: { pane_id: "t1", agent_status: "working", agent: "devin" } },
    ]);
  });

  // letta-code 0.34.44 on old-desktop, 2026-11-08: its title carries a spinner frame while a turn runs
  it("asks for a fresh snapshot when a Letta that reports nothing starts or stops its spinner title, and only then", async () => {
    const letta = { pid: 11, name: "letta", argv: ["letta"] };
    const { frames, ended, core, channel } = await eventFeed(
      [terminal("t1"), terminal("t2")], [{ type: "pane.updated" }],
      [terminal("t1", { foreground: letta, title: "Tutor" }), terminal("t2", { foreground: letta, title: "Tutor", status: { app: "letta", state: "idle" } }), terminal("t3", { foreground: letta, title: "Tutor", status: { app: "letta", state: "error" } })],
    );
    const title = (seq: number, terminal: string, value: string) => core.notify(channel, "event", { seq, type: "title", terminal, data: { title: value } });
    title(2, "t1", "⠋ Tutor");
    title(3, "t1", "⠙ Tutor");
    title(4, "t1", "Tutor");
    title(5, "t2", "⠋ Tutor");
    title(6, "t3", "⠋ Tutor");
    core.notify(channel, "missed", { seq: 9, terminals: [] });
    await ended.promise;
    expect(frames).toEqual([
      { event: "pane.updated", data: { type: "pane_updated", pane_id: "t1" } },
      { event: "pane.updated", data: { type: "pane_updated", pane_id: "t1" } },
      { event: "pane.updated", data: { type: "pane_updated", pane_id: "t3" } },
    ]);
  });

  it("asks for a fresh snapshot when a report's kind, message or progress changes, and only then", async () => {
    const { frames, ended, core, channel } = await eventFeed([terminal("t1")], [{ type: "pane.updated" }]);
    const status = (seq: number, status: Record<string, unknown>) => core.notify(channel, "event", { seq, type: "status", terminal: "t1", data: { status } });
    status(2, { app: "codex", state: "working" });
    status(3, { app: "codex", state: "blocked", kind: "permission", msg: "Allow bash?" });
    status(4, { app: "codex", state: "blocked", kind: "permission", msg: "Allow bash?" });
    status(5, { app: "codex", state: "working", progress: 40 });
    status(6, { app: "codex", state: "working", progress: 40, msg: "Reading files", kind: "question" });
    status(61, { app: "codex", state: "working", progress: 41 });
    status(7, { app: "codex", state: "idle" });
    core.notify(channel, "missed", { seq: 8, terminals: [] });
    await ended.promise;
    const updated = { event: "pane.updated", data: { type: "pane_updated", pane_id: "t1" } };
    expect(frames).toEqual([updated, updated, updated, updated]);
  });

  it("hears a message or progress that was there as the stream started go away", async () => {
    const { frames, ended, core, channel } = await eventFeed(
      [terminal("t1")], [{ type: "pane.updated" }],
      [{ ...terminal("t1"), status: { app: "codex", state: "blocked", kind: "permission", msg: "Allow bash?" } }],
    );
    core.notify(channel, "event", { seq: 2, type: "status", terminal: "t1", data: { status: { app: "codex", state: "working" } } });
    core.notify(channel, "missed", { seq: 3, terminals: [] });
    await ended.promise;
    expect(frames).toEqual([{ event: "pane.updated", data: { type: "pane_updated", pane_id: "t1" } }]);
  });

  it("acknowledges before an event bundled with the hc subscribe response", async () => {
    const { socket, cores } = await setup([terminal("t1")], {
      "events.subscribe": () => ({ channel: cores[0]!.channel(), seq: 1, terminals: [] }),
    });
    await sessionSnapshot(socket);
    cores[0]!.replyTail = encodeFrame(1, FRAME_DATA, `${JSON.stringify({ method: "event", params: { type: "created", terminal: "t1" } })}\n`);
    const order: (string | undefined)[] = [];
    const received = Promise.withResolvers<EventFrame>();
    const subscription = subscribeEvents([{ type: "pane.created" }], {
      onStarted: () => order.push("ack"),
      onEvent: (event) => { order.push(event.event); received.resolve(event); },
      onError: (error) => received.reject(error),
    }, socket);
    cleanups.push(() => subscription.close());
    expect(await received.promise).toEqual({ event: "pane.created", data: { type: "pane_created", pane_id: "t1" } });
    expect(order).toEqual(["ack", "pane.created"]);
  });

  it("tells a finish past herdr.seen as done on its turn, and a look from any client as idle", async () => {
    let channel = 0;
    const working = { app: "claude-code", state: "working" };
    const observed: [string, number, string | undefined][] = [];
    const { socket, cores } = await setup([terminal("t1"), terminal("t2")], {
      "events.subscribe": () => {
        channel = cores.at(-1)!.channel();
        return { channel, seq: 1, terminals: [terminal("t1", { status: working, turn: 1, labels: { "herdr.seen": "1" } }), terminal("t2", { status: working, turn: 4 })] };
      },
    }, (address, turn, labels) => observed.push([address, turn, labels["herdr.seen"]]));
    const frames: EventFrame[] = [];
    const started = Promise.withResolvers<void>();
    const told = Promise.withResolvers<void>();
    const subscription = subscribeEvents([{ type: "pane.agent_status_changed", pane_id: "t1" }, { type: "pane.agent_status_changed", pane_id: "t2" }], {
      onEvent: (frame) => { frames.push(frame); if (frames.length === 6) told.resolve(); },
      onStarted: () => started.resolve(),
    }, socket);
    cleanups.push(() => subscription.close());
    await started.promise;
    const core = cores[0]!;
    const idle = { status: { app: "claude-code", state: "idle" } };
    // a turn ends: the status first, then the turn that counts it
    core.notify(channel, "event", { seq: 2, type: "status", terminal: "t1", data: idle });
    core.notify(channel, "event", { seq: 3, type: "turn", terminal: "t1", data: { turn: 2, state: "idle" } });
    core.notify(channel, "event", { seq: 4, type: "labels", terminal: "t1", data: { labels: { "herdr.seen": "2" } } });
    core.notify(channel, "event", { seq: 5, type: "labels", terminal: "t1", data: { labels: { "herdr.seen": "2", "herdr.pinned": "1" } } });
    core.notify(channel, "event", { seq: 6, type: "labels", terminal: "t1", data: { labels: { "herdr.seen": "1" } } });
    core.notify(channel, "event", { seq: 7, type: "status", terminal: "t2", data: idle });
    core.notify(channel, "event", { seq: 8, type: "turn", terminal: "t2", data: { turn: 5, state: "idle" } });
    core.notify(channel, "event", { seq: 9, type: "labels", terminal: "t2", data: { labels: { "herdr.seen": "5" } } });
    core.notify(channel, "event", { seq: 10, type: "status", terminal: "t2", data: { status: working } });
    await told.promise;
    const shown = (pane: string, status: string) => ({ event: "pane.agent_status_changed", data: { pane_id: pane, agent_status: status, agent: "claude" } });
    expect(frames).toEqual([shown("t1", "done"), shown("t1", "idle"), shown("t1", "done"), shown("t2", "done"), shown("t2", "idle"), shown("t2", "working")]);
    expect(observed).toEqual([["t1", 1, "1"], ["t2", 4, undefined], ["t1", 2, "1"], ["t1", 2, "2"], ["t1", 2, "2"], ["t1", 2, "1"], ["t2", 5, undefined], ["t2", 5, "5"]]);
  });

  it("marks a terminal seen at its turn, only to raise it or where it is missing, once per turn unless it is shown again", async () => {
    const terminals = [
      terminal("t1", { turn: 3, labels: { "herdr.seen": "1" } }),
      terminal("t2", { turn: 3, labels: { "herdr.seen": "3" } }),
      terminal("t3", { turn: 2 }),
      terminal("t4", { turn: 5, state: "finished" }),
      terminal("t5", { turn: 3, labels: { "herdr.seen": "3" } }),
    ];
    const written: unknown[] = [];
    const { hc } = await setup(terminals, { "terminal.label": (params) => { written.push(params); return terminals[0]; } });
    const marker = new SeenMarker(hc);
    for (const address of ["t1", "t2", "t3", "t4"]) await marker.mark(address);
    terminals[0]!.labels = { "herdr.seen": "2" };
    await marker.mark("t1");
    await marker.mark("t1", true);
    terminals[1]!.labels = { "herdr.seen": "2" };
    await marker.mark("t2");
    marker.observe("t5", 3, { "herdr.seen": "3" });
    terminals[4]!.labels = { "herdr.seen": "2" };
    await marker.mark("t5");
    await marker.mark("t5", true);
    terminals[0]!.turn = 4;
    await Promise.all([marker.mark("t1"), marker.mark("t1")]);
    expect(written).toEqual([
      { terminal: "t1", labels: { "herdr.seen": "3" } },
      { terminal: "t3", labels: { "herdr.seen": "2" } },
      { terminal: "t1", labels: { "herdr.seen": "3" } },
      { terminal: "t5", labels: { "herdr.seen": "3" } },
      { terminal: "t1", labels: { "herdr.seen": "4" } },
    ]);
  });

  it("shows a turn ended since it first saw an unlabeled terminal as done in the snapshot, and a look elsewhere as idle", async () => {
    const t1 = terminal("t1", { status: { app: "claude-code", state: "idle" }, turn: 2 });
    const { socket } = await setup([t1]);
    expect((await sessionSnapshot(socket)).panes[0]!.agent_status).toBe("idle");
    t1.turn = 3;
    expect((await sessionSnapshot(socket)).panes[0]!.agent_status).toBe("done");
    t1.labels = { "herdr.seen": "3" };
    expect((await sessionSnapshot(socket)).panes[0]!.agent_status).toBe("idle");
  });

  it("publishes the local Codex selection to the roster and pane reads only for its foreground job", async () => {
    const status = { app: "codex", state: "idle" };
    const front = { pid: 123, name: "codex", argv: ["codex", "--remote", "unix:///example"] };
    const t1 = terminal("t1", { status, foreground: front });
    const t2 = terminal("t2", { status, foreground: { ...front, pid: 124 } });
    const selection = { agent: "codex", kind: "id", source: "ovis:codex", value: "thread", selection: "fresh" };
    const { socket } = await setup([t1, t2], {}, undefined, undefined, {
      codexSession: (id, pid, argv) => id === "t1" && pid === front.pid && argv[2] === front.argv[2] ? selection : null,
    });
    const sessions = async () => (await sessionSnapshot(socket)).panes.map(p => p.agent_session ?? null);
    expect(await sessions()).toEqual([selection, null]);
    expect((await paneGet("t1", socket)).agent_session).toEqual(selection);
    t1.foreground = { ...front, pid: 125 };
    expect(await sessions()).toEqual([null, null]);
  });

  it("binds an OpenCode pane to the named session its terminal title shows, through rest, a background tab, a switch and its exit", async () => {
    const opencode = (state: string) => ({ app: "opencode", state });
    const t1 = terminal("t1", { title: "OC | first", status: opencode("working"), records: { ses_first: opencode("working") } });
    const { socket } = await setup([t1]);
    const session = async () => (await sessionSnapshot(socket)).panes[0]!.agent_session ?? null;
    const reported = (value: string) => ({ agent: "opencode", source: "herdr:opencode", kind: "id", value });
    expect(await session()).toEqual(reported("ses_first"));
    // OpenCode clears a session's record once it rests: the pane still shows it
    t1.status = opencode("idle");
    t1.records = {};
    expect(await session()).toEqual(reported("ses_first"));
    t1.status = opencode("working");
    t1.records = { ses_second: opencode("working") };
    expect(await session()).toEqual(reported("ses_first"));
    t1.status = opencode("idle");
    t1.records = {};
    t1.title = "OC | second";
    expect(await session()).toEqual(reported("ses_second"));
    t1.title = "OpenCode";
    expect(await session()).toBeNull();
    t1.title = "OC | third";
    expect(await session()).toBeNull();
    t1.records = { ses_twinA: opencode("working") };
    t1.title = "OC | twin";
    expect(await session()).toBeNull();
    t1.title = "OC | first";
    t1.status = null;
    expect(await session()).toBeNull();
    t1.status = opencode("idle");
    expect(await session()).toBeNull();
  });

  it("reads the last OpenCode session reported in this pane when another session shares its title, without targeting it for commands", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-opencode-twins-"));
    const path = join(dir, "opencode.db");
    const db = new Database(path);
    cleanups.push(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
    db.exec(`
      CREATE TABLE session_v2 (id text PRIMARY KEY, parent_id text, title text);
      INSERT INTO session_v2 VALUES ('ses_mine', NULL, 'Greeting'), ('ses_other', NULL, 'Greeting'),
        ('ses_later', NULL, 'Later'), ('ses_child', 'ses_mine', 'Greeting');
    `);
    const idle = { app: "opencode", state: "idle" };
    const working = { app: "opencode", state: "working" };
    const pane = (id: string, named: string) => terminal(id, { title: "OC | Greeting", status: idle, labels: { "ovis.opencode": named } });
    const mine = pane("t1", "ses_mine");
    let tabs = false;
    const { socket } = await setup([mine, pane("t2", "ses_other"), pane("t3", "ses_mine ses_other"), pane("t4", "ses_mine ses_later"), pane("t5", "ses_child")], {}, undefined, undefined, {
      opencodeTitled: (title) => opencodeSessionsTitled(path, title),
      opencodeRoots: (ids) => tabs ? [] : opencodeRootSessions(path, ids),
    });
    const last = (value: string) => ({ agent: "opencode", source: OPENCODE_LAST_SEEN_SOURCE, kind: "id", value });
    const snapshot = await sessionSnapshot(socket);
    expect(snapshot.panes.map((item) => item.agent_session ?? null)).toEqual([last("ses_mine"), last("ses_other"), null, null, null]);
    const current = async () => (await paneGet("t1", socket)).agent_session ?? null;
    expect(opencodeSessionOnScreen(snapshot.panes[0]!)).toBeNull();
    expect(sessionBinding(snapshot.panes[0]!, "runtime")).toBeNull();
    tabs = true;
    expect(await current()).toBeNull();
    tabs = false;
    mine.status = working;
    mine.records = { ses_mine: working };
    expect(await current()).toEqual(last("ses_mine"));
    mine.records = { ses_child: working };
    expect(await current()).toBeNull();
    mine.records = { ses_later: working, ses_mine: working };
    expect(await current()).toBeNull();
    mine.status = idle;
    mine.records = {};
    expect(await current()).toBeNull();
    mine.title = "OC | Later";
    expect(await current()).toEqual({ agent: "opencode", source: "herdr:opencode", kind: "id", value: "ses_later" });
  });

  // OpenCode 2.4.5 titles no session: its terminal title stays the plain "OpenCode" (recorded: fixtures/opencode-hc-2.4.5.json)
  it("binds an OpenCode 2.4.5 pane under its plain title to the newest untitled top-level session its terminal named (#5423)", async () => {
    const recorded = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/opencode-hc-2.4.5.json"), "utf8")) as {
      session: { id: string; directory: string; time_created: number };
      terminal: Pick<HcTerminal, "title" | "status" | "records">[];
    };
    const dir = mkdtempSync(join(tmpdir(), "ovis-opencode-245-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "opencode.db");
    const db = new Database(path);
    db.run("CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL, title text, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)");
    const row = (id: string, title: string | null, parent: string | null = null) =>
      db.run("INSERT INTO session_v2 VALUES (?, 'p', ?, ?, ?, ?, '2.4.5', ?, ?)", [id, parent, id, recorded.session.directory, title, recorded.session.time_created, recorded.session.time_created]);
    const first = recorded.session.id;
    row(first, null);
    const [working, resting, asking, answered] = recorded.terminal as [HcTerminal, HcTerminal, HcTerminal, HcTerminal];
    const t1 = terminal("t1", { ...working });
    const { socket } = await setup([t1], {}, undefined, undefined, { opencodeRoots: (ids) => opencodeRootSessions(path, ids), opencodeTitled: (title) => opencodeSessionsTitled(path, title) });
    const session = async () => {
      const bound = (await sessionSnapshot(socket)).panes[0]!.agent_session;
      return bound ? `${bound.value} ${bound.source}` : null;
    };
    const show = (state: HcTerminal) => {
      if (state.title === undefined) delete t1.title; else t1.title = state.title;
      if (state.status === undefined) delete t1.status; else t1.status = state.status;
      t1.records = state.records ?? {};
    };
    const busy = { app: "opencode", state: "working" };
    // nothing proves an untitled session is the one on screen (a record names the family shown; at rest there is none):
    // it is only the session last seen there, through work, rest, a permission ask and its answer. Chat reads the home
    // screen over it, and no command is sent to it (opencode-last-seen.test.ts)
    for (const state of [working, resting, asking, answered]) {
      show(state);
      expect(await session()).toBe(`${first} ${OPENCODE_LAST_SEEN_SOURCE}`);
    }
    // a second session in the same pane, untitled like every 2.4.5 session, while its first turn runs
    row("ses_second", "New session - 2026-12-06T00:30:00.000Z");
    t1.records = { ses_second: busy };
    expect(await session()).toBe(`ses_second ${OPENCODE_LAST_SEEN_SOURCE}`);
    // a subagent's session is never bound: the newest top-level one stays
    row("ses_child", null, "ses_second");
    t1.records = { ses_child: busy };
    expect(await session()).toBe(`ses_second ${OPENCODE_LAST_SEEN_SOURCE}`);
    // several records at once (OpenCode's tabs on) bind none, at work and at rest, until one alone is named again
    t1.records = { [first]: busy, ses_second: busy };
    expect(await session()).toBeNull();
    t1.records = {};
    expect(await session()).toBeNull();
    t1.records = { ses_second: busy };
    expect(await session()).toBe(`ses_second ${OPENCODE_LAST_SEEN_SOURCE}`);
    // the newest one has a title of its own: were it on screen its title would show, so the plain title shows none of them
    row("ses_titled", "Fix the build");
    t1.records = { ses_titled: busy };
    expect(await session()).toBeNull();
    // and once its title shows, the titled rule binds it
    t1.title = "OC | Fix the build";
    t1.records = {};
    expect(await session()).toBe("ses_titled herdr:opencode");
    db.close();
  });

  it("keeps an OpenCode pane's named sessions in its label, so a pane resting through a restart of Ovis still shows its session", async () => {
    const opencode = (state: string) => ({ app: "opencode", state });
    const reported = (value: string) => ({ agent: "opencode", source: "herdr:opencode", kind: "id", value });
    const t1 = terminal("t1", { title: "OC | first", status: opencode("working"), records: { ses_first: opencode("working") } });
    const t2 = terminal("t2", { title: "OC | second", status: opencode("idle"), labels: { "ovis.opencode": "ses_first ses_second" } });
    const t3 = terminal("t3", { title: "OC | third", status: null, labels: { "ovis.opencode": "ses_third" } });
    const terminals = [t1, t2, t3];
    const written: unknown[] = [];
    const waits: { count: number; resolve: () => void }[] = [];
    const writes = (count: number) => new Promise<void>((resolve) => { if (written.length >= count) resolve(); else waits.push({ count, resolve }); });
    const { socket } = await setup(terminals, {
      "terminal.label": (params) => {
        written.push(params);
        for (const wait of waits) if (written.length >= wait.count) wait.resolve();
        return terminals.find((entry) => entry.address === params["terminal"])!;
      },
    });
    const sessions = async () => (await sessionSnapshot(socket)).panes.map((pane) => pane.agent_session ?? null);
    expect(await sessions()).toEqual([reported("ses_first"), reported("ses_second"), null]);
    await writes(2);
    expect(written).toEqual([{ terminal: "t1", labels: { "ovis.opencode": "ses_first" } }, { terminal: "t3", labels: { "ovis.opencode": "" } }]);
    t1.status = null;
    expect(await sessions()).toEqual([null, reported("ses_second"), null]);
    await writes(3);
    expect(written.at(-1)).toEqual({ terminal: "t1", labels: { "ovis.opencode": "" } });
    t3.status = opencode("idle");
    t3.labels = { "ovis.opencode": "ses_third" };
    expect((await sessions())[2]).toBeNull();
  });

  it("keeps in the label every session the pane can still be bound to, not only the newest", async () => {
    const opencode = (state: string) => ({ app: "opencode", state });
    const t1 = terminal("t1", { title: "OC | first", status: opencode("working"), records: {} });
    const written: Record<string, unknown>[] = [];
    const waits: { count: number; resolve: () => void }[] = [];
    const writes = (count: number) => new Promise<void>((resolve) => { if (written.length >= count) resolve(); else waits.push({ count, resolve }); });
    const { socket } = await setup([t1], {
      "terminal.label": (params) => {
        written.push(params);
        for (const wait of waits) if (written.length >= wait.count) wait.resolve();
        return t1;
      },
    });
    const named = Array.from({ length: 9 }, (_, index) => `ses_${index}`);
    for (const id of named) {
      t1.records = { [id]: opencode("working") };
      await sessionSnapshot(socket);
    }
    await writes(9);
    expect(written.at(-1)).toEqual({ terminal: "t1", labels: { "ovis.opencode": named.join(" ") } });
  });

  it("drops an OpenCode label write still queued once stopped, so none opens a line to hc after the server closed it", async () => {
    const written: unknown[] = [];
    const first = Promise.withResolvers<void>();
    const labels = sessionLabeler({
      call: (async (_method: string, params: unknown) => {
        written.push(params);
        if (written.length === 1) await first.promise;
      }) as unknown as HcConnection["call"],
    });
    labels.label("t1", "", ["ses_first"]);
    labels.label("t1", "", ["ses_first", "ses_second"]);
    await Promise.resolve();
    expect(written).toEqual([{ terminal: "t1", labels: { "ovis.opencode": "ses_first" } }]);
    const stopped = labels.stop();
    first.resolve();
    labels.label("t2", "", ["ses_third"]);
    await stopped;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(written).toHaveLength(1);
  });

  it("drains accepted OpenCode label writes on orderly shutdown, accepting no more writes", async () => {
    const written: string[] = [];
    const started = Promise.withResolvers<void>();
    const first = Promise.withResolvers<void>();
    const call = async (_method: string, { labels }: { labels: Record<string, string> }) => {
      written.push(labels["ovis.opencode"] ?? "");
      if (written.length === 1) {
        started.resolve();
        await first.promise;
      }
    };
    const labels = sessionLabeler({ call: call as HcConnection["call"] });
    labels.label("t1", "", ["ses_first"]);
    await started.promise;
    labels.label("t1", "", ["ses_first", "ses_second"]);
    const stopping = labels.stop({ drain: true });
    labels.label("t2", "", ["ses_third"]);
    first.resolve();
    await stopping;
    expect(written).toEqual(["ses_first", "ses_first ses_second"]);
  });

  it("stops draining after its deadline without sending the next queued OpenCode label", async () => {
    const written: string[] = [];
    const started = Promise.withResolvers<void>();
    const first = Promise.withResolvers<void>();
    const call = async (_method: string, { labels }: { labels: Record<string, string> }) => {
      written.push(labels["ovis.opencode"] ?? "");
      started.resolve();
      await first.promise;
    };
    const labels = sessionLabeler({ call: call as HcConnection["call"] });
    jest.useFakeTimers();
    try {
      labels.label("t1", "", ["ses_first"]);
      await started.promise;
      labels.label("t1", "", ["ses_first", "ses_second"]);
      let stopped = false;
      void Promise.resolve(labels.stop({ drain: true })).then(() => { stopped = true; });
      jest.advanceTimersByTime(499);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stopped).toBe(false);
      jest.advanceTimersByTime(1);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stopped).toBe(true);
      first.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(written).toEqual(["ses_first"]);
    } finally {
      first.resolve();
      jest.useRealTimers();
    }
  });

  it("remembers an OpenCode session a status event named, for a turn that ended before any snapshot", async () => {
    let channel = 0;
    const t1 = terminal("t1", { title: "OC | short", status: { app: "opencode", state: "idle" } });
    const { socket, cores } = await setup([t1], {
      "events.subscribe": () => {
        channel = cores.at(-1)!.channel();
        return { channel, seq: 1, terminals: [t1] };
      },
    });
    const statuses: unknown[] = [];
    const started = Promise.withResolvers<void>();
    const told = Promise.withResolvers<void>();
    const subscription = subscribeEvents([{ type: "pane.agent_status_changed", pane_id: "t1" }], {
      onEvent: (frame) => { if (statuses.push(frame.data?.["agent_status"]) === 2) told.resolve(); },
      onStarted: () => started.resolve(),
      onClose() {},
    }, socket);
    cleanups.push(() => subscription.close());
    await started.promise;
    const core = cores[0]!;
    const pending = { ses_short: { app: "opencode", state: "working" } };
    core.notify(channel, "event", { seq: 2, type: "status", terminal: "t1", data: { status: { app: "opencode", state: "working" }, records: pending } });
    core.notify(channel, "event", { seq: 3, type: "status", terminal: "t1", data: { status: { app: "opencode", state: "idle" }, records: {} } });
    core.notify(channel, "event", { seq: 4, type: "status", terminal: "t1", data: { status: { app: "opencode", state: "blocked" }, records: {} } });
    await told.promise;
    expect(statuses).toEqual(["working", "blocked"]);
    expect((await sessionSnapshot(socket)).panes[0]!.agent_session).toEqual({ agent: "opencode", source: "herdr:opencode", kind: "id", value: "ses_short" });
  });

  it("fails what waited on a line to hc that ended, and opens a new one for the next call", async () => {
    const { socket, cores } = await setup([terminal("t1")]);
    await sessionSnapshot(socket);
    cores[0]!.kill();
    await cores[0]!.exited;
    const snapshot = await sessionSnapshot(socket);
    expect(snapshot.panes.map((pane) => pane.pane_id)).toEqual(["t1"]);
    expect(cores.length).toBe(2);
  });

  it("answers connect_failed while hc cannot be started, and starts it for the next request", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-hc-"));
    const socket = adapterAddress(dir);
    let started = false;
    const hc = new HcConnection(() => {
      if (!started) throw new HcError("closed", "hc could not be started");
      return new FakeCore({ "terminal.list": () => ({ terminals: [terminal("t1")], hidden_finished: 0 }), "doc.get": () => ({ value: LAYOUT, version: 1 }) });
    });
    const adapter = startCoreWire(hc, socket);
    cleanups.push(async () => { await adapter.stop(); hc.close(); rmSync(dir, { recursive: true, force: true }); });
    // a snapshot asks three calls and hc's hello at once, a ping hello and two calls: all of them
    // fail, and a rejection nobody hears fails this test, as it ends a running server
    const refused = { code: "connect_failed", message: "hc could not be started" };
    await expect(sessionSnapshot(socket)).rejects.toMatchObject(refused);
    await expect(ping(socket)).rejects.toMatchObject(refused);
    started = true;
    expect((await sessionSnapshot(socket)).panes.map((pane) => pane.pane_id)).toEqual(["t1"]);
  });

  for (const newline of ["", "\n"]) {
    it(`closes an oversized event line across frames ${newline ? "with" : "without"} a newline with an error`, async () => {
      let channel = 0;
      const { socket, cores } = await setup([terminal("t1")], {
        "events.subscribe": () => {
          channel = cores.at(-1)!.channel();
          return { channel, seq: 1, terminals: [] };
        },
      });
      const started = Promise.withResolvers<void>();
      const ended = Promise.withResolvers<void>();
      const errors: Error[] = [];
      const frames: EventFrame[] = [];
      const subscription = subscribeEvents([{ type: "pane.created" }], {
        onStarted: () => started.resolve(),
        onClose: () => ended.resolve(),
        onError: (error) => errors.push(error),
        onEvent: (event) => frames.push(event),
      }, socket);
      cleanups.push(() => subscription.close());
      await started.promise;
      const core = cores[0]!;
      core.data(channel, " ".repeat(3 * 1024 * 1024));
      core.data(channel, " ".repeat(1024 * 1024 + 1) + newline);
      await ended.promise;
      expect(errors.map((error) => error instanceof HerdrError ? error.code : error.name)).toEqual(["bad_frame"]);
      expect(frames).toEqual([]);
      expect(core.closed).toEqual([channel]);
    });
  }

describe("herdr-core adapter, new and closed terminals", () => {
  async function living(start: HcTerminal[], extra: Record<string, Handler> = {}, pc: Pick<AdapterOptions, "terminalEnv"> = {}) {
    const terminals = [...start];
    const runs: Record<string, unknown>[] = [];
    const ends: string[] = [];
    let next = terminals.length + 1;
    const ready = await setup(terminals, {
      "terminal.run": (params) => {
        runs.push(params);
        const record = terminal(`t${next++}`, { cwd: typeof params["cwd"] === "string" ? params["cwd"] : "/home/u", labels: params["labels"] as Record<string, string> });
        terminals.push(record);
        return record;
      },
      "terminal.kill": (params) => {
        ends.push(`kill ${String(params["terminal"])}`);
        const found = terminals.find((entry) => entry.address === params["terminal"]);
        if (!found) throw new Error("no terminal");
        found.state = "finished";
        return found;
      },
      "terminal.rm": (params) => {
        ends.push(`rm ${String(params["terminal"])}`);
        terminals.splice(terminals.findIndex((entry) => entry.address === params["terminal"]), 1);
        return { removed: params["terminal"] };
      },
      ...extra,
    }, undefined, undefined, pc);
    return { ...ready, runs, ends };
  }
  const NO_DOC = { "doc.get": () => ({ value: null, version: 0 }) };

  function repository() {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "ovis-hc-worktree-")));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const repo = join(dir, "app");
    const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=ovis test", "-c", "user.email=test@example.invalid", ...args], { cwd: dir, env: testGitEnv(), stdout: "pipe", stderr: "pipe" });
    expect(git("init", "-q", "-b", "main", repo).exitCode).toBe(0);
    writeFileSync(join(repo, "README.md"), "worktree fixture\n");
    expect(git("-C", repo, "add", "README.md").exitCode).toBe(0);
    expect(git("-C", repo, "commit", "-q", "-m", "fixture").exitCode).toBe(0);
    return { dir, repo, git };
  }
  /**
   * A git before 2.36 (2.34 on Ubuntu 22.04), first on the PATH until the test ends: its
   * `worktree list` has no -z and answers one with its usage, leaving `git.rejected` beside itself
   * each time. `before231`: nor does its `rev-parse` know --path-format, which it writes back as a
   * line of its answer (2.25 on Ubuntu 20.04, 2.30 on Debian 11). Every other call is this PC's git.
   */
  function gitBefore236(dir: string, before231 = false) {
    const real = Bun.which("git")!;
    const bin = join(dir, "git-2.34");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), [
      "#!/bin/sh",
      "list=0",
      'for arg in "$@"; do',
      '  [ "$arg" = list ] && list=1',
      '  if [ "$list" = 1 ] && [ "$arg" = -z ]; then',
      '    : > "$0.rejected"',
      "    printf '%s\\n' \"error: unknown switch \\`z'\" 'usage: git worktree add [<options>] <path> [<commit-ish>]' '   or: git worktree list [<options>]' >&2",
      "    exit 129",
      "  fi",
      "done",
      ...(before231 ? [
        'for arg in "$@"; do',
        '  if [ "$arg" = --path-format=absolute ]; then',
        "    echo --path-format=absolute",
        '    for kept do shift; [ "$kept" = --path-format=absolute ] || set -- "$@" "$kept"; done',
        "    break",
        "  fi",
        "done",
      ] : []),
      `exec '${real}' "$@"`,
      "",
    ].join("\n"), { mode: 0o755 });
    const path = process.env["PATH"];
    process.env["PATH"] = `${bin}:${path ?? ""}`;
    cleanups.push(() => {
      if (path === undefined) delete process.env["PATH"];
      else process.env["PATH"] = path;
    });
  }
  /**
   * A git first on the PATH until the test ends whose `rev-parse` answers only once released, as on a
   * network folder or a huge repository: each call reads a fifo whose one writer the test holds open.
   */
  function gitHeld(dir: string): () => void {
    const real = Bun.which("git")!;
    const bin = join(dir, "git-held");
    mkdirSync(bin);
    const hold = join(bin, "hold");
    expect(Bun.spawnSync(["mkfifo", hold]).exitCode).toBe(0);
    const writer = openSync(hold, constants.O_RDWR);
    writeFileSync(join(bin, "git"), [
      "#!/bin/sh",
      `case " $* " in *" rev-parse "*) [ -p '${hold}' ] && cat '${hold}' > /dev/null 2>&1 ;; esac`,
      `exec '${real}' "$@"`,
      "",
    ].join("\n"), { mode: 0o755 });
    const path = process.env["PATH"];
    process.env["PATH"] = `${bin}:${path ?? ""}`;
    let held = true;
    // the fifo goes first, so no call opens it after the writer closes
    const release = () => {
      if (!held) return;
      held = false;
      rmSync(hold);
      closeSync(writer);
    };
    cleanups.push(() => {
      release();
      if (path === undefined) delete process.env["PATH"];
      else process.env["PATH"] = path;
    });
    return release;
  }
  async function labeling(start: HcTerminal[], extra: Record<string, Handler> = {}) {
    const ready = await living(start, {
      ...NO_DOC,
      "terminal.label": (params) => {
        const found = start.find((entry) => entry.address === params["terminal"])!;
        found.labels = { ...found.labels, ...(params["labels"] as Record<string, string>) };
        return found;
      },
      ...extra,
    });
    return ready;
  }

  it("refuses to delete B when the question named A at the same workspace address", async () => {
    const { dir, repo, git } = repository();
    const a = join(dir, "a"), b = join(dir, "b");
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "a", a).exitCode).toBe(0);
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "b", b).exitCode).toBe(0);
    const { socket } = await labeling([terminal("t1", { cwd: b, labels: { "herdr.space": "S", "herdr.tab": "T" } })]);
    await expect(herdrRpc("worktree.remove", { workspace_id: "S", expected_core: "c1", expected_checkout: a }, socket))
      .rejects.toMatchObject({ code: "worktree_target_changed" });
    expect([existsSync(a), existsSync(b)]).toEqual([true, true]);
  });

  it("does not create a branch on another core with the same workspace address", async () => {
    const { dir, repo, git } = repository();
    const checkout = join(dir, "misdirected");
    const { socket } = await labeling([terminal("t1", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "T" } })]);
    await expect(herdrRpc("worktree.create", { workspace_id: "S", branch: "misdirected", path: checkout, expected_core: "other-core" }, socket))
      .rejects.toMatchObject({ code: "worktree_other_core", message: "The Ovis server serves another core" });
    expect(existsSync(checkout)).toBeFalse();
    expect(git("-C", repo, "show-ref", "--verify", "--quiet", "refs/heads/misdirected").exitCode).toBe(1);
  });

  it.each(["clean", "dirty", "committed", "locked"])("rolls back only an unchanged checkout after runtime loss (%s)", async state => {
    const { dir, repo, git } = repository();
    const checkout = join(dir, "cancelled");
    const { socket } = await labeling([terminal("t1", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "T" } })]);
    const current = () => {
      if (!existsSync(join(checkout, "README.md"))) return true;
      if (state === "dirty") writeFileSync(join(checkout, "untracked"), "keep me");
      if (state === "committed") expect(git("-C", checkout, "commit", "-q", "--allow-empty", "-m", "another client").exitCode).toBe(0);
      if (state === "locked") expect(git("-C", repo, "worktree", "lock", checkout).exitCode).toBe(0);
      return false;
    };
    const creating = worktreeCreate({ workspaceId: "S", branch: "cancelled", path: checkout }, socket, current);
    await expect(creating).rejects.toMatchObject({ code: state === "clean" ? "cancelled" : "worktree_checkout_retained" });
    expect(existsSync(checkout)).toBe(state !== "clean");
    expect(git("-C", repo, "show-ref", "--verify", "--quiet", "refs/heads/cancelled").exitCode).toBe(state === "clean" ? 1 : 0);
    if (state === "dirty") expect(existsSync(join(checkout, "untracked"))).toBe(true);
  });

  it("makes, lists, opens and removes a worktree with git on a core Ovis lays out, grouped under the repository's workspace", async () => {
    const { dir, repo } = repository();
    const { socket } = await labeling([terminal("t1", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "T" } })]);
    expect((await ping(socket)).layout?.worktrees).toBeTrue();

    const listed = await worktreeList("S", socket);
    expect(listed.source).toMatchObject({ repo_root: repo, repo_name: "app", source_checkout_path: repo, source_workspace_id: "S" });
    expect(listed.worktrees).toEqual([expect.objectContaining({ path: repo, branch: "main", is_linked_worktree: false, open_workspace_id: "S" })]);

    const checkout = join(dir, "checkouts", "feature-x");
    const created = await worktreeCreate({ workspaceId: "S", branch: "feature/x", path: checkout }, socket);
    expect(existsSync(join(checkout, "README.md"))).toBeTrue();
    expect(created).toMatchObject({ type: "worktree_created", workspace: { label: "feature-x" }, worktree: { path: checkout, branch: "feature/x", is_linked_worktree: true, open_workspace_id: created.workspace.workspace_id } });
    const facts = (await sessionSnapshot(socket)).workspaces.map((workspace) => [workspace.workspace_id, workspace.worktree?.is_linked_worktree, workspace.worktree?.repo_root]);
    expect(facts).toEqual([["S", false, repo], [created.workspace.workspace_id, true, repo]]);

    const again = await worktreeOpen({ workspaceId: "S", path: checkout }, socket);
    expect(again).toMatchObject({ type: "worktree_opened", already_open: true, workspace: { workspace_id: created.workspace.workspace_id } });
    await expect(workspaceClose("S", socket)).rejects.toMatchObject({ code: "workspace_group_close_required" });

    writeFileSync(join(checkout, "unsaved.txt"), "dirty\n");
    await expect(worktreeRemove(created.workspace.workspace_id, false, socket)).rejects.toMatchObject({ code: "dirty_worktree_requires_force" });
    expect(existsSync(checkout)).toBeTrue();
    expect(await worktreeRemove(created.workspace.workspace_id, true, socket)).toMatchObject({ type: "worktree_removed", path: checkout, forced: true });
    expect(existsSync(checkout)).toBeFalse();
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.workspace_id)).toEqual(["S"]);
  });

  it("keeps to what git and the layout say: nested repositories, moved checkouts, quoted paths and the app's cores", async () => {
    const { dir, git } = repository();
    // a folder git quotes in other listings: its worktree listing names it as it is
    const repo = join(dir, "앱");
    expect(Bun.spawnSync(["mv", join(dir, "app"), repo]).exitCode).toBe(0);
    const nested = join(repo, "nested");
    expect(git("init", "-q", "-b", "main", nested).exitCode).toBe(0);
    const { socket } = await labeling([
      terminal("t1", { cwd: nested, labels: { "herdr.space": "N", "herdr.tab": "T" } }),
      terminal("t2", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "U" } }),
    ]);
    expect((await worktreeList("S", socket)).source).toMatchObject({ repo_root: repo, source_checkout_path: repo, source_workspace_id: "S" });
    const created = await worktreeCreate({ workspaceId: "S", branch: "moved", path: join(dir, "old") }, socket);
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => [workspace.workspace_id, workspace.worktree?.repo_root ?? null])).toEqual([["N", nested], ["S", repo], [created.workspace.workspace_id, repo]]);
    // a checkout moved away and another put where it was: neither is deleted for the old workspace
    expect(git("-C", repo, "worktree", "move", join(dir, "old"), join(dir, "new")).exitCode).toBe(0);
    await expect(worktreeRemove(created.workspace.workspace_id, true, socket)).rejects.toMatchObject({ code: "worktree_not_found" });
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "other", join(dir, "old")).exitCode).toBe(0);
    await expect(worktreeRemove(created.workspace.workspace_id, true, socket)).rejects.toMatchObject({ code: "worktree_not_found" });
    expect([existsSync(join(dir, "new", "README.md")), existsSync(join(dir, "old", "README.md"))]).toEqual([true, true]);
    // removed outside Ovis and added again at the same path: git reuses the name of its git folder, not the folder
    const again = await worktreeCreate({ workspaceId: "S", branch: "first", path: join(dir, "again") }, socket);
    expect(git("-C", repo, "worktree", "remove", join(dir, "again")).exitCode).toBe(0);
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "second", join(dir, "again")).exitCode).toBe(0);
    await expect(worktreeRemove(again.workspace.workspace_id, true, socket)).rejects.toMatchObject({ code: "worktree_not_found" });
    expect(existsSync(join(dir, "again", "README.md"))).toBeTrue();
    expect(git("-C", repo, "branch", "kept").exitCode).toBe(0);
    expect(await worktreeCreate({ workspaceId: "S", branch: "kept", base: "main", path: join(dir, "kept") }, socket)).toMatchObject({ worktree: { branch: "kept" } });

    const app = await living([terminal("t1", { cwd: repo })]);
    expect((await ping(app.socket)).layout?.worktrees).toBeFalse();
    await expect(worktreeCreate({ workspaceId: "s1", branch: "app", path: join(dir, "app-wt") }, app.socket)).rejects.toMatchObject({ code: "unsupported" });
    expect(existsSync(join(dir, "app-wt"))).toBeFalse();
  });

  it("refuses a worktree from a linked checkout and a folder outside git, as herdr does", async () => {
    const { dir, repo, git } = repository();
    const linked = join(dir, "linked");
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "linked", linked).exitCode).toBe(0);
    const { socket, runs } = await labeling([
      terminal("t1", { cwd: linked, labels: { "herdr.space": "L", "herdr.tab": "T" } }),
      terminal("t2", { cwd: dir, labels: { "herdr.space": "P", "herdr.tab": "U" } }),
    ]);
    await expect(worktreeCreate({ workspaceId: "L", branch: "other", path: join(dir, "other") }, socket)).rejects.toMatchObject({ code: "linked_worktree_source" });
    expect((await worktreeList("L", socket)).source).toMatchObject({ source_checkout_path: linked, source_workspace_id: null });
    await expect(worktreeList("P", socket)).rejects.toMatchObject({ code: "not_git_worktree" });
    expect(existsSync(join(dir, "other"))).toBeFalse();
    // a repository with no commit yet: git's refusal, which the route turns into repository_without_commits
    expect(git("init", "-q", "-b", "main", join(dir, "empty")).exitCode).toBe(0);
    const empty = await labeling([terminal("t1", { cwd: join(dir, "empty"), labels: { "herdr.space": "E", "herdr.tab": "T" } })]);
    await expect(worktreeCreate({ workspaceId: "E", branch: "first", path: join(dir, "first") }, empty.socket)).rejects.toMatchObject({ code: "worktree_create_failed", message: expect.stringMatching(/invalid reference: HEAD\b/u) });
    expect(existsSync(join(dir, "first"))).toBeFalse();
    expect([...runs, ...empty.runs]).toEqual([]);
  });

  it("nests a checkout no label claims under its repository's workspace by git, on a core Ovis lays out and on one the Herdr app arranges (#3781)", async () => {
    const { dir, repo, git } = repository();
    const linked = join(dir, "checkouts", "feature-x");
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "feature/x", linked).exitCode).toBe(0);
    mkdirSync(join(linked, "src"));
    mkdirSync(join(dir, "plain"));
    const start = () => [
      terminal("t1", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "T" } }),
      terminal("t2", { cwd: join(linked, "src"), labels: { "herdr.space": "W", "herdr.tab": "U" } }),
      terminal("t3", { cwd: join(dir, "plain"), labels: { "herdr.space": "P", "herdr.tab": "V" } }),
      terminal("t4", { cwd: repo, labels: { "herdr.space": "S2", "herdr.tab": "X" } }),
    ];
    const head = { repo_key: realpathSync(join(repo, ".git")), repo_name: "app", repo_root: repo, checkout_path: repo, is_linked_worktree: false };
    for (const core of [await labeling(start()), await living(start())]) {
      const shown = await sessionSnapshot(core.socket);
      const factsOf = (address: string) => shown.workspaces.find((workspace) => workspace.workspace_id === shown.panes.find((pane) => pane.pane_id === address)?.workspace_id)?.worktree ?? null;
      // each row carries the identity of the checkout's git folder it was drawn with (#4211)
      const drawn = { ...head, git_id: expect.any(String) };
      expect([factsOf("t1"), factsOf("t2"), factsOf("t3")]).toEqual([drawn, { ...drawn, checkout_path: linked, is_linked_worktree: true }, null]);
      expect(core.runs).toEqual([]);
    }
    // what the sidebar draws is what its actions do, as on herdr: the repository's workspace closes over the
    // repository's other workspaces as a group, the checkout's and the other one on the main checkout
    const grouped = await labeling(start());
    await expect(workspaceClose("S", grouped.socket)).rejects.toMatchObject({ code: "workspace_group_close_required" });
    await workspaceClose("S", grouped.socket, true);
    expect(grouped.ends).toEqual(["kill t1", "kill t2", "kill t4", "rm t1", "rm t2", "rm t4"]);
    const opening = start();
    await worktreeCreate({ workspaceId: "S", branch: "next", path: join(dir, "next") }, (await labeling(opening)).socket);
    expect(JSON.parse(opening[0]!.labels!["ovis.worktree"]!)).toMatchObject({ checkout_path: repo, is_linked_worktree: false, git_id: expect.any(String) });
    // a checkout added again at the same path since git was asked is not the one drawn: it stays
    const replacing = await labeling(start());
    await sessionSnapshot(replacing.socket);
    expect(git("-C", repo, "worktree", "remove", linked).exitCode).toBe(0);
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "feature/y", linked).exitCode).toBe(0);
    mkdirSync(join(linked, "src"));
    await expect(worktreeRemove("W", true, replacing.socket)).rejects.toMatchObject({ code: "worktree_not_found" });
    expect(existsSync(linked)).toBeTrue();
    const moving = start();
    const removing = await labeling(moving);
    await sessionSnapshot(removing.socket);
    moving[1]!.foreground = { pid: 12, name: "bash", cwd: repo };
    expect((await sessionSnapshot(removing.socket)).workspaces.find((workspace) => workspace.workspace_id === "W")?.worktree).toMatchObject({ checkout_path: linked, is_linked_worktree: true });
    expect(await worktreeRemove("W", false, removing.socket)).toMatchObject({ type: "worktree_removed", path: linked, forced: false });
    expect(existsSync(linked)).toBeFalse();
    expect(removing.ends).toEqual(["kill t2", "rm t2"]);
  });

  it("keeps a workspace's checkout through a restart of Ovis: git is asked where its first terminal started, not where its shell went (#3890)", async () => {
    const { dir, repo, git } = repository();
    const linked = join(dir, "checkouts", "feature-x");
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "feature/x", linked).exitCode).toBe(0);
    // a server that first sees the repository's workspace after its shell went into the checkout: a restart, an update
    const { socket, ends } = await labeling([
      terminal("t1", { cwd: repo, foreground: { pid: 11, name: "bash", cwd: linked }, labels: { "herdr.space": "S", "herdr.tab": "T" } }),
      terminal("t2", { cwd: linked, labels: { "herdr.space": "W", "herdr.tab": "U" } }),
    ]);
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => [workspace.workspace_id, workspace.worktree?.checkout_path, workspace.worktree?.is_linked_worktree])).toEqual([["S", repo, false], ["W", linked, true]]);
    await expect(worktreeRemove("S", true, socket)).rejects.toMatchObject({ code: "not_linked_worktree" });
    expect(existsSync(linked)).toBeTrue();
    expect(ends).toEqual([]);
  });

  it("deletes no checkout another workspace is open on (#3890)", async () => {
    const { dir, repo, git } = repository();
    const linked = join(dir, "linked");
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "linked", linked).exitCode).toBe(0);
    const { socket, ends } = await labeling([
      terminal("t1", { cwd: linked, labels: { "herdr.space": "A", "herdr.tab": "T" } }),
      terminal("t2", { cwd: linked, labels: { "herdr.space": "B", "herdr.tab": "U", "ovis.workspace": "reviewer" } }),
    ]);
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.worktree?.checkout_path)).toEqual([linked, linked]);
    await expect(worktreeRemove("A", true, socket)).rejects.toMatchObject({ code: "worktree_in_use", message: expect.stringContaining("reviewer") });
    expect(existsSync(join(linked, "README.md"))).toBeTrue();
    expect(ends).toEqual([]);
    // nor one where another workspace, drawn elsewhere, has a terminal that went into it
    mkdirSync(join(dir, "plain"));
    const elsewhere = await labeling([
      terminal("t1", { cwd: linked, labels: { "herdr.space": "A", "herdr.tab": "T" } }),
      terminal("t2", { cwd: join(dir, "plain"), labels: { "herdr.space": "P", "herdr.tab": "U", "ovis.workspace": "notes" } }),
      terminal("t3", { cwd: join(dir, "plain"), foreground: { pid: 13, name: "bash", cwd: join(linked, "src") }, labels: { "herdr.space": "P", "herdr.tab": "U" } }),
    ]);
    expect((await sessionSnapshot(elsewhere.socket)).workspaces.map((workspace) => workspace.worktree?.checkout_path ?? null)).toEqual([linked, null]);
    await expect(worktreeRemove("A", true, elsewhere.socket)).rejects.toMatchObject({ code: "worktree_in_use", message: expect.stringContaining("notes") });
    expect(existsSync(join(linked, "README.md"))).toBeTrue();
    expect(elsewhere.ends).toEqual([]);
    // nor one with a terminal that started there through a link to it
    symlinkSync(linked, join(dir, "alias"));
    const linkedTo = await labeling([
      terminal("t1", { cwd: linked, labels: { "herdr.space": "A", "herdr.tab": "T" } }),
      terminal("t2", { cwd: join(dir, "plain"), labels: { "herdr.space": "P", "herdr.tab": "U", "ovis.workspace": "aliased" } }),
      terminal("t3", { cwd: join(dir, "alias", "src"), labels: { "herdr.space": "P", "herdr.tab": "V" } }),
    ]);
    mkdirSync(join(linked, "src"));
    await expect(worktreeRemove("A", true, linkedTo.socket)).rejects.toMatchObject({ code: "worktree_in_use", message: expect.stringContaining("aliased") });
    expect(existsSync(join(linked, "README.md"))).toBeTrue();
  });

  it("keeps a workspace's checkout while a tab of it started there, whichever tab is in front, and claims no checkout by where a shell went (#3890)", async () => {
    const { dir, repo, git } = repository();
    const [a, b] = [join(dir, "a"), join(dir, "b")];
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "a", a).exitCode).toBe(0);
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "b", b).exitCode).toBe(0);
    mkdirSync(join(dir, "plain"));
    const terminals = [
      terminal("t1", { cwd: a, labels: { "herdr.space": "S", "herdr.tab": "T1" } }),
      terminal("t2", { cwd: b, labels: { "herdr.space": "S", "herdr.tab": "T2" } }),
      terminal("t3", { cwd: repo, labels: { "herdr.space": "R", "herdr.tab": "U" } }),
      terminal("t4", { cwd: join(dir, "plain"), foreground: { pid: 14, name: "bash", cwd: b }, labels: { "herdr.space": "P", "herdr.tab": "V" } }),
    ];
    // Ovis's layout document, which a tab move writes
    let kept: { value: unknown; version: number } = { value: null, version: 0 };
    const { socket } = await labeling(terminals, {
      "doc.get": (params) => params["name"] === "ovis-layout" ? kept : { value: null, version: 0 },
      "doc.set": (params) => { kept = { value: params["value"], version: kept.version + 1 }; return { version: kept.version }; },
    });
    const checkoutOf = async (id: string) => (await sessionSnapshot(socket)).workspaces.find((workspace) => workspace.workspace_id === id)?.worktree?.checkout_path;
    expect(await checkoutOf("S")).toBe(a);
    // another client moves b's tab in front while a confirmation names a
    await tabMove("T2", 0, socket);
    const shown = await sessionSnapshot(socket);
    expect(shown.panes.find((pane) => pane.workspace_id === "S")?.pane_id).toBe("t2");
    expect(await checkoutOf("S")).toBe(a);
    // a shell that went into b from outside git does not make its workspace b's
    expect((await worktreeOpen({ workspaceId: "R", path: b }, socket)).already_open).toBeFalse();
    expect(await worktreeRemove("S", true, socket)).toMatchObject({ type: "worktree_removed", path: a });
    expect([existsSync(a), existsSync(join(b, "README.md"))]).toEqual([false, true]);
  });

  it("keeps the checkout a row was first drawn with from a cached answer while git is asked again (#3890)", async () => {
    const { dir, repo, git } = repository();
    const [a, b] = [join(dir, "a"), join(dir, "b")];
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "a", a).exitCode).toBe(0);
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "b", b).exitCode).toBe(0);
    const terminals = [terminal("t1", { cwd: a, labels: { "herdr.space": "X", "herdr.tab": "T0" } })];
    const find = (params: Record<string, unknown>) => terminals.find((entry) => entry.address === params["terminal"]) ?? (() => { throw new Error("no terminal"); })();
    let kept: { value: unknown; version: number } = { value: null, version: 0 };
    // the core's terminals as this test changes them
    const { socket } = await labeling(terminals, {
      "terminal.list": () => ({ terminals, hidden_finished: 0 }),
      "terminal.get": find,
      "terminal.kill": (params) => Object.assign(find(params), { state: "finished" }),
      "terminal.rm": (params) => { terminals.splice(terminals.indexOf(find(params)), 1); return { removed: params["terminal"] }; },
      "doc.get": (params) => params["name"] === "ovis-layout" ? kept : { value: null, version: 0 },
      "doc.set": (params) => { kept = { value: params["value"], version: kept.version + 1 }; return { version: kept.version }; },
    });
    // git answered for a's folder once, for another workspace
    expect((await sessionSnapshot(socket)).workspaces[0]?.worktree?.checkout_path).toBe(a);
    terminals.splice(0, 1,
      terminal("t2", { cwd: a, labels: { "herdr.space": "S", "herdr.tab": "T1" } }),
      terminal("t3", { cwd: b, labels: { "herdr.space": "S", "herdr.tab": "T2" } }));
    // past the time that answer is kept, and git slow to answer again: the row is drawn from the cached answer
    setSystemTime(new Date(Date.now() + 60_000));
    cleanups.push(() => { setSystemTime(); });
    const release = gitHeld(dir);
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.worktree?.checkout_path)).toEqual([a]);
    await tabMove("T2", 0, socket);
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.worktree?.checkout_path)).toEqual([a]);
    release();
    expect(await worktreeRemove("S", true, socket)).toMatchObject({ type: "worktree_removed", path: a });
    expect(existsSync(join(b, "README.md"))).toBeTrue();
  }, 15_000);

  it("deletes no checkout added again at the path a row was first drawn at from a cached answer, though the delete names that path (#4211)", async () => {
    const { dir, repo, git } = repository();
    const a = join(dir, "a");
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "a", a).exitCode).toBe(0);
    const terminals = [terminal("t1", { cwd: a, labels: { "herdr.space": "X", "herdr.tab": "T0" } })];
    const find = (params: Record<string, unknown>) => terminals.find((entry) => entry.address === params["terminal"]) ?? (() => { throw new Error("no terminal"); })();
    const { socket, cores } = await labeling(terminals, {
      "terminal.list": () => ({ terminals, hidden_finished: 0 }), "terminal.get": find,
      "terminal.kill": (params) => Object.assign(find(params), { state: "finished" }),
      "terminal.rm": (params) => { terminals.splice(terminals.indexOf(find(params)), 1); return { removed: params["terminal"] }; },
      "events.subscribe": () => ({ channel: cores.at(-1)!.channel(), seq: 1, terminals: [] }),
    });
    // git answered for a's folder once, for another workspace
    expect((await sessionSnapshot(socket)).workspaces[0]?.worktree?.checkout_path).toBe(a);
    const answered = await nextLayout(socket);
    terminals.splice(0, 1, terminal("t2", { cwd: a, labels: { "herdr.space": "S", "herdr.tab": "T1" } }));
    // past the time that answer is kept, and git slow to answer again: S's row is drawn from the cached answer
    setSystemTime(new Date(Date.now() + 60_000));
    cleanups.push(() => { setSystemTime(); });
    const release = gitHeld(dir);
    const asked = (await sessionSnapshot(socket)).workspaces[0]!;
    expect([asked.workspace_id, asked.worktree?.checkout_path, typeof asked.worktree?.git_id]).toEqual(["S", a, "string"]);
    // the user opens Delete over that row; meanwhile the checkout is removed and another added at its path
    expect(git("-C", repo, "worktree", "remove", a).exitCode).toBe(0);
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "replacement", a).exitCode).toBe(0);
    release();
    // git answers again, and the next snapshot draws the row from that answer
    await answered.promise;
    const redrawn = (await sessionSnapshot(socket)).workspaces[0]!.worktree;
    expect([redrawn?.checkout_path, redrawn?.git_id === asked.worktree?.git_id]).toEqual([a, false]);
    // the delete confirmed over the first row is refused, here and on a server started since
    const confirmed = { expected_checkout: a, expected_git_id: asked.worktree!.git_id! };
    await expect(worktreeRemove("S", true, socket, confirmed)).rejects.toMatchObject({ code: "worktree_target_changed" });
    const restarted = await labeling(terminals);
    await expect(worktreeRemove("S", true, restarted.socket, confirmed)).rejects.toMatchObject({ code: "worktree_target_changed" });
    expect(existsSync(join(a, "README.md"))).toBeTrue();
    // one confirmed over the row as drawn now deletes the checkout that row shows
    expect(await worktreeRemove("S", true, socket, { expected_checkout: a, expected_git_id: redrawn!.git_id! })).toMatchObject({ type: "worktree_removed", path: a });
    expect(existsSync(a)).toBeFalse();
  }, 15_000);

  it("deletes no checkout added again at the path after git was asked again (#3890)", async () => {
    const { dir, repo, git } = repository();
    const linked = join(dir, "linked");
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "first", linked).exitCode).toBe(0);
    const { socket, cores } = await labeling([
      terminal("t1", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "T" } }),
      terminal("t2", { cwd: linked, labels: { "herdr.space": "W", "herdr.tab": "U" } }),
    ], { "events.subscribe": () => ({ channel: cores.at(-1)!.channel(), seq: 1, terminals: [] }) });
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.worktree?.checkout_path)).toEqual([repo, linked]);
    expect(git("-C", repo, "worktree", "remove", linked).exitCode).toBe(0);
    expect(git("-C", repo, "worktree", "add", "-q", "-b", "second", linked).exitCode).toBe(0);
    const asked = await nextLayout(socket);
    // past the time git's facts are kept: the next snapshot asks git again, and its new answer is told
    setSystemTime(new Date(Date.now() + 60_000));
    cleanups.push(() => { setSystemTime(); });
    await sessionSnapshot(socket);
    await asked.promise;
    await expect(worktreeRemove("W", true, socket)).rejects.toMatchObject({ code: "worktree_not_found" });
    expect(existsSync(join(linked, "README.md"))).toBeTrue();
  });

  it("waits on a slow git once per folder, and asks for a fresh snapshot when it answers (#3890)", async () => {
    const { dir, repo } = repository();
    const release = gitHeld(dir);
    const { socket, cores } = await living([terminal("t1", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "T" } })], {
      ...NO_DOC,
      "events.subscribe": () => ({ channel: cores.at(-1)!.channel(), seq: 1, terminals: [] }),
    });
    const facts = async () => (await sessionSnapshot(socket)).workspaces[0]?.worktree ?? null;
    expect(await facts()).toBeNull();
    // waited out once: the row is drawn flat at once while git has still not answered
    for (const _ of [1, 2]) {
      const began = performance.now();
      expect(await facts()).toBeNull();
      expect(performance.now() - began).toBeLessThan(1_000);
    }
    const updated = await nextLayout(socket);
    release();
    await updated.promise;
    expect(await facts()).toMatchObject({ checkout_path: repo, is_linked_worktree: false });
  }, 15_000);

  it("lists, makes and removes a worktree with a git before 2.36, whose worktree list has no -z", async () => {
    const { dir, git } = repository();
    // quotes and letters outside ASCII, which git escapes in other listings: this one names them as they are, by line too
    const repo = join(dir, '앱 "old" git');
    expect(Bun.spawnSync(["mv", join(dir, "app"), repo]).exitCode).toBe(0);
    expect(git("-C", repo, "worktree", "add", "-q", "--detach", join(dir, "detached")).exitCode).toBe(0);
    gitBefore236(dir);
    const { socket } = await labeling([terminal("t1", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "T" } })]);

    const listed = await worktreeList("S", socket);
    // the stand-in was the git asked, with -z first: a git that has it is never listed by line
    expect(existsSync(join(dir, "git-2.34", "git.rejected"))).toBeTrue();
    expect(listed.source).toMatchObject({ repo_root: repo, repo_name: '앱 "old" git', source_checkout_path: repo, source_workspace_id: "S" });
    expect(listed.worktrees).toEqual([
      expect.objectContaining({ path: repo, branch: "main", is_detached: false, is_linked_worktree: false, open_workspace_id: "S" }),
      expect.objectContaining({ path: join(dir, "detached"), branch: null, is_detached: true, is_linked_worktree: true, open_workspace_id: null }),
    ]);

    const checkout = join(dir, "made here");
    const created = await worktreeCreate({ workspaceId: "S", branch: "feature/x", path: checkout }, socket);
    expect(created).toMatchObject({ type: "worktree_created", worktree: { path: checkout, branch: "feature/x", is_linked_worktree: true } });
    expect((await worktreeList("S", socket)).worktrees.map((worktree) => [worktree.path, worktree.open_workspace_id])).toEqual([[repo, "S"], [join(dir, "detached"), null], [checkout, created.workspace.workspace_id]]);
    expect(await worktreeRemove(created.workspace.workspace_id, false, socket)).toMatchObject({ type: "worktree_removed", path: checkout });
    expect(existsSync(checkout)).toBeFalse();
  });

  it("refuses the listing of a git before 2.31, whose rev-parse answers are one line off", async () => {
    const { dir, repo } = repository();
    gitBefore236(dir, true);
    const { socket } = await labeling([terminal("t1", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "T" } })]);
    await expect(worktreeList("S", socket)).rejects.toMatchObject({ code: "worktree_list_failed", message: expect.stringContaining("older than 2.31") });
  });

  it("reads git's line listing of checkouts as its -z one, each path as it is", () => {
    const head = "HEAD 451973cecfbf57f3872e98c4314dffb0395fe352";
    const blocks = [
      ["worktree /srv/app.git", "bare"],
      ['worktree /home/u/앱 "old" git', head, "branch refs/heads/feature/x"],
      ["worktree /home/u/detached", head, "detached", "locked"],
      ["worktree /home/u/gone", head, "branch refs/heads/gone", "prunable gitdir file points to non-existent location"],
    ];
    const listing = (end: string) => blocks.map((block) => `${block.join(end)}${end}${end}`).join("");
    const checkouts = [
      { path: "/srv/app.git", branch: null, is_bare: true, is_detached: false, is_prunable: false },
      { path: '/home/u/앱 "old" git', branch: "feature/x", is_bare: false, is_detached: false, is_prunable: false },
      { path: "/home/u/detached", branch: null, is_bare: false, is_detached: true, is_prunable: false },
      { path: "/home/u/gone", branch: "gone", is_bare: false, is_detached: false, is_prunable: true },
    ];
    expect(parseCheckouts(listing("\0"))).toEqual(checkouts);
    expect(parseCheckouts(listing("\n"), "\n")).toEqual(checkouts);
  });

  it("opens a tab without refetching every pane or writing Git's inferred worktree as a label", async () => {
    const { repo } = repository();
    const { socket, runs, cores } = await living(Array.from({ length: 8 }, (_, i) => terminal(`t${i + 1}`, {
      cwd: repo, labels: { "herdr.space": "S", "herdr.tab": `T${i}` },
    })), NO_DOC);
    expect((await sessionSnapshot(socket)).workspaces[0]?.worktree?.checkout_path).toBe(repo);
    await tabCreate({ workspaceId: "S" }, socket, () => true);
    expect((runs[0]!["labels"] as Record<string, string>)["ovis.worktree"]).toBeUndefined();
    expect(cores[0]!.calls.map(call => call.method)).not.toContain("terminal.get");
  });

  it("rejects tab creation if the pane supplying the worktree label has since finished", async () => {
    const raw = JSON.stringify({ repo_key: "r", repo_name: "repo", repo_root: "/repo", checkout_path: "/repo", is_linked_worktree: false });
    const source = terminal("t1", { labels: { "herdr.space": "S", "herdr.tab": "A", "ovis.worktree": raw } });
    const { socket, runs } = await living([source], {
      ...NO_DOC, "terminal.get": () => ({ ...source, state: "finished" }),
    });
    await expect(tabCreate({ workspaceId: "S", cwd: "/elsewhere" }, socket, () => true)).rejects.toMatchObject({ code: "pane_not_found" });
    expect(runs).toHaveLength(0);
  });

  it("copies the current raw worktree label of the first valid source in displayed order", async () => {
    const label = (id: string) => JSON.stringify({ repo_key: "r", repo_name: "repo", repo_root: "/repo", checkout_path: "/repo", is_linked_worktree: false, git_id: id, extra: "kept" });
    const { socket, runs, cores } = await living([
      terminal("t1", { labels: { "herdr.space": "S", "herdr.tab": "A", "ovis.worktree": label("last") } }),
      terminal("t2", { labels: { "herdr.space": "S", "herdr.tab": "B", "ovis.worktree": "{}" } }),
      terminal("t3", { labels: { "herdr.space": "S", "herdr.tab": "C", "ovis.worktree": label("first") } }),
    ], {
      "terminal.get": ({ terminal: id }) => terminal(String(id), { labels: { "ovis.worktree": label("updated") } }),
      "doc.get": ({ name }) => ({ value: name === "ovis-layout" ? { schema: 1, workspaces: [{ id: "S", tabs: [{ id: "B" }, { id: "C" }, { id: "A" }] }] } : null, version: 1 }),
    });
    await tabCreate({ workspaceId: "S" }, socket);
    expect(runs[0]!["labels"]).toMatchObject({ "ovis.worktree": label("updated") });
    expect(cores[0]!.calls.filter(call => call.method === "terminal.get").map(call => call.params["terminal"])).toEqual(["t3"]);
  });

  it("keeps a renamed workspace's name on a new tab, so it stays when the tab it was given in closes", async () => {
    const { socket, runs } = await living([terminal("t1", { labels: { "herdr.space": "S", "herdr.tab": "T", "ovis.workspace": "Named" } })], NO_DOC);
    await tabCreate({ workspaceId: "S" }, socket);
    expect(runs[0]!["labels"]).toMatchObject({ "herdr.space": "S", "ovis.workspace": "Named" });
    await tabClose("T", socket);
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.label)).toEqual(["Named"]);
  });

  it("refuses to move a helper to Other terminals, where its parent's tab would still show it", async () => {
    const { socket } = await living([terminal("t1", { labels: { "herdr.space": "S", "herdr.tab": "T" } }), terminal("t2", { parent: "t1" }), terminal("t3")], NO_DOC);
    await expect(paneMoveToNewTab("t2", "hc-other", null, socket)).rejects.toMatchObject({ code: "unsupported" });
  });

  it("splits no pane on a core that keeps no documents", async () => {
    const { socket, runs } = await living([terminal("t1", { labels: { "herdr.space": "S", "herdr.tab": "T" } })], NO_DOC);
    await expect(herdrRpc("pane.split", { target_pane_id: "t1", direction: "right" }, socket)).rejects.toMatchObject({ code: "unsupported" });
    expect(runs).toEqual([]);
  });

  it("starts each shell in the user's terminal environment, under what the call asks for", async () => {
    const terminalEnv = { NO_COLOR: "", GH_TOKEN: "from-profile", TERM: "xterm-256color" };
    const { socket, runs } = await living([terminal("t1")], {}, { terminalEnv: async () => terminalEnv });
    await workspaceCreate({ cwd: "/work/web", label: "web" }, socket);
    await herdrRpc("workspace.create", { cwd: "/work/api", env: { GH_TOKEN: "asked" } }, socket);
    expect(runs.map((run) => run["env"])).toEqual([terminalEnv, { ...terminalEnv, GH_TOKEN: "asked" }]);
  });

  it("sends hc no env at all when there is none to give, as on Windows", async () => {
    const { socket, runs } = await living([terminal("t1")], {}, { terminalEnv: async () => ({}) });
    await workspaceCreate({ cwd: "/work/web", label: "web" }, socket);
    expect(runs[0]).not.toHaveProperty("env");
  });

  it("starts a new workspace as a kept shell labeled with a space and tab of its own, named as asked", async () => {
    const { socket, runs } = await living([terminal("t1")]);
    const created = await workspaceCreate({ cwd: "/work/web", label: "web" }, socket);
    const labels = runs[0]!["labels"] as Record<string, string>;
    expect(runs[0]).toMatchObject({ keep: true, cwd: "/work/web" });
    expect(labels["herdr.space"]).toMatch(/^ovis-/);
    expect(labels["herdr.tab"]).toMatch(/^ovis-/);
    expect(labels["ovis.workspace"]).toBe("web");
    // nothing has finished in a terminal a client starts (herdr-app docs/labels.md)
    expect(labels["herdr.seen"]).toBe("0");
    expect(created.workspace).toMatchObject({ workspace_id: labels["herdr.space"], label: "web" });
    expect(created.tab).toMatchObject({ tab_id: labels["herdr.tab"], workspace_id: labels["herdr.space"] });
    expect(created.root_pane).toMatchObject({ pane_id: "t2", terminal_id: "t2", tab_id: labels["herdr.tab"] });
  });

  it("starts a new tab in the app's space, where that space's first pane works, and one in Other terminals on its own", async () => {
    const { socket, runs } = await living([terminal("t1", { cwd: tmpdir() })]);
    const tab = await tabCreate({ workspaceId: "s1", label: "logs" }, socket);
    expect(runs[0]).toMatchObject({ keep: true, cwd: tmpdir() });
    expect(runs[0]!["labels"]).toMatchObject({ "herdr.space": "s1", "ovis.tab": "logs" });
    expect(tab.tab).toMatchObject({ workspace_id: "s1", label: "logs" });
    expect(tab.root_pane.pane_id).toBe("t2");
    await tabCreate({ workspaceId: "hc-other" }, socket);
    expect(runs[1]!["labels"]).toEqual({ "herdr.seen": "0" });
    await expect(tabCreate({ workspaceId: "nope" }, socket)).rejects.toMatchObject({ code: "workspace_not_found" });
  });

  it("starts a new tab at this PC's home when the folder the space's first pane worked in is gone", async () => {
    const { socket, runs } = await living([terminal("t1", { cwd: "/nonexistent/removed-worktree" })]);
    await tabCreate({ workspaceId: "s1" }, socket);
    expect(runs[0]!["cwd"]).toBe(homedir());
  });

  it("closes a pane, a tab or a workspace by ending each of its terminals and removing its record", async () => {
    const { socket, ends } = await living([terminal("t1"), terminal("t2", { labels: { "herdr.space": "s1", "herdr.tab": "s1t2" } }), terminal("t3")]);
    await paneClose("t3", socket);
    expect(ends).toEqual(["kill t3", "rm t3"]);
    await tabClose("s1t2", socket);
    expect(ends.slice(2)).toEqual(["kill t2", "rm t2"]);
    await workspaceClose("s1", socket);
    expect(ends.slice(4)).toEqual(["kill t1", "rm t1"]);
    expect((await sessionSnapshot(socket)).panes).toEqual([]);
    await expect(paneClose("t9", socket)).rejects.toMatchObject({ code: "pane_not_found" });
  });

  it("closes a tab's terminal the Herdr app holds hidden along with the rest", async () => {
    const layout = { spaces: [{ id: "s1", name: "api", tabs: [{ id: "s1t1", name: "", root: { type: "row", id: "r", children: [
      { type: "block", id: "b1", content: { terminal: "t1" } }, { type: "block", id: "b3", hidden: true, content: { terminal: "t3" } },
    ] } }] }] };
    const { socket, ends } = await living([terminal("t1"), terminal("t3")], { "doc.get": (params) => ({ value: params["name"] === "herdr-app" ? layout : null, version: 1 }) });
    await tabClose("s1t1", socket);
    expect(ends.sort()).toEqual(["kill t1", "kill t3", "rm t1", "rm t3"]);
  });

  it("closes only a tab's own terminal when labels name the same ids in other spaces", async () => {
    const { socket, ends } = await living([
      terminal("t1"),
      terminal("t5", { labels: { "herdr.space": "S", "herdr.tab": "T" } }),
      terminal("t6", { labels: { "herdr.space": "T" } }),
      terminal("t7", { labels: { "herdr.space": "Y", "herdr.tab": "T" } }),
    ]);
    await tabClose("T", socket);
    expect(ends).toEqual(["kill t5", "rm t5"]);
  });

  it("refuses to close Other terminals as a whole: its jobs and agents' workers are no workspace's", async () => {
    const { socket, ends } = await living([terminal("t1"), terminal("t5")]);
    await expect(workspaceClose("hc-other", socket)).rejects.toMatchObject({ code: "unsupported" });
    expect(ends).toEqual([]);
  });

  it("ends every terminal of a closed workspace at once, and answers a failure only after trying them all", async () => {
    const kills: string[] = [];
    const held = Promise.withResolvers<void>();
    const terminals = [terminal("t1"), terminal("t2", { labels: { "herdr.space": "s1", "herdr.tab": "s1t2" } })];
    const { socket } = await setup(terminals, {
      "terminal.kill": (params) => {
        kills.push(String(params["terminal"]));
        if (kills.length === 2) held.resolve();
        if (params["terminal"] === "t1") throw new Error("kill refused");
        return {};
      },
      "terminal.rm": () => ({}),
    });
    await expect(workspaceClose("s1", socket)).rejects.toMatchObject({ message: expect.stringContaining("kill refused") });
    await held.promise;
    expect(kills.sort()).toEqual(["t1", "t2"]);
  });
});

describe("herdr-core adapter, agents", () => {
  /** A core whose panes run POSIX shells, whatever this PC is: what runs in them is hc's to say, never a process table's. */
  const posix = (terminals: HcTerminal[], extra: Record<string, Handler> = {}, platform: NodeJS.Platform = "linux") => setup(terminals, extra, undefined, undefined, { platform, processTable: () => { throw new Error("no process table off Windows"); } });

  it("starts an agent by typing its kind and quoted arguments into the pane's idle shell, and answers once it is in front", async () => {
    const shell = { pid: 10, name: "bash" };
    const agent = { pid: 11, name: "claude" };
    const record = terminal("t1", { cols: 90, rows: 20, pid: 10, argv: ["/bin/bash"], foreground: shell });
    const { socket, cores } = await posix([record], {
      "terminal.get": () => ({ ...record, foreground: cores[0]!.typed.length > 0 ? agent : shell }),
    });
    await agentStart({ name: "claude-1", kind: "claude", paneId: "t1", args: ["--model", "it's big"] }, socket);
    const core = cores[0]!;
    expect(core.calls.find((call) => call.method === "terminal.attach")?.params).toMatchObject({ terminal: "t1", cols: 90, rows: 20 });
    expect(core.typed.map((write) => write.text).join("")).toBe("\u0015'claude' '--model' 'it'\\''s big'\r");
    const methods = core.calls.map((call) => call.method);
    expect(methods.lastIndexOf("terminal.get")).toBeGreaterThan(methods.indexOf("terminal.attach"));
  });

  const shellPid = 1258420;
  const jobPid = shellPid + 1;
  const childPid = shellPid + 2;
  const codexJob = ["/usr/bin/codex", "--no-daemon"];
  const owner = { pid: shellPid, argv: ["/bin/bash"] };
  const idle = { pid: shellPid, name: "bash", argv: owner.argv };
  function jobInProc(argv: readonly string[], { direct = false, tty = 34840, session = shellPid, stale = false, state = "S", wrapped = false } = {}) {
    const pid = direct ? shellPid : jobPid;
    let ownerReads = 0;
    const stat = (p: number, name: string, parent: number, group: number, sid: number, birth: number, s: string) =>
      `${p} (${name}) ${s} ${parent} ${group} ${sid} ${tty} ${pid} ${"0 ".repeat(13)}${birth} 0`;
    const original = fs.readFileSync;
    const read = spyOn(fs, "readFileSync").mockImplementation(((...args: Parameters<typeof original>) => {
      if (args[0] === `/proc/${shellPid}/stat`) return stat(shellPid, direct ? "codex" : "bash", 100, shellPid, shellPid, 123 + (stale ? ownerReads++ : 0), "S");
      if (args[0] === `/proc/${pid}/stat`) return stat(pid, wrapped ? "sh" : "codex", shellPid, pid, session, 124, state);
      if (args[0] === `/proc/${pid}/cmdline`) return (wrapped ? ["sh", "-c", "launcher"] : argv).join("\0") + "\0";
      if (wrapped) {
        if (args[0] === `/proc/${childPid}/stat`) return stat(childPid, "codex", pid, pid, session, 125, state);
        if (args[0] === `/proc/${childPid}/cmdline`) return argv.join("\0") + "\0";
        if (args[0] === `/proc/${pid}/task/${pid}/children`) return `${childPid} `;
        if (typeof args[0] === "string" && args[0].endsWith("/children")) return "";
      }
      return original(...args);
    }) as typeof original);
    cleanups.push(() => { read.mockRestore(); });
    if (wrapped) {
      const readdir = fs.readdirSync;
      const tasks = spyOn(fs, "readdirSync").mockImplementation(((...args: Parameters<typeof readdir>) => {
        const match = /^\/proc\/(\d+)\/task$/u.exec(String(args[0]));
        return match ? [match[1]!] : readdir(...args);
      }) as typeof readdir);
      cleanups.push(() => { tasks.mockRestore(); });
    }
    return read;
  }

  it("confirms a local launch before Codex reports anything and refreshes the roster", async () => {
    jobInProc(codexJob);
    const quiet = terminal("t1", owner);
    const ready = { ...quiet, foreground: idle };
    let looks = 0;
    let started = false;
    const { socket, cores } = await posix([ready], {
      "events.subscribe": () => ({ channel: cores[0]!.channel(), seq: 1, terminals: [ready] }),
      "terminal.get": () => {
        if (!started) return ready;
        if (++looks === 3) setSystemTime(new Date(Date.now() + 10_001));
        return quiet;
      },
      "terminal.list": () => ({ terminals: [started ? quiet : ready], hidden_finished: 0 }),
    });
    cleanups.push(() => { setSystemTime(); });
    expect(sidebarAgents(await sessionSnapshot(socket))).toEqual([]);
    cores[0]!.onTyped = () => { started = true; };
    const listening = Promise.withResolvers<void>();
    const refreshed = Promise.withResolvers<void>();
    const events = subscribeEvents([{ type: "layout.updated" }], {
      onStarted: () => listening.resolve(), onEvent: (frame) => { if (frame.event === "layout.updated") refreshed.resolve(); }, onClose() {},
    }, socket);
    cleanups.push(() => events.close());
    await listening.promise;
    expect(await agentStart({ name: "codex-1", kind: "codex", paneId: "t1" }, socket)).toMatchObject({ type: "agent_started" });
    await refreshed.promise;
    expect(sidebarAgents(await sessionSnapshot(socket)).map((row) => row.canonicalAgent)).toEqual(["codex"]);
    expect(cores[0]!.typed.map((write) => write.text)).toEqual(["\u0015'codex'\r"]);
  });

  it("does not confirm the launch when hc replaces the terminal during foreground verification", async () => {
    jobInProc(codexJob);
    const ready = { ...terminal("t1", { ...owner, foreground: idle }), created_ms: 1, identity: "first" };
    let looks = 0;
    const { socket, cores } = await posix([ready], {
      "terminal.get": () => {
        if (!cores[0]?.typed.length) return ready;
        if (++looks === 3) setSystemTime(new Date(Date.now() + 10_001));
        return { ...ready, foreground: null, ...(looks > 1 ? { created_ms: 2, identity: "replacement" } : {}) };
      },
    });
    cleanups.push(() => { setSystemTime(); });
    await expect(agentStart({ name: "codex-1", kind: "codex", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "agent_start_failed" });
    expect(looks).toBe(2);
  });

  it.each(["shell", "direct", "wrapped"])("shows unreported foreground Codex without authorizing writes or session binding (%s)", async (launch) => {
    const direct = launch === "direct";
    const read = jobInProc(codexJob, { direct, wrapped: launch === "wrapped" });
    const { socket, cores } = await posix([terminal("t1", direct ? { ...owner, argv: codexJob } : owner)]);
    const snapshot = await sessionSnapshot(socket);
    expect(sidebarAgents(snapshot).map((row) => [row.pane.pane_id, row.canonicalAgent, row.agent?.agent_status])).toEqual([["t1", "codex", "unknown"]]);
    expect(snapshot.agents[0]?.agent_session).toBeUndefined();
    // The display-only agent is not an addressable conversation on the agent RPCs.
    await expect(agentGet("t1", socket)).rejects.toMatchObject({ code: "agent_not_found" });
    expect((await paneProcessInfo("t1", socket))?.foreground_processes).toEqual([]);
    await expect(agentPrompt("t1", "first message", socket)).rejects.toMatchObject({ code: "agent_not_found" });
    expect(cores.flatMap((core) => core.typed)).toEqual([]);
    expect(cores.flatMap((core) => core.calls).some((call) => call.method === "terminal.send")).toBe(false);
    read.mockRestore();
    expect(sidebarAgents(await sessionSnapshot(socket))).toEqual([]);
  });

  it.each([0, 1, "stale"] as const)("shows Codex startup trust as a permission and handles answer %s", async (choice) => {
    jobInProc(codexJob);
    let text = CODEX_STARTUP_TRUST.replace("Back to Agent Command Center", "Go back to Agent Command Center");
    const keysSent: unknown[] = [];
    const record = terminal("t1", owner);
    const { socket, cores } = await posix([record], {
      hello: () => ({ version: "0.1.23", features: [AUTOMATIC_INPUT_FEATURE] }),
      "terminal.attach": () => ({ channel: cores.at(-1)!.channel(), terminal: record, automatic_input: true }),
      "terminal.read": () => ({ text, complete: true, how: "screen" }),
      "terminal.keys": ({ keys }) => {
        keysSent.push(keys);
        if (Array.isArray(keys) && keys[0] === "down") text = text.replace("› 1.", "  1.").replace("  2.", "› 2.");
        return { turn: 0 };
      },
    });
    const previous = process.env["HERDR_SOCKET"];
    process.env["HERDR_SOCKET"] = socket;
    cleanups.push(() => {
      if (previous === undefined) delete process.env["HERDR_SOCKET"];
      else process.env["HERDR_SOCKET"] = previous;
    });
    const openCodeState = new OpenCodePromptState();
    const { panes } = await sessionSnapshot(socket);
    expect(await waitingCard(panes[0]!, panes, { openCodeState, ompLookups: new Map() })).toMatchObject({ kind: "permission" });
    const url = new URL("http://localhost/api/pane/prompt?pane_id=t1");
    const read = await handlePromptRequest(new Request(url), url, { openCodeState });
    const { prompt } = await read!.json() as { prompt: { kind: string; title: string; id: string } };
    expect(prompt).toMatchObject({ kind: "approval", title: "Trust this folder?" });
    expect(keysSent).toEqual([]);
    expect(cores.flatMap((core) => [...core.typed, ...core.automatic])).toEqual([]);
    const post = new URL("/api/pane/prompt/answer", url);
    if (choice === "stale") text += "\n› Ask Codex to do anything\n";
    const body = JSON.stringify({ pane_id: "t1", prompt_id: prompt.id, option_index: choice === 1 ? 1 : 0 });
    const reply = await handlePromptRequest(new Request(post, { method: "POST", body }), post, { openCodeState });
    expect(reply?.status).toBe(choice === "stale" ? 409 : 200);
    expect(keysSent).toEqual(choice === 1 ? [["down"]] : []);
    expect(cores.flatMap((core) => core.automatic.map(({ text }) => text))).toEqual(choice === "stale" ? [] : ["\r"]);
    expect(cores.flatMap((core) => core.typed)).toEqual([]);
  });

  it.each(["darwin", "win32"] as const)("does not read the local Linux job for %s", async (platform) => {
    const read = jobInProc(codexJob);
    const { socket } = await posix([terminal("t1", owner)], {}, platform);
    expect(sidebarAgents(await sessionSnapshot(socket))).toEqual([]);
    expect(read.mock.calls.some(([path]) => String(path).startsWith(`/proc/${shellPid}/`))).toBe(false);
  });

  it.each([
    { argv: ["codex", "exec", "task"] },
    { argv: ["codex", "exec", "task"], wrapped: true },
    { argv: ["codex", "app-server"] },
    { argv: ["codex", "--remote=unix:///tmp/codex.sock"] },
    { argv: ["codex", "resume", "--remote", "unix:///tmp/codex.sock"] },
    { argv: ["codex", "proto"] },
    { argv: ["codex", "responses-api-proxy"] },
    { argv: ["codex", "--help"] },
    { argv: ["codex", "resume", "--help"] },
    { argv: ["bash"], direct: true },
    { argv: ["echo", "codex"] },
    { argv: codexJob, tty: 0 },
    { argv: codexJob, session: shellPid + 10 },
    { argv: codexJob, stale: true },
    { argv: codexJob, state: "Z" },
  ])("leaves an unverified or noninteractive job off the roster: %j", async ({ argv, ...proc }) => {
    jobInProc(argv, proc);
    const { socket } = await posix([terminal("t1", owner)]);
    expect(sidebarAgents(await sessionSnapshot(socket))).toEqual([]);
    await expect(agentGet("t1", socket)).rejects.toMatchObject({ code: "agent_not_found" });
  });

  it.each([...SUPPORTED_AGENT_KINDS])("keeps reported %s and never infers it from an unreported shell's title", async (kind) => {
    const records = [terminal("t1", { ...owner, status: { app: kind, state: "working" } }), terminal("t2", { ...owner, title: kind })];
    jobInProc(idle.argv, { direct: true });
    const { socket } = await posix(records);
    expect(sidebarAgents(await sessionSnapshot(socket)).map((row) => [row.pane.pane_id, row.canonicalAgent])).toEqual([["t1", kind]]);
  });

  it("types a launcher Ovis wrote in place of the agent's command, and answers once the agent it starts is in front", async () => {
    const shell = { pid: 10, name: "bash" };
    const record = terminal("t1", { cols: 90, rows: 20, pid: 10, argv: ["/bin/bash"], foreground: shell });
    const { socket, cores } = await posix([record], {
      "terminal.get": () => ({ ...record, foreground: cores[0]!.typed.length > 0 ? { pid: 12, name: "codex" } : shell }),
    });
    await agentStart({ name: "codex-1", kind: "codex", paneId: "t1", args: ["--model", "m"], program: "/tmp/ovis-codex-x/launch" }, socket);
    expect(cores[0]!.typed.map((write) => write.text).join("")).toBe("\u0015'/tmp/ovis-codex-x/launch'\r");
    await expect(agentStart({ name: "codex-1", kind: "codex", paneId: "t1", program: "launch" }, socket)).rejects.toMatchObject({ code: "invalid_params" });
  });

  it("types the agent's own file in place of its name with its args, as an alias the quoted name would not expand to (#3727)", async () => {
    const shell = { pid: 10, name: "zsh" };
    const record = terminal("t1", { cols: 90, rows: 20, pid: 10, argv: ["-zsh"], foreground: shell });
    const { socket, cores } = await posix([record], {
      "terminal.get": () => ({ ...record, foreground: cores[0]!.typed.length > 0 ? { pid: 12, name: "node", argv: ["node", "/Users/me/.claude/local/node_modules/.bin/claude"] } : shell }),
    });
    await agentStart({ name: "claude-1", kind: "claude", paneId: "t1", args: ["--model", "m"], agentProgram: "/Users/me/.claude/local/claude" }, socket);
    expect(cores[0]!.typed.map((write) => write.text).join("")).toBe("\u0015'/Users/me/.claude/local/claude' '--model' 'm'\r");
    await expect(agentStart({ name: "claude-1", kind: "claude", paneId: "t1", agentProgram: "claude" }, socket)).rejects.toMatchObject({ code: "invalid_params" });
  });

  it("counts an agent run through its interpreter as started, and a shell's command-not-found handler as a failed start", async () => {
    const shell = { pid: 10, name: "bash" };
    async function sequence(after: { pid: number; name: string; argv?: string[] }[]) {
      const record = terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: shell });
      let seen = 0;
      const { socket, cores } = await posix([record], {
        "terminal.get": () => ({ ...record, foreground: cores[0]?.typed.length ? after[Math.min(seen++, after.length - 1)] : shell }),
      });
      return socket;
    }
    const started = await sequence([{ pid: 11, name: "node", argv: ["node", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"] }]);
    await agentStart({ name: "claude-1", kind: "claude", paneId: "t1" }, started);
    const missing = await sequence([{ pid: 12, name: "python3", argv: ["/usr/bin/python3", "/usr/lib/command-not-found", "--", "amp"] }, shell]);
    await expect(agentStart({ name: "amp-1", kind: "amp", paneId: "t1" }, missing)).rejects.toMatchObject({ code: "agent_start_failed" });
  });

  it("closes the attach without typing when the runtime changes while the launch opens it", async () => {
    const shell = { pid: 10, name: "bash" };
    const record = terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: shell });
    let current = true;
    const { socket, cores } = await posix([record], {
      "terminal.attach": () => { current = false; return { channel: 1, terminal: record }; },
    });
    const starting = inputController.startAgent(ovisWriter("agent"), { name: "claude-1", kind: "claude", paneId: "t1", timeoutMs: 2_000 }, socket, () => current);
    await expect(starting).rejects.toMatchObject({ code: "cancelled" });
    expect(cores[0]!.typed).toEqual([]);
    expect(cores[0]!.closed).toEqual([1]);
  });

  it("looks at the shell only once the write gate let the start go: a program the lease holder started meanwhile gets no line (r4 H2)", async () => {
    const shell = { pid: 10, name: "bash" };
    const record = terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: shell });
    let front: { pid: number; name: string } = shell;
    const { socket, cores } = await posix([record], { "terminal.get": () => ({ ...record, foreground: front }) });
    const revoked = Promise.withResolvers<void>();
    let seq = 0;
    typingLeases.request("t1", "holder", (frame) => {
      if (frame.type === "lease-grant") seq = frame.seq;
      if (frame.type === "lease-revoke") revoked.resolve();
    });
    try {
      const starting = inputController.startAgent(ovisWriter("agent"), { name: "claude-1", kind: "claude", paneId: "t1", timeoutMs: 2_000 }, socket);
      await revoked.promise;
      // the holder runs vim in that shell, then gives the lease back
      front = { pid: 12, name: "vim" };
      typingLeases.ack("t1", "holder", seq);
      await expect(starting).rejects.toMatchObject({ code: "agent_pane_busy" });
      expect(cores.flatMap((core) => core.typed)).toEqual([]);
    } finally {
      typingLeases.release("t1", "holder", seq);
    }
  });

  it("waits past programs a login shell still loading its rc files runs in front, before it reads the typed line (#5061)", async () => {
    const shell = { pid: 10, name: "zsh" };
    const record = terminal("t1", { pid: 10, argv: ["-zsh"], foreground: shell });
    const loading = [{ pid: 12, name: "conda", argv: ["/opt/miniconda3/bin/conda", "shell.zsh", "hook"] }, shell, { pid: 13, name: "git", argv: ["git", "-C", "/Users/me/src/claude-tools", "status"] }, shell];
    const after = [...loading, { pid: 14, name: "claude" }];
    let seen = 0;
    const { socket, cores } = await posix([record], {
      "terminal.get": () => ({ ...record, foreground: cores[0]?.typed.length ? after[Math.min(seen++, after.length - 1)] : shell }),
    }, "darwin");
    await expect(agentStart({ name: "claude-1", kind: "claude", paneId: "t1" }, socket)).resolves.toMatchObject({ type: "agent_started", pane_id: "t1" });
    expect(seen).toBe(after.length);
    // a handler that names the command inside one argument still ends the start at once
    const handler = [{ pid: 12, name: "zsh", argv: ["/usr/local/bin/notfound", "zsh: command not found: amp"] }, shell];
    let looks = 0;
    const missing = await posix([record], {
      "terminal.get": () => ({ ...record, foreground: missing.cores[0]?.typed.length ? handler[Math.min(looks++, handler.length - 1)] : shell }),
    }, "darwin");
    await expect(agentStart({ name: "amp-1", kind: "amp", paneId: "t1" }, missing.socket)).rejects.toMatchObject({ code: "agent_start_failed" });
    expect(looks).toBe(2);
  });

  it("confirms installer-launched Hermes on macOS even when hc names the process Python", async () => {
    const shell = { pid: 10, name: "zsh", argv: ["/bin/zsh"] };
    const record = terminal("t1", { pid: 10, argv: shell.argv, foreground: shell });
    const launcher = { pid: 11, name: "Python", argv: [...hermesLauncherArgv] };
    let checks = 0;
    const { socket, cores } = await posix([record], {
      "terminal.get": () => ({ ...record, foreground: cores[0]?.typed.length && checks++ === 0 ? launcher : shell }),
    }, "darwin");
    await expect(agentStart({ name: "hermes-1", kind: "hermes", paneId: "t1" }, socket)).resolves.toMatchObject({ type: "agent_started", pane_id: "t1" });
  });

  it.each([
    ["cmd", "cmd", { pid: 11, name: "command-code", argv: ["command-code"] }],
    ["cursor", "cursor-agent", { pid: 11, name: "cursor-agent" }],
    ["kiro", "kiro-cli", { pid: 11, name: "kiro-cli" }],
  ] as const)("starts %s with %s and recognizes the foreground process", async (kind, command, agent) => {
    const shell = { pid: 10, name: "bash" };
    const record = terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: shell });
    const { socket, cores } = await posix([record], {
      "terminal.get": () => ({ ...record, foreground: cores[0]?.typed.length ? agent : shell }),
    });
    await expect(agentStart({ name: `${kind}-1`, kind, paneId: "t1" }, socket)).resolves.toMatchObject({ type: "agent_started" });
    expect(cores[0]!.typed.map((write) => write.text).join("")).toBe(`\u0015'${command}'\r`);
  });

  it("lets what is typed after a start reach the pane while the start waits for its agent", async () => {
    const shell = { pid: 10, name: "bash" };
    const record = terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: shell });
    let agentUp = false;
    const ready = await posix([record], { "terminal.get": () => ({ ...record, foreground: agentUp ? { pid: 11, name: "claude" } : shell }) });
    const starting = agentStart({ name: "claude-1", kind: "claude", paneId: "t1" }, ready.socket);
    let started = false;
    void starting.then(() => { started = true; });
    await paneSendText("t1", "hi", ready.socket);
    expect(ready.cores[0]!.typed.map((write) => write.text)).toContain("hi");
    expect(started).toBe(false);
    agentUp = true;
    await starting;
  });

  it("refuses a pane with a program in front, a kind that is no command, and an argument with a control character", async () => {
    const { socket, cores } = await posix([terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: { pid: 12, name: "vim" } })]);
    await expect(agentStart({ name: "x", kind: "claude", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "agent_pane_busy" });
    await expect(agentStart({ name: "x", kind: "rm -rf /", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "invalid_params" });
    await expect(agentStart({ name: "x", kind: "claude", paneId: "t1", args: ["a\u0015touch /tmp/x\r"] }, socket)).rejects.toMatchObject({ code: "invalid_params" });
    await expect(agentStart({ name: "x", kind: "claude", paneId: "t9" }, socket)).rejects.toMatchObject({ code: "pane_not_found" });
    expect(cores[0]!.typed).toEqual([]);
  });

  it.each([
    { argv: ["codex", "explain this code"], found: true },
    { argv: ["/usr/bin/codex", "resume", "--last"], found: true },
    { argv: ["codex", "--", "review"], found: true },
    { argv: ["codex", "--remote", "unix:///another/store"], found: false },
    { argv: ["codex", "--remote=unix:///another/store"], found: false },
    { argv: ["codex", "--", "--remote"], found: true },
    { argv: ["codex", "-C", "review"], found: true },
    { argv: ["codex", "--cd", "review", "exec", "task"], found: false },
    { argv: ["codex", "--profile", "review", "resume", "--last"], found: true },
    { argv: ["codex", "review"], found: false },
    { argv: ["bash"], found: false },
    { argv: ["codex", "app-server", "--listen", "unix:///tmp/test"], found: false },
    { argv: ["codex", "-m", "gpt-5", "exec", "task"], found: false },
  ])("checks the foreground of a terminal hc started directly with $argv", async ({ argv: command, found }) => {
    const argv = [...command];
    const pid = 1258422;
    const { socket } = await posix([terminal("t1", { pid, argv, status: { app: "codex", state: "done" } })]);
    const original = fs.readFileSync;
    const read = spyOn(fs, "readFileSync").mockImplementation(((...args: Parameters<typeof original>) => {
      if (args[0] === `/proc/${pid}/stat`) return `${pid} (${argv[0]}) S 1256246 ${pid} ${pid} 34840 ${pid} ${"0 ".repeat(13)}123 0`;
      if (args[0] === `/proc/${pid}/cmdline`) return argv.join("\0") + "\0";
      return original(...args);
    }) as typeof original);
    try {
      const info = await paneProcessInfo("t1", socket);
      expect(info?.foreground_processes?.map(row => [row.pid, row.argv])).toEqual(found ? [[pid, argv]] : []);
    } finally { read.mockRestore(); }
  });

  // hc 0.1.21 runs a template's `command:` as `sh -c "<line>"`: dash stays in front and the agent is its child (#4052)
  it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("names the program a template's shell runs below it, and nothing below any other program in front", async () => {
    const line = "cat; true";
    const shell = Bun.spawn(["sh", "-c", line], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    try {
      // cat echoing a line proves the shell's child has become cat: a forked child not yet exec'd is still named sh
      await shell.stdin.write("started\n");
      await shell.stdin.flush();
      const output = shell.stdout.getReader();
      let echoed = "";
      while (!echoed.includes("started\n")) {
        const { done, value } = await output.read();
        if (done) throw new Error(`the template's shell ended before its child echoed, after ${JSON.stringify(echoed)}`);
        echoed += new TextDecoder().decode(value);
      }
      const { socket } = await posix([
        terminal("t1", { pid: shell.pid, argv: ["sh", "-c", line], foreground: { pid: shell.pid, name: "sh", argv: ["sh", "-c", line] } }),
        terminal("t2", { pid: shell.pid, argv: ["agent"], foreground: { pid: shell.pid, name: "agent", argv: ["agent"] } }),
      ]);
      const info = await paneProcessInfo("t1", socket);
      expect(info?.foreground_processes?.map(({ name, argv }) => [name, argv])).toEqual([["sh", ["sh", "-c", line]], ["cat", ["cat"]]]);
      expect((await paneProcessInfo("t2", socket))?.foreground_processes?.map(({ name }) => name)).toEqual(["agent"]);
    } finally { shell.kill("SIGKILL"); }
  });

  it("types into no pane whose own program is not a shell, even with that program in front of itself", async () => {
    // a terminal the app started as a program: hc reports it in front of itself, like a shell
    const { socket, cores } = await posix([
      terminal("t1", { pid: 10, argv: ["claude"], foreground: { pid: 10, name: "claude", argv: ["claude"] } }),
      // a template or a line: dash runs it as its child and stays in front under its own pid
      terminal("t2", { pid: 20, argv: ["sh", "-c", "claude"], foreground: { pid: 20, name: "sh", argv: ["sh", "-c", "claude"] } }),
    ]);
    await expect(agentStart({ name: "x", kind: "codex", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "agent_pane_unsupported" });
    await expect(agentStart({ name: "y", kind: "codex", paneId: "t2" }, socket)).rejects.toMatchObject({ code: "agent_pane_unsupported" });
    expect(cores[0]!.typed).toEqual([]);
  });

  it("types into no shell that exec'd a non-plain shell, and checks fish's quoting on the shell in front", async () => {
    const { socket, cores } = await posix([
      terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: { pid: 10, name: "bash", argv: ["bash", "-c", "read line"] } }),
      terminal("t2", { pid: 20, argv: ["/bin/bash"], foreground: { pid: 20, name: "fish", argv: ["fish"] } }),
    ]);
    await expect(agentStart({ name: "x", kind: "claude", paneId: "t1", timeoutMs: 300 }, socket)).rejects.toMatchObject({ code: "agent_pane_busy" });
    await expect(agentStart({ name: "y", kind: "claude", paneId: "t2", args: ["C:\\dir"] }, socket)).rejects.toMatchObject({ code: "invalid_params" });
    expect(cores[0]!.typed).toEqual([]);
  });

  it("refuses a backslash fish would read differently", async () => {
    const fish = { pid: 20, name: "fish", argv: ["/usr/bin/fish"] };
    const { socket, cores } = await posix([terminal("t2", { pid: 20, argv: ["/usr/bin/fish"], foreground: fish })]);
    await expect(agentStart({ name: "x", kind: "claude", paneId: "t2", args: ["C:\\dir"] }, socket)).rejects.toMatchObject({ code: "invalid_params" });
    expect(cores[0]!.typed).toEqual([]);
  });

  it("starts in a login shell", async () => {
    const login = { pid: 10, name: "zsh", argv: ["-zsh", "-l"] };
    const record = terminal("t1", { pid: 10, argv: ["-zsh", "-l"], foreground: login });
    const holder: { cores: FakeCore[] } = { cores: [] };
    const ready = await posix([record], { "terminal.get": () => ({ ...record, foreground: holder.cores[0]?.typed.length ? { pid: 11, name: "claude" } : login }) });
    holder.cores = ready.cores;
    await agentStart({ name: "y", kind: "claude", paneId: "t1" }, ready.socket);
    expect(ready.cores[0]!.typed.map((write) => write.text).join("")).toBe("\u0015'claude'\r");
  });

  it("takes a program for a shell by its exact name off Windows: in another case, as an .exe or after a backslash it is none", async () => {
    const panes = [["/bin/BASH", "agent_pane_unsupported"], ["Zsh", "agent_pane_unsupported"], ["bash.exe", "agent_pane_unsupported"], ["/opt/odd\\bash", "agent_pane_unsupported"], ["/usr/bin/pwsh", "agent_pane_unsupported"], ["cmd.exe", "agent_pane_unsupported"], ["/bin/bash", "agent_pane_busy"], ["-zsh", "agent_pane_busy"]] as const;
    for (const platform of ["linux", "darwin"] as const) {
      for (const [program, code] of panes) {
        const { socket, cores } = await posix([terminal("t1", { pid: 10, argv: [program], foreground: { pid: 12, name: "vim" } })], {}, platform);
        await expect(agentStart({ name: "x", kind: "claude", paneId: "t1" }, socket)).rejects.toMatchObject({ code });
        expect(cores[0]!.typed).toEqual([]);
      }
    }
  });

  it("reads a program's path at a / alone and in its own case off Windows, and types the same line on macOS", async () => {
    for (const [name, started] of [["/opt/claude/run", true], ["/opt/Claude/run", false], ["C:\\tools\\claude.exe", false]] as const) {
      const shell = { pid: 10, name: "bash" };
      const record = terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: shell });
      const holder: { cores: FakeCore[]; looks: number } = { cores: [], looks: 0 };
      const ready = await posix([record], { "terminal.get": () => ({ ...record, foreground: !holder.cores[0]?.typed.length ? shell : holder.looks++ === 0 ? { pid: 11, name } : shell }) }, "darwin");
      holder.cores = ready.cores;
      const start = agentStart({ name: "x", kind: "claude", paneId: "t1" }, ready.socket);
      if (started) await start;
      else await expect(start).rejects.toMatchObject({ code: "agent_start_failed" });
      expect(ready.cores[0]!.typed.map((write) => write.text).join("")).toBe("\u0015'claude'\r");
    }
  });

  it("types into no shell that has become another program with exec, its pid unchanged", async () => {
    const { socket, cores } = await posix([terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: { pid: 10, name: "claude", argv: ["claude"] } })]);
    await expect(agentStart({ name: "x", kind: "codex", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "agent_pane_busy" });
    expect(cores[0]!.typed).toEqual([]);
  });

  it("offers the agents Ovis knows by kind, leaving the ones Ovis starts itself to the server", async () => {
    const { socket } = await setup([terminal("t1")]);
    const kinds = (await agentManifests(socket)).manifests.map((manifest) => manifest.agent);
    expect(kinds).toContain("claude");
    expect(kinds).toContain("codex");
    expect(kinds).not.toContain("omo");
    expect(kinds).toContain("cmd");
  });

  it("starts Command Code and names the pane from its process title", async () => {
    const shell = { pid: 10, name: "bash" };
    const record = terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: shell });
    const title = { pid: 11, name: "command-code" };
    let typed = () => "";
    let looks = 0;
    const ready = await posix([record], {
      "terminal.get": () => ({ ...record, foreground: typed() === "" ? shell : looks++ === 0 ? { pid: 12, name: "node", argv: ["node", "/srv/app/cmd.js"] } : title }),
      "terminal.list": () => ({ terminals: [{ ...record, foreground: looks > 1 ? title : shell }] }),
    });
    typed = () => ready.cores[0]!.typed.map((write) => write.text).join("");

    await agentStart({ name: "cmd-1", kind: "cmd", paneId: "t1", program: "/opt/agent tools/cmd", args: ["a b"] }, ready.socket);

    expect(typed()).toBe("\u0015'/opt/agent tools/cmd' 'a b'\r");
    expect((await sessionSnapshot(ready.socket)).panes[0]?.agent).toBe("cmd");
  });
});

describe("herdr-core adapter, agents on Windows", () => {
  const POWERSHELL = "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  // what hc runs for a terminal started with no program (a live record, hc 0.1.17; its hook cut short)
  const HC_SHELL = ["powershell.exe", "-NoExit", "-Command", "$global:__hc_prompt = $function:prompt; function global:prompt { $p = & $global:__hc_prompt; $p }"];
  const row = (pid: number, parent: number, path: string, commandLine = `"${path}"`): ProcessRow => ({ pid, parent, path, commandLine });
  // the pane's shell, and the console hosts below it, which are no program it runs
  const idle = [row(10, 9, POWERSHELL, `"${POWERSHELL}" -NoExit -Command x`), row(12, 10, "C:\\WINDOWS\\system32\\conhost.exe", "\\??\\C:\\WINDOWS\\system32\\conhost.exe 0xffffffff -ForceV1"), row(15, 10, "C:\\Users\\u\\conpty\\OpenConsole.exe")];
  // named as its file is: Windows takes a program's name in any case
  const claude = row(11, 10, "C:\\Users\\u\\.local\\bin\\Claude.exe", "\"C:\\Users\\u\\.local\\bin\\Claude.exe\" --model x");

  /**
   * A pane whose own program is `argv`, at `path`, which hc names in front of itself whatever runs
   * in it, as it does on Windows; this PC's process table is `table` for what was typed so far.
   */
  async function windows(argv: string[], table: (typed: string) => ProcessRow[] | Promise<ProcessRow[]>, path = POWERSHELL) {
    let cores: FakeCore[] = [];
    const typed = () => cores[0]?.typed.map((write) => write.text).join("") ?? "";
    const front = { pid: 10, name: path.split("\\").pop()!, argv: [path, ...argv.slice(1)] };
    const ready = await setup([terminal("t1", { cwd: "C:\\work", pid: 10, argv, foreground: front })], {}, undefined, undefined, { platform: "win32", processTable: async () => await table(typed()) });
    cores = ready.cores;
    return { ...ready, typed };
  }

  it("offers the agents Ovis knows by kind, leaving the ones Ovis starts itself to the server", async () => {
    const { socket, typed } = await windows(HC_SHELL, () => idle);
    const kinds = (await agentManifests(socket)).manifests.map((manifest) => manifest.agent);
    expect(kinds).toContain("claude");
    expect(kinds).toContain("codex");
    expect(kinds).not.toContain("omo");
    // Command Code's command `cmd` is cmd.exe here: not offered, and not started when asked
    expect(kinds).not.toContain("cmd");
    await expect(agentStart({ name: "x", kind: "cmd", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "invalid_params" });
    expect(typed()).toBe("");
  });

  it("starts an agent in hc's own PowerShell by typing a call, and answers once it runs below the shell", async () => {
    const { socket, typed } = await windows(HC_SHELL, (line) => line ? [...idle, claude] : idle);
    // one Windows PowerShell 5.1 would split is refused, and nothing is typed for it
    await expect(agentStart({ name: "x", kind: "claude", paneId: "t1", args: ['"fix the bug"'] }, socket)).rejects.toMatchObject({ code: "invalid_params" });
    // and one cmd would run part of, were the agent a .cmd file
    await expect(agentStart({ name: "x", kind: "codex", paneId: "t1", args: ['fix "a&echo ran&b" now'] }, socket)).rejects.toMatchObject({ code: "invalid_params" });
    expect(typed()).toBe("");
    await agentStart({ name: "claude-1", kind: "claude", paneId: "t1", args: ["--model", "say \"hi\"", ""] }, socket);
    // no Ctrl-U, which PowerShell would type into the line; the quote and the empty argument go as
    // Windows PowerShell must give them for the agent to read them back
    expect(typed()).toBe(`& 'claude' '--model' 'say \\"hi\\"' '""'\r`);
  });

  it("starts Claude Code with Ultracode's settings file from a profile folder holding & (#3084)", async () => {
    const { socket, typed } = await windows(HC_SHELL, (line) => line ? [...idle, claude] : idle);
    const settings = "C:\\Users\\R&D\\AppData\\Local\\ovis\\claude settings\\a.json";
    await agentStart({ name: "claude-1", kind: "claude", paneId: "t1", args: ["--settings", settings] }, socket);
    expect(typed()).toBe(`& 'claude' '--settings' '${settings}'\r`);
  });

  it("types into no pane whose own program runs a program: the app's own, a script, cmd /c, and no cmd that expands !", async () => {
    for (const argv of [["powershell.exe", "-NoExit", "-Command", "& 'claude'"], ["powershell.exe", "-File", "start.ps1"], ["cmd.exe", "/d", "/c", "claude"], ["cmd.exe", "/q/k", "claude"], ["CMD.EXE", "/R", "x"], ["cmd.exe", "/V:ON"], ["claude.exe"]]) {
      const { socket, typed } = await windows(argv, () => idle);
      await expect(agentStart({ name: "x", kind: "codex", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "agent_pane_unsupported" });
      expect(typed()).toBe("");
    }
  });

  it("types into no POSIX shell on Windows: Git Bash's MSYS would rewrite an argument, and WSL's agent is in no Windows table", async () => {
    for (const path of ["C:\\Program Files\\Git\\usr\\bin\\bash.exe", "C:\\WINDOWS\\system32\\bash.exe"]) {
      const { socket, typed } = await windows([path, "--login", "-i"], () => idle, path);
      await expect(agentStart({ name: "x", kind: "codex", paneId: "t1", args: ["/review the diff"] }, socket)).rejects.toMatchObject({ code: "agent_pane_unsupported" });
      expect(typed()).toBe("");
    }
  });

  it("waits while the shell runs a program below it, while the table cannot be read, and until hc names the shell in front", async () => {
    for (const table of [[...idle, row(13, 10, "C:\\Program Files\\Git\\cmd\\git.exe", "git fetch")], []]) {
      const { socket, typed } = await windows(HC_SHELL, () => table);
      await expect(agentStart({ name: "x", kind: "claude", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "agent_pane_busy" });
      expect(typed()).toBe("");
    }
    const { socket, cores } = await setup([terminal("t1", { pid: 10, argv: HC_SHELL })], {}, undefined, undefined, { platform: "win32", processTable: async () => idle });
    await expect(agentStart({ name: "x", kind: "claude", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "agent_pane_busy" });
    expect(cores[0]!.typed).toEqual([]);
  });

  it("counts an agent run through node as started, and a program that ends without it as a failed start", async () => {
    const node = row(13, 10, "C:\\Program Files\\nodejs\\node.exe", "\"C:\\Program Files\\nodejs\\node.exe\" C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js");
    const started = await windows(HC_SHELL, (line) => line ? [...idle, node] : idle);
    await agentStart({ name: "codex-1", kind: "codex", paneId: "t1" }, started.socket);
    // npm's .ps1 shim names the script with forward slashes
    const shimmed = row(13, 10, "C:\\Program Files\\nodejs\\node.exe", "\"C:\\Program Files\\nodejs\\node.exe\" C:\\Users\\u\\AppData\\Roaming\\npm/node_modules/@openai/codex/bin/codex.js");
    const throughShim = await windows(HC_SHELL, (line) => line ? [...idle, shimmed] : idle);
    await agentStart({ name: "codex-1", kind: "codex", paneId: "t1" }, throughShim.socket);
    // an npm shim runs below the shell, and ends with no agent come up
    const shim = row(14, 10, "C:\\WINDOWS\\system32\\cmd.exe", "C:\\WINDOWS\\system32\\cmd.exe /c \"C:\\Users\\u\\AppData\\Roaming\\npm\\amp.cmd\"");
    let looks = 0;
    const failed = await windows(HC_SHELL, (line) => line ? [[...idle, shim], [], idle][Math.min(looks++, 2)]! : idle);
    await expect(agentStart({ name: "amp-1", kind: "amp", paneId: "t1" }, failed.socket)).rejects.toMatchObject({ code: "agent_start_failed" });
    expect(looks).toBe(3);
  });

  it("types cmd's line and PowerShell 7's, and refuses an argument cmd or PowerShell 7 would not pass unchanged", async () => {
    const shells = [
      // the name unquoted: a .cmd shim found on the PATH under a quoted name reads the current folder as its own
      { argv: ["cmd.exe"], path: "C:\\WINDOWS\\system32\\cmd.exe", refused: "%PATH%", line: 'claude "--model" "a b"\r' },
      { argv: ["pwsh.exe", "-NoLogo"], path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", refused: "say \"hi\"", line: "& 'claude' '--model' 'a b'\r" },
      { argv: ["pwsh.exe", ...HC_SHELL.slice(1)], path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", refused: "", line: "& 'claude' '--model' 'a b'\r" },
      // Windows takes a name and a switch in any case
      { argv: [POWERSHELL.toUpperCase(), "-nologo", "-NOEXIT"], path: POWERSHELL, refused: '"fix the bug"', line: "& 'claude' '--model' 'a b'\r" },
    ];
    for (const shell of shells) {
      const { socket, typed } = await windows(shell.argv, (line) => line ? [...idle, claude] : idle, shell.path);
      await expect(agentStart({ name: "x", kind: "claude", paneId: "t1", args: [shell.refused] }, socket)).rejects.toMatchObject({ code: "invalid_params" });
      expect(typed()).toBe("");
      await agentStart({ name: "claude-1", kind: "claude", paneId: "t1", args: ["--model", "a b"] }, socket);
      expect(typed()).toBe(shell.line);
    }
  });

  it("quotes the agent's own file in cmd's line, as a home folder may hold a space", async () => {
    const program = process.platform === "win32" ? "C:\\Users\\Jane Doe\\.local\\bin\\claude.exe" : "/home/Jane Doe/.local/bin/claude";
    const { socket, typed } = await windows(["cmd.exe"], (line) => line ? [...idle, claude] : idle, "C:\\WINDOWS\\system32\\cmd.exe");
    await agentStart({ name: "claude-1", kind: "claude", paneId: "t1", args: ["--model", "m"], agentProgram: program }, socket);
    expect(typed()).toBe(`"${program}" "--model" "m"\r`);
  });

  it("starts a name PowerShell itself finds before the agent's own file, as its profile can add to the PATH", async () => {
    const program = process.platform === "win32" ? "C:\\Users\\O'Neil\\.local\\bin\\claude.exe" : "/home/O'Neil/.local/bin/claude";
    const { socket, typed } = await windows(HC_SHELL, (line) => line ? [...idle, claude] : idle);
    await agentStart({ name: "claude-1", kind: "claude", paneId: "t1", args: ["--model", "m"], agentProgram: program }, socket);
    expect(typed()).toBe(`& $(if (Get-Command 'claude' -ErrorAction Ignore) { 'claude' } else { '${program.replace("'", "''")}' }) '--model' 'm'\r`);
  });

  it("holds what is typed behind the start line while it reads the table, and not while the start waits for its agent", async () => {
    const reading = Promise.withResolvers<void>();
    const read = Promise.withResolvers<void>();
    let up = false;
    const { socket, typed } = await windows(HC_SHELL, async (line) => {
      if (line) return up ? [...idle, claude] : idle;
      reading.resolve();
      await read.promise;
      return idle;
    });
    const starting = agentStart({ name: "claude-1", kind: "claude", paneId: "t1" }, socket);
    let started = false;
    void starting.then(() => { started = true; });
    await reading.promise;
    const early = paneSendText("t1", "early", socket);
    read.resolve();
    await early;
    expect(typed()).toBe("& 'claude'\rearly");
    await paneSendText("t1", "late", socket);
    expect(typed()).toBe("& 'claude'\rearlylate");
    expect(started).toBe(false);
    up = true;
    await starting;
  });

  it("checks hc's foreground on local Windows before scanning the process table, falling back when foreground is missing", async () => {
    let polls = 0;
    const shell = { pid: 10, name: "powershell.exe", argv: [POWERSHELL, ...HC_SHELL.slice(1)] };
    const frontClaude = { pid: 11, name: "Claude.exe", argv: ["C:\\Users\\u\\.local\\bin\\Claude.exe", "--model", "x"] };
    const record = terminal("t1", { cwd: "C:\\work", pid: 10, argv: HC_SHELL, foreground: shell });
    const holder: { cores: FakeCore[] } = { cores: [] };
    const ready = await setup([record], {
      "terminal.get": () => ({ ...record, foreground: holder.cores[0]?.typed.length ? frontClaude : shell }),
    }, undefined, undefined, {
      platform: "win32",
      processTable: async () => { polls += 1; return idle; },
    });
    holder.cores = ready.cores;
    await agentStart({ name: "claude-1", kind: "claude", paneId: "t1" }, ready.socket);
    // once to check the idle shell before typing; never again while polling once hc reports Claude in front
    expect(polls).toBe(1);
    expect(ready.cores[0]!.typed.map((w) => w.text).join("")).toBe("& 'claude'\r");

    // when foreground is null after launch (older hc or nested shim), falls back to the process table
    let fallbackPolls = 0;
    const holder2: { cores: FakeCore[] } = { cores: [] };
    const fallback = await setup([record], {
      "terminal.get": () => ({ ...record, foreground: holder2.cores[0]?.typed.length ? null : shell }),
    }, undefined, undefined, {
      platform: "win32",
      processTable: async () => { fallbackPolls += 1; return holder2.cores[0]?.typed.length ? [...idle, claude] : idle; },
    });
    holder2.cores = fallback.cores;
    await agentStart({ name: "claude-2", kind: "claude", paneId: "t1" }, fallback.socket);
    expect(fallbackPolls).toBe(2);
  });

  it("offers and starts agents on another machine from Windows when its core is supported, and refuses remote cores below 0.1.23", async () => {
    let reads = 0;
    // remote POSIX machine reached from a Windows host: uses POSIX quoting and remote foreground, never this PC's table
    {
      const shell = { pid: 41, name: "bash" };
      const record = terminal("lab/t1", { cwd: "/home/u", pid: 41, argv: ["/bin/bash"], foreground: shell });
      const holder: { cores: FakeCore[] } = { cores: [] };
      const { socket, cores } = await setup([record], {
        "terminal.get": () => ({ ...record, foreground: holder.cores[0]?.typed.length ? { pid: 42, name: "claude" } : shell }),
      }, undefined, "lab", { platform: "win32", processTable: async () => { reads += 1; return idle; } });
      holder.cores = cores;
      const kinds = (await agentManifests(socket)).manifests.map((m) => m.agent);
      expect(kinds).toContain("claude");
      expect(kinds).toContain("codex");
      expect(kinds).not.toContain("cmd");
      await agentStart({ name: "x", kind: "claude", paneId: "t1" }, socket);
      expect(cores[0]!.typed.map((w) => w.text).join("")).toBe("\u0015'claude'\r");
    }
    // remote Windows machine on hc >= 0.1.23: uses PowerShell quoting and remote foreground, never this PC's table
    {
      const shell = { pid: 41, name: "powershell.exe", argv: [POWERSHELL, ...HC_SHELL.slice(1)] };
      const record = terminal("lab/t1", { cwd: "C:\\work", pid: 41, argv: HC_SHELL, foreground: shell });
      const holder: { cores: FakeCore[] } = { cores: [] };
      const { socket, cores } = await setup([record], {
        "machine.list": () => ({ machines: [{ name: "lab", id: "lab-id", host: "lab", state: "connected", target: "lab", version: "0.1.23" }] }),
        "terminal.get": () => ({ ...record, foreground: holder.cores[0]?.typed.length ? { pid: 42, name: "Claude.exe", argv: ["C:\\bin\\Claude.exe"] } : shell }),
      }, undefined, "lab", { platform: "win32", processTable: async () => { reads += 1; return idle; } });
      holder.cores = cores;
      await expect(agentStart({ name: "x", kind: "cmd", paneId: "t1" }, socket)).rejects.toMatchObject({ code: "invalid_params" });
      await agentStart({ name: "x", kind: "claude", paneId: "t1" }, socket);
      expect(cores[0]!.typed.map((w) => w.text).join("")).toBe("& 'claude'\r");
    }
    // remote Windows machine below the hc 0.1.23 floor: refused at the remote core check without typing or scanning this PC's table
    {
      const shell = { pid: 41, name: "powershell.exe", argv: [POWERSHELL, ...HC_SHELL.slice(1)] };
      const record = terminal("lab/t1", { cwd: "C:\\work", pid: 41, argv: HC_SHELL, foreground: shell });
      const { socket, cores } = await setup([record], {
        "machine.list": () => ({ machines: [{ name: "lab", id: "lab-id", host: "lab", state: "connected", target: "lab", version: "0.1.22" }] }),
      }, undefined, "lab", { platform: "win32", processTable: async () => { reads += 1; return idle; } });
      await expect(agentStart({ name: "x", kind: "claude", paneId: "t1" }, socket)).rejects.toThrow("herdr-core 0.1.23 or newer");
      expect(cores.flatMap((core) => core.typed)).toEqual([]);
    }
    expect(reads).toBe(0);
  });
});
});

describe("herdr-core adapter, Ovis's layout document", () => {
  /** hc's documents: `doc.set` writes only at the version read (`conflict` otherwise), `conflicts` more writers come first */
  function documents(conflicts = 0, otherWriter?: (docs: Map<string, { value: unknown; version: number }>) => void) {
    const docs = new Map<string, { value: unknown; version: number }>();
    const writes: unknown[] = [];
    const conflict = () => Object.assign(new Error("conflict"), { kind: "conflict" });
    let interleave = otherWriter;
    return {
      docs,
      writes,
      handlers: {
        "doc.get": (params: Record<string, unknown>) => docs.get(String(params["name"])) ?? { value: null, version: 0 },
        "doc.set": (params: Record<string, unknown>) => {
          const name = String(params["name"]);
          writes.push(params["value"]);
          if (interleave) { interleave(docs); interleave = undefined; }
          const stored = docs.get(name) ?? { value: null, version: 0 };
          if (conflicts > 0) { conflicts--; docs.set(name, { ...stored, version: stored.version + 1 }); throw conflict(); }
          if (params["version"] !== stored.version) throw conflict();
          docs.set(name, { value: params["value"], version: stored.version + 1 });
          return { version: stored.version + 1 };
        },
      } satisfies Record<string, Handler>,
    };
  }
  async function core(start: HcTerminal[], store = documents()) {
    const terminals = [...start];
    let next = terminals.length + 1;
    const ready = await setup(terminals, {
      ...store.handlers,
      "terminal.run": (params) => {
        const record = terminal(`t${next++}`, { labels: params["labels"] as Record<string, string> });
        terminals.push(record);
        return record;
      },
      // `key: ""` takes a label off, as hc does
      "terminal.label": (params) => {
        const index = terminals.findIndex((entry) => entry.address === params["terminal"]);
        const merged = { ...terminals[index]!.labels, ...(params["labels"] as Record<string, string>) };
        terminals[index] = { ...terminals[index]!, labels: Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== "")) };
        return terminals[index];
      },
    });
    return { ...ready, terminals, store };
  }
  const labeled = (address: string, space = "S", tab = "T") => terminal(address, { labels: { "herdr.space": space, "herdr.tab": tab } });
  const rects = async (socket: string) => Object.fromEntries((await sessionSnapshot(socket)).layouts[0]!.panes.map((pane) => [pane.pane_id, pane.rect]));

  it("marks as its own tab exactly the panes it refuses to split: a helper's and Other terminals' (#2806)", async () => {
    const { socket } = await core([labeled("t1"), terminal("t5", { parent: "t1" }), terminal("t6")]);
    const panes = (await sessionSnapshot(socket)).panes as HerdrPane[];
    expect(panes.map((pane) => [pane.pane_id, pane.own_tab])).toEqual([["t1", undefined], ["t5", true], ["t6", true]]);
    for (const pane of panes.filter((candidate) => candidate.own_tab)) {
      await expect(herdrRpc("pane.split", { target_pane_id: pane.pane_id, direction: "right" }, socket)).rejects.toMatchObject({ code: "unsupported" });
    }
    await herdrRpc("pane.split", { target_pane_id: "t1", direction: "right" }, socket);
  });

  it("splits right then down as one tree, laid out top down whatever size the viewers make the terminals (#2812)", async () => {
    const { socket, terminals, store } = await core([labeled("t1")]);
    expect((await herdrRpc<{ pane: { pane_id: string; tab_id: string } }>("pane.split", { target_pane_id: "t1", direction: "right" }, socket)).pane).toMatchObject({ pane_id: "t2", tab_id: "T" });
    await herdrRpc("pane.split", { target_pane_id: "t1", direction: "down" }, socket);
    const placed = { t1: { x: 0, y: 0, width: 500, height: 500 }, t3: { x: 0, y: 500, width: 500, height: 500 }, t2: { x: 500, y: 0, width: 500, height: 1000 } };
    expect(await rects(socket)).toEqual(placed);
    for (const [index, held] of terminals.entries()) terminals[index] = { ...held, cols: 15 - index, rows: 1 };
    expect(await rects(socket)).toEqual(placed);
    expect(await rects(socket)).toEqual(placed);
    expect(store.docs.get("ovis-layout")!.value).toEqual({ schema: 1, workspaces: [{ id: "S", tabs: [{ id: "T", zoomed: null,
      root: { split: "right", ratio: 0.5, first: { split: "down", ratio: 0.5, first: { leaf: "t1" }, second: { leaf: "t3" } }, second: { leaf: "t2" } } }] }] });
    const layout = (await sessionSnapshot(socket)).layouts[0]!;
    expect(layout.splits.map((split) => split.id)).toEqual(["split_0_root", "split_1_0"]);
  });

  const splitRun = async (cwd: string, machine?: string): Promise<Record<string, unknown>> => {
    const runs: Record<string, unknown>[] = [];
    const prefix = machine ? `${machine}/` : "";
    const terminals = [terminal(`${prefix}t1`, { cwd, labels: { "herdr.space": "S", "herdr.tab": "T" } })];
    const { socket } = await setup(terminals, {
      ...documents().handlers,
      "terminal.run": (params) => {
        runs.push(params);
        const record = terminal(`${prefix}t2`, { labels: params["labels"] as Record<string, string> });
        terminals.push(record);
        return record;
      },
    }, undefined, machine);
    await herdrRpc("pane.split", { target_pane_id: "t1", direction: "right" }, socket);
    return runs[0]!;
  };

  it("splits a pane whose folder is there in that folder", async () => {
    expect((await splitRun(tmpdir()))["cwd"]).toBe(tmpdir());
  });

  it("splits a pane whose folder is gone into a shell at this PC's home", async () => {
    expect((await splitRun("/nonexistent/removed-worktree"))["cwd"]).toBe(homedir());
  });

  it("splits a pane on another machine in its folder, which this PC's disk does not hold", async () => {
    expect(await splitRun("/nonexistent/only-on-lab", "lab")).toMatchObject({ on: "lab-id", cwd: "/nonexistent/only-on-lab" });
  });

  const tabRun = async (folder: string, given: { cwd?: string } = {}, machine?: string): Promise<Record<string, unknown>> => {
    const runs: Record<string, unknown>[] = [];
    const prefix = machine ? `${machine}/` : "";
    const terminals = [terminal(`${prefix}t1`, { cwd: folder, labels: { "herdr.space": "S", "herdr.tab": "T" } })];
    const { socket } = await setup(terminals, {
      ...documents().handlers,
      "terminal.run": (params) => {
        runs.push(params);
        const record = terminal(`${prefix}t2`, { labels: params["labels"] as Record<string, string> });
        terminals.push(record);
        return record;
      },
    }, undefined, machine);
    await herdrRpc("tab.create", { workspace_id: "S", ...given }, socket);
    return runs[0]!;
  };

  it.each(["workspace", "tab"])("rechecks the %s create after preparing the terminal environment", async kind => {
    let current = true;
    const { socket, cores } = await setup([labeled("t1")], documents().handlers, undefined, undefined, {
      terminalEnv: async () => { current = false; return {}; },
    });
    const created = kind === "workspace" ? workspaceCreate({}, socket, () => current) : tabCreate({ workspaceId: "S" }, socket, () => current);
    await expect(created).rejects.toMatchObject({ code: "cancelled" });
    expect(cores.flatMap(core => core.calls.map(call => call.method))).not.toContain("terminal.run");
  });

  it.each(["close", "move"])("rechecks a %s after looking up the layout in hc", async operation => {
    let current = true;
    const { socket, cores } = await setup([], {
      ...documents().handlers,
      "terminal.list": () => {
        current = false;
        return { terminals: [labeled("t1"), labeled("t2", "elsewhere", "other")], hidden_finished: 0 };
      },
    });
    const writing = operation === "close" ? tabClose("T", socket, () => current) : paneMoveToNewTab("t1", "elsewhere", null, socket, () => current);
    await expect(writing).rejects.toMatchObject({ code: "cancelled" });
    expect(cores.flatMap(core => core.calls.filter(call => ["terminal.kill", "terminal.rm", "terminal.label"].includes(call.method)))).toEqual([]);
  });

  it("starts a new tab in the folder its caller gives, also when the space's first pane's folder is gone", async () => {
    expect((await tabRun("/nonexistent/removed-worktree", { cwd: "/nonexistent/given" }))["cwd"]).toBe("/nonexistent/given");
  });

  it("starts a new tab on another machine in its first pane's folder, which this PC's disk does not hold", async () => {
    expect(await tabRun("/nonexistent/only-on-lab", {}, "lab")).toMatchObject({ on: "lab-id", cwd: "/nonexistent/only-on-lab" });
  });

  it("splits a pane that reports no folder into a shell at this PC's home, not where the server runs", async () => {
    expect((await splitRun(""))["cwd"]).toBe(homedir());
  });

  const workspaceRun = async (machine?: string): Promise<Record<string, unknown>> => {
    const runs: Record<string, unknown>[] = [];
    const prefix = machine ? `${machine}/` : "";
    const terminals = [terminal(`${prefix}t1`)];
    const { socket } = await setup(terminals, {
      "terminal.run": (params) => {
        runs.push(params);
        const record = terminal(`${prefix}t2`, { labels: params["labels"] as Record<string, string> });
        terminals.push(record);
        return record;
      },
    }, undefined, machine);
    await herdrRpc("workspace.create", { label: "web" }, socket);
    return runs[0]!;
  };

  it("starts a workspace given no folder at this PC's home, not where the server runs", async () => {
    expect((await workspaceRun())["cwd"]).toBe(homedir());
  });

  it("starts a workspace given no folder on another machine where its core starts it", async () => {
    expect(await workspaceRun("lab")).not.toHaveProperty("cwd");
  });

  it("writes again at the new version when another writer came first, once", async () => {
    const store = documents(1);
    const { socket } = await core([labeled("t1")], store);
    await herdrRpc("pane.split", { target_pane_id: "t1", direction: "right" }, socket);
    expect(store.writes).toHaveLength(2);
    expect(store.docs.get("ovis-layout")!.version).toBe(2);
    expect(Object.keys(await rects(socket))).toEqual(["t1", "t2"]);
  });

  it("moves a divider, resizes, swaps and zooms panes in the document", async () => {
    const { socket } = await core([labeled("t1")]);
    await herdrRpc("pane.split", { target_pane_id: "t1", direction: "right" }, socket);
    await herdrRpc("layout.set_split_ratio", { tab_id: "T", path: [], ratio: 0.3 }, socket);
    expect((await rects(socket))["t1"]!.width).toBe(300);
    const resized = await herdrRpc<{ resize: { changed: boolean; layout: { panes: { pane_id: string; rect: { width: number } }[] } } }>("pane.resize", { pane_id: "t1", direction: "right", amount: 0.2 }, socket);
    expect(resized.resize.changed).toBe(true);
    expect(resized.resize.layout.panes[0]!.rect.width).toBe(500);
    const swapped = await herdrRpc<{ swap: { changed: boolean; target_pane_id: string } }>("pane.swap", { pane_id: "t1", direction: "right" }, socket);
    expect(swapped.swap).toMatchObject({ changed: true, target_pane_id: "t2" });
    expect((await rects(socket))["t2"]!.x).toBe(0);
    expect((await herdrRpc<{ swap: { changed: boolean; reason: string } }>("pane.swap", { pane_id: "t2", direction: "left" }, socket)).swap).toMatchObject({ changed: false, reason: "no_neighbor" });
    const zoomed = await herdrRpc<{ zoom: { zoomed: boolean; focused_pane_id: string } }>("pane.zoom", { pane_id: "t1", mode: "toggle" }, socket);
    expect(zoomed.zoom).toMatchObject({ zoomed: true, focused_pane_id: "t1" });
    expect((await sessionSnapshot(socket)).layouts[0]).toMatchObject({ zoomed: true, focused_pane_id: "t1" });
    expect((await herdrRpc<{ zoom: { changed: boolean; reason: string } }>("pane.zoom", { pane_id: "t1", mode: "on" }, socket)).zoom).toMatchObject({ changed: false, reason: "already_zoomed" });
    await herdrRpc("pane.zoom", { pane_id: "t1", mode: "off" }, socket);
    expect((await sessionSnapshot(socket)).layouts[0]!.zoomed).toBe(false);
    await herdrRpc("pane.zoom", { pane_id: "t1", mode: "on" }, socket);
    await herdrRpc("pane.split", { target_pane_id: "t1", direction: "down" }, socket);
    expect((await sessionSnapshot(socket)).layouts[0]).toMatchObject({ zoomed: false });
  });

  it("moves a pane beside another of its tab in one edit of the document, on every side (#1819)", async () => {
    const { socket, store } = await core([labeled("t1")]);
    await herdrRpc("pane.split", { target_pane_id: "t1", direction: "right" }, socket);
    const writes = store.writes.length;
    // below t2, t2's half of the tab: herdr-core moves within a tab, so no tab of its own in between
    expect(await paneMoveBeside("t1", "t2", "down", socket)).toEqual({ changed: true, reason: null });
    expect(store.writes).toHaveLength(writes + 1);
    expect(await rects(socket)).toEqual({ t2: { x: 0, y: 0, width: 1000, height: 500 }, t1: { x: 0, y: 500, width: 1000, height: 500 } });
    await paneMoveBeside("t1", "t2", "up", socket);
    expect(await rects(socket)).toEqual({ t1: { x: 0, y: 0, width: 1000, height: 500 }, t2: { x: 0, y: 500, width: 1000, height: 500 } });
    await paneMoveBeside("t1", "t2", "right", socket);
    expect(await rects(socket)).toEqual({ t2: { x: 0, y: 0, width: 500, height: 1000 }, t1: { x: 500, y: 0, width: 500, height: 1000 } });
    await paneMoveBeside("t1", "t2", "left", socket);
    expect(await rects(socket)).toEqual({ t1: { x: 0, y: 0, width: 500, height: 1000 }, t2: { x: 500, y: 0, width: 500, height: 1000 } });
    await herdrRpc("pane.zoom", { pane_id: "t2", mode: "on" }, socket);
    await paneMoveBeside("t1", "t2", "down", socket);
    expect((await sessionSnapshot(socket)).layouts[0]).toMatchObject({ zoomed: false });
  });

  it("brings a pane of another tab beside a pane by its labels and one edit, the rest of its tab staying, and refuses where the Herdr app arranges", async () => {
    // the tabs as Ovis's splits left them
    const store = documents();
    store.docs.set("ovis-layout", { version: 1, value: { schema: 1, workspaces: [
      { id: "S", tabs: [
        { id: "T", zoomed: null, root: { split: "right", ratio: 0.5, first: { leaf: "t1" }, second: { leaf: "t2" } } },
        { id: "U", zoomed: null, root: { split: "down", ratio: 0.5, first: { leaf: "t3" }, second: { leaf: "t4" } } },
      ] },
      { id: "R", tabs: [{ id: "V", zoomed: null, root: { leaf: "t5" } }] },
    ] } });
    const { socket, terminals } = await core([labeled("t1"), labeled("t2"), labeled("t3", "S", "U"), labeled("t4", "S", "U"), labeled("t5", "R", "V")], store);
    const tabOf = async (tab: string) => Object.fromEntries((await sessionSnapshot(socket)).layouts.find((layout) => layout.tab_id === tab)!.panes.map((pane) => [pane.pane_id, pane.rect]));
    // t3 leaves a tab of two: t4 stays there, and t3 takes half of t1's place, its terminal and id kept
    expect(await paneMoveBeside("t3", "t1", "right", socket)).toEqual({ changed: true, reason: null });
    expect(store.writes).toHaveLength(1);
    expect(terminals.find((entry) => entry.address === "t3")!.labels).toMatchObject({ "herdr.space": "S", "herdr.tab": "T" });
    expect(await tabOf("T")).toEqual({ t1: { x: 0, y: 0, width: 250, height: 1000 }, t3: { x: 250, y: 0, width: 250, height: 1000 }, t2: { x: 500, y: 0, width: 500, height: 1000 } });
    expect(Object.keys(await tabOf("U"))).toEqual(["t4"]);
    // t5 was its workspace's one pane: the tab and the workspace it leaves are gone, as herdr answers
    const moved = await herdrRpc<{ move_result: { changed: boolean; pane: { pane_id: string; tab_id: string }; closed_tab_id: string | null; closed_workspace_id: string | null } }>("pane.move", { pane_id: "t5", destination: { type: "tab", tab_id: "T", target_pane_id: "t2", split: "down" } }, socket);
    expect(moved.move_result).toMatchObject({ changed: true, pane: { pane_id: "t5", tab_id: "T" }, closed_tab_id: "V", closed_workspace_id: "R" });
    expect((await tabOf("T"))["t5"]).toEqual({ x: 500, y: 500, width: 500, height: 500 });
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.workspace_id)).toEqual(["S"]);
    const writes = store.writes.length;
    store.docs.set("herdr-app", { value: { spaces: [] }, version: 1 });
    await expect(paneMoveBeside("t4", "t1", "down", socket)).rejects.toMatchObject({ code: "unsupported" });
    expect(store.writes).toHaveLength(writes);
    expect(terminals.find((entry) => entry.address === "t4")!.labels).toMatchObject({ "herdr.tab": "U" });
  });

  it("says a pane another move took elsewhere between its labels and the edit was not moved, never that it is beside the target", async () => {
    const store = documents();
    let held: HcTerminal[] = [];
    const read = store.handlers["doc.get"];
    // the first read of Ovis's document after t3 is labeled into T: another client has just labeled it back into U
    store.handlers["doc.get"] = (params) => {
      const at = held.findIndex((entry) => entry.address === "t3");
      if (params["name"] === "ovis-layout" && at !== -1 && held[at]!.labels?.["herdr.tab"] === "T") held[at] = { ...held[at]!, labels: { ...held[at]!.labels, "herdr.tab": "U" } };
      return read(params);
    };
    const { socket, terminals } = await core([labeled("t1"), labeled("t3", "S", "U"), labeled("t4", "S", "U")], store);
    held = terminals;
    await expect(herdrRpc("pane.move", { pane_id: "t3", destination: { type: "tab", tab_id: "T", target_pane_id: "t1", split: "right" } }, socket)).rejects.toMatchObject({ code: "pane_not_moved" });
    expect(store.writes).toEqual([]);
  });

  it("reorders workspaces and tabs, Other terminals staying last", async () => {
    const { socket } = await core([labeled("t1", "A", "A1"), labeled("t2", "A", "A2"), labeled("t3", "B", "B1"), terminal("t4")]);
    await herdrRpc("workspace.move", { workspace_id: "B", insert_index: 0 }, socket);
    await herdrRpc("tab.move", { tab_id: "A2", insert_index: 0 }, socket);
    const shown = await sessionSnapshot(socket);
    expect(shown.workspaces.map((workspace) => workspace.workspace_id)).toEqual(["B", "A", "hc-other"]);
    expect(shown.tabs.filter((tab) => tab.workspace_id === "A").map((tab) => tab.tab_id)).toEqual(["A2", "A1"]);
  });

  it("drops a closed pane from its tab and adds one labeled into it from elsewhere to its right", async () => {
    const { socket, terminals } = await core([labeled("t1")]);
    await herdrRpc("pane.split", { target_pane_id: "t1", direction: "down" }, socket);
    terminals.splice(0, 1);
    expect(await rects(socket)).toEqual({ t2: { x: 0, y: 0, width: 1000, height: 1000 } });
    terminals.push(labeled("t9"));
    expect(await rects(socket)).toEqual({ t2: { x: 0, y: 0, width: 500, height: 1000 }, t9: { x: 500, y: 0, width: 500, height: 1000 } });
  });

  it("keeps another client's reorder that landed first, applying this move to the order as it is then", async () => {
    const order = (ids: string[]) => ({ schema: 1, workspaces: ids.map((id) => ({ id, tabs: [{ id: `${id}1`, zoomed: null, root: { leaf: `t${id}` } }] })) });
    const store = documents(0, (docs) => docs.set("ovis-layout", { value: order(["D", "A", "B", "C"]), version: docs.get("ovis-layout")!.version + 1 }));
    store.docs.set("ovis-layout", { value: order(["A", "B", "C", "D"]), version: 1 });
    const { socket } = await core(["A", "B", "C", "D"].map((id) => labeled(`t${id}`, id, `${id}1`)), store);
    await herdrRpc("workspace.move", { workspace_id: "B", insert_index: 4 }, socket);
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.workspace_id)).toEqual(["D", "A", "C", "B"]);
  });

  it("moves a workspace dropped after Other terminals to the end, and a tab dropped among helpers' tabs after their parent's", async () => {
    const { socket } = await core([labeled("t1", "A", "A1"), labeled("t2", "A", "A2"), terminal("t5", { parent: "t1" }), labeled("t3", "B", "B1"), terminal("t4")]);
    await herdrRpc("workspace.move", { workspace_id: "A", insert_index: 3 }, socket);
    let shown = await sessionSnapshot(socket);
    expect(shown.workspaces.map((workspace) => workspace.workspace_id)).toEqual(["B", "A", "hc-other"]);
    expect(shown.tabs.filter((tab) => tab.workspace_id === "A").map((tab) => tab.tab_id)).toEqual(["A1", "A:t5", "A2"]);
    await herdrRpc("tab.move", { tab_id: "A2", insert_index: 1 }, socket);
    shown = await sessionSnapshot(socket);
    expect(shown.tabs.filter((tab) => tab.workspace_id === "A").map((tab) => tab.tab_id)).toEqual(["A1", "A:t5", "A2"]);
    await herdrRpc("tab.move", { tab_id: "A2", insert_index: 0 }, socket);
    shown = await sessionSnapshot(socket);
    expect(shown.tabs.filter((tab) => tab.workspace_id === "A").map((tab) => tab.tab_id)).toEqual(["A2", "A1", "A:t5"]);
  });

  it("starts no shell for a split a newer Ovis's layout would refuse, and says when a split pane could not be placed", async () => {
    const foreign = documents();
    foreign.docs.set("ovis-layout", { value: { schema: 2 }, version: 3 });
    const refused = await core([labeled("t1")], foreign);
    expect((await ping(refused.socket)).layout).toEqual({ rename: true, split: false, move: true, arrange: false, worktrees: true });
    await expect(herdrRpc("pane.split", { target_pane_id: "t1", direction: "down" }, refused.socket)).rejects.toMatchObject({ code: "unsupported" });
    expect(refused.terminals.map((held) => held.address)).toEqual(["t1"]);
    const busy = await core([labeled("t1")], documents(2));
    await expect(herdrRpc("pane.split", { target_pane_id: "t1", direction: "down" }, busy.socket)).rejects.toMatchObject({ code: "layout_not_saved" });
    expect(Object.keys(await rects(busy.socket))).toEqual(["t1", "t2"]);
  });

  it("neither reads nor overwrites a layout a newer Ovis wrote, and leaves the Herdr app's document alone", async () => {
    const store = documents();
    store.docs.set("ovis-layout", { value: { schema: 2, anything: true }, version: 4 });
    const { socket } = await core([labeled("t1"), labeled("t2")], store);
    expect(Object.keys(await rects(socket))).toEqual(["t1", "t2"]);
    await expect(herdrRpc("layout.set_split_ratio", { tab_id: "T", path: [], ratio: 0.3 }, socket)).rejects.toMatchObject({ code: "unsupported" });
    expect(store.writes).toEqual([]);
    store.docs.delete("ovis-layout");
    store.docs.set("herdr-app", { value: { spaces: [] }, version: 1 });
    await expect(herdrRpc("pane.zoom", { pane_id: "t1" }, socket)).rejects.toMatchObject({ code: "unsupported" });
    expect(store.writes).toEqual([]);
  });

  it("names a pane in a label, and shows the terminal's own name once it is cleared", async () => {
    const { socket, terminals } = await core([terminal("t1", { name: "shell", labels: { "herdr.space": "S", "herdr.tab": "T" } })]);
    await herdrRpc("pane.rename", { pane_id: "t1", label: "logs" }, socket);
    expect(terminals[0]!.labels).toMatchObject({ "ovis.pane": "logs" });
    expect((await paneGet("t1", socket)).label).toBe("logs");
    await herdrRpc("pane.rename", { pane_id: "t1", label: null }, socket);
    expect((await paneGet("t1", socket)).label).toBe("shell");
  });

  // What each layout method asks hc today, in order: the behaviour of record for moving the layout
  // operations out of the adapter. Workspace A holds tab A1 (t1 beside t2) and tab A2 (t3), B holds B1 (t4).
  describe("the hc calls of each layout method", () => {
    const known = (zoomed: string | null = null, ratio = 0.5) => ({ schema: 1, workspaces: [
      { id: "A", tabs: [
        { id: "A1", zoomed, root: { split: "right", ratio, first: { leaf: "t1" }, second: { leaf: "t2" } } },
        { id: "A2", zoomed: null, root: { leaf: "t3" } },
      ] },
      { id: "B", tabs: [{ id: "B1", zoomed: null, root: { leaf: "t4" } }] },
    ] });
    /**
     * One request on a core holding `layout` at version 1 in `docs`, its handlers changed by `adjust`: its answer (or refusal
     * code), the store, and the hc calls it made, a document's name after `doc.*`.
     */
    const callsOf = async (method: string, params: Record<string, unknown>, layout: unknown = known(), docs = documents(), adjust = (handlers: Record<string, Handler>) => handlers) => {
      docs.docs.set("ovis-layout", { value: layout, version: 1 });
      const store = { ...docs, handlers: adjust({ ...docs.handlers, "terminal.kill": () => ({}), "terminal.rm": () => ({}) }) as typeof docs.handlers };
      const { socket, cores } = await core([
        terminal("t1", { labels: { "herdr.space": "A", "herdr.tab": "A1", "ovis.pane": "logs" } }), labeled("t2", "A", "A1"), labeled("t3", "A", "A2"), labeled("t4", "B", "B1"),
      ], store);
      const from = cores.flatMap((held) => held.calls).length;
      const answer = await herdrRpc(method, params, socket).catch((error: unknown) => ({ refused: error instanceof HerdrError ? error.code : String(error) }));
      const steps = cores.flatMap((held) => held.calls).slice(from).map((call) => (call.method.startsWith("doc.") ? `${call.method} ${String(call.params["name"])}` : call.method));
      return { answer, store, steps };
    };
    /** a snapshot: the terminals and both documents at once */
    const SNAPSHOT = ["terminal.list", "doc.get herdr-app", "doc.get ovis-layout"];
    /** an edit: Ovis's document first, then the terminals and the app's document, then the write at the version read */
    const EDIT = ["doc.get ovis-layout", "terminal.list", "doc.get herdr-app", "doc.set ovis-layout"];
    const EDIT_UNCHANGED = ["doc.get ovis-layout", "terminal.list", "doc.get herdr-app"];

    const edits: [string, Record<string, unknown>, string[]][] = [
      ["pane.split", { target_pane_id: "t1", direction: "down" }, ["doc.get ovis-layout", "terminal.list", "doc.get herdr-app", "terminal.run", "doc.set ovis-layout"]],
      ["layout.set_split_ratio", { tab_id: "A1", path: [], ratio: 0.3 }, [...EDIT]],
      ["pane.resize", { pane_id: "t1", direction: "right", amount: 0.1 }, [...EDIT, ...SNAPSHOT]],
      ["pane.swap", { pane_id: "t1", direction: "right" }, [...EDIT, ...SNAPSHOT]],
      ["pane.zoom", { pane_id: "t1" }, [...EDIT, ...SNAPSHOT]],
      ["pane.move", { pane_id: "t1", destination: { type: "tab", tab_id: "A1", target_pane_id: "t2", split: "down" } }, [...EDIT, ...SNAPSHOT]],
      ["tab.move", { tab_id: "A2", insert_index: 0 }, [...SNAPSHOT, ...EDIT, ...SNAPSHOT]],
      ["workspace.move", { workspace_id: "B", insert_index: 0 }, [...SNAPSHOT, ...EDIT]],
    ];
    // a name, a move to another workspace and a close are labels and ends: the document follows the terminals
    const relabels: [string, Record<string, unknown>, string[]][] = [
      ["pane.move", { pane_id: "t3", destination: { type: "new_tab", workspace_id: "B" } }, [...SNAPSHOT, "terminal.label", ...SNAPSHOT]],
      ["workspace.rename", { workspace_id: "A", label: "api" }, [...SNAPSHOT, "terminal.label", "terminal.label", "terminal.label"]],
      ["tab.rename", { tab_id: "A1", label: "main" }, [...SNAPSHOT, "terminal.label", "terminal.label"]],
      ["pane.rename", { pane_id: "t2", label: "build" }, [...SNAPSHOT, "terminal.label"]],
      ["pane.close", { pane_id: "t3" }, ["terminal.kill", "terminal.rm"]],
      ["tab.close", { tab_id: "A2" }, [...SNAPSHOT, "terminal.kill", "terminal.rm"]],
      ["workspace.close", { workspace_id: "B" }, [...SNAPSHOT, "terminal.kill", "terminal.rm"]],
    ];
    // a new workspace or tab is a shell labeled into place: the document follows it too
    const shells: [string, Record<string, unknown>, string[]][] = [
      ["workspace.create", { label: "web" }, ["terminal.run"]],
      ["tab.create", { workspace_id: "A" }, [...SNAPSHOT, "terminal.run"]],
    ];
    for (const [method, params, expected] of [...edits, ...relabels, ...shells]) {
      const destination = (params["destination"] as { type: string } | undefined)?.type;
      it(`${method}${destination ? ` to ${destination}` : ""} asks hc in today's order`, async () => {
        const { answer, steps } = await callsOf(method, params);
        expect(answer).not.toHaveProperty("refused");
        expect(steps).toEqual(expected);
      });
    }

    it("brings a pane of another tab in after the edit that finds it outside: its labels, then the edit, then the snapshot", async () => {
      const { answer, steps } = await callsOf("pane.move", { pane_id: "t3", destination: { type: "tab", tab_id: "A1", target_pane_id: "t1", split: "right" } });
      expect(answer).toMatchObject({ move_result: { changed: true, closed_tab_id: "A2", closed_workspace_id: null } });
      expect(steps).toEqual([...EDIT_UNCHANGED, ...SNAPSHOT, "terminal.get", "terminal.label", ...EDIT, ...SNAPSHOT]);
    });

    it("reads Ovis's document before the terminals in every edit it writes", async () => {
      for (const [method, params] of edits) {
        const { steps } = await callsOf(method, params);
        const write = steps.indexOf("doc.set ovis-layout");
        const read = steps.lastIndexOf("doc.get ovis-layout", write);
        expect([method, write > -1, read > -1, read < steps.lastIndexOf("terminal.list", write)]).toEqual([method, true, true, true]);
      }
    });

    it("makes the whole edit again, Ovis's document first, when one other writer came first", async () => {
      const { answer, steps, store } = await callsOf("layout.set_split_ratio", { tab_id: "A1", path: [], ratio: 0.3 }, known(), documents(1));
      expect(answer).toEqual({ type: "ok" });
      expect(steps).toEqual([...EDIT, ...EDIT]);
      expect(store.docs.get("ovis-layout")!.version).toBe(3);
    });

    it("makes the edit once when the write fails for any reason but another writer", async () => {
      const unavailable = (): never => { throw Object.assign(new Error("busy"), { kind: "unavailable" }); };
      const { answer, steps } = await callsOf("layout.set_split_ratio", { tab_id: "A1", path: [], ratio: 0.3 }, known(), documents(), (handlers) => ({ ...handlers, "doc.set": unavailable }));
      expect(answer).toEqual({ refused: "server_unavailable" });
      expect(steps).toEqual([...EDIT]);
    });

    // FakeCore answers a call as it arrives, so an answer cannot be held: an edit whose first read fails shows
    // instead that the terminals are asked only once Ovis's document has been answered
    it("asks nothing more in an edit whose read of Ovis's document fails", async () => {
      const { answer, steps } = await callsOf("layout.set_split_ratio", { tab_id: "A1", path: [], ratio: 0.3 }, known(), documents(), (handlers) => ({
        ...handlers,
        "doc.get": (params) => {
          if (params["name"] === "ovis-layout") throw Object.assign(new Error("busy"), { kind: "unavailable" });
          return handlers["doc.get"]!(params);
        },
      }));
      expect(answer).toEqual({ refused: "server_unavailable" });
      expect(steps).toEqual(["doc.get ovis-layout"]);
    });

    it("asks hc nothing for an edit on a core that writes no documents", async () => {
      const { answer, steps } = await callsOf("pane.zoom", { pane_id: "t1" }, known(), documents(), (handlers) => Object.fromEntries(Object.entries(handlers).filter(([name]) => name !== "doc.set")));
      expect(answer).toEqual({ refused: "unsupported" });
      expect(steps).toEqual([]);
    });

    // each edit that finds nothing to change: its answer, and no write
    const unchanged: [string, string, Record<string, unknown>, Record<string, unknown>, ReturnType<typeof known>?][] = [
      ["pane.resize", "a pane with no border", { pane_id: "t3", direction: "right" }, { resize: { changed: false, reason: "unchanged" } }],
      ["pane.resize", "a divider at its limit", { pane_id: "t1", direction: "left", amount: 0.5 }, { resize: { changed: false, reason: "unchanged" } }, known(null, 0.1)],
      ["pane.swap", "toward no neighbour", { pane_id: "t1", direction: "left" }, { swap: { changed: false, reason: "no_neighbor", target_pane_id: null } }],
      ["pane.swap", "with itself", { pane_id: "t1", target_pane_id: "t1" }, { swap: { changed: false, reason: "same_pane", target_pane_id: "t1" } }],
      ["pane.swap", "with another tab's pane", { pane_id: "t1", target_pane_id: "t3" }, { swap: { changed: false, reason: "cross_tab", target_pane_id: "t3" } }],
      ["pane.zoom", "of a tab's only pane", { pane_id: "t3" }, { zoom: { changed: false, reason: "single_pane", zoomed: false } }],
      ["pane.zoom", "off where nothing is zoomed", { pane_id: "t1", mode: "off" }, { zoom: { changed: false, reason: "already_unzoomed", zoomed: false } }],
      ["pane.zoom", "on where it is zoomed", { pane_id: "t1", mode: "on" }, { zoom: { changed: false, reason: "already_zoomed", zoomed: true } }, known("t1")],
      ["pane.move", "beside itself", { pane_id: "t1", destination: { type: "tab", tab_id: "A1", target_pane_id: "t1", split: "down" } }, { move_result: { changed: false, reason: "same_pane" } }],
      ["layout.set_split_ratio", "where no split is", { tab_id: "A2", path: [], ratio: 0.3 }, { refused: "split_not_found" }],
      // a name as it is: labeled again, never a document
      ["pane.rename", "to the name it has", { pane_id: "t1", label: "logs" }, { type: "ok" }],
    ];
    for (const [method, what, params, answered, layout] of unchanged) {
      it(`${method} ${what} writes no document`, async () => {
        const { answer, steps, store } = await callsOf(method, params, layout);
        expect(answer).toMatchObject(answered);
        expect(steps.filter((step) => step.startsWith("doc.set"))).toEqual([]);
        expect(steps.slice(0, 3)).toEqual(method === "pane.rename" ? SNAPSHOT : EDIT_UNCHANGED);
        expect(store.writes).toEqual([]);
      });
    }

    // Today these write the document again even though it comes out the same: pinned as they are.
    const rewrites: [string, Record<string, unknown>, Record<string, unknown>][] = [
      ["layout.set_split_ratio", { tab_id: "A1", path: [], ratio: 0.5 }, { type: "ok" }],
      ["tab.move", { tab_id: "A1", insert_index: 0 }, { type: "tab_list" }],
      ["workspace.move", { workspace_id: "A", insert_index: 0 }, { type: "ok" }],
      ["pane.move", { pane_id: "t2", destination: { type: "tab", tab_id: "A1", target_pane_id: "t1", split: "right" } }, { move_result: { changed: true, reason: null } }],
    ];
    for (const [method, params, answered] of rewrites) {
      it(`${method} to where it already is writes the same document again`, async () => {
        const { answer, steps, store } = await callsOf(method, params);
        expect(answer).toMatchObject(answered);
        expect(steps.filter((step) => step.startsWith("doc.set"))).toEqual(["doc.set ovis-layout"]);
        expect(store.docs.get("ovis-layout")).toEqual({ value: known(), version: 2 });
      });
    }
  });
});

describe("another machine of the core, as its own PC (#2497)", () => {
  const listed = () => [terminal("t5", { cwd: "/here" }), terminal("lab/t1", { cwd: "/there", pid: 41, foreground: { name: "bash", pid: 41 } }), terminal("lab/t2", { parent: "lab/t1" }), terminal("vps/t1")];
  const LAB_LAYOUT = { spaces: [{ id: "lab-s1", name: "lab work", tabs: [{ id: "lab-s1t1", name: "", root: { type: "row", id: "r", children: [{ type: "block", id: "b1", content: { terminal: "t1" } }] } }] }] };

  for (const remote of [false, true]) it(`keeps status times in snapshots and events on a ${remote ? "remote" : "local"} core`, async () => {
    const status = { app: "codex", state: "working" };
    const address = remote ? "lab/t1" : "t1";
    const terminals = [terminal(address, { status, status_ms: 1000 })];
    let channel = 0;
    const { socket, cores } = await setup(terminals, {
      "events.subscribe": () => ({ channel: channel = cores.at(-1)!.channel(), seq: 1, terminals }),
    }, undefined, remote ? "lab" : undefined);
    const pane = (await sessionSnapshot(socket)).panes[0];
    expect(pane).toMatchObject({ pane_id: "t1", agent_status: "working" });
    const started = Promise.withResolvers<void>();
    const received = Promise.withResolvers<EventFrame>();
    const sub = subscribeEvents([{ type: "pane.agent_status_changed", pane_id: "t1" }], {
      onStarted: () => started.resolve(),
      onEvent: (frame) => received.resolve(frame),
    }, socket);
    cleanups.push(() => sub.close());
    await started.promise;
    cores.at(-1)!.notify(channel, "event", { seq: 2, type: "status", terminal: address, data: { status: { ...status, state: "blocked" }, status_ms: 2000 } });
    const frame = await received.promise;
    expect(frame).toMatchObject({ data: { pane_id: "t1", agent_status: "blocked" } });
    expect(pane).toMatchObject({ core_status_time: { state: "working", status_ms: 1000 } });
    expect(frame.data).toMatchObject({ core_status_time: { state: "blocked", status_ms: 2000 } });
  });

  it("shows only that machine's terminals, by its own addresses, laid out by its own document", async () => {
    const { socket, cores } = await setup(listed(), { "doc.get": (params) => ({ value: params["on"] === "lab-id" ? LAB_LAYOUT : LAYOUT, version: 1 }) }, undefined, "lab");
    const snapshot = await sessionSnapshot(socket);
    expect(snapshot.workspaces.map((w) => w.label)).toEqual(["lab work"]);
    expect(snapshot.panes.map((p) => [p.pane_id, p.cwd, p.parent_pane_id ?? null])).toEqual([["t1", "/there", null], ["t2", "/home/u", "t1"]]);
    expect(cores[0]!.calls.filter((call) => call.method === "doc.get").map((call) => call.params["on"])).toEqual(["lab-id", "lab-id"]);
    expect(cores[0]!.calls.filter((call) => call.method === "terminal.list").map((call) => call.params["on"])).toEqual(["lab-id"]);
  });

  const remoteShell = terminal("lab/t1", { pid: 41, argv: ["/bin/bash"], foreground: { pid: 41, name: "bash" } });
  const nativeJob = "43 41 43 41 43 pts/2 codex";
  const startBudgetMs = 10_000;
  const listing = (rows: string) => ` 41 1 41 41 43 pts/2 bash\n ${rows}\n`;
  const ran = (text: string) => ({ code: 0, timed_out: false, truncated: false, stdout: Buffer.from(text).toString("base64"), stderr: "" });

  for (const [job, rows, app, nativePid, change] of [
    ["native Codex", nativeJob, "codex", 43],
    ["Codex below npm before a status report", "43 41 43 41 43 pts/2 node\n44 43 43 41 43 pts/2 codex-x86_64-un", null, 44],
    ["another program with stale Codex status", "43 41 43 41 43 pts/2 vim", "codex", null],
    ["Codex in the background", "43 41 43 41 43 pts/2 node\n44 43 44 41 43 pts/2 codex", "codex", null],
    ["a different terminal", "43 41 43 41 43 pts/3 codex", "codex", null],
    ["a different session", "43 41 43 51 43 pts/2 codex", "codex", null],
    ["a conflicting status report", nativeJob, "claude", null],
    ["a cut-off process listing", nativeJob, "codex", null, "truncated"],
    ["a shell script named codex", nativeJob, null, null, "shim"],
    ["bash back in front with stale status", nativeJob, "codex", null, "bash"],
    ["a new terminal process", nativeJob, "codex", null, "replaced"],
    ["a late process listing", nativeJob, "codex", null, "late"],
  ] as const) it(`checks the remote shell when hc omits the foreground (#6566): ${job}`, async () => {
    let probed = false;
    let reads = 0;
    const { socket, cores } = await setup([remoteShell], {
      "terminal.get": () => {
        if (!cores[0]!.typed.length) return remoteShell;
        const hidden = { ...remoteShell, foreground: null, status: app && { app, state: "idle" } };
        if (++reads > 1 && app === "claude") setSystemTime(new Date(Date.now() + startBudgetMs));
        if (probed && change === "bash") return { ...remoteShell, status: hidden.status };
        if (probed && change === "replaced") return { ...hidden, pid: 51 };
        return hidden;
      },
      "machine.exec": ({ argv }) => {
        if (Array.isArray(argv) && argv[0] === "/usr/bin/head") return ran(change === "shim" ? "/bin/sh\0" : "/opt/bin/codex\0");
        if (probed || change === "late") setSystemTime(new Date(Date.now() + startBudgetMs + 1));
        probed = true;
        return { ...ran(listing(rows)), truncated: change === "truncated" };
      },
    }, undefined, "lab", { platform: "darwin" });
    cleanups.push(() => { setSystemTime(); });
    const start = agentStart({ name: "codex-1", kind: "codex", paneId: "t1" }, socket);
    if (nativePid !== null) {
      expect(await start).toMatchObject({ type: "agent_started", pane_id: "t1" });
      expect(cores[0]!.calls.filter((call) => call.method === "machine.exec").map((call) => call.params)).toEqual([
        { on: "lab-id", argv: ["/usr/bin/ps", "--sid", "41", "-o", "pid=,ppid=,pgid=,sid=,tpgid=,tty=,comm="], timeout: 1 },
        { on: "lab-id", argv: ["/usr/bin/head", "-z", "-n", "1", `/proc/${nativePid}/cmdline`], timeout: 1 },
      ]);
    } else await expect(start).rejects.toMatchObject({ code: "agent_start_failed" });
    expect(cores[0]!.typed.map((write) => write.text).join("")).toBe("\u0015'codex'\r");
  });

  for (const action of ["steer", "resend", "steer without a requester"] as const) it(`holds the first message when Codex exits and hc still reports idle without a foreground (#6566) · ${action}`, async () => {
    const stale = { ...remoteShell, foreground: null, status: { app: "codex", state: "idle" } };
    let exited = false;
    const { socket, cores } = await setup([remoteShell], {
      "terminal.get": () => cores[0]!.typed.length ? stale : remoteShell,
      "terminal.list": () => ({ terminals: [stale], hidden_finished: 0 }),
      "terminal.read": () => ({ text: "bash-5.2$ ", complete: true }),
      "machine.exec": ({ argv }) => {
        if (!Array.isArray(argv)) throw new Error("expected a program");
        if (argv[0] === "/usr/bin/ps") return ran(exited ? "41 1 41 41 41 pts/2 bash\n" : listing(nativeJob));
        if (argv[0] !== "/usr/bin/head" || exited) return { ...ran(""), code: 1 };
        exited = true;
        return ran("/opt/bin/codex\0");
      },
    }, undefined, "lab", { platform: "linux" });
    const previous = process.env["HERDR_SOCKET"];
    process.env["HERDR_SOCKET"] = socket;
    cleanups.push(() => { if (previous === undefined) delete process.env["HERDR_SOCKET"]; else process.env["HERDR_SOCKET"] = previous; });
    const frames: unknown[] = [];
    const submitted: string[] = [];
    const page: Client = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: 1, getBufferedAmount: () => 0, send: (data) => { frames.push(JSON.parse(data)); return 1; }, close() {} };
    let tail: Promise<unknown> = Promise.resolve();
    const serialize = <T,>(_pane: string, task: () => T | Promise<T>) => {
      const next = tail.then(task);
      tail = next;
      return next;
    };
    const delivery = createPendingDelivery({
      options: {}, clients: new Set([page]), attachments: new Map(), serialize, lastTyped: new Map(),
      sight: () => ({ origin: null, pty: null, claim: null, write: () => { throw new Error("unexpected direct write"); },
        facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true,
          ready: true, held: false, currentHeld: false, mirror: false, cols: 100 }) }),
      submitText: async (_pane, text) => { submitted.push(text); }, authorizeSocket: () => {},
      clientSnapshot: () => sessionSnapshot(socket), omo: { sessionOf: () => null },
      SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    });
    const ask = delivery.askFirstMessage(action === "steer without a requester" ? null : page.data.connectionId);
    ask.at("t1");
    expect(await agentStart({ name: "codex-1", kind: "codex", paneId: "t1" }, socket)).toMatchObject({ type: "agent_started" });
    expect(exited).toBe(true);
    const first = await delivery.queueFirstMessage("t1", "first words", "codex", ask);
    await serialize("t1", () => {});
    page.data.attached.set("t1", { keepSize: false });
    delivery.pending.status("t1", "idle");
    delivery.drainPending("t1");
    await serialize("t1", () => {});
    expect(cores[0]!.typed.map((write) => write.text).join("")).toBe("\u0015'codex'\r");
    expect(first).toMatchObject({ state: "held", error: { code: action === "steer without a requester" ? "first_message_unattended" : "first_message_unverified" } });
    if (action === "resend") {
      await delivery.pendingFrames.submit(page, { type: "submit", id: 10, pane_id: "t1", text: first.text, payload: first.text, delivery: "immediate", resend_id: first.id });
    } else {
      await delivery.pendingFrames["pending-action"](page, { type: "pending-action", id: 10, pane_id: "t1", pending_id: first.id, action: "steer" });
    }
    expect(cores[0]!.typed.map((write) => write.text).join("")).toBe("\u0015'codex'\r");
    expect(submitted).toEqual([]);
    expect(frames).toContainEqual(expect.objectContaining({ type: action === "resend" ? "submit-result" : "pending-result", id: 10, ok: false, code: "first_message_unverified" }));
    expect(cores[0]!.automatic).toEqual([]);
    expect(cores[0]!.calls.filter(({ method }) => method === "terminal.keys")).toEqual([]);
    expect(delivery.pending.list(FIRST_MESSAGE_OWNER, "t1")).toMatchObject([{ id: first.id, text: "first words", state: "held" }]);
    await delivery.pendingFrames["pending-action"](page, { type: "pending-action", id: 1, pane_id: "t1", pending_id: first.id, action: "discard", ...(action === "resend" ? {} : { withdrawal_only: true }) });
    expect(delivery.pending.outcome(FIRST_MESSAGE_OWNER, "t1", first.id)).toBe("discarded");
    if (action === "steer") {
      await delivery.pendingFrames.submit(page, { type: "submit", id: 11, pane_id: "t1", text: first.text, payload: first.text, delivery: "immediate" });
      expect(submitted).toEqual([first.text]);
    }
  });

  it("stops waiting for remote Codex at the start deadline without dropping hc (#6566)", async () => {
    const arrived = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<unknown>();
    const { socket, cores } = await setup([remoteShell], {
      "terminal.get": () => {
        if (!cores[0]!.typed.length) return remoteShell;
        jest.advanceTimersByTime(startBudgetMs - 500);
        return { ...remoteShell, foreground: null };
      },
      "machine.exec": () => { arrived.resolve(); return reply.promise; },
    }, undefined, "lab");
    jest.useFakeTimers();
    try {
      const start = agentStart({ name: "codex-1", kind: "codex", paneId: "t1", timeoutMs: 30_000 }, socket).catch((error: unknown) => error);
      await arrived.promise;
      const core = cores[0]!;
      const probe = core.calls.find((call) => call.method === "machine.exec")!;
      jest.advanceTimersByTime(500);
      const cancelled = core.calls.filter((call) => call.method === "$/cancelRequest");
      reply.resolve(ran(listing(nativeJob)));
      expect(await start).toMatchObject({ code: "agent_start_failed" });
      expect(cancelled.map((call) => call.params)).toEqual([{ id: probe.id }]);
      expect(core.killed).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("nests a linked worktree's workspace under its repository by git run on that machine, not on this disk", async () => {
    const asked: string[][] = [];
    const answer = (stdout: string) => ({ code: 0, timed_out: false, stdout: Buffer.from(stdout).toString("base64"), stderr: "" });
    const { socket, cores } = await setup([terminal("lab/t1", { cwd: "/srv/lab/wt" })], {
      "doc.get": (params) => ({ value: params["on"] === "lab-id" ? LAB_LAYOUT : LAYOUT, version: 1 }),
      "machine.exec": (params) => {
        const argv = params["argv"] as string[];
        asked.push(argv);
        if (argv.includes("rev-parse")) return answer("/srv/lab/wt\n/srv/lab/.git\n/srv/lab/.git/worktrees/wt\n");
        return answer("worktree /srv/lab\0HEAD abc\0branch refs/heads/main\0\0worktree /srv/lab/wt\0HEAD def\0branch refs/heads/fix\0\0");
      },
    }, undefined, "lab");
    const snapshot = await sessionSnapshot(socket);
    expect(snapshot.workspaces[0]!.worktree).toEqual({ repo_key: "/srv/lab/.git", repo_name: "lab", repo_root: "/srv/lab", checkout_path: "/srv/lab/wt", is_linked_worktree: true });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((argv) => argv.slice(argv.indexOf("/usr/bin/git"), argv.indexOf("/usr/bin/git") + 3).join(" ") === "/usr/bin/git -C /srv/lab/wt")).toBe(true);
    // aimed at that machine: without `on` the core would run git on this PC, where the folder is not
    const execs = cores[0]!.calls.filter((call) => call.method === "machine.exec");
    expect(execs.length).toBeGreaterThan(0);
    expect(execs.every((call) => call.params["on"] === "lab-id")).toBe(true);
    // in git's own words, as this PC's git runs: an older git's refused -z is told by its English message
    expect(execs.every((call) => (call.params["env"] as Record<string, string> | undefined)?.["LC_ALL"] === "C")).toBe(true);
  });

  // only this PC's core reads its terminals' environment (runtime.ts gives another machine's adapter no terminalEnv);
  // a program run without a terminal through this connection, whoever runs it, runs on that machine
  it("runs a program without a terminal on that machine, not on this PC's core", async () => {
    const { hc, cores } = await setup(listed(), { "machine.exec": () => ({ code: 0, timed_out: false, truncated: false, ms: 1, stdout: "", stderr: "" }) }, undefined, "lab");
    await hc.call("machine.exec", { argv: ["/usr/bin/env", "-0"], timeout: 5 });
    expect(cores.flatMap((core) => core.calls.filter((call) => call.method === "machine.exec").map((call) => call.params["on"]))).toEqual(["lab-id"]);
  });

  it("asks that machine's git about the folder itself, not a repository its core was started in", async () => {
    const answer = (stdout: string) => ({ code: 0, timed_out: false, truncated: false, stdout: Buffer.from(stdout).toString("base64"), stderr: "" });
    const inherited = { GIT_DIR: "/home/u/.dotfiles", GIT_WORK_TREE: "/home/u" };
    const { socket } = await setup([terminal("lab/t1", { cwd: "/srv/plain" })], {
      "doc.get": (params) => ({ value: params["on"] === "lab-id" ? LAB_LAYOUT : LAYOUT, version: 1 }),
      "machine.exec": (params) => {
        const argv = params["argv"] as string[];
        // as that machine runs it: on top of its core's environment, less what env -u takes away
        const unset = argv[0] === "/usr/bin/env" ? argv.filter((_, at) => argv[at - 1] === "-u") : [];
        if (Object.keys(inherited).some((name) => !unset.includes(name))) {
          return answer(argv.includes("rev-parse") ? "/srv/plain\n/home/u/.dotfiles\n/home/u/.dotfiles\n" : "worktree /home/u\0HEAD abc\0branch refs/heads/main\0\0");
        }
        return { code: 128, timed_out: false, truncated: false, stdout: "", stderr: Buffer.from("fatal: not a git repository").toString("base64") };
      },
    }, undefined, "lab");
    expect((await sessionSnapshot(socket)).workspaces[0]!.worktree ?? null).toBeNull();
  });

  it("draws nothing from a listing that machine's core cut short", async () => {
    const answer = (stdout: string, truncated = false) => ({ code: 0, timed_out: false, truncated, stdout: Buffer.from(stdout).toString("base64"), stderr: "" });
    const { socket } = await setup([terminal("lab/t1", { cwd: "/srv/lab/wt" })], {
      "doc.get": (params) => ({ value: params["on"] === "lab-id" ? LAB_LAYOUT : LAYOUT, version: 1 }),
      "machine.exec": (params) => (params["argv"] as string[]).includes("rev-parse") ? answer("/srv/lab/wt\n/srv/lab/.git\n/srv/lab/.git/worktrees/wt\n") : answer("worktree /srv/la", true),
    }, undefined, "lab");
    expect((await sessionSnapshot(socket)).workspaces[0]!.worktree ?? null).toBeNull();
  });

  it("lists that machine's checkouts by line when its git is older than 2.36, whatever its language", async () => {
    const answer = (stdout: string, code = 0, stderr = "") => ({ code, timed_out: false, stdout: Buffer.from(stdout).toString("base64"), stderr: Buffer.from(stderr).toString("base64") });
    const { socket } = await setup([terminal("lab/t1", { cwd: "/srv/lab/wt" })], {
      "doc.get": (params) => ({ value: params["on"] === "lab-id" ? LAB_LAYOUT : LAYOUT, version: 1 }),
      "machine.exec": (params) => {
        const argv = params["argv"] as string[];
        const english = (params["env"] as Record<string, string> | undefined)?.["LC_ALL"] === "C";
        if (argv.includes("rev-parse")) return answer("/srv/lab/wt\n/srv/lab/.git\n/srv/lab/.git/worktrees/wt\n");
        // git 2.34 (Ubuntu 22.04) in that machine's language unless told otherwise
        if (argv.includes("-z")) return answer("", 129, english ? "error: unknown switch \x60z'\n" : "Fehler: Unbekannter Schalter \x60z'\n");
        return answer("worktree /srv/lab\nHEAD abc\nbranch refs/heads/main\n\nworktree /srv/lab/wt\nHEAD def\nbranch refs/heads/fix\n\n");
      },
    }, undefined, "lab");
    expect((await sessionSnapshot(socket)).workspaces[0]!.worktree).toEqual({ repo_key: "/srv/lab/.git", repo_name: "lab", repo_root: "/srv/lab", checkout_path: "/srv/lab/wt", is_linked_worktree: true });
  });

  it("reaches each terminal by its address on the core, and starts a new one there", async () => {
    let started: Record<string, unknown> = {};
    const { socket, cores } = await setup(listed(), {
      "terminal.run": (params) => {
        started = params;
        return terminal("lab/t9", { labels: params["labels"] as Record<string, string> });
      },
    }, undefined, "lab");
    await paneSendKeys("t1", ["Up"], socket);
    expect(cores[0]!.calls.find((call) => call.method === "terminal.keys")?.params).toEqual({ terminal: "lab-id/t1", keys: ["up"] });
    const failure = await paneSendText("vps/t1", "x", socket).then(() => null, (error: unknown) => (error instanceof HerdrError ? error.code : String(error)));
    expect(failure).toBe("pane_not_found");
    await workspaceCreate({ label: "new" }, socket).catch(() => null);
    expect(started["on"]).toBe("lab-id");
  });

  it("rechecks a card after looking up the machine for a named key", async () => {
    let current = true;
    const { socket, cores } = await setup(listed(), {
      "machine.list": () => {
        current = false;
        return { machines: [{ name: "lab", id: "lab-id", host: "lab", state: "connected", target: "lab", version: "0.1.23" }] };
      },
    }, undefined, "lab");
    const key = paneSendKeys("t1", ["down"], socket, () => true, async () => current, true, inputLedger.handOff("t1", ovisWriter("card")));
    await expect(key).rejects.toMatchObject({ code: "cancelled" });
    expect(cores.flatMap(core => core.calls).some(call => call.method === "terminal.keys")).toBe(false);
  });

  it("reaches no other machine that took its name after a rename", async () => {
    // lab was renamed, and vps took the name lab: its id is not lab's
    const { socket, cores } = await setup(listed(), { "machine.list": () => ({ machines: [{ name: "lab", id: "vps-id", host: "vps", state: "connected", target: "vps", version: "0.1.23" }] }) }, undefined, "lab");
    const failure = await paneSendText("t1", "x", socket).then(() => null, (error: unknown) => (error instanceof HerdrError ? error.code : String(error)));
    expect(failure).toBe("connect_failed");
    expect(cores[0]!.typed).toEqual([]);
    expect(cores[0]!.calls.filter((call) => call.method !== "machine.list" && call.method !== "hello")).toEqual([]);
  });

  it("tells no process of that machine, and opens no checkout here", async () => {
    const { socket, cores } = await setup(listed(), {}, undefined, "lab");
    expect(await paneProcessInfo("t1", socket)).toEqual({ pane_id: "t1", other_machine: true, shell_pid: null, foreground_process_group_id: null, foreground_processes: [] });
    expect(cores).toEqual([]);
    expect((await ping(socket)).layout?.worktrees).toBe(false);
    expect(cores[0]!.calls.filter((call) => call.method === "terminal.get")).toEqual([]);
    // asked for by a message that is held to it (core/far-program.ts): apart, never as a process of this PC
    expect(await paneFarProcesses("t1", socket)).toMatchObject({ pane_id: "t1", shell_pid: 41, foreground_processes: [{ name: "bash", pid: 41 }] });
    expect(cores[0]!.calls.filter((call) => call.method === "terminal.get").map((call) => call.params)).toEqual([expect.objectContaining({ terminal: "lab-id/t1" })]);
    const refused = await worktreeList("lab-s1", socket).then(() => null, (error: unknown) => (error instanceof HerdrError ? error.code : String(error)));
    expect(refused).toBe("unsupported");
  });

  it("offers and starts an agent there from Linux or macOS by what hc says runs in its shell", async () => {
    for (const platform of ["linux", "darwin"] as const) {
      const shell = { pid: 41, name: "bash" };
      const record = terminal("lab/t1", { pid: 41, argv: ["/bin/bash"], foreground: shell });
      const holder: { cores: FakeCore[] } = { cores: [] };
      const ready = await setup([record], { "terminal.get": () => ({ ...record, foreground: holder.cores[0]?.typed.length ? { pid: 42, name: "claude" } : shell }) }, undefined, "lab", { platform, processTable: () => { throw new Error("no process table off Windows"); } });
      holder.cores = ready.cores;
      const kinds = (await agentManifests(ready.socket)).manifests.map((manifest) => manifest.agent);
      expect(kinds).toContain("claude");
      expect(kinds).toContain("codex");
      expect(kinds).not.toContain("cmd");
      await agentStart({ name: "x", kind: "claude", paneId: "t1" }, ready.socket);
      expect(ready.cores[0]!.typed.map((write) => write.text).join("")).toBe("\u0015'claude'\r");
    }
  });

  // hc names no platform: that machine's is read off its folders, the process in front's first (#3319)
  it("names that machine's process in front by its own platform, and again as a foreground event tells a new folder", async () => {
    const shim = { pid: 42, name: "letta.cmd", argv: ["letta.cmd"] };
    const { frames, ended, core, channel } = await eventFeed(
      listed(), [{ type: "pane.updated" }, { type: "pane.agent_status_changed", pane_id: "t1" }],
      [terminal("lab/t1", { cwd: "", foreground: shim })], "lab",
    );
    core.notify(channel, "event", { seq: 2, type: "status", terminal: "lab/t1", data: { status: { state: "working" } } });
    core.notify(channel, "event", { seq: 3, type: "foreground", terminal: "lab/t1", data: { ...shim, pid: 43, cwd: "C:\\Users\\u" } });
    core.notify(channel, "event", { seq: 4, type: "foreground", terminal: "lab/t1", data: { pid: 44, name: "cmd", argv: ["cmd"], cwd: "/home/u" } });
    core.notify(channel, "missed", { seq: 9, terminals: [] });
    await ended.promise;
    expect(frames).toEqual([
      { event: "pane.agent_status_changed", data: { pane_id: "t1", agent_status: "working", agent: null } },
      { event: "pane.updated", data: { type: "pane_updated", pane_id: "t1" } },
      { event: "pane.agent_status_changed", data: { pane_id: "t1", agent_status: "working", agent: "letta" } },
      { event: "pane.updated", data: { type: "pane_updated", pane_id: "t1" } },
      { event: "pane.agent_status_changed", data: { pane_id: "t1", agent_status: "working", agent: "cmd" } },
    ]);
  });

  it("streams that machine's events as its own, and none of this PC's or another machine's", async () => {
    const { frames, ended, core, channel } = await eventFeed(
      listed(), [{ type: "pane.created" }, { type: "layout.updated" }, { type: "pane.agent_status_changed", pane_id: "t1" }],
      listed(), "lab",
    );
    core.notify(channel, "event", { seq: 2, type: "status", terminal: "t1", data: { status: { app: "codex", state: "working" } } });
    core.notify(channel, "event", { seq: 3, type: "created", terminal: "vps/t3", data: { address: "vps/t3", state: "live", turn: 0 } });
    core.notify(channel, "event", { seq: 4, type: "doc", data: { name: "herdr-app", version: 2 } });
    core.notify(channel, "event", { seq: 5, type: "status", terminal: "lab/t1", data: { status: { app: "codex", state: "working" } } });
    core.notify(channel, "event", { seq: 6, type: "doc", machine: "lab", data: { name: "herdr-app", version: 2 } });
    core.notify(channel, "event", { seq: 7, type: "created", terminal: "lab/t4", data: { address: "lab/t4", state: "live", turn: 0, parent: "lab/t1" } });
    core.notify(channel, "missed", { seq: 8, terminals: [] });
    await ended.promise;
    expect(frames).toEqual([
      { event: "pane.agent_status_changed", data: { pane_id: "t1", agent_status: "working", agent: "codex" } },
      { event: "layout.updated", data: { type: "layout_updated" } },
      { event: "pane.created", data: { type: "pane_created", pane_id: "t4" } },
    ]);
  });

  it("reads a pane's place from a recent snapshot, not a list of every terminal", async () => {
    const { socket, cores } = await setup(listed(), {
      "terminal.read": () => ({ text: "ok", complete: true }),
    }, undefined, "lab");
    await sessionSnapshot(socket);
    await paneRead({ paneId: "t1", source: "detection", format: "text" }, socket);
    await paneRead({ paneId: "t2", source: "detection", format: "text" }, socket);
    const counts = new Map<string, number>();
    for (const call of cores[0]!.calls) counts.set(call.method, (counts.get(call.method) ?? 0) + 1);
    expect(counts.get("terminal.list")).toBe(1);
    expect(counts.get("doc.get")).toBe(2);
    expect(counts.get("terminal.read")).toBe(2);
  });
});

describe("reads of the core at once", () => {
  it("share the read that begins after them, never one begun before (#5227)", async () => {
    let terminals = [terminal("t1")];
    let lists = 0;
    let hold: ReturnType<typeof Promise.withResolvers<void>> | null = null;
    const held = Promise.withResolvers<void>();
    const { socket } = await setup([], {
      "terminal.list": async () => {
        lists++;
        const seen = terminals;
        if (hold !== null) {
          const release = hold;
          hold = null;
          held.resolve();
          await release.promise;
        }
        return { terminals: seen, hidden_finished: 0 };
      },
    });
    // what the wire has been asked: a snapshot call joins the reads at once as the wire takes it
    const wire = wireAt(socket)!;
    const call = wire.call.bind(wire);
    let snapshots = 0;
    const third = Promise.withResolvers<void>();
    spyOn(wire, "call").mockImplementation((method, params, handOff) => {
      const answer = call(method, params, handOff);
      if (method === "session.snapshot" && ++snapshots === 3) third.resolve();
      return answer;
    });
    const release = Promise.withResolvers<void>();
    hold = release;
    const before = lists;
    const first = sessionSnapshot(socket);
    await held.promise;
    // a pane opens while that read is under way: calls made now must see it
    terminals = [terminal("t1"), terminal("t2")];
    const later = [sessionSnapshot(socket), sessionSnapshot(socket)];
    // the read ends only once the adapter has read both calls: each then waits for the next read
    await third.promise;
    release.resolve();
    expect((await first).panes.map((pane) => pane.pane_id)).toEqual(["t1"]);
    for (const shown of await Promise.all(later)) expect(shown.panes.map((pane) => pane.pane_id)).toEqual(["t1", "t2"]);
    expect(lists - before).toBe(2);
  });
});

describe("this PC's core with other machines added to it", () => {
  const LAB = { name: "lab", id: "lab-id", host: "lab", state: "connected", target: "lab", version: "0.1.23" };
  const inTab = (address: string, extra: Partial<HcTerminal> = {}) => terminal(address, { labels: { "herdr.space": "S", "herdr.tab": "T" }, ...extra });

  /** A core whose `terminal.list` has asked `lab` too, and whose `events.subscribe` answers with what it holds, as hc's do. */
  async function linked(held: HcTerminal[], extra: Record<string, Handler> = {}) {
    const ends: string[] = [];
    const docs = new Map<string, { value: unknown; version: number }>();
    const { socket, cores } = await setup(held, {
      "doc.get": ({ name }) => docs.get(String(name)) ?? { value: null, version: 0 },
      "doc.set": ({ name, value, version }) => { docs.set(String(name), { value, version: Number(version) + 1 }); return { version: Number(version) + 1 }; },
      "terminal.list": () => ({ terminals: held.filter((entry) => entry.state === "live"), machines: [LAB], hidden_finished: 0 }),
      "events.subscribe": () => ({ channel: cores.at(-1)!.channel(), seq: 1, terminals: [...held] }),
      "terminal.run": ({ labels, cwd }) => { const made = terminal(`t${held.length + 1}`, { labels: labels as Record<string, string>, cwd: String(cwd) }); held.push(made); return made; },
      "terminal.kill": ({ terminal: id }) => { ends.push(`kill ${String(id)}`); return {}; },
      "terminal.rm": ({ terminal: id }) => { ends.push(`rm ${String(id)}`); held.splice(held.findIndex((entry) => entry.address === id), 1); return {}; },
      ...extra,
    });
    const asked = (method: string) => cores.flatMap((core) => core.calls).filter((call) => call.method === method).length;
    return { socket, cores, ends, asked };
  }

  it("waits for them once, then reads the terminals this core holds now", async () => {
    const held = [inTab("t1"), inTab("t2"), terminal("t8", { state: "finished" }), terminal("lab/t1")];
    const { socket, cores, asked } = await linked(held);
    const shown = async () => (await sessionSnapshot(socket)).panes.map((pane) => [pane.pane_id, pane.revision]);
    expect(await shown()).toEqual([["t1", 0], ["t2", 0]]);
    held[0] = inTab("t1", { turn: 4 });
    held.push(inTab("t3"));
    expect(await shown()).toEqual([["t1", 4], ["t2", 0], ["t3", 0]]);
    held.splice(1, 1);
    expect(await shown()).toEqual([["t1", 4], ["t3", 0]]);
    expect(asked("terminal.list")).toBe(1);
    // each stream was opened for its answer alone
    expect(asked("events.subscribe")).toBe(2);
    expect(cores[0]!.closed).toHaveLength(2);
  });

  it("ends a terminal another client started in a tab before hc told of it, when that tab closes", async () => {
    const held = [inTab("t1"), terminal("t2", { labels: { "herdr.space": "S", "herdr.tab": "U" } })];
    const { socket, ends, asked } = await linked(held);
    await recordEvents(socket, [{ type: "layout.updated" }]);
    await sessionSnapshot(socket);
    await sessionSnapshot(socket);
    held.push(inTab("t3"));
    await tabClose("T", socket);
    expect(ends.toSorted()).toEqual(["kill t1", "kill t3", "rm t1", "rm t3"]);
    expect(asked("terminal.list")).toBe(1);
  });

  it("splits a pane and moves its divider without asking them again", async () => {
    const { socket, asked } = await linked([inTab("t1")]);
    await sessionSnapshot(socket);
    const made = await herdrRpc<{ pane: HerdrPane }>("pane.split", { target_pane_id: "t1", direction: "right" }, socket);
    expect(made.pane).toMatchObject({ pane_id: "t2", tab_id: "T" });
    await herdrRpc("layout.set_split_ratio", { tab_id: "T", path: [], ratio: 0.3 }, socket);
    expect((await sessionSnapshot(socket)).layouts[0]!.panes.map((pane) => pane.pane_id)).toEqual(["t1", "t2"]);
    expect(asked("terminal.list")).toBe(1);
  });

  it("fails a read whose line to hc ends under it, and reads on the next line without waiting for them again", async () => {
    let drop = false;
    const held = [inTab("t1")];
    const { socket, cores, asked } = await linked(held, {
      "events.subscribe": () => {
        if (drop) cores.at(-1)!.kill();
        return { channel: cores.at(-1)!.channel(), seq: 1, terminals: [...held] };
      },
    });
    await sessionSnapshot(socket);
    drop = true;
    expect(await failure(sessionSnapshot(socket))).toBe("connect_failed");
    drop = false;
    expect((await sessionSnapshot(socket)).panes.map((pane) => pane.pane_id)).toEqual(["t1"]);
    expect([cores.length, asked("terminal.list")]).toEqual([2, 1]);
  });

  it("still lists for one of those machines shown as its own PC, whose terminals this core only mirrors", async () => {
    const { socket, cores } = await setup([terminal("lab/t1"), terminal("t5")], { "terminal.list": () => ({ terminals: [terminal("lab/t1"), terminal("t5")], machines: [LAB], hidden_finished: 0 }) }, undefined, "lab");
    for (let read = 0; read < 2; read++) expect((await sessionSnapshot(socket)).panes.map((pane) => pane.pane_id)).toEqual(["t1"]);
    const methods = cores[0]!.calls.map((call) => call.method);
    expect([methods.filter((method) => method === "terminal.list").length, methods.includes("events.subscribe")]).toEqual([2, false]);
  });
});

describe("a pane's screen read", () => {
  const block = (id: string, address: string) => ({ type: "block", id, content: { terminal: address } });
  const tab = (id: string, ...addresses: string[]) => ({ id, name: "", root: { type: "row", id: `${id}r`, children: addresses.map((address) => block(`${id}${address}`, address)) } });
  const together = { spaces: [{ id: "s1", name: "api", tabs: [tab("s1t1", "t1", "t2")] }] };
  const apart = { spaces: [{ id: "s1", name: "api", tabs: [tab("s1t1", "t1"), tab("s1t2", "t2")] }] };
  const detection = (paneId: string, socket: string) => paneRead({ paneId, source: "detection", format: "text" }, socket);

  it("reads only the screen while hc's events say no pane moved, ended or counted a turn, and the whole core again after one did", async () => {
    let channel = 0;
    let layout: unknown = together;
    const listed = [terminal("t1"), terminal("t2")];
    const { socket, cores } = await setup(listed, {
      "doc.get": () => ({ value: layout, version: 1 }),
      "terminal.read": () => ({ text: "ok", complete: true }),
      "events.subscribe": () => {
        channel = cores.at(-1)!.channel();
        // t9 is never read: its status changes tell when the adapter heard every event before them
        return { channel, seq: 1, terminals: [...listed, terminal("t9", { status: { app: "claude-code", state: "working" } })] };
      },
    });
    let heard: (() => void) | null = null;
    const started = Promise.withResolvers<void>();
    const subscription = subscribeEvents([{ type: "pane.agent_status_changed", pane_id: "t9" }], {
      onEvent: (frame) => { if (frame.event === "pane.agent_status_changed") heard?.(); },
      onStarted: () => started.resolve(),
      onClose: () => {},
    }, socket);
    cleanups.push(() => subscription.close());
    await started.promise;
    const core = cores[0]!;
    let seq = 1;
    let marker = "working";
    const told = async (...events: { type: string; terminal?: string; data?: Record<string, unknown> }[]) => {
      const done = Promise.withResolvers<void>();
      heard = done.resolve;
      marker = marker === "working" ? "blocked" : "working";
      for (const event of [...events, { type: "status", terminal: "t9", data: { status: { app: "claude-code", state: marker } } }]) core.notify(channel, "event", { seq: ++seq, ...event });
      await done.promise;
    };
    const lists = () => core.calls.filter((call) => call.method === "terminal.list").length;

    await sessionSnapshot(socket);
    let before = lists();
    const first = await detection("t2", socket);
    await detection("t1", socket);
    await detection("t2", socket);
    expect(lists() - before).toBe(0);
    expect(core.calls.filter((call) => call.method === "terminal.read")).toHaveLength(3);

    // its title, what runs in front and the grid's size leave every pane where it is
    await told({ type: "title", terminal: "t1", data: { title: "spinner" } }, { type: "foreground", terminal: "t1", data: { pid: 9, name: "claude" } },
      { type: "size", terminal: "t1", data: { cols: 80, rows: 20 } });
    before = lists();
    await detection("t1", socket);
    expect(lists() - before).toBe(0);

    // a turn counted for t1 (or a status, which hc may count one under) reads the core again for t1 alone, and that read
    // answers for t2 as well
    listed[0] = terminal("t1", { turn: 3 });
    await told({ type: "status", terminal: "t1", data: { status: { app: "claude-code", state: "working" } } }, { type: "turn", terminal: "t1", data: { turn: 3 } });
    before = lists();
    await detection("t2", socket);
    expect(lists() - before).toBe(0);
    expect((await detection("t1", socket)).revision).toBe(3);
    await detection("t2", socket);
    expect((await detection("t1", socket)).revision).toBe(3);
    expect(lists() - before).toBe(1);

    // the app's document moved t2 into a tab of its own: its next read says where it is now
    layout = apart;
    await told({ type: "doc", data: { name: LAYOUT_DOC } });
    before = lists();
    const moved = await detection("t2", socket);
    expect(lists() - before).toBe(1);
    expect(moved.tab_id).not.toBe(first.tab_id);
    const now = (await sessionSnapshot(socket)).panes.find((pane) => pane.pane_id === "t2")!;
    expect(moved.tab_id).toBe(now.tab_id);

    // t2's program ended: the core is read again for every pane (a child is placed beside its parent's tab), and t2 is gone
    listed.splice(1, 1);
    await told({ type: "finished", terminal: "t2", data: { reason: "exited", exit_code: 0 } });
    before = lists();
    await detection("t1", socket);
    expect(lists() - before).toBe(1);
    expect(await detection("t2", socket).then(() => null, (error: unknown) => (error instanceof HerdrError ? error.code : String(error)))).toBe("pane_not_found");
  });

  it("reads the whole core for each screen while no subscription hears hc's events", async () => {
    const { socket, cores } = await setup([terminal("t1")], { "terminal.read": () => ({ text: "ok", complete: true }) });
    await sessionSnapshot(socket);
    const before = cores[0]!.calls.filter((call) => call.method === "terminal.list").length;
    await detection("t1", socket);
    await detection("t1", socket);
    expect(cores[0]!.calls.filter((call) => call.method === "terminal.list").length - before).toBe(2);
  });
});

describe("herdr-core adapter, the input ledger's hand-over", () => {
  /** The stamp of output hc reads now, for a viewer whose previous frame reached `after`. */
  const readNow = (after: number) => inputLedger.stamp("t1", after, inputLedger.mark("t1"), "viewer");
  const kind = (stamp: { unknown?: true }) => stamp.unknown ? "unknown" : "foreign";

  it("records a typed write where hc's channel takes it, never while the attach it waits for is still opening", async () => {
    const asked = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<void>();
    const { socket, cores } = await setup([terminal("t1")], {
      "terminal.attach": () => { asked.resolve(); return opened.promise.then(() => ({ channel: cores.at(-1)!.channel(), terminal: terminal("t1") })); },
    });
    const start = inputLedger.mark("t1");
    const sending = paneSendText("t1", "x", socket, undefined, undefined, undefined, inputLedger.handOff("t1", ovisWriter("http")));
    await asked.promise;
    // output read while hc opens the attach came before the write: no one else's write is in its range
    const during = readNow(start);
    expect(kind(during)).toBe("unknown");
    opened.resolve();
    await sending;
    expect(cores[0]!.typed.map((write) => write.text)).toEqual(["x"]);
    expect(kind(readNow(during.through))).toBe("foreign");
  });

  it("records a prompt where hc takes it and again once hc answers, as hc may type it any time between", async () => {
    const arrived = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<{ turn: number }>();
    const { socket } = await setup([terminal("t1", { status: { app: "claude", state: "idle" } })], {
      "terminal.send": () => { arrived.resolve(); return answer.promise; },
    });
    const start = inputLedger.mark("t1");
    const prompt = agentPrompt("t1", "hello", socket, undefined, inputLedger.handOff("t1", ovisWriter("composer", "viewer")));
    await arrived.promise;
    const first = readNow(start);
    // while hc holds it nothing new is recorded: a later read can't tell
    const second = readNow(first.through);
    expect([kind(first), kind(second)]).toEqual(["foreign", "unknown"]);
    answer.resolve({ turn: 1 });
    await prompt;
    const after = readNow(second.through);
    expect([kind(after), kind(readNow(after.through))]).toEqual(["foreign", "unknown"]);
  });

  it("records named keys where hc's terminal.keys takes them", async () => {
    const arrived = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<{ turn: number }>();
    const { socket } = await setup([terminal("t1")], { "terminal.keys": () => { arrived.resolve(); return answer.promise; } });
    const start = inputLedger.mark("t1");
    const pressing = paneSendKeys("t1", ["Escape"], socket, undefined, undefined, undefined, inputLedger.handOff("t1", ovisWriter("card")));
    await arrived.promise;
    const first = readNow(start);
    expect([kind(first), kind(readNow(first.through))]).toEqual(["foreign", "unknown"]);
    answer.resolve({ turn: 0 });
    await pressing;
  });

  it("records the agent launch line typed into the pane's shell", async () => {
    const shell = { pid: 10, name: "bash" };
    const record = terminal("t1", { pid: 10, argv: ["/bin/bash"], foreground: shell });
    const { socket, cores } = await setup([record], {
      "terminal.get": () => ({ ...record, foreground: cores[0]!.typed.length > 0 ? { pid: 11, name: "claude" } : shell }),
    }, undefined, undefined, { platform: "linux", processTable: () => { throw new Error("no process table off Windows"); } });
    const start = inputLedger.mark("t1");
    await agentStart({ name: "claude-1", kind: "claude", paneId: "t1" }, socket, inputLedger.handOff("t1", ovisWriter("agent")));
    expect(kind(readNow(start))).toBe("foreign");
  });
});

describe("herdr-core adapter, the typing lease's write gate", () => {
  /** A viewer holding t1's lease, and the revokes it is told: its ack withheld until the test sends it. */
  const holding = () => {
    const revoked = Promise.withResolvers<number>();
    let seq = 0;
    ask("holder", (frame) => {
      if (frame.type === "lease-grant") seq = frame.seq;
      if (frame.type === "lease-revoke") revoked.resolve(frame.seq);
    });
    return { revoked: revoked.promise, ack: () => typingLeases.ack("t1", "holder", seq) };
  };
  /** Asks t1's lease for `connection`, keeping each grant so the test's end gives it back, the holder's own word. */
  const granted: { connection: string; seq: number }[] = [];
  const ask = (connection: string, tell: (frame: LeaseServerFrame) => void) => typingLeases.request("t1", connection, (frame) => {
    if (frame.type === "lease-grant") granted.push({ connection, seq: frame.seq });
    tell(frame);
  });
  const herdrSocket = process.env["HERDR_SOCKET"];
  afterEach(() => {
    for (const { connection, seq } of granted.splice(0)) typingLeases.release("t1", connection, seq);
    typingLeases.fresh("t1");
    if (herdrSocket === undefined) delete process.env["HERDR_SOCKET"]; else process.env["HERDR_SOCKET"] = herdrSocket;
  });
  /** The adapter as the server's own writers reach it: the ledger's sendText and sendKeys, through herdr's client to HERDR_SOCKET. */
  const served = async (...args: Parameters<typeof setup>) => {
    const core = await setup(...args);
    process.env["HERDR_SOCKET"] = core.socket;
    return core;
  };
  const keysSent = (cores: { calls: { method: string }[] }[]) => cores.flatMap((core) => core.calls).filter((call) => call.method === "terminal.keys").length;

  it("types no foreign byte into hc before the holder acks, then types it once, through the ledger's own sendText (#10)", async () => {
    const { cores } = await served([terminal("t1")]);
    const lease = holding();
    const sending = inputController.sendText(ovisWriter("http"), "t1", "x");
    await lease.revoked;
    expect(cores.flatMap((core) => core.typed)).toEqual([]);
    expect(cores.flatMap((core) => core.calls).some((call) => call.method === "terminal.attach")).toBe(false);
    lease.ack();
    await sending;
    expect(cores[0]!.typed.map((write) => write.text)).toEqual(["x"]);
  });

  it("hands hc no named key before the holder acks and exactly one after, through the ledger's own sendKeys (#10)", async () => {
    const { cores } = await served([terminal("t1")]);
    const lease = holding();
    const pressing = inputController.sendKeys(ovisWriter("card"), "t1", ["Escape"]);
    await lease.revoked;
    expect(keysSent(cores)).toBe(0);
    lease.ack();
    await pressing;
    expect(keysSent(cores)).toBe(1);
  });

  it("grants no other connection while the holder's own typing waits for hc's attach, and types it once that opens (#1)", async () => {
    const asked = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<void>();
    const { cores } = await served([terminal("t1")], {
      "terminal.attach": () => { asked.resolve(); return opened.promise.then(() => ({ channel: cores.at(-1)!.channel(), terminal: terminal("t1") })); },
    });
    let seq = 0;
    ask("holder", (frame) => { if (frame.type === "lease-grant") seq = frame.seq; });
    const typing = inputController.sendText(typingOf("holder"), "t1", "own");
    await asked.promise;
    typingLeases.release("t1", "holder", seq);
    const told: string[] = [];
    ask("other", (frame) => told.push(frame.type));
    expect(told).toEqual(["lease-end"]);
    opened.resolve();
    await typing;
    expect(cores[0]!.typed.map((write) => write.text)).toEqual(["own"]);
    ask("other", (frame) => told.push(frame.type));
    expect(told).toEqual(["lease-end", "lease-grant"]);
  });

  for (const run of ["typed", "named"] as const) {
    it(`hands no ${run} key of a card that went stale while the revoke was out, and says cancelled (#4)`, async () => {
      const { socket, cores } = await setup([terminal("t1")]);
      const lease = holding();
      let live = true;
      const keys = run === "typed" ? ["y"] : ["Escape"];
      const pressing = paneSendKeys("t1", keys, socket, () => live, undefined, true, inputLedger.handOff("t1", ovisWriter("card")))
        .then(() => null, (error: unknown) => (error instanceof HerdrError ? error.code : String(error)));
      await lease.revoked;
      live = false;
      lease.ack();
      expect(await pressing).toBe("cancelled");
      expect([cores.flatMap((core) => core.typed), keysSent(cores)]).toEqual([[], 0]);
    });
  }

  it.skipIf(process.platform !== "linux")("does not submit a Codex draft when the queue collapses during terminal.attach", async () => {
    const home = mkdtempSync(join(tmpdir(), "ovis-hc-queue-"));
    const id = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc01";
    mkdirSync(join(home, "sessions"));
    const file = join(home, "sessions", `rollout-${id}.jsonl`);
    const questions = [{ title: "Which split?", options: ["train", "test"] }];
    writeFileSync(file, [
      { type: "session_meta", payload: { id, cwd: home, source: "cli" } },
      { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "split", arguments: JSON.stringify({ questions }) } },
    ].map(row => JSON.stringify(row)).join("\n") + "\n");
    const fd = openSync(file, "r");
    cleanups.push(() => { closeSync(fd); rmSync(home, { recursive: true, force: true }); });
    const record = terminal("t1", { cwd: home, status: { app: "codex", state: "working" },
      foreground: { pid: process.pid, name: "codex", argv: ["codex"], cwd: home } });
    const collapsed = "• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n";
    let text = collapsed;
    let replaced = false;
    const { cores } = await served([record], {
      "terminal.read": () => ({ text, complete: true, how: "screen" }),
      "terminal.keys": ({ keys }) => {
        expect(keys).toEqual(["alt+up"]);
        text = "• Queued follow-up inputs\n  Which split?\n  › 1. train\n    2. test\n    3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n";
        return { turn: 1 };
      },
      "terminal.attach": () => {
        text = collapsed.replace("Ask Codex to do anything", "unfinished personal draft");
        replaced = true;
        return { channel: cores.at(-1)!.channel(), terminal: record };
      },
    });
    const url = new URL("http://localhost/api/pane/prompt?pane_id=t1");
    const read = await handlePromptRequest(new Request(url), url, { codexHome: home });
    const { prompt } = await read!.json() as { prompt: { question: string; id: string } };
    expect(prompt?.question).toBe("Which split?");
    const post = new URL("/api/pane/prompt/answer", url);
    const body = JSON.stringify({ pane_id: "t1", prompt_id: prompt.id, option_index: 0 });
    const reply = await handlePromptRequest(new Request(post, { method: "POST", body }), post, { codexHome: home });
    expect(replaced).toBe(true);
    expect(reply?.status).toBe(409);
    expect(cores.flatMap(core => [...core.typed, ...core.automatic])).toEqual([]);
  });

  it.each(["enter", "text"])("drops a card's %s if hc opens the attach after the target changed", async kind => {
    const attaching = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<void>();
    const { cores } = await served([terminal("t1")], {
      "terminal.attach": () => { attaching.resolve(); return opened.promise.then(() => ({ channel: cores.at(-1)!.channel(), terminal: terminal("t1") })); },
    });
    let thread = "a";
    const options = { automatic: true, guard: () => true, confirm: async () => thread === "a" };
    const writer = ovisWriter("card");
    const before = inputLedger.mark("t1");
    const sent = kind === "enter" ? inputController.sendKeys(writer, "t1", ["enter"], options)
      : inputController.sendText(writer, "t1", "answer", options);
    await attaching.promise;
    thread = "b";
    opened.resolve();
    await expect(sent).rejects.toMatchObject({ code: "cancelled" });
    expect(cores.flatMap(core => core.typed)).toEqual([]);
    expect(inputLedger.mark("t1")).toBe(before);
  });

  it("writes nothing when a card changes during terminal.attach", async () => {
    let current = true;
    const { cores } = await served([terminal("t1")], {
      "terminal.attach": () => {
        current = false;
        return { channel: cores.at(-1)!.channel(), terminal: terminal("t1") };
      },
    });
    const sending = inputController.sendText(ovisWriter("card"), "t1", "y", { confirm: async () => current });
    await expect(sending).rejects.toMatchObject({ code: "cancelled" });
    expect(current).toBe(false);
    expect(cores.flatMap(core => core.typed)).toEqual([]);
  });

  it("asks a card's confirmation again after the revoke: one refused then types nothing (#4)", async () => {
    const { socket, cores } = await setup([terminal("t1")]);
    const lease = holding();
    let answers = 0;
    const confirm = async () => ++answers === 1;
    const sending = paneSendText("t1", "2", socket, undefined, confirm, true, inputLedger.handOff("t1", ovisWriter("card")))
      .then(() => null, (error: unknown) => (error instanceof HerdrError ? error.code : String(error)));
    await lease.revoked;
    lease.ack();
    expect(await sending).toBe("cancelled");
    expect([answers, cores.flatMap((core) => core.typed)]).toEqual([2, []]);
  });

  it("grants no lease on a pane whose named key hc was given and the line then lost, until its attach is fresh (#3)", async () => {
    const pressed = Promise.withResolvers<void>();
    const { socket, cores } = await setup([terminal("t1")], { "terminal.keys": () => { pressed.resolve(); return new Promise(() => {}); } });
    const pressing = paneSendKeys("t1", ["Escape"], socket, undefined, undefined, undefined, inputLedger.handOff("t1", ovisWriter("card")))
      .then(() => null, () => "lost");
    await pressed.promise;
    cores[0]!.kill();
    expect(await pressing).toBe("lost");
    const told: string[] = [];
    ask("other", (frame) => told.push(frame.type));
    expect(told).toEqual(["lease-end"]);
    typingLeases.fresh("t1");
    ask("other", (frame) => told.push(frame.type));
    expect(told).toEqual(["lease-end", "lease-grant"]);
  });

  it("hands hc no prompt before the holder acks", async () => {
    const { socket, cores } = await setup([terminal("t1", { status: { app: "claude", state: "idle" } })], { "terminal.send": () => ({ turn: 1 }) });
    const lease = holding();
    const prompt = agentPrompt("t1", "hello", socket, undefined, inputLedger.handOff("t1", ovisWriter("composer", "holder")));
    await lease.revoked;
    expect(cores[0]!.calls.filter((call) => call.method === "terminal.send")).toEqual([]);
    lease.ack();
    await prompt;
    expect(cores[0]!.calls.filter((call) => call.method === "terminal.send")).toHaveLength(1);
  });

  it("keeps the gate through the runtime's own served registration: no named key before the ack, exactly one after (r3 #1)", async () => {
    const { cores, hc } = await setup([terminal("t1")]);
    const dir = mkdtempSync(join(tmpdir(), "ovis-forwarding-"));
    const core = coreWire(hc);
    const unserve = serveWire(join(dir, "herdr.sock"), forwarding(core.wire, () => {}));
    cleanups.push(async () => { unserve(); await core.stop(); rmSync(dir, { recursive: true, force: true }); });
    process.env["HERDR_SOCKET"] = join(dir, "herdr.sock");
    const lease = holding();
    const pressing = inputController.sendKeys(ovisWriter("http"), "t1", ["Escape"]);
    await lease.revoked;
    expect(keysSent(cores)).toBe(0);
    lease.ack();
    await pressing;
    expect(keysSent(cores)).toBe(1);
  });

  it("reports no success, and leaves the pane uncertain, when the line to hc is lost after the typing and before hc took its close (r3 #4b)", async () => {
    const { socket, cores, hc } = await setup([terminal("t1")]);
    await hc.hello();
    const line = cores.at(-1)!;
    line.answerClose = false;
    line.onTyped = () => line.kill();
    const sending = paneSendText("t1", "x", socket, undefined, undefined, undefined, inputLedger.handOff("t1", ovisWriter("http")))
      .then(() => "typed", () => "failed");
    expect(await sending).toBe("failed");
    expect(line.typed.map((write) => write.text)).toEqual(["x"]);
    const told: string[] = [];
    ask("other", (frame) => told.push(frame.type));
    expect(told).toEqual(["lease-end"]);
  });

  it("returns cancellation after opening an attach even if hc never acknowledges the close", async () => {
    let current = true;
    const { socket, cores } = await setup([terminal("t1")], {
      "terminal.attach": () => {
        const core = cores.at(-1)!;
        core.answerClose = false;
        current = false;
        return { channel: core.channel(), terminal: terminal("t1") };
      },
    });
    await expect(paneSendText("t1", "x", socket, () => current, undefined, undefined, inputLedger.handOff("t1", ovisWriter("http"))))
      .rejects.toMatchObject({ code: "cancelled" });
    expect(cores.flatMap(core => core.typed)).toEqual([]);
  });

  it("fails a typing whose stream hc closed as the attach answered, typing and recording nothing (r4 M5)", async () => {
    const { cores } = await served([terminal("t1")], {
      "terminal.attach": () => {
        const core = cores.at(-1)!;
        const channel = core.channel();
        // the answer and hc's CLOSE in one read: the stream is over before the writer resumes
        core.replyTail = encodeFrame(channel, FRAME_CLOSE, JSON.stringify({ reason: "exited" }));
        return { channel, terminal: terminal("t1") };
      },
    });
    const before = inputLedger.mark("t1");
    const typing = inputController.sendText(ovisWriter("http"), "t1", "x").then(() => "typed", () => "failed");
    expect(await typing).toBe("failed");
    expect(cores.flatMap((core) => core.typed)).toEqual([]);
    expect(inputLedger.mark("t1")).toBe(before);
    // nothing of unknown outcome either: the pane still takes a lease
    const told: string[] = [];
    ask("other", (frame) => told.push(frame.type));
    expect(told).toEqual(["lease-grant"]);
  });

  it("lets the holder's own typing through at once, with no revoke", async () => {
    const { socket, cores } = await setup([terminal("t1")]);
    let revokes = 0;
    ask("holder", (frame) => { if (frame.type === "lease-revoke") revokes++; });
    await paneSendText("t1", "own", socket, undefined, undefined, undefined, inputLedger.handOff("t1", typingOf("holder")));
    expect([cores[0]!.typed.map((write) => write.text), revokes]).toEqual([["own"], 0]);
  });
});

describe("omoPanes process facts from terminal.list", () => {
  it("reuses terminal.list foreground facts without calling terminal.get, and only asks terminal.get for sh -c jobs", async () => {
    const home = mkdtempSync(join(tmpdir(), "ovis-omo-list-"));
    const prevSocket = process.env["HERDR_SOCKET"];
    try {
      const listed = [
        terminal("t1", { pid: 1001, cwd: home, foreground: { pid: 1001, name: "bash", argv: ["/bin/bash"], cwd: home } }),
        terminal("t2", { pid: 1002, cwd: home, foreground: { pid: 1003, name: "node", argv: ["node", "/opt/omo-ai/bin/omo"], cwd: home } }),
        terminal("t3", { pid: 1004, cwd: home, foreground: { pid: 1005, name: "sh", argv: ["/bin/sh", "-c", "sleep 1"], cwd: home } }),
      ];
      const { socket, cores } = await setup(listed, { "doc.get": () => ({ value: null, version: 1 }) });
      process.env["HERDR_SOCKET"] = socket;
      const snapshot = await sessionSnapshot(socket);
      expect("process_infos" in snapshot).toBe(false);
      for (const pane of snapshot.panes) expect("process_info" in pane).toBe(false);
      const found = await omoPanes(snapshot.panes, home);
      expect(found.has("t2")).toBe(true);
      expect(found.has("t1")).toBe(false);
      // t1 and t2 are answered directly from terminal.list; only t3 (`sh -c`) needs terminal.get + job inspection.
      const gets = cores[0]!.calls.filter((call) => call.method === "terminal.get").map((call) => call.params["terminal"]);
      expect(gets).toEqual(["t3"]);
      // A pane cloned outside sessionSnapshot falls back to pane.process_info -> terminal.get.
      const cloned = snapshot.panes.map((pane) => pane.pane_id === "t2" ? { ...pane } : pane);
      expect((await omoPanes(cloned, home)).has("t2")).toBe(true);
      const getsAfterClone = cores[0]!.calls.filter((call) => call.method === "terminal.get").map((call) => call.params["terminal"]);
      expect(getsAfterClone).toEqual(["t3", "t2", "t3"]);
    } finally {
      if (prevSocket === undefined) delete process.env["HERDR_SOCKET"];
      else process.env["HERDR_SOCKET"] = prevSocket;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("herdr-core runtime & worktree optimizations", () => {
  it("coalesces concurrent in-flight reads while an event stream is active, and re-reads after an hc event invalidates it", async () => {
    let channel = 0;
    let listed = [terminal("t1")];
    let lists = 0;
    let hold: ReturnType<typeof Promise.withResolvers<void>> | null = null;
    const held = Promise.withResolvers<void>();
    const { socket, cores } = await setup([], {
      "terminal.list": async () => {
        lists++;
        const seen = listed;
        if (hold !== null) {
          const release = hold;
          hold = null;
          held.resolve();
          await release.promise;
        }
        return { terminals: seen, hidden_finished: 0 };
      },
      "events.subscribe": () => {
        channel = cores.at(-1)!.channel();
        return { channel, seq: 1, terminals: [...listed, terminal("t9", { status: { app: "claude-code", state: "working" } })] };
      },
    });
    const started = Promise.withResolvers<void>();
    let onStatus: (() => void) | null = null;
    const sub = subscribeEvents([{ type: "pane.agent_status_changed", pane_id: "t9" }], {
      onEvent: () => onStatus?.(),
      onStarted: () => started.resolve(),
      onClose: () => {},
    }, socket);
    cleanups.push(() => sub.close());
    await started.promise;

    // Concurrent calls with no intervening write/event share the single in-flight read.
    const r1 = Promise.withResolvers<void>();
    hold = r1;
    const before = lists;
    const a = sessionSnapshot(socket);
    await held.promise;
    const b = sessionSnapshot(socket);
    const c = sessionSnapshot(socket);
    r1.resolve();
    const [sa, sb, sc] = await Promise.all([a, b, c]);
    expect(lists - before).toBe(1);
    expect([sa.panes.length, sb.panes.length, sc.panes.length]).toEqual([1, 1, 1]);

    // An hc event arriving mid-read invalidates coalescing so callers arriving after it re-read.
    const held2 = Promise.withResolvers<void>();
    const r2 = Promise.withResolvers<void>();
    let waitSecond = true;
    const core = cores[0]!;
    const origList = core.handlers["terminal.list"]!;
    core.handlers["terminal.list"] = async (params) => {
      if (waitSecond) {
        waitSecond = false;
        const seen = listed;
        held2.resolve();
        await r2.promise;
        lists++;
        return { terminals: seen, hidden_finished: 0 };
      }
      return origList(params);
    };
    const before2 = lists;
    const first = sessionSnapshot(socket);
    await held2.promise;
    listed = [terminal("t1"), terminal("t2")];
    const eventSeen = Promise.withResolvers<void>();
    onStatus = eventSeen.resolve;
    core.notify(channel, "event", { seq: 2, type: "created", terminal: "t2", data: terminal("t2") });
    core.notify(channel, "event", { seq: 3, type: "status", terminal: "t9", data: { status: { app: "claude-code", state: "blocked" } } });
    await eventSeen.promise;
    const after = sessionSnapshot(socket);
    r2.resolve();
    expect((await first).panes.map((p) => p.pane_id)).toEqual(["t1"]);
    expect((await after).panes.map((p) => p.pane_id)).toEqual(["t1", "t2"]);
    expect(lists - before2).toBe(2);
  });

  it("answers pane.get and agent.get via single terminal.get without full terminal.list when placements are warm", async () => {
    const listed = [
      terminal("t1", { labels: { "herdr.space": "S", "herdr.tab": "T" }, status: { app: "claude-code", state: "working" }, title: "initial" }),
    ];
    const { socket, cores } = await setup(listed, {
      "doc.get": () => ({ value: null, version: 0 }),
      "events.subscribe": () => ({ channel: cores.at(-1)!.channel(), seq: 1, terminals: listed }),
    });
    const started = Promise.withResolvers<void>();
    const sub = subscribeEvents([{ type: "pane.created" }], { onEvent: () => {}, onStarted: () => started.resolve(), onClose: () => {} }, socket);
    cleanups.push(() => sub.close());
    await started.promise;

    await sessionSnapshot(socket);
    const core = cores[0]!;
    const listsBefore = core.calls.filter((call) => call.method === "terminal.list").length;
    const getsBefore = core.calls.filter((call) => call.method === "terminal.get").length;

    // Live title updates are reflected by terminal.get without triggering terminal.list.
    listed[0]!.title = "updated-title";
    const pane = await paneGet("t1", socket);
    expect(pane).toMatchObject({ pane_id: "t1", workspace_id: "S", tab_id: "T", title: "updated-title" });
    const agent = await agentGet("t1", socket);
    expect(agent).toMatchObject({ pane_id: "t1", agent: "claude", agent_status: "working", title: "updated-title" });

    expect(core.calls.filter((call) => call.method === "terminal.list").length - listsBefore).toBe(0);
    expect(core.calls.filter((call) => call.method === "terminal.get").length - getsBefore).toBe(2);
  });

  it("removes a worktree via atomic rename + prune without calling terminal.get, and falls back on locked worktrees", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "ovis-wt-fast-")));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const repo = join(dir, "app");
    const runGit = (...args: string[]) => Bun.spawnSync(["git", ...args], { env: testGitEnv(), stdout: "pipe", stderr: "pipe" });
    expect(runGit("init", "-q", "-b", "main", repo).exitCode).toBe(0);
    writeFileSync(join(repo, "README.md"), "hi\n");
    expect(runGit("-C", repo, "add", ".").exitCode).toBe(0);
    expect(runGit("-C", repo, "commit", "-q", "-m", "init").exitCode).toBe(0);

    const lockedWt = join(dir, "locked-wt");
    expect(runGit("-C", repo, "worktree", "add", "-q", "-b", "locked-b", lockedWt).exitCode).toBe(0);
    expect(runGit("-C", repo, "worktree", "lock", lockedWt).exitCode).toBe(0);

    const fastWt = join(dir, "fast-wt");
    expect(runGit("-C", repo, "worktree", "add", "-q", "-b", "fast-b", fastWt).exitCode).toBe(0);

    const terminals = [
      terminal("t1", { cwd: repo, labels: { "herdr.space": "S", "herdr.tab": "T1" } }),
      terminal("t2", { cwd: lockedWt, labels: { "herdr.space": "L", "herdr.tab": "T2" } }),
      terminal("t3", { cwd: fastWt, labels: { "herdr.space": "F", "herdr.tab": "T3" } }),
    ];
    const { socket, cores } = await setup(terminals, {
      "doc.get": () => ({ value: null, version: 0 }),
      "terminal.kill": (params) => {
        const found = terminals.find((entry) => entry.address === params["terminal"])!;
        found.state = "finished";
        return found;
      },
      "terminal.rm": (params) => {
        const idx = terminals.findIndex((entry) => entry.address === params["terminal"]);
        if (idx >= 0) terminals.splice(idx, 1);
        return { removed: params["terminal"] };
      },
    });
    // Locked worktree falls back to git worktree remove and refuses removal.
    await expect(worktreeRemove("L", true, socket)).rejects.toMatchObject({ code: "worktree_remove_failed" });
    expect(existsSync(lockedWt)).toBe(true);

    // Clean worktree removes immediately via atomic rename + prune without per-pane terminal.get calls.
    const getsBefore = cores[0]!.calls.filter((call) => call.method === "terminal.get").length;
    expect(await worktreeRemove("F", false, socket)).toMatchObject({ type: "worktree_removed", path: fastWt, forced: false });
    expect(existsSync(fastWt)).toBe(false);
    expect(cores[0]!.calls.filter((call) => call.method === "terminal.get").length - getsBefore).toBe(0);
    const remaining = runGit("-C", repo, "worktree", "list", "--porcelain").stdout.toString();
    expect(remaining).not.toContain(fastWt);
  });
});
