import { remember } from "../platform/remember.ts";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { open as openHandle, type FileHandle } from "node:fs/promises";
import type { TranscriptFile } from "../platform/transcript-reader.ts";
import { codexHistorySegments } from "../agents/codex/codex.ts";
import { awaited, finish, finishAsync, MAX_IMAGE_BYTES, type Steps } from "../agents/common/codex-images.ts";
import { grokProjection } from "../agents/grok/grok.ts";
import type { AgyProjection } from "../agents/agy/agy.ts";
import { followKimiUndo } from "../agents/kimi/kimi.ts";
import { piBranchSegments } from "../agents/pi/pi-tree.ts";
import type { PiBranchSelection } from "../../../packages/protocol/pi-ask-bridge.ts";
import { copilotRootRecord } from "../agents/copilot/copilot.ts";
import { openCopilotFile } from "../agents/copilot/copilot-store.ts";
import { claudeSetting } from "./conversation-metadata.ts";
import { bindFile, ConversationReadPending, ConversationUnavailable, openBound, readBound, type RecognizedConversation, type StreamSource, TRANSCRIPT_WINDOW_BYTES } from "../agents/common/conversation-shared.ts";
import { isContextClear } from "../agents/common/transcript-records.ts";
import { omoAnswerEntry, type OmoAskState, omoAskUpdates } from "../agents/common/omo-ask.ts";
import type { TranscriptEntry } from "../agents/claude/claude-transcript.ts";
import { claudeForks, followClaudeBranch } from "./transcript-turns.ts";
import { transcriptRevisions, uncheckedGrowths, clearScans } from "./transcript-state.ts";

export const METADATA_HEAD_BYTES = 64 * 1024;

export function copilotHistoryIdentity(path: string): string {
  try {
    const fd = openCopilotFile(path);
    try {
      const stat = fstatSync(fd);
      return `${stat.dev}:${stat.ino}${transcriptGeneration(path, stat)}`;
    } finally { closeSync(fd); }
  } catch (error) {
    if (error instanceof ConversationReadPending) throw error;
    throw new ConversationUnavailable("transcript_missing");
  }
}

export interface TranscriptStream {
  /** the live file's identity: cursors from any other file are refused */
  id: string;
  files: { path: string; start: number; length: number; offset: number }[];
  length: number;
  floor: number;
  promptStarts?: number[] | undefined;
  fd?: number | undefined;
  file?: TranscriptFile | undefined;
  hidden?: [number, number][] | undefined;
  current?: () => Steps<boolean>;
  published?: { scan: object; through: number };
  seen?: { from: number; digest: bigint };
  pictures?: PictureIndex | undefined;
  version?: { key: string; mtimeMs: number; ctimeMs: number; began: number; wall: number } | undefined;
}

// In-place rewrites keep the inode.
export interface TranscriptRevision { identity: string; size: number; changed: string; generation: string; hash?: Hash | undefined; hashed: number; prefix?: { digest: string; at: number } | undefined; window?: { start: number; end: number; digests: BigUint64Array } | undefined; forced?: true }
const PREFIX_BYTES = 64 * 1024;
type RevisionStat = { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number };
function transcriptGeneration(path: string, stat: RevisionStat, checkWindow = false, read = true): string {
  const reads = revisionReads;
  const deferred = read && reads.mode === "deferred" ? reads : null;
  let wanted = false as boolean;
  const opened: RevisionOpen = deferred === null ? openRevisionNow : function* () { wanted = true; throw new Error("left to settleTranscriptRevision"); };
  const { previous, next: found } = finish(transcriptRevisionSteps(path, stat, checkWindow, read && reads.mode !== "none", opened));
  let next = found;
  if (deferred !== null && wanted) {
    deferred.unsettled = true;
    throw new Error("transcript revision left to settleTranscriptRevision");
  }
  if (read && reads.mode === "none" && next.forced !== true && previous?.identity === next.identity && next.generation === previous.generation && previous.size > 0 && next.size > (next.prefix?.at ?? previous.size)) {
    if (reads.verifiable && !uncheckedGrowths.has(path)) {
      remember(uncheckedGrowths, path, true, 64);
      throw new RevisionUnchecked();
    }
    next = reads.verifiable ? { ...next, generation: randomUUID(), forced: true } : { ...next, generation: randomUUID(), hash: undefined, hashed: 0, prefix: undefined };
  }
  if (read) uncheckedGrowths.delete(path);
  remember(transcriptRevisions, path, next, 64);
  return next.generation ? `-${next.generation}` : "";
}

let revisionReads: { mode: "inline" } | { mode: "deferred"; unsettled: boolean } | { mode: "none"; verifiable: boolean } = { mode: "inline" };

export class RevisionUnchecked extends ConversationReadPending {}

interface RevisionTarget { path: string; checkWindow: boolean; live?: () => boolean; noLinks?: boolean }

/**
 * The file `path` names as its caller authorized it, taken in the same turn of the event loop, before
 * anything awaits. The page readers follow a link, and so does this; `link` says the settle refuses it,
 * as its open does wherever an open can (O_NOFOLLOW; not Windows).
 */
export function authorizedFile(path: string, noLinks = false): { dev: number; ino: number; link: boolean } | null {
  try {
    const own = lstatSync(path);
    if (noLinks && (own.isSymbolicLink() || realpathSync(path) !== path)) return null;
    const stat = own.isSymbolicLink() ? statSync(path) : own;
    return stat.isFile() ? { dev: stat.dev, ino: stat.ino, link: own.isSymbolicLink() && constants.O_NOFOLLOW !== undefined } : null;
  } catch { return null; }
}

function stillAuthorized(path: string, authorized: ReturnType<typeof authorizedFile>): boolean {
  if (authorized === null) return false;
  try {
    const now = statSync(path);
    return now.dev === authorized.dev && now.ino === authorized.ino;
  } catch { return false; }
}

/**
 * Only `authorized` is read, through one handle: a folder on the way swapped since names another file,
 * which is refused, and bytes whose size or mtime changed while they were read record nothing.
 */
async function settleTranscriptRevision({ path, checkWindow, live }: RevisionTarget, authorized = authorizedFile(path)): Promise<void> {
  const start = transcriptRevisions.get(path);
  if (authorized === null || authorized.link) return;
  let handle: FileHandle;
  try { handle = await openHandle(path, REVISION_FLAGS); } catch { return; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== authorized.dev || stat.ino !== authorized.ino || transcriptRevisions.get(path) !== start) return;
    const file: RevisionFile = {
      stat: () => awaited(handle.stat()),
      *read(into, length, position) { return (yield* awaited(handle.read(into, 0, length, position))).bytesRead; },
      *close() {},
    };
    const { previous, next } = await finishAsync(transcriptRevisionSteps(path, stat, checkWindow, true, function* () { return file; }));
    const after = await handle.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) return;
    if (transcriptRevisions.get(path) === previous && (live?.() ?? true)) remember(transcriptRevisions, path, next, 64);
  } catch {} finally { await handle.close().catch(() => {}); }
}

/**
 * The transcript a readSettled page read reads, opened once as authorized: readStream reads it through this
 * handle. The other files a page holds (a Codex rollout before the live one) are opened bound (openBound).
 */
export let pageFile: { path: string; fd: number } | null = null;
// a link is followed, as the page readers do; O_NONBLOCK: a FIFO put there is not waited on
const PAGE_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

const REVISION_SETTLES = 3;

/**
 * `read`, a synchronous read of `target.path`, with the digests its revision check needs read through
 * the thread pool first (settleTranscriptRevision), from the file authorized as this is called. A change
 * the read meets after that is settled again, REVISION_SETTLES times at most, and the last read reads
 * nothing for its revision. Null when, after a settle, the reader no longer wants it (`live`). The read
 * answers only while the path names the authorized file before and after it. Any other file there (one
 * renamed over it, even from its own folder, or a folder on the way swapped since) may be another
 * session's, and is never read: that read is pending, for the next poll to authorize afresh. A path that
 * named no file to authorize is transcript_missing.
 */
export async function readSettled<T>(target: RevisionTarget, read: () => T): Promise<{ value: T } | null> {
  const authorized = authorizedFile(target.path, target.noLinks);
  const refuse = () => authorized === null ? new ConversationUnavailable("transcript_missing") : new ConversationReadPending();
  for (let settles = 1; ; settles++) {
    await settleTranscriptRevision(target, authorized);
    if (!(target.live?.() ?? true)) return null;
    const reads = settles < REVISION_SETTLES && authorized?.link !== true ? { mode: "deferred" as const, unsettled: false } : { mode: "none" as const, verifiable: authorized?.link !== true };
    revisionReads = reads;
    try {
      if (authorized === null || !stillAuthorized(target.path, authorized)) throw refuse();
      // the page's bytes come through one handle, the authorized file's: an open of the path itself could
      // meet a folder swapped in around that open alone, which the checks around the read never see
      let fd: number;
      try { fd = openSync(target.path, PAGE_FLAGS); } catch { throw refuse(); }
      let value: T;
      try {
        const opened = fstatSync(fd);
        if (opened.dev !== authorized.dev || opened.ino !== authorized.ino) throw refuse();
        pageFile = { path: target.path, fd };
        // any other open of it (a branch index, a projection) is held to the same file (openBound)
        value = readBound([[target.path, authorized]], read);
      } finally { pageFile = null; closeSync(fd); }
      if (!stillAuthorized(target.path, authorized)) throw refuse();
      if (reads.mode === "none" || !reads.unsettled) return { value };
    } catch (error) {
      if (reads.mode === "none" || !reads.unsettled) throw error;
    } finally { revisionReads = { mode: "inline" }; }
  }
}

function* transcriptRevisionSteps(path: string, stat: RevisionStat, checkWindow: boolean, read: boolean, opened: RevisionOpen): Steps<{ previous: TranscriptRevision | undefined; next: TranscriptRevision }> {
  const identity = `${stat.dev}:${stat.ino}`;
  const changed = `${stat.mtimeMs}:${stat.ctimeMs}`;
  const previous = transcriptRevisions.get(path);
  const same = previous !== undefined && previous.identity === identity;
  let rewritten = same && stat.size < previous.size;
  let hash = same && !rewritten ? previous.hash : undefined;
  let hashed = hash ? previous!.hashed : 0;
  // Same size, new timestamps: a rewrite, or only a touch (Claude Code sets its open session's
  // times about hourly, bytes untouched).
  if (same && stat.size === previous.size && changed !== previous.changed) {
    const now = read && hash ? (yield* hashRange(opened, path, stat, createHash("sha256"), 0, hashed)) : undefined;
    if (!now || now.copy().digest("base64") !== hash!.copy().digest("base64")) rewritten = true;
  }
  // Its first bytes must still be the ones read before (an earlier rewrite while growing would otherwise keep
  // the generation, and a same-size restore later match the extended digest). ponytail: only the first
  // 64 KiB, a growing read stays about as cheap as before; a rewrite past them while growing still
  // passes.
  let prefix = same && !rewritten ? previous.prefix : undefined;
  let head: Hash | undefined;
  if (read && prefix && stat.size > prefix.at) {
    head = yield* hashRange(opened, path, stat, createHash("sha256"), 0, Math.min(PREFIX_BYTES, prefix.at));
    if (!head || head.copy().digest("base64") !== prefix.digest) { rewritten = true; head = undefined; }
  }
  if (read && same && !rewritten && prefix === undefined && previous.size > 0 && stat.size > previous.size) rewritten = true;
  // Muse: a rewrite that also grew keeps the inode and passes the checks above, so the window last
  // read must still hold the bytes it held. ponytail: the last 16 MiB only, where the settled turns
  // come from; digest the whole log if a rewrite further back matters.
  let window = previous?.identity === identity ? previous.window : undefined;
  if (checkWindow && (window === undefined || stat.size !== previous!.size || changed !== previous!.changed)) {
    const start = Math.max(0, Math.floor((stat.size - TRANSCRIPT_WINDOW_BYTES) / WINDOW_CHUNK_BYTES) * WINDOW_CHUNK_BYTES);
    if (window !== undefined && window.end <= start) rewritten = true;
    const check = rewritten ? undefined : window;
    const from = check?.start ?? start;
    const bytes = yield* windowBytes(opened, path, stat, from);
    const digests = bytes && chunkDigests(bytes);
    if (check && (!digests || !sameOverlap(check, from, bytes!, digests))) rewritten = true;
    const kept = digests?.slice((start - from) / WINDOW_CHUNK_BYTES);
    window = kept?.length ? { start, end: stat.size, digests: kept } : undefined;
  }
  if (rewritten || stat.size > TRANSCRIPT_WINDOW_BYTES) { hash = undefined; hashed = 0; }
  if (read && stat.size <= TRANSCRIPT_WINDOW_BYTES && (hash === undefined || hashed < stat.size)) {
    hash = yield* hashRange(opened, path, stat, hash?.copy() ?? createHash("sha256"), hash === undefined ? 0 : hashed, stat.size);
    hashed = hash ? stat.size : 0;
  }
  if (rewritten) { prefix = undefined; head = undefined; }
  if (read && prefix?.at !== stat.size) {
    const checked = head ? Math.min(PREFIX_BYTES, prefix!.at) : 0;
    const to = Math.min(PREFIX_BYTES, stat.size);
    head = checked === to ? head : yield* hashRange(opened, path, stat, head ?? createHash("sha256"), checked, to);
    prefix = head ? { digest: head.digest("base64"), at: stat.size } : undefined;
  }
  const generation = rewritten ? randomUUID() : previous?.identity === identity ? previous.generation : "";
  const forced = !read && same && !rewritten && previous.forced === true;
  return { previous, next: forced ? { identity, size: stat.size, changed, generation, hash, hashed, prefix, window, forced } : { identity, size: stat.size, changed, generation, hash, hashed, prefix, window } };
}

interface RevisionFile {
  stat(): Steps<Stats>;
  read(into: Buffer, length: number, position: number): Steps<number>;
  close(): Steps<void>;
}
type RevisionOpen = (path: string) => Steps<RevisionFile>;
// O_NOFOLLOW: a link put in the transcript's place is refused, as the other transcript readers do;
// O_NONBLOCK: a FIFO put there is not waited on
const REVISION_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
function* openRevisionNow(path: string): Steps<RevisionFile> {
  const fd = openSync(path, REVISION_FLAGS);
  return {
    *stat() { return fstatSync(fd); },
    *read(into, length, position) { return readSync(fd, into, 0, length, position); },
    *close() { closeSync(fd); },
  };
}

function* hashRange(opened: RevisionOpen, path: string, stat: { dev: number; ino: number }, hash: Hash, from: number, to: number): Steps<Hash | undefined> {
  const unchanged = (now: Stats): boolean => now.isFile() && now.dev === stat.dev && now.ino === stat.ino && now.size >= to;
  try {
    const file = yield* opened(path);
    try {
      if (!unchanged(yield* file.stat())) return undefined;
      const chunk = Buffer.allocUnsafe(Math.min(Math.max(to - from, 0), 64 * 1024));
      for (let at = from; at < to;) {
        const read = yield* file.read(chunk, Math.min(chunk.length, to - at), at);
        if (read <= 0) return undefined;
        hash.update(chunk.subarray(0, read));
        at += read;
      }
      return unchanged(yield* file.stat()) ? hash : undefined;
    } finally { yield* file.close(); }
  } catch { return undefined; }
}

function* windowBytes(opened: RevisionOpen, path: string, stat: { dev: number; ino: number; size: number }, from: number): Steps<Buffer | null> {
  const unchanged = (now: Stats): boolean => now.isFile() && now.dev === stat.dev && now.ino === stat.ino && now.size >= stat.size;
  try {
    const file = yield* opened(path);
    try {
      if (!unchanged(yield* file.stat())) return null;
      const bytes = Buffer.allocUnsafe(stat.size - from);
      for (let got = 0; got < bytes.length;) {
        const read = yield* file.read(bytes.subarray(got), bytes.length - got, from + got);
        if (read <= 0) return null;
        got += read;
      }
      return unchanged(yield* file.stat()) ? bytes : null;
    } finally { yield* file.close(); }
  } catch { return null; }
}

export function transcriptStream(source: StreamSource, path: string, stat: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }, codexHome: string, projection?: AgyProjection | PiBranchSelection, fd?: number, leased = false): TranscriptStream {
  const agy = projection && "segments" in projection ? projection : undefined;
  const selection = projection && "leaf" in projection ? projection : undefined;
  const grok = source === "grok-transcript" ? grokProjection(path, stat) : null;
  const branch = (source === "pi-transcript" || source === "cmd-transcript") ? piBranchSegments(path, stat.size, selection?.leaf) : null;
  if ((source === "pi-transcript" || source === "cmd-transcript") && branch === null) throw new ConversationUnavailable("branch_unreadable");
  const segments: { path: string; start: number; end: number }[] = source === "codex-transcript"
    ? codexHistorySegments(path, codexHome).map((segment) => {
      // each earlier rollout is read as the file it was when its chain was resolved (readStream)
      if (segment.identity) bindFile(segment.path, segment.identity);
      return { path: segment.path, start: 0, end: segment.end };
    })
    : grok !== null ? grok.segments.map((segment) => ({ path, ...segment }))
    : agy ? agy.segments.map((segment) => ({ path, ...segment }))
    : branch !== null ? branch.map((segment) => ({ path, start: segment.start, end: segment.end }))
    : [{ path, start: 0, end: stat.size }];
  const files: TranscriptStream["files"] = [];
  let stream = 0;
  for (const segment of segments) {
    const end = segment.path === path ? Math.min(segment.end, stat.size) : segment.end;
    const length = end - segment.start;
    if (length <= 0) continue;
    files.push({ path: segment.path, start: stream, length, offset: segment.start });
    stream += length;
  }
  // A pi branch is laid out from one file, so its layout stands in for that chain: /tree
  // moves the conversation to other bytes while the file, its inode and its size all stay
  // put.
  let chain = "";
  if (grok !== null) {
    chain = `-grok-${createHash("sha256").update(path).digest("base64url").slice(0, 10)}-${grok.revision}`;
  } else if (agy) {
    chain = `-agy-${agy.revision}`;
  } else if (branch !== null) {
    const layout = files.map((file, at) => (at === files.length - 1 ? `${file.offset}` : `${file.offset}\0${file.length}`)).join("\n");
    chain = `-${createHash("sha256").update(selection ? `${selection.generation}\0${layout}` : layout).digest("base64url").slice(0, 10)}`;
  } else if (source === "codex-transcript") {
    const earlier = files.slice(0, -1).map((file) => {
      const identity = statSync(file.path, { throwIfNoEntry: false });
      return `${file.path}\0${file.length}\0${identity ? `${identity.dev}:${identity.ino}` : "-"}`;
    });
    chain = earlier.length === 0 ? "" : `-${createHash("sha256").update(earlier.join("\n")).digest("base64url").slice(0, 10)}`;
  }
  const version = source === "claude-transcript"
    ? { key: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, began: performance.now(), wall: Date.now() } : undefined;
  return { id: `${stat.dev.toString(36)}-${stat.ino.toString(36)}${chain}${transcriptGeneration(path, stat, source === "muse-transcript", !leased)}`, files, length: stream, floor: 0, promptStarts: grok?.promptStarts ?? agy?.promptStarts, fd, version };
}

export function readStreamInto(stream: TranscriptStream, from: number, to: number, into: Buffer): Buffer {
  let length = 0;
  for (const file of stream.files) {
    const low = Math.max(from, file.start);
    const high = Math.min(to, file.start + file.length);
    if (low >= high) continue;
    const held = stream.fd ?? (pageFile?.path === file.path ? pageFile.fd : undefined);
    const fd = held ?? openBound(file.path);
    try { length += readSync(fd, into, length, high - low, file.offset + (low - file.start)); }
    finally { if (held === undefined) closeSync(fd); }
  }
  const bytes = into.subarray(0, length);
  for (const [start, end] of stream.hidden ?? []) {
    const low = Math.max(start, from) - from;
    const high = Math.min(end, to, from + bytes.length) - from;
    for (let index = low; index < high; index += 1) if (bytes[index] !== 0x0a) bytes[index] = 0x20;
  }
  return bytes;
}

export function readStream(stream: TranscriptStream, from: number, to: number): Buffer {
  const chunks: Buffer[] = [];
  for (const file of stream.files) {
    const low = Math.max(from, file.start);
    const high = Math.min(to, file.start + file.length);
    if (low >= high) continue;
    const held = stream.fd ?? (pageFile?.path === file.path ? pageFile.fd : undefined);
    const fd = held ?? openBound(file.path);
    try {
      const buffer = Buffer.alloc(high - low);
      chunks.push(buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, file.offset + (low - file.start))));
    } finally {
      if (held === undefined) closeSync(fd);
    }
  }
  return hideOffBranch(stream, chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks), from, to);
}

/**
 * What one window holds comes in the lease's own buffer, not a new one: it holds only
 * until the next read of the stream, and every reader here takes it in (decodes, copies or digests
 * it) before it reads on.
 */
export function* streamBytes(stream: TranscriptStream, from: number, to: number): Steps<Buffer> {
  const file = stream.file;
  if (file === undefined) return readStream(stream, from, to);
  const within = stream.files.filter((segment) => Math.max(from, segment.start) < Math.min(to, segment.start + segment.length));
  if (within.length === 1 && to - from <= LEASE_WINDOW_BYTES) {
    const [segment] = within;
    const low = Math.max(from, segment!.start);
    const bytes = yield* awaited(file.window(segment!.offset + (low - segment!.start), Math.min(to, segment!.start + segment!.length) - low));
    return hideOffBranch(stream, bytes, from, to);
  }
  return yield* awaited((async () => {
    const chunks: Buffer[] = [];
    for (const segment of stream.files) {
      const low = Math.max(from, segment.start);
      const high = Math.min(to, segment.start + segment.length);
      if (low >= high) continue;
      // Each is read straight into its place, not into the lease's window to be copied out (a range of 16 MiB
      // was copied whole)
      const buffer = Buffer.allocUnsafe(high - low);
      let got = 0;
      while (got < buffer.length) {
        const length = Math.min(LEASE_WINDOW_BYTES, buffer.length - got);
        const read = await file.read(segment.offset + (low - segment.start) + got, length, buffer.subarray(got, got + length));
        got += read.length;
        if (read.length < length) break;
      }
      chunks.push(buffer.subarray(0, got));
    }
    return hideOffBranch(stream, chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks), from, to);
  })());
}
const LEASE_WINDOW_BYTES = 1024 * 1024;

function hideOffBranch(stream: TranscriptStream, bytes: Buffer, from: number, to: number): Buffer {
  for (const [start, end] of stream.hidden ?? []) {
    const low = Math.max(start, from) - from;
    const high = Math.min(end, to, from + bytes.length) - from;
    for (let index = low; index < high; index += 1) if (bytes[index] !== 0x0a) bytes[index] = 0x20;
  }
  return bytes;
}

const SETTING_TYPES = ['"model_change"', '"thinking_level_change"'];
const COPILOT_SETTING_TYPES = ['"session.model_change"', '"session.resume"'];
const KIMI_SETTING_TYPES = ['"llm.request"'];
export type SettingType = "model_change" | "thinking_level_change" | "copilot_model" | "copilot_effort" | "kimi_request";
/**
 * Claude names its model and effort on every answer, and a /rewind can leave any of them off the
 * branch, so each field keeps every record that set it since the last clear (where it lies, as
 * `branch.answers` does) and a small line that sets the same value again, shared while it repeats.
 */
export type ClaudeSettings = Record<"model" | "effort", { line: string; start: number; end: number }[]>;
export interface OmoAskIndex { open: Map<string, OmoAskState>; events: { at: number; kind: "open" | "cancelled" | "close"; id: string }[] }

export interface PictureIndex { at: Map<string, IndexedPicture>; loose: UuidMarks; blind: number | null; unread: [number, number][]; bytes: PictureBytes; vouched: ({ key: string } & PictureRead) | null }
export interface PictureRead { began: number; wall: number }
export interface PictureBytes { from: number; hashed: number; digest: bigint; pending: Uint8Array; through: number }
const PICTURE_DIGEST_BYTES = 64 * 1024;
export interface IndexedPicture { start: number; end: number }

interface UuidMarks { table: Uint32Array; count: number; log: Uint32Array; logged: number; read: number; full: boolean }
const MARKS_FOLD_AFTER = 64;
/**
 * The most marks kept: a log of 512 KiB, or a table of 1 MiB at most half full. 128 Ki records the
 * branch does not follow since a /clear is about 25 MB of sidechain records at the least (each is
 * some 200 bytes); past them a picture's record is searched for, as main searches for every one.
 */
const MARKS_LIMIT = 128 * 1024;
const uuidMark = (uuid: string): number => Bun.hash.xxHash32(uuid) || 1;
function marked(marks: UuidMarks, mark: number): boolean {
  const last = marks.table.length - 1;
  for (let slot = mark & last; marks.table.length > 0 && marks.table[slot] !== 0; slot = (slot + 1) & last) if (marks.table[slot] === mark) return true;
  if (marks.logged === 0) return false;
  const seen = marks.log.subarray(0, marks.logged).includes(mark);
  marks.read += marks.logged;
  if (marks.read >= MARKS_FOLD_AFTER * marks.logged) {
    for (const logged of marks.log.subarray(0, marks.logged)) putMark(marks, logged);
    marks.logged = 0;
    marks.read = 0;
  }
  return seen;
}
function markUuid(marks: UuidMarks, mark: number): void {
  if (marks.full) return;
  if (marks.logged + marks.count >= MARKS_LIMIT) {
    Object.assign(marks, { table: new Uint32Array(0), count: 0, log: new Uint32Array(0), logged: 0, read: 0, full: true });
    return;
  }
  if (marks.logged === marks.log.length) {
    const log = new Uint32Array(Math.min(MARKS_LIMIT, Math.max(1024, marks.log.length * 2)));
    log.set(marks.log);
    marks.log = log;
  }
  marks.log[marks.logged++] = mark;
}
function putMark(marks: UuidMarks, mark: number): void {
  if ((marks.count + 1) * 2 > marks.table.length) {
    const old = marks.table;
    marks.table = new Uint32Array(Math.max(1024, old.length * 2));
    marks.count = 0;
    for (const kept of old) if (kept !== 0) putMark(marks, kept);
  }
  const last = marks.table.length - 1;
  let slot = mark & last;
  for (; marks.table[slot] !== 0; slot = (slot + 1) & last) if (marks.table[slot] === mark) return;
  marks.table[slot] = mark;
  marks.count += 1;
}
const noPictures = (from: number, stream: TranscriptStream): PictureIndex => ({
  at: new Map(), loose: { table: new Uint32Array(0), count: 0, log: new Uint32Array(0), logged: 0, read: 0, full: false }, blind: null, unread: [],
  bytes: { from, hashed: from, digest: 0n, pending: new Uint8Array(0), through: from },
  vouched: stream.version ? { key: stream.version.key, began: performance.now(), wall: Date.now() } : null,
});
export const pieceEnd = (at: number): number => (Math.floor(at / PICTURE_DIGEST_BYTES) + 1) * PICTURE_DIGEST_BYTES;
function digestPictureBytes(bytes: PictureBytes, data: Uint8Array, at: number): void {
  const skip = bytes.through - at;
  if (skip >= data.length) return;
  // a gap would leave bytes undigested: what follows it is never vouched for
  if (skip < 0) { bytes.through = Number.POSITIVE_INFINITY; return; }
  let rest = data.subarray(skip);
  let pending = bytes.pending;
  for (let need = pieceEnd(bytes.hashed) - bytes.hashed - pending.length; rest.length >= need; need = PICTURE_DIGEST_BYTES) {
    bytes.digest = Bun.hash.xxHash3(pending.length > 0 ? Buffer.concat([pending, rest.subarray(0, need)]) : rest.subarray(0, need), bytes.digest);
    bytes.hashed = pieceEnd(bytes.hashed);
    pending = new Uint8Array(0);
    rest = rest.subarray(need);
  }
  bytes.pending = Buffer.concat([pending, rest]);
  bytes.through = bytes.hashed + bytes.pending.length;
}

function mayBeUnread(line: Buffer): boolean {
  if (line.length > PICTURE_TEXT_BYTES) return true;
  const longest = SHAPE_STRING_BYTES + 64;
  if (line.length * (longest / SHAPE_STRING_BYTES) <= SHAPE_MAX_BYTES) return false;
  let shape = line.length;
  let slash = line.indexOf(0x5c);
  for (let open = line.indexOf(0x22); open !== -1; open = line.indexOf(0x22, open)) {
    let at = open + 1;
    for (;;) {
      const quote = line.indexOf(0x22, at);
      if (quote === -1) return shape > SHAPE_MAX_BYTES;
      if (slash !== -1 && slash < at) slash = line.indexOf(0x5c, at);
      if (slash === -1 || quote < slash) { at = quote; break; }
      at = slash + (line[slash + 1] === 0x75 ? 6 : 2);
    }
    const length = at - open - 1;
    if (length >= SHAPE_STRING_BYTES) shape += longest - length;
    open = at + 1;
  }
  return shape > SHAPE_MAX_BYTES;
}

function holdsPicture(block: unknown): boolean {
  const part = block as { type?: unknown; content?: unknown } | null;
  return part?.type === "image" || (part?.type === "tool_result" && Array.isArray(part.content) && part.content.some((inner) => (inner as { type?: unknown } | null)?.type === "image"));
}

function notePicture(index: PictureIndex, ends: Map<string, number>, known: number, parsed: unknown, line: Buffer, start: number, newline: number): void {
  if (index.loose.full) return;
  const entry = parsed as TranscriptEntry | null | undefined;
  if (entry === null || typeof entry !== "object" || typeof entry.uuid !== "string") return;
  const followed = ends.get(entry.uuid) === newline + 1;
  const picture = index.blind === null && entry.type === "user" && !entry.isMeta && !entry.isCompactSummary
    && Array.isArray(entry.message?.content) && entry.message.content.some(holdsPicture);
  if (followed && !picture) return;
  const mark = uuidMark(entry.uuid);
  const before = picture && ((followed ? ends.size === known : ends.has(entry.uuid)) || marked(index.loose, mark));
  if (!followed) markUuid(index.loose, mark);
  if (!picture || before) return;
  index.at.set(entry.uuid, { start, end: newline });
}

function keepClaudeSetting(settings: ClaudeSettings, entry: unknown, start: number, end: number): void {
  const set = claudeSetting(entry);
  const keep = (field: keyof ClaudeSettings, line: string): void => {
    const last = settings[field].at(-1);
    settings[field].push({ line: last?.line === line ? last.line : line, start, end });
  };
  if (set.model !== undefined) keep("model", JSON.stringify({ type: "assistant", message: { model: set.model } }));
  if (set.effort !== undefined) keep("effort", JSON.stringify({ type: "assistant", effort: set.effort }));
}

export function mergedRanges(ranges: readonly [number, number][]): [number, number][] {
  const merged: [number, number][] = [];
  for (const [low, high] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last !== undefined && low <= last[1]) last[1] = Math.max(last[1], high);
    else merged.push([low, high]);
  }
  return merged;
}

export function countBefore<T>(items: readonly T[], value: (item: T) => number, bound: number): number {
  let low = 0, high = items.length;
  while (low < high) { const middle = (low + high) >> 1; if (value(items[middle]!) < bound) low = middle + 1; else high = middle; }
  return low;
}
const CLAUDE_CARRY_BYTES = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 1024 * 1024;
const OMO_CARRY_BYTES = 4 * 1024 * 1024;
export function applyHistoryBoundary(path: string, stream: TranscriptStream, source: RecognizedConversation["source"]): void {
  finish(applyHistoryBoundarySteps(path, stream, source, false));
}

export function* applyHistoryBoundarySteps(path: string, stream: TranscriptStream, source: RecognizedConversation["source"], apart: boolean, fresh = false): Steps<void> {
  if (source === "codex-transcript" || source === "grok-transcript" || source === "agy-transcript" || source === "muse-transcript" || source === "letta-transcript") return;
  const previous = clearScans.get(path);
  const previousScanned = previous?.scanned;
  let scan = fresh ? undefined : previous;
  if (!scan || scan.id !== stream.id || scan.source !== source || scan.scanned > stream.length || (yield* bytesBeforeSteps(stream, scan.scanned)) !== scan.tail) {
    scan = { id: stream.id, source, scanned: 0, floor: 0, tail: "", settings: {}, ...(source === "claude-transcript" ? { branch: { last: null, ends: new Map(), answers: [], forks: [] }, claude: { model: [], effort: [] }, pictures: noPictures(0, stream) } : {}), ...(source === "kimi-transcript" ? { undo: { anchors: [], undone: [] } } : {}), ...(source === "omo-transcript" ? { omoAsks: { open: new Map<string, OmoAskState>(), events: [] } } : {}) };
  } else if (apart) scan = structuredClone(scan);
  const branch = scan.branch;
  let position = scan.scanned;
  let carry = Buffer.alloc(0);
  let skipping = false;
  let judged = 0;
  if (stream.seen) stream.seen = { from: position, digest: 0n };
  const isClear = (line: Buffer): boolean => {
    if (!line.includes(source === "claude-transcript" ? "/clear" : "context_clear")) return false;
    try { return isContextClear(JSON.parse(line.toString("utf8")), source); } catch { return false; }
  };
  while (position < stream.length) {
    const end = Math.min(stream.length, position + TRANSCRIPT_WINDOW_BYTES);
    const read = yield* streamBytes(stream, position, end);
    if (stream.seen) stream.seen.digest = Bun.hash.xxHash3(read, stream.seen.digest);
    const bytes = Buffer.concat([carry, read]);
    const base = position - carry.length;
    let offset = 0;
    for (let newline = bytes.indexOf(0x0a); newline !== -1; newline = bytes.indexOf(0x0a, offset)) {
      const line = bytes.subarray(offset, newline);
      if (!skipping && isClear(line)) {
        scan.floor = base + offset;
        if (scan.claude) scan.claude = { model: [], effort: [] };
        // what lies before the /clear is never judged
        if (scan.pictures) scan.pictures = noPictures(base + offset, stream);
        if (scan.omoAsks) scan.omoAsks = { open: new Map<string, OmoAskState>(), events: [] };
      }
      else if (!skipping && source !== "claude-transcript" && (source === "copilot-transcript" ? COPILOT_SETTING_TYPES : source === "kimi-transcript" ? KIMI_SETTING_TYPES : SETTING_TYPES).some((type) => line.includes(type))) {
        try {
          const entry: unknown = JSON.parse(line.toString("utf8"));
          const type = entry !== null && typeof entry === "object" && "type" in entry ? entry.type : null;
          if (source === "copilot-transcript") {
            if ((type === "session.model_change" || type === "session.resume") && copilotRootRecord(entry)) {
              const data = entry !== null && typeof entry === "object" && "data" in entry ? entry.data : null;
              if (data !== null && typeof data === "object" && !Array.isArray(data)) {
                const model = type === "session.model_change" ? "newModel" in data ? data.newModel : null
                  : "selectedModel" in data ? data.selectedModel : null;
                const setting = { offset: base + offset, end: base + newline, line: line.toString("utf8") };
                if (typeof model === "string" && model.trim() && !model.startsWith("<")) scan.settings.copilot_model = setting;
                if ("reasoningEffort" in data) scan.settings.copilot_effort = setting;
              }
            }
          } else if (source === "kimi-transcript") {
            // Kimi names the model and effort on each request; a compaction's own request is not the chat's
            if (type === "llm.request" && (entry as { kind?: unknown }).kind !== "compaction") scan.settings.kimi_request = { offset: base + offset, end: base + newline, line: line.toString("utf8") };
          } else if (type === "model_change" || type === "thinking_level_change") {
            scan.settings[type] = { offset: base + offset, end: base + newline, line: line.toString("utf8") };
          }
        } catch {}
      }
      if (branch) {
        if (skipping) branch.last = null;
        else {
          const known = branch.ends.size;
          const entry = followClaudeBranch(branch, line, base + offset, base + newline + 1, scan.floor);
          if (entry !== undefined && scan.claude) keepClaudeSetting(scan.claude, entry, base + offset, base + newline);
          if (entry !== undefined && scan.pictures) notePicture(scan.pictures, branch.ends, known, entry, line, base + offset, base + newline);
        }
      }
      if (!skipping && scan.undo) followKimiUndo(scan.undo, line, base + offset, base + newline + 1);
      if (!skipping && scan.omoAsks) {
        const mayOpen = line.includes("ask_user_question") || line.includes("request_user_input") || line.includes("ask-user:");
        const mayClose = scan.omoAsks.open.size > 0 && (line.includes("toolResult") || line.includes("[Answer to question "));
        if (mayOpen || mayClose) {
          try {
            const entry: unknown = JSON.parse(line.toString("utf8"));
            const { open, close } = omoAskUpdates(entry);
            for (const item of open) {
              scan.omoAsks.open.set(item.id, item.state);
              scan.omoAsks.events.push({ at: base + offset, kind: item.state, id: item.id });
            }
            for (const id of close) {
              if (scan.omoAsks.open.delete(id)) scan.omoAsks.events.push({ at: base + offset, kind: "close", id });
            }
            if (scan.omoAsks.open.size > 0) {
              const answered = omoAnswerEntry(entry, scan.omoAsks.open);
              if (answered !== null && scan.omoAsks.open.delete(answered.id)) {
                scan.omoAsks.events.push({ at: base + offset, kind: "close", id: answered.id });
              }
            }
          } catch {}
        }
      }
      if (!skipping && scan.pictures && mayBeUnread(line)) scan.pictures.unread.push([base + offset, base + newline]);
      skipping = false;
      offset = newline + 1;
      scan.scanned = base + offset;
      if (++judged % RECORDS_PER_STEP === 0) yield;
    }
    if (scan.pictures) digestPictureBytes(scan.pictures.bytes, bytes, base);
    carry = bytes.subarray(offset);
    if (carry.length > (branch ? CLAUDE_CARRY_BYTES : scan.omoAsks ? OMO_CARRY_BYTES : METADATA_HEAD_BYTES)) {
      if (scan.pictures && scan.pictures.blind === null) scan.pictures.blind = base + offset;
      // a user's message (Kimi names a record's type and a message's role first) may be a prompt: an
      // /undo counting back over it would take back another
      if (scan.undo && carry.subarray(0, 512).includes('"context.append_message"') && carry.subarray(0, 512).includes('"role":"user"')) scan.undo.anchors = [];
      if (scan.omoAsks && scan.omoAsks.open.size > 0) {
        const prefix = carry.subarray(0, 1024).toString("utf8");
        const framed = /\[Answer to question ([^\]\r\n"\\]+)\\n/.exec(prefix)?.[1];
        if (framed !== undefined && !prefix.includes('"inputSource":"interactive"') && !prefix.includes('"inputSource":"person"') && scan.omoAsks.open.delete(framed)) {
          scan.omoAsks.events.push({ at: base + offset, kind: "close", id: framed });
        }
      }
      carry = Buffer.alloc(0);
      skipping = true;
    }
    position = end;
    if (position < stream.length) yield;
  }
  scan.tail = yield* bytesBeforeSteps(stream, scan.scanned);
  stream.pictures = scan.pictures;
  const kept = () => clearScans.get(path) === previous && previous?.scanned === previousScanned;
  if (!apart || (kept() && (stream.current === undefined || ((yield* stream.current()) && kept())))) {
    remember(clearScans, path, scan, 32);
    if (apart) stream.published = { scan, through: scan.scanned };
  }
  stream.floor = !skipping && carry.length > 0 && isClear(carry) ? stream.length - carry.length : scan.floor;
  if (stream.floor > 0) stream.id += `-clear-${stream.floor.toString(36)}`;
  let undone = scan.undo?.undone ?? [];
  if (scan.undo && !skipping && carry.length > 0) {
    const final = { anchors: [...scan.undo.anchors], undone: [...undone] };
    followKimiUndo(final, carry, stream.length - carry.length, stream.length);
    undone = final.undone;
  }
  const forks = branch ? claudeForks(branch) : undone;
  const hidden = forks.filter(([, end]) => end > stream.floor);
  if (hidden.length > 0) {
    stream.hidden = hidden;
    stream.id += `-fork-${hidden.length}-${hidden.at(-1)![1].toString(36)}`;
  }
}

export function bytesBefore(stream: TranscriptStream, offset: number): string {
  return readStream(stream, Math.max(0, offset - 64), offset).toString("latin1");
}

function* bytesBeforeSteps(stream: TranscriptStream, offset: number): Steps<string> {
  return (yield* streamBytes(stream, Math.max(0, offset - 64), offset)).toString("latin1");
}
const WINDOW_CHUNK_BYTES = 64 * 1024;
export const windowStart = (size: number): number => size <= TRANSCRIPT_WINDOW_BYTES ? 0
  : Math.ceil((size - TRANSCRIPT_WINDOW_BYTES) / WINDOW_CHUNK_BYTES) * WINDOW_CHUNK_BYTES;
export function chunkDigests(bytes: Buffer): BigUint64Array {
  const digests = new BigUint64Array(Math.ceil(bytes.length / WINDOW_CHUNK_BYTES));
  for (let index = 0; index < digests.length; index++) {
    digests[index] = BigInt(Bun.hash.xxHash3(bytes.subarray(index * WINDOW_CHUNK_BYTES, (index + 1) * WINDOW_CHUNK_BYTES)));
  }
  return digests;
}
export function sameOverlap(before: { start: number; end: number; digests: BigUint64Array }, start: number, bytes: Buffer, digests: BigUint64Array): boolean {
  for (let at = start; at < before.end; at += WINDOW_CHUNK_BYTES) {
    const end = Math.min(at + WINDOW_CHUNK_BYTES, before.end);
    const now = end - at === WINDOW_CHUNK_BYTES ? digests[(at - start) / WINDOW_CHUNK_BYTES]
      : BigInt(Bun.hash.xxHash3(bytes.subarray(at - start, end - start)));
    if (before.digests[(at - before.start) / WINDOW_CHUNK_BYTES] !== now) return false;
  }
  return true;
}

export const SHAPE_STRING_BYTES = 1024;
/** The most of one record's shape the endpoint holds: past it the record is not judged, and nothing it could decide is served. */
export const SHAPE_MAX_BYTES = 4 * 1024 * 1024;
export const PICTURE_TEXT_BYTES = Math.floor((MAX_IMAGE_BYTES + 3) * 4 / 3);

/**
 * `read`, a lookup for an image or tool output, with the file `path` names now bound (readBound): null
 * where it names none, or where an open in the lookup finds another file there.
 */
export function readAuthorized<T>(path: string, read: () => T | null): T | null {
  const authorized = authorizedFile(path);
  if (authorized === null) return null;
  try { return readBound([[path, authorized]], read); }
  catch (error) { if (error instanceof ConversationReadPending) return null; throw error; }
}

export const RECORDS_PER_STEP = 32;
