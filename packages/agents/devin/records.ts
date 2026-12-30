import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Records, Running, Stretch } from "../agent.ts";
import { homedir, settingsOf } from "../homes.ts";
import { closed, type Json, type Line, PAGE, picturesOf, planOf, rowsBefore, stretch, titled, type Told } from "../jsonl.ts";
import { readStore } from "../stores.ts";
import { begunIn, Work } from "../work.ts";
import { heldBy } from "./locks.ts";

/**
 * Devin keeps all conversations in one database, each as a tree: a message names the one before it, and the conversation its last
 * one. What the model answers is written behind that at once, and again beside it when its tools have answered: only then does the
 * conversation go on there. Another mode, or a summary, begins a new tree with copies of what the model still knows, each of
 * which says which one it was; a summary says as well behind which message it stands. `/revert` only takes the conversation
 * back to an earlier message, and a helper has a tree of its own in the same conversation.
 *
 * So a message goes by the number of the first that it was written as, by which it keeps its place through all of that. A record
 * is named `<database>#<conversation>`, and that of a helper `<database>#<conversation>/<helper>`.
 */

type Says = (name: string) => string | null | undefined;
/** The folder of all it keeps, by what its surroundings say. */
export const folderIn = (told: Says): string => process.platform === "win32" ? join(told("APPDATA") || join(homedir(), "AppData", "Roaming"), "devin") : join(told("XDG_DATA_HOME") || join(told("HOME") || homedir(), ".local", "share"), "devin");
const storeIn = (told: Says): string => join(told("DEVIN_SESSIONS_DIR") || folderIn(told), "cli", "sessions.db");
const ours = (): string => storeIn((name) => process.env[name]);

/** By process, the database it was started with, which stays the same for as long as it runs. */
const stores = new Map<string, { at: number; store: string }>(), KEPT_MS = 30_000;
/** The database of the program in front, and ours. */
async function storesOf({ processes: [front], past }: Pick<Running, "processes" | "past">): Promise<string[]> {
  if (!front || past) return [ours()];
  const key = [front.pid, ...front.argv].join(" ");
  let known = stores.get(key);
  if (!known || Date.now() - known.at >= KEPT_MS) {
    const told = await settingsOf(front.pid, front.argv);
    if (!told) return [ours()];
    if (stores.size > 1_000) stores.clear();
    stores.set(key, known = { at: Date.now(), store: storeIn(told) });
  }
  return [...new Set([known.store, ours()])];
}

const of: Records["of"] = async (running) => {
  const { folder, processes, session } = running, found: string[] = [];
  const named = [session, ...processes.flatMap(({ argv }) => argv.flatMap((word, at) => /^(?:-r|--resume)$/.test(argv[at - 1] ?? "") ? [word] : /^--resume=(.+)$/.exec(word)?.[1] ?? []))];
  for (const path of await storesOf(running)) {
    if (!existsSync(path)) continue;
    try {
      found.push(...readStore(path, (store) => store.query<{ id: string }, [string, string]>(
        "SELECT id FROM sessions WHERE hidden = 0 ORDER BY id IN (SELECT value FROM json_each(?)) DESC, working_directory = ? DESC, last_activity_at DESC LIMIT 40",
      ).all(JSON.stringify(named), folder)).map(({ id }) => `${path}#${id}`));
    } catch { /* one that is still made does not hide the other */ }
  }
  return found;
};

const parsed = (json: string | null | undefined): Json => {
  try { return Object(JSON.parse(json ?? "null")) as Json; } catch { return {}; }
};
const textOf = (content: unknown): string => typeof content === "string" ? content : (Array.isArray(content) ? content as Json[] : []).flatMap((part) => typeof part?.["text"] === "string" ? [part["text"]] : []).join("\n");
const timeOf = (value: unknown): number | null => Date.parse(String(value)) || null;

/** What a message says to a person. One of a shape that is not known says nothing, and keeps nobody from reading the others. */
const tell = (message: Json): Told[] => { try { return saidBy(message); } catch { return []; } };
function saidBy(message: Json): Told[] {
  const { role, metadata, content } = message, { extensions, telemetry }: Json = metadata, more: Json = Object(extensions), at = timeOf(metadata.created_at), text = textOf(content).trim();
  switch (role) {
    case "user": {
      // what Devin itself says in the place of a person
      if (metadata.is_user_input !== true) return [];
      if (message["shell"]) return [{ type: "user", at, text: `! ${text}`, files: [], during: true }];
      // a skill is written down in the place of its name, and beside it what was typed
      const typed = more["chisel/acp-content-blocks"], words = textOf(typed).trim() || text, pictures = picturesOf(typed);
      return words || pictures.pictures ? [{ type: "user", at, text: words, files: [], ...pictures, ...more["message/steer"] === true && { during: true as const } }] : [];
    }
    case "assistant": {
      const { thinking } = message, thought = String(thinking?.thinking ?? thinking ?? "").trim(), calls = (message["tool_calls"] ?? []) as Json[], name = (metadata.response_dimensions as Json[] | undefined)?.find(({ uid }) => uid === "model")?.["kind"]?.Metric?.value;
      if (message["shell"]) return [];
      return [
        ...metadata.generation_model ? [{ type: "runs" as const, runs: { model: { id: metadata.generation_model, name: typeof name === "string" ? name : metadata.generation_model } } }] : [],
        ...thought ? [{ type: "thinking" as const, at, text: thought }] : [],
        ...text ? [{ type: "text" as const, at, text }] : [],
        ...calls.flatMap(({ id, name, arguments: given }): Told[] => { const input = typeof given === "string" ? parsed(given) : Object(given) as Json; return [{ type: "call", at, call: id, name, input, ...typeof input["title"] === "string" && { purpose: input["title"] } }, ...name === "todo_write" ? planOf(at, input["todos"], "content") : []]; }),
        ...calls.length > 0 ? [] : [{ type: "over" as const }],
      ];
    }
    case "tool": {
      const { success, failure_reason: why }: Json = Object(more["chisel/tool_result_meta"]), shell: Json = Object(more["chisel/terminal_output"]), answer = textOf(shell["text"]).trim() || text;
      // a command that says nothing for a while goes on in the background, as does one that a message gets past. Its end wakes the model
      const helper = /^Background subagent started\b/.test(text) ? more["subagent/agent_id"] : undefined, command = telemetry?.operation === "exec" && !shell["exit"] ? /\bCommand running in background with ID: (\w+)/.exec(text)?.[1] : undefined;
      if (message["shell"]) return [...command ? [{ type: "began" as const, at, tasks: [{ id: command, title: message["shell"], kind: "command" as const }] }] : answer ? [{ type: "note" as const, at, text: answer, of: "output" as const }] : []];
      return [
        // a command that failed was run all the same
        { type: "answer", call: message["tool_call_id"], at, ok: success !== false && !shell["exit"]?.exit_code, text: answer, ...picturesOf(content), background: helper ?? command, ...helper && { makes: true }, edits: telemetry?.operation === "write_plan" ? [] : editedBy(more["chisel/file_operations"]) },
        ...helper ? [{ type: "began" as const, at, tasks: [{ id: String(helper), title: "", kind: "helper" as const }] }] : [],
        // nobody is asked what to do in its place
        ...why?.Rejected?.interactive ? [{ type: "over" as const }] : [],
      ];
    }
    case "system": {
      const [, shell, code] = /^Background shell (\S+) exited(?: with code (-?\d+))?/.exec(text) ?? [];
      // of one whose end it has read already the model is told with the next message
      if (shell) return [{ type: "ended", background: shell, at, how: code === "0" ? undefined : code ? "failed" : "cancelled" }, ...metadata.passive === true ? [] : [{ type: "asked" as const }]];
      switch (telemetry?.source) {
        case "response_interrupted": return [{ type: "note", at, text: "Work stopped by user", of: "stop" }, { type: "over" }];
        case "compaction": return [{ type: "note", at, text: (/<summary>([^]*?)<\/summary>/.exec(text)?.[1] ?? text).trim(), of: "summary" }];
        case "subagent_completion": {
          const how = /^\[Background subagent with \S+ (\w+)/m.exec(text)?.[1], ended = how === "completed" ? undefined : how === "failed" ? "failed" as const : "cancelled" as const;
          return [
            { type: "ended", background: String(more["subagent/agent_id"]), at, how: ended }, { type: "asked" },
            { type: "note", at, text: text.replace(/^<(\w+)>\s*(?:\[.*\]\s*)?([^]*?)\s*<\/\1>$/, "$2"), of: "task", ...ended && { ended } },
          ];
        }
        default: return [];
      }
    }
    default: return [];
  }
}
/** What a tool did to files, with all that stood in them before and since. */
const editedBy = (done: unknown): unknown[] | undefined => Array.isArray(done) ? (done as Json[]).map(({ operation, file_path: path, prev_contents: before, new_contents: now, contents = now }) =>
  /^create/.test(operation) ? { added: path, all: contents } : /^(?:delete|remove)/.test(operation) ? { deleted: path, all: before } : { changed: path, before, all: contents }) : undefined;

interface Node { node_id: number; parent_node_id: number | null; chat_message: string; metadata: string | null }
const NODE = "SELECT node_id, parent_node_id, chat_message, metadata FROM message_nodes WHERE session_id = ?";
/** The lines of a conversation from its end back, or from the message `from`, each once: `at` is the number it goes by, `node` where it stands. */
type Back = (from?: number) => Generator<Line & { node: number }>;

function conversation<Result>(record: string, read: (back: Back, store: Database, id: string) => Result): Result {
  const { path, id, helper } = partsOf(record);
  return readStore(path, (store) => saidIn(store, id, helper, read));
}
function saidIn<Result>(store: Database, id: string, helper: string | undefined, read: (back: Back, store: Database, id: string) => Result): Result {
  const one = store.query<Node, [string, number]>(`${NODE} AND node_id = ?`), under = store.query<Node, [string, number, number]>(`${NODE} AND node_id > ? AND parent_node_id = ? ORDER BY node_id DESC`);
  const twin = store.query<{ first: number | null }, [string, number, number, string]>("SELECT min(node_id) AS first FROM message_nodes WHERE session_id = ?1 AND parent_node_id = ?2 AND node_id > ?2 AND node_id < ?3 AND json_extract(chat_message, '$.message_id') = ?4");
  const roleOf = ({ chat_message }: Node): unknown => parsed(chat_message)["role"];
  const firstOf = (node: Node, message: Json): number => {
    const prior: unknown = parsed(node.metadata)["extensions"]?.["compact/prior_node_ids"]?.[0], was = typeof prior === "number" && prior < node.node_id ? one.get(id, prior) : null;
    // a fork has the copy alone
    if (was) return firstOf(was, message);
    return (message["role"] === "assistant" && node.parent_node_id !== null && twin.get(id, node.parent_node_id, node.node_id, message["message_id"])?.first) || node.node_id;
  };
  /** Where it stands now. A step whose tools have not answered hangs behind that already; so does what was taken back, which begins with a person's words, as a talk beside the conversation does. */
  const last = (): Node | null => {
    const end = helper === undefined ? store.query<{ at: number | null }, [string]>("SELECT main_chain_id AS at FROM sessions WHERE id = ?").get(id) : store.query<{ at: number }, [string, string]>("SELECT chain_node_id AS at FROM subagent_heads WHERE session_id = ? AND agent_id = ?").get(id, helper);
    const node = typeof end?.at === "number" ? one.get(id, end.at) : null;
    return node && roleOf(node) !== "assistant" ? under.all(id, node.node_id, node.node_id).find((next) => roleOf(next) === "assistant") ?? node : node;
  };
  return read(function* (from) {
    let before = Infinity;
    for (let node = from === undefined ? last() : one.get(id, from); node;) {
      const value = parsed(node.chat_message), at = firstOf(node, value), next: number | null = parsed(node.metadata)["summarized_from"] ?? node.parent_node_id;
      if (at < before) { before = at; yield { at, end: at + 1, value, node: node.node_id }; }
      node = next !== null && next < node.node_id ? one.get(id, next) : null;
    }
  }, store, id);
}
function partsOf(record: string): { path: string; id: string; helper: string | undefined } {
  const cut = record.lastIndexOf("#"), [id = "", helper] = record.slice(cut + 1).split("/");
  return { path: record.slice(0, cut), id, helper };
}

/** Oldest first, and what tells of a command that a person ran in bash mode marked by that: it is written as a call that no model made. */
function inOrder<L extends Line>(newest: readonly L[]): L[] {
  const lines = newest.toReversed();
  for (const [at, { value }] of lines.entries()) if (value["role"] === "assistant" && value["metadata"]?.telemetry?.operation !== "inference" && value["metadata"]?.request_id === null) {
    const before = lines[at - 1]?.value, command = String(value["tool_calls"]?.[0]?.arguments?.command ?? "a command");
    for (const one of [value, ...before?.["role"] === "user" ? [before] : [], ...lines[at + 1]?.value["role"] === "tool" ? [lines[at + 1]!.value] : []]) one["shell"] = command;
  }
  return lines;
}
/** Such a command stands there as a person's words until it has ended. No message to the model is without this. */
const mayRun = ({ value }: Line): boolean => value["role"] === "user" && value["shell"] === undefined && value["metadata"]?.telemetry?.source === "user" && value["metadata"].extensions?.["chisel/client-message-id"] === undefined;

/** The first of so many lines for which this holds, and all before it. */
function until<L>(lines: Iterable<L>, most: number, isEnough: (line: L) => boolean): { lines: L[]; whole: boolean } {
  const taken: L[] = [];
  for (const line of lines) {
    if (taken.length >= most) return { lines: taken, whole: false };
    taken.push(line);
    if (isEnough(line)) return { lines: taken, whole: false };
  }
  return { lines: taken, whole: true };
}

/** So many messages are read at most to see what went on before, and to find the first of them. */
const FAR = 500, WHOLE = 5_000;
/** By record, what goes on in it, as of this mark. `far`: as far back as somebody looks. */
const followed = new Map<string, { mark: string; work: Work; far: boolean }>();
/** By record, what was said first in it, undefined where it is too long to tell, and the last message there was then: that is not looked for again as it grows. */
const firsts = new Map<string, { mark: string; end: number; first: string | null | undefined }>();
const kept = <Value>(all: Map<string, Value>, record: string, value: Value): Value => { if (all.size > 200) all.clear(); all.set(record, value); return value; };

function markOf(record: string): string {
  const { path, id, helper } = partsOf(record);
  return readStore(path, (store) => store.query("SELECT main_chain_id, (SELECT max(node_id) FROM message_nodes WHERE session_id = ?1), (SELECT chain_node_id FROM subagent_heads WHERE session_id = ?1 AND agent_id = ?2) FROM sessions WHERE id = ?1").values(id, helper ?? null).join());
}

/** What a person said in these messages, the last of which stands first. */
const wordsIn = (newest: readonly Line[]): string[] => inOrder(newest).flatMap(({ value }) => tell(value)).flatMap((item) => item.type === "user" ? [item.text] : []);

export const records: Records = {
  of,
  // another conversation is another process there, with a lock of its own
  holds: true,
  async own(running, _records, fresh) {
    if (running.past) return undefined;
    for (const path of await storesOf(running)) {
      const held = await heldBy(join(dirname(path), "session_locks"), running.processes, fresh);
      if (held === undefined) continue;
      if (held === null) return null;
      if (!existsSync(path)) return { begun: `${path}#${held}` };
      return readStore(path, (store) => store.query("SELECT 1 FROM sessions WHERE id = ?").get(held)) ? `${path}#${held}` : { begun: `${path}#${held}` };
    }
    return undefined;
  },
  read: (record, from = {}) => Promise.resolve(conversation(record, (back): Stretch | null => {
    /** The messages before this one. A long turn is asked for again and again, further back each time, and each of them is read once. */
    const earlier = (first: { node: number } | undefined): Parameters<typeof rowsBefore>[2] => {
      const lines: Line[] = [], rest = first && back(first.node);
      return (_from, _to, most) => {
        for (let next; lines.length <= most && (next = rest?.next()) && !next.done;) lines.push(next.value);
        return inOrder(lines.slice(0, most + 1)).slice(0, -1);
      };
    };
    const page = (lines: readonly (Line & { node: number })[], before: string | null, next: number, seen: number): Stretch => {
      const last = lines.at(-1), told = stretch(lines, tell, before, last?.end ?? next, rowsBefore(lines, tell, earlier(lines[0]), from));
      return { ...told, after: `${last && mayRun(last) ? Math.min(Number(told.after), last.at) : told.after}.${last?.at ?? seen}` };
    };
    if ("after" in from) {
      // where to go on, and the last message that was seen: one that is not there was taken back
      const [next, seen] = from.after.split(".").map(Number) as [number, number], { lines, whole } = until(back(), Infinity, ({ at }) => at < Math.min(next, seen));
      if (seen >= 0 && !lines.some(({ at }) => at === seen)) return null;
      return page(inOrder(whole ? lines : lines.slice(0, -1)).filter(({ at }) => at >= next), null, next, seen);
    }
    for (let most = PAGE; ; most *= 2) {
      const { lines, whole } = until(back(from.before === undefined ? undefined : Number(from.before)), most, () => false), all = inOrder(lines);
      // where older ones go on is the message before these, which stays there whatever the conversation does since
      const start = whole ? 0 : 1 + closed(all.slice(1), tell), read = page(all.slice(start), whole ? null : String(all[start - 1]!.node), 0, -1);
      if (whole || read.entries.length >= PAGE) return read;
    }
  })),
  work(record, far = false) {
    const mark = markOf(record), last = followed.get(record);
    if (last?.mark === mark && (last.far || !far)) return Promise.resolve(last.work);
    return Promise.resolve(conversation(record, (back) => {
      const wide = far || last?.far === true, { lines, whole } = until(back(), FAR, ({ value }) => !wide && begunIn(tell(value), false));
      const work = new Work(whole, false);
      for (const { value } of inOrder(lines)) for (const item of tell(value)) work.take(item);
      return kept(followed, record, { mark, work, far: wide }).work;
    }));
  },
  helper(record, task) {
    const { path, id, helper } = partsOf(record);
    return Promise.resolve(helper === undefined && readStore(path, (store) => store.query("SELECT 1 FROM subagent_heads WHERE session_id = ? AND agent_id = ?").get(id, task)) ? `${path}#${id}/${task}` : null);
  },
  ran: (record) => Promise.resolve(conversation(record, (back) => {
    const answer = until(back(), FAR, ({ value }) => Boolean(value["metadata"]?.generation_model)).lines.at(-1)?.value["metadata"], held: unknown = answer?.metrics?.context_input_tokens;
    return { ...answer?.generation_model && { model: answer.generation_model as string }, ...typeof held === "number" && held > 0 && { tokens: held } };
  })),
  detail: (record, entry) => Promise.resolve(conversation(record, (_back, store, id) => {
    const [at, index] = entry.split(".").map(Number) as [number, number], valueOf = (row: { chat_message: string } | null): Json => parsed(row?.chat_message);
    const call = tell(valueOf(store.query<Node, [string, number]>(`${NODE} AND node_id = ?`).get(id, at)))[index];
    if (call?.type !== "call") return null;
    const answer = tell(valueOf(store.query<Node, [string, number, string]>(`${NODE} AND node_id > ? AND json_extract(chat_message, '$.tool_call_id') = ? ORDER BY node_id LIMIT 1`).get(id, at, call.call)))[0];
    // the call that ends its planning says in a sentence what stands in the file it wrote before
    const plan = call.name === "exit_plan_mode" ? valueOf(store.query<Node, [string, number]>(`${NODE} AND node_id < ? AND json_extract(chat_message, '$.metadata.telemetry.operation') = 'write_plan' ORDER BY node_id DESC LIMIT 1`).get(id, at))["metadata"]?.extensions?.["chisel/file_operations"]?.[0]?.file_path as string | undefined : undefined;
    return { given: { ...call.input, ...plan && { planFilePath: plan } }, answer: answer?.type === "answer" ? answer.text : null, call: call.call };
  })),
  picture: (record, entry, n) => Promise.resolve(conversation(record, (_back, store, id) => {
    const [at, index] = entry.split(".").map(Number) as [number, number], found = store.query<Node, [string, number]>(`${NODE} AND node_id = ?`).get(id, at), item = tell(parsed(found?.chat_message))[index];
    const answer = item?.type === "call" ? tell(parsed(store.query<Node, [string, number, string]>(`${NODE} AND node_id > ? AND json_extract(chat_message, '$.tool_call_id') = ? ORDER BY node_id LIMIT 1`).get(id, at, item.call)?.chat_message))[0] : item;
    return (answer && "pictures" in answer ? answer.pictures : undefined)?.[n] ?? null;
  })),
  mark: (record) => Promise.resolve(markOf(record)),
  first(record) {
    const mark = markOf(record), last = firsts.get(record);
    if (last?.mark === mark) return Promise.resolve(last.first ?? null);
    return Promise.resolve(conversation(record, (back) => {
      const since = until(back(), last ? FAR : 0, ({ at }) => at <= last!.end).lines, grew = last !== undefined && since.at(-1)?.at === last.end;
      const { lines, whole } = grew ? { lines: since, whole: true } : until(back(), WHOLE, () => false), end = lines[0];
      // a command that somebody began with says nothing of what it is about
      const said = grew && last.first !== null ? last.first : whole ? wordsIn(lines).find((text) => /^\s*[^\s/!]/.test(text)) ?? null : undefined, first = said && titled(said);
      if (end && !mayRun(end)) kept(firsts, record, { mark, end: end.at, first });
      return first ?? null;
    }));
  },
  about(record) {
    const { path, id: resume, helper } = partsOf(record);
    const row = helper === undefined ? readStore(path, (store) => store.query<{ folder: string; title: string | null; at: number; others: string | null }, [string]>("SELECT working_directory AS folder, title, last_activity_at AS at, workspace_dirs AS others FROM sessions WHERE id = ? AND hidden = 0 AND main_chain_id IS NOT NULL").get(resume)) : null;
    const title = row && (row.title?.trim() || conversation(record, (back) => wordsIn(until(back(), WHOLE, () => false).lines)[0])), others = parsed(row?.others ?? null);
    return Promise.resolve(row && title ? { resume, folder: row.folder, ...Array.isArray(others) && others.length > 0 && { others: others.filter((one): one is string => typeof one === "string") }, title: titled(title), at: row.at * 1000 } : null);
  },
};
