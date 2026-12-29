import { describe, expect, it } from "bun:test";

import { ApiError } from "@ovis/sdk/host";
import { PUSH_CONFIRM_KEY, recordConfirmation, recordTestFailure } from "./pushConfirm.ts";

const memory = () => {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
};

/** As the client of 0.5.19 reads it, which somebody may go back to. */
const kept = (storage: ReturnType<typeof memory>): unknown => JSON.parse(storage.getItem(PUSH_CONFIRM_KEY) ?? "null");
const first = "https://push.example/1";

describe("the confirmation push's outcome", () => {
  it("is kept with the subscription it went to", () => {
    const storage = memory();
    for (const sent of [false, true]) { recordConfirmation(first, sent, storage); expect(kept(storage)).toEqual({ endpoint: first, sent }); }
  });

  it("keeps a Send test's failure only when the PC answered that it could not push", () => {
    const storage = memory();
    recordConfirmation(first, true, storage);
    for (const unanswered of [new TypeError("Failed to fetch"), new ApiError("/api/push/test", 503, "restarting", "unavailable"), new ApiError("/api/push/test", 502, "Bad Gateway", null), new ApiError("/api/push/test", 401, "signed out", "unauthorized"), new ApiError("/api/push/test", 500, "internal error", "internal_error"), new ApiError("/api/push/test", 403, "read only", "read_only")]) {
      recordTestFailure(first, unanswered, storage);
      expect(kept(storage)).toEqual({ endpoint: first, sent: true });
    }
    for (const [status, code] of [[502, "push_failed"], [410, "subscription_gone"], [404, "subscription_not_found"]] as const) {
      recordConfirmation(first, true, storage);
      recordTestFailure(first, new ApiError("/api/push/test", status, "failed", code), storage);
      expect(kept(storage)).toEqual({ endpoint: first, sent: false });
    }
  });

  it("is not kept where storage refuses", () => {
    expect(() => recordConfirmation(first, true, { getItem: () => null, setItem: () => { throw new Error("denied"); } })).not.toThrow();
    expect(() => recordConfirmation(first, true, null)).not.toThrow();
  });
});
