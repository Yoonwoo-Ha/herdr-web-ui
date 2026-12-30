/**
 * Unified target-identity capture and transport-boundary write guard for all Ovis Chat/pending
 * write paths (immediate composer sends, queued sends, Send now / steering, held-copy resends).
 *
 * Every write path captures one immutable `SubmittedTarget` at frame arrival (before awaiting the
 * pane's serialized lane or refreshing any roster/display tracker) and constructs its `Writer`
 * through `createTargetWriter`, which attaches a single `WriteTargetGuard` enforced uniformly by
 * `InputController` on every transport write (`sendText`, `sendKeys`, `promptAgent`, `liveRequest`).
 */
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { OVIS_CODEX_SOURCE } from "../../../packages/protocol/live-session.ts";
import { agyFirstVisitEmpty, agyOwnsPane, agyVisit, releaseAgyPane } from "../agents/agy/agy-store.ts";
import { claudeGeneration, claudeWriteTarget, localClaude } from "../agents/claude/claude-selection.ts";
import { codexResumeHint, type CodexResumeHint } from "../agents/codex/codex-resume-hint.ts";
import { codexDisagrees, confirmCodexMessage } from "../agents/codex/codex-send.ts";
import { servedSelection, servesCommands } from "../approvals/codex.ts";
import { boxOnScreen } from "../dialogs/own-box.ts";
import { withCheck } from "../herdr/channel.ts";
import { HerdrError, paneRead, type ProcessInfo } from "../herdr/client.ts";
import { CONSOLE_HOSTS, startShellOf, windowsProgram } from "../herdr-core/core-wire-parts.ts";
import { agyBinding } from "../panes/agy-selection.ts";
import { agySelectionToSend } from "./agy-redraw.ts";
import { codexChatShown, type ShownCodexChat } from "../panes/codex-chat-shown.ts";
import type { PendingIdentity } from "../panes/pending-input.ts";
import { plainPosixShell, POSIX_SHELL_NAME } from "../platform/shell-quote.ts";
import * as windowsProcesses from "../platform/windows-processes.ts";
import { ovisWriter, type OvisSource, type Writer, type WriteTargetGuard } from "../terminal/input-ledger.ts";
import { checkPiTarget, piBoundTo, piPinLost, piTarget, submittedPi } from "./pi-target.ts";
import { queueBoxHolds } from "./native-queue.ts";
import { omoRequiresLivePin, omoSwitchedFrom } from "./omo-target.ts";

/** How long the last look at the screen may take: the pane waits for it with a write under way. */
const SCREEN_MS = 2_000;

export const TARGET_CHANGED_FAULT = {
  code: "pending_target_changed",
  message: "The pane's terminal or agent session changed; review the message before sending it again",
} as const;

/** The refusal of a message for one of Codex's two chats while the other one has the keys on this screen. */
export function otherChatFault(identity: Pick<PendingIdentity, "agent" | "codexChat">, screen: string): HerdrError | null {
  const message = boxOnScreen(identity.agent)?.otherChat(screen, identity.codexChat);
  return message ? withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, message), "codex-other-chat-in-front") : null;
}

/** Immutable target facts captured when a Chat submit frame arrives, before any async lane/roster wait. */
export interface SubmittedTarget {
  readonly paneId: string;
  readonly agyVisit: string | undefined;
  /** True only when an active Agy store owned the pane at frame arrival (never a stale null-store visit). */
  readonly agyOwned: boolean;
  readonly claudeGeneration: string | undefined;
  /** Served Codex selection captured synchronously at frame arrival before awaiting the serialized lane (#6671). */
  readonly codexSelection: string | null | undefined;
  readonly codexServedAtArrival: boolean;
  readonly codexReport?: CodexResumeHint | undefined;
  /** Which of Codex's two chats Chat showed as the frame came. */
  readonly codexChat?: ShownCodexChat | undefined;
  /** The OmO session shown on this pane at submit time, before any due tracker refresh can move it (#6647). */
  readonly omoDisplayedSession: string | null;
  readonly pi: ReturnType<typeof submittedPi> | undefined;
}

export function captureSubmittedTarget(
  paneId: string,
  typed: boolean,
  omoSessionOf: (paneId: string) => { sessionId: string } | null | undefined,
  withPi = !typed,
): SubmittedTarget {
  const agyOwned = !typed && agyOwnsPane(paneId);
  const codexServed = !typed && (servedSelection(paneId) !== null || servesCommands(paneId));
  const omoDisplayedSession = typed ? null : omoSessionOf(paneId)?.sessionId ?? null;
  return {
    paneId,
    agyOwned,
    agyVisit: agyVisit(paneId),
    // a message sent from an OmO's conversation is for that OmO (verifyOmoArrival), never for the Claude it may run (#7020)
    claudeGeneration: typed || omoDisplayedSession !== null ? undefined : claudeGeneration(paneId),
    codexServedAtArrival: codexServed,
    codexReport: typed || codexServed ? undefined : codexResumeHint(paneId) ?? undefined,
    codexSelection: codexServed ? (servedSelection(paneId)?.selection ?? null) : undefined,
    codexChat: typed ? undefined : codexChatShown(paneId),
    omoDisplayedSession,
    pi: withPi ? submittedPi(paneId) : undefined,
  };
}

/**
 * Verifies Agy visit continuity across arrival, transitional no-agent snapshots, and lane waits (#6651).
 * Only an active Agy owner (`submitted.agyOwned`) blocks non-Agy identities; when a confirmed different
 * foreground program has replaced Agy, active ownership is released so retries and subsequent Chat sends
 * in the reused pane succeed cleanly.
 */
export function verifyAgyArrival(
  submitted: SubmittedTarget,
  identity: Pick<PendingIdentity, "agent" | "agySelection">,
  confirmedOtherForeground = false,
): void {
  const currentVisit = agyVisit(submitted.paneId);
  if (submitted.agyOwned) {
    if (identity.agent !== "agy") {
      if (confirmedOtherForeground) releaseAgyPane(submitted.paneId, submitted.agyVisit);
      throw withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, TARGET_CHANGED_FAULT.message), "agy-owned-agent-changed");
    }
    if (currentVisit !== submitted.agyVisit) {
      throw withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, TARGET_CHANGED_FAULT.message), "agy-owned-visit-changed");
    }
    return;
  }
  if (identity.agent === "agy" && currentVisit !== submitted.agyVisit) {
    // A pane nobody had looked at gets its first visit from this submit's own look (`currentIdentity`): no change of
    // target. Where Agy held and left a conversation while the submit waited, the visit is a later one, and refused.
    if (submitted.agyVisit === undefined && agyFirstVisitEmpty(submitted.paneId) && identity.agySelection?.startsWith("unwritten:agy:")) {
      return;
    }
    throw withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, TARGET_CHANGED_FAULT.message), "agy-visit-changed");
  }
}

/**
 * Verifies Codex served-thread continuity from frame arrival across serialized lane waits (#6671).
 * Prevents delayed image-path or slash-command submissions (which omit `expected_target`) from
 * binding to a replacement thread B if Codex switched threads while the frame awaited the lane.
 */
export function verifyCodexArrival(
  submitted: SubmittedTarget,
  identity: Pick<PendingIdentity, "agent" | "codexSelection" | "codexReport">,
): void {
  if (submitted.codexServedAtArrival) {
    if (identity.agent !== "codex" || typeof submitted.codexSelection !== "string"
      || identity.codexSelection !== submitted.codexSelection) {
      throw withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, TARGET_CHANGED_FAULT.message), "codex-arrival-selection-changed");
    }
    return;
  }
  if (submitted.codexReport) {
    const current = identity.agent === "codex" ? identity.codexReport : codexResumeHint(submitted.paneId);
    if (current !== submitted.codexReport) {
      throw withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, TARGET_CHANGED_FAULT.message), "codex-arrival-report-changed");
    }
  }
  if (identity.agent === "codex" && typeof identity.codexSelection === "string") {
    throw withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, TARGET_CHANGED_FAULT.message), "codex-arrival-unexpected-selection");
  }
}

/**
 * Verifies OmO arrival continuity across serialized lane waits.
 * When an OmO session was displayed at frame arrival (`submitted.omoDisplayedSession !== null`),
 * a replacement shell/agent (`identity.agent !== "omo"`) or a switched OmO session fails closed.
 */
export function verifyOmoArrival(
  submitted: SubmittedTarget,
  identity: Pick<PendingIdentity, "agent" | "omoSession">,
  allowSameAgentHold = false,
): void {
  if (submitted.omoDisplayedSession === null) return;
  if (identity.agent !== "omo") {
    throw withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, TARGET_CHANGED_FAULT.message), "omo-arrival-agent-changed");
  }
  if (!allowSameAgentHold && omoSwitchedFrom(submitted.omoDisplayedSession, identity)) {
    throw withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, TARGET_CHANGED_FAULT.message), "omo-arrival-session-changed");
  }
}

const WINDOWS_SHELL = /(?:^|[\\/])(?:pwsh|powershell|cmd)(?:\.exe)?$/iu;
const EXTRA_INTERACTIVE_SHELL = /(?:^|\/)-?(?:tcsh|csh|nu|elvish|xonsh)$/u;
const EXTRA_SHELL_FLAGS = new Set(["-l", "--login", "-i", "--interactive"]);

function plainInteractiveShell(argv: readonly string[]): boolean {
  // Reuse herdr-core's `startShellOf` for Windows so default hc PowerShell panes
  // (`powershell.exe -NoExit -Command "$global:__hc_prompt = $function:prompt; ..."`) are accepted
  // while arbitrary `-Command` / `/c` invocations remain rejected.
  if (plainPosixShell(argv) || startShellOf(argv, "win32") !== null) return true;
  return EXTRA_INTERACTIVE_SHELL.test(argv[0] ?? "")
    && argv.slice(1).every((arg) => EXTRA_SHELL_FLAGS.has(arg) || /^-[il]{2}$/u.test(arg));
}

/**
 * A known interactive shell, by its own program alone. An unknown foreground process (such as bare
 * `node`/`bun`/`python`) may be an unrecognized or starting agent: where herdr reports no agent it takes
 * no generic paste + Enter either (#6654), and is answered as a changed target, not as a pane without an agent.
 */
export function isKnownShellForeground(processes: ProcessInfo | undefined, pid: number | null | undefined): boolean {
  if (pid == null) return false;
  const entry = processes?.foreground_processes?.find((candidate) => candidate.pid === pid);
  if (!entry) return false;
  const argv = entry.argv ?? [];
  if (argv.length > 0) return plainInteractiveShell(argv);
  const name = entry.name?.trim() ?? "";
  return POSIX_SHELL_NAME.test(name) || WINDOWS_SHELL.test(name);
}

/**
 * On Windows, `hc` reports only the shell in `foreground_processes` even while a child program
 * (an unrecognized or starting agent, REPL, or command) runs below it. Mirror `core-wire-answers.ts`'s
 * `agent.start` check: read a fresh process table and refuse unless the table succeeds, the shell PID
 * is present, and every descendant is a console host (`conhost.exe` / `OpenConsole.exe`).
 */
export async function windowsShellIdle(
  shellPid: number | null | undefined,
  processes?: ProcessInfo,
  platform: NodeJS.Platform = process.platform,
  processTable: () => Promise<windowsProcesses.ProcessRow[]> = () => windowsProcesses.windowsProcessTable(),
): Promise<boolean> {
  if (platform !== "win32") return true;
  if (processes?.other_machine || shellPid == null) return false;
  let rows: windowsProcesses.ProcessRow[];
  try {
    rows = await processTable();
  } catch {
    return false;
  }
  if (rows.length === 0 || !rows.some((row) => row.pid === shellPid)) return false;
  return windowsProcesses.descendantProcesses(rows, shellPid)
    .every((entry) => CONSOLE_HOSTS.has(windowsProgram(entry.argv[0] ?? "")));
}

/**
 * Only a shell takes what is typed there, with nothing below it on Windows: a chat message would run as a command. The
 * pane's processes say so, not the page and not herdr, which can go on naming an agent that has exited (one its hooks
 * reported) and names none a moment before the page hears of it. `recognized`: the agent's own program is in front. Any
 * other program, such as a wrapper of the agent's, and processes that could not be read are no known shell. What else is listed beside a shell at its prompt is a
 * helper of its own (`exec > >(tee log)`), and the shell still takes the line; a program it started has a job of its own.
 * Of a pane on another PC only that PC can say it (`farPid`): a shell where it names one, and where it names nothing.
 */
export async function onlyShellInFront({ processPid, farPid }: Pick<PendingIdentity, "processPid" | "farPid">, recognized: boolean, processes: ProcessInfo | undefined): Promise<boolean> {
  if (farPid !== undefined) return farPid === null;
  return !recognized && isKnownShellForeground(processes, processPid) && await windowsShellIdle(processPid, processes);
}

export interface TargetWriterDeps {
  readonly currentLifetime?: (() => string | undefined) | undefined;
  readonly omoSessionOf: (paneId: string) => { sessionId: string } | null | undefined;
  readonly verifyLiveOmoOwner: (paneId: string, pinned: PendingIdentity, pane?: HerdrPane) => Promise<boolean>;
  readonly stillInFront: (paneId: string, current: number | null | undefined, pinned?: PendingIdentity | null, agentOnly?: boolean, pane?: HerdrPane) => Promise<void>;
  readonly platform?: NodeJS.Platform | undefined;
  readonly processTable?: (() => Promise<windowsProcesses.ProcessRow[]>) | undefined;
}

export interface TargetWriterOptions {
  /** Verified pane (or live getter once `pendingContext` resolves) so OmO/Codex checks always have the pane's cwd and metadata. */
  readonly pane?: HerdrPane | (() => HerdrPane | undefined) | undefined;
  readonly agentOnly?: boolean | undefined;
  readonly submittedAgyVisit?: string | undefined;
  /** The message itself: it tells Codex's box from a list where it starts like a row of one. */
  readonly text?: string | undefined;
  /** True for slash commands (`/resume <id>`, `/compact`, etc.) targeting a standalone non-served Codex pane. */
  readonly standaloneCodexCommand?: boolean | undefined;
}

/**
 * Whether `command` targets a standalone Codex pane that has no Ovis Codex server connection
 * (`source !== "ovis:codex"`, no `servedSelection`, no `servesCommands`). Foreground PID/birth
 * checks and refusal if an Ovis Codex server later attaches still apply.
 */
export function isStandaloneCodexCommand(pane: HerdrPane | undefined, command: unknown): boolean {
  if (!pane || !command || pane.agent !== "codex") return false;
  return pane.agent_session?.source !== OVIS_CODEX_SOURCE
    && servedSelection(pane.pane_id) === null
    && !servesCommands(pane.pane_id);
}

/**
 * Builds a `Writer` whose `targetGuard` enforces ALL bound target invariants at the `InputController`
 * transport boundary:
 * - Synchronous `stillCurrent()` (checked before async confirm, AFTER async confirm, in sync guard, and in `liveRequest`):
 *   Pi conflict, Codex `servedSelection`, Claude generation, Agy visit.
 * - Asynchronous `confirm()` (checked on the connected transport after connect / `hc attach`):
 *   Codex `confirmCodexMessage`, OmO `verifyLiveOmoOwner`, Agy `agySelection`, foreground PID+birth (`stillInFront`), and
 *   on Windows Codex's own input box on the live screen.
 *
 * Centralizing these on `Writer` eliminates per-path bypasses (#6646, #6651, #6659, #6671).
 */
export function createTargetWriter(
  source: OvisSource,
  origin: string | undefined,
  paneId: string,
  identity: PendingIdentity | undefined,
  deps: TargetWriterDeps,
  options: TargetWriterOptions = {},
): Writer {
  const base = ovisWriter(source, origin);
  if (!identity || base.kind !== "ovis") return base;

  const claude = () => localClaude(identity.agent) ? claudeWriteTarget(paneId, identity.claudeSelection) : undefined;
  const livePane = (): HerdrPane | undefined => typeof options.pane === "function" ? options.pane() : options.pane;

  let failure: unknown;
  const fail = (error: unknown): false => {
    failure ??= error;
    return false;
  };
  const targetChanged = (check: string) => withCheck(new HerdrError(TARGET_CHANGED_FAULT.code, TARGET_CHANGED_FAULT.message), check);

  const stillCurrent = (): boolean => {
    // a loss any send of the message recorded on the shared Pi pin after this one arrived (pi-target.ts), read without awaiting
    if (identity.piConflict || piPinLost(identity)) return fail(targetChanged("pi-pin-lost"));
    const pane = livePane();
    if (identity.agent === "agy" && identity.pendingTarget !== undefined &&
        (!pane || agyBinding(pane, identity.agySelection, deps.currentLifetime?.()) !== identity.pendingTarget)) return fail(targetChanged("agy-binding-changed"));
    if (identity.agent === "pi" && identity.pendingTarget !== undefined &&
        (!pane || !piBoundTo(pane, identity.piSession, deps.currentLifetime?.(), identity.pendingTarget))) return fail(targetChanged("pi-binding-changed"));
    if (identity.codexSelection !== undefined || identity.agent === "codex") {
      const token = identity.codexSelection;
      if (token === undefined || (options.standaloneCodexCommand && token === null)) {
        if (identity.codexReport && codexResumeHint(paneId, identity.terminalId) !== identity.codexReport) return fail(targetChanged("codex-report-changed"));
        if (servedSelection(paneId) !== null || servesCommands(paneId)) return fail(targetChanged("codex-served-selection-conflict"));
      } else {
        if (!token) return fail(targetChanged("codex-selection-token-missing"));
        const current = servedSelection(paneId);
        if (current === null || current.selection !== token
          || (pane !== undefined && codexDisagrees(pane, current.threadId))) {
          return fail(targetChanged("codex-selection-changed"));
        }
      }
    }
    const claudeTarget = claude();
    if (claudeTarget && !claudeTarget.current()) return fail(targetChanged("claude-target-not-current"));
    const expectedAgyVisit = options.submittedAgyVisit ?? identity.agyVisit;
    if (expectedAgyVisit !== undefined && agyVisit(paneId) !== expectedAgyVisit) {
      return fail(targetChanged("agy-visit-changed-before-write"));
    }
    if (identity.agent === "omo" && !omoRequiresLivePin(identity.agent) && identity.omoSession != null) {
      if (deps.omoSessionOf(paneId)?.sessionId !== identity.omoSession) {
        return fail(targetChanged("omo-session-changed"));
      }
    }
    return true;
  };

  const confirm = async (): Promise<boolean> => {
    if (!stillCurrent()) return false;
    const pane = livePane();
    if (identity.codexSelection !== undefined || identity.agent === "codex") {
      if (options.standaloneCodexCommand && identity.codexSelection === null) {
        if (servedSelection(paneId) !== null || servesCommands(paneId)) return fail(targetChanged("codex-command-selection-conflict"));
      } else {
        const proven = await confirmCodexMessage(paneId, identity).catch(() => false);
        if (!proven) return fail(targetChanged("codex-unproven"));
      }
    }
    if (omoRequiresLivePin(identity.agent)) {
      const proven = await deps.verifyLiveOmoOwner(paneId, identity, pane).catch(() => false);
      if (!proven) return fail(targetChanged("omo-owner-unproven"));
    }
    if (identity.agySelection !== undefined) {
      const live = await agySelectionToSend(paneId, identity.agyPasted).catch(() => null);
      if (live !== identity.agySelection) return fail(targetChanged("agy-selection-changed"));
    }
    if (identity.requireProgram === true || identity.processPid != null || identity.farPid !== undefined) {
      try {
        await deps.stillInFront(paneId, identity.processPid, identity, options.agentOnly === true, pane);
      } catch (error) {
        if (identity.requireProgram && error instanceof HerdrError && error.code === TARGET_CHANGED_FAULT.code) {
          identity.piConflict = true;
        }
        return fail(error);
      }
    }
    // Windows names no foreground process group: herdr-core keeps Codex in front while the editor its Ctrl+G opens in the
    // same console takes every key, a message's Enter too. Only Codex's own box on the screen read now tells them apart
    // herdr-core names the first program of a terminal alone, and herdr 1 the editor beside a Codex that is still in front:
    // elsewhere the screen is asked for that editor only
    const ownBox = boxOnScreen(identity.agent);
    if (ownBox) {
      const screen = await paneRead({ paneId, source: "detection", format: "text", timeoutMs: SCREEN_MS }).then((read) => read.truncated ? null : read.text, () => null);
      const covered = () => fail(withCheck(new HerdrError("agent_blocked", ownBox.refusal), "own-box-not-shown"));
      // a screen that cannot be read, or not all of it, may show the editor: nothing is typed on a guess
      if (screen === null || ownBox.editing(screen)) return covered();
      if ((deps.platform ?? process.platform) === "win32" || identity.farPid !== undefined) {
        const other = otherChatFault(identity, screen);
        if (other) return fail(other);
        const holds = () => options.text !== undefined && queueBoxHolds(identity.agent, screen, options.text);
        if (!ownBox.shown(screen, holds)) return covered();
      }
    }
    if (identity.agent === null
      && !await windowsShellIdle(identity.processPid, undefined, deps.platform, deps.processTable)) {
      return fail(targetChanged("shell-not-idle"));
    }
    // Keep Pi branch verification as the final asynchronous check after foreground PID lookup so a
    // same-PID branch switch during `stillInFront` cannot commit paste or Enter into the wrong branch.
    if (identity.agent === "pi") {
      if (!identity.piSession) {
        return fail(withCheck(new HerdrError("input_not_ready", "Pi's session could not be confirmed; review the saved message before sending it"), "pi-session-unpinned"));
      }
      try {
        checkPiTarget(identity, await piTarget(paneId, identity));
      } catch (error) {
        return fail(error);
      }
    }
    // Re-check synchronous invariants last, after every async I/O step (foreground lookup, hc attach, Pi branch).
    return stillCurrent();
  };

  const targetGuard: WriteTargetGuard = {
    confirm,
    stillCurrent,
    refusal: () => failure,
  };
  return { ...base, targetGuard };
}

/**
 * Chains a final live-screen/dialog confirmation AFTER the writer's own `targetGuard.confirm()`
 * (foreground PID/birth), so no async I/O yields between that final screen check and the
 * synchronous write guard (`stillCurrent` + `guard`) before transport bytes leave.
 * `ask` takes that whole chain and may ask it again, never a part of it.
 */
export function withFinalConfirm(writer: Writer, confirm?: () => Promise<boolean>, ask: (whole: () => Promise<boolean>) => Promise<boolean> = (whole) => whole()): { writer: Writer; confirm?: (() => Promise<boolean>) | undefined } {
  if (!confirm) return { writer, confirm };
  if (writer.kind !== "ovis" || !writer.targetGuard?.confirm) return { writer, confirm: () => ask(confirm) };
  const base = writer.targetGuard;
  return {
    writer: {
      ...writer,
      targetGuard: {
        ...base,
        confirm: () => ask(async () => await confirm() && await base.confirm!() && await confirm()),
      },
    },
  };
}
