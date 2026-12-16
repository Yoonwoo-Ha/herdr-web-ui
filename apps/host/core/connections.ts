import { subscribeMachineEvents, type MachineEventDocument } from "../services/machines/machine-events.ts";
import { UNASKED_ROSTER_WIRE, wireMachineEvent, type RosterWire } from "../../../packages/protocol/compact-agents.ts";
import type { ClientRole, ServerMessage } from "../../../packages/protocol/protocol.ts";
import { OUTPUT_STALLED_CLOSE_CODE } from "../../../packages/protocol/terminal-flow.ts";
import type { SocketGrant } from "../services/access/permission-manager.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { checkedHerdrSocket, HerdrError, herdrSocketPath, LARGE_REPLY_BYTES } from "../herdr/client.ts";
import { crossingMs, OUTPUT_HARD_BYTES, OUTPUT_LOW_BYTES, OUTPUT_STALL_MS, type OutputWindow } from "../terminal/output-window.ts";
import type { PendingInputs } from "../panes/pending-input.ts";
import { PaneWatch, type PaneWatchOptions } from "../terminal/watch.ts";
import type { TelemetryIngress, TelemetrySurface } from "../../../packages/protocol/telemetry.ts";
import type { Machine, MachineEvent } from "../../../packages/protocol/machines.ts";

/** Whoever owns a socket in the core's place: it is handed the socket, each message and the close. Another PC's relay is one; an agent link session (services/fap) is another. */
export interface SocketOwner {
  bind(client: ReturnType<typeof relayClient>): void;
  message(raw: string | Buffer): void;
  close(code?: number, reason?: string): void;
  /** the browser behind it went away for now (its relay carrier suspended): no typing lease granted further on reaches it until it asks again */
  retireLeases?(): void;
}

export interface SocketData extends Partial<SocketGrant> {
  /** Only the connection server grants this document; remote terminal relays do not. */
  machineEvents?: MachineEventDocument;
  provedKey?: string;
  relay?: SocketOwner;
  /**
   * A relay device's socket while its session waits for a resume (apps/host/relay/resume.ts): its pause never holds a
   * pane back for another client, and a stop resets its stream instead of closing it.
   */
  away?: boolean;
  bridge?: boolean;
  /** A managed machine's own bearer can correlate submissions; it grants no bridge-only API access. */
  managedReceipts?: boolean;
  commandBrowser?: string;
  surface?: TelemetrySurface | undefined;
  ingress?: TelemetryIngress | undefined;
  connectionId: string;
  /** A fresh claim per attach lifetime; deleting it invalidates queued terminal keys. */
  attached: Map<string, { keepSize: boolean; visibleCards?: boolean; receiptResumeId?: string | undefined; fitGrid?: { cols: number; rows: number; drives: boolean }; /** the input ledger's number in the pane's last output frame to this connection */ writesThrough?: number }>;
  conversationInterests: Set<string>;
  conversationWatches: Set<string>;
  promptWatches: Set<string>;
  output: Map<string, OutputWindow>;
}

interface ConnectionState {
  closing: boolean;
  stopMachineEvents?: (() => void) | undefined;
  machineWire?: RosterWire;
  /** a roster notice the socket refused, sent again when it drains (drainMachineEvents) */
  pendingNotice?: (() => void) | undefined;
  revoked: boolean;
  gated?: boolean;
  /** the connection's authority: observe connections cannot type or resize */
  mode: ClientRole;
  roles: number;
  watches: Map<string, PaneView>;
  waiting: Map<string, { cols: number; rows: number }>;
  unwatchDevice?: () => void;
  unwatchGate?: () => void;
  unwatchLock?: () => void;
  recheck?: ReturnType<typeof setTimeout>;
  excused?: { frames: ExcusedFrame[]; last: number } | undefined;
}

interface ExcusedFrame { ahead: number; frame: number; timer: ReturnType<typeof setTimeout> }

/** Keyed by the very `data` object the upgrade passed, which Bun hands to every handler of the connection. */
const states = new WeakMap<SocketData, ConnectionState>();

function stateOf(client: Client): ConnectionState {
  const state = states.get(client.data);
  if (!state) throw new Error("connection state missing: the socket's data is not the object its upgrade passed");
  return state;
}

/** The data for a connection's upgrade: it starts to interact unless its access is read-only. */
export function connectionData(fields: { machineEvents?: MachineEventDocument; relay?: SocketOwner; deviceId: string | undefined; provedKey?: string; readOnly: boolean; open?: boolean; bridge?: boolean; managedReceipts?: boolean; commandBrowser?: string; surface?: TelemetrySurface; ingress?: TelemetryIngress; recheckMs?: number; untilLock?: (close: () => void) => () => void }): SocketData {
  const data: SocketData = { connectionId: crypto.randomUUID(), attached: new Map<string, { keepSize: boolean }>(), conversationInterests: new Set<string>(), conversationWatches: new Set<string>(), promptWatches: new Set<string>(), output: new Map(), ...fields };
  states.set(data, { closing: false, revoked: false, mode: fields.readOnly ? "observe" : "interact", roles: 0, watches: new Map<string, PaneView>(), waiting: new Map() });
  return data;
}

export function connectionOf(client: Client): Readonly<Pick<ConnectionState, "closing" | "mode" | "roles">> {
  return stateOf(client);
}

/** The socket drained: a roster notice it refused (setMachineEvents' notify) goes out now, with the newest revision. */
export function drainMachineEvents(client: Client): void {
  stateOf(client).pendingNotice?.();
}

/**
 * After a roster notice, how long one whose roster moved only gauges (rosterShape) waits: a working agent's context
 * meter, its status clocks and its title's spinner move every few seconds, and each notice has the client read the
 * whole roster again, tens of kilobytes on a phone's radio.
 */
export const ROSTER_GAUGE_MS = 30_000;

/** A spinner frame starting a title (Claude Code, Codex and Letta draw one while they work, "⠋ Review"). */
const TITLE_SPINNER = /^[⠀-⣿] /;

/**
 * The roster less its pane gauges: a pane's context meter, its status clocks (`core_status_time`, `changed_at`) and the
 * frame of a spinner starting a title, which reads as one frame. Restricted to pane/agent entries so non-pane fields
 * (such as plugin tokens with the same property names) are never hidden. A status, and a spinner that starts or stops,
 * still count.
 */
function stripPaneGauges<T extends { core_status_time?: unknown; changed_at?: unknown; replied_at?: unknown; context?: { used?: number; window: number | null } | null; title?: string | null; terminal_title?: string | null }>(pane: T): T {
  return {
    ...pane,
    core_status_time: undefined,
    changed_at: undefined,
    replied_at: undefined,
    ...(pane.context && typeof pane.context === "object" && "used" in pane.context ? { context: { ...pane.context, used: undefined } } : {}),
    ...(typeof pane.title === "string" ? { title: pane.title.replace(TITLE_SPINNER, "⠿ ") } : {}),
    ...(typeof pane.terminal_title === "string" ? { terminal_title: pane.terminal_title.replace(TITLE_SPINNER, "⠿ ") } : {}),
  };
}

function rosterShape(machines: readonly Machine[]): string {
  return JSON.stringify(machines.map((machine) => machine.snapshot ? {
    ...machine,
    snapshot: {
      ...machine.snapshot,
      ...(machine.snapshot.panes ? { panes: machine.snapshot.panes.map(stripPaneGauges) } : {}),
      ...(machine.snapshot.agents ? { agents: machine.snapshot.agents.map(stripPaneGauges) } : {}),
    },
  } : machine));
}

/**
 * `notify`: the client reads the roster itself (GET /api/machines) when told its revision, so a roster too big for a
 * slow carrier's queue never ends the subscription; the other documents still come whole.
 */
export function setMachineEvents(client: Client, enabled: boolean, wire: RosterWire = UNASKED_ROSTER_WIRE, notify = false): void {
  const state = stateOf(client);
  if (!enabled) { state.stopMachineEvents?.(); state.stopMachineEvents = undefined; return; }
  if (state.closing || state.stopMachineEvents) return;
  const { machineEvents } = client.data;
  if (!machineEvents) return;
  state.machineWire = wire;
  let stop: (() => void) | undefined;
  let overflowed = false;
  const end = () => {
    stop?.();
    if (state.stopMachineEvents === stop) state.stopMachineEvents = undefined;
    if (state.closing) return;
    try { client.send(JSON.stringify({ type: "machine-events-ended", use: "sse" } satisfies ServerMessage)); } catch { }
  };
  const overflow = () => { overflowed = true; if (stop) end(); };
  // a notice carries no roster, so one the socket's queue refuses ends nothing: the newest revision goes out on the next
  // drain or change, and the client reads the roster then. Each delivered notice opens a quiet of ROSTER_GAUGE_MS: a
  // roster that moved only gauges waits it out, and the newest revision goes when it ends; any other change goes at once.
  let revision = 0;
  let deliveredShape: string | undefined;
  let latestShape: string | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let held = false;
  const notice = (): void => {
    state.pendingNotice = undefined;
    held = false;
    let queued = false;
    send(client, { type: "machines-changed", revision }, () => { queued = true; state.pendingNotice = notice; });
    clearTimeout(quiet);
    if (queued) {
      quiet = undefined;
      return;
    }
    deliveredShape = latestShape;
    quiet = setTimeout(() => {
      quiet = undefined;
      if (held) notice();
    }, ROSTER_GAUGE_MS);
  };
  const tell = (event: MachineEvent) => {
    if (overflowed) return;
    if (!notify || event.type !== "machines") { send(client, { type: "machine-event", event }, overflow); return; }
    revision += 1;
    const shape = rosterShape(event.machines);
    latestShape = shape;
    if (state.pendingNotice === undefined && quiet !== undefined && shape === deliveredShape) {
      held = true;
      return;
    }
    notice();
  };
  // a client that did not say it reads the browser panels again on `browser-panels` is never sent one: it would not know it
  stop = subscribeMachineEvents(wire.browserPanels ? machineEvents : { ...machineEvents, browserPanels: undefined }, tell);
  if (notify) { const unsubscribe = stop; stop = () => { unsubscribe(); state.pendingNotice = undefined; clearTimeout(quiet); quiet = undefined; }; }
  if (state.closing) stop();
  else if (overflowed) end();
  else state.stopMachineEvents = stop;
}

export function presenceOf(raw: string | Buffer): boolean | null {
  const text = String(raw);
  if (!text.includes("\"presence\"")) return null;
  try {
    const message = JSON.parse(text) as { type?: unknown; active?: unknown };
    return message?.type === "presence" ? message.active === true : null;
  } catch {
    return null;
  }
}

export interface SocketLike {
  data: SocketData;
  readonly readyState: number;
  send(data: string): number;
  getBufferedAmount(): number;
  close(code?: number, reason?: string): void;
}

export type Client = SocketLike;

export function backlog(client: Client): number {
  return client.getBufferedAmount() - excusedBytes(client);
}

function excusedBytes(client: Client): number {
  const state = stateOf(client);
  const excused = state.excused;
  if (!excused) return 0;
  const buffered = client.getBufferedAmount();
  const drained = Math.max(0, excused.last - buffered);
  excused.last = buffered;
  let held = 0;
  excused.frames = excused.frames.filter((frame) => {
    frame.ahead = Math.max(0, frame.ahead - drained);
    if (frame.ahead === 0) { clearTimeout(frame.timer); return false; }
    held += Math.min(frame.frame, frame.ahead);
    return true;
  });
  if (excused.frames.length === 0) state.excused = undefined;
  return held;
}

export function send(client: Client, message: ServerMessage, overflow?: () => void): number {
  if (stateOf(client).closing) return 0;
  let encoded: string;
  try {
    encoded = JSON.stringify(message.type === "machine-event"
      ? { ...message, event: wireMachineEvent(message.event, stateOf(client).machineWire ?? UNASKED_ROSTER_WIRE) } : message);
  } catch { return 0; }
  return sendEncoded(client, encoded, overflow);
}

/** Serialize once and send to all open recipients (falls back to per-client send for compact-aware machine-events). */
export function broadcastMessage(recipients: Iterable<Client>, message: ServerMessage): void {
  if (message.type === "machine-event") {
    for (const client of recipients) send(client, message);
    return;
  }
  let encoded: string | undefined;
  for (const client of recipients) {
    if (stateOf(client).closing) continue;
    if (encoded === undefined) {
      try { encoded = JSON.stringify(message); } catch { return; }
    }
    sendEncoded(client, encoded);
  }
}

export function relayClient(client: Client): { send(raw: string): number; getBufferedAmount(): number; large(): number; close(code?: number, reason?: string): void } {
  return { send: (raw) => sendEncoded(client, raw), getBufferedAmount: () => backlog(client), large: () => excusedBytes(client), close: (code, reason) => client.close(code, reason) };
}

export function sendEncoded(client: Client, encoded: string, overflow?: () => void): number {
  const state = stateOf(client);
  if (state.closing) return 0;
  try {
    const bytes = Buffer.byteLength(encoded);
    const held = excusedBytes(client);
    const queued = client.getBufferedAmount() - held;
    if (overflow && queued + bytes > OUTPUT_LOW_BYTES) { overflow(); return 0; }
    const oversized = bytes > OUTPUT_HARD_BYTES && queued <= OUTPUT_HARD_BYTES && held + bytes <= LARGE_REPLY_BYTES;
    // Include JSON escaping in the transport budget, before Bun could drop a
    // frame at its own cap. An overload close is explicit and never auto-replayed.
    if (queued + (oversized ? 0 : bytes) > OUTPUT_HARD_BYTES) {
      client.close(OUTPUT_STALLED_CLOSE_CODE, "terminal output transport stalled");
      return 0;
    }
    // -1 means ALREADY queued. Never retry that frame, or terminal bytes repeat.
    const result = client.send(encoded);
    if (result === 0) { if (overflow) overflow(); else client.close(OUTPUT_STALLED_CLOSE_CODE, "output delivery failed"); }
    else {
      if (state.excused) { state.excused.last += bytes; excusedBytes(client); }
      const after = client.getBufferedAmount();
      if (oversized && after > 0) {
        const frame: ExcusedFrame = { ahead: after, frame: Math.min(bytes, after), timer: setTimeout(() => expire(client, frame), OUTPUT_STALL_MS + crossingMs(after)) };
        frame.timer.unref?.();
        state.excused ??= { frames: [], last: after };
        state.excused.frames.push(frame);
      }
    }
    return result;
  } catch {
    return 0;
  }
}

/**
 * A frame past the budget that has not drained by the time it would take on the slowest link allowed for
 * (OUTPUT_JOIN_BYTES_PER_SECOND) is a stall: nothing else counts it, so a client that stops reading would
 * otherwise hold it until TCP gives up.
 */
function expire(client: Client, frame: ExcusedFrame): void {
  const state = stateOf(client);
  if (state.closing) return;
  excusedBytes(client);
  if (state.excused?.frames.includes(frame)) client.close(OUTPUT_STALLED_CLOSE_CODE, "terminal output transport stalled");
}

/**
 * Each watch is a `herdr terminal session observe` process with three descriptors, and a watching device may ask
 * for one: without a bound, frames alone could take the PC's processes and descriptors.
 */
const WATCHES = 64;

interface PaneView {
  process: Pick<PaneWatch, "kill" | "exited">;
  over: boolean;
  stopped: boolean;
  next?: { cols: number; rows: number } | undefined;
}

export function createConnections({ clients, present, pending, devices, detachClaimed, dropClaims, startWatch = (options) => new PaneWatch(options) }: {
  clients: Set<Client>;
  present: Set<Client>;
  pending: Pick<PendingInputs<Client, unknown>, "close">;
  devices: DeviceStore;
  detachClaimed: (client: Client) => void;
  dropClaims: (client: Client) => void;
  startWatch?: (options: PaneWatchOptions) => Pick<PaneWatch, "kill" | "exited">;
}) {
  function mayType(client: Client): boolean {
    const state = stateOf(client);
    return clients.has(client) && !state.closing && !state.revoked && !client.data.readOnly && state.mode !== "observe";
  }

  function authorizeSocket(client: Client): void {
    const state = stateOf(client);
    if (state.gated) throw new HerdrError("pairing_required", "this PC now takes paired devices only: pair this device to go on");
    if (state.revoked) throw new HerdrError("device_revoked", "this device's access was revoked");
    if (client.data.readOnly || state.mode === "observe") throw new HerdrError("read_only", "this connection can only watch");
  }

  /**
   * Ends the connection when its device is revoked, at once for one revoked already: then it is not admitted. One
   * the open LAN let in ends when the pairing gate closes (the first device paired, the relay turned on), as its
   * requests are refused from then on; it is not admitted either when the gate closed while its upgrade was pending.
   */
  function admit(client: Client): boolean {
    const state = stateOf(client);
    if (client.data.open) {
      state.unwatchGate = devices.endWithGate(() => end(client, "gated"));
      if (state.revoked) return false;
    }
    if (client.data.deviceId) {
      state.unwatchDevice = devices.onRevoke(client.data.deviceId, () => end(client, "revoked"));
      if (!state.revoked && !client.data.readOnly && !devices.canDrive(client.data.deviceId)) end(client, "revoked");
      if (state.revoked) return false;
    }
    if (client.data.untilLock) {
      state.unwatchLock = client.data.untilLock(() => end(client, "revoked"));
      if (state.revoked) return false;
    }
    if (client.data.recheckMs !== undefined) state.recheck = setTimeout(() => client.close(1000, "Portal sign-in check"), client.data.recheckMs);
    return true;
  }

  function setRole(client: Client, mode: ClientRole): void {
    const state = stateOf(client);
    if (state.mode !== mode) state.roles++;
    state.mode = mode;
  }

  function stopView(view: PaneView): void {
    view.over = true;
    if (view.stopped) return;
    view.stopped = true;
    view.process.kill();
  }

  const wanted = (view: PaneView): boolean => !view.over || view.next !== undefined;

  function watchPane(client: Client, paneId: string, geometry: { cols: number; rows: number }): void {
    const { watches, waiting } = stateOf(client);
    if (waiting.has(paneId)) { waiting.set(paneId, geometry); return; }
    const current = watches.get(paneId);
    if (current && wanted(current)) {
      // A pane has one process at a time: started at each frame, frames naming one pane over and over would each
      // hold a process until the event loop turned, past any count of panes. herdr's observe process is gone within
      // a millisecond of being asked, and one that is not is killed (watch.ts)
      current.next = geometry;
      stopView(current);
      return;
    }
    let views = waiting.size;
    for (const view of watches.values()) if (wanted(view)) views++;
    if (views >= WATCHES) {
      send(client, { type: "watch-end", pane_id: paneId });
      return;
    }
    if (current) { current.next = geometry; stopView(current); }
    else if (watches.size >= WATCHES) waiting.set(paneId, geometry);
    else startView(client, paneId, geometry);
  }

  function startWaiting(client: Client): void {
    const { watches, waiting } = stateOf(client);
    for (const [paneId, geometry] of waiting) {
      if (watches.size >= WATCHES) return;
      waiting.delete(paneId);
      startView(client, paneId, geometry);
    }
  }

  function startView(client: Client, paneId: string, geometry: { cols: number; rows: number }): void {
    const { watches } = stateOf(client);
    try {
      let view: PaneView | undefined;
      const ended = (): void => {
        if (!view || watches.get(paneId) !== view || view.over) return;
        view.over = true;
        send(client, { type: "watch-end", pane_id: paneId });
      };
      const started: PaneView = view = { over: false, stopped: false, process: startWatch({
        paneId,
        ...geometry,
        socketPath: checkedHerdrSocket(herdrSocketPath()),
        onFrame: (data) => send(client, { type: "watch-data", pane_id: paneId, data }),
        onEnd: ended,
      }) };
      watches.set(paneId, started);
      const exited = (): void => {
        if (watches.get(paneId) !== started) return;
        ended();
        watches.delete(paneId);
        if (started.next) startView(client, paneId, started.next);
        startWaiting(client);
      };
      void started.process.exited.then(exited, exited);
    } catch (error) {
      console.warn(`[watch] ${paneId} could not start: ${error instanceof Error ? error.message : String(error)}`);
      send(client, { type: "watch-end", pane_id: paneId });
    }
  }

  function unwatchPane(client: Client, paneId: string): void {
    const { watches, waiting } = stateOf(client);
    if (waiting.delete(paneId)) return;
    const view = watches.get(paneId);
    if (!view) return;
    view.next = undefined;
    stopView(view);
  }

  function killWatches(client: Client): void {
    const { watches, waiting } = stateOf(client);
    for (const view of watches.values()) view.process.kill();
    watches.clear();
    waiting.clear();
  }

  function end(client: Client, reason: "stalled" | "revoked" | "gated" | "closed"): void {
    const state = stateOf(client);
    state.stopMachineEvents?.(); state.stopMachineEvents = undefined;
    switch (reason) {
      case "stalled": {
        if (state.closing) return;
        state.closing = true;
        killWatches(client);
        pending.close(client);
        clients.delete(client);
        detachClaimed(client);
        dropClaims(client);
        client.close(OUTPUT_STALLED_CLOSE_CODE, "terminal output consumer stalled");
        return;
      }
      case "revoked":
      case "gated": {
        const why = reason === "gated" ? "Pairing required" : "Device access revoked";
        if (reason === "gated") state.gated = true;
        state.revoked = true;
        state.closing = true;
        killWatches(client);
        clients.delete(client);
        present.delete(client);
        detachClaimed(client);
        dropClaims(client);
        client.data.relay?.close(1008, why);
        client.close(1008, why);
        return;
      }
      case "closed": {
        for (const frame of state.excused?.frames ?? []) clearTimeout(frame.timer);
        state.excused = undefined;
        state.unwatchDevice?.();
        state.unwatchGate?.();
        state.unwatchLock?.();
        clearTimeout(state.recheck);
        state.closing = true;
        present.delete(client);
        if (client.data.relay) { client.data.relay.close(); return; }
        killWatches(client);
        pending.close(client);
        clients.delete(client);
        detachClaimed(client);
        dropClaims(client);
        return;
      }
    }
  }

  /** Only a foreground Chat can answer. Background transcript and prompt subscriptions cannot. */
  function chatConnected(paneId: string): boolean {
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN && mayType(client) && client.data.conversationInterests.has(paneId)
        && client.data.attached.get(paneId)?.visibleCards === true) return true;
    }
    return false;
  }

  return { mayType, chatConnected, authorizeSocket, admit, setRole, watchPane, unwatchPane, killWatches, end };
}
