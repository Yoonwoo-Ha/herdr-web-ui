import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { agentSessionKey } from "../../../packages/protocol/live-session.ts";
import { randomBytes } from "node:crypto";
import type { HerdrPane, InteractivePrompt, PanePromptResponse, SessionSnapshot, SlashCommand } from "../../../packages/protocol/protocol.ts";
import { cachedPaneCommands } from "./commands.ts";
import { builtinCommands } from "./command-catalog.ts";
import { piRecordText } from "../agents/pi/pi-delivery.ts";
import { agentProcesses, readCommandTranscript } from "./transcript-paths.ts";
import { agentProcessInFront } from "./agent-process.ts";
import { resolveAgent } from "../agents/common/pane-context.ts";
import { processAlive, processStartedAt, processStartUpperBoundAsync } from "../platform/process-start.ts";
import { commandInvocations, commandOutcome, CommandReservations, dialogSettlingScreen, ownsCommandDialog, WINDOW_MS as COMMAND_WINDOW_MS, type CommandSend } from "./outcome.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { paneProcessInfo, type ProcessInfo } from "../herdr/client.ts";
import { PI_BUILTIN_REGISTRY } from "../skills/pi.ts";
import { heldOmoProcess } from "../agents/omo/omo.ts";
import type { ApprovalHub, CommandEvent } from "../approvals/hub.ts";
import { registry } from "../dialogs/registry.ts";
import { parsedByPublicPrompt } from "../dialogs/shared.ts";
import { liveScreen, parsePrompt } from "../dialogs/live.ts";
import { INVISIBLE_CHAR_RE } from "../dialogs/claude.ts";

export const heldCandidates = new Map<string, { text: string; at: number }>();
const HELD_WINDOW_MS = 10 * 60_000;
type PaneCommandSend = CommandSend & {
  store: string | null;
  visibility?: {
    readonly terminalId: string;
    discovering: boolean;
    identity: string;
    process?: { readonly pid: number; readonly started: number | null; readonly held?: true } | null;
    /**
     * No foreground process matched the agent when binding (native Windows lists only the shell; an executable
     * named otherwise than its kind), or the read failed: nothing can show a replacement, so the session the same
     * agent reports in this terminal is adopted.
     */
    unmatched?: true;
    /**
     * The agent herdr named for the pane when the send was made: herdr names an OmO pane `pi`, and a session it
     * reports there is labelled so, never `omo`. An unmatched send adopts a session under this label too.
     */
    readonly label?: string | null | undefined;
    /**
     * The identity herdr still reported from an earlier process when this send went to a later one (a restarted
     * Claude Code keeps its old session id until its first turn): the send waits for its own session, as one sent
     * before any session does, and is never adopted into this one; only within STALE_SESSION_LAG_MS, and not past a
     * later Chat session change.
     */
    stale?: string;
    binding?: Promise<void> | undefined;
    misses?: number;
    replaced?: true;
  };
  sessionChange?: { readonly terminalId: string; identity?: string };
};
/** What the chat last sent to each pane: Claude Code puts that text back in its input box when the send is cancelled right after it. */
export const chatSent = new Map<string, { text: string; commands: PaneCommandSend[]; reservations: CommandReservations }>();

const outcomeIdentity = (pane: HerdrPane): string => JSON.stringify([pane.terminal_id, agentSessionKey(pane.agent_session)]);

/**
 * The agent process in front (agentProcessInFront, as a pending send is bound), keyed by its pid and, on Linux, its
 * start time; never the process-group id. `held`: the OmO process holding a session (heldOmoProcess), which an
 * argv-silent custom OmO is known by alone, so a send is not bound to its bundled SDK child; a process bound so is
 * marked `held` and keyed by its start on macOS too (the kernel's record, no `ps`). With `bound`, that process only,
 * while herdr still lists it as one of the agent's, or it is the OmO it was bound as: a holder counts only while its
 * start is readable (never on Windows, which hands a finished agent's pid to the next process at once), and a later
 * start under that pid is another process (checkBoundProcess).
 */
function outcomeProcess(info: ProcessInfo | undefined, agent: string, bound?: number, held?: number | null):
  { pid: number; started: number | null; held?: true } | null {
  const running = agentProcessInFront(info, agent, bound, held);
  if (!running) return null;
  const heldStart = running.pid === held ? processStartedAt(running.pid) : null;
  if (bound !== undefined && (running.pid !== bound || heldStart === null && agentProcesses([running], agent).length === 0)) return null;
  return heldStart !== null ? { pid: running.pid, started: heldStart, held: true }
    : { pid: running.pid, started: process.platform === "linux" ? processStartedAt(running.pid) : null };
}

const heldOmoOf = async (pane: HerdrPane | null | undefined, agent: string, info: ProcessInfo | undefined): Promise<{ pid: number; started: number | null } | null> =>
  pane && agent === "omo" ? await heldOmoProcess(pane, info?.foreground_processes ?? []).catch(() => null) : null;

/**
 * outcomeProcess for a send, the OmO holder keyed by the start its holder check verified: a pid reused between that
 * check and this read is another process, which the next poll tells apart (checkBoundProcess), never the holder (#2190).
 */
function sentToProcess(info: ProcessInfo | undefined, agent: string, held: { pid: number; started: number | null } | null): { pid: number; started: number | null; held?: true } | null {
  const found = outcomeProcess(info, agent, undefined, held?.pid ?? null);
  return found?.held && held ? { ...found, started: held.started } : found;
}

const BINDING_WAIT_MS = 250;

/**
 * How long after a send herdr may still report the session of the process before a restart: a restarted Claude Code
 * keeps the old id until its first turn, seen live for 20 s (F2 r3) and for at least 45 s (todo 42's probe). A send
 * waiting for its own session (`stale`) adopts the next one only this long; after that it stays with the session it
 * was made in, like any other send, so a resumed session (claude -c, codex resume) that truly kept its id does not
 * carry its rows into a later one for long.
 */
const STALE_SESSION_LAG_MS = 60_000;

const sameProcess = (a: { pid: number; started: number | null }, b: { pid: number; started: number | null }): boolean =>
  a.pid === b.pid && (a.started === null || b.started === null || a.started === b.started);

/**
 * Records which agent process a send went to, so its row follows that process (commandOutcomes), also when no browser
 * polls until after a replacement. Every send is bound, not only one made before the session is known: herdr can keep
 * reporting a restarted Claude Code's old session id until its first turn, so the session alone would keep the old
 * process's rows. Recording never holds delivery: nothing here is awaited.
 * `seen`: herdr's foreground answer read before this send, which is the process it went to. Without one, the read
 * starts alongside delivery and can answer after a replacement: a process that started at or after the send never
 * received it, so the send is left unidentified rather than bound to it. Outside Linux and macOS no start time is
 * known and the answer is taken as the send-time one. `pane`: the pane the send went to, which places an OmO's
 * session holder (heldOmoProcess). `held`: that holder as the caller already checked it (a queued send's pending
 * context), or null when its process is no holder: then no holder is read again, so two holders listed in another
 * order meanwhile cannot move the send to the other one (#2190).
 */
export function bindCommandProcess(paneId: string, command: PaneCommandSend | undefined, seen?: ProcessInfo, pane?: HerdrPane | null,
  held?: { pid: number; started: number | null } | null): void {
  const visibility = command?.visibility;
  if (!command || !visibility || visibility.process !== undefined || visibility.binding) return;
  const sentAt = Date.now();
  visibility.binding = (async () => {
    if (seen) {
      await Promise.resolve();
      visibility.process = sentToProcess(seen, command.agent, held !== undefined ? held : await heldOmoOf(pane, command.agent, seen));
      if (!visibility.process) visibility.unmatched = true;
      return;
    }
    const info = await paneProcessInfo(paneId).catch(() => undefined);
    const found = sentToProcess(info, command.agent, held !== undefined ? held : await heldOmoOf(pane, command.agent, info));
    const startedBy = found ? await processStartUpperBoundAsync(found.pid) : null;
    visibility.process = found && (startedBy === null || startedBy < sentAt) ? found : null;
    if (!found) visibility.unmatched = true;
  })().finally(() => { visibility.binding = undefined; });
}

function checkBoundProcess(visibility: NonNullable<PaneCommandSend["visibility"]>, agent: string, processes: ProcessInfo):
  { pid: number; started: number | null } | null {
  const original = visibility.process!;
  const current = outcomeProcess(processes, agent, original.pid, original.held ? original.pid : null);
  if (current) {
    visibility.misses = 0;
    if (original.started !== null && current.started !== null && original.started !== current.started) visibility.replaced = true;
    return current;
  }
  // Out of the foreground is not gone: a suspended agent (Ctrl+Z) or another process group holding the
  // terminal is still the same process. On Linux /proc says whether the pid is gone, or reused under another
  // start time. Elsewhere a gone pid is proof; a live one is the same process on macOS and the other Unixes,
  // which hand a pid out again only after the whole range, but not on Windows, which reuses a finished
  // process's number at once. Where none of that can say, two looks in a row without the process say so.
  if (process.platform === "linux") {
    const started = processStartedAt(original.pid);
    if (started === null || original.started !== null && started !== original.started) visibility.replaced = true;
    else if (original.started === null && (visibility.misses = (visibility.misses ?? 0) + 1) >= 2) visibility.replaced = true;
    return null;
  }
  const alive = processAlive(original.pid);
  if (!alive) visibility.replaced = true;
  else if (process.platform === "win32" && (visibility.misses = (visibility.misses ?? 0) + 1) >= 2) visibility.replaced = true;
  return null;
}

export function prepareCommandSend(pane: HerdrPane, text: string, screen = ""): PaneCommandSend | undefined {
  if (!/(?:^|\s)[/$@]\S/u.test(text)) return undefined;
  const cached = cachedPaneCommands(pane);
  const agent = cached?.agent ?? resolveAgent(pane).agent;
  if (!agent) return undefined;
  return commandSendFrom(pane, agent, cached?.commands ?? builtinCommands(agent), text, screen);
}

/**
 * Whether Pi runs `text` as something it keeps no record of as sent, read as Pi's submit handler reads
 * the trimmed text: a builtin such as `/model` runs without a user record, and `!command` is recorded
 * as the shell's output. So no record can ever confirm a Chat receipt for it. A builtin's name with an
 * argument it does not take (`/new please`) and a lone `!` are messages Pi records as typed, matched
 * as Pi matches them (case and all). Any other `/name` keeps its receipt: whether it is a prompt
 * template or an extension's command depends on what that Pi loaded, which no catalog proves, and
 * pi-delivery.ts settles it on the first record Pi writes after it. A skill is read back from its record.
 */
export function piRunsCommand(text: string): boolean {
  const typed = piRecordText(text);
  if (typed.startsWith("!")) return (typed.startsWith("!!") ? typed.slice(2) : typed.slice(1)).trim().length > 0;
  const name = /^\/(\S+)(?:\s|$)/u.exec(typed)?.[1];
  if (!name) return false;
  // the full registry, not the Chat menu: a builtin Chat leaves unlisted (`/reload`) still runs when typed
  const takesArgument = PI_BUILTIN_REGISTRY.get(name);
  if (takesArgument === undefined) return false;
  return typed === `/${name}` || (takesArgument && typed.startsWith(`/${name} `));
}

/** A hint only: what that Pi loaded may differ, so the receipt stays (pi-delivery.ts settles it on the first record after it). */
export function piListsTemplate(pane: HerdrPane, text: string): boolean {
  const name = /^\/(\S+)(?:\s|$)/u.exec(piRecordText(text))?.[1];
  const cached = cachedPaneCommands(pane);
  return name !== undefined && cached?.agent === "pi" && cached.commands.some((row) =>
    row.trigger === undefined && row.source !== "builtin" && row.source !== "skill" && row.name === name);
}

/**
 * Bare `/resume` from Chat to an agent whose sessions Ovis lists. Today's Chat opens Earlier sessions for it and never
 * sends it; an app of 0.5.16 or older (the Android 1.0.13 shell bundles one) still sends it as plain text since the
 * catalog stopped marking `/resume` terminal-only. The PC answers it as a pane-only command and types nothing, so
 * the agent's own session picker never opens under Chat.
 */
function olderAppResume(agent: string, commands: readonly SlashCommand[], text: string): boolean {
  return /^\/resume$/iu.test(text.trim()) && agentDriver(agent).resume !== undefined
    && commands.some((row) => (row.trigger ?? "/") === "/" && row.source === "builtin" && row.name === "resume");
}

export function commandSendFrom(pane: HerdrPane, agent: string, commands: SlashCommand[], text: string, screen = ""): PaneCommandSend | undefined {
  const invocations = commandInvocations(agent, text, commands);
  if (invocations.length === 0) return undefined;
  const first = invocations[0]!;
  const withheld = olderAppResume(agent, commands, text);
  // a row whose every form takes an argument, sent without one, opens the agent's own picker in the pane
  const row = text.trim().toLocaleLowerCase() === `/${first.name.toLocaleLowerCase()}`
    ? commands.find((row) => (row.trigger ?? "/") === "/" && row.name.toLocaleLowerCase() === first.name.toLocaleLowerCase()) : undefined;
  const pickerOnly = (row?.forms?.length ?? 0) > 0 && !row!.forms!.some((form) => form.match === "bare");
  const sessionChange = !withheld && /^\/(?:clear|new|reset|resume)(?:\s|$)/iu.test(text.trim())
    && commands.some((row) => row.source === "builtin" && row.name === first.name);
  return { id: randomBytes(12).toString("hex"), text, at: Date.now(), agent, identity: outcomeIdentity(pane),
    visibility: { terminalId: pane.terminal_id, discovering: pane.agent_session == null, identity: outcomeIdentity(pane), label: pane.agent },
    screen, invocations, form: first.form ?? null, store: null,
    ...(withheld ? { withheld: true as const } : {}),
    ...(withheld || pickerOnly ? { terminalRequired: true as const } : {}),
    ...(sessionChange ? { sessionChange: { terminalId: pane.terminal_id } } : {}) };
}

type SubmittedListener = (paneId: string, prompt: boolean, sentAt: number | undefined) => void;
const submittedListeners = new Set<SubmittedListener>();

/**
 * `prompt`: it is a prompt, which begins a turn; a slash command may run with none, and Claude Code may hold a
 * message with invisible characters.
 */
export function onChatSubmitted(listener: SubmittedListener): () => void {
  submittedListeners.add(listener);
  return () => { submittedListeners.delete(listener); };
}

/** A message the chat just sent to a pane: one with invisible characters may be held by Claude Code. */
export function noteSubmitted(paneId: string, text: string, command?: PaneCommandSend, sentAt?: number): void {
  const previous = chatSent.get(paneId)?.commands ?? [];
  const reservations = chatSent.get(paneId)?.reservations ?? new CommandReservations();
  reservations.close(command?.text ?? text, command?.at ?? Date.now());
  if (command) reservations.add(command, registry.readersFor(command.agent));
  const commands = command ? [...previous, command].slice(-5) : previous;
  chatSent.delete(paneId);
  chatSent.set(paneId, { text, commands, reservations });
  if (chatSent.size > 128) chatSent.delete(chatSent.keys().next().value!);
  if (command) heardBefore(paneId, command);
  if (INVISIBLE_CHAR_RE.test(text)) heldCandidates.set(paneId, { text, at: Date.now() });
  else heldCandidates.delete(paneId);
  const prompt = !INVISIBLE_CHAR_RE.test(text) && !text.trimStart().startsWith("/");
  // the message is sent: what a listener makes of it must not turn the send into a failure
  for (const listener of submittedListeners) {
    try { listener(paneId, prompt, sentAt); } catch (error) { console.error(`chat send on ${paneId}: a listener failed: ${error instanceof Error ? error.message : String(error)}`); }
  }
}

export function lastChatSubmitted(paneId: string): string | null {
  return chatSent.get(paneId)?.text ?? null;
}

export function noteCommandEvidence(paneId: string, id: string, evidence: NonNullable<Parameters<typeof commandOutcome>[2]["evidence"]>): void {
  const commands = chatSent.get(paneId)?.commands ?? [];
  const index = commands.findIndex((sent) => sent.id === id);
  const sent = commands[index];
  if (!sent) return;
  sent.outcome = commandOutcome(paneId, sent, { now: Date.now(), evidence, nextAt: commands[index + 1]?.at });
}

/** What a hook told of a command it ran that no send matched yet: the send is noted once herdr has taken its keys. */
type HeardCommand = CommandEvent & { agent: string; at: number };
export const hookHeard = new Map<string, HeardCommand[]>();
const HOOK_HEARD_MAX = 8;
const HOOK_HEARD_MS = 30_000;

/**
 * Whether the command a hook told of at `at` is `sent`: to the same agent, after it was sent and within its window, from
 * the process it was sent to, the same command (the builtin `/clear`, `/new` and `/reset` all start the next session as a
 * clear; a skill named clear is not one) with the same argument where the hook names it.
 */
function hookRan(sent: PaneCommandSend, agent: string, { name, builtin, args }: CommandEvent, at: number): boolean {
  if (sent.agent !== agent || at <= sent.at || at >= sent.at + COMMAND_WINDOW_MS || sent.outcome?.state === "result-observed"
    || sent.visibility?.replaced) return false;
  const invocation = sent.invocations[0];
  if (invocation === undefined) return false;
  if (builtin && name === "clear") return sent.sessionChange !== undefined && invocation.name !== "resume";
  return sent.sessionChange === undefined && invocation.name === name && (args === undefined || invocation.argument.trim() === args.trim());
}

/**
 * A command the agent's own hook said it ran (apps/host/approvals/hub.ts): the result of the oldest open send of it, even
 * when another send followed it (a `/compact` takes a while). One told before the send is noted (herdr answers the keys
 * after the agent has them) waits a while for it.
 */
export function noteHookCommand(paneId: string, agent: string, command: CommandEvent, at = Date.now()): void {
  const sent = (chatSent.get(paneId)?.commands ?? []).find((sent) => hookRan(sent, agent, command, at));
  if (sent) return noteCommandEvidence(paneId, sent.id, { kind: "native", at, named: true });
  const heard = (hookHeard.get(paneId) ?? []).filter((entry) => at - entry.at < HOOK_HEARD_MS);
  heard.push({ ...command, agent, at });
  hookHeard.delete(paneId);
  hookHeard.set(paneId, heard.slice(-HOOK_HEARD_MAX));
  if (hookHeard.size > 128) hookHeard.delete(hookHeard.keys().next().value!);
}

/** A hook that told of `sent` before it was noted. */
function heardBefore(paneId: string, sent: PaneCommandSend): void {
  const heard = hookHeard.get(paneId) ?? [];
  const index = heard.findIndex((entry) => hookRan(sent, entry.agent, entry, entry.at));
  if (index < 0) return;
  const [entry] = heard.splice(index, 1);
  noteCommandEvidence(paneId, sent.id, { kind: "native", at: entry!.at, named: true });
}

export async function commandOutcomes(paneId: string, pane: HerdrPane, prompt: InteractivePrompt | null, screen: string | undefined, readSendId: string | undefined, codexHome?: string, snapshot?: SessionSnapshot): Promise<NonNullable<PanePromptResponse["outcomes"]>> {
  if (!chatSent.get(paneId)?.commands.length) return [];
  chatSent.get(paneId)?.reservations.prune(Date.now());
  screen ??= await liveScreen(paneId).catch(() => "");
  const commands = chatSent.get(paneId)?.commands ?? [];
  const now = Date.now();
  const identity = outcomeIdentity(pane);
  const bindings = commands.flatMap((sent) => sent.visibility?.binding ? [sent.visibility.binding] : []);
  if (bindings.length > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(bindings), new Promise((resolve) => { timer = setTimeout(resolve, BINDING_WAIT_MS); })]);
    clearTimeout(timer);
  }
  const watched = commands.filter((sent) => sent.visibility?.process && !sent.visibility.replaced
    && (sent.visibility.discovering || now < sent.at + COMMAND_WINDOW_MS));
  // The transcript can be megabytes; read it only while a send can still change from it.
  const open = commands.some((sent) => sent.outcome?.state !== "result-observed" && !sent.terminalRequired
    && !(sent.agent === "omp" && sent.invocations[0]?.name.toLocaleLowerCase() === "btw")
    && now < sent.at + COMMAND_WINDOW_MS);
  // one read of the pane's processes serves the binding checks and the transcript's lookup alike; a read that
  // failed answers neither, and the lookup asks herdr itself (an attach client found there names the job's session)
  let processes: ProcessInfo | undefined;
  let processesRead = false;
  if (watched.length > 0 || open) {
    try {
      processes = await paneProcessInfo(paneId);
      processesRead = true;
    } catch {}
  }
  for (const [index, sent] of commands.entries()) {
    const visibility = sent.visibility;
    if (!visibility || visibility.replaced) continue;
    // bound to another process than an earlier send under the same identity: herdr still reports the session
    // of the process before, and this send waits for its own (a send no process was bound to is no evidence)
    if (!visibility.discovering && visibility.stale === undefined && visibility.process
      && commands.slice(0, index).some((earlier) => earlier.visibility?.identity === visibility.identity
        && (earlier.visibility.replaced || earlier.visibility.process && !sameProcess(earlier.visibility.process, visibility.process!)))) {
      visibility.discovering = true;
      visibility.stale = visibility.identity;
    }
    if (visibility.stale !== undefined && visibility.discovering
      && (now >= sent.at + STALE_SESSION_LAG_MS || commands.slice(index + 1).some((later) => later.sessionChange))) {
      visibility.discovering = false;
    }
    const current = processes && watched.includes(sent) ? checkBoundProcess(visibility, sent.agent, processes) : null;
    // A send's own session is adopted while its bound process runs. With no process bound (native Windows
    // lists only the shell; an executable named otherwise than its kind), nothing can show a replacement,
    // so the session that appears in the same terminal is taken as its own, when it is the same agent's:
    // reported under its kind, or under the label herdr gave the pane at the send (an OmO pane's `pi`).
    if (visibility.discovering && !visibility.replaced && pane.agent_session && identity !== visibility.stale
      && visibility.terminalId === pane.terminal_id
      && (current || visibility.unmatched && [sent.agent, visibility.label].includes(pane.agent_session.agent))) {
      visibility.identity = identity;
      visibility.discovering = false;
      if (sent.sessionChange) sent.sessionChange.identity = identity;
    }
  }
  const sameSession = (sent: PaneCommandSend): boolean => !sent.visibility?.replaced
    && (sent.visibility?.identity ?? sent.identity) === identity;
  const transcript = open
    ? await readCommandTranscript(paneId, codexHome, { snapshot, ...processesRead ? { processes: processes ?? null } : {} }).catch(() => null)
    : null;
  if (transcript) chatSent.get(paneId)?.reservations.observeTranscript(outcomeIdentity(pane), transcript.identity, transcript.records, readSendId);
  const parsed = prompt ? parsedByPublicPrompt.get(prompt) : undefined;
  const readIndex = commands.findIndex((sent) => sent.id === readSendId);
  const outcomes = commands.map((sent, index) => {
    if (index > readIndex) return sent.outcome ?? commandOutcome(paneId, sent, { now });
    const same = sameSession(sent);
    const latest = index === commands.length - 1 && same && sent.closedAt === undefined && now < sent.at + COMMAND_WINDOW_MS;
    const reader = parsed ? registry.readerFor(parsed.responder) : undefined;
    const readers = registry.readersFor(sent.agent);
    const before = parsePrompt(sent.agent, sent.screen);
    const dialog = latest && prompt && parsed && reader && reader.kind !== "result" && !prompt.fallback && parsed.id !== before?.id
      && ownsCommandDialog(sent, parsed, screen, reader, readers)
      ? { id: prompt.id, reader: reader.id } : undefined;
    if (dialog && (!sent.form?.dialog || sent.form.dialog === dialog.reader)) {
      sent.dialogId = dialog.id;
      sent.dialogObserved = true;
    }
    else sent.dialogId = undefined;
    if (latest && pane.agent_status === "blocked" && !prompt && reader?.kind !== "result") sent.waitingSince ??= now;
    else sent.waitingSince = undefined;
    if (latest && sent.form?.interaction === "dialog" && !sent.dialogObserved && (!prompt || prompt.fallback)
      && isAgentAtRest(pane.agent_status)) {
      const content = dialogSettlingScreen(screen, sent.agent, readers);
      if (content === dialogSettlingScreen(sent.screen, sent.agent, readers)) sent.settled = undefined;
      else if (sent.settled?.screen !== content) sent.settled = { screen: content, since: now };
    } else sent.settled = undefined;
    const nextAt = commands[index + 1]?.at ?? (!same ? now : undefined);
    const observed = commandOutcome(paneId, sent, {
      now, nextAt, screen: latest ? screen : undefined, resultScreen: same ? screen : undefined,
      // the snapshot came before the screen read; a detection read is the live screen, whatever a device scrolled
      top: pane.scroll?.max_offset_from_bottom,
      readers, dialog, settledSince: sent.settled?.since,
      waitingSince: sent.waitingSince,
      transcriptAt: same && sent.transcriptEvidence && sent.transcriptEvidence.at < (sent.transcriptClosedAt ?? Infinity)
        ? sent.transcriptEvidence.at : undefined,
    });
    sent.outcome = observed;
    return observed;
  });
  // The last Chat /clear, /new or resume may itself change sessions. Keep its receipt in
  // that next conversation only; a session change is not proof that the command completed.
  for (const [index, sent] of commands.entries()) {
    const change = sent.sessionChange;
    if (!change || change.identity !== undefined || sent.visibility?.replaced || sameSession(sent)) continue;
    const next = commands[index + 1];
    if (next && next.identity !== sent.identity && next.at < sent.at + COMMAND_WINDOW_MS && change.terminalId === pane.terminal_id) {
      change.identity = next.identity;
    } else if (index === commands.length - 1 && index <= readIndex && sent.closedAt === undefined
      && now < sent.at + COMMAND_WINDOW_MS && pane.agent_session && change.terminalId === pane.terminal_id) {
      change.identity = identity;
    }
  }
  return outcomes.filter((_, index) => {
    const sent = commands[index]!;
    return !sent.visibility?.replaced && (sameSession(sent) || sent.sessionChange?.identity === identity);
  });
}

/** What the chat sent a pane that Claude Code may be holding, for the readers that ask whether it waits. */
export let approvalHub: ApprovalHub | null = null;

/** Whether the approval hub holds a request of a pane, for a dialog that is a card only then (ParsedPrompt.approvalHeldOnly). */
export function readHeldApprovals(hub: ApprovalHub | null): void {
  approvalHub = hub;
}

export function heldCandidate(paneId: string): string | null {
  const entry = heldCandidates.get(paneId);
  if (!entry) return null;
  if (Date.now() - entry.at > HELD_WINDOW_MS) { heldCandidates.delete(paneId); return null; }
  return entry.text;
}
