import { fstatSync, statSync } from "node:fs";
import { basename } from "node:path";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { OVIS_CODEX_SOURCE } from "../../../packages/protocol/live-session.ts";
import { servesCommands } from "../approvals/codex.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { codexResumeObservation } from "../agents/codex/codex-resume-hint.ts";
import { codexHistorySegments, rolloutThread } from "../agents/codex/codex.ts";
import { codexDisplayProcess, codexDisplayRollout } from "../agents/codex/codex-display.ts";
import { heldThreadIds } from "../agents/codex/codex-held-threads.ts";
import { openCodexStore } from "../agents/codex/codex-home.ts";
import { interactiveCodexRollout, rolloutHeader, storeRolloutPath } from "../agents/codex/codex-rollout-paths.ts";
import { record, string, UUID } from "../agents/codex/codex-transcript-parser.ts";
import { answerVersion, type ConversationPage, HistoryChanged, type RecognizedConversation } from "../agents/common/conversation-shared.ts";
import { herdrSocketPath, sessionSnapshot } from "../herdr/client.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { processStartedAt } from "../platform/process-start.ts";
import { transcriptPage } from "./transcript-pages.ts";
import { forgets, forgottenSince, rememberPaneRead } from "./transcript-state.ts";
import { pageFile, readSettled, transcriptStream } from "./transcript-stream.ts";

interface LoadedView { path: string; parent: string | null; writer: number; loadedAt: number }
interface ThreadRow { rollout_path: string; thread_source: string | null }

/** A side chat is a fork with its own thread ID. Its parent alone cannot identify the selected side. */
export async function loadedCodexView(home: string, threadId: string): Promise<LoadedView | null> {
  if (!UUID.test(threadId)) return null;
  try {
    const lock = (await heldThreadIds(home))?.get(threadId);
    if (!lock || lock.exec) return null;
    const { db, settled } = openCodexStore(home);
    try {
      const hasKind = db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'thread_source'").get() !== null;
      const lookup = db.query<ThreadRow, [string]>(
        `SELECT rollout_path, ${hasKind ? "thread_source" : "NULL AS thread_source"} FROM threads
         WHERE id = ? AND archived = 0 AND agent_role IS NULL AND source IN ('cli','vscode') LIMIT 2`,
      );
      const resolve = (id: string) => {
        const rows = lookup.all(id);
        if (rows.length !== 1) return null;
        const row = rows[0]!;
        const path = storeRolloutPath(row.rollout_path, home);
        if (!path || rolloutThread(path) !== id) return null;
        const meta = rolloutHeader(path);
        if (!meta || meta.id !== id || (row.thread_source != null && row.thread_source !== (meta.thread_source ?? "user"))) return null;
        return { path, meta };
      };
      const found = resolve(threadId);
      if (!found) return null;
      const { path, meta } = found;
      let parent: string | null = null;
      if (meta.thread_source === "tui_side_chat") {
        parent = string(meta.forked_from_id);
        if (!UUID.test(parent) || parent === threadId || record(meta.history_base).thread_id !== parent
          || !interactiveCodexRollout({ ...meta, thread_source: "user" }, basename(path))) return null;
        const origin = resolve(parent);
        if (!origin || !interactiveCodexRollout(origin.meta, basename(origin.path))
          || codexHistorySegments(path, home).at(-2)?.path !== origin.path) return null;
      } else if (!interactiveCodexRollout(meta, basename(path))) return null;
      settled();
      return { path, parent, writer: lock.pid, loadedAt: lock.loadedAt };
    } finally { db.close(); }
  } catch { return null; }
}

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
  parent: string | null; writer?: number; loadedAt?: number;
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
    || now.path !== initial.path || now.parent !== initial.parent || !live()) return null;
  const { file, answer } = read.value;
  const after = statSync(now.path);
  return after.dev === file.dev && after.ino === file.ino && after.size === file.size && after.ctimeMs === file.ctimeMs ? answer : null;
}

/** Keep this fallback out of paneTranscript, which selects files for prompts and command outcomes. */
export async function codexDisplayPage(pane: HerdrPane, page: ConversationPage, home: string | undefined, socket: string): Promise<RecognizedConversation | null> {
  const { pane_id: paneId, terminal_id: terminalId } = pane;
  const runtime = capabilities().attach;
  const observed = () => runtime === "hc" ? codexResumeObservation(paneId, terminalId) : undefined;
  const hint = observed();
  if (hint === null || terminalId.includes("/") || hcMachine() !== null) return null;
  const since = forgets;
  const live = () => capabilities().attach === runtime && herdrSocketPath() === socket && !forgottenSince(paneId, since)
    && observed() === hint && !servesCommands(paneId) && hcMachine() === null;
  let first = true;
  const answer = await checkedPage(paneId, page, live, async () => {
    const current = first ? pane : (await sessionSnapshot()).panes.find(p => p.pane_id === paneId);
    first = false;
    if (!current || current.terminal_id !== terminalId || current.agent_session?.source === OVIS_CODEX_SOURCE || !live()) return null;
    const match = await codexDisplayRollout(current, hint?.threadId ? hint : null, home);
    if (!match || !live()) return null;
    if (hint?.threadId === null && hint.pid === match.pid && (processStartedAt(match.pid) ?? 0) < (hint.time + 1) * 1000) return null;
    if (!match.side) return { ...match, terminal: terminalId, parent: null };
    const side = await loadedCodexView(match.home, match.side);
    if (!side?.parent || side.path !== match.path) return null;
    return { ...match, ...side, terminal: terminalId };
  });
  return answer && { ...answer, screen: true, version: answerVersion(answer.version, "codex-screen") };
}

export async function readCodexHistoryView(paneId: string, threadId: string, page: ConversationPage = {}, configuredHome?: string): Promise<RecognizedConversation | null> {
  if (!UUID.test(threadId) || paneId.includes("/") || hcMachine() !== null) return null;
  const socket = herdrSocketPath(), generation = forgets;
  const live = () => herdrSocketPath() === socket && !forgottenSince(paneId, generation) && hcMachine() === null;
  try {
    return await checkedPage(paneId, page, live, async () => {
      const pane = (await sessionSnapshot()).panes.find(p => p.pane_id === paneId);
      if (!pane || pane.terminal_id.includes("/") || !live()) return null;
      const process = await codexDisplayProcess(pane, configuredHome);
      if (!process) return null;
      const view = await loadedCodexView(process.home, threadId);
      return view && { ...view, ...process, terminal: pane.terminal_id };
    });
  } catch (error) {
    if (error instanceof HistoryChanged) throw error;
    return null;
  }
}
