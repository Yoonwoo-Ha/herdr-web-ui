/**
 * The recognized stores are provider-native and read-only:
 * - Codex: native rollout JSONL, resolved by session metadata/open descriptors
 *   or a unique pane-text match for shared app-server TUIs (codex.ts).
 * - Claude Code: herdr's agent.get names the session id, the transcript lives
 *   at ~/.claude/projects/<project>/<session>.jsonl (claude-store.ts finds it).
 * - omp: herdr's agent.get hands us the session jsonl path outright under
 *   ~/.omp/agent/sessions/<cwd-slug>/, or ~/.omp/profiles/<name>/agent/sessions/<cwd-slug>/
 *   for `omp --profile <name>` — same shape of truth, one less hop. The path is held to the store
 *   the pane's omp process writes to, which its argv and environment may move (omp.ts
 *   ompStoreLayout); when herdr names none of it, the pane's omp process does.
 * - omo: herdr knows nothing about its store and its label for the pane flips
 *   between `pi` and `claude` as omo spawns model CLIs, so the pane's process
 *   tree routes it and process/session evidence selects a unique transcript
 *   under <its agent dir>/sessions/<cwd-slug>/ (~/.omo/agent unless the process
 *   moved it with OMO_CODING_AGENT_DIR). It writes omp's session shape, so
 *   parseOmpTranscript (transcript-records.ts) reads it.
 * - gjc: its native extension reports the active session for its live process
 *   (gjc-native.ts, gjc-runtime.ts). It writes omp's session shape too.
 * - pi: herdr's agent.get names the session jsonl outright under
 *   ~/.pi/agent/sessions/<cwd-slug>/ (pi.ts). Its records are the session shape
 *   parseOmpTranscript reads, but its file is an entry tree, not a log: /tree
 *   moves the leaf and appends beside the path it left (pi-tree.ts), so the
 *   stream is projected onto the branch the leaf stands on before it is read.
 * - OpenCode: herdr's integration reports the session id, and OpenCode 2 keeps the
 *   session in its own SQLite store (opencode.ts), read by `seq` rather than by
 *   byte offset: its cursors name rows, and it pages and caches on its own.
 */

import { remember } from "../platform/remember.ts";
import { isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fstatSync, readFileSync, realpathSync, statSync, type Stats } from "node:fs";
import { stat as statAsync } from "node:fs/promises";
import { readStatuslineContext } from "../agents/claude/statusline.ts";
import nodePath from "node:path";
import { agentDriver } from "../agents/agent-driver.ts";
import { dshToolOutput } from "../agents/dsh/dsh.ts";
import { kiroToolOutput } from "../agents/kiro/kiro.ts";

import type { ConversationMetadata } from "../../../packages/protocol/protocol.ts";
import { OPENCODE_LAST_SEEN_SOURCE } from "../../../packages/protocol/opencode-session.ts";
import { herdrSocketPath, paneProcessInfo, paneRead, paneScrollInfo, sessionSnapshot, snapshotProcessInfo } from "../herdr/client.ts";
import { capabilities } from "../runtime/capabilities.ts";
import type { PaneScrollInfo } from "../../../packages/protocol/runtime-api.ts";
import { servedConnection, servedStatus } from "../approvals/codex.ts";
import type { ServedThreadSettings } from "../approvals/codex-status.ts";
import { codexFreshSession, codexHistorySegments, defaultCodexHome, readRange, rolloutThread } from "../agents/codex/codex.ts";
import { codexDisplayPage } from "./codex-history-view.ts";
import { endDisplayBinding } from "./codex-display-bind.ts";
import { finish } from "../agents/common/codex-images.ts";
import { opencodeDatabasePath, opencodeFreshSession, opencodeReadKey, opencodeToolOutput } from "../agents/opencode/opencode.ts";
import { DevinHistoryUnavailable } from "../agents/devin/devin.ts";
import { grokUnifiedPage } from "../agents/grok/grok-unified.ts";
import { grokProjection, grokToolOutput } from "../agents/grok/grok.ts";
import { AGY_CATALOG_BYTES, agyDatabasePath, agyToolOutput } from "../agents/agy/agy.ts";
import { agyFreshSession, resolveAgyStore, sameAgyStore } from "../agents/agy/agy-store.ts";
import { museToolOutput } from "../agents/muse/muse.ts";
import { lettaToolOutputOffThread } from "../agents/letta/letta.ts";
import { geminiToolOutput } from "../agents/gemini/index.ts";
import { lettaLocalSettings } from "../agents/letta/letta-store.ts";
import { kimiToolOutput } from "../agents/kimi/kimi.ts";
import { windowsTableWatermark } from "../platform/windows-processes.ts";
import { piBranchRecords } from "../agents/pi/pi-tree.ts";
import { copilotOffsetOutput, copilotOutput } from "../agents/copilot/copilot.ts";
import { openCopilotFile } from "../agents/copilot/copilot-store.ts";
import type { ToldMode } from "../approvals/hub.ts";
import { answerVersion, bindFile, ConversationNotStarted, ConversationReadPending, ConversationUnavailable, copilotRecoverable, openBound, type ConversationPage, HistoryChanged, type RecognizedConversation, type StreamSource } from "../agents/common/conversation-shared.ts";
import { hermesToolOutput } from "../agents/hermes/hermes.ts";

import { isContextClear, piMessage, piResults, withHcNotes } from "../agents/common/transcript-records.ts";
import { claudeResultText, entryHostToolResults, isHostHandoff, type TranscriptEntry } from "../agents/claude/claude-transcript.ts";
import { POLL_TOOL, REPL_TOOL, replDeliveries, replDispatched, replOutput, virtualCallOutput } from "../agents/claude/claude-code-mode.ts";
import { launchedAgents } from "./launched-agents.ts";
import { agyInterruptedAtRest, readsStartScreen, startScreenMetadata } from "../agents/common/start-screen.ts";
import { isCustomAgyStatusRow } from "../dialogs/agy.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { codexOutputText } from "../agents/codex/codex-transcript-parser.ts";
import { writtenSessions, copilotBindings, PANE_READS_MAX, rememberPaneRead, rememberPaneSession, rememberClaudePreviewTarget, rememberCodexPreviewTarget, rememberPaneDevin, noteBinding, rebound, forgets, forgottenSince } from "./transcript-state.ts";
import { withKnownClaudePane } from "../agents/claude/transcript-claude.ts";
import { copilotHistoryIdentity, RevisionUnchecked, authorizedFile, pageFile, readSettled, transcriptStream, readStream, windowStart, readAuthorized } from "./transcript-stream.ts";
import { copilotTranscriptPath, type ResolvedTranscript, type NativeTranscript, resolveTranscript, paneTranscript } from "./transcript-paths.ts";
import { IMAGE_SEARCH_WINDOW, linesWithSteps, NOT_A_RECORD, UNREAD, recordShapeSteps, scanStringSteps } from "./transcript-images.ts";
import { transcriptPage, agyTranscriptPage } from "./transcript-pages.ts";

export { isOmoProcess } from "../agents/omo/omo.ts";
export { devinSessionForPane, isDevinProcess } from "../agents/devin/devin-session.ts";
export { createClaudeTranscriptParser, parseClaudeTranscript, unwrapPastes } from "../agents/claude/claude-transcript.ts";
export { TRANSCRIPT_WINDOW_BYTES, ConversationReadPending, ConversationUnavailable, ConversationNotStarted, HistoryChanged, answerVersion, type RecognizedConversation, type ConversationPage } from "../agents/common/conversation-shared.ts";

/** The permission mode the hook of a Claude Ovis started in a pane last told, and in which session (the approval hub's). */
let toldMode: (paneId: string) => ToldMode | null = () => null;
export function readToldModes(read: ((paneId: string) => ToldMode | null) | null): void {
  toldMode = read ?? (() => null);
}

/**
 * `answer` with the permission mode a hook told in `session`, the session the answer's transcript is: a mode told in
 * another one (before a /resume or a /clear, or by an agent no longer running there) leaves the transcript's.
 */
export function withToldMode<T extends Pick<RecognizedConversation, "metadata" | "version">>(answer: T, told: ToldMode | null, session: string): T {
  if (told === null || told.session !== session || told.mode === answer.metadata.permission_mode) return answer;
  return { ...answer, metadata: { ...answer.metadata, permission_mode: told.mode }, version: answerVersion(answer.version, told.mode) };
}

/**
 * The rollout records the model requested for a turn, and its effort only once that turn starts.
 * The server can name a reroute or a settings change without writing the rollout. Reuse the
 * existing Plan icon's metadata value, but leave other Codex modes unmarked.
 */
function withServedCodex(answer: RecognizedConversation, settings: ServedThreadSettings | undefined, reroutedModel?: string | null): RecognizedConversation {
  const { metadata } = answer;
  const model = reroutedModel ?? settings?.model ?? metadata.model;
  const reasoning_effort = settings?.effort ?? metadata.reasoning_effort;
  const plan = settings?.plan;
  const permission_mode = plan === true ? "plan" : plan === false ? undefined : metadata.permission_mode;
  if (model === metadata.model && reasoning_effort === metadata.reasoning_effort && permission_mode === metadata.permission_mode) return answer;
  const current = { ...metadata, model, reasoning_effort };
  if (permission_mode === undefined) delete current.permission_mode;
  else current.permission_mode = permission_mode;
  return { ...answer, metadata: current, version: answerVersion(answer.version, JSON.stringify([model, reasoning_effort, permission_mode])) };
}

const PROCESS_VERSION = randomUUID();

function copilotPrefix(paneId: string, identity: string, path: string): string {
  const previous = copilotBindings.get(paneId);
  if (previous?.identity === identity) return previous.prefix;
  const prefix = `cp${createHash("sha256").update(`${PROCESS_VERSION}\0${paneId}\0${identity}\0${randomUUID()}`).digest("hex").slice(0, 16)}.`;
  remember(copilotBindings, paneId, { identity, prefix, session: nodePath.basename(nodePath.dirname(path)) }, PANE_READS_MAX);
  return prefix;
}

function copilotPage(page: ConversationPage, prefix: string): ConversationPage {
  const unbind = (cursor?: string): string | undefined => {
    if (cursor === undefined) return undefined;
    if (!cursor.startsWith(prefix)) throw new HistoryChanged();
    return cursor.slice(prefix.length);
  };
  return { before: unbind(page.before), since: unbind(page.since), from: unbind(page.from), prompts: page.prompts };
}

function bindCopilotAnswer(answer: RecognizedConversation, prefix: string): RecognizedConversation {
  return {
    ...answer,
    history_id: `${prefix}${answer.history_id}`,
    cursor: answer.cursor === null ? null : `${prefix}${answer.cursor}`,
    version: answerVersion(prefix, answer.version),
    turns: answer.turns.map((turn) => ({
      ...turn,
      parts: turn.parts.map((part) => part.kind === "tool" && part.output_ref
        ? { ...part, output_ref: `${prefix}${part.output_ref}` } : part),
    })),
  };
}

const AGY_WRITE_RACE_MS = 5000;

/**
 * What an Agy ledger and its conversation database (with its write-ahead log) hold, by file, size and times, or null
 * when one cannot be looked at: two that differ tell that Agy wrote between the looks.
 */
async function statOptional(path: string): Promise<Stats | undefined> {
  try {
    return await statAsync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function agyWriteStamp(path: string): Promise<string | null> {
  const catalog = agyDatabasePath(path);
  try {
    const stats = await Promise.all([path, catalog, `${catalog}-wal`].map((file) => statOptional(file)));
    return stats.map((info) => (info === undefined ? "" : `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`)).join("\0");
  } catch { return null; }
}

/**
 * The screen to read an Agy stop on: the bottom viewport where bottomViewport read one; on a runtime whose terminals
 * do not scroll (`onCore`: capabilities().attach "hc", herdr-core), the live screen where the pane tells no scroll at
 * all, since it has no scrolled view of its own; nothing otherwise, by bottomViewport's rule (a herdr pane scrolled up,
 * or a scroll that failed to read, proves nothing). Only the stop reads it: the model and effort keep bottomViewport's.
 */
export function agyStopScreen(viewport: string, onCore: boolean, scroll: PaneScrollInfo | null | undefined): "viewport" | "live" | "none" {
  if (viewport !== "") return "viewport";
  return onCore && scroll === null ? "live" : "none";
}

/**
 * The pane's live screen, or "" when nothing proves it: herdr's viewport, read while herdr reports
 * it at the bottom with the same history before and after the read. Scrolled up, on this device or
 * another, the viewport is history; and herdr's detection read is no stand-in, since on a short
 * screen it reaches up into the history above (herdr 0.9.5: a cleared 7-row screen read as 34 rows).
 * Whatever the agent drew there before (another model, a conversation) is not what it shows now.
 * A scroll herdr does not report, or a lookup that fails, proves nothing either: pane.get then gives
 * no geometry, and a viewport scrolled up into the blank rows under a short screen reads the same
 * as the live one, so no screen is read rather than guessed (unlike viewportShowsLive's text check).
 */
async function bottomViewport(paneId: string): Promise<string> {
  const scroll = () => paneScrollInfo(paneId).catch(() => null);
  const before = await scroll();
  if (before?.offset_from_bottom !== 0) return "";
  const text = await paneRead({ paneId, source: "visible", format: "text", timeoutMs: 2_000 }).then((read) => read.text, () => "");
  const after = text === "" ? null : await scroll();
  return after?.offset_from_bottom === 0 && after.max_offset_from_bottom === before.max_offset_from_bottom ? text : "";
}

/**
 * The screen an Agy with no conversation found is judged on (agyFreshSession), chosen as its stop is (agyStopScreen): the
 * bottom viewport, else, on herdr-core where the pane tells no scroll, its live screen. Read through bottomViewport
 * alone, a herdr-core pane never showed an Agy's unused start screen, and Chat said no conversation was found.
 */
async function agyStartScreen(paneId: string): Promise<string> {
  const viewport = await bottomViewport(paneId);
  const onCore = capabilities().attach === "hc";
  const from = agyStopScreen(viewport, onCore, viewport === "" && onCore ? await paneScrollInfo(paneId).catch(() => undefined) : undefined);
  if (from === "viewport") return viewport;
  return from === "live" ? paneRead({ paneId, source: "detection", format: "text", timeoutMs: 2_000 }).then((read) => read.text, () => "") : "";
}
class PiBranchMoved extends ConversationReadPending {}

/**
 * local: the screen a Codex pane with no conversation found is judged on (its start screen, codexFreshSession): the
 * bottom viewport, else, on a runtime whose terminals do not scroll (capabilities().attach "hc", herdr-core) where the
 * pane tells no scroll at all, its live screen, which is the one shown there. A herdr pane keeps bottomViewport's rule.
 */
async function codexScreenToJudge(paneId: string): Promise<string> {
  const viewport = await bottomViewport(paneId);
  if (viewport !== "" || capabilities().attach !== "hc" || (await paneScrollInfo(paneId).catch(() => undefined)) !== null) return viewport;
  return paneRead({ paneId, source: "detection", format: "text", timeoutMs: 2_000 }).then((read) => read.text, () => "");
}

/** Read-only, same-user files only. The notes hc typed into the pane read as notices (withHcNotes). */
export async function paneConversation(...args: Parameters<typeof readPaneConversation>): Promise<RecognizedConversation> {
  const conversation = await readPaneConversation(...args).catch((error: unknown) => {
    // Restart once from a fresh snapshot. A second switch stays pending, never returning the old page.
    if (error instanceof PiBranchMoved) return readPaneConversation(...args);
    throw error;
  });
  return { ...conversation, turns: withHcNotes(conversation.turns) };
}

async function readPaneConversation(paneId: string, codexHome?: string, page: ConversationPage = {}, devinDbPath?: string, opencodeDb?: string, hermesHome?: string, grokHome?: string, museData?: string): Promise<RecognizedConversation> {
  const socket = herdrSocketPath();
  const snapshot = await sessionSnapshot();
  let resolved: NativeTranscript;

  // no transcript states the model yet: the agent's own screen does (start-screen.ts). A screen
  // that cannot be read leaves it unknown. omp follows its transcript only: catalog discovery
  // can refresh the CLI's OAuth credentials and is never initiated by the bridge. Only the live
  // screen counts (bottomViewport): history can show an older frame of the agent, with a model it
  // no longer runs.
  const screenMetadata = async (source: RecognizedConversation["source"]): Promise<ConversationMetadata> =>
    startScreenMetadata(source, await bottomViewport(paneId));
  const notBegun = async (source: RecognizedConversation["source"], id: string, read?: ConversationMetadata, fromScreen = false): Promise<RecognizedConversation> => {
    const screen = fromScreen || readsStartScreen(source);
    // agy's greeting names a model only from the frame its unused session was proven on (passed in
    // as `read`): a later frame can already show another conversation, or another agy's.
    const metadata = read ?? (screen && source !== "agy-transcript" ? await screenMetadata(source) : { model: null, reasoning_effort: null });
    const answer: RecognizedConversation = { source, turns: [], metadata, ...(screen ? { screen: true as const } : {}), cursor: null, history_id: id, version: answerVersion(id, `${metadata.model}\0${metadata.reasoning_effort}`) };
    // Before there is a rollout, only a proven empty Codex session (or our own pending launch)
    // can reach here, so there is no other thread's transcript to check the settings against.
    if (source !== "codex-transcript") return answer;
    const settings = servedStatus(paneId)?.settings;
    // The greeting's live footer can be newer than thread/started. Codex does not publish
    // Plan to this connection until there is a rollout to subscribe to.
    return withServedCodex(answer, settings?.initial
      ? { ...settings, model: metadata.model ?? settings.model, effort: metadata.reasoning_effort ?? settings.effort }
      : settings);
  };

  const onNotStarted = async (error: ConversationNotStarted): Promise<RecognizedConversation> => {
    if (writtenSessions.has(`${error.source}\0${error.identity}`)) throw new ConversationUnavailable("transcript_missing");
    if (page.before !== undefined || page.since !== undefined || page.from !== undefined) throw new HistoryChanged();
    // Claude writes its file with the first message, so at work with none it has no turn yet: a
    // /clear reports working for a moment (#2550)
    const status = snapshot.panes.find((pane) => pane.pane_id === paneId)?.agent_status;
    if ((status === "working" && error.source !== "claude-transcript" && error.source !== "agy-transcript") || status === "blocked") throw error;
    return notBegun(error.source, `unwritten:${error.sessionId}`);
  };

  const pane = snapshot.panes.find((candidate) => candidate.pane_id === paneId);
  const known = pane ? snapshotProcessInfo(pane) : undefined;
  try {
    resolved = await withKnownClaudePane(pane, () =>
      paneTranscript(paneId, codexHome, snapshot, devinDbPath, opencodeDb, hermesHome, grokHome, museData, known, page.history_id),
    );
    launchedAgents.forget(paneId);
    // local patch 31: found by its own evidence: the display binding of its status line is no longer what it stands on
    endDisplayBinding(paneId);
  } catch (error) {
    if (error instanceof ConversationNotStarted) { launchedAgents.forget(paneId); return await onNotStarted(error); }
    if (!(error instanceof ConversationUnavailable)) throw error;
    if (pane === undefined) { launchedAgents.forget(paneId); throw error; }
    if (pane.agent === "codex" && error.message === "no_session_path") {
      const empty = servedConnection(paneId)?.unwrittenSelection();
      if (empty && pane.agent_session?.selection === empty.selection && pane.agent_session.value === empty.threadId
        && !isAgentBusy(pane.agent_status)) {
        if (page.before !== undefined || page.since !== undefined || page.from !== undefined) throw new HistoryChanged();
        return notBegun("codex-transcript", `unwritten:codex:${empty.threadId}`, { model: null, reasoning_effort: null });
      }
      const display = await codexDisplayPage(pane, page, codexHome, socket).catch((cause: unknown) => {
        if (cause instanceof HistoryChanged || cause instanceof ConversationReadPending) throw cause;
        return null;
      });
      if (display) { launchedAgents.forget(paneId); return display; }
    }
    if (pane.agent === "copilot") {
      const shown = copilotBindings.get(paneId);
      const reported = pane.agent_session?.value;
      const moved = copilotRecoverable(error.diagnostic) && page.history_id !== undefined
        && (shown === undefined || !page.history_id.startsWith(shown.prefix) || (reported != null && reported !== shown.session));
      const waits = page.history_id !== undefined && copilotRecoverable(error.diagnostic) && !moved;
      if ((page.before !== undefined || page.since !== undefined || page.from !== undefined) && !waits) throw new HistoryChanged();
      throw moved ? new ConversationUnavailable(error.message, error.screen, "copilot_report_mismatch", error.hint) : error;
    }
    const launch = launchedAgents.notBegun(paneId, pane.agent_status);
    if (launch === null) {
      if (pane.agent === "codex" && page.before === undefined && page.since === undefined && page.from === undefined) {
        const text = await codexScreenToJudge(paneId);
        const screen = startScreenMetadata("codex-transcript", text);
        if (error.message === "no_session_path" && screen.model !== null && !isAgentBusy(pane.agent_status)) {
          const fresh = await codexFreshSession(paneId, [pane.cwd ?? "", pane.foreground_cwd ?? ""], codexHome, text);
          if (fresh !== null) return await notBegun("codex-transcript", fresh, screen);
        }
        if (screen.model !== null) throw new ConversationUnavailable(error.message, screen);
      }
      if (pane.agent === "agy" && error.message === "no_session_path" && page.before === undefined && page.since === undefined && page.from === undefined && !isAgentBusy(pane.agent_status)) {
        // the model comes from the frame proven to be the unused start screen, not a later read
        const text = await agyStartScreen(paneId);
        const fresh = await agyFreshSession(pane, text);
        if (fresh !== null) return await notBegun("agy-transcript", fresh, startScreenMetadata("agy-transcript", text));
      }
      // an OpenCode at its home screen, which herdr reports no session for until the first prompt (#3600)
      if (pane.agent === "opencode" && (pane.agent_session == null || pane.agent_session.source === OPENCODE_LAST_SEEN_SOURCE) && error.message === "no_session_id" && page.before === undefined && page.since === undefined && page.from === undefined && !isAgentBusy(pane.agent_status)) {
        const fresh = await opencodeFreshSession(pane, await bottomViewport(paneId), opencodeDb ?? opencodeDatabasePath());
        if (fresh !== null) return await notBegun("opencode-transcript", fresh, { model: null, reasoning_effort: null }, true);
      }
      throw error;
    }
    if (page.before !== undefined || page.since !== undefined || page.from !== undefined) throw new HistoryChanged();
    return await notBegun(launch.source, launch.historyId);
  }
  if (resolved.source === "dsh-transcript") {
    rememberPaneRead(paneId, resolved.path);
    return await agentDriver("dsh-tui").page(resolved, page);
  }
  if (resolved.source === "kiro-transcript") {
    rememberPaneRead(paneId, resolved.path);
    return await agentDriver("kiro").page(resolved, page);
  }
  if (resolved.source === "grok-transcript" && resolved.grokDatabase) {
    const answer = await grokUnifiedPage(resolved.path, page);
    const fresh = await paneTranscript(paneId, codexHome, undefined, devinDbPath, opencodeDb, hermesHome, grokHome, museData);
    if (herdrSocketPath() !== socket || rebound(paneId, resolved) || fresh.source !== resolved.source ||
      fresh.path !== resolved.path || fresh.grokDatabase !== resolved.grokDatabase) throw new ConversationUnavailable("no_session_id");
    return answer;
  }
  if (resolved.source === "devin-transcript") {
    try {
      if (herdrSocketPath() !== socket) throw new ConversationUnavailable("no_session_id");
      const answer = agentDriver("devin").page(resolved, page);
      const fresh = await paneTranscript(paneId, codexHome, undefined, devinDbPath, opencodeDb, hermesHome, grokHome, museData);
      if (fresh.source !== "devin-transcript" || fresh.session !== resolved.session || fresh.path !== resolved.path
        || fresh.cwd !== resolved.cwd || fresh.binding !== resolved.binding) throw new ConversationUnavailable("no_session_id");
      rememberPaneDevin(paneId, resolved.session, resolved.cwd, resolved.path);
      return answer;
    } catch (error) {
      if (error instanceof DevinHistoryUnavailable) throw new ConversationUnavailable("transcript_missing");
      throw error;
    }
  }
  if (resolved.source === "opencode-transcript") {
    rememberPaneRead(paneId, opencodeReadKey(resolved.path, resolved.session));
    return agentDriver("opencode").page(resolved, page);
  }
  if (resolved.source === "hermes-transcript") {
    rememberPaneRead(paneId, resolved.path);
    try {
      const answer = agentDriver("hermes").page(resolved, page);
      writtenSessions.add(`${resolved.source}\0${resolved.sessionId}`);
      rememberPaneSession(paneId, `${resolved.source}\0${resolved.sessionId}`);
      return answer;
    } catch (error) {
      if (error instanceof ConversationNotStarted) return await onNotStarted(error);
      throw error;
    }
  }
  const transcript = resolved;
  const forgetsBefore = forgets;
  const live = (): boolean => herdrSocketPath() === socket && !forgottenSince(paneId, forgetsBefore);
  let history = null as string | null;
  let prefix = null as string | null;
  // the Agy ledger readSettled authorized (its page handle's file): every read of it below reads only that file
  let ledger = undefined as { dev: number; ino: number } | undefined;
  let answer: RecognizedConversation;
  // what Agy had written before its page is read: a stop its screen shows later is told only if it has written nothing since
  const agyWritten = transcript.source === "agy-transcript" ? await agyWriteStamp(transcript.path) : null;
  try {
    const settled = await readSettled({ path: transcript.path, checkWindow: transcript.source === "muse-transcript", live, noLinks: transcript.source === "agy-transcript" }, () => {
      rememberPaneRead(paneId, transcript.path);
      if (transcript.source === "agy-transcript") {
        const opened = fstatSync(pageFile!.fd);
        ledger = { dev: opened.dev, ino: opened.ino };
        return null;
      }
      history = transcript.source === "copilot-transcript" ? copilotHistoryIdentity(transcript.path) : null;
      prefix = history !== null && transcript.source === "copilot-transcript" ? copilotPrefix(paneId, `${transcript.binding}\0${history}`, transcript.path) : null;
      return transcriptPage(transcript.source, transcript.path, prefix === null ? page : copilotPage(page, prefix), transcript.codexHome ?? codexHome, transcript.piAgentDir, transcript.piSelection);
    });
    if (settled === null) throw new ConversationUnavailable("no_session_id");
    const readAgy = () => agyTranscriptPage(resolved.path, page, resolved.codexHome ?? codexHome, ledger);
    answer = settled.value ?? await readAgy().catch((error) => {
      if (error instanceof ConversationUnavailable && error.message === "transcript_missing" && live()) return readAgy();
      throw error;
    });
  } catch (error) {
    const refused = (error instanceof ConversationReadPending && !(error instanceof RevisionUnchecked)) || (error instanceof ConversationUnavailable && error.message === "transcript_missing");
    const paged = page.before !== undefined || page.since !== undefined || page.from !== undefined;
    if (resolved.source === "agy-transcript" && refused) {
      if (page.history_id === undefined && !paged) throw error;
      const catalog = agyDatabasePath(resolved.path);
      let bytes = 0;
      let writing = false;
      for (const file of [catalog, `${catalog}-wal`]) {
        try {
          const stat = await statOptional(file);
          if (stat === undefined) continue;
          bytes += stat.size;
          const age = Date.now() - stat.mtimeMs;
          writing ||= age >= 0 && age < AGY_WRITE_RACE_MS;
        } catch {}
      }
      if (!writing || bytes > AGY_CATALOG_BYTES) throw error;
      const fresh = await sessionSnapshot().catch(() => null);
      const pane = fresh?.panes.find((candidate) => candidate.pane_id === paneId);
      if (!live() || pane === undefined) throw new ConversationUnavailable("no_session_id");
      if (!sameAgyStore(resolved.agy!, await resolveAgyStore(pane))) {
        throw paged ? new HistoryChanged() : new ConversationUnavailable("no_session_path");
      }
      let stat: Stats | undefined;
      try { stat = await statOptional(resolved.path); } catch {}
      if (!stat?.isFile()) throw paged ? new HistoryChanged() : error;
      const agyPrefix = `${stat.dev.toString(36)}-${stat.ino.toString(36)}-agy-`;
      if ([page.before, page.since, page.from].some((cursor) => cursor !== undefined && !cursor.startsWith(agyPrefix))) {
        throw new HistoryChanged();
      }
      if (page.history_id !== undefined && !page.history_id.startsWith(agyPrefix)
        && page.history_id !== `unwritten:${resolved.agy!.session}`
        && !page.history_id.startsWith(`unwritten:agy:${paneId}:${resolved.agy!.pid}:${resolved.agy!.started}`)) {
        throw new HistoryChanged();
      }
      throw new ConversationReadPending();
    }
    if (resolved.source !== "copilot-transcript" || !refused) throw error;
    // refused before its read (readSettled: the path names another file than the one authorized, as
    // after a replacement by rename): the history is the one the path names now, as a read beginning
    // now would bind it, and a cursor from another one has changed history
    if (prefix === null) {
      try { history = copilotHistoryIdentity(resolved.path); } catch { throw error; }
      prefix = copilotPrefix(paneId, `${resolved.binding}\0${history}`, resolved.path);
      copilotPage(page, prefix);
    }
    // Unpaged refreshes otherwise carry no proof of which history is on screen: older
    // clients without it keep their fail-closed fallback, with no recheck to wait on.
    if (page.history_id === undefined && !paged) throw error;
    try {
      const fresh = await sessionSnapshot();
      const pane = fresh.panes.find((candidate) => candidate.pane_id === paneId);
      if (pane === undefined) throw new ConversationUnavailable("no_session_id");
      // Peer checks await herdr, and either side can switch meanwhile: once every
      // process is known, read this pane's binding and the peers' claims again with no
      // herdr call between those reads and the comparison.
      const peerInfo = new Map<string, Awaited<ReturnType<typeof paneProcessInfo>> | null>();
      await copilotTranscriptPath(pane, fresh.panes, undefined, peerInfo);
      const current = await copilotTranscriptPath(pane, fresh.panes, undefined, peerInfo);
      if (current.path !== resolved.path || current.binding !== resolved.binding || copilotHistoryIdentity(resolved.path) !== history) {
        throw new ConversationUnavailable("no_session_path");
      }
    } catch (cause) {
      if (cause instanceof ConversationUnavailable && paged) throw new HistoryChanged();
      throw cause;
    }
    if (page.history_id !== undefined && !page.history_id.startsWith(prefix)) throw new HistoryChanged();
    throw new ConversationReadPending();
  }
  // settling awaited after the transcript was resolved: a pane bound to another one since (a new session,
  // another agent) has not this answer. A pane seen bound elsewhere meanwhile is refused at once; any
  // other is resolved again (one more resolution per read), since nothing in Ovis may have looked at it,
  // and that resolution's own failure or not-begun session is the answer.
  if (transcript.source !== "copilot-transcript") {
    if (!live() || rebound(paneId, transcript)) throw new ConversationUnavailable("no_session_id");
    let fresh: NativeTranscript;
    const kimiFreshAfter = transcript.source === "kimi-transcript" ? windowsTableWatermark() : undefined;
    try {
      const freshSnapshot = await sessionSnapshot();
      const freshPane = freshSnapshot.panes.find((candidate) => candidate.pane_id === paneId);
      const freshKnown = freshPane ? snapshotProcessInfo(freshPane) : undefined;
      fresh = await withKnownClaudePane(freshPane, () =>
        paneTranscript(paneId, codexHome, freshSnapshot, devinDbPath, opencodeDb, hermesHome, grokHome, museData, freshKnown, undefined, true, kimiFreshAfter),
      );
    } catch (error) {
      if (error instanceof ConversationNotStarted) return await onNotStarted(error);
      throw error;
    }
    if (fresh.source !== transcript.source || fresh.path !== transcript.path || !live()) throw new ConversationUnavailable("no_session_id");
    if (transcript.source === "pi-transcript" && fresh.source === "pi-transcript") {
      if (fresh.piFile !== transcript.piFile || !!fresh.piSelection !== !!transcript.piSelection) throw new ConversationReadPending();
      if (fresh.piSelection?.generation !== transcript.piSelection?.generation
        || fresh.piSelection?.leaf !== transcript.piSelection?.leaf) throw new PiBranchMoved();
    }
    if (transcript.source === "kimi-transcript" && fresh.source === "kimi-transcript" && transcript.kimiOwner !== fresh.kimiOwner) {
      throw new ConversationUnavailable("no_session_id");
    }
  }
  const identity = resolved.source === "agy-transcript" || resolved.source === "copilot-transcript" || resolved.source === "letta-transcript" || resolved.source === "kimi-transcript" ? resolved.path
    : resolved.source === "claude-transcript" ? nodePath.basename(resolved.path, ".jsonl")
    : resolved.source === "pi-transcript" || resolved.source === "cmd-transcript" || resolved.source === "omp-transcript" ? realpathSync(resolved.path) : null;
  const status = snapshot.panes.find((pane) => pane.pane_id === paneId)?.agent_status;
  if (resolved.source === "grok-transcript" && answer.turns.length === 0 && page.before === undefined
    && isAgentBusy(status)) {
    let revision: string | null = null;
    try { revision = grokProjection(resolved.path, await statAsync(resolved.path)).revision; } catch {}
    if (revision === null || revision === "0") throw new ConversationUnavailable("transcript_missing");
  }
  // The ledger records the model only with the next message. The live status row names it at once,
  // and a switch there writes no turn, so the answer is marked screen and the chat re-reads it on
  // terminal output. A scroll or a failed read keeps the ledger's model rather than one from an
  // older frame, and is still marked screen so the next draw can fill it. The row is read before
  // the store check below, so a pane that moved to another conversation during the read is
  // refused, not given its model.
  const agyViewport = resolved.source === "agy-transcript" ? await bottomViewport(paneId) : null;
  const agyScreen = agyViewport === null ? null : startScreenMetadata("agy-transcript", agyViewport);
  // The screen an Agy stop is read on (agyStopScreen) is chosen before the checks below: on herdr-core the choice waits on
  // a scroll read, and a pane closed during it (its read failed) is refused with the rest, not taken for one with no stop.
  let agyStopFrom: ReturnType<typeof agyStopScreen> = "none";
  if (agyScreen !== null && answer.activity === "working") {
    const onCore = capabilities().attach === "hc";
    agyStopFrom = agyStopScreen(agyViewport!, onCore, agyViewport === "" && onCore ? await paneScrollInfo(paneId).catch(() => undefined) : undefined);
  }
  if (resolved.agy && !sameAgyStore(resolved.agy, await resolveAgyStore(snapshot.panes.find((pane) => pane.pane_id === paneId)!))) throw new ConversationUnavailable("no_session_path");
  // The screen read waits on herdr. A pane closed or bound to another session meanwhile has not
  // this conversation, nor the model its screen shows now, and nothing is recorded for it.
  if (agyScreen !== null && (!live() || rebound(paneId, transcript))) throw new ConversationUnavailable("no_session_id");
  // A turn the person stopped leaves no trace but the screen (agyInterruptedAtRest), before any reply or after a tool
  // ran: its ledger ends on the prompt or a tool, with no answer to end it. Read before anything is recorded for it.
  let agyStopped = false;
  if (agyStopFrom === "viewport") agyStopped = agyInterruptedAtRest(agyViewport!, isCustomAgyStatusRow);
  else if (agyStopFrom === "live") {
    const screen = await paneRead({ paneId, source: "detection", format: "text", timeoutMs: 2_000 }).then((read) => read.text, () => "");
    // That read waits on the core too: the pane is checked again as after the status row's read, whatever the screen
    // shows, the store first, so a pane closed or bound elsewhere during its lookup is refused as well. A conversation
    // with no store known is told no stop: the screen alone cannot say whose it is.
    if (resolved.agy && !sameAgyStore(resolved.agy, await resolveAgyStore(snapshot.panes.find((pane) => pane.pane_id === paneId)!))) throw new ConversationUnavailable("no_session_path");
    if (!live() || rebound(paneId, transcript)) throw new ConversationUnavailable("no_session_id");
    agyStopped = Boolean(resolved.agy) && agyInterruptedAtRest(screen, isCustomAgyStatusRow);
  }
  // A prompt or a rewind Agy wrote since its page was read is not on that page, and a screen read before Agy drew it
  // still shows the stop: the page then keeps its own activity, and a turn still working is read again.
  if (agyStopped && (agyWritten === null || (await agyWriteStamp(resolved.path)) !== agyWritten)) agyStopped = false;
  if (identity !== null) { writtenSessions.add(`${resolved.source}\0${identity}`); rememberPaneSession(paneId, `${resolved.source}\0${identity}`); }
  // a Claude Ovis started tells its permission mode with each hook, also between the prompts its transcript records it
  // with: only for the session this transcript is (another one, resumed or cleared to, has its own)
  if (resolved.source === "claude-transcript" && identity !== null) {
    rememberClaudePreviewTarget(paneId, identity, resolved.path, answer);
    answer = withToldMode(answer, toldMode(paneId), identity);
  }
  if (resolved.source === "claude-transcript" && identity !== null && answer.metadata.context) {
    const window = readStatuslineContext(userHome(), identity, answer.metadata.model, resolved.path);
    if (window !== null) return {
      ...answer,
      metadata: { ...answer.metadata, context: { ...answer.metadata.context, window } },
      version: answerVersion(answer.version, String(window)),
    };
  }
  if (resolved.source === "codex-transcript") {
    const served = servedStatus(paneId);
    if (pane && !served && resolved.codexHome) rememberCodexPreviewTarget(paneId, pane.terminal_id, socket, resolved.codexHome, resolved.path, answer);
    if (served !== null && rolloutThread(resolved.path) === served.threadId.toLowerCase()) {
      answer = withServedCodex(answer, served.settings, served.model);
    }
  }
  if (resolved.source === "cmd-transcript") {
    const herdrAgent = snapshot.agents.find((agent) => agent.pane_id === paneId);
    const model = typeof herdrAgent?.tokens?.model === "string" ? herdrAgent.tokens.model : null;
    if (model) return {
      ...answer,
      metadata: { ...answer.metadata, model },
      version: answerVersion(answer.version, model),
    };
  }
  if (resolved.source === "letta-transcript" && resolved.letta) {
    // Letta's transcript names no model, and /model writes no turn: its local store holds the
    // setting (lettaLocalSettings).
    const { store, agent, conversation } = resolved.letta;
    const settings = lettaLocalSettings(store, agent, conversation);
    if (settings !== null && (settings.model !== null || settings.reasoning_effort !== null)) return {
      ...answer,
      metadata: { ...answer.metadata, ...settings },
      version: answerVersion(answer.version, `${settings.model}\0${settings.reasoning_effort}`),
    };
  }
  if (resolved.source === "grok-transcript") {
    try { return { ...answer, activity: grokProjection(resolved.path, await statAsync(resolved.path)).activity }; }
    catch { throw new ConversationUnavailable("transcript_missing"); }
  }
  if (prefix !== null && resolved.source === "copilot-transcript") {
    const pane = snapshot.panes.find((candidate) => candidate.pane_id === paneId)!;
    const current = await copilotTranscriptPath(pane, snapshot.panes, resolved.peerClaims);
    if (current.path !== resolved.path || current.binding !== resolved.binding
      || copilotHistoryIdentity(resolved.path) !== history) throw new HistoryChanged();
    return bindCopilotAnswer(answer, prefix);
  }
  if (agyScreen !== null) {
    // Enrich the response, never the shared page.
    // Live screen wins when readable (e.g. a /model switch before the next turn);
    // otherwise keep the transcript's recorded model/effort (e.g. herdr-core or a scrolled pane).
    const model = agyScreen.model ?? answer.metadata.model;
    const reasoning_effort = agyScreen.model !== null
      ? agyScreen.reasoning_effort
      : (agyScreen.reasoning_effort ?? answer.metadata.reasoning_effort);
    return {
      ...answer,
      ...(agyStopped ? { activity: "idle" as const } : {}),
      screen: true,
      metadata: { ...answer.metadata, model, reasoning_effort },
      version: answerVersion(answer.version, `${model}\0${reasoning_effort}${agyStopped ? "\0interrupted" : ""}`),
    };
  }
  return answer;
}

const TOOL_REF = /^[A-Za-z0-9_:.-]{1,128}$/;
const TOOL_OUTPUT_MAX = 2_000_000;

export async function toolOutput(paneId: string, ref: string, codexHome?: string, opencodeDb?: string, hermesHome?: string, grokHome?: string, museData?: string): Promise<string | null> {
  if (!TOOL_REF.test(ref) && !/^cp[0-9a-f]{16}\.[A-Za-z0-9_:.-]{1,128}(?:@[0-9a-z]+@[0-9a-z]+@[0-9a-f]{32})?$/.test(ref)) return null;
  const socket = herdrSocketPath();
  const forgetsBefore = forgets;
  const live = (): boolean => herdrSocketPath() === socket && !forgottenSince(paneId, forgetsBefore);
  const snapshot = await sessionSnapshot();
  const pane = snapshot.panes.find((candidate) => candidate.pane_id === paneId);
  if (pane === undefined || typeof pane.cwd !== "string" || pane.cwd.length === 0) return null;
  const cwd = pane.cwd;
  let resolved: ResolvedTranscript;
  const known = snapshotProcessInfo(pane);
  try { resolved = noteBinding(paneId, await withKnownClaudePane(pane, () => resolveTranscript(pane, cwd, codexHome, snapshot.panes, opencodeDb, hermesHome, grokHome, museData, known, undefined, true, windowsTableWatermark()))); }
  catch (error) { if (error instanceof ConversationUnavailable) return null; throw error; }
  if (resolved.source === "opencode-transcript") {
    const output = opencodeToolOutput(resolved.path, resolved.session, ref);
    return output !== null && output.length > TOOL_OUTPUT_MAX ? `${output.slice(0, TOOL_OUTPUT_MAX)}\n… trimmed` : output;
  }
  if (!live()) return null;
  rememberPaneRead(paneId, resolved.path);
  if (resolved.source === "gemini-transcript") return geminiToolOutput(resolved.path, ref, TOOL_OUTPUT_MAX);
  if (resolved.source === "dsh-transcript") return await dshToolOutput(resolved, ref);
  if (resolved.source === "kiro-transcript") return await kiroToolOutput(resolved, ref);
  if (resolved.source === "grok-transcript" && resolved.grokDatabase) return null;
  if (resolved.source === "hermes-transcript") return hermesToolOutput(resolved.sessionId, resolved.path, ref, TOOL_OUTPUT_MAX);
  const transcript = resolved;
  const lookup = (): string | null => {
    let nativeRef = ref;
    if (transcript.source === "copilot-transcript") {
      let history: string;
      try { history = copilotHistoryIdentity(transcript.path); } catch { return null; }
      const prefix = copilotPrefix(paneId, `${transcript.binding}\0${history}`, transcript.path);
      if (!ref.startsWith(prefix)) return null;
      nativeRef = ref.slice(prefix.length);
      if (!nativeRef.includes("@")) return null;
    }
    return transcript.source === "agy-transcript" || transcript.source === "letta-transcript" ? null
      : transcriptToolOutput(transcript.source, transcript.path, nativeRef, transcript.codexHome ?? codexHome, transcript.piSelection?.leaf);
  };
  let output: string | null;
  if (resolved.source === "copilot-transcript" || resolved.source === "omo-transcript") {
    let settled: { value: string | null } | null;
    try { settled = await readSettled({ path: resolved.path, checkWindow: false, live }, lookup); }
    catch (error) { if (error instanceof ConversationUnavailable || error instanceof ConversationReadPending) return null; throw error; }
    // a pane bound to another transcript while this settled (another OmO session) has not this output:
    // one seen bound elsewhere is refused at once, any other resolved again.
    if (settled === null || rebound(paneId, transcript)) return null;
    if (transcript.source === "omo-transcript") {
      let fresh: NativeTranscript;
      try { fresh = await paneTranscript(paneId, codexHome, undefined, undefined, opencodeDb, hermesHome, grokHome, museData); }
      catch (error) { if (error instanceof ConversationUnavailable) return null; throw error; }
      if (fresh.source !== transcript.source || fresh.path !== transcript.path || rebound(paneId, transcript)) return null;
    }
    output = settled.value;
  } else if (resolved.source === "pi-transcript" || resolved.source === "cmd-transcript" || resolved.source === "codex-transcript") {
    output = readAuthorized(resolved.path, lookup);
  } else if (resolved.source === "letta-transcript") {
    // scanned on a file thread, which reads only the file the path names as the lookup begins: one long line
    // took this thread, which answers every other request and terminal, for seconds (#3326).
    const authorized = TOOL_REF.test(ref) ? authorizedFile(resolved.path) : null;
    output = authorized === null ? null : await lettaToolOutputOffThread(resolved.path, ref, authorized, TOOL_OUTPUT_MAX);
    if (output !== null) {
      if (rebound(paneId, transcript)) return null;
      let fresh: NativeTranscript;
      try { fresh = await paneTranscript(paneId, codexHome, undefined, undefined, opencodeDb, hermesHome, grokHome, museData); }
      catch (error) { if (error instanceof ConversationUnavailable) return null; throw error; }
      if (fresh.source !== transcript.source || fresh.path !== transcript.path || rebound(paneId, transcript)) return null;
    }
  } else output = resolved.source === "agy-transcript" ? await agyToolOutput(resolved.path, ref) : lookup();
  if (resolved.source === "kimi-transcript" && output !== null) {
    if (rebound(paneId, transcript)) return null;
    let fresh: NativeTranscript;
    try { fresh = await paneTranscript(paneId, codexHome, undefined, undefined, opencodeDb, hermesHome, grokHome, museData, undefined, undefined, true, windowsTableWatermark()); }
    catch (error) { if (error instanceof ConversationUnavailable) return null; throw error; }
    if (fresh.source !== transcript.source || fresh.path !== transcript.path || fresh.kimiOwner !== transcript.kimiOwner || rebound(paneId, transcript)) return null;
  }
  if (resolved.agy && !sameAgyStore(resolved.agy, await resolveAgyStore(pane))) return null;
  if (resolved.source === "copilot-transcript") {
    const current = await copilotTranscriptPath(pane, snapshot.panes, resolved.peerClaims).catch(() => null);
    if (current?.path !== resolved.path || current.binding !== resolved.binding) return null;
    try {
      if (!ref.startsWith(copilotPrefix(paneId, `${resolved.binding}\0${copilotHistoryIdentity(resolved.path)}`, resolved.path))) return null;
    } catch { return null; }
  }
  return live() ? output : null;
}

export function transcriptToolOutput(source: Exclude<StreamSource, "agy-transcript" | "letta-transcript">, path: string, ref: string, codexHome?: string, piLeaf?: string): string | null {
  if (!TOOL_REF.test(ref) && !(source === "copilot-transcript" && /^[A-Za-z0-9_:.-]{1,128}@[0-9a-z]+@[0-9a-z]+@[0-9a-f]{32}$/.test(ref))) return null;
  if (source === "codex-transcript") {
    let segments: ReturnType<typeof codexHistorySegments>;
    try { segments = codexHistorySegments(path, codexHome); } catch { return null; }
    for (const segment of segments) {
      let text: string;
      // a rollout may have been archived since resolution: the others still hold theirs. Each is read as the
      // file it was when its chain was resolved, and another file there answers nothing (readAuthorized)
      try {
        if (segment.identity) bindFile(segment.path, segment.identity);
        text = readRange(segment.path, 0, segment.end);
      } catch (error) {
        if (error instanceof ConversationReadPending) throw error;
        continue;
      }
      const output = outputInText(source, text, ref);
      if (output !== null) return output;
    }
    return null;
  }
  // each open of the log is held to the file the path names as the lookup begins (readAuthorized)
  if (source === "grok-transcript") return readAuthorized(path, () => grokToolOutput(path, ref));
  if (source === "muse-transcript") {
    const output = readAuthorized(path, () => museToolOutput(path, ref));
    return output !== null && output.length > TOOL_OUTPUT_MAX ? `${output.slice(0, TOOL_OUTPUT_MAX)}\n… trimmed` : output;
  }
  if (source === "pi-transcript" || source === "cmd-transcript") return piToolOutput(path, ref, piLeaf);
  if (source === "kimi-transcript") return readAuthorized(path, () => kimiToolOutput(path, ref, TOOL_OUTPUT_MAX));
  if (source === "omo-transcript") {
    try {
      const stream = transcriptStream(source, path, statSync(path), codexHome ?? defaultCodexHome());
      const from = windowStart(stream.length);
      const ranges = [...finish(linesWithSteps(stream, ref, from, stream.length)), ...finish(linesWithSteps(stream, "context_clear", from, stream.length))];
      const unique = new Map(ranges.map((range) => [range[0], range]));
      let output: string | null = null;
      const partialLead = from > 0 && readStream(stream, from - 1, from)[0] !== 0x0a;
      for (const [start, end] of [...unique.values()].sort((a, b) => a[0] - b[0])) {
        if (partialLead && start === from) continue;
        if (end - start > TOOL_OUTPUT_MAX) {
          const shape = finish(recordShapeSteps(stream, [start, end]));
          if (shape === UNREAD) return null;
          if (shape === NOT_A_RECORD) continue;
          if (isContextClear(shape.entry, source)) output = null;
          if (output !== null) continue;
          const message = piMessage(shape.entry);
          if (!message) continue;
          const blocks = message.role === "toolResult" ? [message] : Array.isArray(message.content) ? message.content.filter((item) => item && typeof item === "object" && item.type === "toolResult") : [];
          const block = blocks.find((item) => item && typeof item === "object" && (item as { toolCallId?: unknown }).toolCallId === ref) as { content?: unknown } | undefined;
          if (!block) continue;
          let result = "";
          let truncated = false;
          const text = (value: string): void => {
            if (truncated || result.length > TOOL_OUTPUT_MAX) return;
            truncated = !finish(scanStringSteps(stream, shape, value, TOOL_OUTPUT_MAX + 1 + IMAGE_SEARCH_WINDOW - result.length,
              (piece) => { result += piece.slice(0, TOOL_OUTPUT_MAX + 1 - result.length); }));
          };
          const content = block.content;
          if (typeof content === "string") text(content);
          else if (Array.isArray(content)) for (const item of content) if (item && typeof item === "object" && typeof item.text === "string") text(item.text);
          output = result;
          if (truncated || output.length > TOOL_OUTPUT_MAX) output = `${output.slice(0, TOOL_OUTPUT_MAX)}\n… trimmed`;
          continue;
        }
        const line = readStream(stream, start, end).toString("utf8");
        try { if (isContextClear(JSON.parse(line), source)) output = null; } catch { continue; }
        if (output === null) output = outputInText(source, line, ref);
      }
      return output;
    } catch { return null; }
  }
  if (source === "copilot-transcript") {
    let fd: number;
    try { fd = openCopilotFile(path); } catch { return null; }
    try {
      return ref.includes("@") ? copilotOffsetOutput(fd, ref, TOOL_OUTPUT_MAX) : copilotOutput(fd, ref, TOOL_OUTPUT_MAX);
    } finally { closeSync(fd); }
  }
  return readAuthorized(path, () => {
    let fd: number;
    try { fd = openBound(path); } catch { return null; }
    let text: string;
    try { text = readFileSync(fd, "utf8"); } catch { return null; } finally { closeSync(fd); }
    return outputInText(source, text, ref);
  });
}

/**
 * A pi output lives on the active branch only: reading the
 * file whole would answer a ref from a branch a /tree abandoned, whose output the chat
 * never showed, so the branch is read the way the conversation is.
 */
function piToolOutput(path: string, ref: string, leaf?: string): string | null {
  let size: number;
  try { size = statSync(path).size; } catch { return null; }
  const needle = JSON.stringify(ref);
  let output: string | null = null;
  for (const line of piBranchRecords(path, size, leaf)) {
    if (line.includes("context_clear")) {
      let entry: unknown;
      try { entry = JSON.parse(line); } catch { continue; }
      if (isContextClear(entry, "pi-transcript")) { output = null; continue; }
    }
    if (output === null && line.includes(needle)) output = outputInText("pi-transcript", line, ref);
  }
  return output;
}

function outputInText(source: RecognizedConversation["source"], text: string, ref: string): string | null {
  text = activeHistoryText(text, source);
  const needle = JSON.stringify(ref);
  // a senpi host tool result names its call inside its header's text, not as a JSON string
  const hostNeedle = `id=${ref}):`;
  let native: string | null = null;
  // Code Mode: a REPL call whose script ran on answered `(dispatched #N)`; its output is in the events after it
  // (claude-code-mode.ts), under its number
  let script: { eval: number; parts: string[]; seen: Set<string> } | null = null;
  // the call's tool, from its tool_use: only a REPL's result is read as one
  let name: unknown = null;
  for (const line of text.split("\n")) {
    if (script !== null && line.includes("repl-eval")) {
      let entry: TranscriptEntry;
      try { entry = JSON.parse(line) as TranscriptEntry; } catch { continue; }
      const content = entry.message?.content;
      const delivered = entry.type === "attachment" && entry.attachment?.type === "poll_events"
        ? (Array.isArray(entry.attachment.envelopes) ? entry.attachment.envelopes : []).flatMap((envelope: unknown) => typeof envelope === "string" ? replDeliveries(envelope, true).outputs : [])
        : entry.type === "user" && Array.isArray(content) ? content.flatMap((block: unknown) => (block as { type?: unknown } | null)?.type === "tool_result" ? replDeliveries(claudeResultText((block as { content?: unknown }).content)).outputs : []) : [];
      for (const output of delivered) {
        const key = output.at ?? `${script.seen.size}`;
        if (output.eval !== script.eval || script.seen.has(key)) continue;
        script.seen.add(key);
        if (output.output.length > 0) script.parts.push(output.output);
      }
      continue;
    }
    if (!line.includes(needle) && !(source === "claude-transcript" && line.includes(hostNeedle))) continue;
    let entry: Record<string, unknown>;
    try { entry = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    let output: string | null = null;
    if (source === "claude-transcript") {
      const content = (entry.message as { content?: unknown } | undefined)?.content;
      const host = entryHostToolResults(entry, content).filter((result) => result.id === ref).at(-1);
      const result = Array.isArray(content) ? content.find((block) => (block as { type?: unknown; tool_use_id?: unknown } | null)?.type === "tool_result" && (block as { tool_use_id?: unknown }).tool_use_id === ref) : undefined;
      const use = entry.type === "assistant" && Array.isArray(content) ? content.find((block) => (block as { type?: unknown; id?: unknown } | null)?.type === "tool_use" && (block as { id?: unknown }).id === ref) : undefined;
      if (use !== undefined) name = (use as { name?: unknown }).name;
      if (host !== undefined) output = claudeResultText((content as unknown[]).slice(host.header + 1, host.end));
      else if (result !== undefined && native === null && !isHostHandoff(result as { content?: unknown; is_error?: unknown })) {
        native = claudeResultText((result as { content?: unknown }).content);
        const repl = name === REPL_TOOL && (result as { is_error?: unknown }).is_error !== true;
        const dispatched = repl ? replDispatched(native) : null;
        const own = repl && dispatched === null ? replOutput(native) : null;
        // a Code Mode Poll is drawn only for what it brought besides the scripts' output: that, as its row has it
        const other = name === POLL_TOOL ? replDeliveries(native).other : [];
        if (dispatched !== null) script = { eval: dispatched, parts: [], seen: new Set() };
        // a REPL's own output element, whose script's late output follows under its number
        else if (own !== null) {
          native = own.output;
          if (own.eval !== null) script = { eval: own.eval, parts: own.output.length > 0 ? [own.output] : [], seen: new Set() };
        } else if (other.length > 0) native = other.join("\n\n");
        // a script's call: its output is only in toolUseResult
        else if (native.length === 0) native = virtualCallOutput(entry) ?? native;
      }
    } else if (source === "codex-transcript") {
      const payload = entry.payload as { type?: unknown; call_id?: unknown; output?: unknown } | undefined;
      if ((payload?.type === "function_call_output" || payload?.type === "custom_tool_call_output") && payload.call_id === ref) output = codexOutputText(payload.output);
    } else {
      const message = piMessage(entry);
      if (message) output = piResults(message).find((result) => result.id === ref)?.text ?? null;
    }
    if (output !== null) return output.length > TOOL_OUTPUT_MAX ? `${output.slice(0, TOOL_OUTPUT_MAX)}\n… trimmed` : output;
  }
  if (script !== null && script.parts.length > 0) native = script.parts.join("\n");
  return native !== null && native.length > TOOL_OUTPUT_MAX ? `${native.slice(0, TOOL_OUTPUT_MAX)}\n… trimmed` : native;
}

/** Asset reads share the reset boundary even when their ref predates /clear. */
function activeHistoryText(text: string, source: RecognizedConversation["source"]): string {
  if (source === "codex-transcript") return text;
  let start = 0, offset = 0;
  for (const line of text.split("\n")) {
    if (line.includes("context_clear") || line.includes("/clear")) {
      try { if (isContextClear(JSON.parse(line), source)) start = offset + line.length + 1; } catch {}
    }
    offset += line.length + 1;
  }
  return text.slice(start);
}
