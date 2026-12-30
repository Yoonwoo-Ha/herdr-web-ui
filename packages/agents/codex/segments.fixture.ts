import { appendFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Entry } from "../../wire/v1.ts";
import type { Stretch } from "../agent.ts";
import { records } from "./records.ts";

/** What the chat has where somebody went back to, or forked. */
export const BACK = "Conversation reverted to this point";
export const THREAD = "01a2bafa-662b-77b2-8bff-916be58afbb1";

type Line = [type: string, payload: object];
/** Where a rollout goes on from another one, as `history_base` says it. */
export interface Place { thread_id: string; end_ordinal_exclusive: number; end_byte_offset: number }
/** `first`: the ordinal of its first line. `ends`: the byte at which each of its lines does. */
interface Rollout { path: string; id: string; thread: string; first: number; ends: number[] }

const says = (role: "user" | "assistant", text: string): Line => ["response_item", { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] }];
let clock = Date.parse("2026-12-29T03:00:00Z");
/** A home of Codex, in which each rollout begins at the ordinal where it goes on. */
export function homeIn(root: string) {
  const day = join(root, "sessions/2026/12/29"), files = new Map<string, Rollout>();
  mkdirSync(day, { recursive: true });
  const it = {
    root, path: (name: string) => files.get(name)!.path,
    /** Where a rollout ends just now: of one that itself goes on from another by its own id. */
    place: (name: string): Place => { const { id, first, ends } = files.get(name)!; return { thread_id: id, end_ordinal_exclusive: first + ends.length, end_byte_offset: ends.at(-1)! }; },
    /** How many rollouts such a place may mean: by the conversation's id all of its own that have it. */
    holders: ({ thread_id: of, end_ordinal_exclusive: ordinal, end_byte_offset: end }: Place): number => [...files.values()].filter(({ id, thread, first, ends }) => (id === of || thread === of) && ends[ordinal - first - 1] === end).length,
    begin(name: string, base?: object, meta: object = {}, thread = THREAD): string {
      const piece = `01a2bfd6-4a2b-7fd0-a521-${String(files.size).padStart(12, "0")}`, path = join(day, `rollout-2026-12-29T12-00-${String(files.size).padStart(2, "0")}-${thread}${base ? `_${piece}` : ""}.jsonl`);
      files.set(name, { path, id: base ? piece : thread, thread, first: Number((base as Partial<Place>)?.end_ordinal_exclusive) || 0, ends: [] });
      writeFileSync(path, "");
      it.add(name, ["session_meta", { id: thread, ...base && { history_base: base }, ...meta }]);
      return path;
    },
    add(name: string, ...told: Line[]): void {
      const { path, ends } = files.get(name)!, lines = told.map(([type, payload]) => `${JSON.stringify({ timestamp: new Date(clock += 1_000).toISOString(), type, payload })}\n`);
      for (const line of lines) ends.push((ends.at(-1) ?? 0) + Buffer.byteLength(line));
      appendFileSync(path, lines.join(""));
    },
    ran: (call: string, cmd: string, printed: string): Line[] => [["response_item", { type: "function_call", call_id: call, name: "exec_command", arguments: JSON.stringify({ cmd }) }], ["response_item", { type: "function_call_output", call_id: call, output: printed }]],
    /** A question and its answer, and what was run for that. */
    turn: (name: string, asked: string, answer = `${asked}!`, ...ran: Line[]) => it.add(name, ["event_msg", { type: "task_started" }], says("user", asked), ...ran, says("assistant", answer), ["event_msg", { type: "task_complete" }]),
    /** One that somebody stopped on its way. */
    stopped: (name: string, asked: string) => it.add(name, ["event_msg", { type: "task_started" }], says("user", asked), ["event_msg", { type: "turn_aborted", reason: "interrupted" }]),
    archive(name: string): void {
      const file = files.get(name)!, folder = join(root, "archived_sessions"), path = join(folder, basename(file.path));
      mkdirSync(folder, { recursive: true });
      renameSync(file.path, path);
      file.path = path;
    },
  };
  return it;
}

export const words = (entries: readonly Entry[]): string[] => entries.map((entry) => "text" in entry ? entry.text ?? "" : entry.type);
/** All of a conversation, page by page, as somebody reads who scrolls to its beginning. `newest`: the page that is read first. */
export async function whole(record: string): Promise<{ entries: Entry[]; pages: number; newest: Stretch }> {
  const newest = (await records.read(record, { files: true }))!, entries = [...newest.entries];
  let page = newest, pages = 1;
  for (; page.before !== null; pages++) { page = (await records.read(record, { before: page.before, files: true }))!; entries.unshift(...page.entries); }
  if (new Set(entries.map(({ id }) => id)).size !== entries.length) throw new Error(`two entries of ${record} have one id`);
  return { entries, pages, newest };
}
