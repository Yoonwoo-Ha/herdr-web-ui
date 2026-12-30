import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Task } from "../../wire/v1.ts";
import type { Records } from "../agent.ts";
import { beside, type Json, jsonlRecords, KNOWN, patched, picturesOf, shortenedBy, type Told } from "../jsonl.ts";
import { kindOf } from "../work.ts";
import { isStore, stores } from "./store.ts";

const HOME = process.env["GROK_HOME"] || join(homedir(), ".grok");

/** Windows takes the same letter in either case for one. */
const same = (a: string, b: string): boolean => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** The conversation Grok says this process is in, then the one herdr or its command names, then the newest of its folder. */
const of: Records["of"] = async ({ folder, processes, session, past }) => {
  const open: Json[] = await beside(join(HOME, "active_sessions.json")).then(JSON.parse).catch(() => []);
  const names = [
    ...processes.flatMap(({ pid }) => open.filter((own) => own["pid"] === pid).sort((a, b) => Date.parse(b["opened_at"]) - Date.parse(a["opened_at"])).map((own) => String(own["session_id"]))), session,
    ...processes.flatMap(({ argv }) => argv.filter((_, at) => /^(?:-r|--resume|-s|--session-id)$/.test(argv[at - 1] ?? ""))),
  ];
  const sessions = join(HOME, "sessions");
  const found = await Promise.all((await readdir(sessions).catch(() => [])).map(async (group) => {
    // a long folder's group has a short name, and the folder in a file; where that is missing only the conversations tell it
    const whole = /^(?:%2F|[a-z]%3A)/i.test(group);
    const here = whole ? same(group, encodeURIComponent(folder)) : await beside(join(sessions, group, ".cwd")).then((cwd) => cwd.trim() === folder, () => past === true);
    const ids = await readdir(join(sessions, group)).catch(() => []);
    return await Promise.all(ids.filter((id) => here || names.includes(id)).map(async (id) => {
      const path = join(sessions, group, id, "updates.jsonl");
      return await stat(path).then(({ mtimeMs }) => [{ path, mtimeMs }], () => []);
    }));
  }));
  const rank = (path: string): number => { const at = names.indexOf(basename(dirname(path))); return at < 0 ? names.length : at; };
  return found.flat(2).sort((a, b) => rank(a.path) - rank(b.path) || b.mtimeMs - a.mtimeMs).slice(0, past ? 100 : 20).map(({ path }) => path);
};

const OPENS = "<system-reminder>", CLOSES = "</system-reminder>";
/** What Grok tells itself stands in a person's place, and only its beginning says so. While there is no more than a part of that, it may be either. */
const isOpen = (text: string): boolean => OPENS.startsWith(text), isNotice = (text: string): boolean => isOpen(text) || text.startsWith(OPENS);
const timeOf = ({ params, timestamp }: Json): number | null => params["_meta"]?.["agentTimestampMs"] ?? (timestamp * 1000 || null);
/** A message may come in several lines, each with a part: its number, when it began, its words in the lines before this one, and those with this one. */
interface Message { of: unknown; at: number | null; first: string; text: string }
function messageIn(line: Json): Message | undefined {
  const { update } = line["params"] ?? {}, { promptIndex: of, hideFromScrollback: isHidden } = update?._meta ?? {}, before: Message | undefined = line["before"];
  if (update?.sessionUpdate !== "user_message_chunk" || isHidden) return isHidden ? before : undefined;
  // older versions do not number them: there only a notice goes on, until its end
  const last = before && before.of === of && (of !== undefined || (isNotice(before.text) && !before.text.includes(CLOSES))) ? before : undefined, first = last?.text ?? "";
  return { of, at: last ? last.at : timeOf(line), first, text: `${first}${update.content ? textOf([update.content]) : ""}`.trimStart() };
}
const joins = (line: Json, last: Json | undefined): Json => { const before = last && messageIn(last); return before ? { ...line, before } : line; };
/** What a notice says so far: what may be the beginning of its end is none of that. */
function inside(text: string): string {
  const [told = "", end] = text.slice(OPENS.length).split(CLOSES);
  let cut = end === undefined ? CLOSES.length - 1 : 0;
  while (!told.endsWith(CLOSES.slice(0, cut))) cut--;
  return told.slice(0, told.length - cut);
}
/** What stands in the place of a person's words: theirs, or what wakes Grok as something has ended behind its turn. */
function said(line: Json, { content, _meta: meta }: Json, at: number | null): Told[] {
  if (meta?.hideFromScrollback) return [];
  const { first, text } = messageIn(line)!;
  if (isOpen(text)) return [];
  if (text.startsWith(OPENS)) {
    const words = inside(text).slice(inside(first).length).trim();
    return [...words ? [{ type: "note" as const, at, text: words, of: "task" as const }] : [], { type: "asked" }];
  }
  const held = picturesOf([content]), words = held.pictures ? "" : textOf([content]).trim();
  return words || held.pictures ? [{ type: "user", at, text: words, files: [], ...held }] : [];
}

const STANDS: Readonly<Record<string, Task["state"]>> = { running: "runs", completed: "done", failed: "failed", timed_out: "failed", cancelled: "cancelled", canceled: "cancelled", killed: "cancelled", lost: "lost" };
/** A list has every task that Grok knows of then: that of a program started anew begins empty. */
const listed = (tasks: unknown, at: number | null): Told => ({ type: "tasks", at, tasks: (Array.isArray(tasks) ? tasks as Json[] : []).flatMap(({ task_id: id, kind, status, started_at: began, ended_at: ended, ...about }) => {
  const state = STANDS[status], title = [about["display_command"], about["command"], about["description"]].find((words) => typeof words === "string" && words.trim()) as string | undefined;
  return typeof id === "string" && state ? [{ id, title: (title ?? id).trim().split("\n")[0]!, state, began: Date.parse(began) || null, ended: Date.parse(ended) || null, ...kindOf(String(kind)) }] : [];
}) });

/** What a line says to a person, and before that what somebody wrote that began as a notice does: only this line shows that it is none. */
function tell(line: Json): Told[] {
  const before: Message | undefined = line["before"], now = messageIn(line), isTheirs = before && before !== now && before.text && isOpen(before.text) && !(now?.first && isNotice(now.text));
  const told: Told[] = isTheirs ? [{ type: "user", at: before.at, text: before.text, files: [] }] : [];
  // one of a shape that is not known shows that too
  try { told.push(...toldBy(line)); } catch { /* and says nothing itself */ }
  return told;
}
function toldBy(line: Json): Told[] {
  const { update } = line["params"] as { update: Json }, at = timeOf(line);
  const text = (type: "text" | "thinking", words: unknown): Told[] => typeof words === "string" && words.trim() ? [{ type, at, text: words.trim() }] : [];
  switch (update["sessionUpdate"]) {
    case "user_message_chunk": { const id: unknown = update["_meta"]?.modelId; return [...said(line, update, at), ...typeof id === "string" && id ? [{ type: "runs" as const, runs: { model: { id, name: id } } }] : []]; }
    case "agent_message_chunk": return text("text", update["content"].text);
    case "agent_thought_chunk": return text("thinking", update["content"].text);
    case "tool_call": return [{ type: "call", at, call: update["toolCallId"], name: update["_meta"]?.["x.ai/tool"]?.name ?? update["title"], input: update["rawInput"] ?? {}, edits: update["kind"] === "edit" || /replace|write|edit|create/.test(update["_meta"]?.["x.ai/tool"]?.name) ? [update["rawInput"]?.file_path] : [] }];
    case "tool_call_update": {
      const { status, content, rawOutput: raw } = update;
      if (status !== "completed" && status !== "failed") return [];
      const blocks = (content ?? []).flatMap((block: Json) => block["content"] ?? []) as Json[];
      return [{
        type: "answer", call: update["toolCallId"], ok: status === "completed" && !raw?.exit_code, ...picturesOf(blocks),
        text: textOf(blocks) || String(raw?.Content?.content ?? raw?.EditsApplied?.tool_output_for_prompt ?? ""),
        edits: editedBy(content ?? [], raw?.EditsApplied ?? {}),
      }];
    }
    // what the model's service answered in the place of a reply
    case "retry_state": return update["type"] === "failed" && typeof update["message"] === "string" && update["message"] ? [{ type: "note", at, text: update["message"].trim(), failed: true }] : [];
    case "background_tasks": return [listed(update["tasks"], at)];
    case "turn_completed": return [...update["stop_reason"] === "cancelled" ? [{ type: "note" as const, at, text: "Turn cancelled", of: "stop" as const }] : [], { type: "over" }];
    case "auto_compact_completed": return [{ type: "note", at, text: String(update["summary_preview"] ?? "").trim(), of: "summary", ...shortenedBy(update["tokens_before"], update["tokens_after"]) }];
    default: return [];
  }
}

/** Where nothing was before, there was no file, unless it says that it was one. */
const editedBy = (content: readonly Json[], { absolute_path: whole, tool_output_for_prompt: said }: Json): unknown[] | undefined => {
  const diffs = content.filter((block) => block["type"] === "diff");
  if (diffs.length === 0) return whole ? [whole] : undefined;
  return diffs.flatMap(({ path, oldText }) => patched(oldText || /has been updated/.test(said) ? "update" : "add", diffs.length === 1 && whole ? whole : path));
};

const textOf = (blocks: readonly Json[]): string => blocks.map((block) => block["type"] === "text" ? block["text"] : `[${block["type"]}]`).join("\n");

const kept = jsonlRecords({
  of, tell, joins,
  async about(record) {
    const { info, generated_title: title } = JSON.parse(await beside(join(dirname(record), "summary.json"))) as Json;
    return { resume: info.id, folder: info.cwd, title };
  },
  place: ({ params }) => {
    const { update } = params;
    if (update.sessionUpdate === "rewind_marker") return { without: String(update.target_prompt_index) };
    return update.sessionUpdate === "user_message_chunk" ? { id: String(update._meta.promptIndex), parent: null, prompt: false } : null;
  },
});
const logs: typeof kept = {
  ...kept,
  async read(record, from = {}) {
    const page = await kept.read(record, from), isNewest = !("after" in from) && from.before === undefined;
    // only a person's words say which model they were for, and those may stand pages before
    const runs = page && !page.runs && isNewest ? (await kept.work(record, true)).runs : undefined;
    return page && { ...page, ...runs && { runs } };
  },
};
/** Its first version writes a log, and the second one a store. */
const by = (record: string): typeof stores => isStore(record) ? stores : logs;
export const records: Records = {
  ...logs,
  // whoever only compares many with a screen needs none of what is looked for further back
  known: async (record) => (await (isStore(record) ? stores : kept).read(record))?.shown.slice(-KNOWN) ?? [],
  read: (record, from) => by(record).read(record, from), work: (record, far) => by(record).work(record, far), detail: (record, entry, end) => by(record).detail(record, entry, end),
  picture: (record, entry, n, end) => isStore(record) ? Promise.resolve(null) : logs.picture!(record, entry, n, end),
  mark: (record) => by(record).mark(record), first: (record) => by(record).first!(record), about: (record) => by(record).about(record),
};
