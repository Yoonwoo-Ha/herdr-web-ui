import type { FileHandle } from "node:fs/promises";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { type Json, KNOWN, PAGE, reading } from "../jsonl.ts";
import type { Records, Stretch } from "../agent.ts";

/**
 * Codex copies nothing when somebody goes back to an earlier message, or forks: it goes on in a new rollout, whose first
 * line says by `history_base` which one it continues, and up to where. What stands there behind that was taken back.
 * So one conversation may lie in several files, each of which is read as it is, and none is ever written to.
 */
interface Base { /** The conversation's id, or that of the piece of it which such a new rollout is: its name has both. */ id: string; ordinal: number; end: number }
/** `cut`: it says that it continues another one, though what it says of that may make no sense. `first`: the ordinal of its first line. */
interface Head { thread: unknown; cut: boolean; first: number; base: Base | null }

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const isPlace = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
/** The first line may have the instructions too. */
const HEAD = 4 * 1024, MOST_HEAD = 16 * 1024 * 1024, PIECE = 1024 * 1024;
/** So many files are kept in mind at most. */
const KEPT = 500;
/** A rollout that was not found, as one that is just being moved, is looked for again after this time. */
const AGAIN_MS = 10_000;

export const homeAt = (record: string): string => /^(.*)[\\/](?:archived_)?sessions[\\/]/s.exec(record)?.[1] ?? "";

const partOf = async (file: FileHandle, at: number, length: number): Promise<Buffer> => {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, at);
  return buffer.subarray(0, bytesRead);
};

const heads = new Map<string, { ino: number; size: number; head: Head }>();
async function headOf(path: string): Promise<Head> {
  const { ino, size } = await stat(path), known = heads.get(path);
  if (known?.ino === ino && known.size <= size) return known.head;
  const line = await reading(path, async (file) => {
    for (let length = HEAD; ; length *= 16) {
      const bytes = await partOf(file, 0, Math.min(length, size)), end = bytes.indexOf(10);
      if (end >= 0) return bytes.toString("utf8", 0, end);
      if (length >= Math.min(size, MOST_HEAD)) return null;
    }
  });
  // it is still being written
  if (line === null) return { thread: null, cut: false, first: 0, base: null };
  let meta: Json = {};
  try { const { type, payload }: Json = JSON.parse(line); if (type === "session_meta") meta = Object(payload); } catch { /* a line cut by a crash */ }
  // a helper, and a chat beside another one, were given what stands there: nobody said it to them
  const said: Json | null = meta["history_base"] && !(meta["subagent_history_start_ordinal"] > 0) && meta["thread_source"] !== "tui_side_chat" ? Object(meta["history_base"]) : null;
  const { thread_id: id, end_ordinal_exclusive: ordinal, end_byte_offset: end }: Json = said ?? {};
  const head: Head = { thread: meta["id"], cut: said !== null, first: isPlace(ordinal) ? ordinal : 0, base: UUID.test(id) && isPlace(ordinal) && isPlace(end) ? { id, ordinal, end } : null };
  if (heads.size > KEPT) heads.clear();
  heads.set(path, { ino, size, head });
  return head;
}

/** Whether a rollout has a whole line that ends at this byte, and so many before the ordinal: each line has one, from its first on. */
async function holds(path: string, { ordinal, end }: Base): Promise<boolean> {
  const { first } = await headOf(path);
  if (first >= ordinal) return false;
  return await reading(path, async (file, size) => {
    if (size < end) return false;
    let lines = 0, last = 0;
    for (let at = 0; at < end; at += PIECE) {
      const bytes = await partOf(file, at, Math.min(PIECE, end - at));
      for (let from = 0; (from = bytes.indexOf(10, from)) >= 0; from++) lines++;
      last = bytes.at(-1) ?? 0;
    }
    return last === 10 && lines === ordinal - first;
  });
}

/** The rollout that `record` continues. A conversation has one for each time that somebody went back: which one it is only the place tells, and where several have that nobody knows. */
async function holderOf(record: string, base: Base): Promise<string | null> {
  const home = homeAt(record), own = await realpath(record), isOne = new RegExp(`[-_]${base.id}(?:_[\\da-f-]{36})?\\.jsonl$`, "i");
  const all = home ? (await Promise.all(["sessions", "archived_sessions"].map((folder) => readdir(join(home, folder), { recursive: true }).then((names) => names.map((name) => join(home, folder, name)), () => [])))).flat() : [];
  const found = new Map<string, string>();
  for (const path of all.filter((path) => isOne.test(path))) {
    const real = await realpath(path).catch(() => own);
    if (real !== own && !found.has(real) && await holds(path, base).catch(() => false)) found.set(real, path);
  }
  // Keep the logical sessions root even when the directory lives on another disk.
  return found.size === 1 ? [...found.values()][0]! : null;
}

const holders = new Map<string, { base: Base; at: number; path: Promise<string | null> }>();
/** `own`: it is the same conversation, and not one that this was forked from. */
async function baseOf(record: string): Promise<{ path: string; end: number; own: boolean } | null> {
  const { thread, base } = await headOf(record);
  if (!base) return null;
  const known = holders.get(record);
  let path = known?.base === base ? await known.path : undefined;
  if (path && !await stat(path).then((file) => file.isFile() && file.size >= base.end, () => false)) path = undefined;
  if (path === undefined || (path === null && Date.now() - known!.at > AGAIN_MS)) {
    if (holders.size > KEPT) holders.clear();
    const looks = holderOf(record, base).catch(() => null);
    holders.set(record, { base, at: Date.now(), path: looks });
    path = await looks;
  }
  return path === null ? null : { path, end: base.end, own: (await headOf(path)).thread === thread };
}

/** One file of a conversation: `end` is where it was gone back to, undefined for the one that it goes on in. `sign`: before the places and the entries in it, as two files have the same ones. */
interface Segment { path: string; sign: string; end: number | undefined; own: boolean }
const signOf = async (path: string): Promise<string> => (await headOf(path)).cut ? `${Bun.hash(basename(path)).toString(36)}~` : "";
const isOf = (name: string, sign: string): boolean => sign ? name.startsWith(sign) : !name.includes("~");
/** The files of a conversation, the newest first, as far back as they are found. Each begins at a lower ordinal than the one before, or `holds` it not: so this ends, whatever they say of each other. */
async function* segments(record: string): AsyncGenerator<Segment> {
  const seen = new Set([record]);
  yield { path: record, sign: await signOf(record), end: undefined, own: true };
  for (let path = record, own = true; ;) {
    let next: Segment;
    try {
      const base = await baseOf(path);
      if (!base || seen.has(base.path)) return;
      seen.add(base.path);
      next = { path: base.path, sign: await signOf(base.path), end: base.end, own: own &&= base.own };
    } catch { return; /* it is gone since */ }
    yield next;
    path = next.path;
  }
}

const signed = (told: Stretch, sign: string): Stretch => !sign ? told
  : { ...told, entries: told.entries.map((entry) => ({ ...entry, id: sign + entry.id })), before: told.before === null ? null : sign + told.before, after: sign + told.after };
/** `own`: the older one is of the same conversation, whose lines its screen shows as well. */
function both({ entries, shown, before, runs, opened, wrote: earlier }: Stretch, newer: Stretch, own: boolean): Stretch {
  const { wrote: last, ...rest } = newer;
  const wrote = last !== undefined ? last : newer.entries.some(({ type }) => type === "user") ? undefined : earlier;
  return {
    ...rest, entries: [...entries, ...newer.entries], shown: own ? [...shown, ...newer.shown] : newer.shown, before,
    ...(runs || newer.runs) && { runs: { ...runs, ...newer.runs } }, ...(opened || newer.opened) && { opened: [...opened ?? [], ...newer.opened ?? []] },
    ...wrote !== undefined && !entries.some(({ type }) => type === "user") && { wrote },
  };
}

/** The same, for a conversation that lies in several files as if it were in one. */
export function joined(kept: Required<Pick<Records, "read" | "known" | "detail" | "picture" | "mark">>): typeof kept {
  // A restored or archived ancestor changes the visible history without changing the latest
  // file. Invalidate page cursors in that case while keeping each entry's identity stable.
  const revision = async (record: string): Promise<string> => {
    if (!await signOf(record)) return "";
    const chain = [];
    for await (const { path, end } of segments(record)) if (end !== undefined) chain.push([path, end]);
    return Bun.hash(JSON.stringify(chain)).toString(36) + "@";
  };
  const read: Records["read"] = async (record, from = {}) => {
    const prefix = await revision(record);
    const cursor = "after" in from ? from.after : from.before;
    if (cursor !== undefined && ("after" in from || cursor.includes("@")) && !cursor.startsWith(prefix)) return null;
    const local = cursor?.startsWith(prefix) ? cursor.slice(prefix.length) : cursor;
    const stamped = (page: Stretch): Stretch => !prefix ? page : {
      ...page, after: prefix + page.after, before: page.before === null ? null : prefix + page.before,
    };
    if ("after" in from) {
      const sign = await signOf(record);
      // it was read up to there in another file, and goes on in this one since: some of that was taken back
      if (!local || !isOf(local, sign)) return null;
      const told = await kept.read(record, { ...from, after: local.slice(sign.length) });
      return told && stamped(signed(told, sign));
    }
    let page: Stretch | null = null;
    for await (const { path, sign, end, own } of segments(record)) {
      // a page is filled from the file before: right after somebody went back there is nothing in the new one
      if (page && page.entries.length >= PAGE) return stamped({ ...page, before: `${sign}${end}` });
      let to = end;
      if (!page && local !== undefined) {
        if (!isOf(local, sign)) continue;
        to = Math.min(Number(local.slice(sign.length)), end ?? Infinity);
        if (!Number.isSafeInteger(to) || to < 0) return null;
      }
      const told = await kept.read(path, { ...from.files && { files: true }, ...to !== undefined && { before: String(to), ...from.before === undefined && { retained: true as const } } }).catch((error: unknown) => { if (page) return null; throw error; });
      if (!told) break;
      page = page ? both(signed(told, sign), page, own) : signed(told, sign);
      if (page.before !== null) break;
    }
    return page && stamped(page);
  };
  /** The file that an entry stands in, and what it is called there. */
  const placeOf = async (record: string, entry: string) => {
    for await (const { path, sign, end } of segments(record)) {
      if (isOf(entry, sign)) return { path, id: entry.slice(sign.length), end };
    }
    return null;
  };
  return {
    read,
    async known(record) {
      let shown = await kept.known(record);
      if (shown.length >= KNOWN || !await signOf(record)) return shown;
      // A page may consist entirely of tools or reasoning. Count displayed lines instead.
      for await (const { path, end, own } of segments(record)) {
        if (!own || shown.length >= KNOWN) break;
        let before = end;
        while (before !== undefined && shown.length < KNOWN) {
          const older = await kept.read(path, { before: String(before) }).catch(() => null);
          if (!older) break;
          shown = [...older.shown, ...shown].slice(-KNOWN);
          if (!older.before || Number(older.before) >= before) break;
          before = Number(older.before);
        }
      }
      return shown;
    },
    mark: async (record) => await revision(record) + await signOf(record) + await kept.mark(record),
    async detail(record, entry) { const at = await placeOf(record, entry); return at && await kept.detail(at.path, at.id, at.end); },
    async picture(record, entry, n) { const at = await placeOf(record, entry); return at && await kept.picture(at.path, at.id, n, at.end); },
  };
}
