import { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Records } from "../agent.ts";
import { seen } from "../pi/records.ts";
import { closed, type Json, type Line, PAGE, patched, rowsBefore, stretch, titled, type Told } from "../jsonl.ts";

/** Hermes keeps all conversations in one database, a row for each message. A record is named `<database>#<conversation>`. */
export const STORE = join(process.env["HERMES_HOME"] || (process.platform === "win32" ? join(process.env["LOCALAPPDATA"] ?? homedir(), "hermes") : join(homedir(), ".hermes")), "state.db");

const of: Records["of"] = ({ folder, processes, session }) => {
  try {
    using store = new Database(STORE, { readonly: true });
    const named = [session, ...processes.flatMap(({ argv }) => argv.filter((_, at) => /^(?:-r|--resume)$/.test(argv[at - 1] ?? "")))];
    const rows = store.query<{ id: string }, [string, string]>(
      "SELECT id FROM sessions ORDER BY id IN (SELECT value FROM json_each(?)) DESC, cwd IS ? DESC, source IN ('cli', 'tui') DESC, max(started_at, coalesce(last_activity_at, 0)) DESC LIMIT 40",
    ).all(JSON.stringify(named), folder);
    return Promise.resolve(rows.map(({ id }) => `${STORE}#${id}`));
  } catch { return Promise.resolve([]); }
};

const parsed = (json: string): Json | null => {
  try { return JSON.parse(json) as Json | null; } catch { return null; }
};

const inputOf = (given: string | Json): Json => typeof given === "string" ? parsed(given) ?? { arguments: given } : given;

const EDITS = /^(?:write_file|patch)$/;
/** A patch says in its first list all that it touched, in the others which of those it made or took away, and what it moved among the changes. */
const editedBy = ({ no_change, files_modified: all, files_created: created = [], files_deleted: gone = [], diff = "" }: Json): unknown[] | undefined => {
  if (no_change || !Array.isArray(all)) return no_change ? [] : undefined;
  const moves = Array.from(String(diff).matchAll(/^# Moved: (.+) -> (.+)$/gm), ([, from, to]) => [from, to]), told = [...created, ...gone, ...moves.flat()];
  return [...all.filter((path) => !told.includes(path)), ...gone.map((deleted: unknown) => ({ deleted })), ...moves.flatMap(([from, to]) => patched("move", from, to)), ...created.map((added: unknown) => ({ added }))];
};

/** What a row says to a person. One of a shape that is not known says nothing, and keeps nobody from reading the others. */
const tell = (row: Json): Told[] => { try { return saidBy(row); } catch { return []; } };
function saidBy(row: Json): Told[] {
  const at = Math.round(row["timestamp"] * 1000), text = String(row["content"] ?? "").trim();
  if (row["display_kind"] === "hidden") return [];
  if (row["_compressed_summary"]) return [{ type: "note", at, text, of: "summary" }];
  switch (row["role"]) {
    case "user": return typed(text, at);
    case "assistant": {
      const reasoning = String(row["reasoning"] ?? "").trim(), called = parsed(row["tool_calls"] ?? "[]") as Json[] | null;
      return [
        ...reasoning ? [{ type: "thinking" as const, at, text: reasoning }] : [],
        ...text ? [row["display_kind"] === "failed_turn" ? { type: "note" as const, at, text, failed: true as const } : { type: "text" as const, at, text }] : [],
        ...(called ?? []).map((call): Told => {
          const { name, arguments: given } = call["function"] as { name: string; arguments: string }, input = inputOf(given);
          // a tool that is loaded only when it is called, called by way of another
          const calls = name === "tool_call" ? inputOf(input["calls"] ?? {}) : null, [inner, ...more] = (Array.isArray(calls) ? calls : []) as Json[];
          const made = inner && more.length === 0 ? { name: String(inner["name"]), input: inputOf(inner["arguments"] ?? {}) } : { name, input };
          return { type: "call", at, call: call["id"], ...made, ...EDITS.test(made.name) && { edits: [made.input["path"]] } };
        }),
        ...called?.length ? [] : [{ type: "over" as const }],
      ];
    }
    case "tool": {
      // under the answer, one line of JSON, Hermes may write what else the model should know. A service that is connected answers with a list
      const said = parsed(text) ?? parsed(text.split("\n")[0]!), code = said?.["exit_code"], failed = [said, ...Array.isArray(said?.["results"]) ? said["results"] as (Json | null)[] : []].some((one) => one?.["error"]);
      return [{ type: "answer", call: row["tool_call_id"], ok: !code && !failed && !/^\[Tool execution (?:cancelled|skipped)/.test(text), text: typeof code === "number" ? [said!["output"], said!["error"]].filter(Boolean).join("\n") : text, edits: editedBy(said ?? {}) }];
    }
    default: return [];
  }
}

/** A person's words. Hermes puts the pictures' paths under them, and a whole skill in the place of its name. */
function typed(content: string, at: number): Told[] {
  const [, words = content, pictures = ""] = /^([^]*?)\n\n((?:\[Image attached at: [^\n]+\]\n?)+)(?:\[screenshot\]\n?)+$/.exec(content) ?? [];
  const [, skill] = /^\[IMPORTANT: The user has invoked the "([^"\n]+)" skill/.exec(words) ?? [];
  const more = words.split("\n\nThe user has provided the following instruction alongside the skill invocation: ").slice(1).at(-1) ?? /\n\nUser instruction: ([^]*?)\n\n\[Loaded as part of /.exec(words)?.[1] ?? "";
  const files = Array.from(pictures.matchAll(/^\[Image attached at: (.+)\]$/gm), ([, path]) => basename(path!));
  return content ? [{ type: "user", at, text: skill ? `/${skill} ${more}`.trim() : seen(words), files }] : [];
}

/** What `/undo` took back is not active any more; what was summarized was said all the same. */
const SAID = "FROM messages WHERE session_id = ? AND (active = 1 OR compacted = 1)";

function conversation<Result>(record: string, read: (rows: (from: number, to: number, most: number) => Line[]) => Result): Result {
  const cut = record.lastIndexOf("#"), id = record.slice(cut + 1);
  using store = new Database(record.slice(0, cut), { readonly: true });
  const query = store.query<Json, [string, number, number, number]>(`SELECT * ${SAID} AND id >= ? AND id < ? ORDER BY id DESC LIMIT ?`);
  return read((from, to, most) => query.all(id, from, to, most).reverse().map((value) => ({ at: value["id"], end: value["id"] + 1, value })));
}

const END = Number.MAX_SAFE_INTEGER;

/** Whether something was said in what followed this session: Hermes opens that in its place, unless it is a branch, a helper's or a fresh start, which name this one. */
function wentOn(store: Database, id: string): boolean {
  const after = store.query<Json, [string]>("SELECT id, model_config, EXISTS (SELECT 1 FROM messages WHERE session_id = sessions.id) AS said FROM sessions WHERE parent_session_id = ? AND source <> 'tool' ORDER BY started_at DESC, id DESC");
  for (let at: string | undefined = id, steps = 0; at !== undefined && steps < 32; steps += 1) {
    const next: Json | undefined = after.all(at).find((row) => { const how = parsed(row["model_config"] || "null"); return !["_branched_from", "_delegate_from", "_reset_from"].some((kind) => how?.[kind] === at); });
    if (next?.["said"]) return true;
    at = next?.["id"];
  }
  return false;
}

export const records: Records = {
  async reported(running, { kind, value }) {
    if (kind !== "id") return;
    const path = `${STORE}#${value}`;
    return (await of(running)).includes(path) ? path : { begun: path };
  },
  of,
  read: (record, from = {}) => Promise.resolve(conversation(record, (rows) => {
    if ("after" in from) {
      // where to go on, and the last row that was seen: one that is gone was taken back
      const [next, seen] = from.after.split(".").map(Number) as [number, number];
      if (seen > 0 && rows(seen, seen + 1, 1).length === 0) return null;
      const lines = rows(next, END, -1), told = stretch(lines, tell, null, lines.at(-1)?.end ?? next, rowsBefore(lines, tell, rows, from));
      return { ...told, after: `${told.after}.${lines.at(-1)?.at ?? seen}` };
    }
    for (let most = PAGE; ; most *= 2) {
      const lines = rows(0, from.before === undefined ? END : Number(from.before), most), whole = lines.length < most;
      const page = lines.slice(whole ? 0 : closed(lines, tell)), told = stretch(page, tell, whole ? null : String(page[0]?.at), page.at(-1)?.end ?? 0, rowsBefore(page, tell, rows, from));
      if (whole || told.entries.length >= PAGE) return { ...told, after: `${told.after}.${lines.at(-1)?.at ?? 0}` };
    }
  })),
  detail: (record, entry) => Promise.resolve(conversation(record, (rows) => {
    const [at, index] = entry.split(".").map(Number) as [number, number], call = rows(at, at + 1, 1).flatMap(({ value }) => tell(value))[index];
    if (call?.type !== "call") return null;
    const answer = rows(at, END, -1).flatMap(({ value }) => value["role"] === "tool" && value["tool_call_id"] === call.call ? tell(value) : [])[0];
    return { given: call.input, answer: answer?.type === "answer" ? answer.text : null };
  })),
  // a row stays as it was written, and is only taken back later
  mark(record) {
    const cut = record.lastIndexOf("#");
    using store = new Database(record.slice(0, cut), { readonly: true });
    return Promise.resolve(store.query(`SELECT count(*), max(id) ${SAID}`).values(record.slice(cut + 1)).join());
  },
  first(record) {
    const cut = record.lastIndexOf("#");
    using store = new Database(record.slice(0, cut), { readonly: true });
    // a command that somebody began with says nothing of what it is about
    for (const row of store.query<Json, [string]>(`SELECT * ${SAID} AND role = 'user' ORDER BY id`).iterate(record.slice(cut + 1))) {
      const said = tell(row).find((item) => item.type === "user");
      if (said && "text" in said && /^\s*[^\s/!]/.test(said.text)) return Promise.resolve(titled(said.text));
    }
    return Promise.resolve(null);
  },
  about(record) {
    const cut = record.lastIndexOf("#"), resume = record.slice(cut + 1);
    using store = new Database(record.slice(0, cut), { readonly: true });
    const row = store.query<Json, [string]>("SELECT *, max(started_at, coalesce(last_activity_at, 0)) AS at FROM sessions WHERE id = ? AND source IN ('cli', 'tui')").get(resume);
    // a helper's, and one Hermes opens another for
    if (parsed(row?.["model_config"] || "null")?.["_delegate_from"] || wentOn(store, resume)) return Promise.resolve(null);
    const title = row?.["title"] || conversation(record, (rows) => rows(0, END, -1).flatMap(({ value }) => tell(value)).find((item) => item.type === "user"))?.text;
    return Promise.resolve(row?.["cwd"] && title ? { resume, folder: row["cwd"], title: titled(title), at: row["at"] * 1000 } : null);
  },
};
