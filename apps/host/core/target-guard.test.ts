/**
 * Structural regression tests for the unified target-identity guard (core/target-guard.ts,
 * terminal/input-controller.ts, agents/agy/agy-store.ts, agents/codex/codex-steering.ts,
 * panes/prompt-read.ts, dialogs/live.ts).
 *
 * Covers the recurring check-then-write / guard-bypass bug class across:
 * #6671, #6646, #6647, #6651, #6654, #6659, #6667, #6691, #6665.
 */
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as herdr from "../herdr/client.ts";
import * as processStart from "../platform/process-start.ts";
import * as windowsProcesses from "../platform/windows-processes.ts";
import { FALLBACK_ENTER_WITHHELD_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import * as codexApprovals from "../approvals/codex.ts";
import * as codexMod from "../agents/codex/codex.ts";
import { watchCodexResume } from "../agents/codex/codex-resume-hint.ts";
import * as codexSend from "../agents/codex/codex-send.ts";
import * as agyStore from "../agents/agy/agy-store.ts";
import * as agyPresence from "../agents/agy/agy-presence.ts";
import * as agySelection from "../panes/agy-selection.ts";
import * as omoMod from "../agents/omo/omo.ts";
import * as omoControl from "../agents/omo/omo-control.ts";
import * as omoPaneSocketMod from "../panes/omo-pane-socket.ts";
import * as piMod from "../agents/pi/pi.ts";
import { heldToPiLookup, piRecord } from "../agents/pi/pi-lookup.fake.ts";
import { parsePrompt } from "../dialogs/live.ts";
import { parsedByPublicPrompt } from "../dialogs/shared.ts";
import { queuedQuestionCurrent, readKnownPrompt } from "../panes/prompt-read.ts";
import { agySteeringPending, interruptCodexSteering } from "../agents/codex/codex-steering.ts";
import { connectionData } from "./connections.ts";
import { createSubmitText } from "./composer.ts";
import { createPendingDelivery } from "./pending.ts";
import { captureSubmittedTarget, createTargetWriter, isKnownShellForeground, verifyAgyArrival, verifyCodexArrival, verifyOmoArrival, windowsShellIdle, type SubmittedTarget } from "./target-guard.ts";

afterEach(() => {
  mock.restore();
});

const FACTS = {
  attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true,
  claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80,
};

function makeOwner() {
  const frames: Array<Record<string, unknown>> = [];
  const owner = {
    data: connectionData({ deviceId: "dev1", readOnly: false }),
    getBufferedAmount: () => 0,
    send: (raw: string) => { frames.push(JSON.parse(raw) as Record<string, unknown>); return 1; },
  };
  owner.data.attached.set("p", { keepSize: false });
  return { owner, frames };
}

function makeSerializer() {
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(_pane: string, run: () => T | Promise<T>): Promise<T> => {
    const next = tail.catch(() => {}).then(run);
    tail = next;
    return next;
  };
  return { serialize, settled: () => tail.catch(() => {}) };
}

describe("Unified target guard: arrival capture & transport-boundary enforcement", () => {
  it("#6654: refuses immediate Chat send to an unknown non-shell foreground writer (bare node) while allowing a known shell", async () => {
    expect(isKnownShellForeground({ pane_id: "p", shell_pid: 100, foreground_processes: [{ pid: 200, name: "node", argv: ["node"] }] }, 200)).toBe(false);
    expect(isKnownShellForeground({ pane_id: "p", shell_pid: 100, foreground_processes: [{ pid: 100, name: "bash", argv: ["bash"] }] }, 100)).toBe(true);

    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    let fg: { pid: number; name: string; argv: string[] } = { pid: 41001, name: "node", argv: ["node"] };
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({
      pane_id: "p", shell_pid: 41000, foreground_processes: [fg],
    }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);

    const submitted: string[] = [];
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText: async (_pane: string, text: string) => { submitted.push(text); },
      authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: null, agent_status: "idle", focused: false, revision: 0 }] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    // Bare node with no agent label must refuse with pending_target_changed and zero writes.
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "hello", payload: "hello", delivery: "immediate",
    } as never);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(submitted).toEqual([]);

    // Control: known interactive shell (bash) is still accepted.
    fg = { pid: 41000, name: "bash", argv: ["bash"] };
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 2, pane_id: "p", text: "echo ok", payload: "echo ok", delivery: "immediate",
    } as never);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 2)).toMatchObject({ ok: true });
    expect(submitted).toEqual(["echo ok"]);
  });

  it("#6659: catches PID swap during hc attach/connect even after Pi lookup has already settled", async () => {
    // Pi lookup resolves immediately (settled BEFORE watchNonPi, so requireProgram is NOT set).
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    let currentPid = 41001;
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: currentPid, name: "codex", argv: ["codex"] }],
    }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(herdr, "paneGet").mockResolvedValue({
      pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "codex", agent_status: "idle", focused: false, revision: 0,
    } as Awaited<ReturnType<typeof herdr.paneGet>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "› Ask Codex to do anything\n" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    const writes: string[] = [];
    // Simulate PID swap occurring during hc attach before transport confirm runs.
    spyOn(herdr, "agentPrompt").mockImplementation(async (_target, text, _sock, guard, _hand, confirm) => {
      currentPid = 49999; // process swapped during attach!
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(`prompt:${text}`);
    });
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(`paste:${text}`);
    });

    const submitText = createSubmitText({
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(),
      terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 5_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 10, DRAFT_CLEAR_POLL_MS: 5, SUBMIT_DELAY_MS: 0,
    });
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "codex", agent_status: "idle", focused: false, revision: 0 }] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "do work", payload: "do work", delivery: "immediate",
    } as never);
    expect(writes).toEqual([]);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
  });

  it("#6671: enforces Codex thread check on image-path messages and catches same-process thread switches during foreground confirm", async () => {
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv: ["codex"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "› Ask Codex to do anything\n" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    let currentSelection: { selection: string; threadId: string } | null = { selection: "sel-A", threadId: "thread-A" };
    spyOn(codexApprovals, "servedSelection").mockImplementation(() => currentSelection);
    spyOn(codexApprovals, "servesCommands").mockReturnValue(true);
    spyOn(codexSend, "confirmCodexMessage").mockImplementation(async (_paneId, identity) =>
      typeof identity.codexSelection === "string" && currentSelection?.selection === identity.codexSelection);

    const pane = () => ({
      pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "codex", agent_status: "idle",
      agent_session: { agent: "codex", kind: "id", value: "thread-A", source: "ovis:codex", selection: currentSelection?.selection ?? null },
      focused: false, revision: 0,
    });
    spyOn(herdr, "paneGet").mockImplementation(async () => pane() as Awaited<ReturnType<typeof herdr.paneGet>>);

    const writes: string[] = [];
    let switchDuringConfirm = false;
    spyOn(herdr, "agentPrompt").mockImplementation(async (_target, text, _sock, guard, _hand, confirm) => {
      if (switchDuringConfirm) {
        // Thread switches right as foreground confirm runs!
        spyOn(herdr, "paneProcessInfo").mockImplementationOnce(async () => {
          currentSelection = { selection: "sel-B", threadId: "thread-B" };
          return { pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv: ["codex"] }] } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>;
        });
      }
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(`prompt:${text}`);
    });
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(`paste:${text}`);
    });

    const submitText = createSubmitText({
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(),
      terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 5_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 10, DRAFT_CLEAR_POLL_MS: 5, SUBMIT_DELAY_MS: 0,
    });
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [pane()] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    // Case 1: Image-path message (/tmp/probe.png) with a null token after disconnect must be refused!
    currentSelection = null;
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "check /tmp/probe.png", payload: "check /tmp/probe.png", delivery: "immediate",
    } as never);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(writes).toEqual([]);

    // Case 2: Image-path message whose Codex thread switches DURING foreground validation must be refused!
    currentSelection = { selection: "sel-A", threadId: "thread-A" };
    switchDuringConfirm = true;
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 2, pane_id: "p", text: "check /tmp/probe.png", payload: "check /tmp/probe.png", delivery: "immediate",
    } as never);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 2)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(writes).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("#6646: enforces live-owner guard on immediate agent_only OmO sends", async () => {
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "node", argv: ["node", "/opt/omo/bin/omo"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(herdr, "paneGet").mockResolvedValue({
      pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "omo", agent_status: "idle", focused: false, revision: 0,
    } as Awaited<ReturnType<typeof herdr.paneGet>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    let liveSession = "session-A";
    spyOn(omoMod, "heldOmoProcess").mockResolvedValue({ pid: 41001, started: 1000 });
    spyOn(omoMod, "omoForegroundSession").mockImplementation(async () => ({
      state: "held", sessionId: liveSession, pid: 41001, started: 1000, agentDir: "/tmp/omo",
    }));

    const writes: string[] = [];
    spyOn(herdr, "agentPrompt").mockImplementation(async (_target, text, _sock, guard, _hand, confirm) => {
      // Holder switches from A to B during screen/attach window before write lands.
      liveSession = "session-B";
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(text);
    });

    const submitText = createSubmitText({
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(),
      terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 5_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 10, DRAFT_CLEAR_POLL_MS: 5, SUBMIT_DELAY_MS: 0,
    });
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "omo", agent_status: "idle", focused: false, revision: 0 }] }),
      omo: { sessionOf: () => ({ sessionId: "session-A", cwd: "/w" }) },
      SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "message for A only", payload: "message for A only",
      delivery: "immediate", agent_only: true,
    } as never);
    expect(writes).toEqual([]);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
  });

  it("#6647: holds queued OmO message when a due tracker refresh switches display from A to B (including Windows without live holder pin)", async () => {
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "node", argv: ["node", "/opt/omo/bin/omo"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    let displayed = "session-A";
    // B is already the live holder (on POSIX) or unverified (`state: "none"`, as on Windows); tracker refreshes to B during clientSnapshot().
    spyOn(omoMod, "heldOmoProcess").mockResolvedValue({ pid: 41001, started: 1000 });
    spyOn(omoMod, "omoForegroundSession").mockResolvedValue(
      process.platform === "win32" ? { state: "none" } : { state: "held", sessionId: "session-B", pid: 41001, started: 1000, agentDir: "/tmp/omo" },
    );

    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText: async () => {}, authorizeSocket: () => {},
      clientSnapshot: async () => {
        // Simulate due tracker refresh updating displayed session from A -> B during snapshot!
        displayed = "session-B";
        return { panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "omo", agent_status: "working", focused: false, revision: 0 }] };
      },
      omo: { sessionOf: () => ({ sessionId: displayed, cwd: "/w" }) },
      SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "for A", payload: "for A", delivery: "queue",
    } as never);
    const reply = frames.find((f) => f.type === "submit-result" && f.id === 1) as { ok?: boolean; pending?: { state: string; error?: { code: string } } };
    expect(reply.ok).toBe(true);
    // Must be held (never silently bound to B), even on Windows!
    expect(reply.pending?.state).toBe("held");
    expect(reply.pending?.error?.code).toBe("pending_target_changed");
  });

  it("#6651 (AGENT-GAP): fails closed on transitional no-agent snapshot while Agy owns pane, but allows new sends after Agy exits to another agent or shell", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-reuse-"));
    const session = "00000000-0000-4000-8000-000000000009";
    const presenceDir = join(root, "presence");
    const logsDir = join(root, "brain", session, ".system_generated", "logs");
    const lockPath = join(presenceDir, `${session}.lock`);
    const ledgerPath = join(logsDir, "transcript_full.jsonl");
    const paneId = `p-reuse-${crypto.randomUUID()}`;
    try {
      mkdirSync(presenceDir, { recursive: true });
      mkdirSync(logsDir, { recursive: true });
      writeFileSync(lockPath, "");
      writeFileSync(ledgerPath, '{"step_index":0,"type":"USER_INPUT"}\n');

      // 1. Agy actively owns the pane.
      let agyAlive = true;
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({
        pane_id: paneId, shell_pid: 1000, foreground_processes: [{ pid: process.pid, name: "agy", argv: ["agy"] }],
      } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
      spyOn(agyPresence, "heldPaths").mockResolvedValue([lockPath]);
      spyOn(agyPresence, "processIdentity").mockImplementation(() => {
        if (!agyAlive) throw Object.assign(new Error("process exited"), { code: "ESRCH" });
        return { started: "1000" };
      });
      if (process.platform === "linux" || process.platform === "darwin") {
        expect(await agyStore.resolveAgyStore({ agent: "agy", pane_id: paneId })).not.toBeNull();
        expect(agyStore.agyOwnsPane(paneId)).toBe(true);

        // Transitional agent: null snapshot while Agy is still alive must fail closed!
        const duringAgy = captureSubmittedTarget(paneId, false, () => null, false);
        expect(duringAgy.agyOwned).toBe(true);
        expect(() => verifyAgyArrival(duringAgy, { agent: null })).toThrow(/terminal or agent session changed/);

        // A later submission can use the pane after Agy exits.
        agyAlive = false;
        const afterExit = captureSubmittedTarget(paneId, false, () => null, false);
        expect(afterExit.agyOwned).toBe(false);
        expect(() => verifyAgyArrival(afterExit, { agent: "codex" }, true)).not.toThrow();
        expect(() => verifyAgyArrival(afterExit, { agent: null }, true)).not.toThrow();
      } else {
        spyOn(agyStore, "agyOwnsPane").mockReturnValue(true);
        spyOn(agyStore, "agyVisit").mockReturnValue("visit-A");
        const submitted = captureSubmittedTarget(paneId, false, () => null, false);
        expect(() => verifyAgyArrival(submitted, { agent: null })).toThrow(/terminal or agent session changed/);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects a delayed Codex image-path submission when the thread switches while awaiting the serialized lane", async () => {
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv: ["codex"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "› Ask Codex to do anything\n" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    let currentSelection = { selection: "sel-A", threadId: "thread-A" };
    spyOn(codexApprovals, "servedSelection").mockImplementation(() => currentSelection);
    spyOn(codexApprovals, "servesCommands").mockReturnValue(true);
    spyOn(codexSend, "confirmCodexMessage").mockImplementation(async (_paneId, identity) =>
      identity.codexSelection === currentSelection.selection);

    const pane = () => ({
      pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "codex", agent_status: "idle",
      agent_session: { agent: "codex", kind: "id", value: currentSelection.threadId, source: "ovis:codex", selection: currentSelection.selection },
      focused: false, revision: 0,
    });
    spyOn(herdr, "paneGet").mockImplementation(async () => pane() as Awaited<ReturnType<typeof herdr.paneGet>>);

    const writes: string[] = [];
    spyOn(herdr, "agentPrompt").mockImplementation(async (_t, text) => { writes.push(`prompt:${text}`); });
    spyOn(herdr, "paneSendText").mockImplementation(async (_p, text) => { writes.push(`paste:${text}`); });

    const submitText = createSubmitText({
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(),
      terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 5_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 10, DRAFT_CLEAR_POLL_MS: 5, SUBMIT_DELAY_MS: 0,
    });
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [pane()] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    // Hold the pane lane busy while the image-path frame arrives on thread A, then switch to thread B before releasing.
    const gate = Promise.withResolvers<void>();
    const blocker = serialize("p", () => gate.promise);
    const pendingSubmit = delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "inspect /tmp/probe.png", payload: "inspect /tmp/probe.png", delivery: "immediate",
    } as never);
    currentSelection = { selection: "sel-B", threadId: "thread-B" };
    gate.resolve();
    await Promise.all([blocker, pendingSubmit]);

    expect(writes).toEqual([]);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
  });

  it("queued Agy writer checks agyVisit synchronously after stillInFront catches a same-PID conversation switch", async () => {
    let visit = "visit-1";
    spyOn(agyStore, "agyVisit").mockImplementation(() => visit);
    spyOn(agyStore, "agyOwnsPane").mockReturnValue(true);
    spyOn(agyStore, "resolveAgyStore").mockResolvedValue(null);
    spyOn(agySelection, "agySelection").mockResolvedValue("sel-1");
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    let flipOnConfirm = false;
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => {
      if (flipOnConfirm) visit = "visit-2"; // Same PID, same program, but Agy visit switched during foreground check!
      return { pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "agy", argv: ["agy"] }] } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>;
    });
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "● Running\n────────────────────\n>\n────────────────────\n" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    const writes: string[] = [];
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard, confirm) => {
      flipOnConfirm = true;
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(text);
    });

    const { owner, frames } = makeOwner();
    const { serialize, settled } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText: async () => {}, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: "working", focused: false, revision: 0 }] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    delivery.pending.status("p", "working");
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "queued for visit-1", payload: "queued for visit-1", delivery: "queue",
    } as never);
    const row = delivery.pending.list(owner as never, "p")[0]!;
    await delivery.pendingFrames["pending-action"](owner as never, {
      type: "pending-action", id: 2, pane_id: "p", pending_id: row.id, action: "steer",
    } as never);
    await settled();

    expect(writes).toEqual([]);
    expect(frames.find((f) => f.type === "pending-result" && f.id === 2)).toMatchObject({ ok: false, code: "pending_target_changed" });
  });

  it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("#6651 (LEDGER-ABA): mints a new Agy visit when transcript inode is swapped A -> B -> A", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-aba-"));
    const session = "00000000-0000-4000-8000-000000000001";
    const presenceDir = join(root, "presence");
    const logsDir = join(root, "brain", session, ".system_generated", "logs");
    const lockPath = join(presenceDir, `${session}.lock`);
    const ledgerPath = join(logsDir, "transcript_full.jsonl");
    const backupA = join(logsDir, "backup-a.jsonl");
    const otherB = join(logsDir, "other-b.jsonl");
    try {
      mkdirSync(presenceDir, { recursive: true });
      mkdirSync(logsDir, { recursive: true });
      writeFileSync(lockPath, "");
      writeFileSync(ledgerPath, '{"step_index":0,"type":"USER_INPUT"}\n');
      writeFileSync(otherB, '{"step_index":0,"type":"USER_INPUT"}\n');

      const paneId = `p-aba-${crypto.randomUUID()}`;
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({
        pane_id: paneId, shell_pid: 1000, foreground_processes: [{ pid: process.pid, name: "agy", argv: ["agy"] }],
      } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
      spyOn(agyPresence, "heldPaths").mockResolvedValue([lockPath]);
      spyOn(agyPresence, "processIdentity").mockReturnValue({ started: "1000" });

      const pane = { agent: "agy", pane_id: paneId };
      // 1. Observe inode A
      const s1 = await agyStore.resolveAgyStore(pane);
      expect(s1).not.toBeNull();
      const visit1 = agyStore.agyVisit(paneId);
      expect(visit1).toBeDefined();

      // 2. Replace ledger with another regular file (inode B) and observe
      renameSync(ledgerPath, backupA);
      renameSync(otherB, ledgerPath);
      const s2 = await agyStore.resolveAgyStore(pane);
      expect(s2).not.toBeNull();
      const visit2 = agyStore.agyVisit(paneId);
      expect(visit2).toBeDefined();
      expect(visit2).not.toBe(visit1);

      // Restoring the original file must not restore its old visit.
      renameSync(ledgerPath, otherB);
      renameSync(backupA, ledgerPath);
      const s3 = await agyStore.resolveAgyStore(pane);
      expect(s3).not.toBeNull();
      const visit3 = agyStore.agyVisit(paneId);
      expect(visit3).toBeDefined();
      expect(visit3).not.toBe(visit2);
      expect(visit3).not.toBe(visit1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("#6667: agy steering withholds Alt+M on late log append during screen refresh and does not report silent success on idle without receipt", async () => {
    const BAR = "─".repeat(40);
    const queuedScreen = `● Running\n▸ hello (alt+m to send immediately)\n${BAR}\n>\n${BAR}\n`;

    // Case 1: first accepted() sees no append; late append arrives during refreshed read(); second accepted() catches it -> NO Alt+M!
    let acceptedCalls = 0;
    const pressed: string[] = [];
    const outcome1 = await interruptCodexSteering(true, "hello", { agent: "agy", working: true, screen: queuedScreen }, {
      read: async () => ({ agent: "agy", working: true, screen: queuedScreen }),
      accepted: async () => (++acceptedCalls === 1 ? false : true),
      press: async (key) => { pressed.push(key); },
      restarting: () => {},
      wait: async () => {},
    });
    expect(outcome1).toBeUndefined();
    expect(pressed).toEqual([]);
    expect(acceptedCalls).toBe(2);

    // Case 2: agy goes idle before the fresh read while native receipt never saw a matching append -> unconfirmed (not silent success)!
    let t = 0;
    const outcome2 = await interruptCodexSteering(true, "hello", { agent: "agy", working: true, screen: queuedScreen }, {
      read: async () => ({ agent: "agy", working: false, screen: `${BAR}\n>\n${BAR}\n` }),
      accepted: async () => false,
      press: async (key) => { pressed.push(key); },
      restarting: () => {},
      now: () => (t += 10),
      wait: async () => {},
    });
    expect(outcome2).toBe("unconfirmed");
    expect(pressed).toEqual([]);

    // A second receipt read can race a draft typed by another client.
    const draftScreen = `● Running\n▸ hello (alt+m to send immediately)\n${BAR}\n> unfinished draft\n${BAR}\n`;
    let screen = queuedScreen;
    let probeCount = 0;
    let t3 = 0;
    const pressed3: string[] = [];
    const outcome3 = await interruptCodexSteering(true, "hello", { agent: "agy", working: true, screen: queuedScreen }, {
      read: async () => ({ agent: "agy", working: true, screen }),
      accepted: async () => {
        probeCount++;
        if (probeCount === 2) screen = draftScreen;
        return false;
      },
      press: async (key) => { pressed3.push(key); },
      restarting: () => {},
      now: () => t3,
      wait: async (ms) => { t3 += ms; },
    });
    expect(probeCount).toBeGreaterThanOrEqual(2);
    expect(screen).toBe(draftScreen);
    expect(outcome3).toBe("queued");
    expect(pressed3).toEqual([]);
  });

  it("#6667: withholds Alt+M when another client types a draft during noMaskedPrompt or status cycles without an anchor", async () => {
    const BAR = "─".repeat(40);
    const emptyQueued = `● Running\n▸ X (alt+m to send immediately)\n${BAR}\n>\n${BAR}\n`;
    const draftQueued = `● Running\n▸ X (alt+m to send immediately)\n${BAR}\n> other draft\n${BAR}\n`;

    spyOn(agyStore, "resolveAgyStore").mockResolvedValue(null);
    spyOn(agyStore, "agyVisit").mockReturnValue("v1");
    spyOn(agySelection, "agySelection").mockResolvedValue("v1");
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "agy", argv: ["agy"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);

    let entered = false;
    let postEnterReads = 0;
    const typed: string[] = [];
    spyOn(herdr, "paneRead").mockImplementation(async () => {
      if (!entered) return { text: `● Running\n${BAR}\n>\n${BAR}\n` } as Awaited<ReturnType<typeof herdr.paneRead>>;
      postEnterReads++;
      // Odd reads = pendingContext (empty box); even reads = noMaskedPrompt (draft appeared!).
      return { text: postEnterReads % 2 === 1 ? emptyQueued : draftQueued } as Awaited<ReturnType<typeof herdr.paneRead>>;
    });
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard) => {
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      typed.push(`paste:${text}`);
    });
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _sock, guard) => {
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      typed.push(keys.join(","));
      if (keys.includes("Enter")) entered = true;
    });

    const { owner, frames } = makeOwner();
    const { serialize, settled } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText: async () => {}, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: "working", focused: false, revision: 0 }] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    delivery.pending.status("p", "working");
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "X", payload: "X", delivery: "queue",
    } as never);
    const row = delivery.pending.list(owner as never, "p")[0]!;
    await delivery.pendingFrames["pending-action"](owner as never, {
      type: "pending-action", id: 2, pane_id: "p", pending_id: row.id, action: "steer",
    } as never);
    await settled();
    expect(typed).not.toContain("alt+m");
    expect(frames.find((f) => f.type === "pending-result" && f.id === 2)).toMatchObject({ ok: false, code: "agy_send_now_queued" });
  });

  function standaloneCodex() {
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(codexApprovals, "servedSelection").mockReturnValue(null);
    spyOn(codexApprovals, "servesCommands").mockReturnValue(false);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv: ["codex"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "› Ask Codex to do anything\n" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    const live = { source: "herdr:codex", thread: "known" as string | null, beforeWrite: () => {} };
    const pane = () => ({
      pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "codex", agent_status: "idle",
      agent_session: live.thread === null ? null : { agent: "codex", kind: "id", source: live.source, value: live.thread },
      focused: false, revision: 0,
    });
    spyOn(herdr, "paneGet").mockImplementation(async () => pane() as Awaited<ReturnType<typeof herdr.paneGet>>);

    const writes: string[] = [];
    spyOn(herdr, "agentPrompt").mockImplementation(async (_t, text, _sock, guard, _hand, confirm) => {
      live.beforeWrite();
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(`prompt:${text}`);
    });

    const submitText = createSubmitText({
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(),
      terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 5_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 10, DRAFT_CLEAR_POLL_MS: 5, SUBMIT_DELAY_MS: 0,
    });
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [pane()] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    const submit = (id: number, text: string) => delivery.pendingFrames.submit(owner as never, {
      type: "submit", id, pane_id: "p", text, payload: text, delivery: "immediate",
    } as never);
    const result = (id: number) => frames.find((f) => f.type === "submit-result" && f.id === id);
    return { live, submit, result, writes, serialize };
  }

  it("allows standalone Codex /resume and /compact but refuses a served command without a selection", async () => {
    const { live, submit, result, writes } = standaloneCodex();
    await submit(1, "/resume fixture-session");
    await submit(2, "/compact");
    expect(result(1)).toMatchObject({ ok: true });
    expect(result(2)).toMatchObject({ ok: true });
    expect(writes).toEqual(["prompt:/resume fixture-session", "prompt:/compact"]);

    live.source = "ovis:codex";
    await submit(3, "/compact");
    expect(result(3)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(writes).toEqual(["prompt:/resume fixture-session", "prompt:/compact"]);
  });

  it.each(["replacement", "loss"])("holds a send on standalone Codex session %s during attach", async change => {
    const { live, submit, result, writes } = standaloneCodex();
    live.beforeWrite = () => { live.thread = change === "replacement" ? "other" : null; };
    await submit(1, "old conversation");
    expect(writes).toEqual([]);
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    await submit(2, "new conversation");
    expect(writes).toEqual(["prompt:new conversation"]);
  });

  function codexReporter() {
    const watch = watchCodexResume("p", "p");
    const argv = ["/bin/codex", "resume", "01a278a1-c871-7bd3-a2a7-56de00127cc1"].map(word => Buffer.from(word).toString("base64")).join(",");
    const publish = (fields: string) => watch.feed(`\x1b]7577;pid=41001:time=1700000000:${fields}:mac=${"0".repeat(64)}\x1b\\`);
    return { watch, argv, publish };
  }

  it.each([null, "pi"])("does not retarget a waiting Codex send after a clear to %s", agent => {
    const { watch, argv, publish } = codexReporter();
    try {
      publish(`argv=${argv}`);
      const waiting = captureSubmittedTarget("p", false, () => null, false);
      const next = { agent, codexSelection: undefined };
      expect(() => verifyCodexArrival(waiting, next)).not.toThrow();
      publish("clear=1");
      expect(() => verifyCodexArrival(waiting, next)).toThrow(/terminal or agent session changed/);
      expect(() => verifyCodexArrival(captureSubmittedTarget("p", false, () => null, false), next)).not.toThrow();
    } finally { watch.close(); }
  });

  it.each(["lane", "attach", "switch back"])("holds a standalone Codex send across a native recovery clear during %s", async when => {
    const { live, submit, result, writes, serialize } = standaloneCodex();
    live.thread = null;
    const { watch, argv, publish } = codexReporter();
    try {
      publish(`argv=${argv}`);
      live.beforeWrite = () => watch.feed("ordinary output");
      await submit(1, "before");
      expect(writes).toEqual(["prompt:before"]);
      if (when === "lane") {
        const gate = Promise.withResolvers<void>();
        const blocker = serialize("p", () => gate.promise);
        const send = submit(2, "in flight");
        publish("clear=1");
        gate.resolve();
        await Promise.all([blocker, send]);
      } else {
        live.beforeWrite = () => {
          publish("clear=1");
          if (when === "switch back") publish(`argv=${argv}`);
        };
        await submit(2, "in flight");
      }
      expect(writes).toEqual(["prompt:before"]);
      expect(result(2)).toMatchObject({ ok: false, code: "pending_target_changed" });
      live.beforeWrite = () => {};
      await submit(3, "after");
      expect(writes).toEqual(["prompt:before", "prompt:after"]);
    } finally { watch.close(); }
  });

  it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("clears Agy ownership when processIdentity throws ENOENT after exit and returns correlated refusal on EACCES", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-enoent-"));
    const session = "00000000-0000-4000-8000-000000000011";
    const presenceDir = join(root, "presence");
    const logsDir = join(root, "brain", session, ".system_generated", "logs");
    const lockPath = join(presenceDir, `${session}.lock`);
    const ledgerPath = join(logsDir, "transcript_full.jsonl");
    const paneId = `p-enoent-${crypto.randomUUID()}`;
    try {
      mkdirSync(presenceDir, { recursive: true });
      mkdirSync(logsDir, { recursive: true });
      writeFileSync(lockPath, "");
      writeFileSync(ledgerPath, '{"step_index":0,"type":"USER_INPUT"}\n');

      let mode: "alive" | "enoent" | "eacces" = "alive";
      spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({
        pane_id: paneId, shell_pid: 1000,
        foreground_processes: mode === "alive"
          ? [{ pid: process.pid, name: "agy", argv: ["agy"] }]
          : [{ pid: 41002, name: "codex", argv: ["codex"] }],
      }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
      spyOn(agyPresence, "heldPaths").mockResolvedValue([lockPath]);
      spyOn(agyPresence, "processIdentity").mockImplementation(() => {
        if (mode === "alive") return { started: "1000" };
        const err = Object.assign(new Error(mode === "enoent" ? "ENOENT" : "EACCES"), { code: mode === "enoent" ? "ENOENT" : "EACCES" });
        throw err;
      });
      spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
      spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);

      expect(await agyStore.resolveAgyStore({ agent: "agy", pane_id: paneId })).not.toBeNull();
      expect(agyStore.agyOwnsPane(paneId)).toBe(true);

      const submitted: string[] = [];
      const { owner, frames } = makeOwner();
      owner.data.attached.set(paneId, { keepSize: false });
      const { serialize } = makeSerializer();
      const delivery = createPendingDelivery({
        options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
        sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
        submitText: async (_p: string, text: string) => { submitted.push(text); },
        authorizeSocket: () => {},
        clientSnapshot: async () => ({ panes: [{ pane_id: paneId, terminal_id: paneId, workspace_id: "w", tab_id: "t", agent: "codex", agent_status: "idle", focused: false, revision: 0 }] }),
        omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
      } as unknown as Parameters<typeof createPendingDelivery>[0]);

      // Unexpected OS error (EACCES) during arrival capture must produce a correlated submit-result refusal, never throw uncaught.
      mode = "eacces";
      await delivery.pendingFrames.submit(owner as never, {
        type: "submit", id: 1, pane_id: paneId, text: "hi", payload: "hi", delivery: "immediate",
      } as never);
      expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false });
      expect(submitted).toEqual([]);

      // ENOENT (process exited on Linux) must clear Agy ownership and let the replacement Codex send succeed!
      mode = "enoent";
      await delivery.pendingFrames.submit(owner as never, {
        type: "submit", id: 2, pane_id: paneId, text: "hello codex", payload: "hello codex", delivery: "immediate",
      } as never);
      expect(frames.find((f) => f.type === "submit-result" && f.id === 2)).toMatchObject({ ok: true });
      expect(submitted).toEqual(["hello codex"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("withholds Pi Enter if Pi switches branches on the same PID during the final foreground lookup", async () => {
    let branchGen = "gen-A";
    // a written session: the lookup authorizes only a file that exists
    const sessionDir = mkdtempSync(join(tmpdir(), "ovis-guard-pi-"));
    const sessionFile = join(sessionDir, "pi-session.jsonl");
    writeFileSync(sessionFile, "{}\n");
    spyOn(piMod, "piTranscriptPath").mockImplementation(async (_pane, _dir, options) => heldToPiLookup(options, async () => piRecord("p"), {
      path: sessionFile,
      agentDir: null,
      identity: "dev:1",
      selection: { generation: branchGen, leaf: branchGen },
    }));
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    let pasted = false;
    let switchDuringEnterForeground = false;
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => {
      if (switchDuringEnterForeground) branchGen = "gen-B"; // Same PID, branch switches during targetGuard.confirm foreground lookup!
      return { pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "pi", argv: ["pi"] }] } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>;
    });
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    const writes: string[] = [];
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      pasted = true;
      writes.push(`paste:${text}`);
    });
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _sock, guard, confirm) => {
      if (pasted) switchDuringEnterForeground = true;
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(keys.join(","));
    });

    const { owner, frames } = makeOwner();
    const { serialize, settled } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText: async () => {}, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "pi", agent_status: "idle", focused: false, revision: 0 }] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "for branch A", payload: "for branch A", delivery: "immediate",
    } as never);
    await settled();

    expect(writes).toEqual(["paste:\u001b[200~for branch A\u001b[201~"]);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "submit_changed" });
    rmSync(sessionDir, { recursive: true, force: true });
  });

  it("rejects a delayed OmO message when OmO exits to a shell while awaiting the serialized lane", async () => {
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    let exitedToShell = false;
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({
      pane_id: "p", shell_pid: 41000,
      foreground_processes: exitedToShell
        ? [{ pid: 41000, name: "bash", argv: ["bash"] }]
        : [{ pid: 41001, name: "node", argv: ["node", "/opt/omo/bin/omo"] }],
    }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);

    const submitted: string[] = [];
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText: async (_p: string, text: string) => { submitted.push(text); },
      authorizeSocket: () => {},
      clientSnapshot: async () => ({
        panes: [{
          pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t",
          agent: exitedToShell ? null : "omo", agent_status: "idle", focused: false, revision: 0,
        }],
      }),
      omo: { sessionOf: () => (exitedToShell ? null : { sessionId: "session-A", cwd: "/w" }) },
      SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    const gate = Promise.withResolvers<void>();
    const blocker = serialize("p", () => gate.promise);
    // Ordinary immediate Chat message (agent_only omitted) arrives while OmO session-A is displayed.
    const pendingSubmit = delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "rm -rf /tmp/demo", payload: "rm -rf /tmp/demo", delivery: "immediate",
    } as never);
    // OmO exits to bash before the lane runs!
    exitedToShell = true;
    gate.resolve();
    await Promise.all([blocker, pendingSubmit]);

    expect(submitted).toEqual([]);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
  });

  it.skipIf(process.platform === "win32")("queued OmO transport guard receives the verified pane cwd even when tracker has no session yet", async () => {
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000,
      // No cwd on the foreground entry (macOS / no /proc scenario).
      foreground_processes: [{ pid: 41001, name: "node", argv: ["node", "/opt/omo/bin/omo"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    const seenCwds: Array<string | null | undefined> = [];
    spyOn(omoMod, "heldOmoProcess").mockResolvedValue({ pid: 41001, started: 1000 });
    spyOn(omoMod, "omoForegroundSession").mockImplementation(async (paneArg) => {
      seenCwds.push(paneArg.cwd);
      // Succeed only when the caller passed the real pane cwd ("/work/project").
      if (paneArg.cwd !== "/work/project") return { state: "none" };
      return { state: "held", sessionId: "session-A", pid: 41001, started: 1000, agentDir: "/tmp/omo" };
    });

    const writes: string[] = [];
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(`paste:${text}`);
    });
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _sock, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(keys.join(","));
    });

    const { owner, frames } = makeOwner();
    const { serialize, settled } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText: async () => {}, authorizeSocket: () => {},
      clientSnapshot: async () => ({
        panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", cwd: "/work/project", agent: "omo", agent_status: "idle", focused: false, revision: 0 }],
      }),
      // Display tracker has no session yet before the first transcript exists.
      omo: { sessionOf: () => null },
      SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "first queued msg", payload: "first queued msg", delivery: "queue",
    } as never);
    await settled();

    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: true });
    expect(writes).toEqual(["paste:\u001b[200~first queued msg\u001b[201~", "Enter"]);
    expect(seenCwds.every((cwd) => cwd === "/work/project")).toBe(true);
  });

  it("accepts recognized interactive shells and herdr-core default Windows PowerShell prompt hook while rejecting arbitrary commands", async () => {
    const HC_SHELL = [
      "powershell.exe", "-NoExit", "-Command",
      "$global:__hc_prompt = $function:prompt; function global:prompt { $p = & $global:__hc_prompt; $p }",
    ];
    for (const argv of [
      ["/usr/local/bin/nu"],
      ["/usr/bin/nu", "-l"],
      ["/bin/tcsh", "-l"],
      ["/bin/csh"],
      ["/usr/bin/elvish"],
      ["/usr/bin/xonsh", "-i"],
      ["pwsh.exe", "-NoLogo"],
      HC_SHELL,
    ]) {
      expect(isKnownShellForeground({ pane_id: "p", shell_pid: 100, foreground_processes: [{ pid: 100, name: "shell", argv }] }, 100)).toBe(true);
    }
    for (const argv of [
      ["/usr/local/bin/nu", "-c", "ls"],
      ["/bin/tcsh", "script.csh"],
      ["pwsh.exe", "-Command", "codex"],
      ["powershell.exe", "-NoExit", "-Command", "& 'claude'"],
      ["node"],
    ]) {
      expect(isKnownShellForeground({ pane_id: "p", shell_pid: 100, foreground_processes: [{ pid: 100, name: "shell", argv }] }, 100)).toBe(false);
    }

    // End-to-end immediate Chat send to an idle default herdr-core PowerShell pane must succeed.
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41000, name: "powershell.exe", argv: HC_SHELL }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    const submitted: string[] = [];
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText: async (_p: string, text: string) => { submitted.push(text); },
      authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: null, agent_status: "idle", focused: false, revision: 0 }] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "dir", payload: "dir", delivery: "immediate",
    } as never);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: true });
    expect(submitted).toEqual(["dir"]);
  });

  for (const change of ["query", "connect"]) it.skipIf(process.platform === "win32")(`refuses /efforts without typing when OmO changes sessions during ${change}`, async () => {
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "node", argv: ["node", "/opt/omo/bin/omo"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    const pane = { pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", cwd: "/w", agent: "omo", agent_status: "idle", focused: false, revision: 0 };
    spyOn(herdr, "paneGet").mockResolvedValue(pane as Awaited<ReturnType<typeof herdr.paneGet>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    let liveSession = "session-A";
    spyOn(omoMod, "heldOmoProcess").mockResolvedValue({ pid: 41001, started: 1000 });
    spyOn(omoMod, "omoForegroundSession").mockImplementation(async () => ({
      state: "held", sessionId: liveSession, pid: 41001, started: 1000, agentDir: "/tmp/omo",
    }));
    spyOn(omoPaneSocketMod, "omoPaneSocket").mockResolvedValue("/tmp/omo-fake.sock");

    const controlCalls: string[] = [];
    spyOn(omoControl, "omoControlCall").mockImplementation(async (_sock, req, mayWrite, _timeout, confirm) => {
      const type = String(req["type"]);
      if (type === "get_available_thinking_levels") {
        controlCalls.push(type);
        if (change === "query") liveSession = "session-B";
        return { success: true, data: { levels: ["off", "low", "high"] } };
      }
      if (change === "connect") liveSession = "session-B";
      if ((confirm && !await confirm()) || (mayWrite && !mayWrite())) return "unsent";
      controlCalls.push(type);
      return { success: true };
    });

    const typed: string[] = [];
    spyOn(herdr, "agentPrompt").mockImplementation(async (_t, text) => { typed.push(text); });
    spyOn(herdr, "paneSendText").mockImplementation(async (_p, text) => { typed.push(text); });

    const submitText = createSubmitText({
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(),
      terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 5_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 10, DRAFT_CLEAR_POLL_MS: 5, SUBMIT_DELAY_MS: 0,
    });
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [pane] }),
      omo: { sessionOf: () => ({ sessionId: "session-A", cwd: "/w" }) },
      SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "/efforts high", payload: "/efforts high", delivery: "immediate",
    } as never);

    expect(liveSession).toBe("session-B");
    expect(controlCalls).toEqual(["get_available_thinking_levels"]);
    expect(typed).toEqual([]);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
  });

  it("#6665: parses a live Pi dialog above a compact meter and rejects it once a new input prompt appears below the meter", () => {
    const liveScreen = [
      "Run shell command?",
      "",
      "  → Yes",
      "    No",
      "↑↓ navigate  enter select  escape/ctrl+c cancel",
      "~/app • 1.2k/200k (0.6%)",
    ].join("\n");
    const staleScreen = `${liveScreen}\n❯ next`;
    expect(parsePrompt("pi", liveScreen)).not.toBeNull();
    expect(parsePrompt("pi", staleScreen)).toBeNull();
  });

  it("#6691: verifies both the conversation and input focus around the last lookup", async () => {
    const root = mkdtempSync(join(tmpdir(), "codex-queued-guard-"));
    const home = join(root, "codex");
    const rolloutA = join(home, "sessions", "rollout-a.jsonl");
    const rolloutB = join(home, "sessions", "rollout-b.jsonl");
    const said = "The training data is split by date, so evaluation stays clean.";
    const collapsed = `\n• ${said}\n\n• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n  GPT-6-Sol xhigh · ~/lab · Context 97% left\n`;
    const openMenu = (at: number) => `\n• ${said}\n• Queued follow-up inputs\n  1 of 1\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    const item = (payload: unknown) => `${JSON.stringify({ type: "response_item", payload })}\n`;
    const ask = (call: string) => item({ type: "function_call", name: "request_user_input_async", call_id: call, arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) });
    try {
      mkdirSync(join(home, "sessions"), { recursive: true });
      writeFileSync(rolloutA, `${JSON.stringify({ type: "session_meta", payload: { id: "thread-a", source: "cli" } })}\n${item({ type: "message", role: "assistant", content: [{ type: "output_text", text: said }] })}${ask("call_1")}`);
      writeFileSync(rolloutB, `${JSON.stringify({ type: "session_meta", payload: { id: "thread-b", source: "cli" } })}\n${item({ type: "message", role: "assistant", content: [{ type: "output_text", text: said }] })}${ask("call_2")}`);

      let activeScreen = collapsed;
      let activeRollout = rolloutA;
      let pathReads = 0;
      let moveCursorAt = 0;
      let switchRolloutAt = 0;
      let screenReads = 0;

      spyOn(codexMod, "paneCodexHomePlaced").mockResolvedValue({ placed: true, home });
      spyOn(codexMod, "codexTranscriptPath").mockImplementation(async () => {
        pathReads++;
        if (pathReads === moveCursorAt) activeScreen = openMenu(1);
        return { path: activeRollout } as Awaited<ReturnType<typeof codexMod.codexTranscriptPath>>;
      });
      spyOn(herdr, "paneRead").mockImplementation(async () => {
        screenReads++;
        if (screenReads === switchRolloutAt) activeRollout = rolloutB;
        return { text: activeScreen } as Awaited<ReturnType<typeof herdr.paneRead>>;
      });

      const read = await readKnownPrompt("p", { cwd: root, agent_status: "working", agent_session: null }, "codex", home);
      expect(read.prompt).not.toBeNull();
      const queued = parsedByPublicPrompt.get(read.prompt!)!;
      const menu = parsePrompt("codex", openMenu(0))!;
      expect(menu.responder).toBe("codex-async-question");

      const check = ({ switchAt = 0, moveAt = 0 } = {}) => {
        activeScreen = openMenu(0);
        activeRollout = rolloutA;
        pathReads = screenReads = 0;
        switchRolloutAt = switchAt;
        moveCursorAt = moveAt;
        return queuedQuestionCurrent("p", queued, { menu, cursor: 0 });
      };
      expect(await check()).toBe(true);
      const views = screenReads;
      expect(views).toBeGreaterThan(0);
      for (let switchAt = 1; switchAt <= views; switchAt++) expect(await check({ switchAt })).toBe(false);
      expect(await check({ moveAt: 2 })).toBe(false);
      expect(await check({ moveAt: 3 })).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps ambiguous fallback Enter timeouts uncertain under command_key instead of returning FALLBACK_ENTER_WITHHELD_MESSAGE", async () => {
    const pane = { pane_id: "p", terminal_id: "t1", agent: null, agent_status: "idle", agent_session: null, cwd: "/w" };
    let enterBehavior: "timeout" | "cancelled" = "timeout";
    const writes: string[] = [];

    spyOn(herdr, "paneGet").mockResolvedValue(pane as never);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41000, name: "bash", argv: ["/bin/bash"] }],
    } as never);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "agentPrompt").mockRejectedValue(new herdr.HerdrError("agent_not_found", "no agent", true));
    spyOn(herdr, "paneSendText").mockImplementation(async (_id, text, _sock, guard, confirm) => {
      if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
      writes.push(`paste:${text}`);
    });
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_id, keys, _sock, guard, confirm) => {
      if (enterBehavior === "cancelled") {
        throw new herdr.HerdrError("cancelled", "withheld before handoff");
      }
      if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
      writes.push(`keys:${keys.join(",")}`);
      throw new herdr.HerdrError("timeout", "herdr pane.send_keys timed out after 10000ms");
    });

    const submitText = createSubmitText({
      options: { submitDelayMs: 0 }, attachments: new Map(), lastTyped: new Map(),
      terminalAttach: async () => true, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
      DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 1,
    });
    const { owner, frames } = makeOwner();
    owner.data.commandBrowser = "browser-1";
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [pane] }),
      omo: { sessionOf: () => null },
      SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    const commandKey = "11111111-1111-4111-8111-111111111111";
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "deploy", payload: "deploy", delivery: "immediate", command_key: commandKey,
    } as never);
    const firstReply = frames.find((f) => f.type === "submit-result" && f.id === 1);
    expect(firstReply).toMatchObject({ ok: false, code: "timeout" });
    expect(firstReply?.message).not.toBe(FALLBACK_ENTER_WITHHELD_MESSAGE);
    expect(writes).toEqual(["paste:deploy", "keys:Enter"]);

    // Unchanged retry with the same command_key must replay the cached timeout fault rather than re-pasting/re-executing.
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 2, pane_id: "p", text: "deploy", payload: "deploy", delivery: "immediate", command_key: commandKey,
    } as never);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 2)).toMatchObject({ ok: false, code: "timeout" });
    expect(writes).toEqual(["paste:deploy", "keys:Enter"]);

    // Control: when Enter is provably withheld before handoff (cancelled), submit_partial + FALLBACK_ENTER_WITHHELD_MESSAGE is returned.
    enterBehavior = "cancelled";
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 3, pane_id: "p", text: "deploy", payload: "deploy", delivery: "immediate", command_key: "22222222-2222-4222-8222-222222222222",
    } as never);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 3)).toMatchObject({
      ok: false, code: "submit_partial", message: FALLBACK_ENTER_WITHHELD_MESSAGE,
    });
  });

  it("rejects busy Windows shells (non-console descendants or unreadable process table) at admission and transport confirm", async () => {
    const shellRow = { pid: 41000, parent: 1, path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", commandLine: "powershell.exe", started: 1000 };
    const conhostRow = { pid: 41001, parent: 41000, path: "C:\\Windows\\System32\\conhost.exe", commandLine: "conhost.exe", started: 1001 };
    const childRow = { pid: 41002, parent: 41000, path: "C:\\Program Files\\nodejs\\node.exe", commandLine: "node.exe agent.js", started: 1002 };

    // Unit checks on windowsShellIdle directly.
    expect(await windowsShellIdle(41000, undefined, "win32", async () => [shellRow, conhostRow])).toBe(true);
    expect(await windowsShellIdle(41000, undefined, "win32", async () => [shellRow, conhostRow, childRow])).toBe(false);
    expect(await windowsShellIdle(41000, undefined, "win32", async () => [])).toBe(false);
    expect(await windowsShellIdle(41000, undefined, "win32", async () => [conhostRow])).toBe(false);

    // End-to-end admission + transport confirmation with simulated win32 platform.
    const platformDesc = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
    try {
      const pane = { pane_id: "p", terminal_id: "t1", agent: null, agent_status: "idle", agent_session: null, cwd: "C:\\work" };
      let rows = [shellRow, conhostRow, childRow];
      const writes: string[] = [];

      spyOn(windowsProcesses, "windowsProcessTable").mockImplementation(async () => rows);
      spyOn(herdr, "paneGet").mockResolvedValue(pane as never);
      spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as never);
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({
        pane_id: "p", shell_pid: 41000,
        foreground_processes: [{ pid: 41000, name: "powershell.exe", argv: ["powershell.exe", "-NoExit", "-Command", "$global:__hc_prompt = $function:prompt;"] }],
      } as never);
      spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
      spyOn(herdr, "agentPrompt").mockRejectedValue(new herdr.HerdrError("agent_not_found", "no agent", true));
      spyOn(herdr, "paneSendText").mockImplementation(async (_id, text, _sock, guard, confirm) => {
        // Simulate a child process starting below PowerShell after admission, right before transport confirm.
        rows = [shellRow, conhostRow, childRow];
        if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
        writes.push(`paste:${text}`);
      });
      spyOn(herdr, "paneSendKeys").mockImplementation(async () => { writes.push("Enter"); });

      const submitText = createSubmitText({
        options: { submitDelayMs: 0 }, attachments: new Map(), lastTyped: new Map(),
        terminalAttach: async () => true, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
        DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 1,
      });
      const { owner, frames } = makeOwner();
      const { serialize } = makeSerializer();
      const delivery = createPendingDelivery({
        options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
        sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
        submitText, authorizeSocket: () => {},
        clientSnapshot: async () => ({ panes: [pane] }),
        omo: { sessionOf: () => null },
        SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
      } as unknown as Parameters<typeof createPendingDelivery>[0]);

      // Case 1: Busy at admission -> refused before any write.
      await delivery.pendingFrames.submit(owner as never, {
        type: "submit", id: 1, pane_id: "p", text: "echo hi", payload: "echo hi", delivery: "immediate",
      } as never);
      expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(writes).toEqual([]);

      // Case 2: Idle at admission, then node.exe spawns before transport confirm -> refused at transport boundary!
      rows = [shellRow, conhostRow];
      await delivery.pendingFrames.submit(owner as never, {
        type: "submit", id: 2, pane_id: "p", text: "echo hi", payload: "echo hi", delivery: "immediate",
      } as never);
      expect(frames.find((f) => f.type === "submit-result" && f.id === 2)).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(writes).toEqual([]);
    } finally {
      Object.defineProperty(process, "platform", platformDesc);
    }
  });

  it("rejects Windows OmO sends when omo.sessionOf switches or clears after admission", async () => {
    const platformDesc = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
    try {
      const pane = { pane_id: "p", terminal_id: "t1", agent: "omo", agent_status: "idle", agent_session: null, cwd: "C:\\work" };
      let displayedSession: { sessionId: string; cwd: string } | null = { sessionId: "session-A", cwd: "C:\\work" };
      let nextDuringConfirm: { sessionId: string; cwd: string } | null = { sessionId: "session-B", cwd: "C:\\work" };
      const writes: string[] = [];

      spyOn(herdr, "paneGet").mockResolvedValue(pane as never);
      spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as never);
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({
        pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "omo.exe", argv: ["omo.exe"] }],
      } as never);
      spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
      spyOn(omoMod, "heldOmoProcess").mockResolvedValue(null);
      spyOn(omoMod, "omoForegroundSession").mockResolvedValue({ state: "none" });
      spyOn(herdr, "agentPrompt").mockImplementation(async (_id, text, _sock, guard, _hand, confirm) => {
        displayedSession = nextDuringConfirm;
        if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
        writes.push(`prompt:${text}`);
      });
      spyOn(herdr, "paneSendText").mockImplementation(async (_id, text, _sock, guard, confirm) => {
        if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
        writes.push(`paste:${text}`);
      });

      const submitText = createSubmitText({
        options: { submitDelayMs: 0 }, attachments: new Map(), lastTyped: new Map(),
        terminalAttach: async () => true, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
        DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 1,
      });
      const { owner, frames } = makeOwner();
      const { serialize } = makeSerializer();
      const delivery = createPendingDelivery({
        options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
        sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
        submitText, authorizeSocket: () => {},
        clientSnapshot: async () => ({ panes: [pane] }),
        omo: { sessionOf: () => displayedSession },
        SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
      } as unknown as Parameters<typeof createPendingDelivery>[0]);

      // Case 1: OmO switches session-A -> session-B during transport confirm.
      await delivery.pendingFrames.submit(owner as never, {
        type: "submit", id: 1, pane_id: "p", text: "hi", payload: "hi", delivery: "immediate",
      } as never);
      expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(writes).toEqual([]);

      // Case 2: OmO tracker loses session-A -> null during transport confirm.
      displayedSession = { sessionId: "session-A", cwd: "C:\\work" };
      nextDuringConfirm = null;
      await delivery.pendingFrames.submit(owner as never, {
        type: "submit", id: 2, pane_id: "p", text: "hi", payload: "hi", delivery: "immediate",
      } as never);
      expect(frames.find((f) => f.type === "submit-result" && f.id === 2)).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(writes).toEqual([]);
    } finally {
      Object.defineProperty(process, "platform", platformDesc);
    }
  });

  it("withholds Agy steering alt+m when a draft is typed during writer.targetGuard.confirm()", async () => {
    const pane = { pane_id: "p", terminal_id: "t1", agent: "agy", agent_status: "working", agent_session: null, cwd: "/w" };
    const cleanQueuedScreen = [
      "Thinking…",
      "▸ follow up (alt+m to send immediately)",
      "────────────────────────",
      "> ",
      "────────────────────────",
    ].join("\n");
    const dirtyDraftScreen = [
      "Thinking…",
      "▸ follow up (alt+m to send immediately)",
      "────────────────────────",
      "> user typed draft during confirm",
      "────────────────────────",
    ].join("\n");
    expect(agySteeringPending(cleanQueuedScreen, "follow up")).toBe(true);
    expect(agySteeringPending(dirtyDraftScreen, "follow up")).toBe(false);

    let screen = cleanQueuedScreen;
    let enterSent = false;
    let inAltMConfirm = false;
    let altMAttempted = false;
    const keysSent: string[] = [];

    spyOn(agySelection, "agySelection").mockResolvedValue("agy-sel-1");
    spyOn(agyStore, "agyVisit").mockReturnValue("visit-1");
    spyOn(agyStore, "agyOwnsPane").mockReturnValue(true);
    spyOn(herdr, "paneGet").mockResolvedValue(pane as never);
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => {
      // Simulate another client typing a draft into Agy's composer while alt+m's targetGuard.confirm() awaits stillInFront!
      if (inAltMConfirm) screen = dirtyDraftScreen;
      return { pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "agy", argv: ["agy"] }] } as never;
    });
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen } as never));
    spyOn(herdr, "paneSendText").mockImplementation(async (_id, _text, _sock, guard, confirm) => {
      if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
    });
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_id, keys, _sock, guard, confirm) => {
      if (keys.includes("alt+m")) {
        altMAttempted = true;
        inAltMConfirm = true;
      }
      try {
        if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
      } finally {
        inAltMConfirm = false;
      }
      if (keys.includes("Enter")) enterSent = true;
      keysSent.push(...keys);
    });

    const submitText = createSubmitText({
      options: { submitDelayMs: 0 }, attachments: new Map(), lastTyped: new Map(),
      terminalAttach: async () => true, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
      DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 1,
    });
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [pane] }),
      omo: { sessionOf: () => null },
      SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    // Hold the message first, then trigger explicit Send now ("steer").
    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "follow up", payload: "follow up", delivery: "hold",
    } as never);
    const heldReply = frames.find((f) => f.type === "submit-result" && f.id === 1);
    const heldId = (heldReply?.pending as { id: string } | undefined)?.id ?? "";
    expect(heldId).not.toBe("");

    await delivery.pendingFrames["pending-action"](owner as never, {
      type: "pending-action", id: 2, pane_id: "p", pending_id: heldId, action: "steer",
    } as never);

    expect(enterSent).toBe(true);
    expect(altMAttempted).toBe(true);
    expect(keysSent).not.toContain("alt+m");
    expect(frames.find((f) => f.type === "pending-result" && f.id === 2)).toMatchObject({ ok: false, code: "submit_changed" });
  });

  for (const scenario of ["stable", "replaced", "expired before paste", "expired after paste"]) it.skipIf(process.platform === "win32")(`#6654: rechecks a shell with the same PID at paste time (${scenario})`, async () => {
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(now);
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    const currentPid = 41000;
    let program = "bash";
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: currentPid, name: program, argv: [program] }],
    }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(herdr, "paneGet").mockResolvedValue({
      pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: null, agent_status: "idle", focused: false, revision: 0,
    } as Awaited<ReturnType<typeof herdr.paneGet>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "$ \n" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    const writes: string[] = [];
    spyOn(herdr, "agentGet").mockRejectedValue(new herdr.HerdrError("agent_not_found", "no agent"));
    spyOn(herdr, "agentPrompt").mockRejectedValue(new herdr.HerdrError("agent_not_found", "no agent"));
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _sock, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(keys.join(",") + ":" + program);
    });
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard, confirm) => {
      if (scenario === "replaced") program = "node";
      if (scenario === "expired before paste") clock.mockReturnValue(now + 5001);
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(`paste:${text}:${program}`);
      if (scenario === "expired after paste") clock.mockReturnValue(now + 5001);
    });

    const submitText = createSubmitText({
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(),
      terminalAttach: async () => true,
      SUBMIT_DEADLINE_MS: 5_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 10, DRAFT_CLEAR_POLL_MS: 5, SUBMIT_DELAY_MS: 0,
    });
    const { owner, frames } = makeOwner();
    const { serialize } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: null, agent_status: "idle", focused: false, revision: 0 }] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    await delivery.pendingFrames.submit(owner as never, {
      type: "submit", id: 1, pane_id: "p", text: "do work", payload: "do work", delivery: "immediate",
    } as never);
    if (scenario === "stable" || scenario === "expired after paste") {
      expect(writes).toEqual(["paste:do work:bash", "Enter:bash"]);
      expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({ ok: true });
      return;
    }
    expect(writes).toEqual([]);
    expect(frames.find((f) => f.type === "submit-result" && f.id === 1)).toMatchObject({
      ok: false, code: scenario === "replaced" ? "pending_target_changed" : "submit_timeout",
    });
  });

  it("#6667: Send now stays unconfirmed when Agy goes idle after Enter with a partial log", async () => {
    const BAR = "─".repeat(40);
    const root = mkdtempSync(join(tmpdir(), "agy-partial-"));
    const path = join(root, "log.jsonl");
    writeFileSync(path, '{"step_index":0');
    spyOn(agyStore, "resolveAgyStore").mockResolvedValue({ root, session: "s", path, pid: 41001, started: "1000" });
    spyOn(agyStore, "agyVisit").mockReturnValue("v1");
    spyOn(agySelection, "agySelection").mockResolvedValue("v1");
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "agy", argv: ["agy"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);

    let entered = false;
    const typed: string[] = [];
    spyOn(herdr, "paneRead").mockImplementation(async () => {
      if (!entered) return { text: `● Running\n${BAR}\n>\n${BAR}\n` } as Awaited<ReturnType<typeof herdr.paneRead>>;
      return { text: `${BAR}\n>\n${BAR}\n` } as Awaited<ReturnType<typeof herdr.paneRead>>;
    });
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      typed.push(`paste:${text}`);
    });
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _sock, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      typed.push(keys.join(","));
      if (keys.includes("Enter")) entered = true;
    });

    const { owner, frames } = makeOwner();
    const { serialize, settled } = makeSerializer();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
      submitText: async () => {}, authorizeSocket: () => {},
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: entered ? "idle" : "working", focused: false, revision: 0 }] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    } as unknown as Parameters<typeof createPendingDelivery>[0]);

    try {
      delivery.pending.status("p", "working");
      await delivery.pendingFrames.submit(owner as never, {
        type: "submit", id: 1, pane_id: "p", text: "X", payload: "X", delivery: "queue",
      } as never);
      const row = delivery.pending.list(owner as never, "p")[0]!;
      await delivery.pendingFrames["pending-action"](owner as never, {
        type: "pending-action", id: 2, pane_id: "p", pending_id: row.id, action: "steer",
      } as never);
      await settled();
      expect(typed).toContain("Enter");
      expect(typed).not.toContain("alt+m");
      expect(frames.find((f) => f.type === "pending-result" && f.id === 2)).toMatchObject({ ok: false, code: "submit_changed" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// The synchronous gate a Pi write passes right before each paste and Enter (after the last asynchronous check, with nothing
// awaited in between) reads the message's shared pin too: a loss another send recorded after this send arrived stops it.
describe("the Pi write gate and the shared pin's loss", () => {
  const gate = (since: number | undefined, lostAt: number) => {
    const identity = { agent: "pi", terminalId: "p", session: null, ...(since === undefined ? {} : { piSince: since }),
      piSession: { path: "/s.jsonl", named: "/s.jsonl", fileIdentity: "1:1", lostAt } };
    const writer = createTargetWriter("pending", undefined, "p", identity, {
      omoSessionOf: () => null, verifyLiveOmoOwner: async () => true, stillInFront: async () => {},
    });
    const guard = writer.kind === "ovis" ? writer.targetGuard : undefined;
    if (!guard?.stillCurrent) throw new Error("no write gate");
    return { stillCurrent: guard.stillCurrent, refusal: guard.refusal };
  };
  it.each([
    ["a send (Send now, or a resend) that arrived before the loss", 10, 20, false],
    ["a queued write with no arrival of its own", undefined, 20, false],
    ["a send that arrived after the loss", 30, 20, true],
  ] as const)("%s: the gate lets it write only if it arrived after the loss", (_case, since, lostAt, passes) => {
    const guard = gate(since, lostAt);
    expect(guard.stillCurrent()).toBe(passes);
    if (!passes) expect(guard.refusal?.()).toMatchObject({ code: "pending_target_changed" });
  });
});

it("tags the refusal of a Pi write that has no pinned session", async () => {
  const identity = { agent: "pi", terminalId: "p", session: null };
  const writer = createTargetWriter("pending", undefined, "p", identity, {
    omoSessionOf: () => null, verifyLiveOmoOwner: async () => true, stillInFront: async () => {},
  });
  const guard = writer.kind === "ovis" ? writer.targetGuard : undefined;
  if (!guard?.confirm) throw new Error("no confirm");
  expect(await guard.confirm()).toBe(false);
  expect(guard.refusal?.()).toMatchObject({ code: "input_not_ready", check: "pi-session-unpinned" });
});

describe("the check behind a refused arrival", () => {
  const refused = (run: () => void): unknown => { try { run(); } catch (error) { return error; } return undefined; };
  const arrival = (over: Partial<SubmittedTarget>): SubmittedTarget => ({ paneId: "p", agyOwned: false, agyVisit: 0, codexServedAtArrival: false, codexSelection: null, omoDisplayedSession: null, ...over }) as SubmittedTarget;

  it("tells Codex, Agy and OmO refusals apart", () => {
    const checks = [
      refused(() => verifyCodexArrival(arrival({ codexServedAtArrival: true, codexSelection: "a" }), { agent: "codex", codexSelection: "b" })),
      refused(() => verifyCodexArrival(arrival({}), { agent: "codex", codexSelection: "b" })),
      refused(() => verifyOmoArrival(arrival({ omoDisplayedSession: "s1" }), { agent: "omo", omoSession: "s2" })),
      refused(() => verifyOmoArrival(arrival({ omoDisplayedSession: "s1" }), { agent: "claude", omoSession: undefined })),
      refused(() => verifyAgyArrival(arrival({ agyOwned: true }), { agent: "claude" })),
    ].map((error) => (error as { code: string; check?: string }));
    expect(checks.map((error) => error.code)).toEqual(Array(5).fill("pending_target_changed"));
    expect(checks.map((error) => error.check)).toEqual([
      "codex-arrival-selection-changed", "codex-arrival-unexpected-selection", "omo-arrival-session-changed", "omo-arrival-agent-changed", "agy-owned-agent-changed",
    ]);
  });
});
