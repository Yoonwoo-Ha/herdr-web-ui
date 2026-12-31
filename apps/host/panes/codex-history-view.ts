import { fstatSync } from "node:fs";
import { stat } from "node:fs/promises";
import type { ConversationTurn, HerdrPane } from "../../../packages/protocol/protocol.ts";
import { OVIS_CODEX_SOURCE } from "../../../packages/protocol/live-session.ts";
import { servesCommands } from "../approvals/codex.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { codexResumeObservation } from "../agents/codex/codex-resume-hint.ts";
import { codexDisplayProcess, codexDisplayRollout, codexStays, codexThreadView, namesRollout } from "../agents/codex/codex-display.ts";
import { statusContradicts } from "../agents/codex/codex-display-status.ts";
import { loadedCodexView, type LoadedView } from "../agents/codex/codex-display-store.ts";
import { UUID } from "../agents/codex/codex-transcript-parser.ts";
import { answerVersion, type ConversationPage, ConversationReadPending, HistoryChanged, type RecognizedConversation } from "../agents/common/conversation-shared.ts";
import { herdrSocketPath, paneGet, sessionSnapshot } from "../herdr/client.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { processAlive, processStartedAt } from "../platform/process-start.ts";
import { transcriptPage } from "./transcript-pages.ts";
import type { CodexChat } from "../dialogs/codex-side-chat.ts";
import { noteCodexChat } from "./codex-chat-shown.ts";
import { forgets, forgottenSince, rememberCodexPreviewTarget, rememberPaneRead } from "./transcript-state.ts";
import { pageFile, readSettled, transcriptStream } from "./transcript-stream.ts";
import { rolloutHeader } from "../agents/codex/codex-rollout-paths.ts";

export { loadedCodexView };

function selectedPage(view: Pick<LoadedView, "path" | "parent">, home: string, page: ConversationPage) {
  if (!view.parent) return transcriptPage("codex-transcript", view.path, page, home);
  // The shared page reader follows history_base. Bound both paging directions to this side's own file.
  const stream = transcriptStream("codex-transcript", view.path, fstatSync(pageFile!.fd), home);
  const start = stream.files.at(-1)!.start;
  const floor = `${stream.id}:${start}`;
  for (const cursor of [page.from, page.since]) {
    if (cursor === undefined) continue;
    const offset = Number(cursor.slice(stream.id.length + 1));
    if (!cursor.startsWith(`${stream.id}:`) || !Number.isSafeInteger(offset) || offset < start || offset > stream.length) throw new HistoryChanged();
  }
  const answer = transcriptPage("codex-transcript", view.path, page.before === undefined
    ? { ...page, from: page.from ?? floor } : { ...page, since: page.since ?? floor }, home);
  return answer.cursor === floor ? { ...answer, cursor: null } : answer;
}

type DisplayFile = {
  path: string; home: string; pid: number; birth: number; terminal: string;
  parent: string | null; writer?: number; loadedAt?: number; statusKey?: string; editor?: string;
};

const sameDisplay = (now: DisplayFile, initial: DisplayFile): boolean => now.pid === initial.pid && now.birth === initial.birth
  && now.terminal === initial.terminal && now.home === initial.home && now.writer === initial.writer && now.loadedAt === initial.loadedAt
  && now.statusKey === initial.statusKey && now.path === initial.path && now.parent === initial.parent;

type FileStat = { dev: number; ino: number; size: number; ctimeMs: number; birthtimeMs: number };
type PageRead = { answer: ReturnType<typeof selectedPage>; file: FileStat; initial: DisplayFile };

/**
 * One checked read of the pane's page: `page` when the file stood still through it, `grew` when only its size moved on
 * (the same file, longer), null otherwise.
 */
async function pageOnce(paneId: string, page: ConversationPage, live: () => boolean, inspect: () => Promise<DisplayFile | null>, first?: DisplayFile):
  Promise<({ kind: "page" | "grew"; grown: FileStat } & PageRead) | null> {
  const initial = await inspect();
  if (!initial || !live() || (first && !sameDisplay(initial, first))) return null;
  const read = await readSettled({ path: initial.path, noLinks: true, live }, () => {
    rememberPaneRead(paneId, initial.path);
    return { answer: selectedPage(initial, initial.home, page), file: fstatSync(pageFile!.fd) };
  });
  if (!read || !live()) return null;
  const now = await inspect();
  if (!now || !sameDisplay(now, initial) || !live()) return null;
  const { file, answer } = read.value;
  if (now.editor && page.before === undefined && page.from === undefined && page.since === undefined
    && statusContradicts(now.editor, answer.turns)) return null;
  const after = await stat(now.path);
  if (!live() || after.dev !== file.dev || after.ino !== file.ino) return null;
  if (after.size === file.size && after.ctimeMs === file.ctimeMs) return { kind: "page", answer, file, initial, grown: after };
  return after.size > file.size && born(after) === born(file) ? { kind: "grew", answer, file, initial, grown: after } : null;
}

const born = (info: { birthtimeMs: number }) => info.birthtimeMs > 0 ? info.birthtimeMs : null;

/**
 * A file that is still the pane's own but grew through every read proves no page, yet the conversation is there. On
 * ConversationReadPending Chat keeps what it shows and asks again, where a null would empty it (#6973): only for a reader
 * of this very history, which its history_id says, or the cursor its page was found by. One that shows another history
 * lets go of it, and one that names none may show another: null, as for Agy (conversation.ts).
 */
function stillGrowing(page: ConversationPage, ...read: PageRead[]): null {
  if (page.history_id !== undefined && read.some(({ answer }) => answer.history_id !== page.history_id)) throw new HistoryChanged();
  if (page.history_id === undefined && page.before === undefined && page.since === undefined && page.from === undefined) return null;
  throw new ConversationReadPending();
}

/** The page of a file that stood still through its read, and null when the pane shows no conversation that is proven. */
async function checkedPage(paneId: string, page: ConversationPage, live: () => boolean, inspect: () => Promise<DisplayFile | null>) {
  const first = await pageOnce(paneId, page, live, inspect);
  if (first?.kind !== "grew") return first?.answer ?? null;
  // a side chat, and a page that starts or ends at a cursor, is not read again at once
  if (first.initial.parent || page.before !== undefined || page.since !== undefined) return stillGrowing(page, first);
  // Codex at work appends to its rollout as it is read (#6973). The same file grown is read once more, all of it checked
  // as before; that read stands only if nothing moved through it, the file is still the one first read (inode, birth,
  // thread), and the turns first read come back unchanged in it, but for what was added to the last one
  const thread = rolloutHeader(first.initial.path)?.id;
  const again = await pageOnce(paneId, page, live, inspect, first.initial);
  if (!again || thread === undefined || again.file.dev !== first.file.dev || again.file.ino !== first.file.ino
    || born(again.file) !== born(first.file) || again.file.size < first.grown.size || rolloutHeader(again.initial.path)?.id !== thread) return null;
  if (again.kind === "grew" || !extendedBy(first.answer.turns, again.answer.turns)) return stillGrowing(page, first, again);
  return again.answer;
}

/**
 * Whether `later` (a page read after `turns`, of the same window) shows the turns of `turns` it still holds unchanged,
 * in order and from its first, the last one only grown: more parts, more of its last text, or the output of a call that
 * had none yet. A window moved past all of them proves nothing: false.
 */
function extendedBy(turns: readonly ConversationTurn[], later: readonly ConversationTurn[]): boolean {
  if (turns.length === 0) return true;
  const head = later[0];
  const start = head === undefined ? -1 : turns.findIndex(turn => turn.role === head.role && turn.ts === head.ts);
  if (start < 0) return false;
  const kept = turns.slice(start);
  if (later.length < kept.length) return false;
  const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
  for (let at = 0; at < kept.length - 1; at += 1) if (!same(kept[at], later[at])) return false;
  const last = kept.at(-1)!, now = later[kept.length - 1]!;
  if (now.role !== last.role || now.ts !== last.ts || now.parts.length < last.parts.length) return false;
  return last.parts.every((part, at) => {
    const grown = now.parts[at]!;
    if (part.kind === "tool" && grown.kind === "tool" && part.state === "pending" && grown.state === undefined) {
      return grown.call_id === part.call_id && grown.name === part.name && grown.summary === part.summary && grown.input === part.input;
    }
    if (at < last.parts.length - 1 || part.kind !== "text" || grown.kind !== "text") return same(part, grown);
    return grown.text.startsWith(part.text) && same({ ...part, text: "" }, { ...grown, text: "" });
  });
}

function displayGuard(paneId: string, terminalId: string, socket: string) {
  const runtime = capabilities().attach;
  const observed = () => runtime === "hc" ? codexResumeObservation(paneId, terminalId) : undefined;
  const hint = observed();
  const since = forgets;
  const live = () => hint !== null && capabilities().attach === runtime && herdrSocketPath() === socket && !forgottenSince(paneId, since)
    && observed() === hint && !servesCommands(paneId) && hcMachine() === null;
  const accepts = (pid: number) => !(hint?.threadId === null && hint.pid === pid && (processStartedAt(pid) ?? 0) < (hint.time + 1) * 1000);
  return { live, accepts, hint: hint?.threadId ? hint : null };
}

/** Resolve the main thread independently of message text. Keep this binding
 * local to one read, so a reused pane or a switch invalidates the result.
 * Where nothing proves the thread that is named, tell whether it is the one
 * of a record. Null says only that no thread can be read now: a process that
 * has ended since it was asked for names none any more. */
export async function codexDisplayedThread(paneId: string, pid: number) {
  const socket = herdrSocketPath(), pane = await paneGet(paneId, socket), terminal = pane.terminal_id;
  const guard = displayGuard(paneId, terminal, socket);
  const isHere = (current: HerdrPane) => !terminal.includes("/") && current.terminal_id === terminal && current.agent_session?.source !== OVIS_CODEX_SOURCE && guard.live();
  const inspect = async (current: HerdrPane) => {
    const view = isHere(current) ? await codexThreadView(current, guard.hint, pid) : null;
    if (!isHere(current)) return null;
    return view && { ...view, path: view.item !== null && guard.accepts(view.pid) ? view.path : undefined };
  };
  const first = await inspect(pane);
  if (first === null && !processAlive(pid)) return { names: () => false, check: async () => false };
  if (!first) return first;
  const check = async () => {
    const current = await paneGet(paneId, socket), now = await inspect(current);
    if (!now) return now === null && isHere(current) && await codexStays(current, first);
    return now.pid === first.pid && now.birth === first.birth && (now.path && first.path ? now.path === first.path : now.item === first.item);
  };
  return first.path ? { record: first.path, listed: first.listed!, check } : { names: (record: string) => namesRollout(first.item, record), check };
}

/** Keep this fallback out of paneTranscript, which selects files for prompts and command outcomes. */
export async function codexDisplayPage(pane: HerdrPane, page: ConversationPage, home: string | undefined, socket: string): Promise<RecognizedConversation | null> {
  const { pane_id: paneId, terminal_id: terminalId } = pane;
  const { live, accepts, hint } = displayGuard(paneId, terminalId, socket);
  if (terminalId.includes("/") || !live()) return null;
  let first = true;
  let selected: { home: string; path: string } | undefined, shows: CodexChat = "main";
  const answer = await checkedPage(paneId, page, live, async () => {
    const current = first ? pane : (await sessionSnapshot()).panes.find(p => p.pane_id === paneId);
    first = false;
    if (!current || current.terminal_id !== terminalId || current.agent_session?.source === OVIS_CODEX_SOURCE || !live()) return null;
    const match = await codexDisplayRollout(current, hint, home);
    if (!match || !live() || !accepts(match.pid)) return null;
    selected = match;
    shows = match.view?.parent ?? match.side ? "side" : "main";
    if (match.view) return { ...match, ...match.view, terminal: terminalId };
    if (!match.side) return { ...match, terminal: terminalId, parent: null };
    const side = await loadedCodexView(match.home, match.side);
    if (!side?.parent || side.path !== match.path) return null;
    return { ...match, ...side, terminal: terminalId };
  });
  if (answer && selected) rememberCodexPreviewTarget(paneId, terminalId, socket, selected.home, selected.path, answer);
  if (answer) noteCodexChat(paneId, terminalId, shows);
  return answer && { ...answer, screen: true, version: answerVersion(answer.version, "codex-screen") };
}

export async function readCodexHistoryView(paneId: string, threadId: string, page: ConversationPage = {}, configuredHome?: string): Promise<RecognizedConversation | null> {
  if (!UUID.test(threadId) || paneId.includes("/") || hcMachine() !== null) return null;
  const socket = herdrSocketPath(), generation = forgets;
  let guard: ReturnType<typeof displayGuard> | undefined;
  const live = () => herdrSocketPath() === socket && !forgottenSince(paneId, generation) && hcMachine() === null && (!guard || guard.live());
  try {
    return await checkedPage(paneId, page, live, async () => {
      const pane = (await sessionSnapshot()).panes.find(p => p.pane_id === paneId);
      if (!pane || pane.terminal_id.includes("/") || !live()) return null;
      const check = guard ?? displayGuard(paneId, pane.terminal_id, socket);
      const process = await codexDisplayProcess(pane, configuredHome, { threadId, hint: check.hint });
      if (!process) return null;
      if (process.view) {
        guard = check;
        if (pane.agent_session?.source === OVIS_CODEX_SOURCE || !guard.accepts(process.pid) || !live()) return null;
      }
      const view = process.view ?? await loadedCodexView(process.home, threadId, process.pid);
      return view && { ...view, ...process, terminal: pane.terminal_id };
    });
  } catch (error) {
    if (error instanceof HistoryChanged) throw error;
    return null;
  }
}
