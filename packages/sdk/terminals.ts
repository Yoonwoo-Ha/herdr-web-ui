import { withoutTrailingBreaks } from "../protocol/launch-rules.ts";
import type { PaneDirection, PaneResized } from "../protocol/pane-layout.ts";
import type { HerdrPane } from "../protocol/protocol.ts";
import type { PaneReadResult, ReadFormat, ReadSource } from "../protocol/runtime-api.ts";
import { submitNotTyped } from "../protocol/submit-outcome.ts";
import type { ClientMessage, PendingMessage, ServerFeature, ServerMessage } from "../protocol/socket-frames.ts";
import { OvisError, assertKnownKeys, toOvisError } from "./errors.ts";
import {
  type OvisTransport,
  type OvisWebSocketLike,
  machinePath,
  readSnapshot,
  requestJson,
  sendJson,
  wsEventsPath,
} from "./transport.ts";

export interface TerminalReadOptions {
  readonly source?: ReadSource | undefined;
  readonly format?: ReadFormat | undefined;
  readonly lines?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type TerminalDelivery = "immediate" | "queue" | "hold";

export interface TerminalSendOptions {
  readonly expect?: string | undefined;
  readonly key?: string | undefined;
  readonly delivery?: TerminalDelivery | undefined;
  readonly force?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface SessionSendOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface TerminalSendResult {
  readonly ok: true;
  readonly pending?: PendingMessage;
  readonly typed_now?: true;
}

export interface TerminalResizeOptions {
  readonly amount?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface TerminalHandle {
  readonly id: string;
  read(options?: TerminalReadOptions): Promise<PaneReadResult>;
  send(text: string, options?: TerminalSendOptions): Promise<TerminalSendResult>;
  keys(keys: readonly string[], options?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly ok: true }>;
  interrupt(options?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly ok: true }>;
  resize(direction: PaneDirection, options?: TerminalResizeOptions): Promise<PaneResized>;
  rename(label: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly ok: true }>;
  close(options?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly ok: true }>;
}

export interface TerminalListOptions {
  readonly passive?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface TerminalsApi {
  list(options?: TerminalListOptions): Promise<HerdrPane[]>;
  get(paneId: string): TerminalHandle;
}

const SUBMIT_TIMEOUT_MS = 90_000;
const LIST_KEYS = ["passive", "signal"] as const;
const READ_KEYS = ["source", "format", "lines", "signal"] as const;
const SEND_KEYS = ["expect", "key", "delivery", "force", "signal"] as const;
const RESIZE_KEYS = ["amount", "signal"] as const;
const DELIVERIES = new Set<TerminalDelivery>(["immediate", "queue", "hold"]);
const DIRECTIONS = new Set<PaneDirection>(["left", "right", "up", "down"]);

export async function submitAgentMessageNow(
  transport: OvisTransport,
  machineId: string | undefined,
  paneId: string,
  message: string,
  options?: SessionSendOptions,
): Promise<TerminalSendResult> {
  if (options !== undefined) {
    assertKnownKeys(options as unknown as Record<string, unknown>, ["signal"], "sessions.send");
  }
  if (typeof paneId !== "string" || !paneId.trim()) {
    throw new OvisError({ kind: "usage", code: "missing_pane_id", message: "sessions.send requires a pane id." });
  }
  if (typeof message !== "string" || !message.trim()) {
    throw new OvisError({ kind: "usage", code: "invalid_message", message: "A chat message must contain text." });
  }
  const text = withoutTrailingBreaks(message).replace(/\r\n?/g, "\n");
  return submitOverWebSocket(transport, machineId, paneId, text, { delivery: "immediate", agent_only: true }, options?.signal);
}

function submitOverWebSocket(
  transport: OvisTransport,
  machineId: string | undefined,
  paneId: string,
  text: string,
  mode: { delivery: "immediate"; agent_only: true } | { delivery: "queue" | "hold" },
  signal?: AbortSignal,
): Promise<TerminalSendResult> {
  return new Promise<TerminalSendResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new OvisError({ kind: "timeout", code: "aborted", message: "The send was aborted." }));
      return;
    }

    let ws: OvisWebSocketLike;
    try {
      ws = transport.openSocket(wsEventsPath(machineId));
    } catch (error) {
      reject(toOvisError(error, "unreachable", "socket_open_failed"));
      return;
    }

    let phase: "features" | "ready" | "receipt" | "done" = "features";
    let pendingId: string | undefined;
    let deadline = setTimeout(() => lost("timeout"), 15_000);

    const cleanup = () => {
      phase = "done";
      clearTimeout(deadline);
      signal?.removeEventListener("abort", onAbort);
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      if (ws.readyState === ws.CONNECTING || ws.readyState === ws.OPEN) {
        try {
          ws.close(1000, "Done");
        } catch {
          // Ignore close errors.
        }
      }
    };

    const fail = (error: OvisError) => {
      if (phase === "done") return;
      cleanup();
      reject(error);
    };

    function lost(code: "aborted" | "timeout" | "socket_closed" | "socket_error") {
      fail(new OvisError({
        kind: phase === "receipt" ? "outcome_unknown" : code === "aborted" || code === "timeout" ? "timeout" : "unreachable",
        code,
        message: phase === "receipt"
          ? "Submit was not confirmed. Read the pane before retrying."
          : `The send ended before submission (${code}).`,
      }));
    }

    const pendingUnconfirmed = () => fail(new OvisError({
      kind: "outcome_unknown", code: "pending_unconfirmed",
      message: "The host held the message or could not confirm delivery. Check the pane before sending again.",
    }));

    const onAbort = () => lost("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });

    const send = (frame: ClientMessage) => {
      try {
        ws.send(JSON.stringify(frame));
      } catch {
        lost("socket_error");
      }
    };

    const checkAndAttach = (offered: readonly ServerFeature[]) => {
      const required: ServerFeature[] = ["submit"];
      if (mode.delivery === "immediate") required.push("agent-only", "input-ready");
      else required.push(mode.delivery === "queue" ? "pending-input" : "pending-hold");
      const missing = required.find((feature) => !offered.includes(feature));
      if (missing) {
        fail(new OvisError({
          kind: "unsupported",
          code: missing === "agent-only" ? "agent_only_unsupported" : "delivery_unsupported",
          message: `This Ovis host does not support "${mode.delivery}" delivery (requires ${missing}).`,
        }));
        return;
      }
      phase = "ready";
      send({ type: "attach", pane_id: paneId, cols: 80, rows: 24, keep_size: true });
    };

    ws.onmessage = (event) => {
      let frame: ServerMessage;
      try {
        frame = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      if (!frame || phase === "done") return;
      if (phase === "features" && (frame.type === "features" || frame.type === "snapshot")) {
        checkAndAttach(Array.isArray(frame.features) ? frame.features : []);
      } else if (frame.type === "role-ack" && frame.mode === "observe") {
        fail(new OvisError({ kind: "forbidden", code: "read_only", message: "This connection can only observe." }));
      } else if (phase === "ready" && frame.type === "input-ready" && frame.pane_id === paneId
        && (frame.ready === undefined || frame.ready === true)) {
        phase = "receipt";
        clearTimeout(deadline);
        deadline = setTimeout(() => lost("timeout"), SUBMIT_TIMEOUT_MS);
        const payload = text.replace(/\r?\n/g, "\r");
        send({ type: "submit", id: 1, pane_id: paneId, text, payload, ...mode });
      } else if (pendingId !== undefined && frame.type === "pending-messages" && frame.pane_id === paneId) {
        const removed = frame.removed?.find(row => row.id === pendingId);
        const state = frame.messages.find(row => row.id === pendingId)?.state;
        if (removed?.outcome === "sent" || removed?.outcome === "consumed") {
          cleanup();
          resolve({ ok: true });
        } else if (removed || state === "held" || state === "uncertain") pendingUnconfirmed();
      } else if (phase === "receipt" && pendingId === undefined && frame.type === "submit-result" && frame.id === 1 && frame.pane_id === paneId) {
        if (typeof frame.ok !== "boolean") return;
        if (frame.ok) {
          if (mode.delivery === "immediate" && frame.pending) {
            if (frame.pending.state === "held" || frame.pending.state === "uncertain" || !frame.pending.id) pendingUnconfirmed();
            else pendingId = frame.pending.id;
            return;
          }
          cleanup();
          resolve({
            ok: true,
            ...(frame.pending !== undefined ? { pending: frame.pending } : {}),
            ...(frame.typed_now !== undefined ? { typed_now: frame.typed_now } : {}),
          });
        } else {
          // the host's (or a peer PC's) words: reported through the safe output, never printed as they came
          fail(
            new OvisError({
              kind: frame.code === "read_only" ? "forbidden"
                : mode.delivery === "immediate" && !submitNotTyped(frame.code ?? "") ? "outcome_unknown" : "conflict",
              code: frame.code ?? "submit_refused",
              message: frame.message ?? "Terminal submit was refused.",
              upstream: true,
            }),
          );
        }
      } else if (frame.type === "error" && frame.operation !== "session.snapshot" && (frame.pane_id === undefined || frame.pane_id === paneId)) {
        fail(
          new OvisError({
            kind: phase === "receipt" && mode.delivery === "immediate" ? "outcome_unknown"
              : frame.code === "read_only" ? "forbidden" : frame.code === "not_found" || frame.code === "pane_not_found" ? "not_found" : "conflict",
            code: frame.code,
            message: frame.message,
            upstream: true,
          }),
        );
      }
    };

    ws.onclose = () => lost("socket_closed");
    ws.onerror = () => lost("socket_error");
  });
}

/** Creates the HTTP/WS-backed `TerminalsApi` for a local or machine-scoped client. */
export function createTerminalsApi(transport: OvisTransport, machineId?: string): TerminalsApi {
  const pathOf = (path: string) => machinePath(path, machineId);

  const get = (paneId: string): TerminalHandle => {
    if (typeof paneId !== "string" || paneId.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "missing_pane_id",
        message: "terminals.get requires a non-empty paneId.",
      });
    }

    const read = async (options?: TerminalReadOptions): Promise<PaneReadResult> => {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, READ_KEYS, "terminals.read");
      }
      const query = new URLSearchParams({ pane_id: paneId });
      if (options?.source !== undefined) query.set("source", options.source);
      if (options?.format !== undefined) query.set("format", options.format);
      if (options?.lines !== undefined) {
        if (!Number.isInteger(options.lines) || options.lines < 0) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_lines",
            message: "lines must be a non-negative integer.",
          });
        }
        query.set("lines", String(options.lines));
      }
      const init: RequestInit = { method: "GET", ...(options?.signal !== undefined ? { signal: options.signal } : {}) };
      const body = await requestJson<{ read: PaneReadResult }>(transport, `${pathOf("/api/pane/read")}?${query.toString()}`, init);
      return body.read;
    };

    const keys = (
      keyList: readonly string[],
      options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<{ readonly ok: true }> => {
      if (!Array.isArray(keyList) || keyList.some((k) => typeof k !== "string")) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_keys",
          message: "keys must be an array of strings.",
        });
      }
      return sendJson<{ readonly ok: true }>(
        transport,
        "POST",
        pathOf("/api/pane/keys"),
        { pane_id: paneId, keys: [...keyList] },
        options?.signal,
      );
    };

    const send = async (text: string, options?: TerminalSendOptions): Promise<TerminalSendResult> => {
      if (typeof text !== "string") {
        throw new OvisError({ kind: "usage", code: "invalid_text", message: "text must be a string." });
      }
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, SEND_KEYS, "terminals.send");
        if (options.delivery !== undefined && !DELIVERIES.has(options.delivery)) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_delivery",
            message: `Invalid delivery "${String(options.delivery)}": expected immediate, queue, or hold.`,
          });
        }
      }

      if (options?.expect !== undefined && options.force !== true) {
        const snapshot = await read({ source: "visible", format: "text", signal: options.signal });
        if (!snapshot.text.includes(options.expect)) {
          throw new OvisError({
            kind: "conflict",
            code: "expect_mismatch",
            message: `Terminal pane "${paneId}" did not match expected text "${options.expect}".`,
            hint: "Re-read the terminal or pass force: true to send anyway.",
            details: { pane_id: paneId, expect: options.expect },
          });
        }
      }

      if (options?.delivery === "queue" || options?.delivery === "hold") {
        return submitOverWebSocket(transport, machineId, paneId, text, { delivery: options.delivery }, options.signal);
      }

      if (text.length > 0 || options?.key === undefined) {
        await sendJson<{ readonly ok: true }>(
          transport,
          "POST",
          pathOf("/api/pane/input"),
          { pane_id: paneId, text },
          options?.signal,
        );
      }
      if (options?.key !== undefined) {
        await keys([options.key], { signal: options.signal });
      }
      return { ok: true };
    };

    return {
      id: paneId,
      read,
      send,
      keys,
      interrupt(options?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly ok: true }> {
        return keys(["ctrl+c"], options);
      },
      resize(direction: PaneDirection, options?: TerminalResizeOptions): Promise<PaneResized> {
        if (!DIRECTIONS.has(direction)) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_direction",
            message: `Invalid direction "${String(direction)}": expected left, right, up, or down.`,
          });
        }
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, RESIZE_KEYS, "terminals.resize");
        }
        return sendJson<PaneResized>(
          transport,
          "POST",
          pathOf("/api/pane/resize"),
          {
            pane_id: paneId,
            direction,
            ...(options?.amount !== undefined ? { amount: options.amount } : {}),
          },
          options?.signal,
        );
      },
      rename(label: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly ok: true }> {
        if (typeof label !== "string") {
          throw new OvisError({ kind: "usage", code: "invalid_label", message: "label must be a string." });
        }
        return sendJson<{ readonly ok: true }>(
          transport,
          "POST",
          pathOf("/api/pane/rename"),
          { pane_id: paneId, label },
          options?.signal,
        );
      },
      close(options?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly ok: true }> {
        return sendJson<{ readonly ok: true }>(
          transport,
          "POST",
          pathOf("/api/pane/close"),
          { pane_id: paneId },
          options?.signal,
        );
      },
    };
  };

  return {
    async list(options?: TerminalListOptions): Promise<HerdrPane[]> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, LIST_KEYS, "terminals.list");
      }
      return (await readSnapshot(transport, machineId, options)).panes;
    },
    get,
  };
}
