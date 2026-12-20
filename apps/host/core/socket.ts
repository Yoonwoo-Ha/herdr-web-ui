import type { WebSocketHandler } from "bun";
import { ACCOUNT_OPENS_ALL_CAPABILITY, accountOpensAll, OVIS_ACCOUNT_OPENS_ALL } from "../../../packages/protocol/account-devices-api.ts";
import { refuseBlock } from "../account/block-receipt.ts";
import type { ClientMessage, ClientRole, ServerFeature, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { ConnectionDiagnostics } from "../platform/connection-diagnostics.ts";
import { faultOf, HerdrError, type HerdrFailureView, LARGE_REPLY_BYTES } from "../herdr/client.ts";
import { OUTPUT_HARD_BYTES } from "../terminal/output-window.ts";
import { pasteDirectoryForAll } from "../services/files/paste.ts";
import { type Client, connectionOf, presenceOf, relayClient, send, drainMachineEvents, setMachineEvents, type SocketData } from "./connections.ts";
import { type AttachmentView, validGeometry } from "./terminals.ts";
import type { TelemetryIngress, TelemetrySurface } from "../../../packages/protocol/telemetry.ts";
import { knownMachineActions } from "../../../packages/protocol/machines.ts";
import type { Delegation } from "../../../packages/protocol/delegation.ts";
import { hostConnection } from "./connection-kinds.ts";
import { connectionAudit } from "../services/access/audit-log.ts";

const SERVER_FEATURES: ServerFeature[] = ["submit", "pending-input", "pending-hold", "secret-input", "input-ready", "take-over", "watch", "conversation-watch", "ping", "terminal-insert", "agent-only", "session-target", "pending-target", "input-receipt", "keys-receipt", "conversation-search", "conversation-watch-detached", "prompt-watch", "secret-prompts-2", "secret-prompts-3", "input-ledger", "withheld-enter"];

type Frame<K extends ClientMessage["type"]> = Extract<ClientMessage, { type: K }>;

/**
 * Device notice frames (feature "account-opens-all/1"): typed in the protocol, with no handler until the PC's journal
 * answers them, so until then they are dropped like any frame this server does not know.
 */
type AccountNoticeFrame = "notice-seen" | "notice-answer";

type FrameHandlers = { [K in Exclude<ClientMessage["type"], "presence" | AccountNoticeFrame>]: (client: Client, message: Frame<K>) => void | Promise<void> };

export type SocketHandler = Omit<WebSocketHandler<SocketData>, "open" | "message" | "close" | "drain"> & {
  open(client: Client): void | Promise<void>;
  message(client: Client, message: string | Buffer): void | Promise<void>;
  close(client: Client, code: number, reason: string): void;
  drain(client: Client): void;
};

type ConnectionFrame = "ping" | "watch" | "unwatch" | "role" | "machine-events";

const INVALID_WATCH = "pane_id must be a pane's id: a string of at most 256 characters that is not blank, holds no control character and does not begin with a hyphen";

/**
 * A `watch` or `unwatch` frame's pane, checked before anything is started for it. An id that is no string would be
 * another Map key at every frame: a watch that no later frame replaces and no unwatch names. One that begins with a
 * hyphen (blanks before it aside) would be read as an option by herdr's own command line, which is handed the id as
 * it came (watch.ts). And an id is written to the server's log and sent back when its watch cannot start: no pane's
 * id is longer than a few dozen characters, or holds a control character.
 */
function watchablePane(paneId: unknown): paneId is string {
  return typeof paneId === "string" && paneId.length <= 256 && paneId.trim() !== "" && !paneId.trim().startsWith("-") && !/[\u0000-\u001f\u007f]/.test(paneId);
}

export function createSocket({ typingLease = () => false, clients, present, stopped, admit, setRole, watchable, terminalHistory, terminalModes, watchPane, unwatchPane, end, holdPending, attachments, clientSnapshot, herdrLifetime, browserSnapshot, countVisit, drainOutput, frames, herdrFailure, chatLeft, delegations = () => [], accountEnabled = accountOpensAll(process.env[OVIS_ACCOUNT_OPENS_ALL]), rosterNotify = () => process.env["OVIS_MACHINE_EVENTS_NOTIFY"] !== "0" }: {
  chatLeft?: (() => void) | undefined;
  /** the delegated tasks a page is told when it connects, after its snapshot; none, nothing is sent */
  delegations?: () => readonly Delegation[];
  /** whether this server grants typing leases (`typing-lease`): only while it is the one Ovis on its runtime (lease-frames.ts) */
  typingLease?: () => boolean;
  herdrFailure?: HerdrFailureView | undefined;
  clients: Set<Client>;
  present: Set<Client>;
  stopped: () => boolean;
  admit: (client: Client) => boolean;
  setRole: (client: Client, mode: ClientRole) => void;
  /**
   * whether a watch can be drawn here: herdr-core has no view drawn for a viewer's grid (`hc attach
   * --observe` streams a terminal at its own size, which a release hands to the Herdr app's window)
   */
  watchable: () => boolean;
  terminalHistory: () => boolean;
  /** whether attaches carry the program's modes, so the client types a plain arrow as its terminal encodes it (`terminal-modes`) */
  terminalModes: () => boolean;
  watchPane: (client: Client, paneId: string, geometry: { cols: number; rows: number }) => void;
  unwatchPane: (client: Client, paneId: string) => void;
  end: (client: Client, reason: "closed") => void;
  holdPending: (owner: Client) => void;
  attachments: ReadonlyMap<string, AttachmentView>;
  clientSnapshot: () => Promise<SessionSnapshot>;
  herdrLifetime: () => string | undefined;
  /** a snapshot as a browser is told it: without the token values the sidebar rows hide (apps/host/herdr-host/herdr-sidebar.ts) */
  browserSnapshot: (snapshot: SessionSnapshot) => SessionSnapshot;
  countVisit: (snapshot?: Promise<SessionSnapshot>, visit?: { surface?: TelemetrySurface | undefined; ingress?: TelemetryIngress | undefined }) => void;
  drainOutput: (client: Client) => void;
  frames: Omit<FrameHandlers, ConnectionFrame>;
  accountEnabled?: boolean | undefined;
  /** whether a subscription may ask for the roster's revision in its place (machine-events-notify); OVIS_MACHINE_EVENTS_NOTIFY=0 turns it off */
  rosterNotify?: () => boolean;
}): SocketHandler {
  const websocketDiagnostics = new ConnectionDiagnostics("websocket");
  const connectionFrames = {
    "machine-events"(client: Client, message: Frame<"machine-events">): void {
      if (typeof message.enabled !== "boolean") {
        send(client, { type: "error", code: "invalid_subscription", message: "enabled must be a boolean" });
        return;
      }
      setMachineEvents(client, message.enabled, {
        compact: message.compact_agents === true, actions: knownMachineActions(message.actions), browserPanels: message.browser_panels === true,
      }, message.notify === true && rosterNotify());
    },
    ping(client: Client, message: Frame<"ping">): void {
      if (!Number.isSafeInteger(message.id)) {
        send(client, { type: "error", code: "invalid_ping", message: "id must be an integer" });
        return;
      }
      send(client, { type: "pong", id: message.id });
      return;
    },
    watch(client: Client, message: Frame<"watch">): void {
      if (!watchablePane(message.pane_id)) {
        send(client, { type: "error", code: "invalid_watch", message: INVALID_WATCH });
        return;
      }
      const geometry = validGeometry(message.cols, message.rows);
      if (!geometry) {
        send(client, { type: "error", code: "invalid_geometry", message: "cols and rows must be integers in 1..1000" });
        return;
      }
      if (!watchable()) {
        send(client, { type: "watch-end", pane_id: message.pane_id });
        return;
      }
      watchPane(client, message.pane_id, geometry);
      return;
    },
    unwatch(client: Client, message: Frame<"unwatch">): void {
      if (!watchablePane(message.pane_id)) {
        send(client, { type: "error", code: "invalid_watch", message: INVALID_WATCH });
        return;
      }
      unwatchPane(client, message.pane_id);
      return;
    },
    role(client: Client, message: Frame<"role">): void {
      if (message.mode !== "interact" && message.mode !== "observe") {
        send(client, { type: "error", code: "invalid_role", message: "mode must be interact or observe" });
        return;
      }
      if (client.data.readOnly) message.mode = "observe";
      if (message.mode === "observe") holdPending(client);
      setRole(client, message.mode);
      send(client, { type: "role-ack", mode: message.mode });
      if (message.mode === "observe") {
        for (const paneId of client.data.attached.keys()) {
          const attachment = attachments.get(paneId);
          if (attachment) {
            send(client, { type: "pane-geometry", pane_id: paneId, cols: attachment.cols, rows: attachment.rows });
          }
        }
      }
      return;
    },
  };
  const handlers: FrameHandlers = { ...connectionFrames, ...frames };
  const featuresOf = (client: Client): ServerFeature[] => {
    const features: ServerFeature[] = SERVER_FEATURES.filter((feature) => feature !== "watch" || watchable());
    if (terminalHistory()) features.push("terminal-history");
    if (terminalModes()) features.push("terminal-modes");
    if (typingLease()) features.push("typing-lease");
    if (client.data.deviceId || client.data.bridge || client.data.managedReceipts) features.push("task-receipts");
    if (client.data.machineEvents) {
      features.push("machine-events");
      if (rosterNotify()) features.push("machine-events-notify");
    }
    if (accountEnabled) features.push(ACCOUNT_OPENS_ALL_CAPABILITY);
    return features;
  };
  const sendFeatures = (client: Client, features: ServerFeature[]): void => {
    const lifetime = herdrLifetime();
    // a folder OVIS_PASTE_DIR names lets the page read an upload's path whole through it (#2771); a
    // watch-only connection, which may list no folder, is not told where it is
    const pasteDir = client.data.readOnly ? undefined : pasteDirectoryForAll();
    send(client, { type: "features", features, connection: client.data.connectionId, server_time: Date.now(), ...(lifetime === undefined ? {} : { herdr_lifetime: lifetime }), ...(pasteDir === undefined ? {} : { paste_dir: pasteDir }) });
  };

  return {
    // Terminal output already uses stream-level zstd, and control frames are tiny: avoid per-message deflate overhead.
    perMessageDeflate: false,
    // Only a last guard: send() holds each client to OUTPUT_HARD_BYTES itself, past which Bun would drop
    // the next frame, and the queue may also hold larger frames (connections.ts `backlog`), a snapshot among
    // them, as large as herdr's largest reply together (#2566, #2573).
    backpressureLimit: OUTPUT_HARD_BYTES + LARGE_REPLY_BYTES,
    closeOnBackpressureLimit: true,
    drain(client) {
      // the roster's notice first: a few bytes, where terminal output may fill the queue again at once
      drainMachineEvents(client);
      drainOutput(client);
    },
    async open(client) {
      if (!admit(client)) return;
      if (client.data.relay) { client.data.relay.bind(relayClient(client)); return; }
      clients.add(client);
      sendFeatures(client, featuresOf(client));
      const snapshot = clientSnapshot();
      if (!hostConnection(client.data)) countVisit(snapshot, { surface: client.data.surface, ingress: client.data.ingress });
      try {
        const read = await snapshot;
        send(client, { type: "snapshot", snapshot: client.data.bridge ? read : browserSnapshot(read), features: featuresOf(client), connection: client.data.connectionId });
        const tasks = delegations();
        if (tasks.length > 0) send(client, { type: "delegations", delegations: tasks });
      } catch (error) {
        const fault = faultOf(error, "snapshot_failed", herdrFailure);
        send(client, { type: "error", operation: "session.snapshot", code: fault.code, message: fault.message });
      }
    },

    async message(client, raw) {
      // Bun ends the process on a rejected websocket handler: a frame that fails past the frame handlers' own catch
      // ends its socket alone
      try {
        if (stopped() || connectionOf(client).closing) return;
        const presence = presenceOf(raw);
        if (presence === true) {
          present.add(client);
          if (!client.data.relay) countVisit(undefined, { surface: client.data.surface, ingress: client.data.ingress });
        } else if (presence === false) present.delete(client);
        if (client.data.relay) { client.data.relay.message(raw); return; }
        if (presence !== null) return;
        let message: ClientMessage;
        try {
          message = JSON.parse(String(raw)) as ClientMessage;
        } catch {
          send(client, { type: "error", code: "invalid_json", message: "message must be JSON" });
          return;
        }
        // JSON that is no object (null, a list, a number) is a frame of no known type: nothing to do
        if (typeof message !== "object" || message === null || Array.isArray(message)) return;
        // an older app's acknowledgement of a notice: this PC keeps no notices, so it decides and records nothing
        if (message.type === "notice-seen") return;
        if (message.type === "notice-answer") {
          // An older app may acknowledge a retired notification. Only Not me needs a final named receipt.
          if (typeof message.id !== "string" || message.answer !== "not_me" || !Array.isArray(message.blocks) || message.blocks.length > 2) return;
          send(client, { type: "notice-answer-result", id: message.id, receipts: message.blocks.map(refuseBlock) });
          return;
        }
        try {
          const frame = typeof message.type === "string" && Object.hasOwn(handlers, message.type)
            ? handlers[message.type as keyof FrameHandlers] as (client: Client, message: ClientMessage) => void | Promise<void> : undefined;
          const observing = connectionOf(client).mode === "observe";
          await frame?.(client, message);
          connectionAudit(client.data)?.(message, false, observing);
          if (message.type === "conversation-watch" && !message.detached) {
            const attached = client.data.attached.get(message.pane_id);
            if (attached) attached.visibleCards = message.enabled && message.visible_cards === true;
          }
          if (message.type === "detach" || (message.type === "role" && message.mode === "observe")
            || ((message.type === "conversation-watch" || message.type === "prompt-watch") && !message.enabled)) { if (!hostConnection(client.data)) chatLeft?.(); }
        } catch (error) {
          connectionAudit(client.data)?.(message, true);
          const code = error instanceof HerdrError ? error.code : "command_failed";
          // an attach that could not start names its pane: the panes of a PC share this connection, and one
          // without a pane would end every terminal on it
          const failed = code === "attach_failed" && message.type === "attach" ? { pane_id: message.pane_id } : {};
          const fault = faultOf(error, code, herdrFailure);
          send(client, { type: "error", code: fault.code, message: fault.message, ...failed });
        }
      } catch (error) {
        console.error("A WebSocket frame failed outside its handler:", error);
        client.close(1011, "frame failed");
      }
    },

    close(client, code) {
      if (!stopped() && code !== 1000 && code !== 1001) {
        const operation = client.data.relay ? "remote" : "local";
        websocketDiagnostics.failed(operation, "closed", { operation, close_code: code });
      }
      end(client, "closed");
      if (!hostConnection(client.data)) chatLeft?.();
    },
  };
}
