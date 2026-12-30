import { Database } from "bun:sqlite";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Claim, Records, Running } from "../agent.ts";
import { homedir } from "../homes.ts";
import { type Json, jsonlRecords, type Named, planOf, type Told } from "../jsonl.ts";
import { ownedLock } from "./presence.ts";
import { isWorker, swarmOf } from "./swarm.ts";

const homeDir = (): string => process.env["ANTIGRAVITY_APP_DATA_DIR"] || join(homedir(), ".gemini", "antigravity-cli");
export const brain = (): string => join(homeDir(), "brain");
/** The record of a conversation, in its folder there. */
const LOG = join(".system_generated", "logs", "transcript_full.jsonl");

/** How a side question begins: never the conversation of a pane, whatever words of one stand in it. */
export const BESIDE = "<ovis-side-question/>";

async function firstLine(path: string): Promise<Json | null> {
  try {
    const decode = new TextDecoder();
    let text = "";
    for await (const chunk of Bun.file(path).stream()) {
      text += decode.decode(chunk, { stream: true });
      const end = text.indexOf("\n");
      if (end >= 0) return JSON.parse(text.slice(0, end)) as Json;
      if (text.length > 2_000_000) return null;
    }
    text += decode.decode();
    return text.trim() ? JSON.parse(text) as Json : null;
  } catch { return null; }
}

const ignored = new Map<string, boolean>();
/** Whether a transcript is a side question or a helper's (first line SYSTEM_MESSAGE). */
async function isIgnored(path: string): Promise<boolean> {
  const known = ignored.get(path);
  if (known !== undefined) return known;
  const line = await firstLine(path);
  if (!line) return false;
  const words = String(line["content"] ?? "");
  const is = (line["type"] === "SYSTEM_MESSAGE" && line["source"] === "SYSTEM") || words.startsWith(`<USER_REQUEST>\n${BESIDE}`) || words.startsWith(BESIDE);
  ignored.set(path, is);
  return is;
}

/** Recovered records must belong to this profile and to a main conversation. */
export async function mainAgyRecord(path: string): Promise<boolean> {
  // The lock owner's path already names the real directory. Resolve only
  // the configured root, never a redirected transcript within it.
  const home = await realpath(homeDir()).catch(() => null);
  if (!home) return false;
  const session = basename(resolve(path, "../../.."));
  return path === resolve(home, "brain", session, LOG) && !helpersIn(home, session).size && !await isIgnored(path);
}

/** Helper conversation IDs in Antigravity's summary database (all, or whether one `id` is a helper). */
function helpersIn(home: string, id?: string): Set<string> {
  try {
    using list = new Database(join(home, "conversation_summaries.db"), { readonly: true });
    const sql = `SELECT conversation_id AS id FROM conversation_summaries WHERE (parent_conversation_id != '' OR nesting_depth > 0)${id ? " AND conversation_id = ?" : ""}`;
    const rows = id ? list.query<{ id: string }, [string]>(sql).all(id) : list.query<{ id: string }, []>(sql).all();
    return new Set(rows.map(({ id }) => id));
  } catch { return new Set(); }
}

/** The conversation this pane's process holds open: a path, `begun` for unwritten, undefined when unknown. */
async function ownRecord(running: Running, _records?: readonly string[], fresh = false): Promise<Claim> {
  const found = await ownedLock(running, homeDir(), fresh);
  if (found === undefined && !running.past && process.platform === "linux") {
    const resumed = await running.held?.("agy", fresh);
    if (resumed == null) return resumed;
    if (typeof resumed !== "object" || !("path" in resumed)) return null;
    return await mainAgyRecord(resumed.path) ? resumed : null;
  }
  if (!found) return found;
  if (helpersIn(found.root, found.session).size > 0) return undefined;
  if (!found.exists) return { begun: found.path };
  return await isIgnored(found.path) ? undefined : found.path;
}

/** The one this process holds or herdr names, then the newest of all: in Antigravity's own list, which knows the folders, one stands only later. */
const of: Records["of"] = async ({ session, folder, past, processes }) => {
  const home = homeDir(), dir = join(home, "brain");
  const own = !past && processes.length > 0 ? await ownRecord({ folder, processes, session }) : undefined;
  const here = past && inFolder(home, folder), helpers = helpersIn(home);
  const found = await Promise.all((await readdir(dir).catch(() => [])).filter((name) => (!here || here.has(name)) && !helpers.has(name)).map(async (name) => {
    const path = join(dir, name, LOG);
    return await stat(path).then(({ mtimeMs }) => ({ path, at: name === session ? Infinity : mtimeMs }), () => null);
  }));
  const newest = found.flatMap((file) => file ?? []).sort((a, b) => b.at - a.at).slice(0, 60).map(({ path }) => path), skip = await Promise.all(newest.map(isIgnored));
  const list = newest.filter((_, i) => !skip[i]).slice(0, 40);
  return typeof own === "string" && own ? [own, ...list.filter((path) => path !== own)] : list;
};

/** `file:` and each folder it works in, in the list's words. */
function foldersIn(uris: string | null): string[] {
  try { return (JSON.parse(uris || "[]") as string[]).flatMap((uri) => uri.startsWith("file:") ? [fileURLToPath(uri)] : []); } catch { return []; }
}

/** On Windows letters are the same in either case, and so are `/` and `\\`. */
const same = (folder: string): string => process.platform === "win32" ? resolve(folder).toLowerCase() : folder;

function inFolder(home: string, folder: string): Set<string> {
  try {
    using list = new Database(join(home, "conversation_summaries.db"), { readonly: true });
    const rows = list.query<{ id: string; uris: string | null }, []>("SELECT conversation_id AS id, workspace_uris AS uris FROM conversation_summaries").all();
    return new Set(rows.filter(({ uris }) => foldersIn(uris).some((one) => same(one) === same(folder))).map(({ id }) => id));
  } catch { return new Set(); /* no such list yet */ }
}

/** Its folder is only in Antigravity's own list, which it writes later than the conversation. */
function about(record: string): Named | null {
  const resume = basename(join(record, "../../..")), home = join(record, "../../../../..");
  using list = new Database(join(home, "conversation_summaries.db"), { readonly: true });
  const row = list.query<Json, [string]>("SELECT * FROM conversation_summaries WHERE conversation_id = ?").get(resume), [folder, ...others] = foldersIn(row?.["workspace_uris"] ?? null);
  // a helper's has a parent
  return folder === undefined || row!["parent_conversation_id"] || row!["nesting_depth"] ? null : { resume, folder, others, title: row!["title"] };
}

/** Each line is a step. The answers to a step's calls are the steps right after it, in the order of the calls. */
function tell(line: Json): Told[] {
  const at = Date.parse(line["created_at"]) || null, step: number = line["step_index"];
  const words: string = line["content"] ?? "";
  const note = (text: unknown): Told[] => typeof text === "string" && text.trim() ? [{ type: "note", at, text: text.trim() }] : [];
  const failed = (error: unknown): Told[] => note(error).map((told) => ({ ...told, failed: true }));
  switch (line["type"]) {
    case "USER_INPUT": {
      const text = (/^<USER_REQUEST>([^]*)<\/USER_REQUEST>/.exec(words)?.[1] ?? words).trim();
      return text ? [{ type: "user", at, text, files: [] }] : [];
    }
    case "PLANNER_RESPONSE": return [
      ...line["thinking"]?.trim() ? [{ type: "thinking" as const, at, text: line["thinking"].trim() }] : [],
      ...words.trim() ? [{ type: "text" as const, at, text: words.trim() }] : [],
      ...((line["tool_calls"] ?? []) as Json[]).map((call, index): Told => ({ type: "call", at, call: String(step + 1 + index), name: call["name"], input: inputOf(call["args"] ?? {}), purpose: call["args"]?.["toolSummary"], ...startsBy(call["name"], call["args"] ?? {}, at), ...EDITS.test(call["name"]) && { edits: [call["args"]?.Path] } })),
      ...failed(line["error"]),
      ...line["status"] === "CANCELED" ? [{ type: "note" as const, at, text: "Stopped", of: "stop" as const }, { type: "over" as const }] : line["tool_calls"]?.length ? [] : [{ type: "over" as const }],
      ...((line["tool_calls"] ?? []) as Json[]).flatMap((call) => changedBy(call, at)),
    ];
    // a command that goes on in the background is RUNNING, and has answered all the same
    case "GENERIC": return [{ type: "answer", call: String(step), ok: line["status"] === "RUNNING" ? null : line["status"] === "DONE" && !line["exit_code"], text: timeless(words) || (line["error"] ?? ""), background: startedBy(line["status"], words), makes: CREATED.test(timeless(words)), ...WAITS.test(timeless(words)) && { waits: true }, ...line["status"] === "DONE" && /^Created file\.$/m.test(words) && { edits: "added" as const } }, ...over(stoppedBy(words, at))];
    case "SYSTEM_MESSAGE": return over(endedBy(words, at));
    // a block by the provider stands in its content alone
    case "ERROR_MESSAGE": return failed(line["error"]?.trim() ? line["error"] : words);
    default: return [];
  }
}

type End = Extract<Told, { type: "ended" }>;
const over = (end: End | undefined): Told[] => end ? [end] : [];
/** What a call changes at once: the plan, or helpers that are stopped. */
const changedBy = ({ name, args }: Json, at: number | null): Told[] => name === "update_steps" ? planOf(at, args?.steps, "title") : name !== "manage_subagents" ? []
  : (args?.Action === "kill_all" ? [null] : args?.Action === "kill" ? args.ConversationIds as string[] : []).map((background) => ({ type: "ended", background, at, how: "cancelled" }));
/**
 * What a call says of what it starts. Nobody waits for a daemon, as a server is one and whatever comes back every few
 * minutes. A timer that waits for something else too is over without a word once that has come.
 */
const startsBy = (name: string, { IsDaemon, CronExpression, DurationSeconds }: Json, at: number | null): Pick<Extract<Told, { type: "call" }>, "apart" | "until"> => ({
  ...(IsDaemon === true || CronExpression) && { apart: true }, ...name === "schedule" && at !== null && DurationSeconds > 0 && { until: at + (Number(DurationSeconds) + 10) * 1_000 },
});
const CREATED = /^Created the following subagent:/;
/** A command or a timer, or a helper, also one that goes on by a message: only its first words say so, a file it read may hold the same. */
const startedBy = (status: string, words: string): string | undefined => (status === "RUNNING" ? /^Tool is running as a background task with task id: (\S+\/task-\d+)/ : /^(?:Created the following subagent:\s*\{[^]*?"conversationId"\s*:\s*|Message sent to )"([\da-f-]{36})"/).exec(timeless(words))?.[1];
/** It has stopped for the word of the others in its swarm: for one that names it, or for any. */
const WAITS = /^Waiting for (?:a message that calls on you\b|any message posted after #\d)/;
/** What it stopped itself, or asked after and found ended. */
function stoppedBy(words: string, at: number | null): End | undefined {
  const [, stopped, asked, status = ""] = /^(?:Task "(\S+\/task-\d+)" cancell?ed|Task: (\S+\/task-\d+)\s+Status: (?!RUNNING)(\w+))/.exec(timeless(words)) ?? [], background = stopped ?? asked;
  return background ? { type: "ended", background, at, how: stopped || /^(?:CANCELL?ED|KILLED)$/.test(status) ? "cancelled" : /^(?:FAILED|ERROR)$/.test(status) ? "failed" : undefined } : undefined;
}
const timeless = (words: string): string => words.replace(/^(?:(?:Created|Completed) At:.*\n)+/, "");
/** What a message of its own to the model says has ended: all of it after a new start. */
function endedBy(words: string, at: number | null): End | undefined {
  const [, sender, text = ""] = /\[Message\][ \t]+(?:timestamp=\S+[ \t]+)?sender=(\S+)[ \t]+(?:priority=\S+[ \t]+)?content=([^]*)/.exec(words) ?? [];
  if (sender === "system") {
    if (/^\[Notice\] All your (?:subagents and )?background tasks have been stopped/.test(text)) return { type: "ended", background: null, at, how: "lost" };
    const [, idle, stopped, failed] = /^Subagent (?:([\da-f-]{36}) has gone idle|"?([\da-f-]{36})"? (?:was |has been )?(?:explicitly )?(?:killed|terminated|cancell?ed)|([\da-f-]{36}) (?:has )?(?:failed|errored))\b/.exec(text) ?? [];
    const helper = idle ?? stopped ?? failed ?? /^The subagent .{0,200}? with id "([\da-f-]{36})" encountered an error\b/.exec(text)?.[1];
    return helper ? { type: "ended", background: helper, at, how: idle ? undefined : stopped ? "cancelled" : "failed" } : undefined;
  }
  // a helper reports with a message of its own, and ends with that: of 57 real ones 51 did
  if (sender && /^[\da-f-]{36}$/.test(sender)) return { type: "ended", background: sender, at };
  if (!sender || !/\/task-\d+$/.test(sender) || /^Background command is still running after \d+s\b/.test(text)) return undefined;
  const [, end] = /^Task id "[^"]+" (was canceled|failed|finished)/.exec(text) ?? [];
  // the code stands in one of the first lines, after how long it took and what was left out
  return { type: "ended", background: sender, at, how: end === "was canceled" ? "cancelled" : end === "failed" || (/^(?:.*\n){1,7}?Command exited with code (-?\d+)/.exec(text)?.[1] ?? "0") !== "0" ? "failed" : undefined, ...!end && { rang: true } };
}

const EDITS = /^(?:write|edit)_file$/;
const inputOf = ({ CommandLine, Path, toolSummary, ...rest }: Json): Json => ({
  ...CommandLine === undefined ? {} : { command: CommandLine }, ...Path === undefined ? {} : { path: Path }, ...toolSummary === undefined ? {} : { description: toolSummary }, ...rest,
});

/** A tool can outlive the reply. A cancellation or refused permission can also end it without another planner step. */
function activity(line: Json): Told[] {
  const { type, status, error, tool_calls, content } = line, at = Date.parse(line["created_at"]) || null;
  if (type === "ERROR_MESSAGE") return [{ type: "activity", working: false, failed: true, at }];
  if (type === "USER_INPUT") return [{ type: "activity", working: true, at }];
  if (type === "SYSTEM_MESSAGE" && line["source"] === "SYSTEM" && /\[Message\]\s+(?:timestamp=\S+\s+)?sender=\S+/.test(content)) return [{ type: "activity", working: true, wake: true, at }];
  if (type === "CHECKPOINT") return [{ type: "activity", source: "checkpoint", working: false, at }];
  if (type !== "GENERIC" && type !== "PLANNER_RESPONSE") return [];
  if (status === "CANCELED" || (status === "ERROR" && /: user denied permission\b/.test(error))) return [{ type: "activity", working: false, at }];
  if (type === "PLANNER_RESPONSE") {
    if (status === "ERROR") return [{ type: "activity", working: false, failed: true, at }];
    if (status === "DONE") return [{ type: "activity", working: !!tool_calls?.length, at }];
  }
  return [];
}

const readRecords = () => jsonlRecords({
  of, tell: (line) => [...tell(line), ...activity(line)], about, steers: true,
  // going back to an earlier message counts on from its step
  place: (line) => ({ id: String(line["step_index"]), parent: line["step_index"] > 0 ? String(line["step_index"] - 1) : null, prompt: line["type"] === "USER_INPUT" }),
});
const kept = readRecords();
/** A separately pinned descriptor has its own cache and is never used as the pane's resumable record. */
export const displayRecords = readRecords;

export const records: Records = {
  ...kept, anywhere: true, holds: true, own: ownRecord,
  async work(record, far) {
    const work = await kept.work(record, far), { workers, complete } = swarmOf(record);
    Object.assign(work, { workers, unread: !complete });
    return work;
  },
  async helper(record, task) {
    // the conversations of everybody lie side by side, and a helper writes to who made it, as that one writes to the helper
    const isIts = isWorker(record, task) || (await kept.work(record, true)).made.has(task), path = join(record, "../../../..", task, LOG);
    return isIts && await stat(path).then(() => true, () => false) ? path : null;
  },
};
