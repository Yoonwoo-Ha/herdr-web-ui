import { describe, expect, it } from "bun:test";
import { coreModel, type HcEvent } from "./core-model.ts";

const firstTurn = () => 0;

describe("coreModel, rootless blocked child status records (herdr-core 74d904e)", () => {
  const trust = { app: "claude-code", state: "blocked", kind: "permission", msg: "Trust this folder?", progress: 10 };

  it("reports a blocked child record when status is null, then clears when removed, and ignores non-blocked children", () => {
    const model = coreModel({ firstTurn, host: "linux" });
    model.seed([{ address: "t1", state: "live", turn: 0, status: null, records: {} }]);

    // non-blocked child with no root report stays unknown
    const workingChild: HcEvent = {
      type: "status",
      terminal: "t1",
      data: { status: null, records: { sub: { app: "claude-code", state: "working" } }, status_ms: 100 },
    };
    expect(model.event(workingChild)).toEqual([
      { type: "status", terminal: "t1", status: null, shown: "unknown", agent: null },
    ]);

    // blocked child with no root report becomes blocked with agent and facts update, and omits root-dated core_status_time
    const blockedChild: HcEvent = {
      type: "status",
      terminal: "t1",
      data: { status: null, records: { "startup/trust": trust }, status_ms: 200 },
    };
    expect(model.event(blockedChild)).toEqual([
      { type: "updated", terminal: "t1" },
      { type: "status", terminal: "t1", status: { state: "blocked", app: "claude-code", kind: "permission", msg: "Trust this folder?" }, shown: "blocked", agent: "claude" },
    ]);

    // clearing the child record drops facts and returns to unknown
    const cleared: HcEvent = {
      type: "status",
      terminal: "t1",
      data: { status: null, records: {}, status_ms: 300 },
    };
    expect(model.event(cleared)).toEqual([
      { type: "updated", terminal: "t1" },
      { type: "status", terminal: "t1", status: null, shown: "unknown", agent: null },
    ]);
  });

  it("seeds from a blocked child record so an unchanged message emits no spurious updated change, and prefers root status when present", () => {
    const model = coreModel({ firstTurn, host: "linux" });
    model.seed([{ address: "t1", state: "live", turn: 0, status: null, records: { "startup/trust": trust } }]);

    // same child record facts again: status event emitted, no updated event
    expect(model.event({
      type: "status",
      terminal: "t1",
      data: { status: null, records: { "startup/trust": trust } },
    })).toEqual([
      { type: "status", terminal: "t1", status: { state: "blocked", app: "claude-code", kind: "permission", msg: "Trust this folder?" }, shown: "blocked", agent: "claude" },
    ]);

    // root working status wins over blocked child record and carries core_status_time
    expect(model.event({
      type: "status",
      terminal: "t1",
      data: { status: { app: "claude-code", state: "working" }, records: { "startup/trust": trust }, status_ms: 500 },
    })).toEqual([
      { type: "updated", terminal: "t1" },
      { type: "status", terminal: "t1", status: { state: "working", app: "claude-code" }, shown: "working", agent: "claude", core_status_time: { state: "working", status_ms: 500 } },
    ]);
  });

  it("reports a rootless blocked child status for an unseen terminal without waiting for seed", () => {
    const model = coreModel({ firstTurn, host: "linux" });
    model.seed([]);
    expect(model.event({
      type: "status",
      terminal: "t9",
      data: { status: null, records: { "startup/trust": trust }, status_ms: 900 },
    })).toEqual([
      { type: "updated", terminal: "t9" },
      { type: "status", terminal: "t9", status: { state: "blocked", app: "claude-code", kind: "permission", msg: "Trust this folder?" }, shown: "blocked", agent: "claude" },
    ]);
  });
});
