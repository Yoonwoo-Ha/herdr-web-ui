/**
 * local patch 29: what lets Chat keep a Codex conversation on screen while the reader cannot tie it to the pane for a
 * moment. Codex 0.157+ keeps its rollout open in its daemon, so the reader matches the screen against the rollouts;
 * a draft in the editor, an open question menu or an answer being written makes the screen differ from them, and the
 * read fails (`no_session_path`) until it settles. The server never answers with the earlier conversation for that
 * (it reconnects nothing): it only tells the chat, on that failed read, that the same Codex process is still in front,
 * that no other thread shows in its status line, and why the screen is in a state that passes (`CodexHold`).
 *
 * The record is the last conversation read for the pane with the process then in front. A failed read with none of
 * those states (a /new, a /resume, the agent gone), another process, or another thread in the status line clears it:
 * only a read that succeeds again makes a new one.
 */
import type { CodexHold } from "../../../packages/protocol/conversation.ts";
import { codexColumns } from "../agents/codex/codex-display-screen.ts";
import { codexStartScreenUnused, codexStartScreenUnusedBelowHeader } from "../agents/common/start-screen.ts";
import { codexDisplayStatus } from "../agents/codex/codex-display-status.ts";
import { codexProcessesOf } from "../agents/codex/codex-processes.ts";
import { UUID } from "../agents/codex/codex-transcript-parser.ts";
import { parsePrompt } from "../dialogs/live.ts";
import { paneRead } from "../herdr/client.ts";
import { processStartIdentity } from "../platform/process-start.ts";

/** `layout`: where the thread stands among the status line's items, as the confirmed read showed them (statusItems) */
type Confirmed = { history: string; process: string; thread: string | null; layout: { count: number; index: number } | null };
const confirmed = new Map<string, Confirmed>();
/** the latest note begun for each pane: an older one finishing after it writes nothing */
const notes = new Map<string, number>();
/** how many times each pane's record was ended: a note begun before an end writes nothing */
const ends = new Map<string, number>();

export interface HoldDeps {
  process: (paneId: string) => Promise<string | null>;
  screen: (paneId: string) => Promise<string | null>;
}

const realDeps: HoldDeps = {
  process: async (paneId) => {
    const [first] = (await codexProcessesOf(paneId)).list;
    if (first === undefined) return null;
    const started = processStartIdentity(first.pid);
    return started === null ? null : `${first.pid}:${started}`;
  },
  screen: (paneId) => paneRead({ paneId, source: "visible", stripAnsi: true }).then((read) => read.text, () => null),
};

/** The thread the status line names: undefined where it names none, null where what it shows cannot be told. */
export function statusThread(screen: string): string | null | undefined {
  const status = codexDisplayStatus(screen, codexColumns(screen));
  if (status === undefined) return undefined;
  return status !== null && status.focus === "single" && UUID.test(status.main) ? status.main.toLowerCase() : null;
}

const HINT = /^(?:← for agents\b.*|tab to queue message\b.*|.*\? for shortcuts\b.*)$/;

/**
 * The items of the status line, read from the last rows under the editor, above Codex's hint row where it draws one
 * (`← for agents …`, `tab to queue message`; under a draft on a narrow screen it draws none): one reading per count
 * of rows it may take, one to four as Codex wraps it (codexDisplayStatus reads up to four). Only a reading whose
 * shape a confirmed read saw counts (`layout`), so a draft's last rows or an answer are never taken for it.
 */
function statusItems(screen: string): string[][] {
  const rows = screen.trimEnd().split("\n").map((row) => row.trimEnd());
  let editor = -1;
  for (let at = rows.length - 1; at >= 0; at -= 1) if (/^[›»]/.test(rows[at]!)) { editor = at; break; }
  if (editor < 0) return [];
  const hint = HINT.test(rows.at(-1)!.trim()) ? rows.length - 1 : rows.length;
  const indented = (row: string | undefined) => row !== undefined && /^  \S/.test(row);
  // as codexDisplayStatus reads it: rows joined as they wrap (inside an id, or at a separator whose spaces the wrap ate)
  const split = (wrapped: string[]) => wrapped.map((row) => row.trim()).join("").split("·").map((item) => item.trim());
  const readings: string[][] = [];
  for (let count = 1; count <= 4 && hint - count > editor && indented(rows[hint - count]); count += 1) readings.push(split(rows.slice(hint - count, hint)));
  return readings;
}

/**
 * The thread at the confirmed layout's place in the status line, read past a draft: one row or two Codex wrapped,
 * both naming the same thread being one reading. Undefined where none reads so; null where two readings name two
 * threads (a draft's last row joined to the status line can read so), which no hold rests on.
 */
export function threadAt(screen: string, layout: { count: number; index: number }): string | null | undefined {
  const ids = new Set(statusItems(screen).filter((items) => items.length === layout.count && UUID.test(items[layout.index] ?? ""))
    .map((items) => items[layout.index]!.toLowerCase()));
  if (ids.size === 0) return undefined;
  return ids.size === 1 ? [...ids][0]! : null;
}

/** Where `thread` stands among the status line's items on `screen` (statusItems), where one reading of one id shows it. */
export type StatusLayout = { count: number; index: number };
export function statusLayout(screen: string, thread: string): StatusLayout | null {
  const items = statusItems(screen).filter((list) => list.filter((item) => UUID.test(item)).length === 1 && list.includes(thread));
  return items.length === 1 ? { count: items[0]!.length, index: items[0]!.indexOf(thread) } : null;
}

/**
 * Whether `screen` may still show the conversation of `thread` (its status line at `layout` when last seen) though the
 * status line cannot be read now: no other thread in the status line, nor at its place under a draft, and a passing
 * state (passingState). Null where it may not.
 */
export function screenKeeps(screen: string, thread: string | null, layout: StatusLayout | null): CodexHold["why"] | null {
  const shown = statusThread(screen);
  if (typeof shown === "string" && shown !== thread) return null;
  // a draft hides the status line from codexDisplayStatus: read at the place the confirmed read saw the thread
  const underDraft = layout === null ? undefined : threadAt(screen, layout);
  if (underDraft === null || (underDraft !== undefined && underDraft !== thread)) return null;
  const why = passingState(screen);
  // Ordinary drafts go through upstream's status parser. Keep the fallback for the
  // queue hint and for narrow grids where the confirmed status wraps across rows.
  if (why === "draft" && !/\n  tab to queue message\s*$/.test(screen)) {
    const wrapped = underDraft && !screen.includes(underDraft) && screen.trimEnd().split("\n").slice(-2).every(row => /^  \S/.test(row));
    if (!wrapped) return null;
  }
  return why;
}

/**
 * local patch 31: whether `screen` shows, for certain, that the pane moved off the conversation of `thread`: another
 * thread in its status line, a slash command in its editor (/new, /resume, /fork…), or a new session's start screen.
 * Anything else (a screen it cannot tell, a passing state) is no switch.
 */
export function switchedFrom(screen: string, thread: string): boolean {
  const shown = statusThread(screen);
  if (typeof shown === "string" && shown !== thread) return true;
  if (codexStartScreenUnused(screen) || codexStartScreenUnusedBelowHeader(screen)) return true;
  const rows = screen.trimEnd().split("\n").map((row) => row.trimEnd());
  for (let at = rows.length - 1; at >= 0; at -= 1) if (/^[›»](?: |$)/.test(rows[at]!)) return /^[›»] \//.test(rows[at]!);
  return false;
}

/** Why the screen differs from the rollout for now: a draft, an open question, Codex at work; null for none of those. */
export function passingState(screen: string): CodexHold["why"] | null {
  const parsed = parsePrompt("codex", screen);
  if (parsed?.responder === "codex-async-question" || parsed?.responder === "codex-question") return "question";
  const rows = screen.trimEnd().split("\n").map((row) => row.trimEnd());
  let editor = -1;
  for (let at = rows.length - 1; at >= 0; at -= 1) if (/^[›»](?: |$)/.test(rows[at]!)) { editor = at; break; }
  // a slash command (/new, /resume, /fork…) may move to another conversation: never a reason to keep this one
  if (editor >= 0 && !/^[›»] Ask Codex to do anything$/.test(rows[editor]!) && rows[editor]!.trim().length > 1) return /^[›»] \//.test(rows[editor]!) ? null : "draft";
  // its status row: "• <what> (<time> • esc to interrupt)" at the left edge, only "└" rows and blanks below it down to
  // the queue's header or the editor; the same words in an answer are not it
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    if (!/^• [^\s(][^(]*\((?:\d+h )?(?:\d+m )?\d+s • esc to interrupt\)(?: · .*)?$/.test(rows[at]!)) continue;
    let next = at + 1;
    while (next < rows.length && (rows[next] === "" || rows[next]!.startsWith("  └ "))) next += 1;
    return next < rows.length && (rows[next] === "• Queued follow-up inputs" || /^[›»]/.test(rows[next]!)) ? "working" : null;
  }
  return null;
}

/** A read of the pane's Codex conversation that succeeded: the conversation and the process now in front of it. */
export async function noteCodexConversation(paneId: string, history: string | undefined, deps: HoldDeps = realDeps): Promise<void> {
  const turn = (notes.get(paneId) ?? 0) + 1;
  notes.set(paneId, turn);
  if (notes.size > 128) notes.delete(notes.keys().next().value!);
  const ended = ends.get(paneId) ?? 0;
  const latest = () => notes.get(paneId) === turn && (ends.get(paneId) ?? 0) === ended;
  const process = history === undefined ? null : await deps.process(paneId).catch(() => null);
  if (!latest()) return;
  if (history === undefined || process === null) { confirmed.delete(paneId); return; }
  const was = confirmed.get(paneId);
  let kept = was !== undefined && was.history === history && was.process === process && was.thread !== null ? was : null;
  let thread = kept?.thread ?? null, layout = kept?.layout ?? null;
  if (kept === null) {
    const screen = await deps.screen(paneId);
    if (!latest()) return;
    const shown = screen === null ? undefined : statusThread(screen);
    thread = typeof shown === "string" ? shown : null;
    layout = thread === null || screen === null ? null : statusLayout(screen, thread);
  }
  confirmed.delete(paneId);
  confirmed.set(paneId, { history, process, thread, layout });
  if (confirmed.size > 128) confirmed.delete(confirmed.keys().next().value!);
}

/** On a read that found no conversation for the pane: what lets the chat keep the last one shown, or null. */
export async function codexHold(paneId: string, deps: HoldDeps = realDeps): Promise<CodexHold | null> {
  const was = confirmed.get(paneId);
  if (was === undefined) return null;
  // a record replaced while this read waited is not this read's to keep or to end
  const current = () => confirmed.get(paneId) === was;
  const end = () => {
    if (!current()) return null;
    confirmed.delete(paneId);
    // a note begun before this end, for what it ended, writes nothing when it finishes
    ends.set(paneId, (ends.get(paneId) ?? 0) + 1);
    if (ends.size > 128) ends.delete(ends.keys().next().value!);
    return null;
  };
  const process = await deps.process(paneId).catch(() => null);
  if (!current()) return null;
  if (process === null || process !== was.process) return end();
  const screen = await deps.screen(paneId);
  if (!current()) return null;
  if (screen === null) return null;
  const why = screenKeeps(screen, was.thread, was.layout);
  return why === null ? end() : { history_id: was.history, why };
}
