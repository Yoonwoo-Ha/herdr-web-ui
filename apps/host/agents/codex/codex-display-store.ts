import { readdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { processStartIdentity } from "../../platform/process-start.ts";
import { matchesCodexStatusMarker } from "../../../../packages/protocol/codex-statusline.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { codexHistorySegments, rolloutThread } from "./codex.ts";
import { daemonListener, type SharedDisplayWriters } from "./codex-display-locks.ts";
import { cutThreadId, type CodexStatus } from "./codex-display-status.ts";
import { type HeldThread, heldThreadIds, windowsThreadHolder } from "./codex-held-threads.ts";
import { heldThrough, holderKey, type Look } from "./codex-held-through.ts";
import { openCodexStore } from "./codex-home.ts";
import { interactiveCodexRollout, ROLLOUT_NAME, rolloutHeader, storeRolloutPath } from "./codex-rollout-paths.ts";
import { asCodexTitle, titledThread } from "./codex-titles.ts";
import { record, string, UUID } from "./codex-transcript-parser.ts";

export interface LoadedView { path: string; /** The same file as Codex's own list has it: a link may lead there. */ listed: string; parent: string | null; writer: number; loadedAt: number; statusKey: string }
interface ThreadRow { rollout_path: string; thread_source: string | null }
interface StatusRead { status: CodexStatus; pane: HerdrPane; hint: string | undefined; writers: SharedDisplayWriters | null }

const LABEL_BATCH_SIZE = 32;

export function statusId(item: string, ids: string[], now: number): string | null {
  if (UUID.test(item)) return item;
  const cut = cutThreadId(item);
  let match: string | null = null;
  for (const id of ids) {
    if (cut ? !id.startsWith(cut) : !matchesCodexStatusMarker(item, id, now)) continue;
    if (match !== null) return null;
    match = id;
  }
  return match;
}

/** A status item can be an ordinary folder or title even if it looks exactly like an ID. */
function labelsMatch(db: ReturnType<typeof openCodexStore>["db"], columns: Set<string>, ids: string[], main: string, request: StatusRead, requireName: boolean) {
  const { pane, status } = request;
  const title = pane.terminal_title?.trimEnd();
  if (requireName) {
    if (status.focus !== "single" || !UUID.test(status.main) && !cutThreadId(status.main) || !pane.foreground_cwd
      || pane.foreground_cwd !== pane.cwd || !title) return false;
    for (const item of title.split(" | ")) {
      const id = titledThread(item);
      if (id && !main.startsWith(id)) return false;
    }
  }
  const workingTitle = pane.agent_status === "working" ? title?.replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] /, "") : undefined;
  const inTitle = (value: unknown) => typeof value === "string" && value.trim() !== ""
    && (title?.startsWith(value + " | ") || workingTitle?.startsWith(value + " | "));
  const conflicts = (value: unknown) => typeof value === "string"
    && (inTitle(value) || inTitle(asCodexTitle(value)) || inTitle(asCodexTitle(value, true)));
  let matched = false;
  const items = (status.focus === "single" ? [status.main] : status.main === null ? [main, status.side] : [status.main, status.side]).map(item => cutThreadId(item) ?? item);
  const mentions = (value: unknown) => typeof value === "string" && items.some(item => value.toLowerCase().includes(item));
  if (mentions(pane.cwd) || mentions(pane.foreground_cwd)) return false;
  const labels = ["cwd", "name", "title"].filter(column => columns.has(column));
  if (labels.length === 0) return !requireName;
  for (let i = 0; i < ids.length; i += LABEL_BATCH_SIZE) {
    const batch = ids.slice(i, i + LABEL_BATCH_SIZE);
    const rows = db.query(`SELECT id, ${labels.join(", ")} FROM threads WHERE id IN (${batch.map(() => "?").join(", ")})`).all(...batch);
    for (const row of rows) {
      const label = record(row);
      if (mentions(label.cwd) || mentions(label.name)) return false;
      // A named fork keeps its opening prompt as title. A complete ID quoted inside
      // that prose cannot supply the standalone status item parsed by statusItem.
      // Keep the conservative check for partial IDs, markers and split views.
      if (mentions(label.title)) {
        if (label.id === main || status.focus !== "single" || !UUID.test(status.main) || !string(label.name).trim()) return false;
        if (string(label.title).toLowerCase().split(/[·\r\n]/).some(part =>
          part.trimStart().startsWith(main) || part.trimEnd().endsWith(main))) return false;
      }
      if (!requireName || label.cwd !== pane.foreground_cwd) continue;
      if (label.id === main) {
        if (matched || !inTitle(label.name)) return false;
        matched = true;
      } else if (conflicts(label.name) || conflicts(label.title)) return false;
    }
  }
  return !requireName || matched;
}

/** Whether a thread the store knows, or a transcript made the same day, shares this start with the thread. */
function startShared(db: ReturnType<typeof openCodexStore>["db"], start: string, id: string, path: string): boolean {
  return db.query("SELECT 1 FROM threads WHERE substr(lower(id), 1, ?) = ? AND lower(id) != ? LIMIT 1").get(start.length, start, id) !== null
    || readdirSync(dirname(path)).some(name => {
      const other = ROLLOUT_NAME.exec(name)?.[1]?.toLowerCase();
      return other !== undefined && other !== id && other.startsWith(start);
    });
}

interface Holding extends Look {
  ids: string[]; pids: number[]; main: string; side: string | null; writer: HeldThread;
  /** the threads the screen names by their start only, and that start */
  starts: Map<string, string>;
  requireName: boolean;
}

/** The thread a side chat was opened from, by the header of its own rollout; null for every other thread. */
function sideParent(home: string, side: string): string | null {
  const { db } = openCodexStore(home);
  try {
    const row = db.query<{ rollout_path: string }, [string]>("SELECT rollout_path FROM threads WHERE id = ?").get(side);
    const path = row && storeRolloutPath(row.rollout_path, home);
    const meta = path && rolloutThread(path) === side ? rolloutHeader(path) : null;
    return meta?.id === side && meta.thread_source === "tui_side_chat" ? string(meta.forked_from_id) : null;
  } finally { db.close(); }
}

/** Who holds the threads the screen names right now, or null when one of them is held by nobody, by two, or by a process that proves nothing. */
async function holding(home: string, request: string | StatusRead, now: number, displayPid: number | undefined, first?: Holding): Promise<Holding | null> {
  const held = await heldThreadIds(home, displayPid, first?.pids);
  if (!held?.size) return null;
  const ids = [...held.keys()];
  const status = typeof request === "string" ? null : request.status;
  const split = status && status.focus !== "single";
  const side = split ? statusId(status.side, ids, now) : null;
  // with the side chat alone on the screen its own rollout names the main one, which the checks below then ask as much of
  const main = typeof request === "string" ? request
    : request.status.main !== null ? statusId(request.status.main, ids, now) : side && held.has(side) ? sideParent(home, side) : null;
  if (!main || !UUID.test(main)) return null;
  if (process.platform === "win32") {
    for (const id of side ? [main, side] : [main]) {
      const holder = held.has(id) ? await windowsThreadHolder(home, id) : null;
      if (holder) held.set(id, holder);
    }
  }
  const root = held.get(main);
  if (!root || root.exec || root.unverified || split && (!side || main === side)) return null;
  const lock = held.get(side ?? main);
  if (!lock || lock.exec || lock.unverified) return null;
  const born = [root, lock].map(({ pid, windowsStart }) => windowsStart ?? processStartIdentity(pid));
  if (born[0] == null || born[1] == null) return null;
  const writers = typeof request === "string" ? null : request.writers;
  const writer = status?.focus === "side" ? lock : root;
  if (writers && writer.pid === displayPid) return null;
  const starts = new Map<string, string>();
  for (const [id, item] of status ? [[main, status.main ?? ""], [side, split ? status.side : ""]] as const : []) {
    const start = cutThreadId(item);
    if (id && start) starts.set(id, start);
  }
  const unlisted = !!writers && !writers.births.has(writer.pid);
  // any holder of its lock will do for a whole ID: the start of one needs this process, or this home's daemon
  const daemons = new Map([...starts.keys()].map(id => held.get(id)!).filter(({ pid }) => pid !== displayPid).map(holder => [holder.pid, holder]));
  if (unlisted) daemons.set(writer.pid, writer);
  if (daemons.size > 1) return null;
  const [daemon] = daemons.values();
  const listener = daemon && await daemonListener(home, daemon);
  if (listener === null) return null;
  return {
    ids, pids: [...new Set([root.pid, lock.pid])], main, side, writer, starts, requireName: !!writers?.requireName || unlisted,
    key: [status?.focus, main, holderKey(root, born[0]), side, holderKey(lock, born[1]), listener].join(":"),
  };
}

/** A side chat is a fork with its own thread ID. Its parent alone cannot identify the selected side. */
export async function loadedCodexView(home: string, request: string | StatusRead, displayPid?: number): Promise<LoadedView | null> {
  const now = Date.now();
  try {
    return await heldThrough<Holding, LoadedView>(first => holding(home, request, now, displayPid, first), held => storedView(home, request, held));
  } catch { return null; }
}

function storedView(home: string, request: string | StatusRead, { ids, main, side, writer, starts, requireName, key }: Holding): LoadedView | null {
  const status = typeof request === "string" ? null : request.status;
  const threadId = side ?? main;
  const { db, settled } = openCodexStore(home);
  try {
    if (requireName) db.exec("BEGIN");
    const columns = new Set(db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('threads')").all().map(row => row.name));
    if (typeof request !== "string" && (request.hint && request.hint !== main || !labelsMatch(db, columns, ids, main, request, requireName))) return null;
    const lookup = db.query<ThreadRow, [string]>(
      `SELECT rollout_path, ${columns.has("thread_source") ? "thread_source" : "NULL AS thread_source"} FROM threads
       WHERE id = ? AND archived = 0 AND agent_role IS NULL AND source IN ('cli','vscode') LIMIT 2`,
    );
    const resolve = (id: string) => {
      const rows = lookup.all(id);
      if (rows.length !== 1) return null;
      const row = rows[0]!;
      const path = storeRolloutPath(row.rollout_path, home);
      if (!path || rolloutThread(path) !== id) return null;
      const start = starts.get(id);
      if (start && startShared(db, start, id, path)) return null;
      const meta = rolloutHeader(path);
      if (!meta || meta.id !== id || (row.thread_source != null && row.thread_source !== (meta.thread_source ?? "user"))) return null;
      return { path, listed: row.rollout_path, meta };
    };
    const found = resolve(threadId);
    if (!found) return null;
    const { meta } = found;
    let { path, listed } = found;
    let mainPath = found.path;
    let parent: string | null = null;
    if (meta.thread_source === "tui_side_chat") {
      parent = string(meta.forked_from_id);
      if (!UUID.test(parent) || parent === threadId || record(meta.history_base).thread_id !== parent
        || !interactiveCodexRollout({ ...meta, thread_source: "user" }, basename(path))) return null;
      const origin = resolve(parent);
      if (!origin || !interactiveCodexRollout(origin.meta, basename(origin.path))
        || codexHistorySegments(path, home).at(-2)?.path !== origin.path) return null;
      if (status && (!side || main !== parent)) return null;
      mainPath = origin.path;
      if (status?.focus === "main") { ({ path, listed } = origin); parent = null; }
    } else if (side || !interactiveCodexRollout(meta, basename(path))) return null;
    settled();
    const session = typeof request === "string" ? undefined : request.pane.agent_session;
    if (session && (session.agent !== "codex" || session.selection !== undefined ||
      (session.kind === "id" ? session.value !== main : session.kind !== "path" || storeRolloutPath(session.value, home) !== mainPath))) return null;
    return { path, listed, parent, writer: writer.pid, loadedAt: writer.loadedAt, statusKey: key };
  } finally { db.close(); }
}
