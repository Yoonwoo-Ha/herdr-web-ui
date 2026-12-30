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

const address = "t1";
const start = () => coreModel({ firstTurn: terminal => terminal.turn ?? 0, host: "linux" });

it("discards a lost program's work, foreground and seen label when the terminal restarts in place", () => {
  const model = start();
  model.seed([{ address, turn: 8, labels: { "herdr.seen": "4" }, status: { app: "codex", state: "working" } }]);
  model.event({ type: "lost", terminal: address });
  model.event({ type: "restarted", terminal: address, data: {
    address, turn: 0, labels: { "herdr.seen": "0" }, status: null, foreground: { name: "claude", pid: 27, argv: ["claude"] },
  } });
  const idle = model.event({ type: "status", terminal: address, data: { status: { state: "idle" }, status_ms: 501 } });
  expect(idle).toMatchObject([{ type: "status", terminal: address, shown: "idle", agent: "claude", core_status_time: { state: "idle", status_ms: 501 } }]);
  expect(model.event({ type: "turn", terminal: address, data: { turn: 1 } })).toMatchObject([{ type: "status", shown: "done" }]);
});

it("requests a refresh when a new terminal's first event clears its question or progress", () => {
  for (const type of ["created", "restarted"]) {
    const model = start();
    model.seed([]);
    model.event({ type, terminal: address, data: { address, status: { app: "codex", state: "blocked", kind: "question", progress: 4 } } });
    const next = model.event({ type: "status", terminal: address, data: { status: { app: "codex", state: "working" } } });
    expect(next.map(change => change.type)).toEqual(["updated", "status"]);
  }
});

it("requests a refresh when Antigravity gives its conversation another name, and for no such word of another agent", () => {
  const says = (app: string, state: string, title: string, at: number): string[] => model.event({ type: "status", terminal: address, data: { status: { app, state, title }, status_ms: at } }).map((change) => change.type);
  const model = start();
  model.seed([{ address, turn: 0, status: { app: "antigravity", state: "working" } }]);
  expect(says("antigravity", "working", "Fix the login", 100)).toEqual(["updated", "status"]);
  expect(says("antigravity", "working", "Fix the login", 150)).toEqual(["status"]);
  // also while it rests, as after its /rename
  says("antigravity", "idle", "Fix the login", 200);
  expect(says("antigravity", "idle", "Fix the payment", 300)).toEqual(["updated", "status"]);
  says("claude-code", "working", "One", 400);
  expect(says("claude-code", "working", "Two", 500)).toEqual(["status"]);
});

it("requests a refresh for the conversation's name where only the process in front says that it is Antigravity", () => {
  const says = (title: string, at: number): string[] => model.event({ type: "status", terminal: address, data: { status: { state: "working", title }, status_ms: at } }).map((change) => change.type);
  const model = start();
  model.seed([{ address, turn: 0, status: { state: "working", title: "Fix the login" }, foreground: { name: "agy", pid: 27, argv: ["agy"] } }]);
  expect(says("Fix the login", 100)).toEqual(["status"]);
  expect(says("Fix the payment", 200)).toEqual(["updated", "status"]);
});
