import { remember } from "../platform/remember.ts";
import { createHash } from "node:crypto";
import { closeSync, fstatSync, statSync } from "node:fs";
import type { ConversationMetadata, ConversationTurn } from "../../../packages/protocol/protocol.ts";
import { defaultCodexHome, readRange } from "../agents/codex/codex.ts";
import { ompBlobStore } from "../agents/omp/omp.ts";
import { cmdModelCatalogPath } from "../agents/cmd/cmd.ts";
import { transcriptReader } from "../agents/agent-driver.ts";
import { collectSubagentIds, type StreamReader } from "../agents/agent-transcript.ts";
import { withAgyHistory, type AgyProjection } from "../agents/agy/agy.ts";
import { FileBusyError } from "../platform/file-pool.ts";
import { withinRetentionBudget } from "../platform/retention-budget.ts";
import { piAbandonedTurns } from "../agents/pi/pi-tree.ts";
import type { PiBranchSelection } from "../../../packages/protocol/pi-ask-bridge.ts";
import { openCopilotFile } from "../agents/copilot/copilot-store.ts";
import { type MetadataFold, parseConversationMetadata } from "./conversation-metadata.ts";
import { catalogVersion, piCatalogVersion } from "../agents/pi/pi-models.ts";
import { answerVersion, bindFile, ConversationReadPending, ConversationUnavailable, readBound, type ConversationPage, HistoryChanged, type RecognizedConversation, type StreamSource, TRANSCRIPT_WINDOW_BYTES } from "../agents/common/conversation-shared.ts";
import { MAX_TURNS, type TranscriptParser } from "../agents/common/transcript-records.ts";
import type { OmoAskState } from "../agents/common/omo-ask.ts";
import { subagentDetails } from "../agents/claude/claude-subagents.ts";
import type { SubagentDetail } from "../agents/common/subagent-detail.ts";
import { type PromptChain, turnStarts } from "./transcript-turns.ts";
import { copilotSetAside } from "../agents/copilot/copilot.ts";
import { cache, clearScans, liveScans, settledTurns, copilotTurnScans, forgetCopilotTurns, liveTranscriptTurns } from "./transcript-state.ts";
import { METADATA_HEAD_BYTES, type TranscriptStream, transcriptStream, readStream, mergedRanges, countBefore, applyHistoryBoundary, bytesBefore } from "./transcript-stream.ts";
import { IMAGE_SEARCH_WINDOW } from "./transcript-images.ts";

const PI_PAGE_CACHE_BYTES = 4 * 1024 * 1024;

/** A page never holds more prompts than this (each opens a user + assistant pair). */
export const MAX_PAGE_PROMPTS = MAX_TURNS / 2;

/**
 * The page size a reader that asks for none gets: every reader before the chat's history setting
 * keeps the page it always had. The chat asks for its own size (`prompts=`, the setting).
 */
export const DEFAULT_PAGE_PROMPTS = MAX_PAGE_PROMPTS;

const MAX_PAGE_BYTES = 16 * 1024 * 1024;
/**
 * How far back a Copilot page reaches for the start of its turn: Copilot interns every picture of a
 * turn in it as base64 (`session.binary_asset`), so one turn with a few pictures passes a window
 * (#2478). Its pages widen to the turn's start, the newest one too, up to this.
 */
const COPILOT_PAGE_BYTES = 4 * MAX_PAGE_BYTES;

function pagePrompts(page: ConversationPage): number {
  const asked = page.prompts;
  if (typeof asked !== "number" || !Number.isFinite(asked)) return DEFAULT_PAGE_PROMPTS;
  return Math.min(MAX_PAGE_PROMPTS, Math.max(1, Math.floor(asked)));
}

function pageBefore(stream: TranscriptStream, source: StreamSource, to: number, { floor = stream.floor, widen, prompts }: { floor?: number; widen: boolean; prompts: number }): { start: number; bytes: Buffer } {
  let from = Math.max(floor, to - TRANSCRIPT_WINDOW_BYTES);
  const bytes = readStream(stream, from, to);
  let searched = bytes;
  for (;;) {
    const starts = stream.promptStarts ? stream.promptStarts.filter((at) => at >= from && at < from + searched.length).map((at) => at - from) : turnStarts(searched, source, undefined, turnBlobs(stream, source));
    const keep = starts.length > prompts ? starts[starts.length - prompts] : from === floor ? 0 : starts[0];
    if (keep !== undefined) return searched === bytes ? { start: from + keep, bytes: bytes.subarray(keep) } : { start: from + keep, bytes: readStream(stream, from + keep, to) };
    if (!widen || to - from >= (source === "copilot-transcript" ? COPILOT_PAGE_BYTES : MAX_PAGE_BYTES)) {
      const firstLine = bytes.indexOf(0x0a) + 1;
      return { start: to - bytes.length + firstLine, bytes: bytes.subarray(firstLine) };
    }
    const next = Math.max(floor, from - TRANSCRIPT_WINDOW_BYTES);
    const pieces = [readStream(stream, next, from)];
    for (let at = from; at < to;) {
      const piece = readStream(stream, at, Math.min(to, at + IMAGE_SEARCH_WINDOW));
      if (piece.length === 0) break;
      const lineEnd = piece.indexOf(0x0a);
      pieces.push(lineEnd === -1 ? piece : piece.subarray(0, lineEnd + 1));
      if (lineEnd !== -1) break;
      at += piece.length;
    }
    searched = Buffer.concat(pieces);
    from = next;
  }
}

export interface LiveScan {
  id: string;
  source: StreamSource;
  scanned: number;
  starts: number[];
  tail: string;
  chain: PromptChain;
}

export interface SettledTurns {
  source: RecognizedConversation["source"];
  id: string;
  start: number;
  end: number;
  turns: ConversationTurn[];
  metadata: ConversationMetadata;
  tail: string;
  taskTitles: Map<string, string>;
  omoAsks: Map<string, OmoAskState>;
  noticed: Set<string>;
  inherited: Map<string, string>;
  observedEnd: number;
  fold: MetadataFold;
  piAgentDir?: string | null | undefined;
  /** the version of the catalogs the windows were resolved in (pi's agent dir, Command Code's catalog) */
  catalogs?: string | undefined;
}

function rememberPage<T extends { source: RecognizedConversation["source"] }>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key);
  if ((value.source === "pi-transcript" || value.source === "cmd-transcript") && !withinRetentionBudget(value, PI_PAGE_CACHE_BYTES)) return;
  remember(map, key, value, limit);
  const piKeys = [...map].filter(([, item]) => item.source === "pi-transcript" || item.source === "cmd-transcript").map(([key]) => key);
  while (piKeys.length > 4) map.delete(piKeys.shift()!);
}

function newestPage(path: string, stream: TranscriptStream, source: StreamSource, prompts: number): { start: number; starts: number[] } | null {
  if (source === "gemini-transcript") return null;
  const from = Math.max(stream.floor, stream.length - TRANSCRIPT_WINDOW_BYTES);
  if (stream.promptStarts) {
    const starts = stream.promptStarts.filter((at) => at >= from);
    const start = starts.length > prompts ? starts[starts.length - prompts] : from === stream.floor ? stream.floor : starts[0];
    return start === undefined ? null : { start, starts };
  }
  let scan = liveScans.get(path);
  if (!scan || scan.id !== stream.id || scan.source !== source || scan.scanned > stream.length || scan.scanned < from
    || bytesBefore(stream, scan.scanned) !== scan.tail) {
    scan = { id: stream.id, source, scanned: from, starts: [], tail: bytesBefore(stream, from), chain: { parent: null, answered: true } };
  }
  let pending: number[] = [];
  if (scan.scanned < stream.length) {
    const bytes = readStream(stream, scan.scanned, stream.length);
    const complete = bytes.lastIndexOf(0x0a) + 1;
    for (const offset of turnStarts(bytes.subarray(0, complete), source, scan.chain, turnBlobs(stream, source))) scan.starts.push(scan.scanned + offset);
    pending = turnStarts(bytes.subarray(complete), source, { ...scan.chain }, turnBlobs(stream, source)).map((offset) => scan!.scanned + complete + offset);
    scan.scanned += complete;
    scan.tail = bytesBefore(stream, scan.scanned);
  }
  const stale = scan.starts.findIndex((offset) => offset >= from);
  if (stale !== 0) scan.starts.splice(0, stale === -1 ? scan.starts.length : stale);
  remember(liveScans, path, scan, 32);
  const starts = pending.length > 0 ? [...scan.starts, ...pending] : scan.starts;
  const start = starts.length > prompts ? starts[starts.length - prompts] : from === stream.floor ? stream.floor : starts[0];
  return start === undefined ? null : { start, starts };
}

/**
 * Like liveScans it trusts Copilot to append: an earlier line rewritten in place, with
 * the bytes before the read point kept and the file grown, is not noticed.
 */
export interface CopilotTurnScan { id: string; start: number; scanned: number; tail: string; lines: { at: number; line: string }[]; bytes: number }
const COPILOT_TURN_SCAN_BYTES = COPILOT_PAGE_BYTES + TRANSCRIPT_WINDOW_BYTES;

function copilotNewestTurn(path: string, stream: TranscriptStream, prompts: number): { start: number; lines: CopilotTurnScan["lines"]; partial: string } {
  const key = `${path}\0${prompts}`;
  let scan = copilotTurnScans.get(key);
  let bytes: Buffer | null = null;
  if (scan && scan.id === stream.id && scan.scanned <= stream.length && stream.length - scan.start <= COPILOT_PAGE_BYTES + TRANSCRIPT_WINDOW_BYTES
    && bytesBefore(stream, scan.scanned) === scan.tail) {
    bytes = readStream(stream, scan.scanned, stream.length);
    if (turnStarts(bytes.subarray(0, bytes.lastIndexOf(0x0a) + 1), "copilot-transcript", undefined, null).length > 0) bytes = null;
  }
  if (scan === undefined || bytes === null) {
    const whole = pageBefore(stream, "copilot-transcript", stream.length, { widen: true, prompts });
    scan = { id: stream.id, start: whole.start, scanned: whole.start, tail: "", lines: [], bytes: 0 };
    bytes = whole.bytes;
  }
  let at = 0;
  for (let newline = bytes.indexOf(0x0a); newline !== -1; newline = bytes.indexOf(0x0a, at)) {
    const line = copilotSetAside(bytes.subarray(at, newline).toString("utf8"));
    scan.lines.push({ at: scan.scanned + at, line });
    scan.bytes += Buffer.byteLength(line);
    at = newline + 1;
  }
  scan.scanned += at;
  scan.tail = bytesBefore(stream, scan.scanned);
  remember(copilotTurnScans, key, scan, 4);
  let kept = 0;
  for (const entry of copilotTurnScans.values()) kept += entry.bytes;
  for (const [other, entry] of copilotTurnScans) {
    if (kept <= COPILOT_TURN_SCAN_BYTES) break;
    copilotTurnScans.delete(other);
    kept -= entry.bytes;
  }
  return { start: scan.start, lines: scan.lines, partial: bytes.subarray(at).toString("utf8") };
}

function omoAsksBefore(path: string, stream: TranscriptStream, before: number): Map<string, OmoAskState> {
  const open = new Map<string, OmoAskState>();
  const scan = clearScans.get(path);
  const events = scan?.source === "omo-transcript" ? scan.omoAsks?.events : undefined;
  if (!events) return open;
  for (const event of events) {
    if (event.at < stream.floor) continue;
    if (event.at >= before) break;
    if (event.kind === "close") open.delete(event.id);
    else open.set(event.id, event.kind);
  }
  return open;
}

function parseTurns(source: StreamSource, path: string, text: string, taskTitles?: Map<string, string>, noticed?: Set<string>, baseOffset?: number, omoAskIds?: Map<string, OmoAskState>): ConversationTurn[] {
  return transcriptReader(source).parse(text, { path, taskTitles, noticed, baseOffset, omoAskIds });
}

function turnBlobs(stream: TranscriptStream, source: StreamSource): string | null {
  const live = stream.files.at(-1)?.path;
  return source === "omp-transcript" && live !== undefined ? ompBlobStore(live) : null;
}

export interface LiveTranscriptTurn {
  source: StreamSource;
  id: string;
  start: number;
  pageStart: number;
  prefixBoundary: string;
  scanned: number;
  boundary: string;
  contentHash?: string;
  parser: TranscriptParser;
  metadata: ConversationMetadata;
  fold: MetadataFold;
  /** the catalogs a pi window was looked up in: another dir, or an edited catalog, answers another window */
  piAgentDir?: string | null | undefined;
  catalogs?: string | undefined;
  subagents?: { ids: Set<string>; details: Map<string, SubagentDetail> } | undefined;
}
const LIVE_TURN_ENTRIES = 8;
const LIVE_TURN_BYTES = 2 * TRANSCRIPT_WINDOW_BYTES;
const liveTurnBudget = (source: StreamSource) => source === "omo-transcript" || source === "gjc-transcript" ? "omo-gjc"
  : source === "pi-transcript" || source === "cmd-transcript" ? "pi-cmd" : "codex-omp-claude";

function incrementalLiveTurn(path: string, stream: TranscriptStream, source: StreamSource, start: number, before: SettledTurns, createParser: NonNullable<StreamReader["incremental"]>): { turns: ConversationTurn[]; metadata: ConversationMetadata } {
  let cached = liveTranscriptTurns.get(path);
  if (cached && (cached.source !== source || cached.id !== stream.id || cached.start !== start
    || cached.pageStart !== before.start || cached.prefixBoundary !== before.tail || cached.piAgentDir !== before.piAgentDir || cached.catalogs !== before.catalogs || cached.scanned > stream.length
    || bytesBefore(stream, cached.scanned) !== cached.boundary)) cached = undefined;

  let details: Map<string, SubagentDetail> | undefined;
  if (cached?.subagents) {
    details = subagentDetails(path, cached.subagents.ids);
    for (const id of cached.subagents.ids) {
      const previous = cached.subagents.details.get(id);
      const current = details.get(id);
      if (previous?.title !== current?.title || previous?.agent !== current?.agent) {
        cached = undefined;
        details = undefined;
        break;
      }
    }
  }
  const currentBytes = source === "codex-transcript" ? undefined : readStream(stream, start, stream.length);
  let digest = currentBytes ? createHash("sha256") : undefined;
  if (currentBytes && cached) {
    digest!.update(currentBytes.subarray(0, cached.scanned - start));
    if (digest!.copy().digest("hex") !== cached.contentHash) {
      cached = undefined;
      details = undefined;
      digest = createHash("sha256");
    }
  }
  if (!cached) {
    const subagents = source === "claude-transcript" ? { ids: new Set<string>(), details: new Map<string, SubagentDetail>() } : undefined;
    const parser = createParser({
      path, subagents: subagents?.details, noticed: new Set(before.noticed), taskTitles: new Map(before.taskTitles),
      omoAskIds: source === "omo-transcript" ? new Map(before.omoAsks) : undefined,
    });
    cached = { source, id: stream.id, start, pageStart: before.start, prefixBoundary: before.tail, scanned: start,
      boundary: bytesBefore(stream, start), parser, metadata: before.metadata, fold: { ...before.fold }, piAgentDir: before.piAgentDir, catalogs: before.catalogs, subagents };
  }
  const bytes = currentBytes ? currentBytes.subarray(cached.scanned - start) : readStream(stream, cached.scanned, stream.length);
  const complete = bytes.lastIndexOf(0x0a) + 1;
  const text = bytes.subarray(0, complete).toString("utf8");
  const tail = bytes.subarray(complete).toString("utf8");
  if (cached.subagents) {
    collectSubagentIds(text, cached.subagents.ids);
    if (text.includes("<task-notification>") || tail.includes("<task-notification>")) {
      const ids = new Set(cached.subagents.ids);
      collectSubagentIds(tail, ids);
      details = subagentDetails(path, ids);
    }
    cached.subagents.details.clear();
    for (const [id, detail] of details ?? []) cached.subagents.details.set(id, detail);
  }
  if (complete > 0) {
    cached.parser.write(text);
    cached.metadata = parseConversationMetadata(text, source, cached.metadata, cached.piAgentDir, cached.fold);
    cached.scanned += complete;
    cached.boundary = bytesBefore(stream, cached.scanned);
  }
  if (digest) cached.contentHash = digest.update(bytes.subarray(0, complete)).digest("hex");
  liveTranscriptTurns.delete(path);
  liveTranscriptTurns.set(path, cached);
  const budget = [...liveTranscriptTurns].filter(([, turn]) => liveTurnBudget(turn.source) === liveTurnBudget(source));
  let entries = budget.length;
  let retained = budget.reduce((sum, [, turn]) => sum + turn.scanned - turn.start, 0);
  for (const [key, turn] of budget) {
    if (entries <= LIVE_TURN_ENTRIES && retained <= LIVE_TURN_BYTES) break;
    liveTranscriptTurns.delete(key);
    entries -= 1;
    retained -= turn.scanned - turn.start;
  }
  return { turns: cached.parser.snapshot(tail), metadata: parseConversationMetadata(tail, source, cached.metadata, cached.piAgentDir, { ...cached.fold }) };
}

function metadataHead(path: string, stream: TranscriptStream, source: RecognizedConversation["source"], start: number): string {
  if (source === "codex-transcript") return readRange(path, 0, METADATA_HEAD_BYTES);
  const end = Math.min(start, stream.floor + METADATA_HEAD_BYTES);
  const scan = clearScans.get(path);
  const later = Object.values(scan?.settings ?? {})
    .filter((setting) => setting.end > end && setting.offset < start)
    .sort((a, b) => a.offset - b.offset)
    .filter((setting, index, settings) => index === 0 || setting.offset !== settings[index - 1]!.offset)
    .map((setting) => setting.line);
  const hidden = mergedRanges(stream.hidden ?? []);
  for (const records of Object.values(scan?.claude ?? {})) {
    for (let index = countBefore(records, (setting) => setting.start, start) - 1; index >= 0;) {
      const setting = records[index]!;
      const range = hidden[countBefore(hidden, ([low]) => low, setting.start + 1) - 1];
      if (range !== undefined && range[1] >= setting.end) { index = countBefore(records, (other) => other.start, range[0]) - 1; continue; }
      if (setting.end > end) later.push(setting.line);
      break;
    }
  }
  return [readStream(stream, stream.floor, end).toString("utf8"), ...later].join("\n");
}

function liveTurns(path: string, stream: TranscriptStream, source: StreamSource, start: number, starts: number[], piAgentDir?: string | null): { turns: ConversationTurn[]; metadata: ConversationMetadata } {
  const last = Math.max(start, starts[starts.length - 1] ?? start);
  const key = `${path}\0${source}\0${start}`;
  const catalogs = source === "pi-transcript" && piAgentDir !== null ? piCatalogVersion(piAgentDir)
    : source === "cmd-transcript" ? catalogVersion(cmdModelCatalogPath()) : undefined;
  let settled = settledTurns.get(key);
  if (!settled || settled.source !== source || settled.id !== stream.id || settled.end > last || bytesBefore(stream, settled.end) !== settled.tail || settled.piAgentDir !== piAgentDir || settled.catalogs !== catalogs) {
    const head = start > stream.floor ? metadataHead(path, stream, source, start) : "";
    let kept: SettledTurns | undefined;
    for (const [other, page] of settledTurns) {
      if (other.startsWith(`${path}\0${source}\0`) && page.source === source && page.id === stream.id && page.start < start && page.start > (kept?.start ?? -1)) kept = page;
    }
    const inherited = new Map(kept === undefined ? [] : kept.end <= start ? kept.taskTitles : kept.inherited);
    if (kept !== undefined) {
      const from = kept.end <= start ? kept.end : kept.start;
      const to = Math.min(start, kept.observedEnd);
      if (to > from) parseTurns(source, path, readStream(stream, from, to).toString("utf8"), inherited, undefined, from);
    }
    const fold: MetadataFold = { piProvider: null };
    settled = { source, id: stream.id, start, end: start, turns: [], metadata: parseConversationMetadata(`${head}
`, source, undefined, piAgentDir, fold), tail: bytesBefore(stream, start), taskTitles: new Map(inherited), omoAsks: source === "omo-transcript" ? omoAsksBefore(path, stream, start) : new Map(), noticed: new Set(), inherited, observedEnd: stream.length, piAgentDir, catalogs, fold };
  }
  if (settled.end < last) {
    const text = readStream(stream, settled.end, last).toString("utf8");
    const fold = { ...settled.fold };
    settled = { ...settled, end: last, turns: [...settled.turns, ...parseTurns(source, path, text, settled.taskTitles, settled.noticed, settled.end, source === "omo-transcript" ? settled.omoAsks : undefined)], metadata: parseConversationMetadata(text, source, settled.metadata, piAgentDir, fold), tail: bytesBefore(stream, last), fold };
  }
  settled.observedEnd = stream.length;
  rememberPage(settledTurns, key, settled, 8);
  const createParser = transcriptReader(source).incremental;
  if (createParser) {
    const live = incrementalLiveTurn(path, stream, source, last, settled, createParser);
    return { turns: [...settled.turns, ...live.turns], metadata: live.metadata };
  }
  const text = readStream(stream, last, stream.length).toString("utf8");
  return { turns: [...settled.turns, ...parseTurns(source, path, text, new Map(settled.taskTitles), new Set(settled.noticed), last)], metadata: parseConversationMetadata(text, source, settled.metadata, piAgentDir, { ...settled.fold }) };
}

/** Retention diagnostics only: counts/budget adherence, never transcript contents. */
export function piPageCacheUsage(): { pages: number; settled: number; withinBudget: boolean } {
  const pages = [...cache.values()].filter(item => item.source === "pi-transcript" || item.source === "cmd-transcript");
  const settled = [...settledTurns.values()].filter(item => item.source === "pi-transcript" || item.source === "cmd-transcript");
  return { pages: pages.length, settled: settled.length, withinBudget: [...pages, ...settled].every(item => withinRetentionBudget(item, PI_PAGE_CACHE_BYTES)) };
}

/** Retention diagnostics only: the live tasks folded between reads, by path, never their contents. */
export function liveTurnCacheUsage(): { paths: string[]; withinBudget: boolean } {
  const turns = [...liveTranscriptTurns.values()];
  const withinBudget = (["codex-omp-claude", "omo-gjc", "pi-cmd"] as const).every((name) => {
    const budget = turns.filter((turn) => liveTurnBudget(turn.source) === name);
    return budget.length <= LIVE_TURN_ENTRIES && budget.reduce((sum, turn) => sum + turn.scanned - turn.start, 0) <= LIVE_TURN_BYTES;
  });
  return { paths: [...liveTranscriptTurns.keys()], withinBudget };
}

function formatCursor(stream: TranscriptStream, offset: number): string | null {
  return offset > stream.floor ? `${stream.id}:${offset}` : null;
}

function parseCursor(stream: TranscriptStream, cursor: string): number {
  const separator = cursor.lastIndexOf(":");
  const offset = Number(cursor.slice(separator + 1));
  if (separator <= 0 || cursor.slice(0, separator) !== stream.id || !Number.isSafeInteger(offset) || offset < stream.floor || offset > stream.length) {
    throw new HistoryChanged();
  }
  return offset;
}

export function transcriptPage(source: Exclude<StreamSource, "agy-transcript">, path: string, page: ConversationPage = {}, codexHome?: string, piAgentDir?: string | null, selection?: PiBranchSelection): RecognizedConversation {
  // the files the page opens are held to the ones it began with (transcriptPageRead binds them)
  return readBound([], () => {
    if (source === "copilot-transcript") {
      let fd: number;
      try { fd = openCopilotFile(path); }
      catch (error) {
        if (error instanceof ConversationReadPending) throw error;
        throw new ConversationUnavailable("transcript_missing");
      }
      try { return transcriptPageRead(source, path, page, codexHome, undefined, fd, piAgentDir); }
      finally { closeSync(fd); }
    }
    return transcriptPageRead(source, path, page, codexHome, selection, undefined, piAgentDir);
  });
}

export async function agyTranscriptPage(path: string, page: ConversationPage = {}, codexHome?: string, authorized?: { dev: number; ino: number }): Promise<RecognizedConversation> {
  try {
    return await withAgyHistory(path, (projection, fd) => {
      const read = transcriptPageRead("agy-transcript", path, page, codexHome, projection, fd);
      const model = projection.model ?? read.metadata.model;
      const reasoning_effort = projection.model !== null ? projection.reasoning_effort : (projection.reasoning_effort ?? read.metadata.reasoning_effort);
      const metadata = { ...read.metadata, model, reasoning_effort };
      return {
        ...read,
        metadata,
        activity: projection.activity,
        // a stopped reply ends the turn in the database alone, the ledger unchanged: the version must still move
        version: answerVersion(read.version, `${model}\0${reasoning_effort}\0${projection.activity}`),
      };
    }, authorized);
  }
  catch (error) {
    // every file thread busy: worth another try soon (http.ts answers 503); another file than the
    // authorized one is pending (withAgyHistory)
    if (error instanceof HistoryChanged || error instanceof ConversationUnavailable || error instanceof FileBusyError || error instanceof ConversationReadPending) throw error;
    throw new ConversationUnavailable("transcript_missing");
  }
}

function transcriptPageRead(source: StreamSource, path: string, page: ConversationPage, codexHome?: string, projection?: AgyProjection | PiBranchSelection, fd?: number, piAgentDir?: string | null): RecognizedConversation {
  let stat: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number };
  try {
    stat = statSync(path);
    if (fd !== undefined) {
      const pinned = fstatSync(fd);
      if (pinned.dev !== stat.dev || pinned.ino !== stat.ino || pinned.size !== stat.size) throw new ConversationUnavailable("transcript_missing");
    }
  } catch {
    throw new ConversationUnavailable("transcript_missing");
  }
  // every other open of it in this page is held to this file, unless the caller bound it already
  bindFile(path, stat);
  let stream: TranscriptStream;
  try {
    stream = transcriptStream(source, path, stat, codexHome ?? defaultCodexHome(), projection, fd);
    applyHistoryBoundary(path, stream, source);
  } catch (error) {
    if (error instanceof ConversationUnavailable || error instanceof ConversationReadPending) throw error;
    throw new ConversationUnavailable("transcript_missing");
  }
  const key = page.before !== undefined
    ? `${path}\0${source}\0before:${page.before}:${page.since ?? ""}:${pagePrompts(page)}`
    : `${path}\0${source}\0from:${page.from ?? ""}:${pagePrompts(page)}`;
  const catalogs = piAgentDir === undefined ? "" : `:${piAgentDir}`;
  const signature = page.before !== undefined ? `${stream.id}${catalogs}` : `${stream.id}:${stream.length}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}${catalogs}`;
  const cached = cache.get(key);
  const version = answerVersion(key, signature);
  const size = page.before === undefined ? { transcript_bytes: stat.size } : {};
  if (cached?.signature === signature) {
    return { source, turns: cached.turns, metadata: cached.metadata, cursor: cached.cursor, abandoned: cached.abandoned, history_id: stream.id, version, ...size };
  }

  let start: number;
  let text: string;
  let head = "";
  let cursor: string | null;
  let live: { turns: ConversationTurn[]; metadata: ConversationMetadata } | null = null;
  try {
    if (page.before !== undefined) {
      const before = parseCursor(stream, page.before);
      const floor = page.since === undefined ? stream.floor : parseCursor(stream, page.since);
      if (floor > before) throw new HistoryChanged();
      const older = before === floor ? { start: floor, bytes: Buffer.alloc(0) } : pageBefore(stream, source, before, { floor, widen: true, prompts: pagePrompts(page) });
      start = older.start;
      text = older.bytes.toString("utf8");
    } else {
      const held = page.from === undefined ? null : parseCursor(stream, page.from);
      const newest = newestPage(path, stream, source, pagePrompts(page));
      if (newest !== null) {
        if (source === "copilot-transcript") forgetCopilotTurns(path);
        start = held !== null && held >= newest.start ? held : newest.start;
        live = liveTurns(path, stream, source, start, newest.starts, piAgentDir);
        text = "";
      } else {
        if (source === "copilot-transcript") {
          const turn = copilotNewestTurn(path, stream, pagePrompts(page));
          start = held !== null && held >= turn.start ? held : turn.start;
          text = turn.lines.filter(({ at }) => at >= start).map(({ line }) => `${line}\n`).join("") + turn.partial;
        } else if (source === "gemini-transcript") {
          start = stream.floor;
          text = readStream(stream, stream.floor, stream.length).toString("utf8");
        } else {
          const whole = pageBefore(stream, source, stream.length, { widen: false, prompts: pagePrompts(page) });
          start = held !== null && held >= whole.start ? held : whole.start;
          text = whole.bytes.subarray(start - whole.start).toString("utf8");
        }
      }
    }
    if (live === null && page.before === undefined && start > stream.floor) head = metadataHead(path, stream, source, start);
    cursor = source === "gemini-transcript" ? null : formatCursor(stream, start);
  } catch (error) {
    if (error instanceof HistoryChanged || error instanceof ConversationUnavailable || error instanceof ConversationReadPending) throw error;
    throw new ConversationUnavailable("transcript_missing");
  }

  const parsed = live?.turns ?? parseTurns(source, path, text, undefined, undefined, start, source === "omo-transcript" ? omoAsksBefore(path, stream, start) : undefined);
  const turns = parsed.some((turn, index) => turn.parts[0]?.kind === "goal_wait" && (page.before !== undefined || index < parsed.length - 1))
    ? parsed.filter((turn, index) => turn.parts[0]?.kind !== "goal_wait" || (page.before === undefined && index === parsed.length - 1))
    : parsed;
  const metadata = live?.metadata ?? parseConversationMetadata(`${head}\n${text}`, source, undefined, piAgentDir);
  // Record the stat from BEFORE the read: an append during parsing must cause
  // another read on the next poll, not permanently cache a torn tail.
  cache.delete(key);
  const leaf = projection && "leaf" in projection ? projection.leaf : undefined;
  const abandoned = (source === "pi-transcript" || source === "cmd-transcript") ? piAbandonedTurns(path, stat.size, leaf) ?? undefined : undefined;
  rememberPage(cache, key, { source, signature, turns, metadata, cursor, abandoned }, 32);
  return { source, turns, metadata, cursor, abandoned, history_id: stream.id, version, ...size };
}
