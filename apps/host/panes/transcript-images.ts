import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, statSync, type Stats } from "node:fs";
import { transcriptReader, type TranscriptFile } from "../platform/transcript-reader.ts";
import { sessionSnapshot } from "../herdr/client.ts";
import { codexHistorySegments, type HistorySegment, defaultCodexHome } from "../agents/codex/codex.ts";
import { awaited, CODEX_IMAGE_REF, CODEX_TOOL_IMAGE_REF, codexOutputPicture, codexTranscriptImage, DataUrlPictureScan, finish, finishAsync, InlinePictureScan, ompBlobAnchor, ompBlobDigest, ompBlobPictureSteps, type Steps } from "../agents/common/codex-images.ts";
import { ompBlobStore } from "../agents/omp/omp.ts";
import { OPENCODE_IMAGE_REF, opencodeImage } from "../agents/opencode/opencode.ts";
import { GROK_IMAGE_REF, grokImage } from "../agents/grok/grok.ts";
import { AGY_MEDIA_REF, agyImage } from "../agents/agy/agy.ts";
import { piBranchRecords, piBranchSegments } from "../agents/pi/pi-tree.ts";
import { COPILOT_IMAGE_REF, copilotImage } from "../agents/copilot/copilot.ts";
import { boundSteps, checkBoundFile, ConversationUnavailable, type FileIdentity, readBound, TRANSCRIPT_WINDOW_BYTES } from "../agents/common/conversation-shared.ts";
import { isContextClear, omoTaskResults, PI_IMAGE_REF, PI_PROMPT_IMAGE_REF, piImageBlock, piMessage, piNotice, piPromptImages, piResults } from "../agents/common/transcript-records.ts";
import { skillPromptMessage } from "../agents/common/skill-activity.ts";
import { CLAUDE_IMAGE_REF, claudeImageType, type TranscriptEntry } from "../agents/claude/claude-transcript.ts";
import { clearScans, remember, rememberPaneRead, pictureChecks } from "./transcript-state.ts";
import { type TranscriptStream, authorizedFile, transcriptStream, readStreamInto, streamBytes, type PictureIndex, type PictureRead, type PictureBytes, type IndexedPicture, pieceEnd, applyHistoryBoundarySteps, SHAPE_STRING_BYTES, SHAPE_MAX_BYTES, PICTURE_TEXT_BYTES, readAuthorized, RECORDS_PER_STEP } from "./transcript-stream.ts";
import { type ResolvedTranscript, resolveTranscript } from "./transcript-paths.ts";

export async function conversationImage(paneId: string, ref: string, codexHome?: string, opencodeDb?: string, grokHome?: string): Promise<{ mediaType: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  if (!CLAUDE_IMAGE_REF.test(ref) && !CODEX_IMAGE_REF.test(ref) && !CODEX_TOOL_IMAGE_REF.test(ref) && !PI_IMAGE_REF.test(ref) && !PI_PROMPT_IMAGE_REF.test(ref) && !OPENCODE_IMAGE_REF.test(ref) && !GROK_IMAGE_REF.test(ref) && !COPILOT_IMAGE_REF.test(ref) && !AGY_MEDIA_REF.test(ref)) return null;
  const snapshot = await sessionSnapshot();
  const pane = snapshot.panes.find((candidate) => candidate.pane_id === paneId);
  if (pane === undefined || typeof pane.cwd !== "string" || pane.cwd.length === 0) return null;
  let resolved: ResolvedTranscript;
  try { resolved = await resolveTranscript(pane, pane.cwd, codexHome, snapshot.panes, opencodeDb, undefined, grokHome); }
  catch (error) { if (error instanceof ConversationUnavailable) return null; throw error; }
  if (resolved.source === "opencode-transcript") return opencodeImage(resolved.path, resolved.session, ref);
  rememberPaneRead(paneId, resolved.path);
  if (resolved.source === "codex-transcript") {
    if (CODEX_TOOL_IMAGE_REF.test(ref)) return codexToolImage(resolved.path, ref, resolved.codexHome ?? codexHome ?? defaultCodexHome());
    return codexPromptImage(resolved.path, ref, pane.cwd, resolved.codexHome ?? codexHome);
  }
  if (resolved.source === "pi-transcript" || resolved.source === "cmd-transcript") return readAuthorized(resolved.path, () => piTranscriptImage(resolved.path, ref));
  if (resolved.source === "omo-transcript") {
    const [dev, ino] = resolved.omoFile === undefined ? [] : resolved.omoFile.split(":").map(BigInt);
    return ompTranscriptImage(resolved.path, ref, null, "omo-transcript", dev === undefined || ino === undefined ? undefined : { dev, ino });
  }
  if (resolved.source === "grok-transcript") return resolved.grokDatabase ? null : grokImage(resolved.path, ref);
  if (resolved.source === "copilot-transcript") return copilotImage(resolved.path, ref);
  if (resolved.source === "agy-transcript") return agyImage(resolved.path, ref);
  // the store is held to the identity it had where the transcript was authorized (ompAuthorizedTranscript):
  // a path above it swapped since cannot move the read elsewhere
  if (resolved.source === "omp-transcript") return ompTranscriptImage(resolved.path, ref, resolved.ompBlobs ?? null);
  return resolved.source === "claude-transcript" ? transcriptImageAsync(resolved.path, ref) : null;
}

/**
 * A picture a Codex prompt holds (codexTranscriptImage), over the history the live rollout names as the
 * lookup begins: its chain is discovered with that rollout bound (another file at its path, swapped in around
 * an open, names no parent), and every rollout is then read as the file it was then.
 */
export async function codexPromptImage(path: string, ref: string, cwd: string, codexHome?: string): Promise<{ mediaType: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  const authorized = authorizedFile(path);
  if (authorized === null) return null;
  let segments: HistorySegment[];
  try { segments = readBound([[path, authorized]], () => codexHistorySegments(path, codexHome)); } catch { return null; }
  return codexTranscriptImage(segments.map((segment) => segment.path === path ? { ...segment, identity: authorized } : segment), ref, cwd);
}

export const IMAGE_SEARCH_WINDOW = 1024 * 1024;
const CALL_SEARCH_START = 64 * 1024;

const JSON_SHORT_ESCAPES: Readonly<Record<string, string>> = { '"': '\\"', "\\": "\\\\", "/": "\\/", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" };

function jsonTextPattern(text: string): { pattern: RegExp; span: number } {
  return finish(jsonTextPatternSteps(text));
}

function* jsonTextPatternSteps(text: string): Steps<{ pattern: RegExp; span: number }> {
  const literal = (bytes: string) => bytes.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
  let source = "";
  let span = 0;
  let characters = 0;
  for (const char of text) {
    if (++characters % 1024 === 0) yield;
    const forms: string[] = [];
    if (char !== '"' && char !== "\\" && char.codePointAt(0)! >= 0x20) forms.push(literal(Buffer.from(char, "utf8").toString("latin1")));
    const short = JSON_SHORT_ESCAPES[char];
    if (short !== undefined) forms.push(literal(short));
    let units = "";
    for (let index = 0; index < char.length; index += 1) units += "\\\\u" + char.charCodeAt(index).toString(16).padStart(4, "0").replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);
    forms.push(units);
    source += `(?:${forms.join("|")})`;
    span += Math.max(Buffer.byteLength(char, "utf8"), 6 * char.length);
  }
  return { pattern: new RegExp(source), span };
}

export function* linesWithSteps(stream: TranscriptStream, text: string, from: number, to: number, head?: Buffer): Steps<[number, number][]> {
  const { pattern, span } = yield* jsonTextPatternSteps(text);
  const found: [number, number][] = [];
  let start = from;
  let hit = false;
  let tail = "";
  let judged = 0;
  for (let position = from, step = 0; position < to; position = Math.min(to, position + step)) {
    const known = position === from && head !== undefined && head.length > 0 ? head.subarray(0, to - from) : undefined;
    step = known?.length ?? IMAGE_SEARCH_WINDOW;
    const bytes = (known ?? (yield* streamBytes(stream, position, Math.min(to, position + IMAGE_SEARCH_WINDOW)))).toString("latin1");
    for (let offset = 0; ;) {
      const newline = bytes.indexOf("\n", offset);
      if (!hit) {
        const piece = bytes.slice(offset, newline === -1 ? bytes.length : newline);
        hit = pattern.test(piece) || (tail.length > 0 && pattern.test(tail + piece.slice(0, span)));
        tail = span <= 1 ? "" : piece.length >= span - 1 ? piece.slice(-(span - 1)) : (tail + piece).slice(-(span - 1));
      }
      if (newline === -1) break;
      if (hit) found.push([start, position + newline]);
      start = position + newline + 1;
      hit = false;
      tail = "";
      offset = newline + 1;
      if (++judged % RECORDS_PER_STEP === 0) yield;
    }
    if (known === undefined && position + step < to) yield;
  }
  if (hit) found.push([start, to]);
  return found;
}

interface RecordShape { entry: TranscriptEntry; cut: [number, number][]; mark: string }
export const NOT_A_RECORD = "not a record";
export const UNREAD = "unread";
type ShapeRead = RecordShape | typeof NOT_A_RECORD | typeof UNREAD;

/**
 * One transcript record, parsed as the page parses it but read a window at a time: every string past
 * SHAPE_STRING_BYTES is cut there (its rest checked as JSON.parse would check it) and ends in a mark
 * no record can hold, a nonce made for this read, and its place in `cut` (`wholeString` reads it
 * back).
 */
export function* recordShapeSteps(stream: TranscriptStream, [start, end]: [number, number]): Steps<ShapeRead> {
  const nonce = randomUUID();
  const kept: Buffer[] = [];
  let size = 0;
  const cut: [number, number][] = [];
  let inString = false;
  let escape = 0;
  let length = 0;
  let cutting = false;
  let stringStart = 0;
  const keep = (bytes: Buffer) => { kept.push(Buffer.from(bytes)); size += bytes.length; };
  for (let position = start; position < end; position += IMAGE_SEARCH_WINDOW) {
    const bytes = yield* streamBytes(stream, position, Math.min(end, position + IMAGE_SEARCH_WINDOW));
    let from = cutting ? -1 : 0;
    for (let index = 0; index < bytes.length; index += 1) {
      const byte = bytes[index]!;
      if (!inString) {
        if (byte === 0x22) { inString = true; length = 0; escape = 0; stringStart = position + index + 1; }
        continue;
      }
      if (escape === -1) {
        // the bytes no longer kept are held to JSON's own rules: an escape it has, no raw control byte
        if (cutting && !JSON_ESCAPE_LETTERS.has(byte)) return NOT_A_RECORD;
        escape = byte === 0x75 ? 4 : 0;
      } else if (escape > 0) {
        if (cutting && !isHexDigit(byte)) return NOT_A_RECORD;
        escape -= 1;
      } else if (byte === 0x5c) escape = -1;
      else if (byte === 0x22) {
        inString = false;
        if (cutting) {
          cutting = false;
          cut.push([stringStart, position + index]);
          keep(Buffer.from(`\\u0000${nonce}:${cut.length - 1}`));
          from = index;
        }
        continue;
      } else if (cutting && byte < 0x20) return NOT_A_RECORD;
      if (cutting) continue;
      length += 1;
      // cut only between escapes, so what is kept still reads as JSON
      if (escape === 0 && length >= SHAPE_STRING_BYTES) {
        cutting = true;
        keep(bytes.subarray(from, index + 1));
        from = -1;
      }
    }
    if (from !== -1) keep(bytes.subarray(from));
    if (size > SHAPE_MAX_BYTES) return UNREAD;
    if (position + IMAGE_SEARCH_WINDOW < end) yield;
  }
  let entry: unknown;
  try { entry = JSON.parse(Buffer.concat(kept).toString("utf8")); } catch { return NOT_A_RECORD; }
  return entry !== null && typeof entry === "object" ? { entry: entry as TranscriptEntry, cut, mark: `\u0000${nonce}:` } : NOT_A_RECORD;
}

const JSON_ESCAPE_LETTERS = new Set([...'"\\/bfnrtu'].map((letter) => letter.charCodeAt(0)));
function isHexDigit(byte: number): boolean {
  return (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46) || (byte >= 0x61 && byte <= 0x66);
}

function* wholeStringSteps(stream: TranscriptStream, shape: RecordShape, value: string, limit: number): Steps<string | null> {
  let whole = "";
  return (yield* scanStringSteps(stream, shape, value, limit, (piece) => { whole += piece; })) ? whole : null;
}

export function* scanStringSteps(stream: TranscriptStream, shape: RecordShape, value: string, limit: number, visit: (piece: string) => void): Steps<boolean> {
  const at = value.lastIndexOf(shape.mark);
  const range = at === -1 ? undefined : shape.cut[Number(value.slice(at + shape.mark.length))];
  if (range === undefined) {
    if (value.length > limit) return false;
    visit(value);
    return true;
  }
  // a BOM at a string's start is its text, as Buffer#toString keeps it for the page
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let length = 0;
  let pending = "";
  for (let position = range[0]; position <= range[1]; position += IMAGE_SEARCH_WINDOW) {
    const last = position + IMAGE_SEARCH_WINDOW >= range[1];
    const text = pending + (last ? decoder.decode(yield* streamBytes(stream, position, range[1])) : decoder.decode(yield* streamBytes(stream, position, position + IMAGE_SEARCH_WINDOW), { stream: true }));
    let split = text.length;
    if (!last) {
      split = 0;
      for (let index = 0; index < text.length;) {
        if (text[index] !== "\\") { index += 1; split = index; continue; }
        const next = index + (text[index + 1] === "u" ? 6 : 2);
        if (next > text.length) break;
        index = next;
        split = index;
      }
    }
    const piece = JSON.parse(`"${text.slice(0, split)}"`) as string;
    pending = text.slice(split);
    length += piece.length;
    if (length > limit) return false;
    visit(piece);
    if (last) break;
    yield;
  }
  return true;
}

function* callIdSteps(stream: TranscriptStream, shape: RecordShape, id: unknown): Steps<string | null> {
  return typeof id === "string" ? yield* wholeStringSteps(stream, shape, id, PICTURE_TEXT_BYTES) : String(id ?? "");
}

/**
 * Whether a tool result before `before` would be drawn, as the parser decides it: it answers a call
 * an assistant entry the parser draws made, and no result before it answered that call already.
 * False too when a record it would have to judge (one after that last block) is past
 * what the endpoint reads: then it serves nothing rather than guess.
 */
function* answersDrawnCallSteps(stream: TranscriptStream, id: string, before: number): Steps<boolean> {
  // a record before the result the endpoint may not judge refuses the forward search wherever it lies, the
  // last block naming the call or not: the search does not go back past such a record, it goes forward
  const index = pictureIndexOn ? stream.pictures : undefined;
  if (index === undefined || (index.blind !== null && index.blind < before) || unreadBefore(stream, index, before)) return yield* answersDrawnCallForwardSteps(stream, id, before);
  const numeric = id !== "" && String(Number(id)) === id;
  let judged = 0;
  let span = CALL_SEARCH_START;
  let scratch = Buffer.allocUnsafe(stream.file === undefined ? CALL_SEARCH_START : 0);
  for (let to = before, from = before; to > stream.floor; span = Math.min(IMAGE_SEARCH_WINDOW, Math.max(span, to - from) * 2), to = from, yield) {
    from = Math.max(stream.floor, to - span);
    let head: Buffer | undefined;
    // each piece back twice the one before, up to a window: a line of a MiB costs a few reads, not
    // sixteen, where every read is a round trip (a network home)
    for (let piece = CALL_SEARCH_START; from > stream.floor; piece = Math.min(IMAGE_SEARCH_WINDOW, piece * 2)) {
      const low = Math.max(stream.floor, from - piece);
      let bytes: Buffer;
      if (stream.file === undefined) {
        if (scratch.length < from - low) scratch = Buffer.allocUnsafe(Math.min(IMAGE_SEARCH_WINDOW, Math.max(from - low, scratch.length * 2)));
        bytes = readStreamInto(stream, low, from, scratch);
      } else bytes = yield* streamBytes(stream, low, from);
      const newline = bytes.lastIndexOf(0x0a);
      if (newline !== -1) head = stream.file === undefined ? bytes.subarray(newline + 1) : Buffer.from(bytes.subarray(newline + 1));
      yield;
      if (newline !== -1) { from = low + newline + 1; break; }
      from = low;
    }
    const ranges = yield* linesWithSteps(stream, id, from, to, head);
    if (numeric) {
      yield;
      const seen = new Set(ranges.map(([start]) => start));
      for (const range of yield* linesWithSteps(stream, "tool_use", from, to, head)) if (!seen.has(range[0])) ranges.push(range);
      ranges.sort((left, right) => left[0] - right[0]);
    }
    if (ranges.length > 0) yield;
    for (const range of ranges.reverse()) {
      if (++judged % RECORDS_PER_STEP === 0) yield;
      const shape = yield* recordShapeSteps(stream, range);
      if (shape === UNREAD) return false;
      if (shape === NOT_A_RECORD) continue;
      const entry = shape.entry;
      if (entry.isMeta || entry.isCompactSummary || !Array.isArray(entry.message?.content)) continue;
      const content: unknown[] = entry.message.content;
      for (let at = content.length - 1; at >= 0; at -= 1) {
        if (++judged % RECORDS_PER_STEP === 0) yield;
        const part = content[at] as { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown } | null;
        const call = entry.type === "assistant" && part?.type === "tool_use" && typeof part.name === "string" ? yield* callIdSteps(stream, shape, part.id)
          : entry.type === "user" && part?.type === "tool_result" && typeof part.tool_use_id === "string" ? yield* callIdSteps(stream, shape, part.tool_use_id) : undefined;
        if (call === undefined) continue;
        if (call === null) return false;
        if (call === id) return part?.type === "tool_use";
      }
    }
  }
  return false;
}

function* answersDrawnCallForwardSteps(stream: TranscriptStream, id: string, before: number): Steps<boolean> {
  const ranges = yield* linesWithSteps(stream, id, stream.floor, before);
  if (id !== "" && String(Number(id)) === id) {
    const seen = new Set(ranges.map(([start]) => start));
    for (const range of yield* linesWithSteps(stream, "tool_use", stream.floor, before)) if (!seen.has(range[0])) ranges.push(range);
    ranges.sort((left, right) => left[0] - right[0]);
  }
  let open = false;
  let judged = 0;
  for (const range of ranges) {
    if (++judged % RECORDS_PER_STEP === 0) yield;
    const shape = yield* recordShapeSteps(stream, range);
    if (shape === UNREAD) return false;
    if (shape === NOT_A_RECORD) continue;
    const entry = shape.entry;
    if (entry.isMeta || entry.isCompactSummary || !Array.isArray(entry.message?.content)) continue;
    for (const block of entry.message.content) {
      if (++judged % RECORDS_PER_STEP === 0) yield;
      const part = block as { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown } | null;
      const call = entry.type === "assistant" && part?.type === "tool_use" && typeof part.name === "string" ? yield* callIdSteps(stream, shape, part.id)
        : entry.type === "user" && part?.type === "tool_result" && typeof part.tool_use_id === "string" ? yield* callIdSteps(stream, shape, part.tool_use_id) : undefined;
      if (call === undefined) continue;
      if (call === null) return false;
      if (call === id) open = part?.type === "tool_use";
    }
  }
  return open;
}

/**
 * It is read as the page is: after the last /clear, on the branch a rewind left the session on, and a
 * tool's picture only from a result the page draws.
 */
type TranscriptPicture = { mediaType: string; bytes: Uint8Array<ArrayBuffer> };

export async function transcriptImageAsync(path: string, ref: string): Promise<TranscriptPicture | null> {
  const began = { began: performance.now(), wall: Date.now() };
  // the file the lease pins is the one the path names as the lookup begins, not one put there while it waited its turn
  const authorized = authorizedFile(path);
  if (authorized === null) return null;
  try { return await imageTurn(path, () => transcriptReader.read(path, (file) => finishAsync(boundSteps([[path, authorized]], transcriptImageSteps(path, ref, true, file, began))), { follow: true })); } catch { return null; }
}

const imageTurns = new Map<string, Promise<void>>();
function imageTurn<T>(path: string, read: () => Promise<T>): Promise<T> {
  const turn = (imageTurns.get(path) ?? Promise.resolve()).then(read);
  const done = turn.then(() => {}, () => {});
  imageTurns.set(path, done);
  void done.then(() => { if (imageTurns.get(path) === done) imageTurns.delete(path); });
  return turn;
}

function sameImageFile(left: ReturnType<typeof fstatSync>, right: ReturnType<typeof fstatSync>): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

function* transcriptImageSteps(path: string, ref: string, apart: boolean, file?: TranscriptFile, began?: { began: number; wall: number }): Steps<TranscriptPicture | null> {
  const match = CLAUDE_IMAGE_REF.exec(ref);
  if (match === null) return null;
  const fd = file === undefined ? openSync(path, "r") : undefined;
  const pinned = function* (): Steps<Stats> { return file === undefined ? fstatSync(fd!) : yield* awaited(file.stats()); };
  // the path still names the file as `snapshot` saw it, its change time included: a same-size rewrite
  // can put the modification time back
  const named = function* (snapshot: Stats): Steps<boolean> {
    return sameImageFile(snapshot, file === undefined ? statSync(path) : yield* awaited(file.pathStats()));
  };
  const boundary = clearScans.get(path);
  const boundaryScanned = boundary?.scanned;
  const scans: TranscriptStream[] = [];
  const unpublish = (...streams: TranscriptStream[]): null => {
    const kept = clearScans.get(path);
    if (kept !== undefined && (streams.some((scanned) => scanned.published?.scan === kept && scanned.published.through === kept.scanned) || (kept === boundary && boundary.scanned === boundaryScanned))) clearScans.delete(path);
    return null;
  };
  try {
    const stat = yield* pinned();
    checkBoundFile(path, stat);
    const current = function* (snapshot: Stats): Steps<boolean> { return sameImageFile(snapshot, yield* pinned()) && (yield* named(snapshot)); };
    if (file === undefined && !(yield* current(stat))) return null;
    const stream = transcriptStream("claude-transcript", path, stat, defaultCodexHome(), undefined, fd, file !== undefined);
    stream.file = file;
    if (began !== undefined && stream.version !== undefined) stream.version = { ...stream.version, ...began };
    scans.push(stream);
    stream.current = () => current(stat);
    if (apart) stream.seen = { from: 0, digest: 0n };
    yield* applyHistoryBoundarySteps(path, stream, "claude-transcript", apart);
    const picture = yield* claudePictureSteps(stream, match, apart);
    if (!apart || (yield* current(stat))) return picture;
    if (picture === null) return unpublish(stream);
    // It changed under the read: only an append can keep the picture, and what was read may since be gone
    // (a rewrite, then its undoing: ABA).
    const now = yield* pinned();
    if (now.dev !== stat.dev || now.ino !== stat.ino || now.size <= stat.size || !(yield* named(now))) return unpublish(stream);
    const seen = stream.seen!;
    let digest = 0n;
    for (let position = seen.from; position < stat.size; position = Math.min(stat.size, position + TRANSCRIPT_WINDOW_BYTES)) {
      digest = Bun.hash.xxHash3(yield* streamBytes({ ...stream, hidden: undefined }, position, Math.min(stat.size, position + TRANSCRIPT_WINDOW_BYTES)), digest);
      yield;
    }
    if (digest !== seen.digest) return unpublish(stream);
    const active = transcriptStream("claude-transcript", path, now, defaultCodexHome(), undefined, fd, file !== undefined);
    active.file = file;
    scans.push(active);
    active.current = () => current(now);
    yield* applyHistoryBoundarySteps(path, active, "claude-transcript", true, true);
    const again = yield* claudePictureSteps(active, match, true);
    return again !== null && (yield* current(now)) ? again : unpublish(stream, active);
  } catch { return unpublish(...scans); }
  finally { if (fd !== undefined) closeSync(fd); }
}

let pictureIndexOn = true;
export function pictureIndexForTests(on: boolean): void {
  pictureIndexOn = on;
}

function unreadBefore(stream: TranscriptStream, index: PictureIndex, before: number): boolean {
  return index.unread.some(([start, end]) => start >= stream.floor && start < before && !stream.hidden?.some(([low, high]) => low <= end && start < high));
}

function indexedPicture(stream: TranscriptStream, uuid: string): IndexedPicture | undefined {
  const index = pictureIndexOn ? stream.pictures : undefined;
  const record = index?.at.get(uuid);
  if (record === undefined || record.start < stream.floor || record.end >= stream.length) return undefined;
  if (stream.hidden?.some(([start, end]) => start <= record.end && record.start < end)) return undefined;
  return unreadBefore(stream, index!, record.start) ? undefined : record;
}

function forgetPictures(index: PictureIndex): void {
  index.at.clear();
  index.blind = 0;
}

const NOT_IT = "not it";

/**
 * A same-size rewrite within one filesystem timestamp tick keeps the version: a read of the bytes
 * vouches for a version to any lookup that began before it, and to a later one only when it began at
 * least this long after the version's mtime and ctime (claude-command-history's RACY_MS) and those
 * times tick finer than that (fineTimes).
 */
const PICTURE_RACY_MS = 3000;
/**
 * Whether the version's ctime, which every write sets and no writer can, has a fraction of a second: then
 * the filesystem's timestamps tick finer than PICTURE_RACY_MS, and a write made well after them moves it.
 * A source of whole seconds (or of times held for a while, as a coarse or cached one reports them) can
 * keep a version's times across such a rewrite, so no read vouches for that version to a later lookup.
 * A fine ctime that falls on a whole second only costs a read.
 */
const fineTimes = (version: NonNullable<TranscriptStream["version"]>): boolean => version.ctimeMs % 1000 !== 0;
export interface PictureCheck extends PictureRead { bytes: PictureBytes; stands?: boolean }
const vouches = (read: PictureRead, version: NonNullable<TranscriptStream["version"]>): boolean => read.began >= version.began
  || (fineTimes(version) && Date.now() >= read.wall && read.wall - version.mtimeMs >= PICTURE_RACY_MS && read.wall - version.ctimeMs >= PICTURE_RACY_MS);
const vouchedFor = (index: PictureIndex, version: TranscriptStream["version"]): boolean =>
  version !== undefined && index.vouched?.key === version.key && vouches(index.vouched, version);
const sameBytes = (left: PictureBytes, right: PictureBytes): boolean => left.from === right.from && left.hashed === right.hashed
  && left.digest === right.digest && left.through === right.through && Buffer.from(left.pending).equals(right.pending);

/**
 * Trusts the stream's picture index only while the bytes it was built from are still what the file
 * holds. A scan kept from before a rewrite in place that grew the file is checked only by the bytes just
 * before where it ended, so a line before the record it indexed may since have become another record of
 * that uuid, or one the endpoint cannot judge: the search would decide otherwise.
 */
function* vouchedPictureSteps(stream: TranscriptStream, apart: boolean): Steps<void> {
  const index = pictureIndexOn ? stream.pictures : undefined;
  const version = stream.version;
  if (index === undefined || (index.blind !== null && index.blind <= index.bytes.from)) return;
  if (version === undefined) return forgetPictures(index);
  if (vouchedFor(index, version)) return;
  let check = pictureChecks.get(version.key);
  if (check === undefined || !sameBytes(check.bytes, index.bytes) || check.began < version.began || (check.stands === undefined && !apart)) {
    check = { bytes: { ...index.bytes }, began: performance.now(), wall: Date.now() };
    if (apart) remember(pictureChecks, version.key, check, 32);
    try { check.stands = yield* pictureBytesStandSteps(stream, index.bytes); }
    finally { check.stands ??= false; }
  }
  while (check.stands === undefined) yield;
  if (check.stands) index.vouched = { key: version.key, began: check.began, wall: check.wall };
  else forgetPictures(index);
}

function* pictureBytesStandSteps(stream: TranscriptStream, bytes: PictureBytes): Steps<boolean> {
  if (bytes.through > stream.length) return false;
  const raw = { ...stream, hidden: undefined };
  let digest = 0n;
  for (let at = bytes.from; at < bytes.hashed;) {
    const end = Math.min(bytes.hashed, (Math.floor(at / IMAGE_SEARCH_WINDOW) + 1) * IMAGE_SEARCH_WINDOW);
    const read = yield* streamBytes(raw, at, end);
    if (read.length !== end - at) return false;
    for (let piece = at; piece < end; piece = Math.min(end, pieceEnd(piece))) digest = Bun.hash.xxHash3(read.subarray(piece - at, Math.min(end, pieceEnd(piece)) - at), digest);
    at = end;
    yield;
  }
  return digest === bytes.digest && (yield* streamBytes(raw, bytes.hashed, bytes.through)).equals(bytes.pending);
}

function* claudePictureSteps(stream: TranscriptStream, match: RegExpExecArray, apart: boolean): Steps<TranscriptPicture | null> {
  yield;
  const uuid = match[1]!;
  const index = pictureIndexOn ? stream.pictures : undefined;
  if (index !== undefined && indexedPicture(stream, uuid) === undefined && !vouchedFor(index, stream.version)) stream = { ...stream, pictures: undefined };
  else yield* vouchedPictureSteps(stream, apart);
  const indexed = indexedPicture(stream, uuid);
  if (indexed !== undefined) {
    const found = yield* pictureInRecordSteps(stream, match, [indexed.start, indexed.end]);
    if (found !== NOT_IT) return found;
    forgetPictures(stream.pictures!);
    yield;
  }
  let judged = 0;
  for (const range of yield* linesWithSteps(stream, uuid, stream.floor, stream.length)) {
    if (++judged % RECORDS_PER_STEP === 0) yield;
    const found = yield* pictureInRecordSteps(stream, match, range);
    if (found !== NOT_IT) return found;
  }
  return null;
}

function* pictureInRecordSteps(stream: TranscriptStream, [, uuid, index, nested]: RegExpExecArray, range: [number, number]): Steps<TranscriptPicture | null | typeof NOT_IT> {
  let judged = 0;
  const shape = yield* recordShapeSteps(stream, range);
  // a record the endpoint cannot judge could be the one the page draws: serve nothing then
  if (shape === UNREAD) return null;
  if (shape === NOT_A_RECORD) return NOT_IT;
  const entry = shape.entry;
  if (entry.uuid !== uuid || entry.type !== "user" || entry.isMeta || entry.isCompactSummary || !Array.isArray(entry.message?.content)) return NOT_IT;
  const content: unknown[] = entry.message.content;
  const block = content[Number(index)] as { type?: unknown; content?: unknown; tool_use_id?: unknown } | undefined;
  let image: unknown = block;
  if (nested !== undefined) {
    if (block?.type !== "tool_result" || typeof block.tool_use_id !== "string" || !Array.isArray(block.content)) return null;
    const call = yield* callIdSteps(stream, shape, block.tool_use_id);
    if (call === null) return null;
    for (let at = 0; at < Number(index); at += 1) {
      if (++judged % RECORDS_PER_STEP === 0) yield;
      const result = content[at] as { type?: unknown; tool_use_id?: unknown } | null;
      if (result?.type === "tool_result" && typeof result.tool_use_id === "string" && (yield* callIdSteps(stream, shape, result.tool_use_id)) === call) return null;
    }
    if (!(yield* answersDrawnCallSteps(stream, call, range[0]))) return null;
    image = block.content[Number(nested)];
  }
  const picture = image as { source?: { data?: unknown } } | null | undefined;
  const data = typeof picture?.source?.data === "string" ? yield* wholeStringSteps(stream, shape, picture.source.data, PICTURE_TEXT_BYTES) : null;
  if (data === null) return null;
  const mediaType = claudeImageType({ ...picture, source: { ...picture!.source, data } });
  if (mediaType === null) return null;
  return { mediaType, bytes: new Uint8Array(Buffer.from(data, "base64")) };
}

/**
 * Like the output, it is read on the active branch only, after the last clear: a picture from a
 * branch a /tree abandoned, or from before a clear, is one the chat never shows, so it is not offered.
 * The records are read as the parser reads them (parseOmpTranscript): a tool's picture comes only from
 * the result that answers a call it draws, and a prompt's only from a prompt it draws.
 */
export function piTranscriptImage(path: string, ref: string): { mediaType: string; bytes: Uint8Array<ArrayBuffer> } | null {
  const tool = PI_IMAGE_REF.exec(ref);
  const match = tool ?? PI_PROMPT_IMAGE_REF.exec(ref);
  if (match === null || match[1] === undefined || match[2] === undefined) return null;
  const [, id, nth] = match;
  let size: number;
  let branch: ReturnType<typeof piBranchSegments>;
  try { size = statSync(path).size; branch = piBranchSegments(path, size); } catch { return null; }
  if (branch === null) return null;
  // only a record that can be a clear or names the id is parsed, both however JSON writes them: an
  // escaped clear or id is still one to the parser
  const clears = jsonTextPattern("context_clear").pattern;
  const names = jsonTextPattern(id).pattern;
  let open = false;
  let found: { media_type: string; data: string } | null | undefined;
  for (const line of piBranchRecords(path, size)) {
    const clear = clears.test(line);
    if (!clear && (found !== undefined || !names.test(line))) continue;
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry === null || typeof entry !== "object") continue;
    if (isContextClear(entry, "pi-transcript")) { open = false; found = undefined; continue; }
    if (found !== undefined) continue;
    if (skillPromptMessage(entry) !== null || piNotice(entry) !== null || omoTaskResults(entry, new Map()) !== null || (entry as { type?: unknown }).type === "compaction") continue;
    const message = piMessage(entry);
    if (message === null) continue;
    if (tool !== null) {
      if (message.role === "assistant" && Array.isArray(message.content) && message.content.some((block: unknown) => { const call = block as { type?: unknown; name?: unknown; id?: unknown }; return call.type === "toolCall" && typeof call.name === "string" && call.id === id; })) open = true;
      if (open && piResults(message).some((result) => result.id === id)) { open = false; found = piImageBlock(message, id, Number(nth)) ?? undefined; }
    } else if (message.role === "user" && (entry as { id?: unknown }).id === id) {
      found = piPromptImages(entry, message).find((picture) => picture.ref === ref);
    }
  }
  return found ? { mediaType: found.media_type, bytes: new Uint8Array(Buffer.from(found.data, "base64")) } : null;
}

/**
 * It is read as the page reads omp, the file in one line after the last clear (one JSON writes with escapes
 * too, as the parser reads it), and as the parser draws it (parseOmpTranscript): a tool's picture only
 * from the first result that answers a call the page draws, a prompt's only from a prompt it draws.
 * omo writes its pictures inline the same way and its page reads the file the same way, so `source`
 * omo-transcript reads it so too, with no blob store (#3420); `exact` is the file its resolver proved
 * (omoFile), which every open is then held to instead of the file the path names as the lookup begins.
 */
export async function ompTranscriptImage(path: string, ref: string, anchor?: string | null, source: "omp-transcript" | "omo-transcript" = "omp-transcript", exact?: FileIdentity): Promise<{ mediaType: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  // every open of the transcript, after each await too, is held to the file the path names as the lookup begins
  const authorized = authorizedFile(path);
  if (authorized === null) return null;
  try { return await finishAsync(boundSteps([[path, exact ?? authorized]], ompTranscriptImageSteps(path, ref, anchor, source))); } catch { return null; }
}

/**
 * `anchor` is the identity the blob store had when the transcript was
 * authorized (conversationImage: ompBlobAnchor); a blob is read only from that directory. Without one
 * (a caller that authorized nothing first), it is the store as this read starts.
 */
function* ompTranscriptImageSteps(path: string, ref: string, given: string | null | undefined, source: "omp-transcript" | "omo-transcript"): Steps<{ mediaType: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  const tool = PI_IMAGE_REF.exec(ref);
  const match = tool ?? PI_PROMPT_IMAGE_REF.exec(ref);
  if (match === null || match[1] === undefined || match[2] === undefined) return null;
  const [, id, nth] = match;
  const blobs = source === "omp-transcript" ? ompBlobStore(path) : null;
  const anchor = blobs === null ? null : given === undefined ? ompBlobAnchor(blobs)?.identity ?? null : given;
  {
    const stream = transcriptStream(source, path, statSync(path), defaultCodexHome());
    yield* applyHistoryBoundarySteps(path, stream, source, true);
    const ranges = yield* linesWithSteps(stream, id, stream.floor, stream.length);
    const seen = new Set(ranges.map(([start]) => start));
    for (const range of yield* linesWithSteps(stream, "context_clear", stream.floor, stream.length)) if (!seen.has(range[0])) ranges.push(range);
    ranges.sort((left, right) => left[0] - right[0]);
    let open = false;
    let found: { mediaType: string; bytes: Buffer } | null = null;
    let judged = 0;
    for (const range of ranges) {
      if (++judged % RECORDS_PER_STEP === 0) yield;
      const shape = yield* recordShapeSteps(stream, range);
      // a record the endpoint cannot judge could be the one the page draws: serve nothing then
      if (shape === UNREAD) return null;
      if (shape === NOT_A_RECORD) continue;
      const entry: unknown = shape.entry;
      if (isContextClear(entry, source)) { open = false; found = null; continue; }
      if (found !== null) continue;
      if (skillPromptMessage(entry) !== null || piNotice(entry) !== null || omoTaskResults(entry, new Map()) !== null || (entry as { type?: unknown }).type === "compaction") continue;
      const message = piMessage(entry);
      if (message === null) continue;
      let content: unknown;
      if (tool !== null) {
        if (message.role === "assistant" && Array.isArray(message.content) && message.content.some((block: unknown) => { const call = block as { type?: unknown; name?: unknown; id?: unknown }; return call.type === "toolCall" && typeof call.name === "string" && call.id === id; })) open = true;
        if (!open) continue;
        const results = message.role === "toolResult" ? [message] : (Array.isArray(message.content) ? message.content : []).filter((block: unknown) => (block as { type?: unknown } | null)?.type === "toolResult");
        const result = (results as { toolCallId?: unknown; content?: unknown }[]).find((block) => block.toolCallId === id);
        if (result === undefined) continue;
        open = false;
        content = result.content;
      } else {
        if (message.role !== "user" || (entry as { id?: unknown }).id !== id) continue;
        content = message.content;
      }
      found = yield* ompPictureSteps(stream, shape, content, blobs, anchor, Number(nth));
    }
    return found === null ? null : { mediaType: found.mediaType, bytes: new Uint8Array(found.bytes) };
  }
}

function* ompPictureSteps(stream: TranscriptStream, shape: RecordShape, content: unknown, blobs: string | null, anchor: string | null, nth: number): Steps<{ mediaType: string; bytes: Buffer } | null> {
  let place = 0;
  for (const value of Array.isArray(content) ? content : []) {
    const block = value as { type?: unknown; mimeType?: unknown; media_type?: unknown; data?: unknown } | null;
    if (block?.type !== "image" || typeof block.data !== "string") continue;
    const declared = typeof block.mimeType === "string" ? block.mimeType : block.media_type;
    if (blobs && block.data.startsWith("blob:")) {
      if (ompBlobDigest(declared, block.data) === null) continue;
      // a store that was no directory when the transcript was authorized answers nothing
      if (place === nth) return anchor === null ? null : yield* ompBlobPictureSteps(blobs, declared, block.data, anchor);
      place += 1;
      continue;
    }
    const scan = new InlinePictureScan();
    const mediaType = (yield* scanStringSteps(stream, shape, block.data, PICTURE_TEXT_BYTES, (piece) => scan.push(piece))) ? scan.type(declared) : null;
    if (mediaType === null) continue;
    if (place === nth) {
      const data = yield* wholeStringSteps(stream, shape, block.data, PICTURE_TEXT_BYTES);
      return data === null ? null : { mediaType, bytes: Buffer.from(data, "base64") };
    }
    place += 1;
  }
  return null;
}

/**
 * It is read from the history the page reads (codexHistorySegments: the rollouts this one continues,
 * without the bytes a backtrack left behind) and as the parser draws it (parseCodexTranscript): only
 * from the first output answering a call it draws, and only the output's own pictures, never the copy an
 * image generation's event keeps.
 */
export async function codexToolImage(path: string, ref: string, codexHome: string): Promise<{ mediaType: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  const authorized = authorizedFile(path);
  if (authorized === null) return null;
  try { return await finishAsync(boundSteps([[path, authorized]], codexToolImageSteps(path, ref, codexHome))); } catch { return null; }
}

function* codexToolImageSteps(path: string, ref: string, codexHome: string): Steps<{ mediaType: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  const match = CODEX_TOOL_IMAGE_REF.exec(ref);
  if (match === null || match[1] === undefined || match[2] === undefined) return null;
  const [, id, nth] = match;
  {
    const stream = transcriptStream("codex-transcript", path, statSync(path), codexHome);
    let open = false;
    let judged = 0;
    for (const range of yield* linesWithSteps(stream, id, stream.floor, stream.length)) {
      if (++judged % RECORDS_PER_STEP === 0) yield;
      const shape = yield* recordShapeSteps(stream, range);
      if (shape === UNREAD) return null;
      if (shape === NOT_A_RECORD) continue;
      const entry = shape.entry as { type?: unknown; payload?: unknown };
      const payload = (entry.payload !== null && typeof entry.payload === "object" ? entry.payload : {}) as { type?: unknown; call_id?: unknown; output?: unknown };
      if (entry.type !== "response_item" || payload.call_id !== id) continue;
      if (payload.type === "function_call" || payload.type === "custom_tool_call") { open = true; continue; }
      if ((payload.type !== "function_call_output" && payload.type !== "custom_tool_call_output") || !open) continue;
      open = false;
      let place = 0;
      for (const value of Array.isArray(payload.output) ? payload.output : []) {
        const part = value as { type?: unknown; image_url?: unknown } | null;
        if (part?.type !== "input_image" || typeof part.image_url !== "string") continue;
        const scan = new DataUrlPictureScan();
        if (!(yield* scanStringSteps(stream, shape, part.image_url, PICTURE_TEXT_BYTES + 64, (piece) => scan.push(piece))) || scan.type() === null) continue;
        if (place === Number(nth)) {
          const url = yield* wholeStringSteps(stream, shape, part.image_url, PICTURE_TEXT_BYTES + 64);
          const picture = url === null ? null : codexOutputPicture({ type: "input_image", image_url: url });
          return picture === null ? null : { mediaType: picture.mediaType, bytes: new Uint8Array(Buffer.from(picture.data, "base64")) };
        }
        place += 1;
      }
    }
  }
  return null;
}
