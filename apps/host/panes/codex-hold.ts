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
import { MODEL_ROW } from "../agents/codex/codex-steering.ts";
import { UUID } from "../agents/codex/codex-transcript-parser.ts";
import { parsePrompt } from "../dialogs/live.ts";
import { paneRead } from "../herdr/client.ts";
import { processStartIdentity } from "../platform/process-start.ts";

/** `layout`: where the thread stands among the status line's items, as the confirmed read showed them (statusItems) */
type Confirmed = { history: string; process: string; thread: string | null; layout: StatusLayout | null };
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
  return statusRows(screen).map((_, at, rows) => split(rows.slice(rows.length - 1 - at)));
}

/** as codexDisplayStatus reads it: rows joined as they wrap (inside an id, or at a separator whose spaces the wrap ate) */
const split = (wrapped: string[]): string[] => wrapped.map((row) => row.trim()).join("").split("·").map((item) => item.trim());

/** the indented rows right above the hint row (or the screen's end), below the editor: one to four, top to bottom */
function statusRows(screen: string): string[] {
  const rows = screen.trimEnd().split("\n").map((row) => row.trimEnd());
  let editor = -1;
  for (let at = rows.length - 1; at >= 0; at -= 1) if (/^[›»]/.test(rows[at]!)) { editor = at; break; }
  if (editor < 0) return [];
  const hint = HINT.test(rows.at(-1)!.trim()) ? rows.length - 1 : rows.length;
  let top = hint;
  while (hint - top < 4 && top - 1 > editor && /^  \S/.test(rows[top - 1]!)) top -= 1;
  return rows.slice(top, hint);
}

/**
 * local patch 29R: the status line itself, as one list of items: from the lowest of those rows that begins as the
 * confirmed read's did (`head`, its first item: the model, or the id where it comes first) or as Codex's model item does
 * (MODEL_ROW: the model switched since, or no read was confirmed), down to the hint,
 * so a draft's rows above it, whatever they show, are no part of it; the last row alone where none begins either way.
 * Null where there is no such row at all.
 */
function statusLine(screen: string, head: string | undefined): string[] | null {
  const rows = statusRows(screen);
  if (rows.length === 0) return null;
  const lowest = (begins: (row: string) => boolean): number => {
    for (let at = rows.length - 1; at >= 0; at -= 1) if (begins(rows[at]!.trim())) return at;
    return -1;
  };
  // the lower of the two: a draft's row above may begin either way, the status line is always the lowest (a wrapped
  // one goes on below its first row with the rest of an id or of its items, which begins neither way)
  const start = Math.max(head === undefined ? -1 : lowest((row) => row.startsWith(head)), lowest((row) => MODEL_ROW.test(row)));
  return split(rows.slice(start < 0 ? rows.length - 1 : start));
}

/**
 * The thread the status line names, read past a draft (statusLine, as the confirmed read's `layout` began it), for the
 * conversation of `thread` last seen: null where it cannot be told which (two ids, the same one twice, or one cut
 * short), which no hold rests on; another thread's id wherever it stands; `thread` only at the very place the confirmed
 * read saw it (an id alone, or at another place, may be anything typed: upstream's rule); undefined otherwise.
 * local patch 29R: one reading of the status line alone, whatever its shape now.
 */
export function threadAt(screen: string, layout: StatusLayout | null, thread: string | null): string | null | undefined {
  const items = statusLine(screen, layout?.head) ?? [];
  const ids = items.filter(idLike);
  if (ids.length === 0) return undefined;
  if (ids.length > 1 || !UUID.test(ids[0]!)) return null;
  const id = ids[0]!.toLowerCase();
  const placed = layout !== null && items.length === layout.count && items[layout.index]!.toLowerCase() === id;
  return id !== thread || placed ? id : undefined;
}

/** an item that is an id, or begins as one (a thread id or Codex's MCP marker, whole or cut) */
const idLike = (item: string): boolean => UUID.test(item) || /^(?:[0-9a-f]{8}-|ov#)/i.test(item);

/** Where `thread` stands among the status line's items on `screen` (statusItems), where one reading of one id shows it. */
export type StatusLayout = { count: number; index: number; head: string };
export function statusLayout(screen: string, thread: string): StatusLayout | null {
  const items = statusItems(screen).filter((list) => list.filter((item) => UUID.test(item)).length === 1 && list.includes(thread));
  return items.length === 1 ? { count: items[0]!.length, index: items[0]!.indexOf(thread), head: items[0]![0]! } : null;
}

/**
 * Whether `screen` may still show the conversation of `thread` (its status line at `layout` when last seen) though the
 * status line cannot be read now: no other thread in the status line, nor at its place under a draft, and a passing
 * state (passingState). Null where it may not.
 */
export function screenKeeps(screen: string, thread: string | null, layout: StatusLayout | null): CodexHold["why"] | null {
  const shown = statusThread(screen);
  if (typeof shown === "string" && shown !== thread) return null;
  // a draft hides the status line from codexDisplayStatus: read it past the draft (threadAt). One it cannot tell ends
  // the hold; so does another thread than the one a confirmed read named (with none named, there is none to differ)
  const underDraft = threadAt(screen, layout, thread);
  if (underDraft === null || (thread !== null && underDraft !== undefined && underDraft !== thread)) return null;
  const why = passingState(screen);
  // local patch 29R: upstream's status parser takes a draft of one row; one of more rows (a line break typed, or a long
  // line Codex wraps) and a status line wrapped on a narrow grid it leaves unread. Such a draft keeps only the thread
  // the confirmed read saw, at the very place it saw it; a draft over no readable thread there keeps nothing.
  if (why === "draft" && !/\n  tab to queue message\s*$/.test(screen) && underDraft !== thread) return null;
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
