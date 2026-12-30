import { stat } from "node:fs/promises";
import type { Records, Stretch } from "../agent.ts";
import { closed, type Json, type Line, PAGE, rowsBefore, stretch, titled, type Told } from "../jsonl.ts";
import { Work } from "../work.ts";

/** Where the frame of Zstandard ends that begins at `from`, by the heads of its blocks; null while it is not all there. */
function endOf(bytes: Buffer, from: number): number | null {
  if (bytes.length - from < 5) return null;
  if (bytes.readUInt32LE(from) !== 0xfd2fb528) throw new Error("This is no frame of Zstandard");
  const flags = bytes[from + 4]!, isSingle = (flags & 32) !== 0, sized = flags >>> 6;
  let at = from + 5 + (isSingle ? 0 : 1) + [0, 1, 2, 4][flags & 3]! + (sized ? 1 << sized : isSingle ? 1 : 0);
  for (let last = false; !last;) {
    if (bytes.length - at < 3) return null;
    const head = bytes.readUIntLE(at, 3);
    last = (head & 1) === 1;
    // one of its kinds has a single byte, which stands there that many times
    at += 3 + (((head >>> 1) & 3) === 1 ? 1 : head >>> 3);
  }
  at += flags & 4 ? 4 : 0;
  return at <= bytes.length ? at : null;
}

const wordsIn = (content: unknown): string => (Array.isArray(content) ? content as Json[] : []).flatMap(({ type, text }) => type === "text" ? [text as string] : []).join("\n").trim();
const givenIn = (words: unknown): Json => { try { return Object(JSON.parse(String(words))) as Json; } catch { return { input: words }; } };
/** What there is to say of a turn that did not come to its own end. */
function endedBy({ kind, error }: Json, at: number | null): Told[] {
  if (kind === "completed") return [];
  const told = kind === "error" && typeof error?.message === "string" ? error.message.trim() : "";
  return told ? [{ type: "note", at, text: told, failed: true }] : [{ type: "note", at, text: `Turn ended: ${String(kind)}`, ...kind !== "error" && { of: "stop" as const } }];
}
const isFailed = ({ status, detail }: Json): boolean => status !== "completed" || /^exit code: (?!0\b)/.test(detail ?? "");

/** So much of one conversation is read at most, as its rows are when they are unpacked: all of them are needed to know how it stands. */
const LONGEST = 128 * 1024 * 1024;

/**
 * DeepSeek Harness adds all that happens to one log, each row with the number of its place. Most logs are packed: what it
 * writes at once is one more frame of Zstandard behind the others. So only what is new is ever unpacked, and what a row
 * tells is kept in its place.
 */
class Log {
  head: Json | undefined;
  title: string | undefined;
  readonly lines: Line[] = [];
  readonly work = new Work(true, false);
  /** How many rows it has, and how far its file was read. What went wrong in it once stays so. */
  rows = 0; size = 0; broken: unknown;
  #rest = ""; #read = 0; #window = 0;
  readonly #words = new TextDecoder();
  /** A command is a job of its own, by the call that began it; one goes on behind its turn where its call has an answer before it has ended. */
  readonly #jobs = new Map<string, string>(); readonly #behind = new Set<string>(); readonly #failed = new Set<string>();
  constructor(readonly file: string) {}

  async more(record: string, size: number): Promise<void> {
    const bytes = Buffer.from(await Bun.file(record).slice(this.size, size).arrayBuffer()), isPacked = record.endsWith(".zstd");
    let at = 0;
    if (!isPacked) this.#take(bytes.subarray(0, at = bytes.length));
    else for (let end = endOf(bytes, at); end !== null; end = endOf(bytes, at)) { this.#take(Bun.zstdDecompressSync(bytes.subarray(at, end))); at = end; }
    this.size += at;
  }

  #take(bytes: Uint8Array): void {
    if ((this.#read += bytes.length) > LONGEST) throw new Error("This is too long");
    const rows = (this.#rest + this.#words.decode(bytes, { stream: true })).split("\n");
    // the last one is still being written, or nothing
    this.#rest = rows.pop()!;
    for (const row of rows) if (row.trim()) this.#say(JSON.parse(row) as Json);
  }

  #say(row: Json): void {
    if (!this.head) {
      // a helper has a log like this too, which is no pane's
      if (row["type"] !== "session" || row["version"] !== 4 || row["delegationDepth"] > 0) throw new Error("This is no conversation that can be read");
      this.head = row;
      return;
    }
    const at = this.rows++;
    if (row["seq"] !== at) throw new Error("A row of this log is missing");
    const told = this.#tell(row);
    if (told.length === 0) return;
    this.lines.push({ at, end: at + 1, value: { told } });
    for (const item of told) this.work.take(item);
  }

  #tell({ type, time, data, surfaceOp }: Json): Told[] {
    const at = typeof time === "number" ? time : null;
    switch (type) {
      case "user/message": {
        const kind: unknown = data.source?.kind, content = data.content as Json[];
        // it tells the model where it is, what time it is and which skills there are in the person's place
        return kind === "user" ? [{ type: "user", at, text: wordsIn(content), files: content.flatMap(({ type, name }) => type === "text" ? [] : [String(name ?? type)]) }] : kind === "compact-checkpoint" ? [{ type: "note", at, text: wordsIn(content), of: "summary" }] : [];
      }
      case "assistant/message": {
        const { inputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0 } = (data.usage ?? {}) as Record<string, number>, used = inputTokens + cacheReadTokens + cacheWriteTokens;
        return [
          ...(data.message.content as Json[]).flatMap(({ type, text }): Told[] => !text?.trim() ? [] : type === "reasoning" ? [{ type: "thinking", at, text: text.trim() }] : type === "text" ? [{ type: "text", at, text: text.trim() }] : []),
          ...used > 0 && this.#window > 0 ? [{ type: "runs" as const, runs: { context: { used, window: this.#window } } }] : [],
        ];
      }
      case "tool/call": return [{ type: "call", at, call: data.callId, name: data.name, input: givenIn(data.arguments) }];
      case "tool/result": {
        const { toolCallId: call, isError, content } = data.message, job = this.#jobs.get(call);
        this.#jobs.delete(call);
        if (job) this.#behind.add(job);
        return [{ type: "answer", call, ok: !isError && !this.#failed.delete(call), text: wordsIn(content), ...job && { background: job } }];
      }
      case "job/registered": this.#jobs.set(data.toolCall?.callId, data.jobId); return [];
      case "job/settled": {
        if (this.#behind.delete(data.jobId)) return [{ type: "ended", background: data.jobId, at, how: isFailed(data) ? "failed" : undefined }];
        this.#jobs.delete(data.toolCall?.callId);
        if (isFailed(data)) this.#failed.add(data.toolCall?.callId);
        return [];
      }
      case "request/context": this.#window = data.contextWindow ?? 0; return [];
      case "request/header": {
        const { model, reasoningEffort: effort } = data.header?.config ?? {};
        return typeof model === "string" ? [{ type: "runs", runs: { model: { id: model, name: model }, effort: typeof effort === "string" ? effort : null } }] : [];
      }
      case "session/title": if (typeof data.title === "string") this.title = data.title; return [];
      case "turn/end": return [...endedBy(data.reason ?? {}, at), { type: "over", ...at !== null && { at } }];
      // one that changes what was said before in a way that nobody knows here
      default: if (surfaceOp !== undefined && !/^(?:system|developer)\/message$/.test(type)) throw new Error("This log goes on in another way"); return [];
    }
  }
}
const tell = ({ told }: Json): Told[] => told as Told[];

/** So many are kept as they were read. */
const KEPT = 50;
const kept = new Map<string, Promise<Log>>();
/** The conversation as it stands now. Whoever asks meanwhile waits, as each row is read once. */
function follow(record: string): Promise<Log> {
  const last = kept.get(record), now = (async () => {
    const before = await last?.catch(() => undefined), { dev, ino, size } = await stat(record), file = `${dev}-${ino}`, log = before?.file === file && before.size <= size ? before : new Log(file);
    if (log.size < size && !log.broken) await log.more(record, size).catch((error: unknown) => { log.broken = error; });
    return log;
  })();
  // the one asked for last stands last
  kept.delete(record);
  kept.set(record, now);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  return now;
}
async function whole(record: string): Promise<Log> {
  const log = await follow(record);
  if (log.broken) throw log.broken;
  return log;
}

/** Whether this can be read: another version may write it in another way. */
export const isReadable = (record: string): Promise<boolean> => whole(record).then(({ head }) => head !== undefined, () => false);

const firstIn = ({ lines }: Log): string | null => {
  for (const { value } of lines) for (const item of tell(value)) if (item.type === "user" && /^\s*[^\s/!]/.test(item.text)) return titled(item.text);
  return null;
};
export const records: Records = {
  // which one is a pane's the lock tells that its process holds, and no list of them
  of: () => Promise.resolve([]),
  async read(record, from = {}) {
    const log = await whole(record), rows = (from: number, to: number, most: number): Line[] => { const all = log.lines.filter(({ at }) => at >= from && at < to); return most < 0 ? all : all.slice(-most); };
    const began = String(log.head?.["createdAt"]), named = (page: Stretch): Stretch => ({ ...page, after: `${page.after}.${began}` });
    if ("after" in from) {
      const [next, of] = from.after.split("."), lines = rows(Number(next), Infinity, -1);
      return of === began && Number(next) <= log.rows ? named(stretch(lines, tell, null, log.rows, rowsBefore(lines, tell, rows, from))) : null;
    }
    for (let most = PAGE; ; most *= 2) {
      const all = rows(0, from.before === undefined ? Infinity : Number(from.before), most), isWhole = all.length < most, lines = all.slice(isWhole ? 0 : closed(all, tell));
      const page = stretch(lines, tell, isWhole ? null : String(lines[0]?.at), log.rows, rowsBefore(lines, tell, rows, from));
      // it says what it runs only where that has changed, which may be pages before the newest one
      if (isWhole || page.entries.length >= PAGE) return named(from.before === undefined && log.work.runs ? { ...page, runs: log.work.runs } : page);
    }
  },
  work: async (record) => (await whole(record)).work,
  async detail(record, entry) {
    const [at, index] = entry.split(".").map(Number) as [number, number], { lines } = await whole(record), told = lines.filter((line) => line.at >= at), call = told[0]?.at === at ? tell(told[0].value)[index] : undefined;
    if (call?.type !== "call") return null;
    const answer = told.flatMap(({ value }) => tell(value)).find((item) => item.type === "answer" && item.call === call.call);
    return { given: call.input, answer: answer?.type === "answer" ? answer.text : null, call: call.call };
  },
  // it only grows, or is another file
  mark: async (record) => { const { ino, size } = await stat(record); return `${ino}.${size}`; },
  size: async (record) => (await stat(record)).size,
  first: async (record) => firstIn(await whole(record)),
  async about(record) {
    const log = await whole(record), { id: resume, cwd: folder } = log.head ?? {}, title = log.title ?? firstIn(log);
    return title && typeof resume === "string" && typeof folder === "string" ? { resume, folder, title: titled(title), at: (await stat(record)).mtimeMs } : null;
  },
};
