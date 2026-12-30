import { remember } from "../platform/remember.ts";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { open as openHandle, type FileHandle } from "node:fs/promises";
import type { TranscriptFile } from "../platform/transcript-reader.ts";
import { codexHistorySegments } from "../agents/codex/codex.ts";
import { awaited, finish, finishAsync, MAX_IMAGE_BYTES, type Steps } from "../agents/common/codex-images.ts";
import { grokProjection } from "../agents/grok/grok.ts";
import type { AgyProjection } from "../agents/agy/agy.ts";
import { piBranchSegments } from "../agents/pi/pi-tree.ts";
import type { PiBranchSelection } from "../../../packages/protocol/pi-ask-bridge.ts";
import { claudeSetting } from "./conversation-metadata.ts";
import { bindFile, ConversationReadPending, ConversationUnavailable, openBound, readBound, type RecognizedConversation, type StreamSource, TRANSCRIPT_WINDOW_BYTES } from "../agents/common/conversation-shared.ts";
import { HISTORY_IDS_KEPT } from "../agents/common/history-kept.ts";
import { isContextClear } from "../agents/common/transcript-records.ts";
import { omoAnswerEntry, type OmoAskState, omoAskUpdates } from "../agents/common/omo-ask.ts";
import type { TranscriptEntry } from "../agents/claude/claude-transcript.ts";
import { claudeForks, followClaudeBranch } from "./transcript-turns.ts";
import { transcriptRevisions, uncheckedGrowths, clearScans } from "./transcript-state.ts";
import { createKeyedTurns, createTurns } from "./scan-turns.ts";

export const METADATA_HEAD_BYTES = 64 * 1024;

export interface TranscriptStream {
  /** the live file's identity: cursors from any other file are refused */
  id: string;
  files: { path: string; start: number; length: number; offset: number }[];
  length: number;
  floor: number;
  promptStarts?: number[] | undefined;
  fd?: number | undefined;
  file?: Pick<TranscriptFile, "window" | "read"> | undefined;
  /** Awaited before each window the scan reads: false ends it there, as if the file ended there. */
  turn?: () => Promise<boolean>;
  hidden?: [number, number][] | undefined;
  current?: () => Steps<boolean>;
  published?: { scan: BoundaryScan; through: number };
  /** An apart scan left unkept, as the file changed under it or it went on from another: kept (keepScan) once what it read is vouched for. */
  unkept?: { scan: BoundaryScan; previous: BoundaryScan | undefined; previousScanned: number | undefined };
  seen?: { from: number; digest: bigint };
  pictures?: PictureIndex | undefined;
  /** What `pictures` was built from as this read left it: a page read goes on from the kept index in place, also while a lookup is under way. */
  pictureBytes?: PictureBytes | undefined;
  /** Where the picture's record starts, when `pictures` led to it. Unset: it was searched for. */
  decidedFrom?: number | undefined;
  /** The file no longer holds the bytes `pictures` was built from. */
  rewritten?: boolean;
  version?: { key: string; mtimeMs: number; ctimeMs: number; began: number; wall: number } | undefined;
}

// In-place rewrites keep the inode.
export interface TranscriptRevision { identity: string; size: number; changed: string; generation: string; hash?: Hash | undefined; hashed: number; prefix?: { digest: string; at: number } | undefined; forced?: true }
const PREFIX_BYTES = 64 * 1024;
type RevisionStat = { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number };
function transcriptGeneration(path: string, stat: RevisionStat, read = true): string {
  const reads = revisionReads;
  const deferred = read && reads.mode === "deferred" ? reads : null;
  let wanted = false as boolean;
  const opened: RevisionOpen = deferred === null ? openRevisionNow : function* () { wanted = true; throw new Error("left to settleTranscriptRevision"); };
  const { previous, next: found } = finish(transcriptRevisionSteps(path, stat, read && reads.mode !== "none", opened));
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
  remember(transcriptRevisions, path, next, HISTORY_IDS_KEPT);
  return next.generation ? `-${next.generation}` : "";
}

let revisionReads: { mode: "inline" } | { mode: "deferred"; unsettled: boolean } | { mode: "none"; verifiable: boolean } = { mode: "inline" };

export class RevisionUnchecked extends ConversationReadPending {}

/** `source`: the read is a page of that agent's transcript, whose boundary scan is brought up to date first (scanAhead), until `signal` aborts. */
interface RevisionTarget { path: string; live?: () => boolean; noLinks?: boolean; source?: StreamSource; signal?: AbortSignal | undefined }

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
async function settleTranscriptRevision({ path, live }: RevisionTarget, authorized = authorizedFile(path)): Promise<void> {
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
    const { previous, next } = await finishAsync(transcriptRevisionSteps(path, stat, true, function* () { return file; }));
    const after = await handle.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) return;
    if (transcriptRevisions.get(path) === previous && (live?.() ?? true)) remember(transcriptRevisions, path, next, HISTORY_IDS_KEPT);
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
    // the file may have grown, or changed, while it was scanned
    for (let scans = 0; scans < REVISION_SETTLES && (await scanAhead(target, authorized)); scans++) await settleTranscriptRevision(target, authorized);
    if (!(target.live?.() ?? true) || target.signal?.aborted) return null;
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

/** The window a scan reads, and the longest file whose revision is told by a digest of the whole. */
let scanWindowBytes = TRANSCRIPT_WINDOW_BYTES;
export function scanWindowForTests(bytes: number): () => void {
  const was = scanWindowBytes;
  scanWindowBytes = bytes;
  return () => { scanWindowBytes = was; };
}

/** Whether the file still holds what the scan of `stream` read of it, digested in the windows it was read in, each in its turn. */
export function* seenBytesStandSteps(stream: TranscriptStream): Steps<boolean> {
  const raw = { ...stream, hidden: undefined };
  let digest = 0n;
  for (let position = stream.seen!.from; position < stream.length; position += scanWindowBytes) {
    if (stream.turn) yield* awaited(stream.turn());
    digest = Bun.hash.xxHash3(yield* streamBytes(raw, position, Math.min(stream.length, position + scanWindowBytes)), digest);
    yield;
  }
  return digest === stream.seen!.digest;
}

/** The agents whose page read scans the whole file for its boundary and lays it out as it is written (transcriptStream). */
const SCANNED_AHEAD = new Set<StreamSource | undefined>(["claude-transcript", "omp-transcript", "omo-transcript"]);
/** A page read scans this much itself, in one go. */
let scanAheadBytes = 1024 * 1024;
export function scanAheadForTests(bytes: number): () => void {
  const was = scanAheadBytes;
  scanAheadBytes = bytes;
  return () => { scanAheadBytes = was; };
}
export const scanTurn = createKeyedTurns();
const windowTurns = createTurns();

/**
 * Brings the kept boundary scan of `path` up to the size its revision was settled at, in steps that let everything else
 * run between them: a page read, which is one step, then scans only what came since. Several gigabytes read in that one
 * step held every terminal for as long. The rules are the page's own (applyHistoryBoundarySteps), and so is what
 * says whether the scan may be gone on from: the file's id, its revision and the bytes where the scan ended. A scan no
 * longer wanted ends with its window and keeps what it read. False when there was nothing to do.
 */
async function scanAhead({ path, source, live, signal }: RevisionTarget, authorized: ReturnType<typeof authorizedFile>): Promise<boolean> {
  if (authorized === null || authorized.link || source === undefined || !SCANNED_AHEAD.has(source)) return false;
  const wanted = (): boolean => (live?.() ?? true) && signal?.aborted !== true;
  const unread = (): { stream: TranscriptStream; revision: TranscriptRevision } | null => {
    const revision = transcriptRevisions.get(path);
    if (revision === undefined || revision.identity !== `${authorized.dev}:${authorized.ino}`) return null;
    const id = streamId(authorized, revision.generation && `-${revision.generation}`);
    const kept = clearScans.get(path);
    const from = kept !== undefined && kept.id === id && kept.source === source && kept.scanned <= revision.size ? Math.max(kept.scanned, kept.read ?? 0) : 0;
    if (revision.size - from <= scanAheadBytes) return null;
    const [mtimeMs = 0, ctimeMs = 0] = revision.changed.split(":").map(Number);
    return { revision, stream: { id, files: [{ path, start: 0, length: revision.size, offset: 0 }], length: revision.size, floor: 0, version: streamVersion(source, { ...authorized, size: revision.size, mtimeMs, ctimeMs }) } };
  };
  if (!wanted() || unread() === null) return false;
  return await scanTurn(path, async () => {
    // the one before it may have read it all
    const found = wanted() ? unread() : null;
    if (found === null) return true;
    const { stream, revision } = found;
    let handle: FileHandle | undefined;
    let endTurn = (): void => {};
    try {
      const opened = handle = await openHandle(path, REVISION_FLAGS);
      const now = await opened.stat();
      if (!now.isFile() || now.dev !== authorized.dev || now.ino !== authorized.ino) return false;
      const read = async (position: number, length: number, into: Buffer): Promise<Buffer> => {
        for (let got = 0; got < length;) {
          const { bytesRead } = await opened.read(into, got, length - got, position + got);
          if (bytesRead === 0) throw new Error("the transcript was cut short under its scan");
          got += bytesRead;
        }
        return into.subarray(0, length);
      };
      stream.file = { read: (position, length, into) => read(position, length, into ?? Buffer.allocUnsafe(length)), window: (position, length) => read(position, length, Buffer.allocUnsafe(length)) };
      stream.turn = async () => {
        endTurn();
        endTurn = await windowTurns.take();
        return wanted();
      };
      stream.seen = { from: 0, digest: 0n };
      const base = clearScans.get(path), baseTail = base?.tail;
      /** Whether the scan it went on from still fits, by what a page read asks of one: the file's first bytes and those where it ended. */
      const baseStands = function* (from: number): Steps<boolean> {
        if (from === 0) return true;
        const head = revision.prefix && (yield* streamBytes(stream, 0, Math.min(PREFIX_BYTES, revision.prefix.at)));
        if (head && createHash("sha256").update(head).digest("base64") === revision.prefix!.digest && (yield* bytesBeforeSteps(stream, from)) === baseTail) return true;
        // a picture lookup waiting for this scan would go on from it, and look only at the file's end
        if (clearScans.get(path) === base) clearScans.delete(path);
        return false;
      };
      // Kept only as one state of the file: rewritten since its revision was settled, while this waited or between two
      // windows, it would be part one file and part another, with the end of the new one to vouch for it. What a
      // forgotten pane read is not kept either.
      stream.current = function* () {
        const after = yield* awaited(opened.stat());
        const still = after.size === revision.size && `${after.mtimeMs}:${after.ctimeMs}` === revision.changed;
        return (still || ((yield* baseStands(stream.seen!.from)) && (yield* seenBytesStandSteps(stream)))) && (live?.() ?? true);
      };
      await finishAsync(applyHistoryBoundarySteps(path, stream, source, true));
      return true;
    } catch { return false; }
    finally {
      endTurn();
      await handle?.close().catch(() => {});
    }
  });
}

function* transcriptRevisionSteps(path: string, stat: RevisionStat, read: boolean, opened: RevisionOpen): Steps<{ previous: TranscriptRevision | undefined; next: TranscriptRevision }> {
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
  if (rewritten || stat.size > scanWindowBytes) { hash = undefined; hashed = 0; }
  if (read && stat.size <= scanWindowBytes && (hash === undefined || hashed < stat.size)) {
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
  return { previous, next: forced ? { identity, size: stat.size, changed, generation, hash, hashed, prefix, forced } : { identity, size: stat.size, changed, generation, hash, hashed, prefix } };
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

export function transcriptStream(source: StreamSource, path: string, stat: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }, codexHome: string, projection?: AgyProjection | PiBranchSelection, fd?: number, leased = false): TranscriptStream {
  const agy = projection && "segments" in projection ? projection : undefined;
  const selection = projection && "leaf" in projection ? projection : undefined;
  const grok = source === "grok-transcript" ? grokProjection(path, stat) : null;
  const branch = source === "pi-transcript" ? piBranchSegments(path, stat.size, selection?.leaf) : null;
  if (source === "pi-transcript" && branch === null) throw new ConversationUnavailable("branch_unreadable");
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
  const base = agy?.base ?? 0;
  let stream = base;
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
  const version = streamVersion(source, stat);
  return { id: streamId(stat, `${chain}${transcriptGeneration(path, stat, !leased)}`), files, length: stream, floor: base, promptStarts: grok?.promptStarts ?? agy?.promptStarts.map(at => at + base), fd, version };
}

const streamId = (file: { dev: number; ino: number }, rest: string): string => `${file.dev.toString(36)}-${file.ino.toString(36)}${rest}`;
const streamVersion = (source: StreamSource, stat: RevisionStat): TranscriptStream["version"] => source === "claude-transcript"
  ? { key: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, began: performance.now(), wall: Date.now() } : undefined;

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
export type SettingType = "model_change" | "thinking_level_change";
/**
 * Claude names its model and effort on every answer, and a /rewind can leave any of them off the
 * branch, so each field keeps every record that set it since the last clear (where it lies, as
 * `branch.answers` does) and a small line that sets the same value again, shared while it repeats.
 */
export type ClaudeSettings = Record<"model" | "effort", { line: string; start: number; end: number }[]>;
export interface OmoAskIndex { open: Map<string, OmoAskState>; events: { at: number; kind: "open" | "cancelled" | "close"; id: string }[] }

/**
 * `unreadIds[n]`: the ids `unread[n]` may hold (unreadIds), or null where one may be hidden there: a record the endpoint
 * cannot judge refuses a lookup only for an id it may hold. `unreadMarks`: how many they are together, at most MARKS_LIMIT;
 * a record past that is null.
 */
export interface PictureIndex { at: Map<string, IndexedPicture>; loose: UuidMarks; blind: number | null; unread: [number, number][]; unreadIds: (Uint32Array | null)[]; unreadMarks: number; bytes: PictureBytes; vouched: ({ key: string } & PictureRead) | null }
/** `from`: where the bytes it read start; it read them to the end. */
export interface PictureRead { began: number; wall: number; from: number }
/** `marks`: `digest` as it was at each pictureMarkBytes of the file, for a read of what lies after one alone (pictureBytesStandSteps). */
export interface PictureBytes { from: number; hashed: number; digest: bigint; marks: [number, bigint][]; pending: Uint8Array; through: number }
let pictureDigestBytes = 64 * 1024;
/** A multiple of pictureDigestBytes. */
let pictureMarkBytes = 8 * 1024 * 1024;
/**
 * In a transcript at least this long a picture the index knows is answered for by the bytes from its record to the
 * end, not by all the index was built from: Claude appends to it faster than it can be read whole. What that leaves unseen
 * is a line before that record rewritten in place, which Claude does not do.
 */
export let longTranscript = 64 * 1024 * 1024;
export function longTranscriptForTests(bytes: number, marks = pictureDigestBytes): () => void {
  const was = [longTranscript, pictureMarkBytes, pictureDigestBytes] as const;
  [longTranscript, pictureMarkBytes, pictureDigestBytes] = [bytes, marks, Math.min(marks, pictureDigestBytes)];
  return () => { [longTranscript, pictureMarkBytes, pictureDigestBytes] = was; };
}
export interface IndexedPicture { start: number; end: number }

interface UuidMarks { table: Uint32Array; count: number; log: Uint32Array; logged: number; read: number; full: boolean }
const MARKS_FOLD_AFTER = 64;
/**
 * The most marks kept: a log of 512 KiB, or a table of 1 MiB at most half full. 128 Ki records the
 * branch does not follow since a /clear is about 25 MB of sidechain records at the least (each is
 * some 200 bytes); past them a picture's record is searched for, as main searches for every one.
 */
const MARKS_LIMIT = 128 * 1024;
export const uuidMark = (uuid: string): number => Bun.hash.xxHash32(uuid) || 1;

/** a uuid's middle, at each of its hyphens: uuids written into one another are each found */
const UUID_MIDDLE = /-(?=[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-)/g;
const HEX = /^[0-9a-fA-F]+$/;
/** a Claude tool call id is toolu_ and these many characters: one spelled with them is found only where they follow toolu_ */
const TOOL_ID_TAIL_BYTES = 24;
const TOOL_ID_TAIL = /[A-Za-z0-9_-]{24}/y;
const WHOLE_UNREAD_ID = /^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|toolu_[A-Za-z0-9_-]{24})$/;
/** a \u escape of a character an id is written in: an id spelled with one is not found by its plain bytes */
const ESCAPED_ID_CHARACTER = /\\u00(?:2[dD]|3[0-9]|[4-7][0-9a-fA-F])/;
/** Whether `id` is one unreadIds would have taken down wherever a record that cannot be judged holds it. */
export const unreadIndexed = (id: string): boolean => WHOLE_UNREAD_ID.test(id);
/**
 * The marks, sorted, of every id a record the endpoint cannot judge may hold, or null when one may be hidden in it (written
 * with \u escapes). The search finds an id anywhere in a record, so this takes down every uuid and every Claude tool call
 * id that occurs in it, wherever it starts. Over-counting only sends a lookup to the search.
 */
function unreadIds(line: Buffer): Uint32Array | null {
  const text = line.toString("latin1");
  if (ESCAPED_ID_CHARACTER.test(text)) return null;
  const ids: number[] = [];
  for (const middle of text.matchAll(UUID_MIDDLE)) {
    const at = middle.index - 8;
    if (at >= 0 && HEX.test(text.slice(at, at + 8)) && HEX.test(text.slice(middle.index + 16, middle.index + 28)) && middle.index + 28 <= text.length) {
      ids.push(uuidMark(text.slice(at, middle.index + 28)));
    }
  }
  for (let at = text.indexOf("toolu_"); at !== -1; at = text.indexOf("toolu_", at + 1)) {
    TOOL_ID_TAIL.lastIndex = at + 6;
    if (TOOL_ID_TAIL.test(text)) ids.push(uuidMark(text.slice(at, at + 6 + TOOL_ID_TAIL_BYTES)));
  }
  const sorted = Uint32Array.from(ids).sort();
  let kept = 0;
  for (const mark of sorted) if (kept === 0 || sorted[kept - 1] !== mark) sorted[kept++] = mark;
  return sorted.slice(0, kept);
}
/** Whether the sorted marks `ids` hold `mark`. */
export function holdsMark(ids: Uint32Array, mark: number): boolean {
  let low = 0, high = ids.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ids[middle]! < mark) low = middle + 1;
    else high = middle;
  }
  return low < ids.length && ids[low] === mark;
}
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
  at: new Map(), loose: { table: new Uint32Array(0), count: 0, log: new Uint32Array(0), logged: 0, read: 0, full: false }, blind: null, unread: [], unreadIds: [], unreadMarks: 0,
  bytes: { from, hashed: from, digest: 0n, marks: [], pending: new Uint8Array(0), through: from },
  vouched: stream.version ? { key: stream.version.key, began: performance.now(), wall: Date.now(), from } : null,
});
export const pieceEnd = (at: number): number => (Math.floor(at / pictureDigestBytes) + 1) * pictureDigestBytes;
function digestPictureBytes(bytes: PictureBytes, data: Uint8Array, at: number): void {
  const skip = bytes.through - at;
  if (skip >= data.length) return;
  // a gap would leave bytes undigested: what follows it is never vouched for
  if (skip < 0) { bytes.through = Number.POSITIVE_INFINITY; return; }
  let rest = data.subarray(skip);
  let pending = bytes.pending;
  for (let need = pieceEnd(bytes.hashed) - bytes.hashed - pending.length; rest.length >= need; need = pictureDigestBytes) {
    bytes.digest = Bun.hash.xxHash3(pending.length > 0 ? Buffer.concat([pending, rest.subarray(0, need)]) : rest.subarray(0, need), bytes.digest);
    bytes.hashed = pieceEnd(bytes.hashed);
    if (bytes.hashed % pictureMarkBytes === 0) bytes.marks.push([bytes.hashed, bytes.digest]);
    pending = new Uint8Array(0);
    rest = rest.subarray(need);
  }
  bytes.pending = Buffer.concat([pending, rest]);
  bytes.through = bytes.hashed + bytes.pending.length;
}

function mayBeUnread(line: Buffer): boolean {
  if (line.length > PICTURE_TEXT_BYTES) return true;
  const longest = SHAPE_STRING_BYTES + 64;
  if (line.length * (longest / SHAPE_STRING_BYTES) <= shapeMaxBytes) return false;
  let shape = line.length;
  let slash = line.indexOf(0x5c);
  for (let open = line.indexOf(0x22); open !== -1; open = line.indexOf(0x22, open)) {
    let at = open + 1;
    for (;;) {
      const quote = line.indexOf(0x22, at);
      if (quote === -1) return shape > shapeMaxBytes;
      if (slash !== -1 && slash < at) slash = line.indexOf(0x5c, at);
      if (slash === -1 || quote < slash) { at = quote; break; }
      at = slash + (line[slash + 1] === 0x75 ? 6 : 2);
    }
    const length = at - open - 1;
    if (length >= SHAPE_STRING_BYTES) shape += longest - length;
    open = at + 1;
  }
  return shape > shapeMaxBytes;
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

type BoundaryScan = typeof clearScans extends Map<string, infer T> ? T : never;

/**
 * A copy of `scan` that going on from it (applyHistoryBoundarySteps) does not change. What grows with the transcript, a
 * place for every record and more, is only ever added to, so its entries are shared: a structuredClone of a session of
 * 3 GB held the server for a second at every picture.
 */
function copyScan({ branch, claude, pictures, ...rest }: BoundaryScan): BoundaryScan {
  const copy: BoundaryScan = structuredClone(rest);
  if (branch) {
    const { ends, answers, forks, ...state } = branch;
    copy.branch = { ...structuredClone(state), ends: new Map(ends), answers: [...answers], forks: [...forks] };
  }
  if (claude) copy.claude = { model: [...claude.model], effort: [...claude.effort] };
  if (pictures) {
    const { at, unread, unreadIds, bytes: { marks, ...bytes }, ...state } = pictures;
    copy.pictures = { ...structuredClone(state), at: new Map(at), unread: [...unread], unreadIds: [...unreadIds], bytes: { ...structuredClone(bytes), marks: [...marks] } };
  }
  return copy;
}

/**
 * Keeps the scan `stream` left unkept (unkept), when the caller has vouched that the bytes it read are still the file's
 * and no other scan has since been kept in its place: a later read then goes on from it instead of reading the file again.
 */
export function keepScan(path: string, stream: TranscriptStream): void {
  const unkept = stream.unkept;
  if (unkept === undefined || clearScans.get(path) !== unkept.previous || unkept.previous?.scanned !== unkept.previousScanned) return;
  remember(clearScans, path, unkept.scan, 32);
  stream.published = { scan: unkept.scan, through: unkept.scan.scanned };
  delete stream.unkept;
}

/** The scan of `stream`, an apart read, for a read of the same file grown since to go on from: a copy where others hold it too. */
export function scanToGoOn(stream: TranscriptStream): BoundaryScan | undefined {
  return stream.unkept?.scan ?? (stream.published && copyScan(stream.published.scan));
}

/**
 * `from` (scanToGoOn): the scan to go on from instead of the kept one, whatever the file's revision is called by now: its
 * bytes are for the caller to check, so the result is left unkept. A file that does not go on from it is refused.
 */
export function* applyHistoryBoundarySteps(path: string, stream: TranscriptStream, source: RecognizedConversation["source"], apart: boolean, from?: BoundaryScan): Steps<void> {
  if (source === "codex-transcript" || source === "grok-transcript" || source === "agy-transcript") return;
  const previous = clearScans.get(path);
  const previousScanned = previous?.scanned;
  let scan = from ?? previous;
  if (from !== undefined) from.id = stream.id;
  if (scan && (scan.id !== stream.id || scan.source !== source || scan.scanned > stream.length)) scan = undefined;
  // copied before the first yield: a page read goes on from the kept scan in place
  if (scan && apart && from === undefined) scan = copyScan(scan);
  if (!scan || (yield* bytesBeforeSteps(stream, scan.scanned)) !== scan.tail) {
    if (from !== undefined) throw new Error("the transcript was rewritten under the read");
    scan = { id: stream.id, source, scanned: 0, floor: 0, tail: "", settings: {}, ...(source === "claude-transcript" ? { branch: { last: null, ends: new Map(), answers: [], forks: [] }, claude: { model: [], effort: [] }, pictures: noPictures(0, stream) } : {}), ...(source === "omo-transcript" ? { omoAsks: { open: new Map<string, OmoAskState>(), events: [] } } : {}) };
  }
  const branch = scan.branch;
  let position = scan.scanned;
  let carry = Buffer.alloc(0);
  let skipping = false;
  let judged = 0;
  let stepped = position;
  if (stream.seen) stream.seen = { from: position, digest: 0n };
  const isClear = (line: Buffer): boolean => {
    if (!line.includes(source === "claude-transcript" ? "/clear" : "context_clear")) return false;
    try { return isContextClear(JSON.parse(line.toString("utf8")), source); } catch { return false; }
  };
  while (position < stream.length) {
    if (stream.turn && !(yield* awaited(stream.turn()))) { stream.length = position; break; }
    const end = Math.min(stream.length, position + scanWindowBytes);
    const read = yield* streamBytes(stream, position, end);
    if (stream.seen) stream.seen.digest = Bun.hash.xxHash3(read, stream.seen.digest);
    const bytes = Buffer.concat([carry, read]);
    const base = position - carry.length;
    let offset = 0;
    yield;
    for (let newline = bytes.indexOf(0x0a); newline !== -1; newline = bytes.indexOf(0x0a, offset)) {
      const line = bytes.subarray(offset, newline);
      if (!skipping && isClear(line)) {
        scan.floor = base + offset;
        if (scan.claude) scan.claude = { model: [], effort: [] };
        // what lies before the /clear is never judged
        if (scan.pictures) scan.pictures = noPictures(base + offset, stream);
        if (scan.omoAsks) scan.omoAsks = { open: new Map<string, OmoAskState>(), events: [] };
      }
      else if (!skipping && source !== "claude-transcript" && SETTING_TYPES.some((type) => line.includes(type))) {
        try {
          const entry: unknown = JSON.parse(line.toString("utf8"));
          const type = entry !== null && typeof entry === "object" && "type" in entry ? entry.type : null;
          if (type === "model_change" || type === "thinking_level_change") {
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
      if (!skipping && scan.pictures && mayBeUnread(line)) {
        scan.pictures.unread.push([base + offset, base + newline]);
        const ids = unreadIds(line);
        const room = ids !== null && scan.pictures.unreadMarks + ids.length <= MARKS_LIMIT;
        scan.pictures.unreadIds.push(room ? ids : null);
        if (room) scan.pictures.unreadMarks += ids.length;
      }
      skipping = false;
      offset = newline + 1;
      scan.scanned = base + offset;
      if (++judged % RECORDS_PER_STEP === 0 || scan.scanned - stepped >= STEP_BYTES) { stepped = scan.scanned; yield; }
    }
    if (scan.pictures) digestPictureBytes(scan.pictures.bytes, bytes, base);
    carry = bytes.subarray(offset);
    if (carry.length > (branch ? CLAUDE_CARRY_BYTES : scan.omoAsks ? OMO_CARRY_BYTES : METADATA_HEAD_BYTES)) {
      if (scan.pictures && scan.pictures.blind === null) scan.pictures.blind = base + offset;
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
    // a copy: a piece of the window would keep all of it in memory while the scan waits for its next turn
    carry = Buffer.from(carry);
    position = end;
    if (position < stream.length) yield;
  }
  scan.tail = yield* bytesBeforeSteps(stream, scan.scanned);
  scan.read = position;
  stream.pictures = scan.pictures;
  stream.pictureBytes = scan.pictures && { ...scan.pictures.bytes };
  const kept = () => clearScans.get(path) === previous && previous?.scanned === previousScanned;
  if (!apart || (from === undefined && kept() && (stream.current === undefined || ((yield* stream.current()) && kept())))) {
    remember(clearScans, path, scan, 32);
    if (apart) stream.published = { scan, through: scan.scanned };
  } else stream.unkept = { scan, previous, previousScanned };
  stream.floor = !skipping && carry.length > 0 && isClear(carry) ? stream.length - carry.length : scan.floor;
  if (stream.floor > 0) stream.id += `-clear-${stream.floor.toString(36)}`;
  const forks = branch ? claudeForks(branch) : [];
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
export let shapeMaxBytes = 4 * 1024 * 1024;
export function shapeLimitForTests(bytes: number): () => void {
  const was = shapeMaxBytes;
  shapeMaxBytes = bytes;
  return () => { shapeMaxBytes = was; };
}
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
const STEP_BYTES = 512 * 1024;
