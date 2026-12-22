import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeShowing } from "../agents/claude/claude-box.fake.ts";
import * as claudeSessions from "../agents/claude/claude-sessions.ts";
import { forgetAbsentClaudePanes, selectedClaudePane } from "../agents/claude/claude-selection.ts";
import * as client from "../herdr/client.ts";
import * as transcriptPaths from "../panes/transcript-paths.ts";
import * as omo from "../agents/omo/omo.ts";
import * as commands from "../panes/commands.ts";
import * as commandCatalog from "../panes/command-catalog.ts";
import * as prompt from "../panes/command-sends.ts";
import * as processStart from "../platform/process-start.ts";
import { createSubmitText } from "./composer.ts";
import { prepareCommandSend } from "../panes/command-sends.ts";
import { handlePromptRequest } from "../panes/prompt.ts";
import { commandOutcome } from "../panes/outcome.ts";
import * as codexServer from "../approvals/codex.ts";
import * as omoSocket from "../panes/omo-pane-socket.ts";
import * as omoControl from "../agents/omo/omo-control.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import type { LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";
import type { ClientMessage, HerdrPane, PanePromptResponse } from "../../../packages/protocol/protocol.ts";

afterEach(() => {
  forgetAbsentClaudePanes([]);
  mock.restore();
});
beforeEach(() => {
  spyOn(client, "paneProcessInfo").mockResolvedValue(undefined);
});

const pane = { pane_id: "delivery-fixture", workspace_id: "w", tab_id: "t", terminal_id: "terminal",
  cwd: "/fixture", focused: false, revision: 0, agent: "pi", agent_status: "idle" };
const roots = { omo: null, environ: null, pid: null, cwd: null };
const submitter = () => createSubmitText({
  options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => true,
  SUBMIT_DEADLINE_MS: 1000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 0,
});

for (const scenario of ["unpolled replacement", "wrapper restart", "first turn", "reused pid", "suspended", "settled", "no agent process"] as const) {
  it.skipIf((scenario === "reused pid" || scenario === "suspended") && process.platform !== "linux")(`binds a Codex command at send time: ${scenario}`, async () => {
    const target: HerdrPane = { ...pane, pane_id: `codex-outcome-${scenario}`, agent: "codex", agent_session: null };
    let pid = 2147483645;
    let birth = 1000;
    let foreground = true;
    spyOn(client, "paneGet").mockResolvedValue(target);
    const processes = spyOn(client, "paneProcessInfo").mockImplementation(async () => ({
      pane_id: target.pane_id, foreground_process_group_id: 100,
      // native Windows: herdr lists only the shell
      foreground_processes: scenario === "no agent process" ? [{ pid: 100, name: "pwsh", argv: ["pwsh.exe"] }] : [
        { pid: 100, name: "sh", argv: ["sh", "-c", "while :; do codex; sleep 1; done"] },
        { pid: 101, name: "node", argv: ["node", "/fixture/codex/bin/codex.js"] },
        ...foreground ? [{ pid, name: "codex", argv: ["/fixture/native/codex"] }] : [],
      ],
    }));
    spyOn(processStart, "processStartedAt").mockImplementation((candidate) => candidate === pid ? birth : 500);
    const delivered = spyOn(client, "agentPrompt").mockResolvedValue();
    spyOn(transcriptPaths, "readCommandTranscript").mockResolvedValue(null);
    spyOn(client, "sessionSnapshot").mockResolvedValue({
      panes: [target], layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture",
    });
    spyOn(client, "paneRead").mockResolvedValue({
      ...target, text: "fixture-codex-screen", source: "detection", format: "text", truncated: false,
    });
    const url = new URL(`http://localhost/api/pane/prompt?pane_id=${target.pane_id}`);
    const poll = async () => (await (await handlePromptRequest(new Request(url), url))?.json() as PanePromptResponse).outcomes;
    await submitter()(target.pane_id, "/myext", "/myext", Date.now());
    expect(delivered).toHaveBeenCalledTimes(1);
    const readsAtSend = processes.mock.calls.length;
    if (scenario !== "unpolled replacement") expect(await poll()).toMatchObject([{ state: "accepted" }]);
    if (scenario === "suspended") {
      foreground = false;
      expect(await poll()).toMatchObject([{ state: "accepted" }]);
      foreground = true;
    }
    if (scenario === "unpolled replacement" || scenario === "wrapper restart") pid++;
    if (scenario === "reused pid") birth++;
    target.agent_session = { agent: "codex", kind: "id", source: "herdr:codex", value: "first-turn" };
    const shown = await poll();
    const kept = scenario === "first turn" || scenario === "suspended" || scenario === "settled" || scenario === "no agent process";
    if (kept) expect(shown).toMatchObject([{ text: "/myext", state: "accepted", evidence: [] }]);
    else expect(shown).toBeUndefined();
    expect(readsAtSend).toBe(1);
    if (scenario === "settled") {
      const reads = processes.mock.calls.length;
      const later = Date.now() + 600_000;
      spyOn(Date, "now").mockImplementation(() => later);
      await poll();
      await poll();
      expect(processes.mock.calls.length).toBe(reads);
    }
  });
}

/** The hand-off each send passes herdr's client: the composer's (input-ledger.ts). */
const HANDED = expect.objectContaining({ writer: { kind: "ovis", source: "composer" } });

it("does not preview an unchanged pi screen after immediate delivery without a screen baseline", async () => {
  const target = { ...pane, pane_id: "delivery-preview-fixture" };
  let now = 20_000;
  spyOn(Date, "now").mockImplementation(() => now);
  spyOn(client, "paneGet").mockResolvedValue(target);
  const delivered = spyOn(client, "agentPrompt").mockResolvedValue();
  spyOn(transcriptPaths, "paneProcessRoots").mockResolvedValue(roots);
  spyOn(transcriptPaths, "paneTranscript").mockRejectedValue(new Error("fixture: no native binding"));
  spyOn(transcriptPaths, "readCommandTranscript").mockResolvedValue(null);
  spyOn(client, "sessionSnapshot").mockResolvedValue({
    panes: [target], layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture",
  });
  const screen = spyOn(client, "paneRead").mockResolvedValue({
    ...target, text: "fixture-unchanged-output", source: "detection", format: "text", truncated: false,
  });
  await submitter()(target.pane_id, "/myext", "/myext", now);
  expect(delivered).toHaveBeenCalledTimes(1);
  const sentAt = delivered.mock.invocationCallOrder[0]!;
  expect(screen.mock.invocationCallOrder.filter((order) => order > sentAt)).toEqual([]);
  now++;
  const url = new URL(`http://localhost/api/pane/prompt?pane_id=${target.pane_id}`);
  const shown = await (await handlePromptRequest(new Request(url), url))?.json() as PanePromptResponse;
  expect(shown.outcomes?.at(-1)).toMatchObject({ state: "accepted", evidence: [] });
  expect(shown.outcomes?.at(-1)?.preview ?? null).toBeNull();
});

it("keeps the changed-screen preview when a send-time baseline exists", () => {
  const sent = prepareCommandSend(pane, "/myext", "fixture-before");
  if (!sent) throw new Error("fixture command was not recorded");
  expect(commandOutcome(pane.pane_id, sent, { now: sent.at + 1, screen: "fixture-after" }))
    .toMatchObject({ state: "accepted", evidence: [], preview: "fixture-after" });
});

it("keeps repeated omp model outcomes under the original command rather than its switch alias", async () => {
  const target = { ...pane, pane_id: "omp-model-alias", agent: "omp",
    agent_session: { agent: "omp", kind: "path", source: "herdr:omp", value: "/fixture/session.jsonl" } };
  let now = 50_000;
  spyOn(Date, "now").mockImplementation(() => now);
  spyOn(client, "paneGet").mockResolvedValue(target);
  spyOn(client, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof client.paneRead>>);
  const deliver = spyOn(client, "agentPrompt").mockResolvedValue();
  const prepare = spyOn(prompt, "prepareCommandSend");
  await submitter()(target.pane_id, "/model", "/model", now);
  now++;
  await submitter()(target.pane_id, "/model", "/model", now);
  expect(deliver).toHaveBeenNthCalledWith(1, target.pane_id, "/switch", undefined, expect.any(Function), HANDED);
  expect(deliver).toHaveBeenNthCalledWith(2, target.pane_id, "/switch", undefined, expect.any(Function), HANDED);
  const first = prepare.mock.results[0]?.value as ReturnType<typeof prepareCommandSend>;
  expect(first?.text).toBe("/model");
  expect(first?.transcriptClosedAt).toBeUndefined();
});

it("does not rewrite /model when the resolved pane agent is OmO", async () => {
  const target = { ...pane, pane_id: "omo-labelled-omp", agent: "omp" };
  const dir = mkdtempSync(join(tmpdir(), "omo-command-roots-"));
  const agentDir = join(dir, ".omo", "agent");
  mkdirSync(agentDir, { recursive: true });
  spyOn(client, "paneGet").mockResolvedValue(target);
  spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: target.pane_id, foreground_processes: [{ pid: process.pid, name: "omo", argv: ["omo"], cwd: dir }] });
  spyOn(omo, "omoProcessIdentity").mockReturnValue({ agentDir, heldIds: ["session-1"], custom: true, held: true });
  spyOn(client, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof client.paneRead>>);
  const deliver = spyOn(client, "agentPrompt").mockResolvedValue();
  try {
    await submitter()(target.pane_id, "/model", "/model", Date.now());
    expect(deliver).toHaveBeenCalledWith(target.pane_id, "/model", undefined, expect.any(Function), HANDED);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const dependency of ["process-info", "transcript", "catalog", "snapshot"] as const) {
  for (const failure of ["slow", "failing"] as const) {
    it(`delivers before ${failure} ${dependency} outcome discovery can affect its deadline`, async () => {
      let now = 10_000;
      spyOn(Date, "now").mockImplementation(() => now);
      spyOn(client, "paneGet").mockResolvedValue(pane);
      const delivered = spyOn(client, "agentPrompt").mockResolvedValue();
      const processInfo = spyOn(transcriptPaths, "paneProcessRoots").mockResolvedValue(roots);
      spyOn(transcriptPaths, "paneTranscript").mockRejectedValue(new Error("fixture: no native binding"));
      const transcript = spyOn(transcriptPaths, "readCommandTranscript").mockResolvedValue(null);
      const catalog = spyOn(commandCatalog, "paneCommands").mockReturnValue([]);
      const screen = { ...pane, text: "", source: "detection" as const, format: "text" as const, truncated: false };
      const snapshot = spyOn(client, "paneRead").mockResolvedValue(screen);
      const disrupt = () => {
        if (failure === "failing") throw new Error(`fixture: ${dependency} failed`);
        now += 2000;
      };
      if (dependency === "process-info") processInfo.mockImplementation(async () => { disrupt(); return roots; });
      if (dependency === "transcript") transcript.mockImplementation(async () => { disrupt(); return null; });
      if (dependency === "catalog") catalog.mockImplementation(() => { disrupt(); return []; });
      if (dependency === "snapshot") snapshot.mockImplementation(async () => {
        if (delivered.mock.calls.length > 0) disrupt(); return screen;
      });
      const result = await submitter()(pane.pane_id, "/myext", "/myext", now).then(() => "delivered", (error: unknown) => error);
      expect(result).toBe("delivered");
      expect(delivered).toHaveBeenCalledTimes(1);
      expect(now).toBe(10_000);
      const sent = prepareCommandSend(pane, "/myext");
      if (!sent) throw new Error("fixture command was not recorded");
      expect(commandOutcome(pane.pane_id, sent, { now: sent.at + 600_000 })).toMatchObject({ state: "unknown", evidence: [] });
    });
  }
}

async function claudeDelivery(target: HerdrPane) {
  spyOn(client, "paneProcessInfo").mockResolvedValue({
    pane_id: target.pane_id, foreground_processes: [{ pid: 2147483640, name: "claude", argv: ["claude"] }],
  });
  spyOn(claudeSessions, "claudeForegroundSession").mockResolvedValue(crypto.randomUUID());
  Object.assign(target, await selectedClaudePane(target));
  const check = async (guard?: () => boolean, confirm?: () => Promise<boolean>) => {
    if (!await confirm?.() || !guard?.()) throw new Error("Claude write refused");
  };
  let screen = "";
  spyOn(client, "paneRead").mockImplementation(async ({ format }) => ({ ...target, source: "detection", format: "text", truncated: false,
    text: format === "ansi" ? screen.replace(/─+/g, "\u001b[2m$&\u001b[0m") : screen }));
  spyOn(client, "paneSendText").mockImplementation(async (_pane, text, _socket, guard, confirm) => {
    await check(guard, confirm);
    screen = claudeShowing(text);
  });
  return spyOn(client, "paneSendKeys").mockImplementation((_pane, _keys, _socket, guard, confirm) => check(guard, confirm));
}

for (const dependency of ["send-time process", "scroll"] as const) {
  for (const failure of ["slow", "failing", "never answering"] as const) {
    it(`delivers before a ${failure} ${dependency} read for its outcome can affect its deadline`, async () => {
      let now = 10_000;
      spyOn(Date, "now").mockImplementation(() => now);
      const target: HerdrPane = dependency === "scroll"
        ? { ...pane, pane_id: `delivery-scroll-${failure}`, agent: "claude", agent_session: { agent: "claude", kind: "id", source: "herdr:claude", value: "known" },
          scroll: { max_offset_from_bottom: 7, offset_from_bottom: 0, viewport_rows: 40 } }
        : { ...pane, pane_id: `delivery-send-process-${failure}`, agent_session: null };
      spyOn(client, "paneGet").mockResolvedValue(target);
      spyOn(transcriptPaths, "paneProcessRoots").mockResolvedValue(roots);
      spyOn(transcriptPaths, "paneTranscript").mockRejectedValue(new Error("fixture: no native binding"));
      spyOn(transcriptPaths, "readCommandTranscript").mockResolvedValue(null);
      spyOn(client, "sessionSnapshot").mockResolvedValue({
        panes: [target], layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture",
      });
      spyOn(client, "paneRead").mockResolvedValue({ ...target, text: "", source: "detection", format: "text", truncated: false });
      const delivered = dependency === "scroll" ? await claudeDelivery(target) : spyOn(client, "agentPrompt").mockResolvedValue();
      const noted = spyOn(prompt, "noteSubmitted");
      let answer = (): void => {};
      let reads = 0;
      let sendRead: Promise<unknown> = Promise.resolve();
      const read = <T>(value: T): Promise<T> => {
        if (reads++ > 0) return Promise.resolve(value);
        const disrupted = failure === "failing" ? Promise.reject(new Error(`fixture: ${dependency} failed`))
          : new Promise<T>((resolve) => { if (failure === "slow") answer = () => { now += 2000; resolve(value); }; });
        sendRead = disrupted;
        return disrupted;
      };
      const asked = dependency === "scroll"
        ? spyOn(client, "paneScrollInfo").mockImplementation(() => read(target.scroll ?? null))
        : spyOn(client, "paneProcessInfo").mockImplementation(() => read({ pane_id: target.pane_id,
          foreground_processes: [{ pid: 2147483640, name: "pi", argv: ["pi"] }] }));
      await submitter()(target.pane_id, "/myext", "/myext", now);
      expect(delivered).toHaveBeenCalledTimes(1);
      // after the paste the looks at Claude's box read the scroll as well
      const pasted = dependency === "scroll" ? spyOn(client, "paneSendText").mock.invocationCallOrder[0]! : Infinity;
      expect(asked.mock.invocationCallOrder.filter((order) => order < pasted)).toHaveLength(1);
      expect(now).toBe(10_000);
      const sent = noted.mock.calls[0]?.[2];
      if (!sent) throw new Error("fixture command was not recorded");
      answer();
      if (failure !== "never answering") await sendRead.catch(() => {});
      if (dependency === "scroll") expect(sent.top).toBe(failure === "slow" ? 7 : undefined);
      const url = new URL(`http://localhost/api/pane/prompt?pane_id=${target.pane_id}`);
      const shown = await (await handlePromptRequest(new Request(url), url))?.json() as PanePromptResponse;
      expect(shown.outcomes).toMatchObject([{ text: "/myext", state: "accepted" }]);
    });
  }
}

it("records a send's history row as the live screen's while another device has the terminal scrolled up", async () => {
  // herdr's detection read is the live screen: its first row is max_offset_from_bottom, whatever a device scrolled
  const target: HerdrPane = { ...pane, pane_id: "delivery-scrolled-device", agent: "claude",
    agent_session: { agent: "claude", kind: "id", source: "herdr:claude", value: "known" },
    scroll: { max_offset_from_bottom: 7, offset_from_bottom: 3, viewport_rows: 40 } };
  spyOn(client, "paneGet").mockResolvedValue(target);
  spyOn(transcriptPaths, "paneProcessRoots").mockResolvedValue(roots);
  spyOn(transcriptPaths, "paneTranscript").mockRejectedValue(new Error("fixture: no native binding"));
  spyOn(transcriptPaths, "readCommandTranscript").mockResolvedValue(null);
  spyOn(client, "sessionSnapshot").mockResolvedValue({
    panes: [target], layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture",
  });
  const delivered = await claudeDelivery(target);
  const scrollRead = Promise.resolve(target.scroll ?? null);
  spyOn(client, "paneScrollInfo").mockImplementation(() => scrollRead);
  const noted = spyOn(prompt, "noteSubmitted");
  await submitter()(target.pane_id, "/myext", "/myext", Date.now());
  expect(delivered).toHaveBeenCalledTimes(1);
  await scrollRead;
  expect(noted.mock.calls[0]?.[2]?.top).toBe(7);
});

it("delivers a terminal input-line command without requiring paneGet", async () => {
  const paneGet = spyOn(client, "paneGet").mockRejectedValue(new client.HerdrError("fixture_unavailable", "pane lookup failed"));
  const text = spyOn(client, "paneSendText").mockResolvedValue();
  const keys = spyOn(client, "paneSendKeys").mockResolvedValue();
  await submitter()(pane.pane_id, "/context", "/context", Date.now(), true);
  expect(text).toHaveBeenCalledWith(pane.pane_id, "/context", undefined, expect.any(Function), undefined, undefined, HANDED);
  expect(keys).toHaveBeenCalledWith(pane.pane_id, ["Enter"], undefined, expect.any(Function), undefined, undefined, HANDED);
  expect(paneGet).not.toHaveBeenCalled();
});

it("answers an older app's bare /resume as terminal-required without typing it", async () => {
  const target: HerdrPane = { ...pane, pane_id: "older-app-resume", agent: "codex",
    agent_session: { agent: "codex", kind: "id", source: "herdr:codex", value: "known" } };
  spyOn(client, "paneGet").mockResolvedValue(target);
  spyOn(transcriptPaths, "readCommandTranscript").mockResolvedValue(null);
  spyOn(client, "sessionSnapshot").mockResolvedValue({
    panes: [target], layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture",
  });
  spyOn(client, "paneRead").mockResolvedValue({ ...target, text: "", source: "detection", format: "text", truncated: false });
  const delivered = spyOn(client, "agentPrompt").mockResolvedValue();
  const typed = spyOn(client, "paneSendText").mockResolvedValue();
  const keys = spyOn(client, "paneSendKeys").mockResolvedValue();
  // v0.5.16's Composer picks /resume from the menu ("/resume ") and sends it trimmed, as ws.ts submit() frames it
  const frame: Extract<ClientMessage, { type: "submit" }> = { type: "submit", id: 7, pane_id: target.pane_id, text: "/resume", payload: "/resume" };
  await submitter()(frame.pane_id, frame.text, frame.payload, Date.now(), frame.typed === true);
  expect(delivered).not.toHaveBeenCalled();
  expect(typed).not.toHaveBeenCalled();
  expect(keys).not.toHaveBeenCalled();
  const url = new URL(`http://localhost/api/pane/prompt?pane_id=${target.pane_id}`);
  const shown = await (await handlePromptRequest(new Request(url), url))?.json() as PanePromptResponse;
  expect(shown.outcomes).toMatchObject([{ text: "/resume", state: "terminal-required" }]);
  // it went neither as data nor typed: its chip claims no path
  expect(shown.outcomes?.[0]).not.toHaveProperty("path");
  // with a session named, it is not the picker: it goes to the agent
  await submitter()(frame.pane_id, "/resume fixture-session", "/resume fixture-session", Date.now());
  expect(delivered).toHaveBeenCalledWith(target.pane_id, "/resume fixture-session", undefined, expect.any(Function), HANDED);
});

/** The reads a composer send makes of a pane before it decides how its message goes, answered for `target`. */
function quietPane(target: HerdrPane) {
  spyOn(client, "paneGet").mockResolvedValue(target);
  spyOn(transcriptPaths, "paneProcessRoots").mockResolvedValue(roots);
  spyOn(transcriptPaths, "paneTranscript").mockRejectedValue(new Error("fixture: no native binding"));
  spyOn(transcriptPaths, "readCommandTranscript").mockResolvedValue(null);
  spyOn(client, "sessionSnapshot").mockResolvedValue({ panes: [target], layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture" });
  spyOn(client, "paneRead").mockResolvedValue({ ...target, text: "", source: "detection", format: "text", truncated: false });
  return { typed: spyOn(client, "agentPrompt").mockResolvedValue() };
}

it("sends an OmO /efforts through its control socket, records it in the input ledger once as it goes, and names its outcome's path live", async () => {
  const target: HerdrPane = { ...pane, pane_id: "omo-efforts-live", agent: "omo" };
  const { typed } = quietPane(target);
  spyOn(omoSocket, "omoPaneSocket").mockResolvedValue("/fixture/omo.sock");
  const before = inputLedger.mark(target.pane_id);
  let atWrite: number | null = null;
  spyOn(omoControl, "omoControlCall").mockImplementation(async (_socket: string, request: Record<string, unknown>, mayWrite?: () => boolean) => {
    if (request["type"] === "get_available_thinking_levels") return { success: true, data: { levels: ["off", "low", "high"] } };
    if (mayWrite?.() === false) return "unsent";
    atWrite = inputLedger.mark(target.pane_id);
    return { success: true };
  });
  await submitter()(target.pane_id, "/efforts high", "/efforts high", Date.now());
  expect(typed).not.toHaveBeenCalled();
  expect([atWrite, inputLedger.mark(target.pane_id)]).toEqual([before + 1, before + 1]);
  const url = new URL(`http://localhost/api/pane/prompt?pane_id=${target.pane_id}`);
  const shown = await (await handlePromptRequest(new Request(url), url))?.json() as PanePromptResponse;
  expect(shown.outcomes).toMatchObject([{ text: "/efforts high", path: "live" }]);
});

it("starts a plain Codex message at rest as a turn on the server Ovis started, records it once as it goes, and types nothing", async () => {
  const target: HerdrPane = { ...pane, pane_id: "codex-turn-live", agent: "codex", agent_session: null };
  const { typed } = quietPane(target);
  spyOn(codexServer, "servedStatus").mockReturnValue({ threadId: "t1", context: null, model: null } as ReturnType<typeof codexServer.servedStatus>);
  const before = inputLedger.mark(target.pane_id);
  let atWrite: number | null = null;
  spyOn(codexServer, "servedTurn").mockImplementation(async (_pane, _thread, _input, _id, mayWrite) => {
    if (!mayWrite()) return "unsent";
    atWrite = inputLedger.mark(target.pane_id);
    return { turn: "started", over: Promise.resolve(true) };
  });
  await submitter()(target.pane_id, "hello there", "hello there", Date.now());
  expect(typed).not.toHaveBeenCalled();
  expect([atWrite, inputLedger.mark(target.pane_id)]).toEqual([before + 1, before + 1]);
});

for (const after of ["goes once the holder acks", "goes nowhere once its sender may no longer type"] as const) {
  it(`holds a Codex turn at the pane's write gate while another connection holds its typing lease, and ${after}`, async () => {
    const target: HerdrPane = { ...pane, pane_id: `codex-turn-gate-${after.length}`, agent: "codex", agent_session: null };
    const { typed } = quietPane(target);
    spyOn(codexServer, "servedStatus").mockReturnValue({ threadId: "t1", context: null, model: null } as ReturnType<typeof codexServer.servedStatus>);
    const turn = spyOn(codexServer, "servedTurn").mockImplementation(async (_pane, _thread, _input, _id, mayWrite) =>
      mayWrite() ? { turn: "started", over: Promise.resolve(true) } : "unsent");
    const holder = `holder-${crypto.randomUUID()}`;
    const told: LeaseServerFrame[] = [];
    const revoked = Promise.withResolvers<void>();
    typingLeases.request(target.pane_id, holder, (frame) => { told.push(frame); if (frame.type === "lease-revoke") revoked.resolve(); });
    const grant = told[0];
    if (grant?.type !== "lease-grant") throw new Error(`not granted: ${JSON.stringify(grant)}`);
    try {
      let allowed = true;
      const before = inputLedger.mark(target.pane_id);
      const sending = submitter()(target.pane_id, "hello there", "hello there", Date.now(), false, () => {
        if (!allowed) throw new client.HerdrError("read_only", "This device can only watch.");
      });
      await revoked.promise;
      // nothing went while the holder may still be typing
      expect([turn.mock.calls.length, inputLedger.mark(target.pane_id), Bun.peek.status(sending)]).toEqual([0, before, "pending"]);
      if (after === "goes nowhere once its sender may no longer type") allowed = false;
      typingLeases.ack(target.pane_id, holder, grant.seq);
      if (after === "goes once the holder acks") {
        await sending;
        expect([turn.mock.calls.length, inputLedger.mark(target.pane_id)]).toEqual([1, before + 1]);
      } else {
        await expect(sending).rejects.toMatchObject({ code: "read_only" });
        expect([turn.mock.calls.length, typed.mock.calls.length, inputLedger.mark(target.pane_id)]).toEqual([0, 0, before]);
      }
    } finally { typingLeases.release(target.pane_id, holder, grant.seq); }
  });
}

it("uses an already discovered inline skill only for the same pane identity", () => {
  commands.rememberPaneCommands(pane, "omo", [{ name: "review", description: "", source: "skill", trigger: "$",
    forms: [{ match: "bare", interaction: "unknown" }] }]);
  expect(prepareCommandSend(pane, "Please use $review")?.invocations).toHaveLength(1);
  expect(prepareCommandSend({ ...pane, terminal_id: "replacement" }, "Please use $review")).toBeUndefined();
  expect(prepareCommandSend({ ...pane, cwd: "/different" }, "Please use $review")).toBeUndefined();
});
