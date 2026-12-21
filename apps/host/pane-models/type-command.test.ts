import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import * as runtime from "../herdr-core/runtime.ts";
import { typeTerminalCommand, useTerminalCommandDeps } from "./type-command.ts";
import { inputLedger, ovisWriter } from "../terminal/input-ledger.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import { HcError, HcReplyError } from "../../../packages/hc/connection.ts";

// what hc says of the pane, read before the checks and once more right before the keys
type Shown = { state: "idle" | "done" | "working" | "blocked"; pid: number; finished?: number };
let reads: Shown[] = [];
let sent: unknown[] = [];
let held: unknown[] = [];
let inBox: "empty" | "draft" = "empty";
/** hc's answer to the line's terminal.send, held until a test lets it go */
let sendHeld: Promise<void> = Promise.resolve();
/** set: the line's terminal.send fails here with it (no answer from hc) */
let sendLost: Error | null = null;
/** what happens in the pane while the line's connection still opens (hc's hello) */
let opening: () => void = () => {};
let arrived = Promise.withResolvers<void>();
const terminal = (shown: Shown) => ({ address: "t1", foreground: { pid: shown.pid }, finished_ms: shown.finished ?? null, status: { state: shown.state } });
const core = spyOn(runtime, "coreConnection").mockReturnValue({
  call: async (method: string, params: Record<string, unknown>, _timeout?: number, _cancel?: AbortSignal, beforeWrite?: () => void, confirmWrite?: () => Promise<void>) => {
    if (method === "terminal.get") return terminal(reads.length > 1 ? reads.shift()! : reads[0]!);
    if (method === "terminal.send") { opening(); await confirmWrite?.(); beforeWrite?.(); sent.push(params); arrived.resolve(); await sendHeld; if (sendLost) throw sendLost; return {}; }
    throw new Error(`unexpected ${method}`);
  },
} as never);
afterAll(() => { core.mockRestore(); useTerminalCommandDeps(null); });
beforeEach(() => {
  reads = []; sent = []; held = []; inBox = "empty"; sendHeld = Promise.resolve(); sendLost = null; opening = () => {}; arrived = Promise.withResolvers<void>();
  useTerminalCommandDeps({
    heldApprovals: () => held,
    freeInput: async () => { if (inBox === "draft") throw Object.assign(new Error("draft"), { code: "input_draft" }); },
    inputEmpty: async () => true,
  });
});
const atPrompt = async () => true;

it("types the agent's own line into a pane at rest, only while hc still sees it idle", async () => {
  reads = [{ state: "idle", pid: 7 }];
  expect(await typeTerminalCommand("t1", "claude", "/model claude-sonnet-5-5", atPrompt)).toBeNull();
  expect(sent).toEqual([{ terminal: "t1", text: "/model claude-sonnet-5-5", if: "idle" }]);
});

it("types nothing while the agent works, waits on a person, is not at its prompt, holds a draft, or has ended", async () => {
  reads = [{ state: "working", pid: 7 }];
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "busy" });
  reads = [{ state: "blocked", pid: 7 }];
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "waiting_human" });
  reads = [{ state: "idle", pid: 7 }]; held = [{}];
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "waiting_human" });
  held = [];
  expect(await typeTerminalCommand("t1", "claude", "/model x", async () => false)).toMatchObject({ code: "busy" });
  inBox = "draft";
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "taken_over" });
  inBox = "empty";
  reads = [{ state: "idle", pid: 7, finished: 1 }];
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "unsupported" });
  expect(sent).toEqual([]);
});

it("refuses a line with a line break or a control character", async () => {
  reads = [{ state: "idle", pid: 7 }];
  expect(await typeTerminalCommand("t1", "claude", "/model x\n/clear", atPrompt)).toMatchObject({ code: "bad_request" });
  expect(sent).toEqual([]);
});

it("types nothing once another program took the foreground, or the agent began working, while the checks ran", async () => {
  reads = [{ state: "idle", pid: 7 }, { state: "idle", pid: 8 }];
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "unsupported" });
  reads = [{ state: "idle", pid: 7 }, { state: "working", pid: 7 }];
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "busy" });
  expect(sent).toEqual([]);
});

it("looks at the agent only once another connection's typing lease let the line go: one that left the foreground meanwhile gets nothing (r3 #4a, r4 H3)", async () => {
  reads = [{ state: "idle", pid: 7 }];
  let agentRuns = true;
  const revoked = Promise.withResolvers<number>();
  typingLeases.request("t1", "holder", (frame) => { if (frame.type === "lease-revoke") revoked.resolve(frame.seq); });
  try {
    const typing = typeTerminalCommand("t1", "claude", "/model x", async () => agentRuns, ovisWriter("composer", "viewer"));
    const seq = await revoked.promise;
    // the holder quits the agent and runs something else in the pane before giving the lease back
    agentRuns = false;
    reads = [{ state: "idle", pid: 8 }];
    typingLeases.ack("t1", "holder", seq);
    expect(await typing).toMatchObject({ code: "busy" });
    expect(sent).toEqual([]);
  } finally {
    typingLeases.leave("holder");
  }
});

it.each([
  ["a draft typed into its box", "busy"],
  ["an approval it now waits on", "waiting_human"],
] as const)("reads the agent's prompt again once the write gate let the line go: %s at the revoke, same program and state, gets no command (r4 H3)", async (change, code) => {
  reads = [{ state: "idle", pid: 7 }];
  let empty = true;
  useTerminalCommandDeps({ heldApprovals: () => held, freeInput: async () => {}, inputEmpty: async () => empty });
  const revoked = Promise.withResolvers<number>();
  typingLeases.request("t1", "holder", (frame) => { if (frame.type === "lease-revoke") revoked.resolve(frame.seq); });
  try {
    const typing = typeTerminalCommand("t1", "claude", "/model x", atPrompt, ovisWriter("composer", "viewer"));
    const seq = await revoked.promise;
    if (change === "a draft typed into its box") empty = false; else held = [{}];
    typingLeases.ack("t1", "holder", seq);
    expect(await typing).toMatchObject({ code });
    expect(sent).toEqual([]);
  } finally {
    typingLeases.leave("holder");
  }
});

it.each([
  ["a dialog over the box", "busy"],
  ["an approval", "waiting_human"],
] as const)("looks at the box and the approvals again as the line goes: %s that came during the last look at the agent gets no command", async (change, code) => {
  reads = [{ state: "idle", pid: 7 }];
  let empty = true, looks = 0;
  useTerminalCommandDeps({ heldApprovals: () => held, freeInput: async () => {}, inputEmpty: async () => empty });
  const typing = typeTerminalCommand("t1", "claude", "/model x", async () => {
    if (++looks === 2) { if (change === "an approval") held = [{}]; else empty = false; }
    return true;
  });
  expect(await typing).toMatchObject({ code });
  expect([looks, sent]).toEqual([2, []]);
});

it.each([
  ["a dialog opened over the box", "busy"],
  ["an approval came", "waiting_human"],
  ["the agent went to another conversation", "unsupported"],
  ["another program took the foreground", "unsupported"],
  ["the agent began to work", "busy"],
] as const)("types nothing where %s while the connection for the line opened", async (change, code) => {
  reads = [{ state: "idle", pid: 7 }];
  let empty = true, same = true;
  useTerminalCommandDeps({ heldApprovals: () => held, freeInput: async () => {}, inputEmpty: async () => empty });
  opening = () => {
    if (change === "a dialog opened over the box") empty = false;
    if (change === "an approval came") held = [{}];
    if (change === "the agent went to another conversation") same = false;
    if (change === "another program took the foreground") reads = [{ state: "idle", pid: 8 }];
    if (change === "the agent began to work") reads = [{ state: "working", pid: 7 }];
  };
  const before = inputLedger.mark("t1");
  expect(await typeTerminalCommand("t1", "claude", "/model x", async () => same)).toMatchObject({ code });
  expect([sent, inputLedger.mark("t1")]).toEqual([[], before]);
});

it("tells a line the core refused, or that never went, from one whose answer was lost", async () => {
  reads = [{ state: "idle", pid: 7 }];
  sendLost = new HcReplyError("invalid", "refused");
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "unavailable" });
  core.mockReturnValueOnce({ call: async () => terminal(reads[0]!) } as never).mockReturnValueOnce({ call: async () => terminal(reads[0]!) } as never)
    .mockReturnValueOnce({ call: async () => { throw new HcError("unavailable", "no hello"); } } as never);
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "unavailable" });
});

it("leaves the pane with no typing lease to grant after a line hc never answered here (r3 #4a)", async () => {
  reads = [{ state: "idle", pid: 7 }];
  sendLost = new HcError("timeout", "hc terminal.send timed out after 30000ms");
  try {
    expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "unconfirmed" });
    const told: string[] = [];
    typingLeases.request("t1", "viewer", (frame) => told.push(frame.type));
    expect(told).toEqual(["lease-end"]);
  } finally {
    typingLeases.fresh("t1");
  }
});

it("says so where safe typing is not running on this PC", async () => {
  useTerminalCommandDeps(null);
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "unavailable" });
});

it("records the line where hc takes it and again once hc answers, for the writer that asked", async () => {
  reads = [{ state: "idle", pid: 7 }];
  const answer = Promise.withResolvers<void>();
  sendHeld = answer.promise;
  const readNow = (after: number) => inputLedger.stamp("t1", after, inputLedger.mark("t1"), "viewer");
  const kind = (stamp: { unknown?: true }) => stamp.unknown ? "unknown" : "foreign";
  const start = inputLedger.mark("t1");
  const typing = typeTerminalCommand("t1", "claude", "/model x", atPrompt, ovisWriter("composer", "viewer"));
  await arrived.promise;
  const first = readNow(start);
  const second = readNow(first.through);
  expect([kind(first), kind(second)]).toEqual(["foreign", "unknown"]);
  answer.resolve();
  expect(await typing).toBeNull();
  const after = readNow(second.through);
  expect([kind(after), kind(readNow(after.through))]).toEqual(["foreign", "unknown"]);
});
