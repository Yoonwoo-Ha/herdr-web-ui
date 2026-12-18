import { describe, expect, it } from "bun:test";
import { CODEX_HOLD_MAX_MS, codexHeld } from "./codexHold.ts";

const shown = { source: "codex-transcript" as const, history_id: "hist-a" };
const failed = (hold?: { history_id: string; why: "draft" | "question" | "working" }) =>
  ({ source: "scrollback" as const, turns: [], unavailable: "not_found" as const, ...(hold ? { codex_hold: hold } : {}) });

describe("codexHeld (local patch 29)", () => {
  it("keeps the conversation shown only for the same history the server vouches for", () => {
    expect(codexHeld(shown, failed({ history_id: "hist-a", why: "draft" }), null, 0)).toBe("draft");
    expect(codexHeld(shown, failed(), null, 0)).toBeNull();
    expect(codexHeld(shown, failed({ history_id: "hist-b", why: "draft" }), null, 0)).toBeNull();
    expect(codexHeld(null, failed({ history_id: "hist-a", why: "draft" }), null, 0)).toBeNull();
    expect(codexHeld({ source: "scrollback" }, failed({ history_id: "hist-a", why: "draft" }), null, 0)).toBeNull();
    expect(codexHeld({ source: "claude-transcript", history_id: "hist-a" }, failed({ history_id: "hist-a", why: "draft" }), null, 0)).toBeNull();
  });

  it("is not extended by the answers that keep it: a run ends CODEX_HOLD_MAX_MS after it began", () => {
    const hold = failed({ history_id: "hist-a", why: "working" });
    expect(codexHeld(shown, hold, 1_000, 1_000 + CODEX_HOLD_MAX_MS - 1)).toBe("working");
    expect(codexHeld(shown, hold, 1_000, 1_000 + CODEX_HOLD_MAX_MS)).toBeNull();
  });
});
