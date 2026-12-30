/** Agy's append-only step ledger, reduced in physical order before shared paging. */
import { remember, rememberWeighed } from "../../platform/remember.ts";
import type { Database } from "bun:sqlite";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { closeSync, fstatSync, openSync, read as readFd, readSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ConversationPart, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { readAgyTask, type AgyTaskState } from "./agy-task-ledger.ts";
import { imageType, MAX_IMAGE_BYTES } from "../common/codex-images.ts";
import { ConversationReadPending } from "../common/conversation-shared.ts";
import { HISTORY_IDS_KEPT, LEDGER_BASE, LEDGERS_KEPT } from "../common/history-kept.ts";
import { AGY_READER, AgyReaderUnavailable, readAgyPages } from "./agy-page-reader.ts";
import { readSqliteSnapshot, type SnapshotCache } from "../../platform/sqlite-snapshot.ts";
import type { AgyPendingStep } from "../../dialogs/agy-record.ts";
import { FileBusyError, fileTask, type FileOperation } from "../../platform/file-pool.ts";
import { type Held, heldOpenPlatform, openHeldDirectory } from "../../platform/held-open.ts";
import { agyInvokedSkills } from "../../skill-invocations/agy.ts";
import { skillDocument } from "../common/skill-activity.ts";
import { trimOutput } from "../common/tool-output.ts";
import { toolSummary } from "../common/transcript-records.ts";

const MAX_ENTRIES = 100_000;
const MAX_LINE = 16 * 1024 * 1024;
const SCAN_BYTES = 32 * 1024 * 1024;
// The catalog's database and WAL grow with the session's payloads, not its step count: a long
// session passes 32 MiB during a turn (#2618). The copy repeats while a turn writes, on a file
// thread since #2706, but it still holds that thread and the disk for its duration. A session of
// two days passed 64 MiB (48 MiB database, 33 MiB WAL) and its chat went blank.
export const AGY_CATALOG_BYTES = 256 * 1024 * 1024;
const CATALOG_BYTES = AGY_CATALOG_BYTES;
const hash = (value: string): string => createHash("sha256").update(value).digest("base64url");
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export class AgyUnavailable extends Error { constructor() { super("Agy history is unavailable"); } }
interface StepModel { model: string; reasoning_effort: string | null; source: "settings" | "planner" }
interface Step { index: number; start: number; end: number; type: string; status: string; digest: string; activity?: "working" | "idle" | undefined; model?: StepModel | undefined; compact?: true | undefined }
interface Index { modelChecked?: boolean; repeatedPrompt?: boolean; replayRows: Step[] | undefined; ambiguous: boolean; origin: number; base: number; identity: string; size: number; changed: string; scanned: number; prefix: Hash; revision: string; steps: Step[]; visible: Step[]; retired: Set<number>; resume?: LeftIndex | undefined }
const indexes = new Map<string, Index>();
/**
 * What an index let go from memory leaves behind: the state no file holds (the revision, which steps were shown, which
 * a rewind retired), where its steps start (which of two equal lines a step is depends on that state), and the digest
 * of the bytes it stands for. The next index of that file takes it up once it has read the same bytes (resumeIndex),
 * and goes on as if it had never been let go.
 */
interface LeftIndex { origin: number; base: number; identity: string; scanned: number; digest: string; steps: Float64Array; visible: Float64Array; retired: number[]; revision: string }
const leftIndexes = new Map<string, LeftIndex>();

// an index let go before it has read as far as the one it takes over from still stands for that one
const leaveIndex = (index: Index): LeftIndex => index.resume ?? {
  origin: index.origin, base: index.base, identity: index.identity, scanned: index.scanned, digest: index.prefix.copy().digest("hex"),
  steps: Float64Array.from(index.steps, (step) => step.start), visible: Float64Array.from(index.visible, (step) => step.start), retired: [...index.retired], revision: index.revision,
};

function keepIndex(path: string, index: Index): void {
  leftIndexes.delete(path);
  rememberWeighed(indexes, path, index, LEDGERS_KEPT.entries, (kept) => LEDGER_BASE + kept.steps.length + (kept.replayRows?.length ?? 0),
    (other, gone) => remember(leftIndexes, other, leaveIndex(gone), HISTORY_IDS_KEPT));
}

/**
 * Takes up `index.resume` when the scan stands where it ended. The steps read so far were chosen by it, so when the
 * bytes are not the ones it stands for the index is dropped with it, and the ledger is read again without either.
 */
function resumeIndex(path: string, index: Index): void {
  const left = index.resume;
  if (left === undefined || index.scanned < left.scanned) return;
  if (index.scanned !== left.scanned || index.prefix.copy().digest("hex") !== left.digest) dropResumed(path);
  index.resume = undefined;
  const shown = new Set(left.visible);
  index.visible = index.steps.filter((step) => shown.has(step.start));
  index.retired = new Set(left.retired);
  // a step shown that a later line replaced before the index was let go: the history is another one, as agyReduce has it
  if (index.visible.length === shown.size) index.revision = left.revision;
}

function dropResumed(path: string): never {
  indexes.delete(path);
  leftIndexes.delete(path);
  throw new LedgerMoved();
}
const catalogs = new Map<string, { key: string; rows: AgyCatalogRows }>();
const MAX_CATALOGS = 32;
export function forgetAgyState(path?: string): void {
  if (path === undefined) { indexes.clear(); leftIndexes.clear(); catalogs.clear(); pendings.clear(); } else { indexes.delete(path); leftIndexes.delete(path); catalogs.delete(agyDatabasePath(path)); pendings.delete(agyDatabasePath(path)); }
}

export function agyDatabasePath(path: string): string {
  const sessionDir = dirname(dirname(dirname(path)));
  return join(dirname(dirname(sessionDir)), "conversations", `${basename(sessionDir)}.db`);
}

/** `read` on Antigravity's conversation database (sqlite-snapshot.ts), whose every refusal is AgyUnavailable. */
function readAgyDatabase<T>(dbPath: string, read: (db: Database) => T, cache: SnapshotCache<T> | null, beforeOpen?: () => void, copy?: "always"): T {
  // While a background command runs, Agy rewrites its step several times a second, and a copy that met a write is
  // refused. A copy takes far less than the gap between writes, so the next one usually lands in a gap: a copy refused
  // while the same files were written in place is taken again, a few times (on a file thread, file-tasks.ts, so nothing
  // waits on it). A refusal of files that did not change (too large, not a database) or were replaced by others
  // (another inode, one gone or new) stands at once.
  const stamp = (): { files: string; content: string } => {
    const stats = [dbPath, `${dbPath}-wal`].map((file) => statSync(file, { throwIfNoEntry: false }));
    return {
      files: stats.map((stat) => stat === undefined ? "-" : `${stat.dev}:${stat.ino}`).join("|"),
      content: stats.map((stat) => stat === undefined ? "-" : `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`).join("|"),
    };
  };
  for (let tries = 1; ; tries++) {
    let before: { files: string; content: string };
    try { before = stamp(); } catch { throw new AgyUnavailable(); }
    try {
      if (AGY_READER) {
        try { return readAgyPages(AGY_READER, dbPath, cache, beforeOpen, copy === "always" ? "pending" : "catalog"); }
        catch (error) { if (!(error instanceof AgyReaderUnavailable)) throw error; }
      }
      return readSqliteSnapshot(dbPath, read, cache, CATALOG_BYTES, beforeOpen, copy);
    }
    catch {
      let rewritten = false;
      try { const after = stamp(); rewritten = after.files === before.files && after.content !== before.content; } catch {}
      if (!rewritten || tries >= AGY_SNAPSHOT_TRIES) throw new AgyUnavailable();
    }
  }
}
const AGY_SNAPSHOT_TRIES = 4;

/**
 * A reply stopped by the person (Esc, Ctrl+C or Stop) stays only in the database, with this status and no ledger line
 * (observed on Agy 1.5.19, stopped while writing a reply and while running a command): its turn is over.
 */
const STOPPED_STATUS = 6;

/**
 * The step Agy (1.5.24) writes when its agent fails, as on a model request answered 404 or 503 ("Agent execution
 * terminated due to error."): `step_type` 17, kept only in the database, as a stopped reply is. Its turn is over.
 */
const ERROR_STEP_TYPE = 17;
function agyErrorStep(db: Database, idx: number): boolean {
  if (db.query("SELECT 1 FROM pragma_table_info('steps') WHERE name = 'step_type'").get() === null) return false;
  return db.query<{ step_type: number }, [number]>("SELECT step_type FROM steps WHERE idx = ?").get(idx)?.step_type === ERROR_STEP_TYPE;
}

/** The database's step indices, and the last step when it is a stopped one or its agent's failure. */
export interface AgyCatalogRows { indices: number[]; stopped: number | null }

export function agyCatalog(path: string, beforeOpen?: () => void): Set<number> {
  return new Set(agyCatalogRows(path, beforeOpen).indices);
}

export function agyCatalogRows(path: string, beforeOpen?: () => void): AgyCatalogRows {
  const dbPath = agyDatabasePath(path);
  const cache: SnapshotCache<AgyCatalogRows> = {
    get: (key) => { const cached = catalogs.get(dbPath); return cached?.key === key ? cached.rows : undefined; },
    set: (key, rows) => {
      remember(catalogs, dbPath, { key, rows }, MAX_CATALOGS);
    },
  };
  return readAgyDatabase(dbPath, (db) => {
    const rows = db.query<{ idx: number; status: number }, []>(`SELECT idx, status FROM steps ORDER BY idx LIMIT ${MAX_ENTRIES + 1}`).all();
    if (rows.length > MAX_ENTRIES || rows.some((row) => !Number.isSafeInteger(row.idx) || row.idx < 0)) throw new AgyUnavailable();
    const last = rows.at(-1);
    return { indices: rows.map((row) => row.idx), stopped: last !== undefined && (last.status === STOPPED_STATUS || agyErrorStep(db, last.idx)) ? last.idx : null };
  }, cache, beforeOpen);
}

const pendings = new Map<string, { key: string; steps: AgyPendingStep[] }>();

/**
 * The tool calls that wait on the user (dialogs/agy-record.ts), as the conversation database holds them now; a step
 * with no payload stays among them, empty, as one whose command is not known. Asked on every look at a card, so a copy
 * of files unchanged (and settled) since the last is not made again.
 */
export function agyPendingSteps(path: string): AgyPendingStep[] {
  const dbPath = agyDatabasePath(path);
  const cache: SnapshotCache<AgyPendingStep[]> = {
    get: (key) => { const cached = pendings.get(dbPath); return cached?.key === key ? cached.steps : undefined; },
    set: (key, steps) => {
      remember(pendings, dbPath, { key, steps }, MAX_CATALOGS);
    },
  };
  return readAgyDatabase(dbPath, (db) =>
    db.query<{ idx: number; payload: Uint8Array | null }, []>("SELECT idx, step_payload AS payload FROM steps WHERE step_type = 132 AND status = 9 LIMIT 8").all()
      .map(({ idx, payload }) => ({ idx, payload: payload instanceof Uint8Array ? payload : new Uint8Array() })), cache, undefined, "always");
}

export type AgyPendingOperation = FileOperation<"agy-pending", { readonly path: string }, AgyPendingStep[]>;

/** `agyPendingSteps` on a file thread, as `agyCatalogOffThread`: it copies the same database. */
export async function agyPendingStepsOffThread(path: string): Promise<AgyPendingStep[]> {
  try { return await fileTask({ op: "agy-pending", path }); }
  catch (error) { throw error instanceof FileBusyError ? error : new AgyUnavailable(); }
}

function entry(line: string): Record<string, unknown> {
  let value: Record<string, unknown>;
  try { value = record(JSON.parse(line)); } catch { throw new AgyUnavailable(); }
  if (!Number.isSafeInteger(value.step_index) || (value.step_index as number) < 0 || typeof value.type !== "string") throw new AgyUnavailable();
  return value;
}

export type AgyCatalogOperation = FileOperation<"agy-catalog", { readonly path: string }, AgyCatalogRows>;

/**
 * `agyCatalog` on a file thread (`file-pool.ts`): copying and opening a long session's catalog takes
 * up to a second, which on the server's thread stalls every request and terminal (#2706).
 */
export async function agyCatalogOffThread(path: string): Promise<{ indices: Set<number>; stopped: number | null }> {
  let rows: AgyCatalogRows;
  try { rows = await fileTask({ op: "agy-catalog", path }); }
  catch (error) { throw error instanceof FileBusyError ? error : new AgyUnavailable(); }
  return { indices: new Set(rows.indices), stopped: rows.stopped };
}

export interface AgyProjection { base: number; segments: { start: number; end: number }[]; promptStarts: number[]; revision: string; indices: number[]; activity: "working" | "idle"; model: string | null; reasoning_effort: string | null }
const SETTINGS_OPEN = "<USER_SETTINGS_CHANGE>";
const SETTINGS_CLOSE = "</USER_SETTINGS_CHANGE>";
// display names hold dots (`Gemini 3.8 Flash (High)`): the value ends at the sentence's period
const AGY_SETTINGS_MODEL = /^The user changed setting `Model Selection` from [^\n]+? to ([^\n]+?)\.(?: |$)/mu;
const AGY_PAREN_EFFORT = /^(.*\S)\s+\((none|minimal|extra-low|low|medium|high|xhigh|max)\)$/iu;
const AGY_ID_EFFORT = /^(.+?)-(extra-low|minimal|low|medium|high|xhigh|max)$/u;
const normalizeModelKey = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Agy appends its settings block last, after every skill body and mentioned item it expands: a block inside one of those is text. */
function agySettingsBlock(metadata: string): string | null {
  const trimmed = metadata.trimEnd();
  if (!trimmed.endsWith(SETTINGS_CLOSE)) return null;
  const open = trimmed.lastIndexOf(SETTINGS_OPEN);
  return open < 0 ? null : trimmed.slice(open + SETTINGS_OPEN.length, -SETTINGS_CLOSE.length);
}

function stepModel(value: Record<string, unknown>): StepModel | undefined {
  if (value.status !== "DONE") return undefined;
  if (value.type === "USER_INPUT" && typeof value.content === "string") {
    const envelope = agyEnvelope(value.content);
    const block = envelope === null ? null : agySettingsBlock(envelope.metadata);
    const chosen = (block === null ? null : AGY_SETTINGS_MODEL.exec(block))?.[1]?.trim() ?? "";
    if (!chosen || chosen === "None") return undefined;
    const paren = AGY_PAREN_EFFORT.exec(chosen);
    return paren
      ? { model: paren[1]!.trim(), reasoning_effort: paren[2]!.toLowerCase(), source: "settings" }
      : { model: chosen, reasoning_effort: null, source: "settings" };
  }
  if (value.type === "PLANNER_RESPONSE" && typeof value.model === "string") {
    const raw = value.model.trim();
    if (!raw) return undefined;
    const suffixed = AGY_ID_EFFORT.exec(raw);
    return suffixed
      ? { model: suffixed[1]!, reasoning_effort: suffixed[2]!.toLowerCase(), source: "planner" }
      : { model: raw, reasoning_effort: null, source: "planner" };
  }
  return undefined;
}

const readLedger = promisify(readFd);

// AGY pages are indexed from the newest complete lines. Leave a line of overlap at a block
// boundary, including when one tool result is itself larger than the requested window.
const INITIAL_BYTES = 512 * 1024;
function lineBoundary(fd: number, end: number, bytes: number): number {
  const start = end - bytes;
  if (start <= 0) return 0;
  const buf = Buffer.alloc(64 * 1024);
  for (let at = start; at > 0;) {
    const n = Math.min(buf.length, at);
    at -= n;
    if (readSync(fd, buf, 0, n, at) !== n) throw new ConversationReadPending();
    const newline = buf.subarray(0, n).lastIndexOf(10);
    if (newline >= 0) return at + newline + 1;
    if (start - at > MAX_LINE) throw new AgyUnavailable();
  }
  return 0;
}

export interface AgyPageRequest { prompts: number; before?: string | undefined }

/** A ledger that is not the one agyScanOnce went by (it changed during the prefix's check, or since the index let go before): it is read again. */
class LedgerMoved extends Error {}
const AGY_SCAN_TRIES = 4;

/**
 * agyScanOnce, taken again when the ledger changed while the prefix it had read was checked: while a turn runs Agy
 * appends a step several times a second, and the next check usually lands in a gap. Each try reads the file afresh;
 * one that sees the prefix rewritten starts the index over. Still changing after AGY_SCAN_TRIES: a read pending.
 */
async function agyScan(path: string, fd: number): Promise<Index> {
  for (let tries = 1; ; tries++) {
    try { return await agyScanOnce(path, fd); }
    catch (error) {
      if (!(error instanceof LedgerMoved)) throw error;
      if (tries >= AGY_SCAN_TRIES) throw new ConversationReadPending();
    }
  }
}

function findStep(steps: readonly Step[], index: number): Step | undefined {
  let low = 0, high = steps.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const current = steps[mid]!.index;
    if (current === index) return steps[mid];
    if (current < index) low = mid + 1;
    else high = mid - 1;
  }
  return undefined;
}

async function agyScanOnce(path: string, fd: number): Promise<Index> {
  const stat = fstatSync(fd);
  const identity = `${stat.dev}:${stat.ino}`;
  const changed = `${stat.mtimeMs}:${stat.ctimeMs}`;
  let index = indexes.get(path);
  let rewritten = false;
  if (index?.identity === identity && index.scanned > 0 && stat.size > index.size) {
    // A rewrite can preserve the old tail but move earlier rows. Verify every consumed byte
    // through the held descriptor, in chunks off the server thread's synchronous I/O path.
    const prefix = createHash("sha256");
    const bytes = Buffer.alloc(256 * 1024);
    for (let at = index.origin; at < index.scanned;) {
      const length = Math.min(bytes.length, index.scanned - at);
      const { bytesRead } = await readLedger(fd, bytes, 0, length, at);
      if (bytesRead === 0) throw new ConversationReadPending();
      prefix.update(bytes.subarray(0, bytesRead));
      at += bytesRead;
    }
    const verified = fstatSync(fd);
    // any write during the check (an append, or the prefix rewritten, grown or not) leaves its hash unproven
    if (verified.size !== stat.size || verified.mtimeMs !== stat.mtimeMs || verified.ctimeMs !== stat.ctimeMs) throw new LedgerMoved();
    if (prefix.digest("hex") !== index.prefix.copy().digest("hex")) rewritten = true;
  }
  if (!index || rewritten || index.identity !== identity || stat.size < index.size || (stat.size === index.size && changed !== index.changed)) {
    const left = rewritten ? undefined : index === undefined ? leftIndexes.get(path) : leaveIndex(index);
    const resume = left?.identity === identity && left.scanned <= stat.size ? left : undefined;
    const origin = resume?.origin ?? (AGY_READER ? lineBoundary(fd, stat.size, INITIAL_BYTES) : 0);
    index = { replayRows: origin > 0 ? [] : undefined, ambiguous: false, origin, base: resume?.base ?? origin, identity, size: stat.size, changed, scanned: origin, prefix: createHash("sha256"), revision: randomUUID(), steps: [], visible: [], retired: new Set() };
    index.resume = resume;
    resumeIndex(path, index);
  }
  index.size = stat.size; index.changed = changed;
  keepIndex(path, index);
  await scanLines(path, fd, index, stat.size);
  return index;
}

// Retain compact rows in file order, not their contents. An old timer can repeat a step
// before the current window. Never mistake that for a rewind and discard the intervening turns.
function foldStep(index: Index, step: Step): void {
  // A full scan has nothing to extend backward. If a partial scan fills its replay
  // cache, keep the logical steps and re-read the suffix only if it is needed later.
  if (index.replayRows) {
    if (index.replayRows.length === MAX_ENTRIES) index.replayRows = undefined;
    else index.replayRows.push(step);
  }
  if (step.index <= (index.steps.at(-1)?.index ?? -1)) {
    const held = findStep(index.steps, step.index);
    if (held && held.digest === step.digest && !index.retired.has(held.start)
      && index.resume?.steps.includes(step.start) !== true) {
      if (index.origin > 0 && step.type === "USER_INPUT") index.repeatedPrompt = true;
      return;
    }
    if (index.origin > 0 && step.index < index.steps[0]!.index) {
      index.ambiguous = true;
      return;
    }
    while (index.steps.length && index.steps.at(-1)!.index >= step.index) index.steps.pop();
  }
  if (index.steps.length >= MAX_ENTRIES) throw new AgyUnavailable();
  // A bare /compact ends at its checkpoint. Re-evaluate the preceding prompt when
  // the same checkpoint is folded again after an earlier window is loaded.
  if (step.type === "CHECKPOINT" && step.status === "DONE" && index.steps.at(-1)?.compact) {
    step = { ...step, activity: "idle" };
  }
  index.steps.push(step);
}

async function scanLines(path: string, fd: number, index: Index, size: number, replayHash?: Hash): Promise<void> {
  let position = index.scanned;
  let carry: Buffer[] = [];
  let carried = 0;
  const end = replayHash ? size : Math.min(size, position + SCAN_BYTES);
  while (position < end) {
    const chunk = Buffer.alloc(Math.min(64 * 1024, end - position));
    const read = replayHash
      ? (await readLedger(fd, chunk, 0, chunk.length, position)).bytesRead
      : readSync(fd, chunk, 0, chunk.length, position);
    if (!read) throw new AgyUnavailable();
    const bytes = chunk.subarray(0, read);
    replayHash?.update(bytes);
    let start = 0;
    for (let newline = bytes.indexOf(10); newline !== -1; newline = bytes.indexOf(10, start)) {
      if (carried + newline - start > MAX_LINE) throw new AgyUnavailable();
      const chunkLine = bytes.subarray(start, newline + 1);
      const rawLine = carried ? Buffer.concat([...carry, chunkLine]) : chunkLine;
      const line = rawLine.toString("utf8", 0, rawLine.length - 1);
      const lineStart = position + start - carried;
      const lineEnd = position + newline + 1;
      carry = []; carried = 0;
      const value = entry(line);
      const number = value.step_index as number;
      const digest = hash(line);
      // DONE completes an exported step, not the turn. In the native 1.3.3 trace,
      // a planner response with tools continues work; its tool-free answer ends it.
      // Reasoning is exported after the planner finishes, so it cannot prove Thinking.
      // A tool the person denied fails its step with Agy's own words, and Agy 1.5.19 ends the turn there.
      const compact = value.type === "USER_INPUT" && typeof value.content === "string" && agyEnvelope(value.content)?.request.trim() === "/compact" ? true : undefined;
      const activity = value.status === "ERROR" ? (typeof value.error === "string" && value.error.includes(": user denied permission ") ? "idle" : undefined)
        : value.status !== "DONE" ? undefined
        : value.type === "USER_INPUT" ? "working"
        : value.type === "PLANNER_RESPONSE"
          ? (Array.isArray(value.tool_calls) && value.tool_calls.length > 0) || typeof value.content !== "string" || !value.content.trim() ? "working" : "idle"
          : undefined;
      foldStep(index, { index: number, start: lineStart, end: lineEnd, type: value.type as string, status: String(value.status ?? ""), digest, activity, model: stepModel(value), compact });
      index.prefix.update(rawLine);
      index.scanned = lineEnd;
      resumeIndex(path, index);
      start = newline + 1;
    }
    if (start < bytes.length) { carry.push(bytes.subarray(start)); carried += bytes.length - start; }
    if (carried > MAX_LINE) throw new AgyUnavailable();
    position += read;
  }
  if (position < size) throw new AgyUnavailable();
  // read to its end without coming to where the index let go had ended: not that ledger any more
  if (index.resume !== undefined) dropResumed(path);
}

/** The scanned steps the catalog keeps, read after the scan as Agy writes the ledger first. */
function agyReduce(index: Index, { indices: catalog, stopped }: { indices: Set<number>; stopped: number | null }, olderThan?: number): AgyProjection {
  // Native idle rewind updates the DB before any replacement ledger lines arrive.
  // DB-only steps are normal; equality or a strict prefix would reject healthy logs.
  const physicalStarts = new Set(index.steps.map((step) => step.start));
  for (const start of index.retired) if (!physicalStarts.has(start)) index.retired.delete(start);
  for (const step of index.visible) if (!catalog.has(step.index) && physicalStarts.has(step.start)) index.retired.add(step.start);
  const retained = index.steps.filter((step) => catalog.has(step.index) && !index.retired.has(step.start));
  const visible = retained.at(-1)?.status !== "DONE" ? retained.slice(0, -1) : retained;
  // Leave every published cursor at the same logical offset when inserting an older block.
  let added = 0;
  if (olderThan !== undefined) {
    for (const step of visible) {
      if (step.start >= olderThan) break;
      index.base -= step.end - step.start;
      added++;
    }
  }
  if (index.base < 0 || index.visible.some((step, at) => visible[at + added]?.start !== step.start
    || visible[at + added]?.end !== step.end || visible[at + added]?.digest !== step.digest)) {
    index.revision = randomUUID();
    index.modelChecked = false;
    index.base = index.origin;
  }
  index.visible = visible;
  const segments: AgyProjection["segments"] = [];
  const promptStarts: number[] = [], indices: number[] = [];
  let length = 0;
  let activity: AgyProjection["activity"] = "idle";
  let model: string | null = null;
  let reasoning_effort: string | null = null;
  let display: { key: string; model: string; reasoning_effort: string | null } | null = null;
  for (const step of visible) {
    if (step.activity !== undefined) activity = step.activity;
    if (step.model !== undefined) {
      if (step.model.source === "settings") {
        model = step.model.model;
        reasoning_effort = step.model.reasoning_effort;
        display = { key: normalizeModelKey(step.model.model), model: step.model.model, reasoning_effort: step.model.reasoning_effort };
      } else if (display !== null && display.key === normalizeModelKey(step.model.model)) {
        model = display.model;
        reasoning_effort = step.model.reasoning_effort ?? display.reasoning_effort;
      } else {
        model = step.model.model;
        reasoning_effort = step.model.reasoning_effort;
      }
    }
    indices.push(step.index);
    if (step.type === "USER_INPUT" && step.status === "DONE") promptStarts.push(length);
    const previous = segments.at(-1);
    if (previous?.end === step.start) previous.end = step.end;
    else segments.push({ start: step.start, end: step.end });
    length += step.end - step.start;
  }
  // a failed last step is finished, not unfinished: it stays unrendered, yet the end of the turn it tells stands
  const last = retained.at(-1);
  if (last !== visible.at(-1) && last?.activity !== undefined) activity = last.activity;
  // the database's last step is a stopped reply, never exported: its turn is over. A cancelled background command has
  // the same status but a ledger line (`RUNNING`), and Agy carries on past it. A line a rewind dropped is no such line.
  if (stopped !== null && !retained.some((step) => step.index === stopped)) activity = "idle";
  return { base: index.base, segments, promptStarts, revision: index.revision, indices, activity, model, reasoning_effort };
}

// A cursor is local to a revision. Do not allow an invalid request to force an unbounded scan.
function needsOlder(projection: AgyProjection, request: AgyPageRequest): boolean {
  let end = Infinity;
  if (request.before !== undefined) {
    const split = request.before.lastIndexOf(":");
    if (split <= 0 || !request.before.slice(0, split).includes("-agy-" + projection.revision)) return false;
    end = Number(request.before.slice(split + 1)) - projection.base;
    if (!Number.isSafeInteger(end) || end < 0) return false;
  }
  return projection.promptStarts.filter(start => start < end).length <= request.prompts;
}

// A suffix of repeated prompts can look like a whole page, even when later turns
// precede that suffix. A catalog can also have DB-only steps, so expand only on
// evidence of repeats, within the same paging budget.
function mayHideTurns(index: Index, catalog: Set<number>): boolean {
  if (!index.repeatedPrompt) return false;
  const last = index.steps.at(-1)?.index ?? -1;
  for (const n of catalog) if (n > last) return true;
  return false;
}

// Settings can be much older than the page, and planners need not name a model.
// Look for a marker in at most 8 MiB before the window. Only a normal replay,
// including catalog filtering, rewinds and envelope parsing, can supply a model.
async function modelBoundary(fd: number, index: Index, projection: AgyProjection): Promise<number | undefined> {
  const bytes = Buffer.alloc(Math.min(index.origin, 8 * 1024 * 1024));
  const start = index.origin - bytes.length;
  if ((await readLedger(fd, bytes, 0, bytes.length, start)).bytesRead !== bytes.length) throw new ConversationReadPending();
  let marker = bytes.indexOf("USER_SETTINGS_CHANGE");
  if (marker < 0 && projection.model === null) marker = bytes.lastIndexOf('"model"');
  if (marker >= 0) return lineBoundary(fd, start + marker, 0);
}

async function extendHistory(path: string, fd: number, index: Index, budget: number, catalog: Awaited<ReturnType<typeof agyCatalogOffThread>>, from?: number) {
  const origin = from ?? lineBoundary(fd, index.origin, Math.min(8 * 1024 * 1024, Math.max(INITIAL_BYTES, index.size - index.origin)));
  if (index.origin - origin > budget) throw new AgyUnavailable();
  const expanded: Index = { ...index, origin, repeatedPrompt: false, modelChecked: false, replayRows: origin > 0 ? [] : undefined, ambiguous: false, steps: [], retired: new Set(index.retired),
    scanned: origin, prefix: createHash("sha256") };
  // Read the earlier lines, then fold the existing suffix in physical order. This is important
  // for timer repeats and rewinds whose original step is in the block we just uncovered.
  await scanLines(path, fd, expanded, index.origin);
  const check = createHash("sha256");
  if (index.replayRows === undefined) {
    await scanLines(path, fd, expanded, index.scanned, check);
  } else {
    const buf = Buffer.alloc(256 * 1024);
    for (let at = index.origin; at < index.scanned;) {
      const n = Math.min(buf.length, index.scanned - at);
      const got = await readLedger(fd, buf, 0, n, at);
      if (got.bytesRead !== n) throw new ConversationReadPending();
      check.update(buf.subarray(0, n));
      expanded.prefix.update(buf.subarray(0, n));
      at += n;
    }
  }
  const pinned = fstatSync(fd);
  if (pinned.size !== index.size || pinned.mtimeMs + ":" + pinned.ctimeMs !== index.changed
    || check.digest("hex") !== index.prefix.copy().digest("hex")) throw new ConversationReadPending();
  if (index.replayRows) for (const step of index.replayRows) foldStep(expanded, step);
  expanded.scanned = index.scanned;
  const projection = agyReduce(expanded, catalog, index.origin);
  return { index: expanded, projection };
}

const historyReads = new Map<string, Promise<unknown>>();

/**
 * With `authorized`, only that file at its originally canonical path is read. A replacement
 * file or a link is pending, for the next read to authorize afresh.
 */
export function withAgyHistory<T>(path: string, read: (projection: AgyProjection, fd: number) => T, authorized?: { dev: number; ino: number }, request?: AgyPageRequest): Promise<T> {
  const run = (historyReads.get(path) ?? Promise.resolve()).then(() => agyHistoryRead(path, read, authorized, request), () => agyHistoryRead(path, read, authorized, request));
  const settled = run.then(() => {}, () => {});
  historyReads.set(path, settled);
  void settled.then(() => { if (historyReads.get(path) === settled) historyReads.delete(path); });
  return run;
}

async function agyHistoryRead<T>(path: string, read: (projection: AgyProjection, fd: number) => T, authorized?: { dev: number; ino: number }, request?: AgyPageRequest): Promise<T> {
  const fd = openSync(path, "r");
  try {
    const before = fstatSync(fd);
    if (authorized !== undefined && (before.dev !== authorized.dev || before.ino !== authorized.ino)) throw new ConversationReadPending();
    if (realpathSync(path) !== path) throw authorized !== undefined ? new ConversationReadPending() : new AgyUnavailable();
    let index = await agyScan(path, fd);
    const catalog = await agyCatalogOffThread(path);
    // written again: the scan made it heavier, and another conversation's read may have let it go meanwhile
    keepIndex(path, index);
    let projection = agyReduce(index, catalog);
    // Never expand a tool read or an image lookup just because it has no page size.
    // Keep widening work per request bounded even for a session with no prompts.
    let budget = SCAN_BYTES;
    while (index.origin > 0 && (index.ambiguous || (request && (mayHideTurns(index, catalog.indices) || needsOlder(projection, request))))) {
      if (budget <= 0) throw new AgyUnavailable();
      const previous = index.origin;
      ({ index, projection } = await extendHistory(path, fd, index, budget, catalog));
      budget -= previous - index.origin;
      keepIndex(path, index);
    }
    if (request && index.origin > 0 && !index.modelChecked && !index.visible.some(step => step.model?.source === "settings")) {
      try {
        const from = await modelBoundary(fd, index, projection);
        if (from !== undefined && index.origin - from <= budget) {
          const older = await extendHistory(path, fd, index, budget, catalog, from);
          // Optional metadata must not change a known page into an ambiguous one.
          if (older.projection.model !== null && !older.index.ambiguous && !mayHideTurns(older.index, catalog.indices)) {
            ({ index, projection } = older);
            keepIndex(path, index);
          }
        }
        index.modelChecked = true;
      } catch (error) {
        // Unreadable old lines must not prevent opening an otherwise complete page.
        if (!(error instanceof AgyUnavailable)) throw error;
      }
    }
    const result = read(projection, fd);
    const current = await agyCatalogOffThread(path);
    if (realpathSync(path) !== path) throw authorized !== undefined ? new ConversationReadPending() : new AgyUnavailable();
    const after = statSync(path), pinned = fstatSync(fd);
    if (before.dev !== after.dev || before.ino !== after.ino || pinned.size < before.size
      || (pinned.size === before.size && (pinned.mtimeMs !== before.mtimeMs || pinned.ctimeMs !== before.ctimeMs))
      || projection.indices.some((index) => !current.indices.has(index))
      // a stop is taken for ledger-less against the scan: a ledger that grew meanwhile may hold its line
      || current.stopped !== catalog.stopped || (catalog.stopped !== null && pinned.size !== before.size)) throw new AgyUnavailable();
    return result;
  } finally { closeSync(fd); }
}

/** A USER_INPUT step's request and the metadata Agy appends after it, or null when it is not that envelope. */
function agyEnvelope(text: string): { request: string; metadata: string } | null {
  if (!text.startsWith("<USER_REQUEST>")) return null;
  const end = text.lastIndexOf("</USER_REQUEST>");
  if (end < 0) return null;
  const metadata = text.slice(end + "</USER_REQUEST>".length);
  if (!/^\s*<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/.test(metadata)) return null;
  return { request: text.slice("<USER_REQUEST>".length, end).replace(/^\n|\n$/g, ""), metadata };
}

/** A USER_INPUT step's prompt, without the request wrapper Agy adds around it. */
export function agyUserText(text: string): string {
  return agyEnvelope(text)?.request ?? text;
}
const AGY_RASTER_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const AGY_MEDIA_REF = /^agy-media:(\d+):(\d+):([A-Za-z0-9_-]{16})$/;

function agyMediaImages(value: Record<string, unknown>, line: string, stepIndex: number): { media_type: string; ref: string }[] {
  if (!Array.isArray(value.media) || value.media.length === 0) return [];
  const digest = hash(line).slice(0, 16);
  const images: { media_type: string; ref: string }[] = [];
  for (let idx = 0; idx < value.media.length; idx++) {
    const item = record(value.media[idx]);
    const mime = typeof item.mime_type === "string" ? item.mime_type.toLowerCase() : "";
    const uri = typeof item.uri === "string" ? item.uri : "";
    if (!AGY_RASTER_MIME.has(mime) || !uri.startsWith("file://")) continue;
    images.push({ media_type: mime, ref: `agy-media:${stepIndex}:${idx}:${digest}` });
  }
  return images;
}

function outputRef(path: string, step: Step): string {
  const index = indexes.get(path)!;
  return `agy:${hash(JSON.stringify([path, index.identity, index.revision, step.start, step.digest]))}`;
}
export function parseAgyTranscript(text: string, path?: string): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  const steps = path ? new Map(indexes.get(path)?.visible.map((step) => [step.index, step])) : undefined;
  let idle = false;
  let woken = false;
  const tasks: AgyTaskState = { tasks: new Map() };
  type ToolPart = Extract<ConversationPart, { kind: "tool" }>;
  let pendingBatch: { plannerIndex: number; calls: ToolPart[]; generics: { stepIndex: number; content: string; images: { media_type: string; ref: string }[]; line: string; ts: string | null; step: Step | undefined }[] } | null = null;
  // a tool-free answer is final only while Agy has done nothing after it: a later step, an empty one, or a wake not yet answered.
  // A marked answer is pushed alone and every later append unmarks it first, so only a turn's last part can carry the mark.
  const unmark = (turn: ConversationTurn | undefined): void => {
    const last = turn?.role === "assistant" ? turn.parts.at(-1) : undefined;
    if (last?.kind === "text" && last.phase === "final_answer") delete last.phase;
  };
  const appendAssistant = (parts: ConversationPart[], ts: string | null, fromPlanner: boolean): void => {
    if (!parts.length) return;
    const previous = turns.at(-1);
    const opens = woken && fromPlanner;
    if (previous?.role === "assistant" && !opens) {
      unmark(previous);
      previous.parts.push(...parts);
      if (!woken && (!idle || fromPlanner)) previous.end_ts = ts ?? undefined;
    } else {
      turns.push({ role: "assistant", ts, end_ts: ts ?? undefined, parts });
      woken = false;
    }
  };
  const flushBatch = (): void => {
    if (pendingBatch === null) return;
    const { plannerIndex, calls, generics } = pendingBatch;
    pendingBatch = null;
    if (generics.length === 0) return;
    // Agy allocates sequential step indices to tool results in dispatch order right after the
    // planner step. Pair them only when the count and indices match 1-to-1; otherwise keep each
    // result independent rather than guessing.
    if (generics.length === calls.length && generics.every((entry, idx) => entry.stepIndex === plannerIndex + 1 + idx)) {
      for (let idx = 0; idx < calls.length; idx++) {
        const result = generics[idx]!;
        if (result.images.length > 0) calls[idx]!.images = result.images;
        if (!result.content && result.images.length === 0) continue;
        if (result.content) trimOutput(calls[idx]!, result.content, path && result.step ? outputRef(path, result.step) : `agy:${hash(result.line)}`);
        const previous = turns.at(-1);
        if (previous?.role === "assistant" && !woken && !idle) previous.end_ts = result.ts ?? undefined;
      }
      return;
    }
    for (const result of generics) {
      if (!result.content && result.images.length === 0) continue;
      const part: ToolPart = { kind: "tool", name: "Tool output", summary: `Step ${result.stepIndex}`, input: "", output: "", ...(result.images.length > 0 ? { images: result.images } : {}) };
      if (result.content) trimOutput(part, result.content, path && result.step ? outputRef(path, result.step) : `agy:${hash(result.line)}`);
      appendAssistant([part], result.ts, false);
    }
  };
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const value = entry(line);
    const content = typeof value.content === "string" ? value.content : "";
    const ts = typeof value.created_at === "string" ? value.created_at : null;
    const card = readAgyTask(tasks, value);
    if (value.status !== "DONE") continue;
    if (value.type === "GENERIC" && pendingBatch !== null) {
      pendingBatch.generics.push({ stepIndex: value.step_index as number, content, images: agyMediaImages(value, line, value.step_index as number), line, ts, step: steps?.get(value.step_index as number) });
      continue;
    }
    flushBatch();
    if (value.type === "USER_INPUT") {
      const envelope = agyEnvelope(content);
      const skills = envelope === null ? [] : agyInvokedSkills(envelope.request, envelope.metadata).map((skill) => ({ kind: "skill" as const, skill }));
      turns.push({ role: "user", ts, parts: [{ kind: "text", text: envelope?.request ?? content }, ...skills] });
      idle = false;
      woken = false;
      continue;
    }
    if (value.type === "SYSTEM_MESSAGE") {
      if (card !== null) {
        const prev = turns.at(-1);
        const existing = prev?.role === "user" && prev.parts.length === 1 && prev.parts[0]?.kind === "task_result" ? prev.parts[0] : null;
        if (existing !== null) existing.tasks.push(card);
        else turns.push({ role: "user", ts, parts: [{ kind: "task_result", tasks: [card] }] });
      }
      // A background task, timer or subagent notification after a tool-free answer resumes the planner in a new turn.
      if (idle) { woken = true; idle = false; }
      continue;
    }
    if (value.type !== "PLANNER_RESPONSE" && value.type !== "GENERIC") continue;
    const parts: ConversationPart[] = [];
    const callParts: ToolPart[] = [];
    let malformedCall = false;
    const completed = value.type === "PLANNER_RESPONSE"
      && (!Array.isArray(value.tool_calls) || value.tool_calls.length === 0) && content.trim().length > 0;
    if (value.type === "GENERIC") {
      const images = agyMediaImages(value, line, value.step_index as number);
      if (!content && images.length === 0) continue;
      // Native exports provide no call ID. Keep this result independent of planner calls.
      const part: ToolPart = { kind: "tool", name: "Tool output", summary: `Step ${value.step_index}`, input: "", output: "", ...(images.length > 0 ? { images } : {}) };
      const step = steps?.get(value.step_index as number);
      if (content) trimOutput(part, content, path && step ? outputRef(path, step) : `agy:${hash(line)}`);
      parts.push(part);
    } else {
      // the answer's own time dates the finish, so one without it proves none
      if (content) parts.push({ kind: "text", text: content, ...(completed && ts !== null ? { phase: "final_answer" as const } : {}) });
      for (const call of Array.isArray(value.tool_calls) ? value.tool_calls : []) {
        const tool = record(call), input = record(tool.args);
        if (typeof tool.name !== "string") { malformedCall = true; continue; }
        const mapped = { ...input, command: input.CommandLine, file_path: input.Path ?? input.AbsolutePath ?? input.TargetFile };
        const part: ToolPart = { kind: "tool", name: tool.name, summary: toolSummary(tool.name, mapped), input: JSON.stringify(input), output: "" };
        // the ledger ties no output step to its call, so a read stays requested
        const skill = tool.name === "read_file" ? skillDocument(input.Path) : null;
        if (skill) part.skill = { ...skill, status: "requested" };
        parts.push(part);
        callParts.push(part);
      }
    }
    if (!parts.length) {
      if (value.type === "PLANNER_RESPONSE" && !woken) unmark(turns.at(-1));
      continue;
    }
    if (value.type === "PLANNER_RESPONSE") {
      idle = completed;
      if (callParts.length > 0 && !malformedCall) {
        pendingBatch = { plannerIndex: value.step_index as number, calls: callParts, generics: [] };
      }
    }
    appendAssistant(parts, ts, value.type === "PLANNER_RESPONSE");
  }
  flushBatch();
  if (woken) unmark(turns.at(-1));
  return turns;
}

export async function agyToolOutput(path: string, ref: string): Promise<string | null> {
  if (!/^agy:[A-Za-z0-9_-]{43}$/.test(ref)) return null;
  try {
    return await withAgyHistory(path, (projection, fd) => {
      const visible = new Set(projection.indices);
      for (const step of indexes.get(path)?.visible ?? []) {
        if (step.type !== "GENERIC" || !visible.has(step.index) || outputRef(path, step) !== ref) continue;
        const bytes = Buffer.alloc(step.end - step.start);
        if (readSync(fd, bytes, 0, bytes.length, step.start) !== bytes.length) return null;
        const value = entry(bytes.toString("utf8"));
        const text = typeof value.content === "string" ? value.content : "";
        return text.length > 2_000_000 ? `${text.slice(0, 2_000_000)}\n… trimmed` : text;
      }
      return null;
    });
  } catch (error) {
    if (error instanceof FileBusyError) throw error;
    return null;
  }
}

/** The raster `file://` URI at `mediaIndex` of the visible GENERIC step `stepIndex` whose digest starts with `digestPrefix`, its line read from `fd` and hashed again. */
function visibleMediaUri(fd: number, visible: readonly Step[], stepIndex: number, mediaIndex: number, digestPrefix: string): string | null {
  const step = visible.find((candidate) => candidate.type === "GENERIC" && candidate.index === stepIndex && candidate.digest.startsWith(digestPrefix));
  if (step === undefined) return null;
  const bytes = Buffer.alloc(step.end - step.start);
  if (readSync(fd, bytes, 0, bytes.length, step.start) !== bytes.length) return null;
  const line = bytes.toString("utf8", 0, bytes.length - 1);
  if (hash(line) !== step.digest) return null;
  const value = entry(line);
  if (!Array.isArray(value.media)) return null;
  const item = record(value.media[mediaIndex]);
  const mime = typeof item.mime_type === "string" ? item.mime_type.toLowerCase() : "";
  return AGY_RASTER_MIME.has(mime) && typeof item.uri === "string" && item.uri.startsWith("file://") ? item.uri : null;
}

/**
 * The step as the conversation's last read left it (agyReduce), without copying the catalog again: a thumbnail row asks
 * for each picture, and a long session's catalog is copied on every read while a turn writes. Null when no read holds
 * this very transcript or that step in it, for withAgyHistory to read it afresh.
 */
function heldMediaUri(path: string, stepIndex: number, mediaIndex: number, digestPrefix: string): string | null {
  const index = indexes.get(path);
  if (index === undefined) return null;
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (`${stat.dev}:${stat.ino}` !== index.identity || realpathSync(path) !== path) return null;
    return visibleMediaUri(fd, index.visible, stepIndex, mediaIndex, digestPrefix);
  } finally { closeSync(fd); }
}

export async function agyImage(path: string, ref: string): Promise<{ mediaType: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  const match = AGY_MEDIA_REF.exec(ref);
  if (!match) return null;
  const stepIndex = Number(match[1]);
  const mediaIndex = Number(match[2]);
  const digestPrefix = match[3]!;
  if (!Number.isSafeInteger(stepIndex) || !Number.isSafeInteger(mediaIndex)) return null;
  let uri: string | null;
  try {
    uri = heldMediaUri(path, stepIndex, mediaIndex, digestPrefix)
      ?? await withAgyHistory(path, (_projection, fd) => visibleMediaUri(fd, indexes.get(path)?.visible ?? [], stepIndex, mediaIndex, digestPrefix));
  } catch (error) {
    if (error instanceof FileBusyError) throw error;
    return null;
  }
  if (uri === null || !heldOpenPlatform(process.platform)) return null;
  let filePath: string;
  // a URI naming a host (file://server/share/...) would reach another machine: only local paths
  try { if (new URL(uri).host !== "") return null; filePath = fileURLToPath(uri); } catch { return null; }
  // the transcript's path is canonical (withAgyHistory), so its media/ is named without a link only when none stands there
  const mediaDir = join(dirname(path), "media");
  try { if (realpathSync(dirname(filePath)) !== mediaDir) return null; } catch { return null; }
  // media/ is opened and held, and the image opened through it (held-open.ts): a link or another directory
  // put in media/'s place, or above it, between the check and the read cannot stand in for it
  let dir: Held;
  try { dir = openHeldDirectory(mediaDir); } catch { return null; }
  try {
    if (!dir.isAt(mediaDir)) return null;
    const file = dir.open(basename(filePath), "file");
    try {
      const stat = file.stat();
      if (!stat.file || stat.size <= 0 || stat.size > MAX_IMAGE_BYTES) return null;
      const buf = Buffer.alloc(stat.size);
      for (let offset = 0; offset < stat.size;) {
        const n = file.read(buf, offset, stat.size - offset, offset);
        if (n <= 0) return null;
        offset += n;
      }
      const mediaType = imageType(buf);
      return mediaType === null ? null : { mediaType, bytes: new Uint8Array(buf) };
    } finally { file.close(); }
  } catch {
    return null;
  } finally {
    dir.close();
  }
}

declare module "../../platform/file-pool.ts" {
  interface FileOperations {
    "agy-pending": AgyPendingOperation;
    "agy-catalog": AgyCatalogOperation;
  }
}
