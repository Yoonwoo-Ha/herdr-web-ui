import type { Database } from "bun:sqlite";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { Claim, Picture, Records, Running, Stretch } from "../agent.ts";
import { homedir, settingsOf } from "../homes.ts";
import { endedOf, type Json, type Line, type NoteKind, PAGE, patched, rowsBefore, stretch, titled, type Told } from "../jsonl.ts";
import { readStore } from "../stores.ts";
import { begunIn, Work } from "../work.ts";

/**
 * OpenCode 2 keeps all conversations in one database. A message is a row, counted up in `seq`, which is never given
 * twice; the answer being written is changed in its row. `/undo` hides the rows from a message on, and the next message
 * removes them. A record is named `<database>#<conversation>`.
 *
 * OpenCode 1 has other tables, which 2 takes over once: a message is a row there too, and all that it says are rows of `part`.
 * Nothing counts them, so the time a message was made stands for that, with its place among those of the same millisecond.
 */
const isFirst = (store: Database): boolean => store.query("SELECT 1 FROM sqlite_master WHERE name = 'session_v2'").get() === null;
const sessionsIn = (store: Database): string => isFirst(store) ? "session" : "session_v2";
const TIES = 1_000;
export const storeOf = (): string => resolve(folderOf(), process.env["OPENCODE_DB"] || "opencode.db");
/** The folder of all it keeps, wherever its database is. */
export const folderOf = (): string => join(process.env["XDG_DATA_HOME"] || join(homedir(), ".local", "share"), "opencode");

/** A private TUI can also start a private service. An existing service may
 * instead have started with the host's settings. Only a session id can tell. */
async function stores({ processes }: Running): Promise<string[]> {
  const front = processes[0], read = front && await settingsOf(front.pid, front.argv);
  const host = process.env["OPENCODE_DB"] === ":memory:" ? [] : [storeOf()];
  const db = read?.("OPENCODE_DB");
  if (!read || db == null) return host;
  const data = read("XDG_DATA_HOME") || join(read("HOME") || homedir(), ".local", "share");
  if (db === ":memory:" || !isAbsolute(data)) return [];
  const path = resolve(data, "opencode", db || "opencode.db");
  return [...new Set([path, ...host])];
}

/** A missing database may appear after the first turn. Never open a pipe or a device. */
function database(path: string): string | undefined {
  try {
    const file = realpathSync(path);
    return statSync(file).isFile() ? file : undefined;
  } catch { return; }
}

/** A TUI report names a session, not a database. Never invent a readable
 * record for a missing row, or choose between two copies of the same id. */
export async function selected(running: Running, id: string): Promise<Claim> {
  if (!/^ses_[A-Za-z0-9]{1,64}$/.test(id)) return null;
  const matches = new Set<string>();
  for (const path of await stores(running)) {
    const file = database(path);
    if (!file) continue;
    try {
      if (readStore(file, (store) => store.query(`SELECT 1 FROM ${sessionsIn(store)} WHERE id = ?`).get(id))) matches.add(file);
    } catch { /* a stale or migrating store does not hide another valid store */ }
  }
  const [path] = matches;
  return matches.size === 1 ? `${path}#${id}` : null;
}

const of: Records["of"] = async (running) => {
  const { folder, processes, session } = running, found: string[] = [];
  for (const candidate of await stores(running)) {
    const path = database(candidate);
    if (!path) continue;
    try {
      const argv = processes.flatMap(({ argv }) => argv), named = [session, ...argv.filter((_, at) => /^(?:-s|--session)$/.test(argv[at - 1] ?? ""))];
      const rows = readStore(path, (store) => store.query<{ id: string }, [string, string]>(
        `SELECT id FROM ${sessionsIn(store)} ORDER BY id IN (SELECT value FROM json_each(?)) DESC, directory = ? DESC, parent_id IS NULL DESC, time_updated DESC LIMIT 40`,
      ).all(JSON.stringify(named), folder));
      found.push(...rows.map(({ id }) => `${path}#${id}`));
    } catch { /* another store may still be readable */ }
  }
  return [...new Set(found)];
};

/** A skill stands in the place of its name, all of it, with what was typed behind that. */
const SKILL = /\n\nBase directory for this skill: ([^\r\n]+)\r?\nRelative paths in this skill \(e\.g\., scripts\/, references\/\) are relative to this base directory\.(?:\r?\n\r?\n([^]*)|\s*)$/;
function typed(text: string): string {
  const [, folder = "", words = ""] = SKILL.exec(text) ?? [], name = folder.split(/[\\/]/).at(-1)!;
  return /^[a-z\d]+(?:-[a-z\d]+)*$/.test(name) ? `/${name} ${words}` : text;
}

/** A picture that is kept apart from its message, by what its bytes add up to. */
const APART = /^media:([\da-f]{64})$/i;
/** The picture that this file is, null where a chat cannot draw it: with its bytes, or with where they are kept, if that is among those that the message has (`held`). */
function drawn({ uri, url = uri, mime, data, source }: Json, held: readonly string[]): Picture | null {
  const [head, inside] = /^data:([\w.+/-]+);base64,/.exec(String(url).slice(0, 100)) ?? [], type = String(inside ?? mime), apart = APART.exec(url)?.[1]?.toLowerCase();
  const bytes: unknown = head ? url.slice(head.length) : source?.type === "inline" ? data : apart && held.includes(apart) ? url : null;
  return /^image\/(?:png|jpeg|gif|webp)$/.test(type) && typeof bytes === "string" && bytes ? { type, data: bytes } : null;
}
const drawnIn = (files: readonly Json[], held: readonly string[]): { pictures?: Picture[] } => { const pictures = files.flatMap((file) => drawn(file, held) ?? []); return pictures.length > 0 ? { pictures } : {}; };

/** What it runs. Its first version says so in other words, and "default" is no level that anybody chose. */
function ran({ model, modelID, providerID }: Json): Told[] {
  const { id = modelID, providerID: provider = providerID, variant }: Json = Object(model);
  return typeof id === "string" && id ? [{ type: "runs", runs: { model: { id: provider ? `${provider}/${id}` : id, name: id }, effort: typeof variant === "string" && variant !== "default" ? variant : null } }] : [];
}

/** What a row says to a person. A call is told where it stands, its answer after all else, so that each keeps its place. */
function tell(line: Json): Told[] {
  const at: number | null = line["time"]?.created ?? null, held: string[] = line["held"] ?? [];
  const note = (text: unknown, kind: NoteKind = {}): Told[] => typeof text === "string" && text.trim() ? [{ type: "note", at, text: text.trim(), ...kind }] : [];
  switch (line["type"]) {
    case "user": {
      const text: string = line["metadata"]?.displayText ?? typed(line["text"] ?? ""), all = (line["files"] ?? []) as Json[], files = all.filter((file) => !drawn(file, held)).map((file) => String(file["name"] ?? file["mime"] ?? "file"));
      return text.trim() || all.length > 0 ? [{ type: "user", at, text: text.trim(), files, ...drawnIn(all, held) }] : [];
    }
    case "assistant": {
      const content = (line["content"] ?? []) as Json[];
      return [
        ...content.map((block): Told => block["type"] === "tool"
          ? { type: "call", at: block["time"]?.created ?? at, call: block["id"], name: block["name"], input: block["state"]?.input ?? {}, edits: editedBy(block, line["folder"]) }
          : { type: block["type"] === "reasoning" ? "thinking" : "text", at, text: block["text"] ?? "" }),
        ...content.flatMap(({ id, name, state }): Told[] => state?.status === "completed" ? [{ type: "answer", call: id, ok: !state.metadata?.exit, text: outputOf(state), ...drawnIn(state.content ?? [], held), background: startedBy(state), ...name === "write" && outputOf(state).startsWith("Created file ") && { edits: "added" as const } }]
          : state?.status === "error" ? [{ type: "answer", call: id, ok: false, text: state.error?.message ?? "" }] : []),
        ...line["error"]?.type === "aborted" ? note("Interrupted", { of: "stop" }) : note(line["error"]?.message).map((told) => ({ ...told, failed: true as const })),
        ...line["time"]?.completed && line["finish"] !== "tool-calls" ? [{ type: "over" as const, at: line["time"].completed }] : [],
        ...ran(line),
      ];
    }
    case "model-switched": return ran(line);
    // a command of the person's own, behind `!`
    case "shell": return [{ type: "user", at, text: `! ${line["command"]}`, files: [], during: true }, ...note(line["output"]?.output, { of: "output" })];
    // what woke the model: work in the background that ended. The person's own command comes this way too, and was told
    case "synthetic": return line["metadata"]?.source === "shell" && line["metadata"].jobID === undefined ? []
      : [...over(line["metadata"], at), ...line["description"] || line["text"] ? [{ type: "note", at, text: String(line["text"] ?? "").replace(/^\s*<(shell|subagent)\b[^>]*>([^]*)<\/\1>\s*$/, "$2").trim(), of: "task", ...line["description"] && { title: line["description"] }, .../^(?:error|cancelled)$/.test(line["metadata"]?.state) && endedOf(line["metadata"].state) }] : []];
    case "compaction": return line["status"] === "completed" ? [{ type: "note", at, text: String(line["summary"] ?? "").trim(), of: "summary" }] : [];
    default: return [];
  }
}
/** A command or a helper that goes on. */
const startedBy = ({ metadata }: Json): string | undefined => metadata?.status === "running" ? metadata.sessionID ?? metadata.shellID : undefined;
const over = (told: Json | undefined, at: number | null): Told[] => { const background = told?.["childID"] ?? told?.["shellID"]; return typeof background === "string" ? [{ type: "ended", background, at, how: told!["exit"] ? "failed" : endedOf(told!["state"]).ended }] : []; };
/** Its patch names the files as seen from the conversation's folder, one that moved only by where it is now; an edit names them as the model did. */
const editedBy = ({ name, state }: Json, folder: string): unknown[] | undefined => {
  const whole = (path: unknown): unknown => typeof path === "string" ? resolve(folder, path) : path;
  if (!/patch$/.test(name)) return /^(?:edit|write|multiedit)$/.test(name) ? [whole(state?.input?.path ?? state?.input?.filePath)] : undefined;
  const moves = new Map(Array.from(String(state?.input?.patchText).matchAll(/^\*\*\* Update File: (.+)\r?\n\*\*\* Move to: (.+)$/gm), ([, from, to]) => [whole(to!.trim()), whole(from!.trim())]));
  return ((state?.metadata?.files ?? []) as Json[]).flatMap(({ type, status, movePath, filePath, file }) => {
    const now = whole(movePath ?? file ?? filePath);
    return patched(status ?? type, status === "modified" && moves.get(now) || whole(filePath ?? file), now);
  });
};
const outputOf = (state: Json): string => ((state["content"] ?? []) as Json[]).map((item) => item["type"] === "text" ? item["text"] : `[${item["type"]}]`).join("\n");

/** By record, what goes on in it, as of this mark and of the message from which on all was taken back, and the row to go on at. `far`: as far back as somebody looks. */
const followed = new Map<string, { mark: string; undone: string | undefined; work: Work; next: number; far: boolean }>();
/** So many rows are read at most to see what went on before: a row has all that a step's tools answered. */
const ROWS = 500;

interface Row { id: string; seq: number; type: string; data: string }
type Rows = (from: number, to: number, most: number) => Line[];
/** The bytes of a picture that is kept apart from its message. */
type Apart = (hash: string) => Picture | null;

/** A message of OpenCode 1 as 2 writes it down. */
function asSecond({ role, summary, error, ...data }: Json, parts: readonly Json[]): Json {
  const text = parts.filter((part) => part["type"] === "text" && !part["synthetic"]).map((part) => part["text"]).join("\n");
  if (role === "user") return { ...data, type: "user", text, files: parts.filter((part) => part["type"] === "file").map(({ filename: name, mime, url }) => ({ name, mime, url })) };
  if (summary) return { ...data, type: "compaction", summary: text, status: error ? "failed" : data["time"]?.completed ? "completed" : "running" };
  return {
    ...data, type: "assistant", ...error && { error: { type: /abort/i.test(error.name) ? "aborted" : "error", message: error.data?.message ?? error.name } },
    content: parts.flatMap(({ type, text, callID: id, tool: name, state, time }): Json[] => type === "text" || type === "reasoning" ? [{ type, text }]
      : type === "tool" ? [{ type, id, name, time: { created: state?.time?.start ?? time?.created }, state: { ...state, content: [{ type: "text", text: state?.output ?? "" }, ...state?.attachments ?? []], ...state?.error && { error: { message: state.error } } } }] : []),
  };
}
function firstRows(store: Database, id: string, undone: string | undefined, folder: string): Rows {
  const ROW = `SELECT m.id, m.data, m.time_created * ${TIES} + (SELECT count(*) FROM message AS o WHERE o.session_id = m.session_id AND o.time_created = m.time_created AND o.id < m.id) AS seq FROM message AS m WHERE m.session_id = ?`;
  const end = undone === undefined ? Infinity : store.query<Row, [string, string]>(`${ROW} AND m.id = ?`).get(id, undone)?.seq ?? Infinity;
  return (from, to, most) => store.query<Row, [string, number, number, number, number, number]>(`${ROW} AND m.time_created >= ? AND m.time_created <= ? AND seq >= ? AND seq < ? ORDER BY m.time_created DESC, m.id DESC LIMIT ?`)
    .all(id, Math.floor(from / TIES), Math.min(to, end, Number.MAX_SAFE_INTEGER) / TIES, from, Math.min(to, end, Number.MAX_SAFE_INTEGER), most).reverse().map(({ id: named, seq, data }) => {
      const parts = store.query<{ data: string }, [string]>("SELECT data FROM part WHERE message_id = ? ORDER BY time_created, id").all(named).map((part) => JSON.parse(part.data) as Json);
      const message = JSON.parse(data) as Json;
      return { at: seq, end: seq + 1, value: { ...asSecond(message, parts), folder, ...message["role"] === "user" && { comes: true } } };
    });
}

type Read<Result> = (rows: Rows, undone: string | undefined, kept: Apart) => Result;
function conversation<Result>(record: string, read: Read<Result>): Result {
  const cut = record.lastIndexOf("#");
  return readStore(record.slice(0, cut), (store) => saidIn(store, record.slice(cut + 1), read));
}
function saidIn<Result>(store: Database, id: string, read: Read<Result>): Result {
  const session = store.query<{ revert: string | null; directory: string }, [string]>(`SELECT revert, directory FROM ${sessionsIn(store)} WHERE id = ?`).get(id);
  const undone = JSON.parse(session?.revert ?? "null")?.messageID as string | undefined;
  if (isFirst(store)) return read(firstRows(store, id, undone, session?.directory ?? "/"), undone, () => null);
  const end = undone && store.query<{ seq: number }, [string]>("SELECT seq FROM session_message WHERE id = ?").get(undone)?.seq || Infinity;
  const has = (table: string): boolean => store.query("SELECT 1 FROM sqlite_master WHERE name = ?").get(table) !== null, apart = has("session_part");
  const kept = has("blob_ref") ? store.query<{ hash: string; type: string; data: Uint8Array }, [string, string]>("SELECT r.hash, mime AS type, data FROM blob_ref AS r JOIN blob AS b ON b.hash = r.hash WHERE session_id = ? AND r.hash = ?") : null;
  const line = ({ id: message, seq, type, data }: Row): Line => {
    const value = JSON.parse(data) as Json;
    // since 2.4 what the model said may stand in rows of its own, and so may pictures
    const parts = apart && type === "assistant" ? store.query<{ data: string }, [string]>("SELECT data FROM session_part WHERE message_id = ? ORDER BY ordinal").all(message) : [];
    if (parts.length > 0) value["content"] = [...parts.map((part) => JSON.parse(part.data) as Json), ...value["content"] ?? []];
    const held = kept && [data, ...parts.map((part) => part.data)].some((text) => text.includes('"media:')) ? store.query<{ hash: string }, [string, string]>("SELECT hash FROM blob_ref WHERE session_id = ? AND message_id = ?").all(id, message).map(({ hash }) => hash) : [];
    return { at: seq, end: seq + 1, value: { ...value, type, folder: session?.directory ?? "/", ...held.length > 0 && { held } } };
  };
  return read((from, to, most) => store.query<Row, [string, number, number, number]>(
    "SELECT id, seq, type, data FROM session_message WHERE session_id = ? AND seq >= ? AND seq < ? ORDER BY seq DESC LIMIT ?",
  ).all(id, from, Math.min(to, end, Number.MAX_SAFE_INTEGER), most).reverse().map(line), undone, (hash) => { const { type, data } = kept?.get(id, hash) ?? {}; return type && data ? { type, data: Buffer.from(data).toString("base64") } : null; });
}

/** The answer being written, which is read again, as is a message of OpenCode 1 until an answer to it is there: its parts come one after the other. A summary has its text once it is done, and nothing is answered before that. */
const isWritten = ({ value }: Line, behind: readonly Line[]): boolean => value["type"] === "assistant" ? !value["time"]?.completed && !behind.some(({ value }) => /^(?:assistant|user)$/.test(value["type"])) : (value["comes"] === true && behind.length === 0) || (value["type"] === "compaction" && value["status"] === "running" && !behind.some(({ value }) => value["type"] === "assistant"));
/** The answer being written stands in one of the last rows, before what was sent meanwhile. Where none does a summary may be written further up. */
const markOf = (rows: Rows): string => {
  const last = rows(0, Infinity, 3);
  return Bun.hash(JSON.stringify(last.some(({ value }) => value["type"] === "assistant") ? last : rows(0, Infinity, 20))).toString(36);
};

export const records: Records = {
  async reported(running, { kind, value }) {
    if (kind !== "id") return;
    return selected(running, value);
  },
  of,
  read: (record, from = {}) => Promise.resolve(conversation(record, (rows) => {
    const page = (lines: readonly Line[], before: string | null, next = 0, seen = -1): Stretch => {
      const last = lines.at(-1), told = stretch(lines, tell, before, last?.end ?? next, rowsBefore(lines, tell, rows, from));
      const writing = lines.find((line, at) => line === last ? isWritten(line, []) : line.value["type"] === "compaction" && isWritten(line, lines.slice(at + 1)))?.at ?? Infinity;
      return { ...told, after: `${Math.min(Number(told.after), writing)}.${last?.at ?? seen}` };
    };
    if ("after" in from) {
      // where to go on, and the last row that was seen: one that is gone was taken back
      const [next, seen] = from.after.split(".").map(Number) as [number, number];
      if (seen >= 0 && rows(seen, seen + 1, 1).length === 0) return null;
      const lines = rows(next, Infinity, -1), [first] = lines;
      // a summary that is there by now stands before what was told already: that is no news, but another page
      return first && first.at < seen && first.value["type"] === "compaction" && first.value["status"] === "completed" ? null : page(lines, null, next, seen);
    }
    const lines: Line[] = [];
    for (let to = from.before === undefined ? Infinity : Number(from.before); ;) {
      const older = rows(0, to, PAGE);
      lines.unshift(...older);
      if (older.length < PAGE) return page(lines, null);
      to = older[0]!.at;
      const read = page(lines, String(to));
      if (read.entries.length >= PAGE) return read;
    }
  })),
  work: (record, far = false) => Promise.resolve(conversation(record, (rows, undone) => {
    const mark = markOf(rows), kept = followed.get(record), last = kept && (kept.far || !far) && kept.undone === undone ? kept : undefined;
    if (last?.mark === mark) return last.work;
    let lines = last ? rows(last.next, Infinity, -1) : [], whole = false;
    for (let most = far ? ROWS : 20; !last; most *= 5) {
      lines = rows(0, Infinity, most);
      whole = lines.length < most;
      if (whole || most >= ROWS || begunIn(lines.flatMap(({ value }) => tell(value)), true)) break;
    }
    // a row that is still written comes again, and what stands behind it with it
    const open = lines.findIndex((line, at) => isWritten(line, lines.slice(at + 1)));
    const work = last?.work ?? new Work(whole, true);
    for (const { value } of open < 0 ? lines : lines.slice(0, open)) for (const item of tell(value)) work.take(item);
    if (followed.size > 200) followed.clear();
    followed.set(record, { mark, undone, work, next: open < 0 ? lines.at(-1)?.end ?? last?.next ?? 0 : lines[open]!.at, far: far || last?.far === true });
    return work;
  })),
  helper(record, task) {
    const cut = record.lastIndexOf("#"), path = record.slice(0, cut);
    return Promise.resolve(readStore(path, (store) => store.query(`SELECT 1 FROM ${sessionsIn(store)} WHERE id = ? AND parent_id = ?`).get(task, record.slice(cut + 1))) ? `${path}#${task}` : null);
  },
  family(record) {
    const cut = record.lastIndexOf("#"), path = record.slice(0, cut);
    return Promise.resolve(readStore(path, (store) => {
      const table = sessionsIn(store), answers = isFirst(store) ? "message WHERE json_extract(data, '$.role') = 'assistant' AND session_id = family.id ORDER BY time_created DESC, id DESC" : "session_message WHERE type = 'assistant' AND session_id = family.id ORDER BY seq DESC";
      // One that was begun by another shows only what it asks itself (`descendantSessionIDs`). Each call is written down before its tool begins, in an answer that is not over before that, and behind which other rows may stand
      return store.query<{ id: string }, [string]>(`
        WITH RECURSIVE family(id) AS (SELECT id FROM ${table} WHERE id = ?1 AND parent_id IS NULL UNION SELECT one.id FROM ${table} AS one JOIN family ON one.parent_id = family.id)
        SELECT id FROM family WHERE id <> ?1 AND (SELECT json_extract(data, '$.time.completed') IS NULL FROM ${answers} LIMIT 1)
      `).all(record.slice(cut + 1)).map(({ id }) => `${path}#${id}`);
    }));
  },
  ran: (record) => Promise.resolve(conversation(record, (rows) => {
    const modelIn = (value: Json | undefined): unknown => value?.["model"]?.id ?? value?.["modelID"], heldBy = ({ tokens }: Json): number => (tokens?.input ?? 0) + (tokens?.cache?.read ?? 0) + (tokens?.cache?.write ?? 0);
    const answers = rows(0, Infinity, 20).flatMap(({ value }) => value["type"] === "assistant" ? [value] : []), model = modelIn(answers.at(-1));
    // one that is still written counts nothing yet, and what stands before another model's is no count of now
    const tokens = answers.slice(answers.findLastIndex((value) => modelIn(value) !== model) + 1).map(heldBy).findLast((held) => held > 0) ?? 0;
    return { ...typeof model === "string" && { model }, ...tokens > 0 && { tokens } };
  })),
  detail: (record, entry) => Promise.resolve(conversation(record, (rows) => {
    const [at, index] = entry.split(".").map(Number) as [number, number];
    const told = rows(at, at + 1, 1).flatMap(({ value }) => tell(value)), call = told[index];
    if (call?.type !== "call") return null;
    const answer = told.find((item) => item.type === "answer" && item.call === call.call);
    return { given: call.input, answer: answer?.type === "answer" ? answer.text : null };
  })),
  picture: (record, entry, n) => Promise.resolve(conversation(record, (rows, _undone, kept) => {
    const [at, index] = entry.split(".").map(Number) as [number, number], told = rows(at, at + 1, 1).flatMap(({ value }) => tell(value)), item = told[index];
    const holds = item?.type === "call" ? told.find((one) => one.type === "answer" && one.call === item.call) : item, picture = holds && "pictures" in holds ? holds.pictures?.[n] : undefined;
    const apart = picture && APART.exec(picture.data)?.[1];
    return apart ? kept(apart.toLowerCase()) : picture ?? null;
  })),
  mark: async (record) => conversation(record, markOf),
  first(record) {
    const cut = record.lastIndexOf("#"), id = record.slice(cut + 1);
    const from = readStore(record.slice(0, cut), (store) => store.query<{ at: number; ties: number }, [string]>(isFirst(store) ? `SELECT time_created * ${TIES} AS at, ${TIES} AS ties FROM message WHERE session_id = ? ORDER BY time_created LIMIT 1` : "SELECT seq AS at, 1 AS ties FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq LIMIT 1").get(id));
    const said = from ? conversation(record, (rows) => rows(from.at, from.at + from.ties, -1)).flatMap(({ value }) => tell(value)).find((item) => item.type === "user") : undefined;
    // a command that somebody began with says nothing of what it is about
    return Promise.resolve(said && "text" in said && /^\s*[^\s/!]/.test(said.text) ? titled(said.text) : null);
  },
  about(record) {
    const cut = record.lastIndexOf("#"), resume = record.slice(cut + 1);
    const row = readStore(record.slice(0, cut), (store) => store.query<{ folder: string; title: string | null; at: number }, [string]>(
      `SELECT directory AS folder, title, time_updated AS at FROM ${sessionsIn(store)} WHERE id = ?1 AND parent_id IS NULL AND EXISTS (SELECT 1 FROM ${isFirst(store) ? "message WHERE session_id = ?1 AND json_extract(data, '$.role')" : "session_message WHERE session_id = ?1 AND type"} = 'user')`,
    ).get(resume));
    const title = row && (row.title || conversation(record, (rows) => rows(0, Infinity, -1).flatMap(({ value }) => tell(value)).find((item) => item.type === "user"))?.text);
    return Promise.resolve(row && title ? { ...row, resume, title: titled(title) } : null);
  },
};
