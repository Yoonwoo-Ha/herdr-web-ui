import type { ClientMessage, ServerFeature, ServerMessage } from "./socket-frames.ts";

type SubmitFrame = Extract<ClientMessage, { type: "submit" }>;
type SubmitResult = Extract<ServerMessage, { type: "submit-result" }>;
type PendingMessages = Extract<ServerMessage, { type: "pending-messages" }>;
export type SubmitDelivery = NonNullable<SubmitFrame["delivery"]>;

// The host gives a submit 45s to start and two more 10s RPCs to finish.
export const SUBMIT_TIMEOUT_MS = 90_000;

export function isPlainCodexText(text: string): boolean {
  return !/(?:^|\s)[!/@$]\S*/u.test(text)
    && !/\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|svg)(?![\p{L}\p{N}_])/iu.test(text);
}

interface SubmitOptions {
  delivery?: SubmitDelivery | undefined;
  agentOnly?: boolean;
  expectedTarget?: string | undefined;
  pendingTarget?: string | undefined;
  typed?: boolean;
  payload?: string;
  clearDraft?: string | undefined;
  sendAnyway?: boolean;
  resendId?: string | undefined;
  generation?: number | undefined;
  commandKey?: string | undefined;
}

export function submitFrame(id: number, paneId: string, text: string, options: SubmitOptions): SubmitFrame {
  return {
    type: "submit", id, pane_id: paneId, text,
    payload: options.payload ?? text.replace(/\r?\n/g, "\r"),
    ...(options.delivery !== undefined ? { delivery: options.delivery } : {}),
    ...(options.agentOnly ? { agent_only: true } : {}),
    ...(options.expectedTarget !== undefined ? { expected_target: options.expectedTarget } : {}),
    ...(options.pendingTarget !== undefined ? { pending_target: options.pendingTarget } : {}),
    ...(options.typed ? { typed: true } : {}),
    ...(options.clearDraft !== undefined ? { clear_draft: options.clearDraft } : {}),
    ...(options.sendAnyway ? { send_anyway: true } : {}),
    ...(options.resendId !== undefined ? { resend_id: options.resendId, resend_generation: options.generation ?? 0 } : {}),
    ...(options.commandKey !== undefined ? { command_key: options.commandKey } : {}),
  };
}

export function missingSubmitFeature(
  features: ReadonlySet<ServerFeature>,
  options: Pick<SubmitOptions, "delivery" | "agentOnly" | "expectedTarget" | "pendingTarget">,
  requireReady = false,
): ServerFeature | undefined {
  if (!features.has("submit")) return "submit";
  if (options.agentOnly && !features.has("agent-only")) return "agent-only";
  if (options.expectedTarget !== undefined && !features.has("session-target")) return "session-target";
  if (options.pendingTarget !== undefined && !features.has("pending-target")) return "pending-target";
  if (options.delivery === "queue" && !features.has("pending-input")) return "pending-input";
  if (options.delivery === "hold" && !features.has("pending-hold")) return "pending-hold";
  if (requireReady && !features.has("input-ready")) return "input-ready";
  return undefined;
}

/** Only a known older bridge can signal readiness by sending terminal output. */
export function inputReady(
  frame: Extract<ServerMessage, { type: "input-ready" | "pty-data" }>,
  features?: ReadonlySet<ServerFeature>,
): boolean {
  if (frame.type === "pty-data") return features !== undefined && !features.has("input-ready");
  return frame.ready === undefined || frame.ready === true;
}

interface Request {
  type: ClientMessage["type"];
  paneId: string;
  queued?: boolean;
}

/** Look up requests on this connection only. A live queue row confirms acceptance of a
 * queue or hold request. An empty list says nothing about delivery of earlier rows. */
export function submitReceipts(
  frame: SubmitResult | PendingMessages,
  lookup: (id: number) => Request | undefined,
): SubmitResult[] {
  if (frame.type === "submit-result") {
    const request = lookup(frame.id);
    if (request?.type !== "submit" || request.paneId !== frame.pane_id || typeof frame.ok !== "boolean") return [];
    // A command replay can carry a copy from a previous connection with its original request id.
    if (frame.replayed !== true && frame.pending?.request_id !== undefined && frame.pending.request_id !== frame.id) return [];
    return [frame];
  }
  if (!Array.isArray(frame.messages)) return [];
  const receipts: SubmitResult[] = [];
  for (const pending of frame.messages) {
    if (!pending?.id || pending.state === "uncertain") continue;
    const request = lookup(pending.request_id);
    if (request?.type !== "submit" || !request.queued || request.paneId !== frame.pane_id) continue;
    receipts.push({ type: "submit-result", id: pending.request_id, pane_id: frame.pane_id, ok: true, pending });
  }
  return receipts;
}
