import { describe, expect, it } from "bun:test";
import { continuedStatusSession, differentStatusOwner, hasOngoingWork, hasStatusMark, isAgentAtRest, isAgentBusy, knownStatus, paneStatus, reportedStatus, rollupStatus, statusTime } from "./agent-status.ts";
import { alertStatus, statusNotificationBody } from "./notify-policy.ts";

describe("agent status evidence", () => {
  it("retains the best evidence for a visit without borrowing a previous selection", () => {
    const base = { agent: "codex", kind: "id", value: "thread", source: "hook" };
    const confirmed = { ...base, source: "ovis:codex", selection: "first" };
    const reopened = { ...confirmed, selection: "second" };
    const changed = { ...base, value: "other" };
    const pane = { terminal_id: "t", agent: "codex", agent_session: confirmed };
    expect(continuedStatusSession(base, confirmed)).toBe(confirmed);
    expect(continuedStatusSession(confirmed, base)).toBe(confirmed);
    expect(continuedStatusSession(confirmed, null)).toBe(confirmed);
    expect(continuedStatusSession(confirmed, changed)).toBe(changed);
    expect(continuedStatusSession(confirmed, reopened)).toBe(reopened);
    expect(differentStatusOwner(pane, { ...pane, agent_session: base })).toBe(false);
    for (const update of [{ terminal_id: "new" }, { agent: null }, { agent_session: changed }, { agent_session: reopened }]) {
      expect(differentStatusOwner(pane, { ...pane, ...update })).toBe(true);
    }
  });

  it("keeps runtime readiness distinct from display and notification states", () => {
    for (const status of ["idle", "done", "working", "blocked", "unknown", "waiting", "failed", "future", undefined]) {
      const ready = status === "idle" || status === "done";
      const busy = status === "blocked" || status === "working";
      expect(isAgentAtRest(status)).toBe(ready);
      expect(isAgentBusy(status)).toBe(busy);
      expect(hasOngoingWork(status)).toBe(busy || status === "waiting");
      expect(hasStatusMark(status)).toBe(busy || status === "waiting" || status === "done" || status === "failed");
      expect(reportedStatus(status)).toBe(ready || busy ? status : "unknown");
      for (const background_wait of [true, undefined] as const) for (const turn_failed of [true, undefined] as const) {
        const shown = paneStatus({ agent_status: status, background_wait, turn_failed });
        if (busy) expect(shown).toBe(status);
        else if (background_wait) expect(shown).toBe("waiting");
        else if (turn_failed && status === "idle") expect(shown).toBe("failed");
        else expect(shown).toBe(knownStatus(status));
        if (status) expect(alertStatus(status, background_wait)).toBe(background_wait && !busy ? "working" : status);
      }
    }
  });

  it("treats unfamiliar words as data even when they are object property names", () => {
    for (const word of ["constructor", "toString", "__proto__", "paused", "error", ""]) {
      expect(knownStatus(word)).toBe("unknown");
      expect(statusNotificationBody(word)).toBe(word);
      expect(rollupStatus([word, "idle"])).toBe("idle");
    }
  });

  it("ranks every pair consistently, including ties and both input orders", () => {
    const states = ["blocked", "failed", "done", "working", "waiting", "idle", "unknown"] as const;
    for (const [index, first] of states.entries()) for (const second of states.slice(index)) {
      expect(rollupStatus([first, second])).toBe(first);
      expect(rollupStatus([second, first])).toBe(first);
    }
  });

  it("dates only concrete reports with a valid timestamp", () => {
    for (const time of [-1, 0.5, "1", null, undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(statusTime("idle", time)).toBeUndefined();
    }
    for (const state of ["unknown", "waiting", "failed", "other", null]) expect(statusTime(state, 1)).toBeUndefined();
    expect(statusTime("done", 0)).toEqual({ state: "done", status_ms: 0 });
  });
});
