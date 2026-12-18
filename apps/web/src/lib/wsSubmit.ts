import type { ClientMessage } from "../../../../packages/protocol/protocol.ts";
import { promptSet } from "../../../../packages/protocol/secret-prompt.ts";
import { missingSubmitFeature, submitFrame, SUBMIT_TIMEOUT_MS } from "../../../../packages/protocol/submit.ts";
import type { SubmitDelivery, SubmitResult, SubmitSelection } from "./ws.ts";
import { owned } from "./wsInput.ts";
import { PROBE_TIMEOUT_MS, type SocketPorts, type SocketState } from "./wsState.ts";

/**
 * Submits, pending actions, inserts and secrets over the socket's state (wsState.ts): each request's frame, the
 * receipt that settles it and the deadline that gives it up. HerdrSocket's public methods of the same names call these.
 */

const FEATURES_WAIT_MS = 2000;

export const DISCONNECTED: SubmitResult = { ok: false, code: "disconnected", message: "the connection dropped before the pane confirmed this message" };
const NOT_TRANSMITTED: SubmitResult = { ok: false, code: "not_transmitted", message: "the connection dropped before this message was sent" };
const CAPABILITIES_UNKNOWN: SubmitResult = { ok: false, code: "capabilities_unknown", message: "this PC has not said yet what it supports; nothing was sent" };

export function submit(conn: SocketState, ports: SocketPorts, paneId: string, text: string, payload: string, typed = false, delivery: SubmitDelivery = "immediate", clearDraft?: string, sendAnyway = false, resendId?: string, generation?: number, agentOnly = false, holdOnly = false, commandKey?: string, onSent?: () => void, selection?: SubmitSelection, withheld?: "send" | "take_back"): Promise<SubmitResult> | null {
  const socket = conn.socket;
  if (!ports.connected() || socket === null || conn.mode === "observe") return null;
  if (resendId !== undefined && sendAnyway) return Promise.resolve({ ok: false, code: "invalid_delivery", message: "Use a held-copy resend id only for an immediate chat message" });
  return owned(conn, async (): Promise<SubmitResult> => {
    await Promise.race([conn.featuresSeen, new Promise((resolve) => window.setTimeout(resolve, FEATURES_WAIT_MS))]);
    // a liveness probe in flight is waited out: nothing is sent on a socket that may be dead
    if (!(await ports.probeSettled(socket))) return NOT_TRANSMITTED;
    if (conn.mode === "observe") return { ok: false, code: "read_only", message: "Observe connections cannot submit messages." };
    // the wait ended before the bridge said what it takes: one that takes `submit` would get the
    // message as raw typed input, past every check it makes before typing (#1591), so nothing is sent
    if (!conn.featuresKnown) return CAPABILITIES_UNKNOWN;
    if (selection && !selection.current()) return { ok: false, code: "pending_target_changed", message: "The selected conversation changed. Nothing was sent." };
    // an older PC ignores `withheld` and would paste the message a second time
    if (withheld !== undefined && (!conn.features.has("submit") || !conn.features.has("withheld-enter"))) return { ok: false, code: "withheld_unsupported", message: "Update this PC to send or take back a withheld message. Nothing was pressed." };
    if (delivery === "hold" && !ports.canHoldMessages()) {
      if (holdOnly) return { ok: false, code: "pending_hold_unsupported", message: "Update this PC to hold messages. Nothing was sent." };
      delivery = "queue";
    }
    const queueAgent = typeof delivery === "object" && conn.features.has("agent-only") ? delivery.queueAgent : undefined;
    if (typeof delivery === "object") delivery = "queue";
    const options = {
      delivery: delivery === "immediate" ? undefined : delivery, queueAgent,
      payload, typed, clearDraft, sendAnyway, resendId, generation, commandKey, withheld,
      agentOnly: agentOnly || queueAgent !== undefined || (selection?.expectedTarget !== undefined && !selection.openCode),
      expectedTarget: delivery === "immediate" && resendId === undefined ? selection?.expectedTarget : undefined,
      pendingTarget: delivery !== "immediate" || resendId !== undefined ? selection?.expectedTarget : undefined,
    };
    const missing = missingSubmitFeature(conn.features, options);
    if (missing && selection?.expectedTarget !== undefined) return { ok: false, code: "session_target_unsupported", message: "This PC cannot send to the selected conversation. Nothing was sent." };
    if (missing && delivery === "queue" && missing !== "agent-only") return { ok: false, code: "pending_input_unsupported", message: "Update this PC to queue messages." };
    // an older bridge ignores agent_only and would type the message into whatever is in front, a shell too
    if (agentOnly && missing) return { ok: false, code: "agent_only_unsupported", message: "Update this PC to send comments on a reply. Nothing was sent." };
    if (missing === "submit") {
      if (clearDraft !== undefined || sendAnyway) return { ok: false, code: "unsupported", message: "Update this PC to clear a terminal draft before sending. Nothing was sent." };
      ports.rawSend({ type: "input", pane_id: paneId, text: `${payload}\r` });
      onSent?.();
      return { ok: true, unconfirmed: true };
    }
    return submitRequest(conn, ports, submitFrame(conn.nextSubmit++, paneId, text, options), onSent);
  });
}

export function pendingAction(conn: SocketState, ports: SocketPorts, paneId: string, pendingId: string, action: "steer" | "discard", generation?: number, withdrawalOnly = false, onSent?: () => void): Promise<SubmitResult> | null {
  const socket = conn.socket;
  if (!ports.connected() || socket === null || conn.mode === "observe") return null;
  return owned(conn, async (): Promise<SubmitResult> => {
    await Promise.race([conn.featuresSeen, new Promise((resolve) => window.setTimeout(resolve, FEATURES_WAIT_MS))]);
    if (!(await ports.probeSettled(socket))) return NOT_TRANSMITTED;
    if (conn.mode === "observe") return { ok: false, code: "read_only", message: "Observe connections cannot change pending messages." };
    if (!ports.canQueueMessages()) return { ok: false, code: "pending_input_unsupported", message: "Update this PC to manage pending messages." };
    return submitRequest(conn, ports, { type: "pending-action", id: conn.nextSubmit++, pane_id: paneId, pending_id: pendingId, action,
      ...(generation !== undefined ? { resend_generation: generation } : {}), launch_ended: true, ...(withdrawalOnly ? { withdrawal_only: true as const } : {}) }, onSent);
  });
}

export function insert(conn: SocketState, ports: SocketPorts, paneId: string, text: string): Promise<SubmitResult> | null {
  const socket = conn.socket;
  if (!ports.connected() || socket === null || conn.mode === "observe") return null;
  // the pane's input as it was when the user tapped Insert: a detach and reattach (or a role change and
  // back) during the waits below would carry this draft into an attachment it was not meant for
  const lease = ports.inputLease(paneId);
  return owned(conn, async (): Promise<SubmitResult> => {
    await Promise.race([conn.featuresSeen, new Promise((resolve) => window.setTimeout(resolve, FEATURES_WAIT_MS))]);
    if (!(await ports.probeSettled(socket))) return NOT_TRANSMITTED;
    if (conn.mode === "observe") return { ok: false, code: "read_only", message: "Observe connections cannot type into the pane." };
    if (ports.inputLease(paneId) !== lease) return { ok: false, code: "input_not_ready", message: "Terminal input changed before the text left. Nothing was sent." };
    if (!conn.featuresKnown) return CAPABILITIES_UNKNOWN;
    if (!conn.features.has("terminal-insert")) return { ok: false, code: "unsupported", message: "Update this PC to insert text without Enter. Nothing was sent." };
    if (!conn.inputReady.has(paneId)) return { ok: false, code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent." };
    return submitRequest(conn, ports, { type: "insert", id: conn.nextSubmit++, pane_id: paneId, text });
  });
}

/** Only an acknowledgement callback is retained, never a frame to resend. */
function submitRequest(conn: SocketState, ports: SocketPorts, message: Extract<ClientMessage, { type: "submit" | "pending-action" | "insert" }>, onSent?: () => void): Promise<SubmitResult> {
  const id = message.id;
  conn.requests.set(id, { type: message.type, paneId: message.pane_id, ...(message.type === "submit" ? { queued: message.delivery === "queue" || message.delivery === "hold" } : message.type === "pending-action" ? { pendingId: message.pending_id } : {}) });
  const result = new Promise<SubmitResult>((resolve) => {
    conn.submits.set(id, resolve);
    window.setTimeout(() => {
      if (!conn.submits.delete(id)) return;
      conn.requests.delete(id);
      ports.trace.record("submit_timeout", { request_id: id }, true);
      resolve({ ok: false, code: "timeout", message: "the pane did not confirm this request in time" });
    }, SUBMIT_TIMEOUT_MS);
  });
  try {
    ports.rawSend(message);
    ports.trace.record("submit_sent", { request_id: id });
    // a socket silent since the request left may be half-open (a network that dropped without a
    // close): ask it now rather than at the idle check, up to IDLE_PROBE_MS away
    const socket = conn.socket;
    const sentAt = Date.now();
    window.setTimeout(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (conn.submits.has(id) && conn.socket === socket && conn.lastFrameAt <= sentAt) ports.probe();
    }, PROBE_TIMEOUT_MS);
  } catch {
    conn.submits.get(id)?.(NOT_TRANSMITTED);
    conn.submits.delete(id);
    conn.requests.delete(id);
    return result;
  }
  onSent?.();
  return result;
}

export function typesSecret(conn: SocketState, prompt: string): boolean {
  // not a bridge from before `submit`, which is told to update instead (sendSecret)
  return conn.featuresKnown && conn.features.has("submit") && !takesPrompt(conn, prompt);
}

/**
 * Whether this bridge takes a `secret` at `prompt`: one every bridge with masked input reads, or one of a set of
 * prompts it lists. `secret-prompts-2` is #3566's set, `secret-prompts-3` everything packages/protocol/secret-prompt.ts reads now.
 */
function takesPrompt(conn: SocketState, prompt: string): boolean {
  const set = promptSet(prompt);
  return set === 1 || conn.features.has("secret-prompts-3") || (set === 2 && conn.features.has("secret-prompts-2"));
}

export function sendSecret(conn: SocketState, ports: SocketPorts, paneId: string, prompt: string, secret: string, shown: () => boolean): Promise<SubmitResult> | null {
  const socket = conn.socket;
  if (!ports.connected() || socket === null || conn.mode === "observe") return null;
  // the pane's input as it was when the field was sent, as insert reads it
  const lease = ports.inputLease(paneId);
  // owned from acceptance to its outcome as every action is (the action holds no part of the value)
  return owned(conn, async (): Promise<SubmitResult> => {
    // right after a reconnect the terminal's output can arrive before the frame that says
    // whether the server takes masked input: wait for it, as a submit does
    await Promise.race([conn.featuresSeen, new Promise((resolve) => window.setTimeout(resolve, FEATURES_WAIT_MS))]);
    if (!(await ports.probeSettled(socket))) { secret = ""; return DISCONNECTED; }
    if (promptSet(prompt) !== 1) {
      // the wait ended before the bridge said what it takes: one that takes the prompt checks its own screen, so
      // nothing is typed past it
      if (!conn.featuresKnown) { secret = ""; return CAPABILITIES_UNKNOWN; }
      if (!takesPrompt(conn, prompt)) {
        // a bridge from before `submit`: a message sent to it leaves no request here (submit answers unconfirmed), so
        // the check below would not see one still on its way to the pane
        if (!conn.features.has("submit")) { secret = ""; return { ok: false, code: "unsupported", message: "Update this PC to use masked input." }; }
        if ([...conn.requests.values()].some((request) => request.paneId === paneId)) { secret = ""; return { ok: false, code: "pane_busy", message: "Check the terminal before trying again." }; }
        if (ports.inputLease(paneId) !== lease || !shown()) { secret = ""; return { ok: false, code: "prompt_changed", message: "Check the terminal before trying again." }; }
        // Enter in a frame of its own, as the input line's Enter is sent: a mirrored pane's shell may not take a `\r`
        // inside the text for it. No passphrase (validSecret) is Enter alone
        const typed = (secret === "" || ports.sendInput(paneId, secret, false, false, true)) && ports.sendInput(paneId, "\r", false, false, true);
        secret = "";
        return typed ? { ok: true } : { ok: false, code: "input_unavailable", message: "Check the terminal before trying again." };
      }
    }
    if (!conn.features.has("secret-input")) { secret = ""; return { ok: false, code: "unsupported", message: "Update this PC to use masked input." }; }
    const id = conn.nextSubmit++;
    conn.requests.set(id, { type: "secret", paneId });
    const result = new Promise<SubmitResult>((resolve) => {
      conn.submits.set(id, resolve);
      window.setTimeout(() => {
        if (conn.submits.delete(id)) { conn.requests.delete(id); resolve({ ok: false, code: "timeout", message: "Check the terminal before trying again." }); }
      }, 15_000);
    });
    try { ports.rawSend({ type: "secret", id, pane_id: paneId, prompt, secret }); }
    catch {
      conn.submits.get(id)?.(DISCONNECTED);
      conn.submits.delete(id);
      conn.requests.delete(id);
    } finally { secret = ""; }
    return result;
  });
}

export function matchesRequest(conn: SocketState, id: number, type: "submit" | "pending-action" | "secret" | "insert", paneId: string, pendingId?: string): boolean {
  const request = conn.requests.get(id);
  return request?.type === type && request.paneId === paneId && (type !== "pending-action" || request.pendingId === pendingId);
}

export function resolveRequest(conn: SocketState, ports: SocketPorts, id: number, result: SubmitResult): void {
  if (conn.requests.get(id)?.type !== "secret") ports.trace.record("submit_result", { request_id: id, result: result.ok ? "ok" : "refused" });
  const settle = conn.submits.get(id);
  conn.submits.delete(id);
  conn.requests.delete(id);
  settle?.(result);
}

export function settleSubmits(conn: SocketState, result: SubmitResult): void {
  for (const settle of conn.submits.values()) settle(result);
  conn.submits.clear();
  conn.requests.clear();
}
