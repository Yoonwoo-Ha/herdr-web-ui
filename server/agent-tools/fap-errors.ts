import { isRecord } from "../../shared/harness-tool.ts";

type Json = Record<string, unknown>;
/** The FAP spec's error envelope (docs/fap.md): one of its codes, what to do next, and Ovis's own code in `details`. */
export interface Failure { readonly kind: "error"; readonly error: { code: string; message: string; next_action?: string; details?: Json } }
export const fail = (code: string, message: string, next_action?: string, details?: Json): Failure =>
  ({ kind: "error", error: { code, message, ...(next_action && { next_action }), ...(details && { details }) } });

/** Ovis's refusal codes as the spec's, each with what to do next; Ovis's own code stays in `details.ovis_code`. */
const CODES: Readonly<Record<string, readonly [string, string?]>> = {
  bad_request: ["invalid_arguments", "Fix the arguments as the message says."],
  unknown_contract: ["invalid_arguments"],
  unknown_session: ["not_found", "List the threads with thread_list."],
  idempotency_conflict: ["idempotency_conflict", "Use a new idempotency_key."],
  tools_off: ["scope_denied", "Do not retry: a person turns agent tools on in Ovis."],
  not_granted: ["scope_denied", "Do not retry: a person decides in Ovis what this agent may do."],
  approval_required: ["scope_denied", "A person answers the card in Ovis; call again with the same idempotency_key to read its outcome."],
  depth_exceeded: ["scope_denied", "Do the task yourself: this agent may not start agents."],
  ancestor_target: ["scope_denied", "Address a thread you created."],
  self_target: ["scope_denied", "Address a thread you created."],
  not_owner: ["scope_denied", "Address a thread you created (thread_list)."],
  taken_over: ["scope_denied", "A person holds this thread: leave it to them."],
  time_limit: ["scope_denied", "Create a new thread for new work."],
  rate_limited: ["scope_denied", "Wait a minute, then call again."],
  waiting_human: ["scope_denied", "A person answers the child's card in Ovis: read the thread later (thread_read with wait_ms)."],
  busy: ["unsupported", "Send with delivery follow_up (or leave delivery out) to queue it behind the running turn, or wait for the turn to end (thread_read with wait_ms)."],
  queue_full: ["unsupported", "Wait for the queued turns to run (thread_read with wait_ms), then send again."],
  start_failed: ["harness_unavailable", "Pick another harness from harnesses()."],
  unavailable: ["device_unavailable", "Read the thread to confirm what happened before calling again."],
  unsupported: ["unsupported", "Open the agent's terminal in Ovis instead."],
};
/** A fap/1 refusal as the spec's error; `code` overrides the mapped one (a model the agent does not offer, say). */
export function fromRefusal(reply: Json, code?: string, next_action?: string): Failure {
  const error = isRecord(reply.error) ? reply.error : {};
  if (isRecord(error.details) && error.details.reason === "content_unsupported")
    return fail("unsupported", String(error.message), typeof error.next_action === "string" ? error.next_action : undefined, error.details);
  const ovis = typeof error.code === "string" ? error.code : "unavailable";
  const reason = typeof error.reason === "string" ? error.reason : ovis === "unavailable" ? "delivery_unknown" : undefined;
  // a pinned spec that changed is its own spec code; any other reason refines Ovis's mapped one
  const [mapped, advice] = reason === "driver_changed" ? ["driver_changed", "Restore the spec file, or create a new thread."] : CODES[ovis] ?? ["unsupported"];
  return fail(code ?? mapped, typeof error.message === "string" ? error.message : "Refused.", next_action ?? advice,
    { ovis_code: ovis, ...(reason && { reason }) });
}
