/**
 * A delegated task's one send (delegations.ts), made by the host itself as one more connection of its own socket
 * handlers: the same immediate agent-only Chat submit a page makes, to the pinned target (`expected_target`), under
 * the task id as its command key, on a connection whose receipts are that task's alone (a receipt ID no other client
 * knows) and that carries the asker's own grant: a device revoked, or no longer allowed to drive, before the paste or
 * Enter types nothing. Every check a page's send passes through applies unchanged (pending-frames.ts); nothing here
 * writes to a pane. Its end says exactly whether typing
 * started: `refused` only when nothing was or will be typed, `sent` once typing started.
 */
import { withoutTrailingBreaks } from "../../../packages/protocol/launch-rules.ts";
import type { ServerMessage } from "../../../packages/protocol/protocol.ts";
import { inputReady, submitFrame, submitReceipts } from "../../../packages/protocol/submit.ts";
import { submitNotTyped } from "../../../packages/protocol/submit-outcome.ts";
import { markHostConnection } from "./connection-kinds.ts";
import type { SocketGrant } from "../services/access/permission-manager.ts";
import { connectionData, type Client } from "./connections.ts";
import type { SendResult, Sending } from "./delegations.ts";

export interface ConnectionHooks {
  open(client: Client): unknown;
  message(client: Client, raw: string): unknown;
  close(client: Client, code: number, reason: string): unknown;
  /** the key the connection's send of `requestId` to `paneId` has its receipts by (task-receipts.ts keyOf) */
  scopeOf(client: Client, paneId: string, requestId: string): string | undefined;
}

/** The asker's grant, as the route read it; a caller with none (this PC's own SDK) asks as this PC does. */
function grantOf(grant: unknown): SocketGrant {
  const given = grant as Partial<SocketGrant> | undefined;
  return {
    deviceId: typeof given?.deviceId === "string" ? given.deviceId : undefined, readOnly: given?.readOnly === true,
    ...(given?.open === true ? { open: true } : {}), ...(typeof given?.recheckMs === "number" ? { recheckMs: given.recheckMs } : {}),
    ...(given?.untilLock ? { untilLock: given.untilLock } : {}),
  };
}

/** How long a send may take from its connection to its end, a queued row's wait for its turn included. */
export const DELEGATION_SEND_MS = 60_000;
const SUBMIT_ID = 1;

/** The exact payload used by Chat and the first-turn report check. */
export const delegatedText = (text: string) => withoutTrailingBreaks(text).replace(/\r\n?/g, "\n");

export function sendDelegatedTask(hooks: ConnectionHooks, order: { id: string; paneId: string; text: string; binding: string; grant: unknown },
  deadlineMs = DELEGATION_SEND_MS): Sending {
  const ended = Promise.withResolvers<SendResult>();
  let phase: "opening" | "attached" | "submitted" | "queued" | "done" = "opening";
  let queuedRow: string | undefined;
  /** the queued row's state as the host last told it */
  let rowState: string | undefined;
  let aborted = false;
  let open = true;
  const text = delegatedText(order.text);
  const client: Client = {
    data: markHostConnection(connectionData({ ...grantOf(order.grant), managedReceipts: true, commandBrowser: crypto.randomUUID() })),
    get readyState() { return open ? 1 : 3; },
    send(raw) {
      // the attached terminal's output, which this connection never reads
      if (raw.startsWith('{"type":"pty-data"')) return raw.length;
      queueMicrotask(() => { try { frame(JSON.parse(raw) as ServerMessage); } catch { finish({ unknown: true }); } });
      return raw.length;
    },
    getBufferedAmount: () => 0,
    close: () => finish({ unknown: true }),
  };
  const timer = setTimeout(() => finish(phase === "opening" || phase === "attached" ? { refused: { code: "submit_timeout", message: "The target did not take input in time; nothing was typed" } } : { unknown: true }), deadlineMs);
  (timer as { unref?: () => void }).unref?.();

  function finish(result: SendResult): void {
    if (phase === "done") return;
    phase = "done";
    clearTimeout(timer);
    ended.resolve(result);
    if (!open) return;
    open = false;
    void Promise.resolve(hooks.close(client, 1000, "Done")).catch(() => undefined);
  }

  const deliver = (raw: unknown): void => { void Promise.resolve(hooks.message(client, JSON.stringify(raw))).catch(() => finish({ unknown: true })); };
  const notTyped = (message: string): SendResult => ({ refused: { code: "cancelled", message } });
  /**
   * The cancel, as a page that stops typing says it (the socket's role frame): from then on a write this connection's
   * submit has not made is refused at its last check, and a row of it still queued is held; one already being typed
   * goes on (pending-input.ts hold).
   */
  const watchOnly = (): void => { deliver({ type: "role", mode: "observe" }); };

  function frame(message: ServerMessage): void {
    if (phase === "done") return;
    if (phase === "opening" && (message.type === "features" || message.type === "snapshot")) {
      phase = "attached";
      deliver({ type: "attach", pane_id: order.paneId, cols: 80, rows: 24, keep_size: true });
    } else if (phase === "attached" && message.type === "input-ready" && message.pane_id === order.paneId && inputReady(message)) {
      if (aborted) return finish({ refused: { code: "cancelled", message: "The task was cancelled before it was sent; nothing was typed" } });
      phase = "submitted";
      deliver(submitFrame(SUBMIT_ID, order.paneId, text, { delivery: "immediate", agentOnly: true, expectedTarget: order.binding, commandKey: order.id }));
    } else if (phase === "submitted" && message.type === "submit-result") {
      const [receipt] = submitReceipts(message, (id) => id === SUBMIT_ID ? { type: "submit", paneId: order.paneId } : undefined);
      if (!receipt) return;
      if (!receipt.ok) {
        const code = receipt.code ?? "submit_refused";
        return finish(submitNotTyped(code) || code === "read_only" ? { refused: { code, message: receipt.message ?? "The send was refused" } } : { unknown: true });
      }
      const row = receipt.pending;
      if (!row) return finish({ sent: true });
      if (row.state === "held" && aborted) return finish(notTyped("The task was held by its cancel; nothing was typed"));
      if (row.state === "held" || row.state === "uncertain" || !row.id) return finish({ unknown: true });
      // queued behind the agent's turn: it goes once that turn ends, and this connection follows it until then
      phase = "queued";
      queuedRow = row.id;
      rowState = row.state;
      // a cancel that came while the submit was decided: the row may have been queued after its hold, so it is held now
      if (aborted) watchOnly();
    } else if (phase === "queued" && message.type === "pending-messages" && message.pane_id === order.paneId) {
      const removed = message.removed?.find((entry) => entry.id === queuedRow);
      const state = message.messages.find((entry) => entry.id === queuedRow)?.state;
      if (state !== undefined) rowState = state;
      if (removed?.outcome === "sent" || removed?.outcome === "consumed") finish({ sent: true });
      else if (removed?.outcome === "discarded") finish(notTyped("The queued task was discarded; nothing was typed"));
      else if (removed) finish({ unknown: true });
      // held while it waited: never typed. Held while it was being typed (uncertain), or seen typing after a cancel: it runs
      else if (state === "held") finish(aborted ? notTyped("The queued task was held by its cancel; nothing was typed") : { unknown: true });
      else if (state === "uncertain") finish(aborted ? { sent: true } : { unknown: true });
      else if (state === "sending" && aborted) finish({ sent: true });
    } else if (message.type === "error" && (message.pane_id === undefined || message.pane_id === order.paneId) && message.operation !== "session.snapshot") {
      finish(phase === "submitted" || phase === "queued" ? { unknown: true } : { refused: { code: message.code, message: message.message } });
    }
  }

  void Promise.resolve(hooks.open(client)).catch(() => finish({ refused: { code: "socket_open_failed", message: "The host could not open its own connection" } }));
  return {
    done: ended.promise,
    scope: hooks.scopeOf(client, order.paneId, order.id),
    abort() {
      if (phase === "done" || aborted) return;
      aborted = true;
      if (phase === "opening" || phase === "attached") return finish(notTyped("The task was cancelled before it was sent; nothing was typed"));
      // typing started: the task runs, and only its turn's interrupt stops it
      if (phase === "queued" && rowState === "sending") return finish({ sent: true });
      // the submit or its queued row: the host decides, and tells it (submit-result, pending-messages)
      watchOnly();
    },
  };
}
