import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import * as runtime from "../herdr-core/runtime.ts";
import { typeTerminalCommand, useTerminalCommandDeps } from "./type-command.ts";

// what hc says of the pane, read before the checks and once more right before the keys
type Shown = { state: "idle" | "done" | "working" | "blocked"; pid: number; finished?: number };
let reads: Shown[] = [];
let sent: unknown[] = [];
let held: unknown[] = [];
let inBox: "empty" | "draft" = "empty";
const terminal = (shown: Shown) => ({ address: "t1", foreground: { pid: shown.pid }, finished_ms: shown.finished ?? null, status: { state: shown.state } });
const core = spyOn(runtime, "coreConnection").mockReturnValue({
  call: async (method: string, params: Record<string, unknown>) => {
    if (method === "terminal.get") return terminal(reads.length > 1 ? reads.shift()! : reads[0]!);
    if (method === "terminal.send") { sent.push(params); return {}; }
    throw new Error(`unexpected ${method}`);
  },
} as never);
afterAll(() => { core.mockRestore(); useTerminalCommandDeps(null); });
beforeEach(() => {
  reads = []; sent = []; held = []; inBox = "empty";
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

it("says so where safe typing is not running on this PC", async () => {
  useTerminalCommandDeps(null);
  expect(await typeTerminalCommand("t1", "claude", "/model x", atPrompt)).toMatchObject({ code: "unavailable" });
});
