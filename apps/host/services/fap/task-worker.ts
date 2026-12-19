import { isAbsolute, resolve } from "node:path";
import type { Hello, Json, JsonObject, Link, Result } from "../../../../packages/fap-link/link.ts";
import { FAP_WHOLE_THREAD } from "../../../../packages/protocol/fap-terminal.ts";
import { BACKGROUND_PERMISSIONS, backgroundRequests, TASK_REPORT_MAX, TASK_WAIT_MS, type BackgroundTaskStart, type TaskReport } from "../../../../packages/protocol/native-task.ts";
import { auditedLink, type AuditActor, type AuditLog } from "../access/audit-log.ts";
import { hostBridge, type Bridge } from "./bridge.ts";

export interface FapTaskStart extends Omit<BackgroundTaskStart, "from" | "key" | "backend" | "parentId"> {
  readonly id: string;
  readonly cwd: string;
}

export interface FapTaskRef {
  readonly hostId: string;
  readonly threadId: string;
  readonly turnId: string;
}

export interface FapTaskUpdate {
  readonly state: "accepted" | "working" | "done" | "failed" | "cancelled" | "unknown";
  readonly waiting: boolean;
  readonly reason?: string;
  readonly report?: TaskReport;
}

export interface FapTaskOptions {
  readonly signal?: AbortSignal | undefined;
  readonly allowed?: (() => boolean) | undefined;
  readonly beforeCreate?: (() => Promise<boolean>) | undefined;
  readonly onDispatch?: (() => void) | undefined;
  readonly audit?: { log: AuditLog; actor: AuditActor } | undefined;
  readonly link?: Link | undefined;
}

/** Codes only. A remote refusal can include its filesystem paths, command or prompt. */
export class FapTaskError extends Error {
  constructor(readonly code: string, readonly uncertain = false) { super(code); }
}

const TURN_ID = /^t\d{4,}$/;
const object = (value: Json | undefined): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const unknown = (reason: string): FapTaskUpdate => ({ state: "unknown", waiting: false, reason });

function checkAccess(options: FapTaskOptions) {
  if (options.signal?.aborted || options.allowed?.() === false) throw new FapTaskError("fap_access");
}

/** Leave a shared handshake running for other callers if this reader disconnects. */
async function greeting(link: Link, options: FapTaskOptions) {
  checkAccess(options);
  const { signal } = options;
  const stopped = Promise.withResolvers<never>();
  const stop = () => stopped.reject(new FapTaskError("fap_access"));
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const hello = await Promise.race([link.hello(), stopped.promise]);
    if ("legacy" in hello || typeof hello.host_id !== "string" || !hello.host_id.trim() || hello.link !== 1 || !Array.isArray(hello.ops)) {
      throw new FapTaskError("fap_host_unverified");
    }
    return { ...hello, host_id: hello.host_id };
  } catch (error) {
    if (error instanceof FapTaskError) throw error;
    throw new FapTaskError("fap_unavailable");
  } finally { signal?.removeEventListener("abort", stop); }
}

function checkHost(hello: Hello, hostId: string, op: string) {
  if (hello.host_id !== hostId) throw new FapTaskError("fap_host_changed");
  if (!hello.ops.includes(op)) throw new FapTaskError("fap_unsupported");
  if (hello.access !== "operate" && hello.access !== "full" && !(hello.access === "read" && op === "thread_read")) {
    throw new FapTaskError("fap_access");
  }
}

/** No host selection from a request, no all_scope, no session-only interrupt, no account login. */
async function invoke(link: Link, hostId: string, op: string, params: JsonObject, options: FapTaskOptions) {
  const { signal, allowed, audit } = options;
  let dispatched = false;
  const onDispatch = () => {
    if (op === "thread_create") options.onDispatch?.();
    dispatched = true;
  };
  const guarded: Link = {
    ...link,
    async call(name, data) {
      checkAccess(options);
      if ("callOnHost" in link) {
        return (link as Bridge).callOnHost(hostId, name, data, { signal, allowed, onDispatch });
      }
      // A directly supplied Link has one host for its lifetime. The shared bridge checks each pipe.
      checkHost(await greeting(link, options), hostId, name);
      checkAccess(options);
      onDispatch();
      return link.call(name, data, signal ? { signal } : undefined);
    },
  };
  const writer = audit ? auditedLink(guarded, audit.log, audit.actor) : guarded;
  const mutation = op !== "thread_read" && op !== "harnesses";
  let result: Result;
  try {
    result = await writer.call(op, params);
  } catch (error) {
    if (error instanceof FapTaskError) throw error;
    throw new FapTaskError("fap_unavailable", mutation && dispatched);
  }
  if (result.kind === "ok") return result;
  const { code, details } = result.error;
  const reason = details?.["reason"];
  if (reason === "host_changed") throw new FapTaskError("fap_host_changed");
  const uncertain = mutation && dispatched && (code === "device_unavailable" || reason === "delivery_unknown" || details?.["prior_effect"] === true);
  const fault = code === "scope_denied" ? "fap_access"
    : code === "unsupported" || code === "harness_unavailable" ? "fap_unsupported"
    : code === "device_unavailable" ? "fap_unavailable" : "fap_refused";
  throw new FapTaskError(uncertain ? "fap_delivery_unknown" : fault, uncertain);
}

function offered(rows: Json | undefined, id: string): JsonObject {
  const matches = Array.isArray(rows) ? rows.filter((row: Json) => object(row) && row["id"] === id) : [];
  if (matches.length !== 1 || !object(matches[0]) || matches[0]["available"] !== true) throw new FapTaskError("fap_unsupported");
  return matches[0];
}

export async function startFapTask(input: FapTaskStart, options: FapTaskOptions = {}): Promise<FapTaskRef> {
  const { id, agent, surface, permission, cwd, prompt, model, label } = input;
  if (!id || !isAbsolute(cwd) || !agent || !surface || !BACKGROUND_PERMISSIONS.includes(permission) || !prompt.trim()) throw new FapTaskError("invalid_task");
  const interactive = surface === "terminal-interactive";
  if (surface === "terminal" || (interactive && (permission !== "full-access" || model !== undefined))) throw new FapTaskError("fap_unsupported");
  const link = options.link ?? hostBridge();
  const hello = await greeting(link, options);
  const hostId = hello.host_id;
  if (input.expected && input.expected.hostId !== hostId) throw new FapTaskError("fap_host_changed");
  for (const op of ["harnesses", "thread_create", "thread_read", "thread_interrupt"]) checkHost(hello, hostId, op);
  if (BACKGROUND_PERMISSIONS.indexOf(permission) > BACKGROUND_PERMISSIONS.indexOf(hello.preset_ceiling)) throw new FapTaskError("fap_access");
  const directory = await invoke(link, hostId, "harnesses", { harness: agent }, options);
  const row = offered(directory["harnesses"], agent);
  const selected = offered(row["surfaces"], surface);
  const capabilities = selected["capabilities"];
  if (directory["device"] !== "local" || row["route"] !== "local" || !object(capabilities) || capabilities["placement"] !== "local"
    || interactive !== (capabilities["interactive_terminal"] === true)
    || !Array.isArray(capabilities["presets"]) || !capabilities["presets"].includes(permission)) throw new FapTaskError("fap_unsupported");
  checkAccess(options);
  if (options.beforeCreate && !await options.beforeCreate()) throw new FapTaskError("fap_access");
  const requests = backgroundRequests(surface, permission);
  const created = await invoke(link, hostId, "thread_create", {
    harness: agent, surface, cwd, prompt, permission_preset: permission, requests,
    handover: "none", parent: "none", idempotency_key: id,
    ...(model && { model }), ...(label && { name: label + "-" + id.slice(-12) }),
  }, options);
  const view = created["thread"];
  const receipt = created["prompt"];
  if (!object(view) || !object(receipt) || typeof view["thread"] !== "string" || !FAP_WHOLE_THREAD.test(view["thread"])
    || receipt["thread"] !== view["thread"] || typeof receipt["turn_id"] !== "string" || !TURN_ID.test(receipt["turn_id"])
    || receipt["delivery"] !== "new_turn" || view["permission_preset"] !== permission
    || (view["requests"] !== requests && !(requests === "preset" && view["requests"] === undefined))
    || view["harness"] !== agent || view["surface"] !== surface || view["cwd"] !== resolve(cwd)) {
    throw new FapTaskError("fap_receipt_unconfirmed", true);
  }
  return { hostId, threadId: view["thread"], turnId: receipt["turn_id"] };
}

function turnUpdate(result: JsonObject, ref: FapTaskRef): FapTaskUpdate {
  const view = result["thread"];
  const turn = result["turn"];
  if (!object(view) || view["thread"] !== ref.threadId || !object(turn) || turn["turn_id"] !== ref.turnId
    || (object(view["last_turn"]) && view["last_turn"]["turn_id"] !== ref.turnId)) return unknown("fap_target_changed");
  const requests = result["requests"];
  const waiting = Array.isArray(requests) && requests.some((row: Json) => object(row) && row["turn_id"] === ref.turnId);
  if (typeof turn["status"] !== "string") return unknown("fap_turn_unconfirmed");
  switch (turn["status"]) {
    case "queued": return { state: "accepted", waiting };
    case "running": return { state: "working", waiting };
    case "canceled":
    case "interrupted": return { state: "cancelled", waiting: false };
    case "success": {
      const text = turn["response"];
      if (typeof text !== "string") return unknown("fap_missing_response");
      const summary = text.length <= TASK_REPORT_MAX ? text : text.slice(0, TASK_REPORT_MAX - 1) + "…";
      return { state: "done", waiting: false, report: { outcome: "completed", summary, artifacts: [] } };
    }
    case "error": return { state: "failed", waiting: false, reason: "fap_turn_failed" };
    case "lost": return unknown("fap_turn_lost");
    default: return unknown("fap_turn_unconfirmed");
  }
}

/** Read only the task's turn. thread_read returns the newest one, which may now belong to someone else. */
export async function readFapTask(ref: FapTaskRef, waitMs = 0, options: FapTaskOptions = {}): Promise<FapTaskUpdate> {
  if (!ref.hostId || !FAP_WHOLE_THREAD.test(ref.threadId) || !TURN_ID.test(ref.turnId)) return unknown("fap_target_changed");
  if (!Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > TASK_WAIT_MS) throw new FapTaskError("invalid_wait");
  const link = options.link ?? hostBridge();
  const deadline = Date.now() + waitMs;
  const timeout = AbortSignal.timeout(waitMs + 5_000);
  const bounded = { ...options, signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout };
  try {
    const hello = await greeting(link, bounded);
    checkHost(hello, ref.hostId, "thread_read");
    for (;;) {
      // Leave the last reply time to travel back before the request's own deadline.
      const remaining = Math.min(1000, deadline - Date.now() - 50);
      const started = Date.now();
      const result = await invoke(link, ref.hostId, "thread_read", {
        thread: ref.threadId, limit: 1, ...(remaining > 0 && { wait_ms: remaining }),
      }, bounded);
      const update = turnUpdate(result, ref);
      // A host returning a partial wait immediately must not trigger a tight read loop.
      if (update.waiting || (update.state !== "working" && update.state !== "accepted")
        || remaining <= 0 || Date.now() - started < remaining / 2 || Date.now() >= deadline - 50
        || !object(result["wait"]) || result["wait"]["ended"] !== false) return update;
    }
  } catch (error) {
    if (error instanceof FapTaskError && error.code === "fap_host_changed") return unknown(error.code);
    if (timeout.aborted) throw new FapTaskError("fap_unavailable");
    throw error;
  }
}

export async function cancelFapTask(ref: FapTaskRef, options: FapTaskOptions = {}): Promise<FapTaskUpdate> {
  let current = await readFapTask(ref, 0, options);
  if (current.state !== "working" && current.state !== "accepted") return current;
  const link = options.link ?? hostBridge();
  const hello = await greeting(link, options);
  if (hello.host_id !== ref.hostId) return unknown("fap_host_changed");
  const params = { thread: ref.threadId, turn_id: ref.turnId };
  if (current.state === "accepted") {
    if (!hello.ops.includes("thread_retract")) return { ...current, reason: "fap_turn_queued" };
    checkHost(hello, ref.hostId, "thread_retract");
    const withdrawn = await invoke(link, ref.hostId, "thread_retract", params, options);
    if (withdrawn["thread"] !== ref.threadId || withdrawn["turn_id"] !== ref.turnId) return unknown("fap_cancel_unconfirmed");
    // Only a confirmed race with the runner may require a second action. Never widen to a session interrupt.
    current = await readFapTask(ref, 0, options);
    if (current.state !== "working" || withdrawn["retracted"] !== false || withdrawn["reason"] !== "too_late") return current;
  }
  checkHost(hello, ref.hostId, "thread_interrupt");
  const receipt = await invoke(link, ref.hostId, "thread_interrupt", params, options);
  if (receipt["thread"] !== ref.threadId || (receipt["turn_id"] !== ref.turnId
    && !(receipt["turn_id"] === undefined && receipt["interrupted"] === false))) {
    return unknown("fap_cancel_unconfirmed");
  }
  return readFapTask(ref, 0, options);
}
