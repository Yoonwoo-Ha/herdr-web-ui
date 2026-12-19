import { fstatSync } from "node:fs";
import { stat } from "node:fs/promises";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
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

async function checkedPage(paneId: string, page: ConversationPage, live: () => boolean, inspect: () => Promise<DisplayFile | null>) {
  const initial = await inspect();
  if (!initial || !live()) return null;
  const read = await readSettled({ path: initial.path, checkWindow: false, noLinks: true, live }, () => {
    rememberPaneRead(paneId, initial.path);
    return { answer: selectedPage(initial, initial.home, page), file: fstatSync(pageFile!.fd) };
  });
  if (!read || !live()) return null;
  const now = await inspect();
  if (!now || now.pid !== initial.pid || now.birth !== initial.birth || now.terminal !== initial.terminal
    || now.home !== initial.home || now.writer !== initial.writer || now.loadedAt !== initial.loadedAt
    || now.statusKey !== initial.statusKey || now.path !== initial.path || now.parent !== initial.parent || !live()) return null;
  const { file, answer } = read.value;
  if (now.editor && page.before === undefined && page.from === undefined && page.since === undefined
    && statusContradicts(now.editor, answer.turns)) return null;
  const after = await stat(now.path);
  if (!live()) return null;
  return after.dev === file.dev && after.ino === file.ino && after.size === file.size && after.ctimeMs === file.ctimeMs ? answer : null;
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

/** Keep this fallback out of paneTranscript, which selects files for prompts and command outcomes. */
export async function codexDisplayPage(pane: HerdrPane, page: ConversationPage, home: string | undefined, socket: string): Promise<RecognizedConversation | null> {
  const { pane_id: paneId, terminal_id: terminalId } = pane;
  const { live, accepts, hint } = displayGuard(paneId, terminalId, socket);
  if (terminalId.includes("/") || !live()) return null;
  let first = true;
  let selected: { home: string; path: string } | undefined;
  const answer = await checkedPage(paneId, page, live, async () => {
    const current = first ? pane : (await sessionSnapshot()).panes.find(p => p.pane_id === paneId);
    first = false;
    if (!current || current.terminal_id !== terminalId || current.agent_session?.source === OVIS_CODEX_SOURCE || !live()) return null;
    const match = await codexDisplayRollout(current, hint, home);
    if (!match || !live() || !accepts(match.pid)) return null;
    selected = match;
    if (match.view) return { ...match, ...match.view, terminal: terminalId };
    if (!match.side) return { ...match, terminal: terminalId, parent: null };
    const side = await loadedCodexView(match.home, match.side);
    if (!side?.parent || side.path !== match.path) return null;
    return { ...match, ...side, terminal: terminalId };
  });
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
