import type { SocketOwner } from "../core/index.ts";
import { type Access, ownerAccess } from "../services/access/access.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { type Bridge, hostBridge } from "../services/fap/bridge.ts";
import { FAP_SOCKET_PATH } from "../services/fap/ops.ts";
import { createSession, type SessionMode } from "../services/fap/session.ts";
import { type AuditActor, type AuditLog, auditedLink } from "../services/access/audit-log.ts";
import { jsonResponse } from "../platform/http.ts";

export { FAP_SOCKET_PATH };

/** The most agent-link sockets one host holds; one more is answered 503 busy. */
export const MAX_SESSIONS = 32;
let open = 0;

export interface FapSocketOptions {
  readonly bridge?: Bridge;
  readonly fapDisabled?: boolean;
  readonly localFiles?: boolean;
  /** the remote action log and who this socket is: each write op it calls is logged; none for the owner's own */
  readonly audit?: { readonly log: AuditLog; readonly actor: AuditActor };
}

function isBridge(value: Bridge | FapSocketOptions | undefined): value is Bridge {
  return value !== undefined && "call" in value && typeof value.call === "function";
}

/**
 * Who may reach this PC's agent link:
 * - Unauthenticated (`level === "none"`): refused `401 unauthorized`.
 * - Visitors of an open install or Portal (`via === "open" | "portal"`): refused `403 owner_only`, drive or not,
 *   since a thread started or observed through the link outlives that visit.
 * - The owner (`ownerAccess`): allowed (`operate` by default, or `read` when `?mode=read` is requested).
 * - A paired watch device (`role === "watch"`, neither open nor Portal): allowed in server-enforced `read` mode.
 */
export function fapRefusal(access: Access): { status: 401 | 403; code: "unauthorized" | "owner_only"; message: string } | null {
  if (access.level === "none") return { status: 401, code: "unauthorized", message: "pair this device, or use the token" };
  if (access.via === "open" || access.via === "portal") {
    return { status: 403, code: "owner_only", message: "Only this PC's owner can use its agent link" };
  }
  if (ownerAccess(access)) return null;
  if (access.role === "watch") return null;
  return { status: 403, code: "owner_only", message: "Only this PC's owner can use its agent link" };
}

/** Resolves the `/ws/fap` session mode for an authorized caller, or null if refused. */
export function fapSessionMode(access: Access, url?: URL): SessionMode | null {
  if (fapRefusal(access) !== null) return null;
  if (ownerAccess(access)) return url?.searchParams.get("mode") === "read" ? "read" : "operate";
  return "read";
}

/**
 * Upgrades `/ws/fap` to an agent-link session for the owner or a paired watch device, or answers why not. `upgrade`
 * hands the socket to its owner in the core's place (the dispatcher builds the socket's data), so this route imports
 * nothing of the core.
 */
export function handleFapSocket(
  request: Request,
  access: Access,
  upgrade: (owner: SocketOwner, socketReadOnly?: boolean) => boolean,
  bridgeOrOptions?: Bridge | FapSocketOptions,
): Response | undefined {
  if (!sameOrigin(request)) return new Response("invalid origin", { status: 403 });
  const options: FapSocketOptions = isBridge(bridgeOrOptions) ? { bridge: bridgeOrOptions } : (bridgeOrOptions ?? {});
  const refusal = fapRefusal(access);
  if (refusal !== null) return jsonResponse({ error: { code: refusal.code, message: refusal.message } }, refusal.status);
  if (options.fapDisabled === true || options.localFiles === false) {
    return jsonResponse({ error: { code: "unsupported", message: "This machine does not expose an agent link" } }, 400);
  }
  const url = new URL(request.url);
  const machine = url.searchParams.get("machine_id");
  if (machine !== null && machine !== "local") return jsonResponse({ error: { code: "unsupported", message: "The agent link is this PC's own" } }, 400);
  if (open >= MAX_SESSIONS) return jsonResponse({ error: { code: "busy", message: "Too many agent link sockets are open" } }, 503);
  const mode = fapSessionMode(access, url) ?? "read";
  const bridge = options.bridge ?? hostBridge();
  const session = createSession(options.audit === undefined ? bridge : auditedLink(bridge, options.audit.log, options.audit.actor), { mode });
  open += 1;
  let counted = true;
  const owner = {
    bind: session.bind,
    message: session.message,
    close(code?: number, reason?: string) {
      if (counted) { counted = false; open -= 1; }
      session.close(code, reason);
    },
  };
  if (upgrade(owner, mode === "read")) return undefined;
  owner.close();
  return new Response("websocket upgrade required", { status: 426 });
}
