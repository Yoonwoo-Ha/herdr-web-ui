/**
 * Structural regression tests for the unified target-identity guard (core/target-guard.ts,
 * terminal/input-controller.ts, agents/agy/agy-store.ts, agents/codex/codex-steering.ts,
 * panes/prompt-read.ts, dialogs/live.ts).
 *
 * Covers the recurring check-then-write / guard-bypass bug class across:
 * #6671, #6646, #6647, #6651, #6654, #6659, #6667, #6691, #6665.
 */
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as herdr from "../herdr/client.ts";
import * as processStart from "../platform/process-start.ts";
import * as processEnv from "../platform/process-env.ts";
import * as windowsProcesses from "../platform/windows-processes.ts";
import { recentProcessTable } from "../agents/common/agent-processes.ts";
import { AGENT_CATALOG } from "../../../packages/protocol/agent-catalog.ts";
import { FALLBACK_ENTER_WITHHELD_MESSAGE, NO_AGENT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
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
import { connectionData, type Client } from "./connections.ts";
import { holdingCore, PAINTS } from "./holding-core.fake.ts";
import { createSubmitText } from "./composer.ts";
import { AGENT_NOT_READY, TARGET_CHANGED } from "./pending-dispatch.ts";
import { createPendingDelivery, type Frame } from "./pending.ts";
import { claudeGeneration, forgetAbsentClaudePanes } from "../agents/claude/claude-selection.ts";
import { observeClaude } from "../agents/claude/claude-generation.ts";
import { captureSubmittedTarget, createTargetWriter, isKnownShellForeground, onlyShellInFront, TARGET_CHANGED_FAULT, verifyAgyArrival, verifyCodexArrival, verifyOmoArrival, windowsShellIdle, type SubmittedTarget } from "./target-guard.ts";

afterEach(() => {
  mock.restore();
});

/** What a run of a test on Windows asks for the processes below a pane's shell: none. */
const nothingBelow = (program: string) => spyOn(windowsProcesses, "windowsProcessTable").mockResolvedValue([{ pid: 41000, parent: 1, path: null, commandLine: program }]);

const FACTS = {
  attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true,
  claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80,
};

function submission({ attach = false, clearWait = 10, clearPoll = 5, omoEvidenceMs = undefined as number | undefined } = {}) {
  return createSubmitText({
    options: { submitDelayMs: 0, ...(omoEvidenceMs === undefined ? {} : { omoEvidenceMs }) }, lastTyped: new Map(), attachments: new Map(),
    terminalAttach: async () => attach, SUBMIT_DEADLINE_MS: 5_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    DRAFT_CLEAR_WAIT_MS: clearWait, DRAFT_CLEAR_POLL_MS: clearPoll,
  });
}

function makeDelivery({
  paneId = "p", clientSnapshot, submitText = async () => {}, omo = { sessionOf: () => null }, deadline = 5_000,
}: {
  paneId?: string;
  clientSnapshot: () => Promise<{ panes: unknown[] }>;
  submitText?: ReturnType<typeof createSubmitText> | ((pane: string, text: string) => Promise<void>);
  omo?: { sessionOf: () => { sessionId: string; cwd: string } | null };
  deadline?: number;
}) {
  const frames: Array<Record<string, unknown>> = [];
  const owner = {
    data: connectionData({ deviceId: "dev1", readOnly: false }),
    getBufferedAmount: () => 0,
    send: (raw: string) => { frames.push(JSON.parse(raw) as Record<string, unknown>); return 1; },
  } as unknown as Client;
  owner.data.attached.set(paneId, { keepSize: false });
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(_pane: string, run: () => T | Promise<T>): Promise<T> => {
    const next = tail.catch(() => {}).then(run);
    tail = next;
    return next;
  };
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
    sight: () => ({ facts: () => FACTS, write: () => {} }), serialize, lastTyped: new Map(),
    submitText, authorizeSocket: () => {}, clientSnapshot, omo,
    SUBMIT_DEADLINE_MS: deadline, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  } as unknown as Parameters<typeof createPendingDelivery>[0]);
  const submit = (id: number, text: string, options: Pick<Frame<"submit">, "delivery" | "command_key" | "agent_only" | "typed"> = {}) =>
    delivery.pendingFrames.submit(owner, { type: "submit", id, pane_id: paneId, text, payload: text, delivery: "immediate", ...options });
  const result = (id: number) => frames.find((frame) => frame.type === "submit-result" && frame.id === id);
  const steer = (pending_id: string) => delivery.pendingFrames["pending-action"](owner, {
    type: "pending-action", id: 2, pane_id: paneId, pending_id, action: "steer",
  });
  const steerResult = () => frames.find((frame) => frame.type === "pending-result" && frame.id === 2);
  const queueAndSteer = async (text: string) => {
    delivery.pending.status(paneId, "working");
    await submit(1, text, { delivery: "queue" });
    await steer(delivery.pending.list(owner, paneId)[0]!.id);
    await tail.catch(() => {});
  };
  return { owner, submit, result, serialize, settled: () => tail.catch(() => {}), steer, steerResult, queueAndSteer };
}

describe("Unified target guard: arrival capture & transport-boundary enforcement", () => {
  it("#6654: refuses immediate Chat send where herdr names no agent: to an unknown program (bare node) and to a known shell, which takes only the terminal's own line", async () => {
    expect(isKnownShellForeground({ pane_id: "p", shell_pid: 100, foreground_processes: [{ pid: 200, name: "node", argv: ["node"] }] }, 200)).toBe(false);
    expect(isKnownShellForeground({ pane_id: "p", shell_pid: 100, foreground_processes: [{ pid: 100, name: "bash", argv: ["bash"] }] }, 100)).toBe(true);

    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    let fg: { pid: number; name: string; argv: string[] } = { pid: 41001, name: "node", argv: ["node"] };
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({
      pane_id: "p", shell_pid: 41000, foreground_processes: [fg],
    }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);

    const submitted: string[] = [];
    const { submit, result } = makeDelivery({
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: null, agent_status: "idle", focused: false, revision: 0 }] }),
      submitText: async (_pane: string, text: string) => { submitted.push(text); },
    });

    // Bare node with no agent label must refuse with pending_target_changed and zero writes.
    await submit(1, "hello");
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(submitted).toEqual([]);

    fg = { pid: 41000, name: "bash", argv: ["bash"] };
    nothingBelow("bash");
    await submit(2, "echo no");
    expect(result(2)).toMatchObject({ ok: false, code: "agent_not_ready" });
    expect(submitted).toEqual([]);
    await submit(3, "echo ok", { typed: true });
    expect(result(3)).toMatchObject({ ok: true });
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

    const { submit, result } = makeDelivery({
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "codex", agent_status: "idle", focused: false, revision: 0 }] }),
      submitText: submission(),
    });

    await submit(1, "do work");
    expect(writes).toEqual([]);
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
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

    const { submit, result } = makeDelivery({
      clientSnapshot: async () => ({ panes: [pane()] }),
      submitText: submission(),
    });

    // Case 1: Image-path message (/tmp/probe.png) with a null token after disconnect must be refused!
    currentSelection = null;
    await submit(1, "check /tmp/probe.png");
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(writes).toEqual([]);

    // Case 2: Image-path message whose Codex thread switches DURING foreground validation must be refused!
    currentSelection = { selection: "sel-A", threadId: "thread-A" };
    switchDuringConfirm = true;
    await submit(2, "check /tmp/probe.png");
    expect(result(2)).toMatchObject({ ok: false, code: "pending_target_changed" });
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
    const prompted = spyOn(herdr, "agentPrompt").mockResolvedValue(undefined);
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _socket, guard, confirm) => {
      // Holder switches from A to B during screen/attach window before write lands.
      liveSession = "session-B";
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(text);
    });

    const { submit, result } = makeDelivery({
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "omo", agent_status: "idle", focused: false, revision: 0 }] }),
      submitText: submission(),
      omo: { sessionOf: () => ({ sessionId: "session-A", cwd: "/w" }) },
    });

    await submit(1, "message for A only", { agent_only: true });
    expect(liveSession).toBe("session-B");
    expect(writes).toEqual([]);
    expect(prompted).not.toHaveBeenCalled();
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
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

    const { submit, result } = makeDelivery({
      clientSnapshot: async () => {
        // Simulate due tracker refresh updating displayed session from A -> B during snapshot!
        displayed = "session-B";
        return { panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "omo", agent_status: "working", focused: false, revision: 0 }] };
      },
      omo: { sessionOf: () => ({ sessionId: displayed, cwd: "/w" }) },
    });

    await submit(1, "for A", { delivery: "queue" });
    const reply = result(1) as { ok?: boolean; pending?: { state: string; error?: { code: string } } };
    expect(reply.ok).toBe(true);
    // Must be held (never silently bound to B), even on Windows!
    expect(reply.pending?.state).toBe("held");
    expect(reply.pending?.error?.code).toBe("pending_target_changed");
  });

  it("#6651 (AGENT-GAP): fails closed on transitional no-agent snapshot while Agy owns pane, but allows new sends after Agy exits to another agent or shell", () => withTempDir("agy-reuse-", async (root) => {
    const session = "00000000-0000-4000-8000-000000000009";
    const presenceDir = join(root, "presence");
    const logsDir = join(root, "brain", session, ".system_generated", "logs");
    const lockPath = join(presenceDir, `${session}.lock`);
    const ledgerPath = join(logsDir, "transcript_full.jsonl");
    const paneId = `p-reuse-${crypto.randomUUID()}`;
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
  }));

  it.if(process.platform === "linux" || process.platform === "darwin")("takes a first message of a pane never visited, and not one that waited while an Agy there held a conversation and began anew", () => withTempDir("agy-cold-", async (root) => {
    const lock = join(root, "presence", "00000000-0000-4000-8000-000000000009.lock");
    mkdirSync(join(root, "presence"));
    writeFileSync(lock, "");
    let held: string[] = [];
    spyOn(herdr, "paneProcessInfo").mockImplementation(async (paneId) => ({
      pane_id: paneId, shell_pid: 1000, foreground_processes: [{ pid: process.pid, name: "agy", argv: ["agy"] }],
    }) as unknown as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(agyPresence, "heldPaths").mockImplementation(async () => held);
    spyOn(agyPresence, "processIdentity").mockReturnValue({ started: "1000" } as ReturnType<typeof agyPresence.processIdentity>);
    const arrive = async (paneId: string, waited: () => Promise<unknown>) => {
      const submitted = captureSubmittedTarget(paneId, false, () => null, false);
      expect(submitted.agyVisit).toBeUndefined();
      await waited();
      held = [];
      expect(await agyStore.resolveAgyStore({ agent: "agy", pane_id: paneId })).toBeNull();
      return () => verifyAgyArrival(submitted, { agent: "agy", agySelection: `unwritten:agy:${paneId}:${process.pid}:1000` });
    };
    expect(await arrive("p-agy-cold", async () => {})).not.toThrow();
    expect(await arrive("p-agy-left", async () => {
      held = [lock];
      expect(await agyStore.resolveAgyStore({ agent: "agy", pane_id: "p-agy-left" })).not.toBeNull();
    })).toThrow(/terminal or agent session changed/);
  }));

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

    const { submit, result, serialize } = makeDelivery({
      clientSnapshot: async () => ({ panes: [pane()] }),
      submitText: submission(),
    });

    // Hold the pane lane busy while the image-path frame arrives on thread A, then switch to thread B before releasing.
    const gate = Promise.withResolvers<void>();
    const blocker = serialize("p", () => gate.promise);
    const pendingSubmit = submit(1, "inspect /tmp/probe.png");
    currentSelection = { selection: "sel-B", threadId: "thread-B" };
    gate.resolve();
    await Promise.all([blocker, pendingSubmit]);

    expect(writes).toEqual([]);
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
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

    const { queueAndSteer, steerResult } = makeDelivery({
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: "working", focused: false, revision: 0 }] }),
    });

    await queueAndSteer("queued for visit-1");

    expect(writes).toEqual([]);
    expect(steerResult()).toMatchObject({ ok: false, code: "pending_target_changed" });
  });

  it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("#6651 (LEDGER-ABA): mints a new Agy visit when transcript inode is swapped A -> B -> A", () => withTempDir("agy-aba-", async (root) => {
    const session = "00000000-0000-4000-8000-000000000001";
    const presenceDir = join(root, "presence");
    const logsDir = join(root, "brain", session, ".system_generated", "logs");
    const lockPath = join(presenceDir, `${session}.lock`);
    const ledgerPath = join(logsDir, "transcript_full.jsonl");
    const backupA = join(logsDir, "backup-a.jsonl");
    const otherB = join(logsDir, "other-b.jsonl");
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
  }));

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

    const { queueAndSteer, steerResult } = makeDelivery({
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: "working", focused: false, revision: 0 }] }),
      deadline: 45_000,
    });

    await queueAndSteer("X");
    expect(typed).not.toContain("alt+m");
    expect(steerResult()).toMatchObject({ ok: false, code: "agy_send_now_queued" });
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

    const { submit, result, serialize } = makeDelivery({
      clientSnapshot: async () => ({ panes: [pane()] }),
      submitText: submission(),
    });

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
      const { submit, result } = makeDelivery({
        paneId,
        clientSnapshot: async () => ({ panes: [{ pane_id: paneId, terminal_id: paneId, workspace_id: "w", tab_id: "t", agent: "codex", agent_status: "idle", focused: false, revision: 0 }] }),
        submitText: async (_pane: string, text: string) => { submitted.push(text); },
      });

      // Unexpected OS error (EACCES) during arrival capture must produce a correlated submit-result refusal, never throw uncaught.
      mode = "eacces";
      await submit(1, "hi");
      expect(result(1)).toMatchObject({ ok: false });
      expect(submitted).toEqual([]);

      // ENOENT (process exited on Linux) must clear Agy ownership and let the replacement Codex send succeed!
      mode = "enoent";
      await submit(2, "hello codex");
      expect(result(2)).toMatchObject({ ok: true });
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

    const { submit, result, settled } = makeDelivery({
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "pi", agent_status: "idle", focused: false, revision: 0 }] }),
    });

    await submit(1, "for branch A");
    await settled();

    expect(writes).toEqual(["paste:\u001b[200~for branch A\u001b[201~"]);
    expect(result(1)).toMatchObject({ ok: false, code: "submit_changed" });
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
    const { submit, result, serialize } = makeDelivery({
      clientSnapshot: async () => ({
        panes: [{
          pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t",
          agent: exitedToShell ? null : "omo", agent_status: "idle", focused: false, revision: 0,
        }],
      }),
      submitText: async (_pane: string, text: string) => { submitted.push(text); }, omo: { sessionOf: () => (exitedToShell ? null : { sessionId: "session-A", cwd: "/w" }) },
    });

    nothingBelow("bash");
    const gate = Promise.withResolvers<void>();
    const blocker = serialize("p", () => gate.promise);
    // Ordinary immediate Chat message (agent_only omitted) arrives while OmO session-A is displayed.
    const pendingSubmit = submit(1, "rm -rf /tmp/demo");
    // OmO exits to bash before the lane runs!
    exitedToShell = true;
    gate.resolve();
    await Promise.all([blocker, pendingSubmit]);

    expect(submitted).toEqual([]);
    expect(result(1)).toMatchObject({ ok: false, code: "agent_not_ready" });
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

    const { submit, result, settled } = makeDelivery({
      clientSnapshot: async () => ({
        panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", cwd: "/work/project", agent: "omo", agent_status: "idle", focused: false, revision: 0 }],
      }),
      // Display tracker has no session yet before the first transcript exists.
    });

    await submit(1, "first queued msg", { delivery: "queue" });
    await settled();

    expect(result(1)).toMatchObject({ ok: true });
    expect(writes).toEqual(["paste:\u001b[200~first queued msg\u001b[201~", "Enter"]);
    expect(seenCwds.every((cwd) => cwd === "/work/project")).toBe(true);
  });

  it("knows interactive shells and herdr-core's default Windows PowerShell prompt hook from arbitrary commands", async () => {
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

    // End-to-end: an idle default herdr-core PowerShell pane takes the terminal's own line and no Chat message.
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41000, name: "powershell.exe", argv: HC_SHELL }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    nothingBelow("powershell.exe");
    const submitted: string[] = [];
    const { submit, result } = makeDelivery({
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: null, agent_status: "idle", focused: false, revision: 0 }] }),
      submitText: async (_pane: string, text: string) => { submitted.push(text); },
    });
    await submit(1, "del *");
    expect(result(1)).toMatchObject({ ok: false, code: "agent_not_ready" });
    await submit(2, "dir", { typed: true });
    expect(result(2)).toMatchObject({ ok: true });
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

    const { submit, result } = makeDelivery({
      clientSnapshot: async () => ({ panes: [pane] }),
      submitText: submission(),
      omo: { sessionOf: () => ({ sessionId: "session-A", cwd: "/w" }) },
    });

    await submit(1, "/efforts high");

    expect(liveSession).toBe("session-B");
    expect(controlCalls).toEqual(["get_available_thinking_levels"]);
    expect(typed).toEqual([]);
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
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

  it("#6691: verifies both the conversation and input focus around the last lookup", () => withTempDir("codex-queued-guard-", async (root) => {
    const home = join(root, "codex");
    const rolloutA = join(home, "sessions", "rollout-a.jsonl");
    const rolloutB = join(home, "sessions", "rollout-b.jsonl");
    const said = "The training data is split by date, so evaluation stays clean.";
    const collapsed = `\n• ${said}\n\n• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n  GPT-6-Sol xhigh · ~/lab · Context 97% left\n`;
    const openMenu = (at: number) => `\n• ${said}\n• Queued follow-up inputs\n  1 of 1\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    const item = (payload: unknown) => `${JSON.stringify({ type: "response_item", payload })}\n`;
    const ask = (call: string) => item({ type: "function_call", name: "request_user_input_async", call_id: call, arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) });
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
  }));

  it("keeps ambiguous fallback Enter timeouts uncertain under command_key instead of returning FALLBACK_ENTER_WITHHELD_MESSAGE", async () => {
    // an agent behind a wrapper: herdr names it and its agent.prompt does not find it, so the message is typed
    const pane = { pane_id: "p", terminal_id: "t1", agent: "cline", agent_status: "idle", agent_session: null, cwd: "/w" };
    let enterBehavior: "timeout" | "cancelled" = "timeout";
    const writes: string[] = [];

    spyOn(herdr, "paneGet").mockResolvedValue(pane as never);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "bash", argv: ["/bin/bash", "/opt/cline-wrapper"] }],
    } as never);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as never);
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

    const { owner, submit, result } = makeDelivery({
      clientSnapshot: async () => ({ panes: [pane] }),
      submitText: submission({ attach: true, clearWait: 0, clearPoll: 1 }),
    });
    owner.data.commandBrowser = "browser-1";

    const commandKey = "11111111-1111-4111-8111-111111111111";
    await submit(1, "deploy", { command_key: commandKey });
    const firstReply = result(1);
    expect(firstReply).toMatchObject({ ok: false, code: "timeout" });
    expect(firstReply?.message).not.toBe(FALLBACK_ENTER_WITHHELD_MESSAGE);
    expect(writes).toEqual(["paste:deploy", "keys:Enter"]);

    // Unchanged retry with the same command_key must replay the cached timeout fault rather than re-pasting/re-executing.
    await submit(2, "deploy", { command_key: commandKey });
    expect(result(2)).toMatchObject({ ok: false, code: "timeout" });
    expect(writes).toEqual(["paste:deploy", "keys:Enter"]);

    // Control: when Enter is provably withheld before handoff (cancelled), submit_partial + FALLBACK_ENTER_WITHHELD_MESSAGE is returned.
    enterBehavior = "cancelled";
    await submit(3, "deploy", { command_key: "22222222-2222-4222-8222-222222222222" });
    expect(result(3)).toMatchObject({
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
        if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
        writes.push(`paste:${text}`);
      });
      spyOn(herdr, "paneSendKeys").mockImplementation(async () => { writes.push("Enter"); });

      const { submit, result } = makeDelivery({
        clientSnapshot: async () => ({ panes: [pane] }),
        submitText: submission({ attach: true, clearWait: 0, clearPoll: 1 }),
      });

      // Case 1: Busy at admission -> refused before any write.
      await submit(1, "echo hi");
      expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(writes).toEqual([]);

      // Case 2: Idle at admission -> the shell alone, which takes no chat message.
      rows = [shellRow, conhostRow];
      await submit(2, "echo hi");
      expect(result(2)).toMatchObject({ ok: false, code: "agent_not_ready" });
      expect(writes).toEqual([]);

      // Case 3: the transport boundary asks again, and refuses a program that started below the shell since.
      rows = [shellRow, conhostRow, childRow];
      const writer = createTargetWriter("composer", undefined, "p", { agent: null, terminalId: "t1", session: null, processPid: 41000 },
        { omoSessionOf: () => null, verifyLiveOmoOwner: async () => true, stillInFront: async () => {} });
      if (writer.kind !== "ovis") throw new Error("not Ovis's writer");
      expect(await writer.targetGuard!.confirm!()).toBe(false);
      expect(writer.targetGuard!.refusal!()).toMatchObject({ code: "pending_target_changed", check: "shell-not-idle" });
    } finally {
      Object.defineProperty(process, "platform", platformDesc);
    }
  });

  /** A pane herdr names `agent` in, whose writes go to `writes` once the send's own check let them. */
  type Front = { pid: number; name: string; argv?: string[] };
  const checkedPane = (agent: string, front: () => Front | Front[]) => {
    const pane = { pane_id: "p", terminal_id: "t1", workspace_id: "w", tab_id: "t", agent, agent_status: "idle", focused: false, revision: 0 };
    const writes: string[] = [];
    const checked = async (guard?: () => boolean, confirm?: () => Promise<boolean>): Promise<void> => {
      if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
    };
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "agentGet").mockResolvedValue(pane as never);
    spyOn(herdr, "paneGet").mockResolvedValue(pane as never);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as never);
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: 41000, foreground_processes: [front()].flat() }) as never);
    spyOn(herdr, "agentPrompt").mockImplementation(async (_id, text, _sock, guard, _hand, confirm) => { await checked(guard, confirm); writes.push(`prompt:${text}`); });
    spyOn(herdr, "paneSendText").mockImplementation(async (_id, text, _sock, guard, confirm) => { await checked(guard, confirm); writes.push(`text:${text}`); });
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_id, keys, _sock, guard, confirm) => { await checked(guard, confirm); writes.push(`keys:${keys.join(",")}`); });
    return { writes, ...makeDelivery({ clientSnapshot: async () => ({ panes: [{ ...pane }] }), submitText: submission() }) };
  };

  // the shell a template's `command:` line starts lists the program it runs below it (herdr-core); a shell at its prompt lists
  // a helper of its own beside it after `exec > >(tee log)`, and still runs what is typed there
  it.skipIf(process.platform === "win32").each([
    ["a wrapper that a template's shell runs", ["/bin/sh", "-c", "cline-wrapper"], ["node", "/opt/cline-wrapper.js"], true],
    ["a shell at its prompt with a helper beside it", ["bash", "-i"], ["tee", "-a", "log"], false],
  ] as const)("sends to %s, or not, by the shell and not by what else is listed", async (_what, shell, other, sends) => {
    const { submit, result, writes } = checkedPane("cline", () => [{ pid: 41000, name: shell[0], argv: [...shell] }, { pid: 41002, name: other[0], argv: [...other] }]);
    await submit(1, "rm -r build");
    expect(result(1)).toMatchObject(sends ? { ok: true } : { ok: false, code: "agent_not_ready" });
    expect(writes).toEqual(sends ? ["prompt:rm -r build"] : []);
  });

  it("takes no agent of the catalog for a shell by its command", async () => {
    const platformDesc = Object.getOwnPropertyDescriptor(process, "platform")!;
    const shell = (program: string) => onlyShellInFront({ processPid: 41000 }, false, { pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41000, name: program, argv: [program] }] });
    spyOn(windowsProcesses, "windowsProcessTable").mockResolvedValue([{ pid: 41000, parent: 1, path: null, commandLine: "cmd.exe" }]);
    try {
      for (const platform of ["linux", "darwin", "win32"] as const) {
        Object.defineProperty(process, "platform", { configurable: true, value: platform });
        const taken: string[] = [];
        for (const command of AGENT_CATALOG.flatMap((agent) => agent.detect.binaries)) if (await shell(command)) taken.push(command);
        expect([platform, taken]).toEqual([platform, []]);
        expect([platform, await shell("bash"), await shell("pwsh"), await shell("cmd")]).toEqual([platform, true, true, true]);
      }
    } finally {
      Object.defineProperty(process, "platform", platformDesc);
    }
  });

  it.each([["its processes cannot be listed any more", null], ["another program starts there", "vim.exe"]])("types nothing at all once the check before the prompt found the agent's shell alone on Windows, though %s right after", async (_what, next) => {
    const platformDesc = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
    try {
      const shell = { pid: 41000, parent: 1, path: null, commandLine: "pwsh.exe" };
      const below = (program: string) => ({ pid: 41002, parent: 41000, path: null, commandLine: program });
      const looks = [[shell, below("cline.exe")], [shell]];
      const table = spyOn(windowsProcesses, "windowsProcessTable").mockImplementation(async () => looks.shift() ?? (next === null ? [] : [shell, below(next)]));
      const { submit, result, writes } = checkedPane("cline", () => ({ pid: 41000, name: "pwsh.exe", argv: ["pwsh.exe"] }));
      await submit(1, "rm -r build");
      expect(writes).toEqual([]);
      expect(result(1)).toMatchObject({ ok: false, code: "agent_not_ready", message: NO_AGENT_MESSAGE });
      expect(table).toHaveBeenCalledTimes(2);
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

      const { submit, result } = makeDelivery({
        clientSnapshot: async () => ({ panes: [pane] }),
        submitText: submission({ attach: true, clearWait: 0, clearPoll: 1 }),
        omo: { sessionOf: () => displayedSession },
      });

      // Case 1: OmO switches session-A -> session-B during transport confirm.
      await submit(1, "hi");
      expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(writes).toEqual([]);

      // Case 2: OmO tracker loses session-A -> null during transport confirm.
      displayedSession = { sessionId: "session-A", cwd: "C:\\work" };
      nextDuringConfirm = null;
      await submit(2, "hi");
      expect(result(2)).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(writes).toEqual([]);
    } finally {
      Object.defineProperty(process, "platform", platformDesc);
    }
  });

  /**
   * #7039 as a native Windows PC shows it: herdr labels an idle OmO pane `pi` (its `tokens.app` says `omo`), lists only the
   * pane's PowerShell in front, and no process start time can be read there, so no held OmO process is ever found. The
   * OmO runs below that shell (the process table, `windows.rows`, which gives each process's start), and its holder record
   * names its pid and that start for session A.
   */
  const PANE_NOW_PI = "The pane now runs Pi. Check its conversation before sending.";
  const OMO_STARTED = 1_792_000_000_000;
  const WINDOWS_SHELL_ROW = { pid: 18040, parent: 1, path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", commandLine: "powershell.exe" };
  // pids no Linux test box hands out, so nothing of theirs is read from /proc
  const WINDOWS_OMO_ROW = { pid: 2147483601, parent: 18040, path: "C:\\Program Files\\nodejs\\node.exe", commandLine: 'node.exe "C:\\npm\\node_modules\\omo-ai\\bin\\omo.js"', started: OMO_STARTED };
  const WINDOWS_PI_ROW = { pid: 2147483602, parent: 18040, path: "C:\\Program Files\\nodejs\\node.exe", commandLine: 'node.exe "C:\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js"' };
  const holdRecord = (home: string, session: string, pid: number, processStartedAtMs: number) => {
    const holders = join(home, ".omo", "agent", "sessions", omoMod.omoSessionFolder("C:\\work"), "session-holders", session);
    mkdirSync(holders, { recursive: true });
    writeFileSync(join(holders, `${pid}.json`), JSON.stringify({ pid, processStartedAtMs, cwd: "C:\\work" }));
  };
  async function onWindowsPiLabel(run: (pane: Record<string, unknown>, writes: string[], hooks: { beforeWrite?: () => void },
    windows: { rows: windowsProcesses.ProcessRow[]; read: () => Promise<windowsProcesses.ProcessRow[] | null>; reads: number; home: string }) => Promise<void>): Promise<void> {
    const platformDesc = Object.getOwnPropertyDescriptor(process, "platform")!;
    const profile = process.env["USERPROFILE"];
    const home = mkdtempSync(join(tmpdir(), "ovis-7039-"));
    Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
    process.env["USERPROFILE"] = home;
    windowsProcesses.forgetWindowsProcessTable();
    try {
      holdRecord(home, "session-A", WINDOWS_OMO_ROW.pid, OMO_STARTED);
      const pane = {
        pane_id: "p", terminal_id: "t1", workspace_id: "w", tab_id: "t", agent: "pi", agent_status: "idle", agent_session: null,
        cwd: "C:\\work", tokens: { app: "omo" }, terminal_title: "OmO - work", focused: false, revision: 0,
      };
      const writes: string[] = [];
      const hooks: { beforeWrite?: () => void } = {};
      const windows = {
        rows: [WINDOWS_SHELL_ROW, WINDOWS_OMO_ROW] as windowsProcesses.ProcessRow[], reads: 0, home,
        read: async (): Promise<windowsProcesses.ProcessRow[] | null> => [...windows.rows],
      };
      spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...pane }) as never);
      spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as never);
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({
        pane_id: "p", shell_pid: 18040, foreground_process_group_id: 18040,
        foreground_processes: [{ pid: 18040, name: "powershell.exe", argv: ["powershell.exe"] }],
      } as never);
      spyOn(windowsProcesses, "windowsProcessTable").mockImplementation(async () => [...windows.rows]);
      spyOn(windowsProcesses, "tryWindowsProcessTable").mockImplementation(() => { windows.reads++; return windows.read(); });
      spyOn(processStart, "processAlive").mockImplementation((pid) => windows.rows.some((row) => row.pid === pid));
      spyOn(processStart, "processStartedAt").mockReturnValue(null);
      spyOn(processStart, "processStartedAtAsync").mockResolvedValue(null);
      spyOn(processEnv, "processEnviron").mockReturnValue(null);
      spyOn(herdr, "agentPrompt").mockImplementation(async (_id, text, _sock, guard, _hand, confirm) => {
        hooks.beforeWrite?.();
        if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
        writes.push(`prompt:${text}`);
      });
      spyOn(herdr, "paneSendText").mockImplementation(async (_id, text, _sock, guard, confirm) => {
        hooks.beforeWrite?.();
        if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "guard");
        writes.push(`paste:${text}`);
      });
      await run(pane, writes, hooks, windows);
    } finally {
      Object.defineProperty(process, "platform", platformDesc);
      if (profile === undefined) delete process.env["USERPROFILE"];
      else process.env["USERPROFILE"] = profile;
      windowsProcesses.forgetWindowsProcessTable();
      rmSync(home, { recursive: true, force: true });
    }
  }

  it("#7039: sends a plain Chat message on Windows to the idle OmO pane herdr labels pi, still bound to its OmO session", () => onWindowsPiLabel(async (pane, writes, hooks) => {
    let session: { sessionId: string; cwd: string } | null = { sessionId: "session-A", cwd: "C:\\work" };
    const { submit, result } = makeDelivery({
      // the OmO tracker follows the pane and names herdr's row omo (line-status.ts apply)
      clientSnapshot: async () => ({ panes: [{ ...pane, agent: "omo" }] }),
      submitText: submission({ attach: true, clearWait: 0, clearPoll: 1 }),
      omo: { sessionOf: () => session },
    });
    await submit(1, "hello");
    expect(result(1)).toMatchObject({ ok: true });
    expect(writes).toEqual(["prompt:hello"]);

    // the writer still checks that OmO session before the write
    hooks.beforeWrite = () => { session = { sessionId: "session-B", cwd: "C:\\work" }; };
    session = { sessionId: "session-A", cwd: "C:\\work" };
    await submit(2, "for A only");
    expect(result(2)).toMatchObject({ ok: false, ...TARGET_CHANGED_FAULT });
    expect(writes).toEqual(["prompt:hello"]);
  }));

  it("#7039: refuses once a standalone Pi took the OmO's terminal, while the cached answers still name OmO session A", () => onWindowsPiLabel(async (pane, writes, _hooks, windows) => {
    // a Pi with a number of its own, and one Windows handed the exited OmO's number to
    for (const [index, pi] of [WINDOWS_PI_ROW, { ...WINDOWS_PI_ROW, pid: WINDOWS_OMO_ROW.pid }].entries()) {
      windows.rows = [WINDOWS_SHELL_ROW, WINDOWS_OMO_ROW];
      windowsProcesses.forgetWindowsProcessTable();
      // the process table discovery shares for a few seconds was read while OmO still ran
      expect((await recentProcessTable()).map((row) => row.pid)).toContain(WINDOWS_OMO_ROW.pid);
      // OmO left (its holder record for session A stays behind) and a standalone Pi runs in the same terminal
      windows.rows = [WINDOWS_SHELL_ROW, pi];
      const { submit, result } = makeDelivery({
        // the tracker has not looked again: it still names the pane omo, with session A
        clientSnapshot: async () => ({ panes: [{ ...pane, agent: "omo" }] }),
        submitText: submission({ attach: true, clearWait: 0, clearPoll: 1 }),
        omo: { sessionOf: () => ({ sessionId: "session-A", cwd: "C:\\work" }) },
      });
      await submit(index + 1, "for OmO only");
      expect(result(index + 1), String(pi.pid)).toMatchObject({ ok: false, code: "pending_target_changed", message: PANE_NOW_PI });
    }
    expect(writes).toEqual([]);
  }));

  const omoDelivery = (pane: Record<string, unknown>, omoEvidenceMs?: number) => makeDelivery({
    clientSnapshot: async () => ({ panes: [{ ...pane, agent: "omo" }] }),
    submitText: submission({ attach: true, clearWait: 0, clearPoll: 1, omoEvidenceMs }),
    omo: { sessionOf: () => ({ sessionId: "session-A", cwd: "C:\\work" }) },
  });

  it("#7039: refuses on Windows when OmO A's pid now belongs to another OmO that started later", () => onWindowsPiLabel(async (pane, writes, _hooks, windows) => {
    // OmO A crashed and left its holder record for session A; Windows handed its number to OmO B, which holds session B
    const b = { ...WINDOWS_OMO_ROW, started: OMO_STARTED + 120_000 };
    holdRecord(windows.home, "session-B", b.pid, b.started);
    windows.rows = [WINDOWS_SHELL_ROW, b];
    const { submit, result } = omoDelivery(pane);
    await submit(1, "for OmO A only");
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed", message: PANE_NOW_PI });
    expect(writes).toEqual([]);
  }));

  it("#7039: refuses on Windows when the OmO's process has valid holder records for two sessions, A among them", () => onWindowsPiLabel(async (pane, writes, _hooks, windows) => {
    holdRecord(windows.home, "session-C", WINDOWS_OMO_ROW.pid, OMO_STARTED);
    const { submit, result } = omoDelivery(pane);
    await submit(1, "for OmO session A only");
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed", message: PANE_NOW_PI });
    expect(writes).toEqual([]);
  }));

  it("#7039: refuses in time, after one read, when the fresh process table does not come within its bound", () => onWindowsPiLabel(async (pane, writes, _hooks, windows) => {
    let finish: (rows: windowsProcesses.ProcessRow[] | null) => void = () => {};
    windows.read = () => new Promise((done) => { finish = done; });
    const { submit, result } = omoDelivery(pane, 100);
    const sent = submit(1, "hello");
    const answered = await Promise.race([sent.then(() => true), Bun.sleep(2_000).then(() => false)]);
    finish(null);
    await sent;
    expect(answered).toBeTrue();
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed", message: PANE_NOW_PI });
    expect(windows.reads).toBe(1);
    expect(writes).toEqual([]);
  }));

  it("#7039: takes the fresh look's answer for none when its own synchronous work runs past the bound", () => onWindowsPiLabel(async (pane, writes, _hooks, windows) => {
    // the native table read is synchronous: the time it takes passes with no turn for the bound's timer to fire (the
    // clock moves on while it runs)
    const real = Date.now;
    let spent = 0;
    spyOn(Date, "now").mockImplementation(() => real() + spent);
    windows.read = async () => { spent += 500; return [...windows.rows]; };
    const { submit, result } = omoDelivery(pane, 50);
    await submit(1, "hello");
    expect(result(1)).toMatchObject({ ok: false, code: "pending_target_changed", message: PANE_NOW_PI });
    expect(windows.reads).toBe(1);
    expect(writes).toEqual([]);
  }));

  it("#7039: refuses on Windows when a process beside the OmO cannot be read, not when one the OmO runs cannot", () => onWindowsPiLabel(async (pane, writes, _hooks, windows) => {
    // a process whose handle would not open: neither its program nor its command line is known
    const unreadable = (parent: number) => ({ pid: 2147483605, parent, path: null, commandLine: null });
    for (const [index, { rows, sent }] of [
      { rows: [WINDOWS_SHELL_ROW, WINDOWS_OMO_ROW, unreadable(WINDOWS_SHELL_ROW.pid)], sent: false },
      { rows: [WINDOWS_SHELL_ROW, WINDOWS_OMO_ROW, unreadable(WINDOWS_OMO_ROW.pid)], sent: true },
    ].entries()) {
      windows.rows = rows;
      const { submit, result } = omoDelivery(pane);
      await submit(index + 1, `message ${index + 1}`);
      expect(result(index + 1), String(rows[2]!.parent)).toMatchObject(sent ? { ok: true } : { ok: false, code: "pending_target_changed", message: PANE_NOW_PI });
    }
    expect(writes).toEqual(["prompt:message 2"]);
  }));

  it("#7039: refuses on Windows when a standalone Pi runs beside the OmO, and sends past the OmO's own engine child and shim", () => onWindowsPiLabel(async (pane, writes, _hooks, windows) => {
    const shim = { pid: 2147483603, parent: 18040, path: "C:\\Users\\u\\.bun\\bin\\omo.exe", commandLine: "omo.exe" };
    const cases = [
      // a Pi the shell started beside the OmO may be the one reading the input
      { rows: [WINDOWS_SHELL_ROW, WINDOWS_OMO_ROW, WINDOWS_PI_ROW], sent: false },
      // OmO's own Claude child is OmO's
      { rows: [WINDOWS_SHELL_ROW, WINDOWS_OMO_ROW, { pid: 2147483604, parent: WINDOWS_OMO_ROW.pid, path: "C:\\Users\\u\\.local\\bin\\claude.exe", commandLine: "claude.exe -p" }], sent: true },
      // Bun's omo.exe shim that started it is too
      { rows: [WINDOWS_SHELL_ROW, shim, { ...WINDOWS_OMO_ROW, parent: shim.pid }], sent: true },
    ];
    for (const [index, { rows, sent }] of cases.entries()) {
      windows.rows = rows;
      const { submit, result } = omoDelivery(pane);
      await submit(index + 1, `message ${index + 1}`);
      expect(result(index + 1), JSON.stringify(rows.map((row) => row.commandLine))).toMatchObject(sent ? { ok: true }
        : { ok: false, code: "pending_target_changed", message: PANE_NOW_PI });
    }
    expect(writes).toEqual(["prompt:message 2", "prompt:message 3"]);
  }));

  it("#7039: still refuses a Windows pane herdr labels pi when no OmO session was verified for its terminal", () => onWindowsPiLabel(async (pane, writes, _hooks, windows) => {
    const sessionA = { sessionId: "session-A", cwd: "C:\\work" };
    const cases = [
      // no OmO tracked there: with nothing below the shell the send is refused before it comes to the writer (onlyShellInFront),
      { snapshot: { ...pane, agent: null }, session: null, rows: [WINDOWS_SHELL_ROW], refused: AGENT_NOT_READY },
      // and with a Pi below it by the writer, whose shell is no longer idle
      { snapshot: { ...pane, agent: null }, session: null, rows: [WINDOWS_SHELL_ROW, WINDOWS_PI_ROW], refused: TARGET_CHANGED },
      // an OmO was tracked in another terminal than the one in the pane now, where a Pi runs
      { snapshot: { ...pane, agent: "omo", terminal_id: "t0" }, session: sessionA, rows: [WINDOWS_SHELL_ROW, WINDOWS_PI_ROW] },
      // an OmO tracked with no session its writer could check again before the write
      { snapshot: { ...pane, agent: "omo" }, session: null, rows: [WINDOWS_SHELL_ROW, WINDOWS_PI_ROW] },
    ];
    for (const [index, { snapshot, session, rows, refused = { code: "pending_target_changed", message: PANE_NOW_PI } }] of cases.entries()) {
      windows.rows = rows;
      const { submit, result } = makeDelivery({
        clientSnapshot: async () => ({ panes: [snapshot] }),
        submitText: submission({ attach: true, clearWait: 0, clearPoll: 1 }),
        omo: { sessionOf: () => session },
      });
      await submit(index + 1, "hello");
      expect(result(index + 1), JSON.stringify(snapshot)).toMatchObject({ ok: false, ...refused });
    }
    expect(writes).toEqual([]);
  }));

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

    const { submit, result, steer, steerResult } = makeDelivery({
      clientSnapshot: async () => ({ panes: [pane] }),
      submitText: submission({ attach: true, clearWait: 0, clearPoll: 1 }),
    });

    // Hold the message first, then trigger explicit Send now ("steer").
    await submit(1, "follow up", { delivery: "hold" });
    const heldReply = result(1);
    const heldId = (heldReply?.pending as { id: string } | undefined)?.id ?? "";
    expect(heldId).not.toBe("");

    await steer(heldId);

    expect(enterSent).toBe(true);
    expect(altMAttempted).toBe(true);
    expect(keysSent).not.toContain("alt+m");
    expect(steerResult()).toMatchObject({ ok: false, code: "submit_changed" });
  });

  // hc holds a key sent by name until nobody has typed for 3 s, our own paste included, and the attach a key goes on at
  // once takes time as well: alt+m sends what stands in agy's box by then
  it.each([
    ["goes at once", PAINTS.kitty, null, ['"\\r" on the paste', '"\\u001b[109;3u" on the paste']],
    ["goes at once, no keyboard mode asked", PAINTS.legacy, null, ['"\\r" on the paste', '"\\u001bm" on the paste']],
    ["stays away once a draft is typed while its attach opens", PAINTS.kitty, ["half a dra", ""], ['"\\r" on the paste']],
    ["stays away once a password is asked for below the box", PAINTS.kitty, ["", "\n[sudo] password for user:"], ['"\\r" on the paste']],
    ["stays away once a list opens below the box", PAINTS.kitty, ["", "\nPick one\n❯ 1. Yes\n  2. No\n↑/↓ navigate · enter select"], ['"\\r" on the paste']],
  ])("agy's alt+m on herdr-core %s", async (_, paint, meanwhile, reached) => {
    const box = (draft: string) => ["Thinking…", "▸ follow up (alt+m to send immediately)", "─".repeat(24), `> ${draft}`, "─".repeat(24)].join("\n");
    const pane = { pane_id: "p", terminal_id: "t1", agent: "agy", agent_status: "working", agent_session: null, cwd: "/w" };
    spyOn(agySelection, "agySelection").mockResolvedValue("agy-sel-1");
    spyOn(agyStore, "agyVisit").mockReturnValue("visit-1");
    spyOn(agyStore, "agyOwnsPane").mockReturnValue(true);
    spyOn(herdr, "paneGet").mockResolvedValue(pane as never);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "agy", argv: ["agy"] }] } as never);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    let screen = box("");
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen } as never));
    const { submit, result, steer } = makeDelivery({ clientSnapshot: async () => ({ panes: [pane] }), submitText: submission({ attach: true, clearWait: 0, clearPoll: 1 }) });
    await submit(1, "follow up", { delivery: "hold" });
    await withTempDir("agy-core", async (dir) => {
      using core = holdingCore(join(dir, "s"), { paint, painted: () => { if (meanwhile && core.input.length === 1) screen = box(meanwhile[0]!) + meanwhile[1]!; } });
      await steer((result(1)!.pending as { id: string }).id);
      expect(core.input).toEqual(reached);
    });
  });

  for (const scenario of ["stable", "expired before paste", "expired after paste"]) it.skipIf(process.platform === "win32")(`#6654: asks for the deadline once more at paste time, for an agent behind a wrapper (${scenario})`, async () => {
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(now);
    spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "bash", argv: ["bash", "/opt/cline-wrapper"] }],
    } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    spyOn(herdr, "paneGet").mockResolvedValue({
      pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "cline", agent_status: "idle", focused: false, revision: 0,
    } as Awaited<ReturnType<typeof herdr.paneGet>>);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof herdr.paneRead>>);

    const writes: string[] = [];
    spyOn(herdr, "agentGet").mockRejectedValue(new herdr.HerdrError("agent_not_found", "no agent"));
    spyOn(herdr, "agentPrompt").mockRejectedValue(new herdr.HerdrError("agent_not_found", "no agent"));
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _sock, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(keys.join(","));
    });
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard, confirm) => {
      if (scenario === "expired before paste") clock.mockReturnValue(now + 5001);
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "withheld");
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "withheld");
      writes.push(`paste:${text}`);
      if (scenario === "expired after paste") clock.mockReturnValue(now + 5001);
    });

    const { submit, result } = makeDelivery({
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "cline", agent_status: "idle", focused: false, revision: 0 }] }),
      submitText: submission({ attach: true }),
    });

    await submit(1, "do work");
    if (scenario === "stable" || scenario === "expired after paste") {
      expect(writes).toEqual(["paste:do work", "Enter"]);
      expect(result(1)).toMatchObject({ ok: true });
      return;
    }
    expect(writes).toEqual([]);
    expect(result(1)).toMatchObject({ ok: false, code: "submit_timeout" });
  });

  // the check and the typing are two steps: the agent can end between them, and what the last look before each write finds decides
  for (const ends of ["before the paste", "before the Enter"]) for (const same of [true, false]) {
    it(`types no message sent at once into the shell an agent ${same ? "became" : "left"} ${ends}`, async () => {
      spyOn(piMod, "piTranscriptPath").mockResolvedValue(null);
      spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
      let front = { pid: 41001, name: "cline", argv: ["cline"] };
      const end = () => { front = { pid: same ? 41001 : 41000, name: "bash", argv: ["-bash"] }; };
      spyOn(windowsProcesses, "windowsProcessTable").mockImplementation(async () => [{ pid: front.pid, parent: 1, path: null, commandLine: front.name }]);
      spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: 41000, foreground_processes: [front] }) as never);
      const pane = { pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "cline", agent_status: "idle", focused: false, revision: 0 };
      spyOn(herdr, "paneGet").mockResolvedValue(pane as never);
      spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as never);
      // herdr no longer finds the agent it named, as for one behind a wrapper: the message is typed instead
      spyOn(herdr, "agentPrompt").mockRejectedValue(new herdr.HerdrError("agent_not_found", "no agent"));
      const writes: string[] = [];
      const write = async (what: string, guard?: () => boolean, confirm?: () => Promise<boolean>) => {
        if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "withheld");
        writes.push(`${what}:${front.name}`);
      };
      spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _sock, guard, confirm) => {
        if (ends === "before the paste") end();
        await write(text, guard, confirm);
        if (ends === "before the Enter") end();
      });
      spyOn(herdr, "paneSendKeys").mockImplementation((_pane, keys, _sock, guard, confirm) => write(keys.join(","), guard, confirm));
      const { submit, result } = makeDelivery({ clientSnapshot: async () => ({ panes: [pane] }), submitText: submission({ attach: true }) });
      await submit(1, "rm -r build");
      if (ends === "before the paste") {
        expect(writes).toEqual([]);
        expect(result(1)).toMatchObject({ ok: false, code: same ? "agent_not_ready" : "pending_target_changed" });
      } else {
        expect(writes).toEqual(["rm -r build:cline"]);
        expect(result(1)).toMatchObject({ ok: false, code: "submit_partial" });
      }
    });
  }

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

    const { queueAndSteer, steerResult } = makeDelivery({
      clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: entered ? "idle" : "working", focused: false, revision: 0 }] }),
      deadline: 45_000,
    });

    try {
      await queueAndSteer("X");
      expect(typed).toContain("Enter");
      expect(typed).not.toContain("alt+m");
      expect(steerResult()).toMatchObject({ ok: false, code: "submit_changed" });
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

describe("the Claude generation a message arrives with (#7020)", () => {
  afterEach(() => forgetAbsentClaudePanes([]));
  const arrive = (omo: string | null) => {
    observeClaude("p")(4242, crypto.randomUUID());
    return captureSubmittedTarget("p", false, () => omo === null ? null : { sessionId: omo }, false).claudeGeneration;
  };

  it("is none for a message sent from an OmO's conversation, whatever Claude runs in its terminal", () => {
    expect(arrive("omo-1")).toBeUndefined();
  });

  it("stays pinned where no OmO is on show", () => {
    expect(arrive(null)).toBe(claudeGeneration("p")!);
  });
});

describe("Codex's own box as the last check", () => {
  const BOX = "› Ask Codex to do anything\n\n  stub default · C:\\work\n  ← for agents · ? for shortcuts";
  const VIM = `hello\n~\n~\n"/c/work/.tmpLlsj99.md" 0 lines, 0 bytes`;
  const gate = (platform: NodeJS.Platform, screen: string | Error, text?: string) => {
    const read = spyOn(herdr, "paneRead").mockImplementation(async () => {
      if (screen instanceof Error) throw screen;
      return { text: screen } as Awaited<ReturnType<typeof herdr.paneRead>>;
    });
    spyOn(codexSend, "confirmCodexMessage").mockResolvedValue(true);
    const writer = createTargetWriter("composer", undefined, "p", { agent: "codex", terminalId: "p", session: null, processPid: 41002 } as Parameters<typeof createTargetWriter>[3], {
      omoSessionOf: () => null, verifyLiveOmoOwner: async () => true, stillInFront: async () => {}, platform,
    }, { text });
    const guard = writer.kind === "ovis" ? writer.targetGuard : undefined;
    if (!guard?.confirm) throw new Error("no confirm");
    return { read, confirm: guard.confirm, refusal: () => guard.refusal?.() };
  };

  it("lets a write through over the box", async () => {
    const { read, confirm } = gate("win32", BOX);
    expect(await confirm()).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each(["linux", "darwin"] as const)("refuses on %s where the screen cannot be read, or not all of it", async (platform) => {
    const gone = gate(platform, new Error("gone")), cut = gate(platform, BOX);
    cut.read.mockResolvedValue({ text: BOX, truncated: true } as Awaited<ReturnType<typeof herdr.paneRead>>);
    expect(await cut.confirm()).toBe(false);
    expect(cut.refusal()).toMatchObject({ code: "agent_blocked", check: "own-box-not-shown" });
    gone.read.mockRejectedValue(new Error("gone"));
    expect(await gone.confirm()).toBe(false);
    expect(gone.refusal()).toMatchObject({ code: "agent_blocked", check: "own-box-not-shown" });
  });

  it.each([["an editor Codex opened", VIM], ["a screen that cannot be read", new Error("gone")]] as const)("refuses over %s", async (_what, screen) => {
    const { confirm, refusal } = gate("win32", screen);
    expect(await confirm()).toBe(false);
    expect(refusal()).toMatchObject({ code: "agent_blocked", check: "own-box-not-shown" });
  });

  it.each(["linux", "darwin", "win32"] as const)("refuses on %s over the box while Codex says that its editor is open", async (platform) => {
    const open = BOX.replace("← for agents · ? for shortcuts", "Save and close external editor to continue.");
    const { confirm, refusal } = gate(platform, open, "Save and close external editor to continue.");
    expect(await confirm()).toBe(false);
    expect(refusal()).toMatchObject({ code: "agent_blocked", check: "own-box-not-shown" });
    // that a message says so itself is no editor
    expect(await gate(platform, BOX.replace("Ask Codex to do anything", "Save and close external editor to continue.")).confirm()).toBe(true);
  });

  it("knows the box by the message in it when that starts like a row of a list", async () => {
    const holds = (box: string, footer = "  stub default · C:\\work") => `• ok\n\n› ${box}\n\n${footer}`;
    expect(await gate("win32", holds("1. do this"), "1. do this").confirm()).toBe(true);
    for (const [screen, text] of [
      [holds("1. do this"), undefined], [holds("1. do that"), "1. do this"], [holds("1. do this\n  2. No"), "1. do this"],
      // a list with the same words, whatever its keys are called
      [holds("1. do this", "  enter select · esc back"), "1. do this"], [holds("1. do this", "  Enter to approve · N to deny"), "1. do this"],
    ] as const) {
      const { confirm, refusal } = gate("win32", screen, text);
      expect([screen, await confirm()]).toEqual([screen, false]);
      expect(refusal()).toMatchObject({ check: "own-box-not-shown" });
    }
  });

  it("asks the screen for the editor alone where the foreground process group tells the rest", async () => {
    const { read, confirm } = gate("linux", VIM);
    expect(await confirm()).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
