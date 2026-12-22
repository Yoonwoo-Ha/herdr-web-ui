import { afterEach, expect, it, mock, type Mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import modernHermes from "../fixtures/hermes-input/modern-100.json";
import { hermesLauncherArgv } from "../fixtures/hermes-installed-launcher.ts";
import * as runtimeCapabilities from "../runtime/capabilities.ts";
import * as herdr from "../herdr/client.ts";
import * as processStart from "../platform/process-start.ts";
import * as windowsProcesses from "../platform/windows-processes.ts";
import * as agentProcesses from "../agents/common/agent-processes.ts";
import * as omoModule from "../agents/omo/omo.ts";
import { forgetAbsentClaudePanes, observeClaude } from "../agents/claude/claude-generation.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { OPENCODE_LAST_SEEN_SOURCE } from "../../../packages/protocol/opencode-session.ts";
import { connectionData } from "./connections.ts";
import { serialLane } from "./pending.fake.ts";
import { createPendingDelivery } from "./pending.ts";
import { WithheldEnterError } from "./composer.ts";
import { GROK_QUEUED_MESSAGE, GROK_SEND_UNCONFIRMED_MESSAGE, grokQueuedBehindMessage, NO_AGENT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { grokScreen } from "./grok-screen.fake.ts";
import { holdingCore } from "./holding-core.fake.ts";

afterEach(() => mock.restore());

const COLLAPSED = "• WAITING\n• Queued follow-up inputs\n  ? 2 questions · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n  gpt-6.1 default · /workspace\n";
type Frame = { type: string; [key: string]: unknown };

function delivery(foreground: { pid: number; name: string; argv0?: string; argv?: string[] }, status: string, afterPaste?: string, agent = "codex", currentLifetime: () => string | undefined = () => "test") {
  const writes: string[] = [], frames: Frame[] = [], submitted: string[] = [], submissions: Record<string, unknown>[] = [];
  let screen = "› Ask Codex to do anything\n";
  const front = { now: foreground, next: [] as typeof foreground[] };
  const count = { reads: 0, atPaste: -1, atEnter: -1 };
  spyOn(herdr, "paneProcessInfo").mockImplementation(async () => {
    count.reads++;
    const shown = front.next.shift() ?? front.now;
    return { pane_id: "p", shell_pid: 41000, foreground_processes: [{ argv: [shown.name], ...shown }] } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>;
  });
  spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
  spyOn(herdr, "paneRead").mockImplementation(async () => {
    const text = screen;
    hooks.read?.();
    return { text } as Awaited<ReturnType<typeof herdr.paneRead>>;
  });
  const hooks: { paste?: (() => void) | undefined; keys?: () => void; read?: (() => void) | undefined; submitText?: () => void } = {};
  spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text) => { if (count.atPaste < 0) count.atPaste = count.reads; writes.push(text); hooks.paste?.(); if (afterPaste !== undefined) screen = afterPaste; });
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys) => { if (count.atEnter < 0) count.atEnter = count.reads; writes.push(keys.join(",")); hooks.keys?.(); });
  const owner = { data: connectionData({ deviceId: undefined, readOnly: false }), getBufferedAmount: () => 0, send: (value: string) => { frames.push(JSON.parse(value) as Frame); return 1; } };
  owner.data.attached.set("p", { keepSize: false });
  const pane = { pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent, agent_status: status, focused: false, revision: 0 };
  const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80 };
  const { serialize, current, settled } = serialLane();
  const pending = createPendingDelivery({
    options: { submitDelayMs: 0, currentLifetime }, clients: new Set([owner]), attachments: new Map(), sight: (() => ({ facts: () => facts, write: () => {} })), serialize,
    lastTyped: new Map(), submitText: async (_pane: string, text: string, ...rest: unknown[]) => { submitted.push(text); submissions.push(rest[4] as Record<string, unknown>); hooks.submitText?.(); }, authorizeSocket: () => {},
    clientSnapshot: async () => ({ panes: [{ ...pane }] }), omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 1000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  } as unknown as Parameters<typeof createPendingDelivery>[0]);
  const submit = (id: number, delivery: "immediate" | "queue" | "hold", text = "> backup.txt\nkeep it", extra: Record<string, unknown> = {}) => pending.pendingFrames.submit(owner as never,
    { type: "submit", id, pane_id: "p", text, payload: delivery === "immediate" ? "> backup.txt\rkeep it" : "unused", delivery, agent_only: true, ...extra } as never);
  const sendNow = (id: number, pendingId: string) => pending.pendingFrames["pending-action"](owner as never, { type: "pending-action", id, pane_id: "p", pending_id: pendingId, action: "steer" } as never);
  const result = (type: string, id: number) => frames.find((frame) => frame.type === type && frame.id === id);
  const setStatus = (next: string) => { pane.agent_status = next; pending.pending.status("p", next as never); pending.drainPending("p"); };
  return { writes, submitted, submissions, submit, sendNow, result, front, count, setStatus, hooks, pane, frames, screen: (text: string) => { screen = text; }, settled: current, drained: settled };
}

it("refuses malformed pending targets and targets on the wrong delivery path", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "idle");
  for (const [index, extra] of [{ agent_only: undefined }, { delivery: "immediate" }, { pending_target: {} }, { pending_target: "" },
    { expected_target: "immediate" }].entries()) {
    await d.submit(index, "hold", undefined, { pending_target: "target", ...extra });
    expect(d.result("submit-result", index)).toMatchObject({ ok: false, code: "invalid_delivery" });
  }
  expect(d.submitted).toEqual([]);
  expect(d.writes).toEqual([]);
});

it("refuses a target on any path that cannot check it at delivery", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "idle");
  for (const [index, extra] of [{ agent_only: undefined }, { delivery: "hold" }, { delivery: "queue" },
    { expected_target: {} }, { expected_target: "" }, { resend_id: "old-copy" }, { send_anyway: true }].entries()) {
    await d.submit(index, "immediate", undefined, { expected_target: "target", ...extra });
    expect(d.result("submit-result", index)).toMatchObject({ ok: false, code: "invalid_delivery" });
  }
  expect(d.submitted).toEqual([]);
  expect(d.writes).toEqual([]);
});

it("refuses Send it or Take it back on any path but an immediate send of the message itself", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "idle");
  for (const [index, [kind, extra]] of ([["immediate", { withheld: "now" }], ["queue", {}], ["hold", {}], ["immediate", { clear_draft: "old" }],
    ["immediate", { send_anyway: true }], ["immediate", { resend_id: "old-copy" }], ["immediate", { expected_target: "target" }], ["immediate", { typed: true }]] as const).entries()) {
    await d.submit(index, kind, undefined, { withheld: "send", ...extra });
    expect(d.result("submit-result", index)).toMatchObject({ ok: false, code: "invalid_delivery" });
  }
  expect(d.submitted).toEqual([]);
});

it("answers Send it and Take it back only for the message whose Enter was withheld, on its pane, once it went", async () => {
  // a Claude behind hc, so the arrival needs no local Claude record; submitText checks the paste's own Claude
  process.env["OVIS_HC_MACHINE"] = "test";
  try {
    const d = delivery({ pid: 41000, name: "2.1.302", argv0: "Claude", argv: ["Claude"] }, "idle", undefined, "claude");
    const identity = { agent: "claude", terminalId: "p", session: "s1" };
    await d.submit(1, "immediate", "hello", { payload: "hello", withheld: "send" });
    expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(d.submitted).toEqual([]);
    d.hooks.submitText = () => { throw new WithheldEnterError(identity as never, "hello "); };
    await d.submit(2, "immediate", "hello", { payload: "hello" });
    expect(d.result("submit-result", 2)).toMatchObject({ ok: false, code: "submit_partial" });
    delete d.hooks.submitText;
    await d.submit(3, "immediate", "another", { payload: "another", withheld: "send" });
    expect(d.result("submit-result", 3)).toMatchObject({ ok: false, code: "pending_target_changed" });
    await d.submit(4, "immediate", "hello", { payload: "hello", withheld: "take_back" });
    expect(d.result("submit-result", 4)).toMatchObject({ ok: true });
    expect(d.submissions.at(-1)?.["withheld"]).toEqual({ action: "take_back", identity, pasted: "hello " });
    await d.submit(5, "immediate", "hello", { payload: "hello", withheld: "send" });
    expect(d.result("submit-result", 5)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(d.submitted).toEqual(["hello", "hello"]);
  } finally {
    delete process.env["OVIS_HC_MACHINE"];
  }
});

it("never lets Pi take Send it or Take it back, which are for the Claude the paste went to", async () => {
  const d = delivery({ pid: 41001, name: "node", argv: ["node", "/usr/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"] }, "idle", undefined, "pi");
  for (const [id, action] of [[1, "send"], [2, "take_back"]] as const) {
    await d.submit(id, "immediate", "hello", { payload: "hello", withheld: action });
    expect(d.result("submit-result", id)).toMatchObject({ ok: false, code: "pending_target_changed" });
  }
  expect(d.writes).toEqual([]);
  expect(d.submitted).toEqual([]);
});

// #511: herdr can keep naming an agent that has exited; the pane's own shell in front is no agent for a message
// whose `> quote` lines a shell would run as redirects
it.each(["immediate", "queue", "hold"] as const)("refuses an agent-only %s send while herdr names Codex but the shell is in front", async (kind) => {
  const d = delivery({ pid: 41000, name: "bash" }, "idle");
  await d.submit(1, kind);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "agent_not_ready" });
  expect(d.writes).toEqual([]);
  expect(d.submitted).toEqual([]);
});

// #7389: Chat stays open after its agent exits, and herdr can go on naming the agent: no message is for its shell then,
// one that did not ask for an agent included
it.each([["immediate", "opencode"], ["immediate", "codex"], ["immediate", "cursor"], ["queue", "codex"], ["hold", "codex"]] as const)(
  "refuses an unflagged %s send while herdr names %s but the pane's shell is in front", async (kind, agent) => {
    for (const shell of [{ name: "bash" }, { name: "zsh", argv: ["-zsh"] }, { name: "fish", argv: ["/usr/bin/fish", "-l"] }]) {
      const d = delivery({ pid: 41000, ...shell }, "idle", undefined, agent);
      // what a run of this test on Windows asks for the processes below the shell
      spyOn(windowsProcesses, "windowsProcessTable").mockResolvedValue([{ pid: 41000, parent: 1, path: null, commandLine: shell.name }]);
      await d.submit(1, kind, "rm -r build", { agent_only: undefined, ...(kind === "immediate" ? { payload: "rm -r build" } : {}) });
      expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "agent_not_ready" });
      expect(d.writes).toEqual([]);
      expect(d.submitted).toEqual([]);
      mock.restore();
    }
  });

/** The moment after an agent ends: herdr names none any more, and the page, which has not heard of it, asks for none. */
const agentEnds = (d: ReturnType<typeof delivery>, front: { pid: number; name: string; argv?: string[] } = { pid: 41000, name: "bash" }) => {
  Object.assign(d.pane, { agent: null });
  d.front.now = front;
  // what a run of this test on Windows asks for the processes below the shell
  spyOn(windowsProcesses, "windowsProcessTable").mockResolvedValue([{ pid: front.pid, parent: 1, path: null, commandLine: front.name }]);
};

it.each([
  ["a message sent at once", "immediate", {}],
  ["a message to queue", "queue", {}],
  ["a message to hold", "hold", {}],
  ["Send anyway", "immediate", { send_anyway: true }],
  ["Clear it and send", "immediate", { clear_draft: "old words" }],
  ["a saved copy sent again", "immediate", { resend_id: "old-copy" }],
  ["a message to queue for the conversation the page shows", "queue", { agent_only: true, queue_agent: "codex", pending_target: "target" }],
  ["a task the SDK hands over", "immediate", { agent_only: true, expected_target: "target" }],
] as const)("types nothing of %s into the shell of an agent that ended a moment ago, which herdr names no more", async (_what, kind, extra) => {
  for (const shell of [{ pid: 41000, name: "bash" }, { pid: 41000, name: "zsh", argv: ["-zsh"] }, { pid: 41007, name: "fish", argv: ["/usr/bin/fish", "-l"] }]) {
    const d = delivery({ pid: 41001, name: "codex" }, "idle");
    agentEnds(d, shell);
    await d.submit(1, kind, "rm -r build", { agent_only: undefined, ...(kind === "immediate" ? { payload: "rm -r build" } : {}), ...extra });
    expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "agent_not_ready", message: NO_AGENT_MESSAGE });
    expect([...d.writes, ...d.submitted]).toEqual([]);
    mock.restore();
  }
});

it.each(["immediate", "queue", "hold"] as const)("says that no agent runs for a %s message to a Claude that ended, not that its conversation changed", async (kind) => {
  const d = delivery({ pid: 41001, name: "claude" }, "idle", undefined, "claude");
  observeClaude("p")(41001, "conversation");
  try {
    agentEnds(d);
    await d.submit(1, kind, "rm -r build", { agent_only: undefined, ...(kind === "immediate" ? { payload: "rm -r build" } : {}) });
    expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "agent_not_ready", message: NO_AGENT_MESSAGE });
    expect([...d.writes, ...d.submitted]).toEqual([]);
  } finally { forgetAbsentClaudePanes([]); }
});

it("still types the terminal's own line into a shell herdr names no agent for", async () => {
  const d = delivery({ pid: 41000, name: "bash" }, "idle");
  agentEnds(d);
  await d.submit(1, "immediate", "ls", { agent_only: undefined, typed: true, payload: "ls" });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
  expect(d.submitted).toEqual(["ls"]);
});

// an agent can end by running a shell in its own process: the same process is in front then, and it is a shell
it("holds a message whose agent became a shell in the same process, and types nothing at Send now", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "idle");
  // answered at once: a message admitted while this is still asked says that the session changed (requireProgram)
  spyOn(herdr, "agentGet").mockResolvedValue(d.pane);
  await d.submit(1, "hold", "rm -r build", { agent_only: undefined });
  d.front.now = { pid: 41001, name: "bash" };
  spyOn(windowsProcesses, "windowsProcessTable").mockResolvedValue([{ pid: 41001, parent: 1, path: null, commandLine: "bash" }]);
  await d.sendNow(2, held(d));
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: "agent_not_ready", message: NO_AGENT_MESSAGE });
  expect(d.writes).toEqual([]);
  expect(queueOf(d.frames)).toMatchObject([{ state: "held", text: "rm -r build" }]);
});

it.each([
  ["left to its shell, which herdr names no agent for", { pid: 41000, name: "bash" }, null, "pending_target_changed"],
  ["left to its shell, while herdr still names it", { pid: 41000, name: "bash" }, "codex", "pending_target_changed"],
  ["became a shell in the same process", { pid: 41001, name: "bash" }, "codex", "agent_not_ready"],
])("holds a queued message when its turn comes and its agent has %s, and never types it by itself after", async (_what, front, named, code) => {
  const d = delivery({ pid: 41001, name: "codex" }, "working");
  spyOn(herdr, "agentGet").mockResolvedValue(d.pane);
  spyOn(windowsProcesses, "windowsProcessTable").mockResolvedValue([{ pid: front.pid, parent: 1, path: null, commandLine: "bash" }]);
  await d.submit(1, "queue", "rm -r build", { agent_only: undefined });
  Object.assign(d.pane, { agent: named });
  d.front.now = front;
  d.setStatus("idle");
  await d.drained();
  expect(queueOf(d.frames)).toMatchObject([{ state: "held", text: "rm -r build", error: { code } }]);
  // another agent of the same kind starts there
  Object.assign(d.pane, { agent: "codex" });
  d.front.now = { pid: 41009, name: "codex" };
  d.setStatus("working");
  d.setStatus("idle");
  await d.drained();
  expect(queueOf(d.frames)).toMatchObject([{ state: "held" }]);
  expect(d.writes).toEqual([]);
});

it.each(["codex", "gemini"])("presses no Enter once %s became a shell in the same process behind its paste, and never says nothing was typed", async (agent) => {
  const d = delivery({ pid: 41001, name: agent }, "idle", undefined, agent);
  spyOn(herdr, "agentGet").mockResolvedValue(d.pane);
  spyOn(windowsProcesses, "windowsProcessTable").mockResolvedValue([{ pid: 41001, parent: 1, path: null, commandLine: "bash" }]);
  await d.submit(1, "hold", "rm -r build", { agent_only: undefined });
  d.hooks.paste = () => { d.front.now = { pid: 41001, name: "bash" }; };
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~rm -r build\u001b[201~"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: "submit_changed" });
});

it.each([
  ["an agent whose program has another name", { name: "cursor-agent" }, "cursor"],
  ["an agent a script started", { name: "bash", argv: ["bash", "/usr/local/bin/opencode-wrapper"] }, "gemini"],
  ["an agent behind ssh", { name: "ssh", argv: ["ssh", "box"] }, "gemini"],
  ["an agent in tmux", { name: "tmux", argv: ["tmux", "attach"] }, "gemini"],
])("still sends a held message to %s, which is no shell (control)", async (_what, front, agent) => {
  const d = delivery({ pid: 41001, ...front }, "idle", undefined, agent);
  await d.submit(1, "hold", "hello", { agent_only: undefined });
  await d.sendNow(2, held(d));
  expect(d.result("pending-result", 2)).toMatchObject({ ok: true });
  expect(d.writes).toEqual(["\u001b[200~hello\u001b[201~", "Enter"]);
});

it("behaves as before where the pane's processes cannot be read (control)", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "idle");
  spyOn(herdr, "paneProcessInfo").mockResolvedValue(undefined);
  await d.submit(1, "immediate", "hello", { agent_only: undefined, payload: "hello" });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
  expect(d.submitted).toEqual(["hello"]);
});

it.each([
  ["an agent whose program has another name", "cursor", { name: "cursor-agent" }],
  ["an agent a script started", "opencode", { name: "bash", argv: ["bash", "/usr/local/bin/opencode-wrapper"] }],
  ["an agent behind ssh", "opencode", { name: "ssh", argv: ["ssh", "box"] }],
])("sends an unflagged message to %s, which is no shell (control)", async (_what, agent, front) => {
  const d = delivery({ pid: 41001, ...front }, "idle", undefined, agent);
  await d.submit(1, "immediate", "hello", { agent_only: undefined, payload: "hello" });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
  expect(d.submitted).toEqual(["hello"]);
});

// Windows names only the pane's shell in front, whatever runs below it: the shell with nothing below it has no agent
it.each([[true, "opencode.exe"], [false, "conhost.exe"]] as const)("tells an agent below the pane's shell on Windows (%s) from a shell left alone", async (runs, below) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  spyOn(windowsProcesses, "windowsProcessTable").mockResolvedValue([
    { pid: 41000, parent: 1, path: "C:\\Windows\\pwsh.exe", commandLine: "pwsh.exe" },
    { pid: 41002, parent: 41000, path: `C:\\tools\\${below}`, commandLine: below },
  ]);
  try {
    const d = delivery({ pid: 41000, name: "pwsh.exe" }, "idle", undefined, "opencode");
    await d.submit(1, "immediate", "hello", { agent_only: undefined, payload: "hello" });
    expect(d.result("submit-result", 1)).toMatchObject(runs ? { ok: true } : { ok: false, code: "agent_not_ready" });
    expect(d.submitted).toEqual(runs ? ["hello"] : []);
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

it("still types the terminal's own line into the shell of a pane herdr names an agent for", async () => {
  const d = delivery({ pid: 41000, name: "bash" }, "idle", undefined, "opencode");
  await d.submit(1, "immediate", "ls", { agent_only: undefined, typed: true, payload: "ls" });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
  expect(d.submitted).toEqual(["ls"]);
});

it("holds back the Enter of an agent-only Send now when Codex's question queue collapses during its paste", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "idle", COLLAPSED);
  await d.submit(1, "hold");
  const held = d.result("submit-result", 1) as unknown as { pending: { id: string } };
  await d.sendNow(2, held.pending.id);
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false });
});

it("sends an agent-only Send now to Codex in front, paste and Enter (control)", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "idle");
  await d.submit(1, "hold");
  const held = d.result("submit-result", 1) as unknown as { pending: { id: string } };
  await d.sendNow(2, held.pending.id);
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: true });
});

function grokStandIn(d: ReturnType<typeof delivery>, options: { queued?: string[]; output?: string[]; minimal?: boolean; onQueued?: (state: StandInGrok) => void } = {}) {
  const state: StandInGrok = { output: options.output ?? ["word1 word2 word3"], card: false, prompt: "", queue: [...options.queued ?? []], sent: [] };
  const working = () => options.minimal === true || d.pane.agent_status === "working";
  let queuedOnce = false;
  const draw = () => d.screen(grokScreen({ ...state, status: working() ? "working" : d.pane.agent_status, minimal: options.minimal === true }));
  d.hooks.paste = () => { state.prompt = "> backup.txt\nkeep it"; draw(); };
  d.hooks.keys = () => {
    if (state.card) { state.card = false; state.sent.push("<card answered>"); }
    else if (state.prompt !== "") {
      if (working()) state.queue.push(state.prompt);
      else state.sent.push(state.prompt);
      state.prompt = "";
      if (!queuedOnce) { queuedOnce = true; options.onQueued?.(state); }
    } else {
      const top = state.queue.shift();
      if (top !== undefined) state.sent.push(top);
    }
    draw();
  };
  draw();
  return state;
}
type StandInGrok = { output: string[]; card: boolean; prompt: string; queue: string[]; sent: string[] };

const held = (d: ReturnType<typeof delivery>) => (d.result("submit-result", 1) as unknown as { pending: { id: string } }).pending.id;

const nativePaste = "\u001b[200~follow up\u001b[201~";
const line = "─".repeat(80);
const copilotPrompt = (text: string) =>
  [line, "❯ " + text, line, " ○ Working ctrl+c interrupt" + (text ? " · ctrl+enter enqueue" : "") + "     gpt-4o"].join("\n");

it.each(["working", "idle"] as const)("queues a Copilot follow-up when its composer shows work but herdr says %s", async status => {
  const d = delivery({ pid: 41001, name: "copilot" }, status, copilotPrompt("follow up"), "copilot");
  d.screen(copilotPrompt(""));
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(d.writes).toEqual([nativePaste, "ctrl+q"]);
});

// the frame Copilot 1.0.109 draws where it knows the terminal's background colour
const copilotFrame = (text: string, footer = `◉ Working · 5.3 KiB ctrl+c interrupt${text ? " · ctrl+enter enqueue" : ""}`) =>
  [`╻${"▄".repeat(79)}`, `┃ ${text}`.trimEnd(), `╹${"▀".repeat(79)}`, ` ${footer}     gpt-4o`].join("\n");

it.each(["working", "idle"] as const)("queues a follow-up in Copilot's other frame, whatever herdr says (%s)", async status => {
  const d = delivery({ pid: 41001, name: "copilot" }, status, copilotFrame("follow up"), "copilot");
  d.screen(copilotFrame(""));
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
  expect(d.writes).toEqual([nativePaste, "ctrl+q"]);
});

it.each(["Shell · Manual Approval · ◉ Working · 25 B ctrl+c interrupt", "◉ Working · 25 B ctrl+c interrupt"])("types nothing into Copilot's box while it takes a shell command (%s)", async footer => {
  const d = delivery({ pid: 41001, name: "copilot" }, "working", copilotFrame("follow up"), "copilot");
  d.screen(copilotFrame("Execute shell command", footer));
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(d.writes).toEqual([]);
});

it("sends no queue key once Copilot's box turned to a shell command after the paste", async () => {
  const d = delivery({ pid: 41001, name: "copilot" }, "working", copilotFrame("follow up", "Shell · Manual Approval · ◉ Working · 25 B ctrl+c interrupt · ctrl+enter enqueue"), "copilot");
  d.screen(copilotFrame(""));
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(d.writes).toEqual([nativePaste]);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

it("queues inside Copilot on herdr-core right after the last check, not when hc lets go of a named key", async () => {
  const d = delivery({ pid: 41001, name: "copilot" }, "working", undefined, "copilot");
  d.screen(copilotPrompt(""));
  using core = holdingCore("copilot", { pasted: () => d.screen(copilotPrompt("follow up")) });
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
  expect(core.input).toEqual(['"\\u001b[113;5u" on the paste']);
});

it("sends Copilot no queue key once another client typed into its box, while the key's attach opens on herdr-core", async () => {
  const d = delivery({ pid: 41001, name: "copilot" }, "working", undefined, "copilot");
  d.screen(copilotPrompt(""));
  using core = holdingCore("copilot", { pasted: () => d.screen(copilotPrompt("follow up")), painted: () => d.screen(copilotPrompt("follow up, no")) });
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(core.input).toEqual([]);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

/** The reads that look at the box before a queue key are the ones with a limit; `look` answers them, and says how long it took. */
function boxLooks(look: (limit: number, shown: Awaited<ReturnType<typeof herdr.paneRead>>) => { took: number; answer: Awaited<ReturnType<typeof herdr.paneRead>> | null }) {
  const answers = (herdr.paneRead as unknown as Mock<typeof herdr.paneRead>).getMockImplementation()!;
  const clock = performance.now.bind(performance);
  const looks = { count: 0, ms: 0 };
  spyOn(performance, "now").mockImplementation(() => clock() + looks.ms);
  spyOn(herdr, "paneRead").mockImplementation(async (options) => {
    const shown = await answers(options);
    if (options.timeoutMs === undefined) return shown;
    const { took, answer } = look(options.timeoutMs, shown);
    looks.count++;
    looks.ms += took;
    if (answer === null) throw new herdr.HerdrError("timeout", "herdr pane.read timed out");
    return answer;
  });
  return looks;
}

it("gives up on Copilot's box after two seconds when its reads stop answering, and lets go of the pane", async () => {
  const d = delivery({ pid: 41001, name: "copilot" }, "working", undefined, "copilot");
  d.screen(copilotPrompt(""));
  let silent = false;
  using core = holdingCore("copilot", { pasted: () => d.screen(copilotPrompt("follow up")), painted: () => { silent = true; } });
  // a read nobody answers ends at its own limit, and never without one
  const looks = boxLooks((limit, shown) => silent ? { took: limit, answer: null } : { took: 0, answer: shown });
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(looks.ms).toBeGreaterThan(1_000);
  expect(looks.ms).toBeLessThanOrEqual(2_000);
  expect(core.input).toEqual([]);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pasted_not_sent" });
  await herdr.paneSendKeys("p", ["F2"]);
  expect(core.input).toHaveLength(1);
});

it("has two seconds for all looks at Copilot's box before one queue key, not for each", async () => {
  const d = delivery({ pid: 41001, name: "copilot" }, "working", undefined, "copilot");
  d.screen(copilotPrompt(""));
  using core = holdingCore("copilot", { pasted: () => d.screen(copilotPrompt("follow up")) });
  const looks = boxLooks((_, shown) => ({ took: 900, answer: shown }));
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(looks.count).toBeGreaterThan(1);
  expect(core.input).toEqual([]);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

it("waits for Copilot to draw the paste without typing it twice", async () => {
  const d = delivery({ pid: 41001, name: "copilot" }, "idle", undefined, "copilot");
  d.screen(copilotPrompt(""));
  d.hooks.paste = () => {
    d.hooks.read = () => {
      d.hooks.read = undefined;
      d.screen(copilotPrompt("follow up"));
    };
  };
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(d.writes).toEqual([nativePaste, "ctrl+q"]);
});

it("sends no shortcut when Copilot did not show taking the paste", async () => {
  const d = delivery({ pid: 41001, name: "copilot" }, "idle", undefined, "copilot");
  d.screen(copilotPrompt(""));
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(d.writes).toEqual([nativePaste]);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

it.each(["interactive", "plain"])("uses plain Enter when Copilot is idle (%s prompt)", async mode => {
  const d = delivery({ pid: 41001, name: "copilot" }, "idle", undefined, "copilot");
  d.screen(mode === "plain" ? "fixture ready" : readFileSync(join(import.meta.dir, "../fixtures/copilot-1.0.109-composer.txt"), "utf8"));
  await d.submit(1, "queue", "follow up", { queue_agent: "copilot" });
  expect(d.writes).toEqual([nativePaste, "Enter"]);
});

it("uses Tab for the current Gemini prompt and waits on an autocomplete", async () => {
  const d = delivery({ pid: 41001, name: "gemini" }, "working", undefined, "gemini");
  d.screen(" ⠙ Thinking... (esc to cancel, 1s)\n Shift+Tab to accept edits\n >   Type your message or @path/to/file\n workspace (/directory)   sandbox  /model\n /tmp   no sandbox  gemini-2.5-flash");
  await d.submit(1, "queue", "follow up", { queue_agent: "gemini" });
  expect(d.writes).toEqual([nativePaste, "Tab"]);
  await d.submit(2, "queue", "look at @file", { queue_agent: "gemini" });
  expect(d.result("submit-result", 2)).toMatchObject({ ok: true, pending: { state: "queued" } });
  expect(d.writes).toEqual([nativePaste, "Tab"]);
});

it("withholds a queue shortcut if work starts after pasting into an unrecognized idle editor", async () => {
  const d = delivery({ pid: 41001, name: "gemini" }, "idle", undefined, "gemini");
  d.screen("Unrecognized interface");
  d.hooks.paste = () => { d.pane.agent_status = "working"; };
  await d.submit(1, "queue", "follow up", { queue_agent: "gemini" });
  expect(d.writes).toEqual([nativePaste]);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

it.each([
  ["working", "type to steer this turn · Tab queues it for after", "Tab"],
  ["idle", "type to steer this turn · Tab queues it for after", "Tab"],
  ["working", "type to redirect this turn · Tab queues it for after", "Tab"],
  ["working", "type to queue a message for after this turn", "Enter"],
  ["working", "type to redirect this turn", null],
  ["idle", "type to redirect this turn", null],
] as const)("uses Hermes's queue only when the live empty editor names it (%s, %s)", async (status, hint, key) => {
  const d = delivery({ pid: 41001, name: "hermes" }, status, undefined, "hermes");
  const screen = modernHermes.busy.join("\n").replace("type to steer this turn · Tab queues it for after", hint);
  expect(screen).toContain(hint);
  spyOn(herdr, "paneScrollInfo").mockResolvedValue(null);
  spyOn(herdr, "paneRead").mockImplementation(async ({ format }) =>
    ({ text: format === "ansi" ? screen : stripVTControlCharacters(screen) }) as Awaited<ReturnType<typeof herdr.paneRead>>);
  await d.submit(1, "queue", "follow up", { queue_agent: "hermes" });
  expect(d.writes).toEqual(key ? [nativePaste, key] : []);
  if (!key) expect(d.result("submit-result", 1)).toMatchObject({ ok: true, pending: { state: "queued" } });
});

it.each([
  { argv: hermesLauncherArgv, accepted: true },
  { argv: ["python3", "-I", "-c", "print('unrelated process')"], accepted: false },
])("checks the installed Hermes launcher before an agent-only Chat send ($accepted)", async ({ argv, accepted }) => {
  const d = delivery({ pid: 41001, name: "hermes", argv: [...argv] }, "idle", undefined, "hermes");
  const paint = modernHermes.idle.join("\n");
  const visible = stripVTControlCharacters(paint);
  spyOn(herdr, "paneScrollInfo").mockResolvedValue(null);
  spyOn(herdr, "paneRead").mockImplementation(async ({ source, format }) => ({
    text: source === "detection" ? `older scrollback\n${visible}` : format === "ansi" ? paint : visible,
  }) as Awaited<ReturnType<typeof herdr.paneRead>>);
  await d.submit(1, "immediate", "hello Hermes", { payload: "hello Hermes" });
  if (accepted) {
    expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
    expect(d.submitted).toEqual(["hello Hermes"]);
  } else {
    expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "agent_not_ready" });
    expect(d.submitted).toEqual([]);
    expect(d.writes).toEqual([]);
  }
});

function openCodeDelivery(currentLifetime?: () => string | undefined) {
  const d = delivery({ pid: 41001, name: "opencode", argv: ["opencode", "--standalone"] }, "working", undefined, "opencode", currentLifetime);
  const show = (value: string | null, source = "herdr:opencode") =>
    Object.assign(d.pane, { agent_session: value ? { agent: "opencode", kind: "id", source, value } : null });
  const target = sessionBinding(show("ses_A"), "test")!;
  const screen = readFileSync(join(import.meta.dir, "../fixtures/opencode-session-2.2.2.txt"), "utf8");
  d.screen(screen);
  spyOn(herdr, "agentGet").mockImplementation(async () => ({ ...d.pane }));
  spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...d.pane }));
  return { ...d, show, target, idle: () => { d.screen(screen.replace("esc interrupt", "")); d.setStatus("idle"); } };
}

it.each(["current", "last seen", "missing", "changed", "no target"])("only queues inside OpenCode for the selected session (%s)", async scenario => {
  const d = openCodeDelivery();
  if (scenario === "last seen") d.show("ses_A", OPENCODE_LAST_SEEN_SOURCE);
  if (scenario === "missing") d.show(null);
  if (scenario === "changed") d.show("ses_B");
  await d.submit(1, "queue", "follow up", { queue_agent: "opencode", pending_target: scenario === "no target" ? undefined : d.target });
  expect(d.writes).toEqual(scenario === "current" ? [nativePaste, "ctrl+x,Enter"] : []);
  if (scenario !== "current") expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
});

const openCodeBox = (text: string) => readFileSync(join(import.meta.dir, "../fixtures/opencode-session-2.2.2.txt"), "utf8")
  .replace("  ┃\n  ┃\n  ┃\n  ┃  Build", `  ┃\n  ┃  ${text}\n  ┃\n  ┃  Build`);

it("queues inside OpenCode on herdr-core with both keys in one write, right after the last check", async () => {
  const d = openCodeDelivery();
  using core = holdingCore("opencode", { pasted: () => d.screen(openCodeBox("follow up")) });
  await d.submit(1, "queue", "follow up", { queue_agent: "opencode", pending_target: d.target });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
  expect(core.input).toEqual(['"\\u001b[120;5u\\r" on the paste']);
});

it("sends OpenCode no queue key once another client typed into its box, while the key's attach opens on herdr-core", async () => {
  const d = openCodeDelivery();
  using core = holdingCore("opencode", { pasted: () => d.screen(openCodeBox("follow up")), painted: () => d.screen(openCodeBox("follow up, no")) });
  await d.submit(1, "queue", "follow up", { queue_agent: "opencode", pending_target: d.target });
  expect(core.input).toEqual([]);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false });
});

it.each(["working", "idle"])("retains the entire queued OpenCode follow-up over a draft when the host sees %s", async status => {
  const d = openCodeDelivery();
  const draft = openCodeBox("leftover draft");
  expect(draft).toContain("leftover draft");
  // A working frame still in the browser can request the native queue after
  // the host has seen the turn finish. In either case the draft stays intact.
  if (status === "idle") d.idle();
  d.screen(status === "idle" ? draft.replace("esc interrupt", "") : draft);
  await d.submit(1, "queue", "follow up", { queue_agent: "opencode", pending_target: d.target });
  expect(d.writes).toEqual([]);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true, pending: { state: "queued" } });
  d.screen(draft.replace("esc interrupt", ""));
  d.setStatus("idle");
  await d.settled();
  expect(d.writes).toEqual([]);
  expect(queueOf(d.frames)).toMatchObject([{ text: "follow up", state: "held", error: { code: "input_draft" } }]);
  d.screen(openCodeBox("").replace("esc interrupt", ""));
  d.setStatus("idle");
  await d.settled();
  expect(d.writes).toEqual([]);
  expect(queueOf(d.frames)).toMatchObject([{ text: "follow up", state: "held" }]);
});

it("logs which check refused a Chat send, and never its text", async () => {
  const d = openCodeDelivery();
  d.show("ses_B");
  const info = spyOn(console, "info").mockImplementation(() => {});
  try {
    await d.submit(1, "queue", "follow up private words", { queue_agent: "opencode", pending_target: d.target });
    expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(d.result("submit-result", 1)).not.toHaveProperty("check");
    const lines = info.mock.calls.map((call) => String(call[0]));
    const refused = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line["event"] === "submit.refused");
    expect(refused).toEqual([{ time: expect.any(String), event: "submit.refused", code: "pending_target_changed", check: expect.stringMatching(/^[a-z][a-z-]+$/), agent: "opencode", delivery: "queue" }]);
    expect(refused[0]!["check"]).not.toBe("untagged");
    expect(lines.join("\n")).not.toContain("private words");
  } finally { info.mockRestore(); }
});

it("does not wait for the legacy OpenCode target lookup in other agents", async () => {
  const d = delivery({ pid: 41001, name: "gjc" }, "working", undefined, "gjc");
  const lookup = Promise.withResolvers<Awaited<ReturnType<typeof herdr.agentGet>>>();
  const asks = spyOn(herdr, "agentGet").mockReturnValue(lookup.promise);
  const pane = spyOn(herdr, "paneGet").mockResolvedValue(d.pane);
  try {
    await d.submit(1, "queue", "follow up", { agent_only: undefined });
    expect(d.result("submit-result", 1)).toMatchObject({ ok: true, pending: { state: "queued" } });
    expect(asks).toHaveBeenCalledTimes(1);
    expect(pane).not.toHaveBeenCalled();
  } finally { lookup.resolve(d.pane); }
});

it.each(["current", "last seen", "missing", "changed", "changed during admission"])("binds an older pane queue to OpenCode at arrival (%s)", async scenario => {
  const d = openCodeDelivery();
  if (scenario === "last seen") d.show("ses_A", OPENCODE_LAST_SEEN_SOURCE);
  if (scenario === "missing") d.show(null);
  const submitted = d.submit(1, "queue", "follow up", { agent_only: undefined });
  if (scenario === "changed during admission") d.show("ses_B");
  await submitted;
  if (scenario === "current" || scenario === "changed") {
    expect(d.result("submit-result", 1)).toMatchObject({ ok: true, pending: { state: "queued", pending_target: d.target } });
  } else {
    expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(d.writes).toEqual([]);
    return;
  }
  if (scenario === "changed") d.show("ses_B");
  d.idle();
  await d.settled();
  expect(d.writes).toEqual(scenario === "current" ? [nativePaste, "Enter"] : []);
});

it("refuses a legacy OpenCode queue when another agent takes over the same pane during admission", async () => {
  const d = delivery({ pid: 41001, name: "gjc" }, "working", undefined, "gjc");
  spyOn(herdr, "agentGet").mockResolvedValue({
    ...d.pane, agent: "opencode", agent_session: { agent: "opencode", kind: "id", source: "herdr:opencode", value: "ses_A" },
  });
  await d.submit(1, "queue", "for OpenCode", { agent_only: undefined });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
  expect(d.writes).toEqual([]);
});

it("holds an older queue if the arrival read identifies OpenCode after admission to another agent", async () => {
  const d = delivery({ pid: 41001, name: "gjc" }, "working", undefined, "gjc");
  const lookup = Promise.withResolvers<Awaited<ReturnType<typeof herdr.agentGet>>>();
  spyOn(herdr, "agentGet").mockReturnValue(lookup.promise);
  await d.submit(1, "queue", "for OpenCode", { agent_only: undefined });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true, pending: { state: "queued" } });
  lookup.resolve({ ...d.pane, agent: "opencode" });
  d.setStatus("idle");
  await d.settled();
  expect(d.writes).toEqual([]);
  expect(queueOf(d.frames)).toMatchObject([{ state: "held", error: { code: "pending_target_changed" } }]);
});

it("refuses a legacy OpenCode queue when the runtime identity is absent or changes", async () => {
  let lifetime: string | undefined;
  const d = openCodeDelivery(() => lifetime);
  await d.submit(1, "queue", "unproven");
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
  lifetime = "original";
  const submitted = d.submit(2, "queue", "changed");
  lifetime = "replacement";
  await submitted;
  expect(d.result("submit-result", 2)).toMatchObject({ ok: false, code: "pending_target_changed" });
  expect(d.writes).toEqual([]);
});

it("accepts a bound OpenCode skill without forcing agent-only paste", async () => {
  const d = openCodeDelivery();
  await d.submit(1, "hold", "@effect apply it", { agent_only: undefined, pending_target: d.target });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true, pending: { state: "held", pending_target: d.target } });
  expect(queueOf(d.frames)[0]).not.toHaveProperty("agent_only");
});

it.each(["current", "last seen", "missing", "changed"])("rechecks the OpenCode conversation when Ovis drains a follow-up (%s)", async scenario => {
  const d = openCodeDelivery();
  d.screen("Unrecognized interface");
  await d.submit(1, "queue", "follow up", { queue_agent: "opencode", pending_target: d.target });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true, pending: { state: "queued", pending_target: d.target } });
  expect(d.writes).toEqual([]);
  if (scenario === "last seen") d.show("ses_A", OPENCODE_LAST_SEEN_SOURCE);
  if (scenario === "missing") d.show(null);
  if (scenario === "changed") d.show("ses_B");
  d.idle();
  await d.settled();
  expect(d.writes).toEqual(scenario === "current" ? [nativePaste, "Enter"] : []);
  if (scenario !== "current") expect(queueOf(d.frames)).toMatchObject([{ state: "held", error: { code: "pending_target_changed" } }]);
});

it.each(["before paste", "before Enter"])("checks OpenCode after the foreground read at the transport (%s)", async phase => {
  const d = openCodeDelivery();
  await d.submit(1, "hold", "follow up", { pending_target: d.target });
  const write = async (value: string, guard?: () => boolean, confirm?: () => Promise<boolean>) => {
    spyOn(processStart, "processStartedAtAsync").mockImplementation(async () => { d.show("ses_B"); return 1000; });
    if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "write cancelled");
    d.writes.push(value);
  };
  if (phase === "before paste") spyOn(herdr, "paneSendText").mockImplementation((_pane, text, _socket, guard, confirm) => write(text, guard, confirm));
  else spyOn(herdr, "paneSendKeys").mockImplementation((_pane, keys, _socket, guard, confirm) => write(keys.join(","), guard, confirm));
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(phase === "before paste" ? [] : [nativePaste]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: phase === "before paste" ? "pending_target_changed" : "pasted_not_sent" });
});

it("refuses a saved copy for an unverified OpenCode session and checks again before Enter", async () => {
  const d = openCodeDelivery();
  d.idle();
  await d.submit(1, "immediate", undefined, { resend_id: "old-copy" });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
  d.hooks.paste = () => d.show(null);
  await d.submit(2, "immediate", undefined, { resend_id: "bound-copy", pending_target: d.target });
  expect(d.submitted).toEqual([]);
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~"]);
  expect(d.result("submit-result", 2)).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

it.each(["copilot", "hermes", "gemini", "grok"])("keeps an unrecognized working %s screen in the Ovis queue", async agent => {
  const d = delivery({ pid: 41001, name: agent }, "working", undefined, agent);
  d.screen("Unrecognized interface");
  spyOn(herdr, "paneScrollInfo").mockResolvedValue(null);
  await d.submit(1, "queue", "follow up", { queue_agent: agent });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true, pending: { state: "queued" } });
  expect(d.writes).toEqual([]);
});

it.each(["grok", "gemini"])("leaves a %s draft alone during native delivery and at the next turn", async agent => {
  const d = delivery({ pid: 41001, name: agent }, "working", undefined, agent);
  const box = (status: string) => agent === "grok" ? grokScreen({ status, output: [], queue: [], prompt: "draft" })
    : ` ${status}\n Shift+Tab to accept edits\n > draft\n workspace (/directory)   sandbox  /model\n /tmp   no sandbox  gemini-2.5-flash`;
  d.screen(box("working"));
  await d.submit(1, "queue", "follow up", { queue_agent: agent });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true, pending: { state: "queued" } });
  d.screen(box("idle"));
  d.setStatus("idle");
  await d.settled();
  expect(d.writes).toEqual([]);
  expect(queueOf(d.frames)).toMatchObject([{ state: "held", error: { code: "input_draft" } }]);
});

it("queues a follow-up inside working Grok without pressing Send now", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  const grok = grokStandIn(d);
  await d.submit(1, "queue", undefined, { queue_agent: "grok" });
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true, typed_now: true });
  expect(grok.queue).toEqual(["> backup.txt\nkeep it"]);
  expect(grok.sent).toEqual([]);
});

it("rejects native queue requests for another agent, arbitrary keys and manual holds", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  for (const [i, extra] of [{ queue_agent: "ctrl+c" }, { queue_agent: "grok", agent_only: undefined },
    { queue_agent: "grok", delivery: "hold" }, { queue_agent: "claude" }].entries()) {
    await d.submit(i, "queue", "follow up", extra);
    expect(d.result("submit-result", i)).toMatchObject({ ok: false, code: "invalid_delivery" });
  }
  await d.submit(10, "queue", "follow up", { queue_agent: "pi" });
  expect(d.result("submit-result", 10)).toMatchObject({ ok: false, code: "pending_target_changed" });
  expect(d.writes).toEqual([]);
});

it("sends a working Grok's Send now with the Enter that queues it and the Enter that sends that queue", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  const grok = grokStandIn(d);
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter", "Enter"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: true });
  expect(grok.sent).toEqual(["> backup.txt\nkeep it"]);
});

it("presses nothing into Grok's approval card at Send now, the card in place of its prompt", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  const grok = grokStandIn(d, { onQueued: (state) => { state.card = true; } });
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(grok.sent).toEqual([]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: "submit_changed" });
});

it("presses nothing at Send now and leaves it unconfirmed when no queued row is drawn while herdr reports Grok working", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  const grok = grokStandIn(d, { output: ["#1 > backup.txt (+1 line)"], onQueued: (state) => { state.sent.push(state.queue.pop()!); } });
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(grok.sent).toEqual(["> backup.txt\nkeep it"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: "submit_changed" });
});

it("presses nothing at Send now to a minimal-mode Grok, read as done while it works, and says the message is queued", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "done", undefined, "grok");
  const grok = grokStandIn(d, { minimal: true });
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(grok.queue).toEqual(["> backup.txt\nkeep it"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: "submit_changed", message: GROK_QUEUED_MESSAGE });
});

it("presses nothing at Send now while Grok's prompt holds text typed in the terminal", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  const grok = grokStandIn(d, { onQueued: (state) => { state.prompt = "half-typed note to grok"; } });
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(grok.sent).toEqual([]);
  expect(grok.prompt).toBe("half-typed note to grok");
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: "submit_changed" });
});

it("presses nothing at Send now into Grok's approval card drawn right after the read the Enter was decided on", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  const card = readFileSync(join(import.meta.dir, "../../web/src/lib/fixtures-input-rows/grok-1.0.77/permission-119.txt"), "utf8");
  let reads = 0;
  const grok = grokStandIn(d, { onQueued: () => { d.hooks.read = () => { if (++reads < 2) return; d.hooks.read = undefined; d.screen(card); }; } });
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(grok.queue).toEqual(["> backup.txt\nkeep it"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: "submit_changed", message: GROK_SEND_UNCONFIRMED_MESSAGE });
});

it("sends Send now with one more Enter when another client started Grok's turn after the read before its Enter", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "idle", undefined, "grok");
  const grok = grokStandIn(d);
  const keys = d.hooks.keys!;
  d.hooks.keys = () => { d.pane.agent_status = "working"; d.hooks.keys = keys; keys(); };
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter", "Enter"]);
  expect(grok.sent).toEqual(["> backup.txt\nkeep it"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: true });
});

it("reports a working Grok's Send now as unconfirmed when the read after its queue Enter fails", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  d.hooks.keys = () => { d.pane.agent_status = "blocked"; };
  await d.submit(1, "hold");
  const held = d.result("submit-result", 1) as unknown as { pending: { id: string } };
  await d.sendNow(2, held.pending.id);
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: "submit_changed" });
  expect(JSON.stringify(d.result("pending-result", 2))).not.toContain("input line");
});

it("leaves a working Grok's Send now queued behind the rows the user queued before it, and says so", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  const grok = grokStandIn(d, { queued: ["row A", "row B"] });
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(grok.sent).toEqual([]);
  expect(grok.queue).toEqual(["row A", "row B", "> backup.txt\nkeep it"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code: "submit_changed", message: grokQueuedBehindMessage(2) });
});

it("types nothing for a second Send now of a row a working Grok kept in its queue", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  const grok = grokStandIn(d, { queued: ["row A"] });
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  await d.sendNow(3, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(grok.queue).toEqual(["row A", "> backup.txt\nkeep it"]);
  expect(d.result("pending-result", 3)).toMatchObject({ ok: false, code: "pending_uncertain" });
});

it("types nothing for a second Send now of a saved copy a working Grok kept in its queue", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "working", undefined, "grok");
  d.hooks.submitText = () => { throw new herdr.HerdrError("submit_changed", grokQueuedBehindMessage(1)); };
  await d.submit(1, "immediate", undefined, { resend_id: "copy-1", resend_generation: 0 });
  await d.submit(2, "immediate", undefined, { resend_id: "copy-1", resend_generation: 0 });
  expect(d.submitted).toHaveLength(1);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "submit_changed", message: grokQueuedBehindMessage(1) });
  expect(d.result("submit-result", 2)).toMatchObject({ ok: false, code: "pending_uncertain" });
});

it("sends an idle Grok's Send now with one Enter", async () => {
  const d = delivery({ pid: 41001, name: "grok" }, "idle", undefined, "grok");
  const grok = grokStandIn(d);
  await d.submit(1, "hold");
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~", "Enter"]);
  expect(grok.sent).toEqual(["> backup.txt\nkeep it"]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: true });
});

it.each(["immediate", "queue", "hold"] as const)("refuses an agent-only %s send while herdr names Codex but a shell started since is in front", async (kind) => {
  const d = delivery({ pid: 41001, name: "bash" }, "idle");
  await d.submit(1, kind);
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "agent_not_ready" });
  expect(d.writes).toEqual([]);
  expect(d.submitted).toEqual([]);
});

it("refuses Send now of an agent-only message once the Codex it was held for exec'd a shell at the same PID", async () => {
  const d = delivery({ pid: 41000, name: "codex" }, "idle");
  await d.submit(1, "hold");
  const held = d.result("submit-result", 1) as unknown as { pending: { id: string } };
  d.front.now = { pid: 41000, name: "bash" };
  await d.sendNow(2, held.pending.id);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false });
  expect(d.writes).toEqual([]);
});

it("judges the process by the last read: a shell that replaced Codex between two reads is no agent", async () => {
  const d = delivery({ pid: 41000, name: "bash" }, "idle");
  d.front.next = [{ pid: 41000, name: "codex" }];
  await d.submit(1, "hold");
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "agent_not_ready" });
  expect(d.writes).toEqual([]);
});

// the pane's shell itself is no proof on Windows, which has no foreground process group: comments are refused there
it("refuses an agent-only message on Windows, even with Codex running under the pane's shell", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  spyOn(agentProcesses, "recentProcessTable").mockResolvedValue([
    { pid: 41000, parent: 1, path: "C:\\Windows\\pwsh.exe", commandLine: "pwsh.exe" },
    { pid: 41002, parent: 41000, path: "C:\\tools\\codex.exe", commandLine: "codex.exe" },
  ]);
  try {
    const d = delivery({ pid: 41000, name: "pwsh.exe" }, "idle");
    for (const [id, kind] of [[1, "hold"], [2, "immediate"]] as const) {
      await d.submit(id, kind);
      expect(d.result("submit-result", id)).toMatchObject({ ok: false, code: "agent_not_ready" });
    }
    expect(d.writes).toEqual([]);
    expect(d.submitted).toEqual([]);
    // Codex as the pane's own process is no proof either: Windows says nothing of what takes the input
    mock.restore();
    const own = delivery({ pid: 41000, name: "codex.exe" }, "idle");
    await own.submit(3, "hold");
    expect(own.result("submit-result", 3)).toMatchObject({ ok: false, code: "agent_not_ready" });
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

it("sends an agent-only message on Windows to a Codex herdr-core started as the terminal's own program (#7306)", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  try {
    spyOn(runtimeCapabilities, "capabilities").mockReturnValue(runtimeCapabilities.HERDR_CORE);
    const d = delivery({ pid: 41000, name: "codex.exe" }, "idle");
    // its Enter waits until Codex shows the message, and its ok until the box has let it go (keyed-paste.ts)
    d.hooks.paste = () => d.screen("› > backup.txt\n  keep it\n");
    d.hooks.keys = () => d.screen("› Ask Codex to do anything\n");
    for (const [id, kind] of [[1, "hold"], [2, "immediate"]] as const) {
      await d.submit(id, kind);
      expect(d.result("submit-result", id)).toMatchObject({ ok: true });
    }
    // a shell or another program as the terminal's own
    for (const [id, name] of [[3, "pwsh.exe"], [4, "vim.exe"]] as const) {
      d.front.now = { pid: 41000, name };
      await d.submit(id, "hold");
      expect(d.result("submit-result", id)).toMatchObject({ ok: false, code: "agent_not_ready" });
    }
    // an agent whose own box no write looks for
    mock.restore();
    spyOn(runtimeCapabilities, "capabilities").mockReturnValue(runtimeCapabilities.HERDR_CORE);
    const other = delivery({ pid: 41000, name: "grok.exe" }, "idle", undefined, "grok");
    await other.submit(5, "hold");
    expect(other.result("submit-result", 5)).toMatchObject({ ok: false, code: "agent_not_ready" });
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

// herdr names the agent it found under the shell (Claude Code from npm here): a comment queued behind its turn goes
it("sends an agent-only message on Windows to the agent herdr names under the pane's shell", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  const exe = "C:\\Users\\u\\AppData\\Local\\Programs\\node\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";
  try {
    const d = delivery({ pid: 41002, name: "claude.exe", argv0: exe, argv: [exe, "--resume", "s"] }, "idle", undefined, "claude");
    await d.submit(1, "hold");
    expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

it("sends to Claude's native build, which titles its process by its version", async () => {
  const d = delivery({ pid: 41000, name: "2.1.302", argv0: "Claude", argv: ["Claude"] }, "idle", undefined, "claude");
  await d.submit(1, "hold");
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
});

it("sends to Pi run from its npm entry", async () => {
  const d = delivery({ pid: 41001, name: "node", argv: ["node", "/usr/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"] }, "idle", undefined, "pi");
  await d.submit(1, "hold");
  expect(d.result("submit-result", 1)).toMatchObject({ ok: true });
});

it("takes no OmO holder record for an agent once a shell runs at its PID", async () => {
  spyOn(omoModule, "heldOmoProcess").mockResolvedValue({ pid: 41000, started: 1000 } as Awaited<ReturnType<typeof omoModule.heldOmoProcess>>);
  const d = delivery({ pid: 41000, name: "bash" }, "idle", undefined, "omo");
  await d.submit(1, "hold");
  expect(d.result("submit-result", 1)).toMatchObject({ ok: false, code: "agent_not_ready" });
});

it("types nothing when the last read before the paste finds a shell exec'd at Codex's PID", async () => {
  const control = delivery({ pid: 41001, name: "codex" }, "idle");
  await control.submit(1, "hold");
  const before = control.count.reads;
  await control.sendNow(2, (control.result("submit-result", 1) as unknown as { pending: { id: string } }).pending.id);
  const toPaste = control.count.atPaste - before;
  mock.restore();
  const d = delivery({ pid: 41001, name: "codex" }, "idle");
  await d.submit(1, "hold");
  const held = d.result("submit-result", 1) as unknown as { pending: { id: string } };
  d.front.next = [...Array.from({ length: toPaste - 1 }, () => ({ pid: 41001, name: "codex" })), { pid: 41001, name: "bash" }];
  await d.sendNow(2, held.pending.id);
  expect(d.writes).toEqual([]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false });
});

async function replacedBeforeEnter(after: { pid: number; name: string }, from: number) {
  const control = delivery({ pid: 41001, name: "codex" }, "idle");
  await control.submit(1, "hold");
  const start = control.count.reads;
  await control.sendNow(2, (control.result("submit-result", 1) as unknown as { pending: { id: string } }).pending.id);
  const reads = control.count.atEnter - start;
  mock.restore();
  const d = delivery({ pid: 41001, name: "codex" }, "idle");
  await d.submit(1, "hold");
  const held = d.result("submit-result", 1) as unknown as { pending: { id: string } };
  d.front.next = Array.from({ length: reads - from }, () => ({ pid: 41001, name: "codex" }));
  d.front.now = after;
  await d.sendNow(2, held.pending.id);
  return { writes: d.writes, answer: d.result("pending-result", 2) };
}

it("holds back the Enter when the last read before it finds a shell exec'd at Codex's PID", async () => {
  const { writes, answer } = await replacedBeforeEnter({ pid: 41001, name: "bash" }, 1);
  expect(writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~"]);
  expect(answer).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

it("holds back the Enter when Codex's PID runs another program after the paste", async () => {
  const { writes, answer } = await replacedBeforeEnter({ pid: 41001, name: "python3" }, 3);
  expect(writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~"]);
  expect(answer).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

it.each(["ash", "python3", "some-tool"])("holds back the Enter when the last read before it finds %s at Codex's PID", async (program) => {
  const { writes, answer } = await replacedBeforeEnter({ pid: 41001, name: program }, 1);
  expect(writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~"]);
  expect(answer).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

it.each([
  { lookup: "settled", code: "agent_not_ready" },
  { lookup: "pending", code: "pending_target_changed" },
])("types nothing at Send now when Codex's PID already runs another program (agent.get $lookup at admission)", async ({ lookup, code }) => {
  const d = delivery({ pid: 41001, name: "codex" }, "idle");
  // A hold admitted before discovery finishes must keep proving the original foreground program.
  const first = Promise.withResolvers<typeof d.pane>();
  const get = spyOn(herdr, "agentGet").mockResolvedValue(d.pane);
  if (lookup === "pending") get.mockReturnValueOnce(first.promise);
  await d.submit(1, "hold");
  first.resolve(d.pane);
  d.front.now = { pid: 41001, name: "python3" };
  await d.sendNow(2, held(d));
  expect(d.writes).toEqual([]);
  expect(d.result("pending-result", 2)).toMatchObject({ ok: false, code });
});

it("never pastes a queued agent-only message again once an approval refused its Enter after the paste", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "working");
  await d.submit(1, "queue");
  d.hooks.paste = () => { d.pane.agent_status = "blocked"; };
  d.setStatus("idle");
  await d.drained();
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~"]);
  d.hooks.paste = undefined;
  d.setStatus("working");
  d.setStatus("idle");
  await d.drained();
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~"]);
});

const queueOf = (frames: Frame[]) => (frames.filter((frame) => frame.type === "pending-messages").at(-1)?.messages ?? []) as { text: string; state: string; error?: { code: string } }[];

it("sends no later queued message while an earlier one's paste was left in the input line", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "working");
  await d.submit(1, "queue");
  await d.submit(2, "queue", "> second\nnext");
  d.hooks.paste = () => { d.pane.agent_status = "blocked"; };
  d.setStatus("idle");
  await d.drained();
  d.hooks.paste = undefined;
  d.setStatus("working");
  d.setStatus("idle");
  await d.drained();
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~"]);
  expect(queueOf(d.frames).map((message) => [message.state, message.error?.code ?? null])).toEqual([["uncertain", "pasted_not_sent"], ["held", "pending_held"]]);
});

it("reports a paste left behind when the agent starts working before its Enter", async () => {
  const d = delivery({ pid: 41001, name: "codex" }, "working");
  await d.submit(1, "queue");
  d.hooks.paste = () => { d.pane.agent_status = "working"; };
  d.setStatus("idle");
  await d.drained();
  expect(d.writes).toEqual(["\u001b[200~> backup.txt\nkeep it\u001b[201~"]);
  expect(queueOf(d.frames).map((message) => [message.state, message.error?.code ?? null])).toEqual([["uncertain", "pasted_not_sent"]]);
});
