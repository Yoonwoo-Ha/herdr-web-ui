import { describe, expect, it } from "bun:test";
import {
  OvisError,
  assertKnownKeys,
  fromFapError,
  fromHttpError,
  isOvisError,
  toOvisError,
  toSafeErrorPayload,
} from "./errors.ts";

describe("OvisError", () => {
  it("sets structured fields, default retryability, and JSON serialization", () => {
    const busy = new OvisError({
      kind: "busy",
      code: "rate_limited",
      message: "Try again shortly.",
      hint: "Wait 5s",
      details: { retryAfter: 5 },
    });
    expect(isOvisError(busy)).toBe(true);
    expect(isOvisError(new Error("plain"))).toBe(false);
    expect(busy.name).toBe("OvisError");
    expect(busy.retryable).toBe(true);
    expect(busy.toJSON()).toEqual({
      kind: "busy",
      code: "rate_limited",
      message: "Try again shortly.",
      hint: "Wait 5s",
      retryable: true,
      details: { retryAfter: 5 },
    });

    const usage = new OvisError({ kind: "usage", code: "bad_arg", message: "Missing value." });
    expect(usage.retryable).toBe(false);
    expect(usage.toJSON()).toEqual({
      kind: "usage",
      code: "bad_arg",
      message: "Missing value.",
      retryable: false,
    });
  });

  it("assertKnownKeys rejects unknown options and names valid options", () => {
    expect(() => assertKnownKeys({ a: 1, b: 2 }, ["a", "b", "c"], "demo")).not.toThrow();
    try {
      assertKnownKeys({ a: 1, bogus: true, extra: 2 }, ["a", "b"], "demo.call");
      throw new Error("expected assertKnownKeys to throw");
    } catch (error) {
      expect(isOvisError(error)).toBe(true);
      if (!isOvisError(error)) return;
      expect(error.kind).toBe("usage");
      expect(error.code).toBe("unknown_option");
      expect(error.message).toContain("bogus");
      expect(error.message).toContain("extra");
      expect(error.message).toContain("a, b");
      expect(error.retryable).toBe(false);
    }
  });

  it("fromHttpError maps HTTP status codes without leaking upstream messages, bodies, or nested diagnostic fields", () => {
    const unauthorized = fromHttpError(401, { error: { code: "unauthorized", message: "Token required" } });
    expect(unauthorized.kind).toBe("unauthorized");
    expect(unauthorized.code).toBe("unauthorized");
    expect(unauthorized.upstream).toBe(true);
    expect(unauthorized.retryable).toBe(false);

    const forbidden = fromHttpError(403, { error: { code: "read_only", message: "Watch only" } });
    expect(forbidden.kind).toBe("forbidden");
    expect(forbidden.code).toBe("read_only");

    const notFound = fromHttpError(404, { error: { code: "not_found", message: "No such pane" } });
    expect(notFound.kind).toBe("not_found");

    const conflict = fromHttpError(409, {
      error: {
        code: "stale_revision",
        message: "SENTINEL_HTTP_MSG_SECRET",
        hint: "SENTINEL_HTTP_HINT_SECRET",
        nested: { header: "Bearer SENTINEL_NESTED_SECRET" },
      },
    });
    expect(conflict.kind).toBe("conflict");
    expect(conflict.code).toBe("stale_revision");
    expect(conflict.details).toEqual({ status: 409 });
    expect(conflict.hint).toBeUndefined();
    const conflictJson = JSON.stringify(conflict.toJSON());
    expect(conflictJson).not.toContain("SENTINEL_HTTP_MSG_SECRET");
    expect(conflictJson).not.toContain("SENTINEL_HTTP_HINT_SECRET");
    expect(conflictJson).not.toContain("SENTINEL_NESTED_SECRET");

    const held = fromHttpError(409, { error: { code: "writes_held", message: "Writes held by terminal" } });
    expect(held.kind).toBe("writes_held");

    const unsupported = fromHttpError(501, { error: { code: "unsupported_platform", message: "Linux only" } });
    expect(unsupported.kind).toBe("unsupported");

    const badReq = fromHttpError(400, { error: { code: "invalid_lines", message: "Bad lines" } });
    expect(badReq.kind).toBe("usage");

    const timeout = fromHttpError(504, "Gateway Timeout echoing SENTINEL_TEXT_BODY_SECRET");
    expect(timeout.kind).toBe("timeout");
    expect(timeout.retryable).toBe(true);
    expect(timeout.message).not.toContain("SENTINEL_TEXT_BODY_SECRET");

    const busy = fromHttpError(503, { error: { code: "busy", message: "Too many sockets" } });
    expect(busy.kind).toBe("busy");
    expect(busy.retryable).toBe(true);

    const unreachable = fromHttpError(502, { error: { code: "bridge_down", message: "Offline" } });
    expect(unreachable.kind).toBe("unreachable");
    expect(unreachable.retryable).toBe(true);

    const invalidCode = fromHttpError(500, { error: { code: "Authorization: Bearer SENTINEL_CODE_SECRET" } });
    expect(invalidCode.code).toBe("http_500");
    expect(JSON.stringify(invalidCode.toJSON())).not.toContain("SENTINEL_CODE_SECRET");

    const internal = fromHttpError(500, null);
    expect(internal.kind).toBe("internal");
    expect(internal.retryable).toBe(false);
  });

  it("fromFapError maps FAP error codes and strips untrusted messages, hints, and arbitrary nested details", () => {
    const usage = fromFapError({
      code: "model_not_found",
      message: "SENTINEL_FAP_MSG",
      next_action: "SENTINEL_FAP_HINT",
      details: { nested: { token: "SENTINEL_FAP_NESTED" } },
    });
    expect(usage.kind).toBe("usage");
    expect(usage.code).toBe("model_not_found");
    expect(usage.upstream).toBe(true);
    const serialized = JSON.stringify(usage.toJSON());
    expect(serialized).not.toContain("SENTINEL_FAP_MSG");
    expect(serialized).not.toContain("SENTINEL_FAP_HINT");
    expect(serialized).not.toContain("SENTINEL_FAP_NESTED");

    expect(fromFapError({ code: "scope_denied", message: "Denied" }).kind).toBe("forbidden");
    expect(fromFapError({ code: "not_found", message: "Missing" }).kind).toBe("not_found");
    expect(fromFapError({ code: "cursor_stale", message: "Stale" }).kind).toBe("conflict");
    expect(fromFapError({ code: "writes_held", message: "Held" }).kind).toBe("writes_held");
    expect(fromFapError({ code: "unsupported", message: "Nope" }).kind).toBe("unsupported");

    const outcomeUnknown = fromFapError({
      code: "device_unavailable",
      message: "Lost before reply",
      details: { reason: "link_lost", link: { phase: "unanswered", route: "socket" } },
    });
    expect(outcomeUnknown.kind).toBe("outcome_unknown");
    expect(outcomeUnknown.retryable).toBe(false);

    // a write the host says may already have run is never offered for a retry (apps/host/services/fap/pipe-link.ts)
    const mayHaveRun = fromFapError({
      code: "device_unavailable",
      message: "The agent host did not answer in time: read the thread before calling again.",
      details: { reason: "delivery_unknown", prior_effect: true, link: { phase: "unanswered", route: "pipe" } },
    });
    expect(mayHaveRun.kind).toBe("outcome_unknown");
    expect(mayHaveRun.retryable).toBe(false);
    // the host's prior_effect flag holds whatever reason it comes with
    const flagged = fromFapError({
      code: "device_unavailable",
      message: "x",
      details: { reason: "host_error", prior_effect: true, link: { phase: "unanswered", route: "pipe" } },
    });
    expect(flagged.kind).toBe("outcome_unknown");
    expect(flagged.retryable).toBe(false);
    // a call that ran nothing stays safe to send again
    for (const reason of ["not_sent", "not_dispatched"]) {
      const ranNothing = fromFapError({ code: "device_unavailable", message: "x", details: { reason, link: { phase: "not_reached", route: "pipe" } } });
      expect(ranNothing.kind).toBe("unreachable");
      expect(ranNothing.retryable).toBe(true);
    }

    const protocolErr = fromFapError({
      code: "device_unavailable",
      message: "Malformed frame",
      details: { reason: "protocol_error", link: { phase: "unanswered", route: "socket" } },
    });
    expect(protocolErr.kind).toBe("protocol");
    expect(protocolErr.retryable).toBe(false);

    const busy = fromFapError({
      code: "device_unavailable",
      message: "Busy",
      details: { reason: "busy" },
    });
    expect(busy.kind).toBe("busy");
    expect(busy.retryable).toBe(true);

    const outdated = fromFapError({
      code: "device_unavailable",
      message: "Update app",
      details: { reason: "app_outdated" },
    });
    expect(outdated.kind).toBe("unsupported");
    expect(outdated.retryable).toBe(false);
  });

  it("toSafeErrorPayload exposes only allowlisted fields and redacts arbitrary upstream errors", () => {
    const httpErr = fromHttpError(403, { error: { code: "forbidden", secret: "SENTINEL_DROP" } });
    expect(toSafeErrorPayload(httpErr)).toEqual({
      kind: "forbidden",
      code: "forbidden",
      status: 403,
      message: "Request forbidden by Ovis host (HTTP 403).",
      retryable: false,
    });

    const rawErr = toOvisError(new Error("connect failed https://user:SENTINEL_PW@host/?k=SENTINEL_Q"));
    const safeRaw = toSafeErrorPayload(rawErr);
    expect(JSON.stringify(safeRaw)).not.toContain("SENTINEL_PW");
    expect(JSON.stringify(safeRaw)).not.toContain("SENTINEL_Q");
  });

  it("passes only protocol-defined upstream codes, never a secret-shaped identifier that merely looks like a code", () => {
    // each of these would pass a spelling check
    const http = fromHttpError(500, { error: { code: "ghp_SENTINEL0123456789abcdef" } });
    expect(http.code).toBe("http_500");
    const fap = fromFapError({ code: "sk-live-SENTINEL0123456789" as never, message: "x" });
    expect(fap.code).toBe("fap_error");
    const relayed = new OvisError({ kind: "internal", code: "AKIASENTINEL0123456789", message: "x", upstream: true });
    expect(toSafeErrorPayload(relayed).code).toBe("upstream_error");
    for (const error of [http, fap, relayed]) expect(JSON.stringify(toSafeErrorPayload(error))).not.toContain("SENTINEL");
    // a code the FAP wire does not define is a protocol mismatch with a defined kind and message
    const unknownFap = fromFapError({ code: "brand_new_code" as never, message: "SENTINEL_FAP_TEXT" });
    expect(unknownFap.kind).toBe("protocol");
    expect(toSafeErrorPayload(unknownFap)).toMatchObject({ kind: "protocol", code: "fap_error", retryable: false });
    expect(toSafeErrorPayload(unknownFap).message.length).toBeGreaterThan(0);
    // protocol codes still pass
    expect(fromHttpError(409, { error: { code: "watch_roster_unsupported" } }).code).toBe("watch_roster_unsupported");
    expect(toSafeErrorPayload(fromHttpError(409, { error: { code: "session_target_unsupported" } })))
      .toMatchObject({ code: "session_target_unsupported", kind: "unsupported", retryable: false });
    expect(toSafeErrorPayload(fromFapError({ code: "cursor_stale", message: "x" })).code).toBe("cursor_stale");
  });

  it("toOvisError preserves OvisError and normalizes AbortError", () => {
    const existing = new OvisError({ kind: "not_found", code: "x", message: "missing" });
    expect(toOvisError(existing)).toBe(existing);

    const abort = new Error("Aborted");
    abort.name = "AbortError";
    const normalized = toOvisError(abort);
    expect(normalized.kind).toBe("timeout");
    expect(normalized.code).toBe("aborted");
  });
});
