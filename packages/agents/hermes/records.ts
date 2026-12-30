import { basename, join } from "node:path";
import type { Runs } from "../../wire/v1.ts";
import type { Records } from "../agent.ts";
import { seen } from "../pi/records.ts";
import { closed, type Json, type Line, PAGE, patched, rowsBefore, stretch, titled, type Told } from "../jsonl.ts";
import { readStore } from "../stores.ts";
import { homesOf, profilesBeside } from "./homes.ts";
import { columnsIn, isHelpers, lastOf, pastIn } from "./past.ts";

/** Hermes keeps all conversations of a home in one database, a row for each message. A record is named `<database>#<conversation>`. */
const of: Records["of"] = async (running) => {
  const { folder, processes, session, past } = running, named = [session, ...processes.flatMap(({ argv }) => argv.filter((_, at) => /^(?:-r|--resume)$/.test(argv[at - 1] ?? "")))];
  const found = (await homesOf(running)).flatMap((home) => {
    const path = join(home, "state.db");
    try {
      return readStore(path, (store) => past ? pastIn(store, folder) : store.query<{ id: string }, [string, string]>(
        `SELECT id FROM sessions ORDER BY id IN (SELECT value FROM json_each(?)) DESC, cwd IS ? DESC, source IN ('cli', 'tui') DESC, ${columnsIn(store).has("last_activity_at") ? "max(started_at, coalesce(last_activity_at, 0))" : "started_at"} DESC LIMIT 40`,
      ).all(JSON.stringify(named), folder).map(({ id }) => id)).map((id) => `${path}#${id}`);
    } catch { return []; }
  });
  const isNamed = (record: string): boolean => named.includes(record.slice(record.lastIndexOf("#") + 1));
  return [...found.filter(isNamed), ...found.filter((record) => !isNamed(record))].slice(0, 40);
};

const parsed = (json: string): Json | null => {
  try { return JSON.parse(json) as Json | null; } catch { return null; }
};

const inputOf = (given: string | Json): Json => typeof given === "string" ? parsed(given) ?? { arguments: given } : given;

/** The tools that a call uses. One that is loaded only when it is used goes by way of another, which may be told several at once. */
function toolsOf(call: Json): { name: string; input: Json }[] {
  const { name, arguments: given } = call["function"] as { name: string; arguments: string }, input = inputOf(given), calls = name === "tool_call" ? inputOf(input["calls"] ?? {}) : null, inner = (Array.isArray(calls) ? calls : []) as Json[];
  return inner.length > 0 && inner.every((one) => one?.["name"]) ? inner.map((one) => ({ name: String(one["name"]), input: inputOf(one["arguments"] ?? {}) })) : [{ name, input }];
}
/** Such a call has one id for all of them, and gets one answer. */
const partOf = (call: string, n: number): string => n === 0 ? call : `${call}/${n}`;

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
        ...(called ?? []).flatMap((call) => toolsOf(call).map(({ name, input }, n): Told => ({ type: "call", at, call: partOf(call["id"], n), name, input, ...EDITS.test(name) && { edits: [input["path"]] } }))),
        ...called?.length ? [] : [{ type: "over" as const }],
      ];
    }
    case "tool": {
      // under the answer, one line of JSON, Hermes may write what else the model should know. A service that is connected answers with a list
      const said = parsed(text) ?? parsed(text.split("\n")[0]!), results = Array.isArray(said?.["results"]) ? said["results"] as (Json | null)[] : [], code = said?.["exit_code"], uses = Array.from({ length: row["uses"] ?? 1 }, (_, n) => n);
      const answer = (n: number, ok: boolean, text: string): Extract<Told, { type: "answer" }> => ({ type: "answer", call: partOf(row["tool_call_id"], n), ok, text });
      if (row["tool_name"] === "tool_call" && results.length > 0) return uses.map((n) => {
        const own = results.find((one) => one?.["index"] === n) ?? { error: "" }, came = own["error"] ?? own["response"] ?? "";
        return answer(n, !("error" in own), typeof came === "string" ? came : JSON.stringify(came));
      });
      const failed = [said, ...results].some((one) => one?.["error"]), ok = !code && !failed && !/^\[Tool execution (?:cancelled|skipped)/.test(text);
      // what became of all of them at once is told of the first
      return uses.map((n) => n > 0 ? answer(n, ok, "") : { ...answer(n, ok, typeof code === "number" ? [said!["output"], said!["error"]].filter(Boolean).join("\n") : text), edits: editedBy(said ?? {}) });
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
  return readStore(record.slice(0, cut), (store) => {
    const query = store.query<Json, [string, number, number, number]>(`SELECT * ${SAID} AND id >= ? AND id < ? ORDER BY id DESC LIMIT ?`);
    return read((from, to, most) => {
      const several = new Map<string, number>();
      return query.all(id, from, to, most).reverse().map((value) => {
        for (const [call, uses] of severalIn(value)) several.set(call, uses);
        const uses = several.get(value["tool_call_id"]);
        // some models give a later call the same id: with this count its answer would be of tools that are not there, and no page would end before it
        several.delete(value["tool_call_id"]);
        return { at: value["id"], end: value["id"] + 1, value: uses ? { ...value, uses } : value };
      });
    });
  });
}
/** By its id how many tools a call of this row uses, where those are several: an answer does not tell that where all of them failed at once. */
function severalIn(row: Json): [call: string, uses: number][] {
  if (!row["tool_calls"]?.includes('"tool_call"')) return [];
  try { return ((parsed(row["tool_calls"]) ?? []) as Json[]).flatMap((call) => { const uses = toolsOf(call).length; return uses > 1 ? [[call["id"], uses]] : []; }); } catch { return []; }
}

const END = Number.MAX_SAFE_INTEGER;

/** What it runs stands with the conversation, and not with what was said in it. */
function runsIn(record: string): Runs | undefined {
  const cut = record.lastIndexOf("#");
  try {
    const row = readStore(record.slice(0, cut), (store) => store.query<Json, [string]>("SELECT model, model_config AS config FROM sessions WHERE id = ?").get(record.slice(cut + 1))), id: unknown = row?.["model"];
    const { reasoning_config: how, reasoning_effort: level }: Json = parsed(row?.["config"] || "null") ?? {}, effort: unknown = how?.enabled === false ? "none" : typeof how === "string" ? how : how?.effort ?? level;
    return typeof id === "string" && id ? { model: { id, name: id.slice(id.lastIndexOf("/") + 1) }, effort: typeof effort === "string" ? effort : null } : undefined;
  } catch { return undefined; /* an older one keeps no word of that */ }
}

export const records: Records = {
  async reported(running, { kind, value }) {
    if (kind !== "id") return;
    const homes = await homesOf(running), all = [...homes, ...await profilesBeside(homes)].map((home) => join(home, "state.db"));
    const store = all.find((path) => { try { return readStore(path, (store) => store.query("SELECT 1 FROM sessions WHERE id = ?").get(value) !== null); } catch { return false; } });
    return store ? `${store}#${value}` : { begun: `${all[0]!}#${value}` };
  },
  of,
  async read(record, from = {}) {
    const page = conversation(record, (rows) => {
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
    }), runs = page && runsIn(record);
    return page && { ...page, ...runs && { runs } };
  },
  detail: (record, entry) => Promise.resolve(conversation(record, (rows) => {
    const [at, index] = entry.split(".").map(Number) as [number, number], call = rows(at, at + 1, 1).flatMap(({ value }) => tell(value))[index];
    if (call?.type !== "call") return null;
    const answer = rows(at, END, -1).flatMap(({ value }) => value["role"] === "tool" && call.call.startsWith(value["tool_call_id"]) ? tell(value) : []).find((item) => item.type === "answer" && item.call === call.call);
    return { given: call.input, answer: answer?.type === "answer" ? answer.text : null };
  })),
  // a row stays as it was written, and is only taken back later
  mark(record) {
    const cut = record.lastIndexOf("#");
    return Promise.resolve(readStore(record.slice(0, cut), (store) => store.query(`SELECT count(*), max(id) ${SAID}`).values(record.slice(cut + 1)).join()));
  },
  first(record) {
    const cut = record.lastIndexOf("#");
    return Promise.resolve(readStore(record.slice(0, cut), (store) => {
      // a command that somebody began with says nothing of what it is about
      for (const row of store.query<Json, [string]>(`SELECT * ${SAID} AND role = 'user' ORDER BY id`).iterate(record.slice(cut + 1))) {
        const said = tell(row).find((item) => item.type === "user");
        if (said && "text" in said && /^\s*[^\s/!]/.test(said.text)) return titled(said.text);
      }
      return null;
    }));
  },
  about(record) {
    const cut = record.lastIndexOf("#"), resume = record.slice(cut + 1), row = readStore(record.slice(0, cut), (store) => store.query<Json, [string]>("SELECT * FROM sessions WHERE id = ?").get(resume));
    if (!row || isHelpers(row)) return Promise.resolve(null);
    const title = row["title"] || conversation(record, (rows) => rows(0, END, -1).flatMap(({ value }) => tell(value)).find((item) => item.type === "user"))?.text;
    return Promise.resolve(row["cwd"] && title ? { resume, folder: row["cwd"], title: titled(title), at: lastOf(row) * 1000 } : null);
  },
};
