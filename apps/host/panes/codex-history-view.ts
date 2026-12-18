import { fstatSync } from "node:fs";
import { stat } from "node:fs/promises";
import type { ConversationTurn, HerdrPane } from "../../../packages/protocol/protocol.ts";
import { OVIS_CODEX_SOURCE } from "../../../packages/protocol/live-session.ts";
import { servesCommands } from "../approvals/codex.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { codexResumeObservation } from "../agents/codex/codex-resume-hint.ts";
import { codexDisplayProcess, codexDisplayRollout } from "../agents/codex/codex-display.ts";
import { statusContradicts } from "../agents/codex/codex-display-status.ts";
import { loadedCodexView, type LoadedView } from "../agents/codex/codex-display-store.ts";
import { UUID } from "../agents/codex/codex-transcript-parser.ts";
import { answerVersion, type ConversationPage, HistoryChanged, type RecognizedConversation } from "../agents/common/conversation-shared.ts";
import { herdrSocketPath, sessionSnapshot } from "../herdr/client.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { processStartedAt } from "../platform/process-start.ts";
import { transcriptPage } from "./transcript-pages.ts";
import { forgets, forgottenSince, rememberCodexPreviewTarget, rememberPaneRead } from "./transcript-state.ts";
import { pageFile, readSettled, transcriptStream } from "./transcript-stream.ts";
import { rolloutHeader } from "../agents/codex/codex-rollout-paths.ts";
import { beginDisplayRead, keptDisplay, noteKeptRead, noteStatusShown, observeShown } from "./codex-display-bind.ts";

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
 * (the same file, longer, and nothing that asks for the strict rule), null otherwise.
 */
async function pageOnce(paneId: string, page: ConversationPage, live: () => boolean, inspect: () => Promise<DisplayFile | null>, first?: DisplayFile):
  Promise<({ kind: "page" | "grew"; grown: FileStat } & PageRead) | null> {
  const initial = await inspect();
  if (!initial || !live() || (first && !sameDisplay(initial, first))) return null;
  const read = await readSettled({ path: initial.path, checkWindow: false, noLinks: true, live }, () => {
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
  const strict = now.parent || page.before !== undefined || page.since !== undefined || after.size <= file.size || born(after) !== born(file);
  return strict ? null : { kind: "grew", answer, file, initial, grown: after };
}

const born = (info: { birthtimeMs: number }) => info.birthtimeMs > 0 ? info.birthtimeMs : null;

async function checkedPage(paneId: string, page: ConversationPage, live: () => boolean, inspect: () => Promise<DisplayFile | null>) {
  const first = await pageOnce(paneId, page, live, inspect);
  if (first?.kind !== "grew") return first?.answer ?? null;
  // Codex at work appends to its rollout as it is read (#6973). The same file grown is read once more, all of it checked
  // as before; that read stands only if nothing moved through it, the file is still the one first read (inode, birth,
  // thread), and the turns first read come back unchanged in it, the last one only grown
  const thread = rolloutHeader(first.initial.path)?.id;
  const again = await pageOnce(paneId, page, live, inspect, first.initial);
  if (again?.kind !== "page" || thread === undefined || again.file.dev !== first.file.dev || again.file.ino !== first.file.ino
    || born(again.file) !== born(first.file) || again.file.size < first.grown.size || rolloutHeader(again.initial.path)?.id !== thread) return null;
  return extendedBy(first.answer.turns, again.answer.turns) ? again.answer : null;
}

/**
 * Whether `later` (a page read after `turns`, of the same window) shows the turns of `turns` it still holds unchanged,
 * in order and from its first, the last one only grown. A window moved past all of them proves nothing: false.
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
  return { live, accepts, observation: hint, hint: hint?.threadId ? hint : null };
}

/** Keep this fallback out of paneTranscript, which selects files for prompts and command outcomes. */
export async function codexDisplayPage(pane: HerdrPane, page: ConversationPage, home: string | undefined, socket: string): Promise<RecognizedConversation | null> {
  const { pane_id: paneId, terminal_id: terminalId } = pane;
  const { live, accepts, hint, observation } = displayGuard(paneId, terminalId, socket);
  if (terminalId.includes("/") || !live()) return null;
  let first = true;
  let selected: { home: string; path: string } | undefined;
  // local patch 31: the pane's ended bindings as this read begins, and what its status line named (codex-display-bind.ts),
  // recorded only once the whole page read stands
  const reading = beginDisplayRead(paneId);
  let keptThread: string | undefined;
  let shown: { pane: HerdrPane; owner: { pid: number; birth: number; home: string }; path: string; view: LoadedView; screen: string | undefined;
    seen: { thread: string; at: number } } | undefined;
  let answer: Awaited<ReturnType<typeof checkedPage>>;
  try {
    answer = await checkedPage(paneId, page, live, async () => {
      shown = undefined;
      keptThread = undefined;
      const current = first ? pane : (await sessionSnapshot()).panes.find(p => p.pane_id === paneId);
      first = false;
      if (!current || current.terminal_id !== terminalId || current.agent_session?.source === OVIS_CODEX_SOURCE || !live()) return null;
      const match = await codexDisplayRollout(current, hint, home);
      if (!live()) return null;
      if (!match) {
        // local patch 31: the status line names nothing now (a draft, a question, Codex at work): the conversation it named
        // last, where all it was proven by still holds; display only
        const kept = await keptDisplay(current, observation, home, reading.since);
        if (!kept || !live() || !accepts(kept.pid)) return null;
        selected = kept;
        keptThread = kept.thread;
        return { ...kept, terminal: terminalId, parent: null, statusKey: `kept:${kept.thread}:${kept.writer}:${kept.loadedAt}` };
      }
      selected = match;
      if (!accepts(match.pid)) return null;
      if (match.view) {
        if (match.view.parent === null && match.view.statusKey?.startsWith("single:")) {
          const seen = observeShown(paneId, match.path, match.editor);
          if (seen) shown = { pane: current, owner: match, path: match.path, view: match.view, screen: match.editor, seen };
        }
        return { ...match, ...match.view, terminal: terminalId };
      }
      if (!match.side) return { ...match, terminal: terminalId, parent: null };
      const side = await loadedCodexView(match.home, match.side);
      if (!side?.parent || side.path !== match.path) return null;
      return { ...match, ...side, terminal: terminalId };
    });
    // what this read rests on no longer stands (another thread seen since, a switch, an end): what it read is not shown,
    // recorded, nor taken for the preview's target. A read of the status line holds to what it saw; any other, to the
    // pane as it began
    if (shown ? !reading.shownStill(shown.seen) : !reading.stands()) answer = null;
    if (answer && shown && live() && await noteStatusShown(shown.pane, shown.owner, shown.path, shown.view, shown.screen, shown.seen, reading.since) === "stale") answer = null;
    if (answer && keptThread !== undefined && live()) noteKeptRead(paneId, keptThread, reading.since);
  } finally { reading.done(); }
  if (answer && selected) rememberCodexPreviewTarget(paneId, terminalId, socket, selected.home, selected.path, answer);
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
