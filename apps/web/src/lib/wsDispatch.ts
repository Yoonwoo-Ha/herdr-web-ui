import { ACCOUNT_OPENS_ALL_CAPABILITY } from "../../../../packages/protocol/account-devices-api.ts";
import type { ServerFeature, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { opensZstdStream, terminalText, zstdBytes } from "../../../../packages/protocol/terminal-zstd.ts";
import { parseWriteStamp } from "../../../../packages/protocol/input-ledger.ts";
import { inputReady, submitReceipts } from "../../../../packages/protocol/submit.ts";
import { snapshotTimeoutMs } from "./snapshot.ts";
import type { OvisChannel } from "../../../../packages/sdk/channel.ts";
import { confirmInput, fenceInput } from "./wsInput.ts";
import type { AttachState, SocketPorts, SocketState } from "./wsState.ts";
import { matchesRequest, resolveRequest } from "./wsSubmit.ts";

/** Drops from `held` what waits for a pong (no `id`), keeping what waits for its receipt. */
function keepNumbered<T extends { id?: number }>(held: Map<string, T[]>): void {
  for (const [paneId, entries] of held) {
    const numbered = entries.filter((entry) => entry.id !== undefined);
    if (numbered.length > 0) held.set(paneId, numbered);
    else held.delete(paneId);
  }
}

/** What one socket's frames share from its connect on; each connect starts its own. */
export interface Link {
  readonly socket: OvisChannel;
  readonly epoch: number;
  earlyNoticeOffer: boolean;
  receivedSnapshot: boolean;
  readonly pendingNotices: Extract<ServerMessage, { type: "device-notice-replay" | "device-notice" }>[];
}

type PtyData = Extract<ServerMessage, { type: "pty-data" }>;
export type TerminalFrame = Omit<PtyData, "data"> & { data: string | Uint8Array };
const terminalFrames = new WeakMap<PtyData, TerminalFrame>();

export function terminalFrame(message: PtyData): TerminalFrame {
  return terminalFrames.get(message) ?? message;
}

function lazyTextFrame(message: PtyData, bytes: Uint8Array): PtyData {
  const { zstd: _compressed, ...frame } = message;
  let text: string | undefined;
  const output = { ...frame, get data() { return text ??= terminalText(bytes); } };
  terminalFrames.set(output, { ...frame, data: bytes });
  return output;
}

interface Frame {
  message: ServerMessage;
  bytes?: Uint8Array;
  reclaimFit: AttachState | undefined;
  readyPane: string | null;
  wasReady: boolean;
  unwatched: string[];
}

/** A step's answer that ends the frame there: no later step runs, the listeners' included. */
const STOP = Symbol("stop");
type Run<M extends ServerMessage> = (message: M, conn: SocketState, ports: SocketPorts, frame: Frame, link: Link) => typeof STOP | void;
interface Step { readonly types: readonly ServerMessage["type"][] | null; readonly run: Run<ServerMessage> }

/** A step for frames of these types only. */
const on = <T extends ServerMessage["type"]>(types: readonly T[], run: Run<Extract<ServerMessage, { type: T }>>): Step => ({ types, run: run as Run<ServerMessage> });
/** A step for every frame, a type no step names included. */
const every = (run: Run<ServerMessage>): Step => ({ types: null, run });

/**
 * Every step a frame can take, in the order they run. A frame takes the steps for every frame and those for its type
 * as it is when the step comes (a listener may change it), in this order, until one stops it.
 */
const STEPS: readonly Step[] = [
  on(["snapshot", "error"], (message, conn, _ports, _frame, link) => {
    if (message.type === "snapshot") {
      link.receivedSnapshot = true;
      conn.missedSnapshot = null;
    } else if (!link.receivedSnapshot && message.pane_id === undefined) {
      // A connect_failed counts only on a retry, from any PC: on a first connection herdr may be
      // restarting, and the page's own reconnect wait handles that. Older PCs do not identify the
      // operation; an unrelated command error never makes a pending snapshot fail.
      const missed = message.code === "connect_failed" ? conn.missedSnapshot !== null
        : message.operation === "session.snapshot" || message.code === "snapshot_failed"
          || (message.code === "timeout" && snapshotTimeoutMs(message.message) > 0);
      if (missed) conn.missedSnapshot = link.epoch;
    }
  }),
  on(["pty-data"], (message, conn, _ports, frame, link) => {
    const output = inflate(conn, message);
    if (output === "retired") return STOP;
    // output that will not decode leaves the terminal unknowable: attach again for a fresh replay
    if (output === "broken") { link.socket.close(); return STOP; }
    if (output) frame.bytes = output;
  }),
  on(["pong"], (message, conn, ports) => {
    const sentAt = conn.pingSentAt.get(message.id);
    conn.pingSentAt.delete(message.id);
    if (sentAt !== undefined && conn.probeIds.has(message.id)) {
      const sample = Math.max(0, performance.now() - sentAt);
      if (sample < 30_000) conn.srttMs = conn.srttMs === undefined ? sample : conn.srttMs * 7 / 8 + sample / 8;
    }
    for (const [paneId, stale] of conn.superseded) if (stale.fence !== null && message.id >= stale.fence) conn.superseded.delete(paneId);
    confirmInput(conn, ports, message.id);
  }),
  on(["pong"], (message, conn, ports) => {
    if (!conn.probeIds.has(message.id)) return;
    ports.trace.record("pong");
    conn.probeDrops = 0;
    ports.endProbe(true);
  }),
  // The server can force this connection to observe. Apply its authority before
  // waking pending submits or notifying UI handlers about the acknowledged role.
  on(["pane-geometry"], (message, conn) => {
    const state = conn.attached.get(message.pane_id);
    if (state?.announcementOwed) {
      state.announcementOwed = false;
      conn.announcements.add(message);
    }
  }),
  on(["pane-geometry"], (message, conn, _ports, frame) => {
    if (!message.windows_fit) return;
    const state = conn.attached.get(message.pane_id);
    if (state) {
      if (state.pendingKeptFit && message.fixed) {
        if (!state.keepSize && conn.mode === "interact") frame.reclaimFit = state;
        else {
          state.keepSize = true;
          state.releaseSizeOwed = false;
        }
      }
      delete state.pendingKeptFit;
      state.fitOffered = true;
    }
  }),
  on(["role-ack"], (message, conn) => {
    conn.mode = message.mode; conn.hostMode = message.mode; conn.roleChanges += 1;
    if (message.mode === "observe") for (const state of conn.attached.values()) if (state.fitOffered) state.keepSize = true;
  }),
  every((message, conn, _ports, frame) => {
    frame.readyPane = "pane_id" in message && typeof message.pane_id === "string" ? message.pane_id : null;
    frame.wasReady = frame.readyPane !== null && conn.inputReady.has(frame.readyPane);
  }),
  // A server lists its features in a first frame of their own, before the snapshot, which can wait
  // seconds on herdr; an older bridge lists them in its snapshot only. Each list is the bridge's
  // latest word, but what it restores is asked for once per connection, by the first of them. A features
  // frame counts only when trusted (trustFeatures); otherwise its snapshot says, as an older bridge's does.
  // an untrusted features frame still says how its attach replays draw: history it lists ahead of the
  // snapshot would be cut by a scrollback lowered until the snapshot came
  on(["features", "snapshot"], (message, conn) => {
    conn.terminalHistory = (message.features ?? []).includes("terminal-history");
  }),
  on(["features", "snapshot"], (message, conn, ports, frame) => {
    if (message.type === "features" && !conn.featuresTrusted(message)) return;
    const first = !conn.featuresKnown;
    conn.features = new Set(message.features ?? []);
    conn.hopMarks = { input_ledger_hops: message.input_ledger_hops ?? 0, typing_lease_hops: message.typing_lease_hops ?? 0 };
    conn.featuresKnown = true;
    conn.accountOpensAllSaid = conn.features.has(ACCOUNT_OPENS_ALL_CAPABILITY);
    // typing lost on another herdr, or on one never proven, is not this herdr's pane's, whatever its ID
    conn.lifetime = message.type === "snapshot" ? message.snapshot.herdr_lifetime : message.herdr_lifetime;
    for (const [paneId, lost] of conn.lostInput) if (lost.lifetime !== conn.lifetime) conn.lostInput.delete(paneId);
    for (const [paneId, lost] of conn.lostSecrets) if (lost.lifetime !== conn.lifetime) conn.lostSecrets.delete(paneId);
    conn.pingKnown = conn.features.has("ping");
    // a probe sent before these features (running or paused), on ping support remembered from an
    // earlier connection: this bridge does not answer pings (an older one after a reconnect), so
    // its connection is trusted as before rather than dropped at the deadline or left paused
    if (!conn.pingKnown && ports.probing()) ports.endProbe();
    // what was numbered before the bridge said it answers that frame waits for a pong instead: typing and a password's
    // keys need input-receipt, named keys (no text) keys-receipt
    const unanswered = (entry: { fence: number; id?: number }, feature: ServerFeature): void => {
      if (entry.id !== undefined && !conn.features.has(feature)) { delete entry.id; entry.fence = conn.nextPing; }
    };
    for (const entry of [...conn.unconfirmed.values()].flat()) unanswered(entry, entry.text === undefined ? "keys-receipt" : "input-receipt");
    for (const entry of [...conn.unconfirmedSecrets.values()].flat()) unanswered(entry, "input-receipt");
    if (conn.features.has("ping")) fenceInput(conn, ports);
    else {
      // no pong will come: what waits for one is trusted, what waits for its receipt still waits
      keepNumbered(conn.unconfirmed);
      keepNumbered(conn.unconfirmedSecrets);
      conn.inputFence = null;
    }
    if (!conn.features.has("input-ready")) for (const pane of conn.outputSeen) if (conn.attached.has(pane)) conn.inputReady.add(pane);
    // Capabilities arrive after open's role/attach replay. Restore only current interest,
    // never send an unknown frame to an older bridge or replay a hidden/detached chat.
    if (first && conn.features.has("conversation-watch")) {
      for (const paneId of conn.attached.keys()) {
        if (conn.conversationWanted.has(paneId)) ports.rawSend({ type: "conversation-watch", pane_id: paneId, enabled: true, visible_cards: true });
      }
    }
    if (conn.features.has("watch")) {
      if (first) for (const [paneId, grid] of conn.watched) ports.rawSend({ type: "watch", pane_id: paneId, cols: grid.cols, rows: grid.rows });
    } else {
      frame.unwatched = [...conn.watched.keys()];
      conn.watched.clear();
    }
    conn.markFeatures();
  }),
  on(["error"], (message, _conn, ports) => {
    if (message.code === "attach_held") ports.trace.record("input_held", {}, true);
  }),
  on(["watch-end"], (message, conn, ports) => {
    // Before the fence's pong, the end may be a superseded view's, sent before the server read the
    // frame that ended it: it names no view. Start the current view again rather than drop it, so
    // the next unwatch still reaches the server; once every superseded view could have ended, an
    // end is this view's own. Each superseded view skips one end, and the re-send adds none: a
    // view the server cannot start ends again at once, and that end reaches the page.
    const grid = conn.watched.get(message.pane_id);
    const stale = conn.superseded.get(message.pane_id);
    if (stale) {
      stale.ends -= 1;
      if (stale.ends <= 0) conn.superseded.delete(message.pane_id);
    }
    if (stale && grid) {
      ports.rawSend({ type: "watch", pane_id: message.pane_id, cols: grid.cols, rows: grid.rows });
      return STOP;
    }
    conn.watched.delete(message.pane_id);
  }),
  on(["pty-data"], (message, conn) => { conn.outputSeen.add(message.pane_id); }),
  // a stamp is the attached pane's: output still on its way after a detach sets none. A frame with no stamp (output
  // the bridge made itself) says nothing of the pane's writes; one that is no stamp leaves the pane unknown, and goes on
  // to every later step and listener with its bytes but without it
  on(["pty-data"], (message, conn, _ports, frame) => {
    if (message.writes === undefined) return;
    const stamp = parseWriteStamp(message.writes);
    if (stamp === null) {
      const { writes: _notStamp, ...bytes } = message;
      frame.message = bytes;
    }
    if (!conn.attached.has(message.pane_id)) return;
    if (stamp) conn.paneWrites.set(message.pane_id, stamp); else conn.paneWrites.delete(message.pane_id);
  }),
  on(["input-ready", "pty-data"], (message, conn) => {
    if (conn.attached.has(message.pane_id) && inputReady(message, conn.featuresKnown ? conn.features : undefined)) {
      conn.inputReady.add(message.pane_id);
    }
  }),
  on(["input-ready", "pty-exit", "error"], (message, conn) => {
    if ((message.type === "input-ready" && message.ready === false) || message.type === "pty-exit" || (message.type === "error" && message.pane_id && ["attach_held", "input_not_ready"].includes(message.code))) conn.inputReady.delete(message.pane_id!);
  }),
  every((message, conn, ports, frame) => {
    if (frame.readyPane !== null && (message.type === "input-ready" || frame.wasReady !== conn.inputReady.has(frame.readyPane))) ports.changeLease(frame.readyPane);
  }),
  on(["submit-result", "pending-messages"], (frame, conn, ports) => {
    for (const message of submitReceipts(frame, (id) => conn.requests.get(id))) {
      resolveRequest(conn, ports, message.id, message.ok ? {
        ok: true,
        ...(message.pending ? { pending: message.pending } : {}),
        ...(message.replayed === true ? { replayed: true as const } : {}),
        ...(message.typed_now === true ? { typedNow: true as const } : {}),
        ...(typeof message.sending_at === "string" ? { sendingAt: message.sending_at } : {}),
      } : {
        ok: false, code: message.code ?? "submit_failed", message: message.message ?? "the pane did not take the message",
        ...(message.draft ? { draft: message.draft } : {}),
        ...(!message.draft && typeof message.box === "string" ? { box: message.box } : {}),
      });
    }
  }),
  on(["pending-result"], (message, conn, ports) => {
    if (!matchesRequest(conn, message.id, "pending-action", message.pane_id, message.pending_id)) return;
    resolveRequest(conn, ports, message.id, message.ok ? { ok: true } : { ok: false, code: message.code ?? "pending_failed", message: message.message ?? "the pending message was not changed" });
  }),
  on(["secret-result"], (message, conn, ports) => {
    if (!matchesRequest(conn, message.id, "secret", message.pane_id)) return;
    resolveRequest(conn, ports, message.id, message.ok ? { ok: true } : { ok: false, code: message.code ?? "secret_failed", message: "Secret was not sent. Check the prompt and enter it again." });
  }),
  on(["input-result"], (message, conn) => {
    const typed = conn.unconfirmed.get(message.pane_id);
    const left = typed?.filter((entry) => entry.id !== message.id);
    if (left && left.length > 0) conn.unconfirmed.set(message.pane_id, left);
    else conn.unconfirmed.delete(message.pane_id);
    const secrets = conn.unconfirmedSecrets.get(message.pane_id)?.filter((entry) => entry.id !== message.id);
    if (secrets && secrets.length > 0) conn.unconfirmedSecrets.set(message.pane_id, secrets);
    else conn.unconfirmedSecrets.delete(message.pane_id);
  }),
  on(["insert-result"], (message, conn, ports) => {
    if (!matchesRequest(conn, message.id, "insert", message.pane_id)) return;
    resolveRequest(conn, ports, message.id, message.ok ? { ok: true } : { ok: false, code: message.code ?? "insert_failed", message: message.message ?? "the pane did not take the text" });
  }),
  // A terminal/parser failure is not malformed JSON and must not disappear.
  on(["features"], (message, conn, _ports, _frame, link) => {
    if (conn.featuresKnown) return;
    link.earlyNoticeOffer = message.features?.includes(ACCOUNT_OPENS_ALL_CAPABILITY) === true;
    if (!link.earlyNoticeOffer) link.pendingNotices.length = 0;
  }),
  on(["device-notice", "device-notice-replay"], (message, conn, ports, _frame, link) => {
    if (ports.accountOpensAll()) return;
    // A first-connect offer can precede its trusted snapshot; retain frames only after that offer.
    if (link.earlyNoticeOffer && !conn.featuresKnown) link.pendingNotices.push(message);
    return STOP;
  }),
  every((message, _conn, ports, frame) => {
    ports.emit(frame.bytes && message.type === "pty-data" ? lazyTextFrame(message, frame.bytes) : message);
  }),
  on(["pane-geometry"], (message, conn, ports, frame) => {
    const reclaimFit = frame.reclaimFit;
    if (reclaimFit && conn.attached.get(message.pane_id) === reclaimFit
      && !reclaimFit.keepSize && conn.mode === "interact") {
      ports.attach(message.pane_id, reclaimFit.cols, reclaimFit.rows, false, true);
    }
  }),
  every((_message, conn, ports, _frame, link) => {
    if (conn.featuresKnown && link.pendingNotices.length > 0) {
      const confirmed = link.pendingNotices.splice(0);
      if (ports.accountOpensAll()) for (const notice of confirmed) ports.emit(notice);
    }
  }),
  every((_message, _conn, ports, frame) => { for (const paneId of frame.unwatched) ports.emit({ type: "watch-end", pane_id: paneId }); }),
];

/** Apply the connection's state changes before handing the frame to UI listeners. */
export function dispatchFrame(conn: SocketState, ports: SocketPorts, link: Link, message: ServerMessage): void {
  if (conn.socket !== link.socket) return;
  const frame: Frame = { message, reclaimFit: undefined, readyPane: null, wasReady: false, unwatched: [] };
  for (const step of STEPS) {
    if (step.types !== null && !(step.types as readonly string[]).includes(frame.message.type)) continue;
    if (step.run(frame.message, conn, ports, frame, link) === STOP) return;
  }
}

/**
 * A stream's frames all come on this connection, in order, from offset 0: each compressed one must decode to exactly
 * the bytes its offset moved by. A stream the page detached may still have frames in flight; compressed ones of those
 * are dropped, as their decoder went with the pane, and so are those of a stream first seen while its pane is detached.
 */
function inflate(conn: SocketState, frame: PtyData): Uint8Array | undefined | "retired" | "broken" {
  const { zstd } = frame;
  if (!frame.flow) return zstd === undefined ? undefined : "broken";
  let stream = conn.zstdStreams.get(frame.pane_id);
  if (stream?.stream !== frame.flow.stream_id) {
    stream = { stream: frame.flow.stream_id, offset: 0, ...(conn.attached.has(frame.pane_id) ? {} : { retired: true as const }) };
    conn.zstdStreams.set(frame.pane_id, stream);
  }
  const from = stream.offset;
  stream.offset = frame.flow.offset;
  if (zstd === undefined) return;
  if (stream.retired) return "retired";
  try {
    if (!stream.next && opensZstdStream(zstd)) stream.next = zstdBytes();
    if (!stream.next) throw new Error("compressed output before its stream began");
    return stream.next(zstd, frame.flow.offset - from);
  } catch {
    conn.zstdStreams.delete(frame.pane_id);
    return "broken";
  }
}
