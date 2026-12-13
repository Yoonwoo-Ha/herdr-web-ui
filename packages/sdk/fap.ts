import type { FapError, Json, Link, Result } from "../fap-link/link.ts";
import { isJsonObject } from "./agents.ts";
import { toOvisError, toSafeErrorPayload } from "./errors.ts";
import { LinkUnavailableError } from "./fap-client.ts";
import { createOvisClient, type OvisClientOptions } from "./index.ts";
import { invokeSurface, isSurfaceEntryReadOnly, listSurfaceEntries } from "./surface.ts";

export type { Link, Hello, Result, FapError } from "../fap-link/link.ts";
export { createFapLink, type FapLink, type FapLinkMode } from "./fap-client.ts";
export { createAgentsApi, type AgentsApi } from "./agents.ts";

// New native tools do not implicitly extend the FAP adapter.
const linkSessions = new Set([
  "sessions.list", "sessions.read", "sessions.commands", "sessions.model", "sessions.set_model",
  "sessions.set_reasoning", "sessions.send", "sessions.history", "sessions.resume",
]);
const extensions = new Map(listSurfaceEntries({ category: "sessions" })
  .filter(entry => linkSessions.has(entry.name))
  .map(entry => [entry.name.replace("sessions.", "ovis_session_"), entry] as const));

function failure(code: FapError["code"], message: string, reason: string): Result {
  return { kind: "error", error: { code, message, details: { reason } } };
}

function failedCall(error: unknown): Result {
  const safe = toSafeErrorPayload(toOvisError(error));
  switch (safe.kind) {
    case "usage": return failure("invalid_arguments", safe.message, safe.code);
    case "forbidden":
    case "unauthorized": return failure("scope_denied", safe.message, safe.code);
    case "not_found": return failure("not_found", safe.message, safe.code);
    case "unsupported": return failure("unsupported", safe.message, safe.code);
    case "conflict":
    case "writes_held": return failure("writes_held", safe.message, safe.code);
    case "outcome_unknown": return failure("device_unavailable", safe.message, "delivery_unknown");
    case "protocol": return failure("device_unavailable", safe.message, "protocol_error");
    case "busy":
    case "internal":
    case "timeout":
    case "unreachable": return failure("device_unavailable", safe.message, safe.code);
  }
}

/**
 * An opt-in FAP Link for an orchestrator connected to Ovis. A live pane has no FAP turn receipt or
 * event log. The ovis_session_* extensions use pane IDs and return the native answer under value.
 * Standard thread operations and subscriptions stay on the client's original link.
 */
export function createOvisLink(options: OvisClientOptions): Link {
  const client = createOvisClient({ ...options, fapMode: options.fapMode ?? "read" });
  const link = client.fapLink();
  const lifetime = new AbortController();
  void link.ended.then(() => lifetime.abort());

  return {
    async hello() {
      if (lifetime.signal.aborted) throw new LinkUnavailableError({ reason: "closed" });
      const greeting = await link.hello();
      const ops = [...greeting.ops];
      for (const [op, entry] of extensions) {
        if (greeting.access === "operate" || isSurfaceEntryReadOnly(entry)) ops.push(op);
      }
      return { ...greeting, ops };
    },
    async call(op, params, limits) {
      const entry = extensions.get(op);
      if (!entry) return link.call(op, params, limits);
      const closed = () => failure("device_unavailable", "The link is closed.", "link_closed");
      if (lifetime.signal.aborted) return closed();
      if (limits?.signal?.aborted) return failure("device_unavailable", "The session call was stopped.", "not_sent");
      if (!isJsonObject(params) || Object.hasOwn(params, "machineId")) {
        return failure("invalid_arguments", "Use this host's session parameters without machineId.", "invalid_params");
      }
      const input = structuredClone(params);
      const stop = new AbortController();
      const abort = () => stop.abort();
      lifetime.signal.addEventListener("abort", abort, { once: true });
      limits?.signal?.addEventListener("abort", abort, { once: true });
      try {
        // a caller that stops while the shared greeting is still unanswered is released at once; the greeting goes on for others
        const greeting = await Promise.race([
          link.hello(),
          new Promise<"stopped">((resolve) => {
            if (stop.signal.aborted) resolve("stopped");
            else stop.signal.addEventListener("abort", () => resolve("stopped"), { once: true });
          }),
        ]);
        if (lifetime.signal.aborted) return closed();
        if (greeting === "stopped" || stop.signal.aborted) return failure("device_unavailable", "The session call was stopped.", "not_sent");
        const value = await invokeSurface(client, entry.name, input, {
          readOnly: greeting.access === "read", signal: stop.signal,
        });
        return { kind: "ok", value: value as Json };
      } catch (error) {
        return failedCall(error);
      } finally {
        lifetime.signal.removeEventListener("abort", abort);
        limits?.signal?.removeEventListener("abort", abort);
      }
    },
    subscribe: params => link.subscribe(params),
    close() {
      lifetime.abort();
      return client.close();
    },
  };
}
