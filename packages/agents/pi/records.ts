import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Records, Running } from "../agent.ts";
import type { Runs } from "../../wire/v1.ts";
import { homedir, homeIn, toldTo } from "../homes.ts";
import { type Json, jsonlRecords, endedOf, type NoteKind, patched, picturesOf, planOf, shortenedBy, type Told } from "../jsonl.ts";
import { modelOf } from "./models.ts";

/** A file's folder is named after the one pi ran in, `/` as `-`: whole in pi's own, from the home folder on in omp's. */
const inFolder = (name: string, folder: string): boolean =>
  // on Windows no `-` stands before the whole of one, and letters are the same in either case
  `-${folder.replace(/[/\\:]/g, "-")}`.toLowerCase().endsWith(`-${name.replace(/^-+|-+$/g, "")}`.toLowerCase());

/** The folder that a program made from pi keeps its conversations in, by its command, by what it was given and by where it works. */
type StoreOf = (running: Pick<Running, "folder" | "processes">) => string | Promise<string>;

/** The one herdr names, then those of this folder, then all others, the newest first. */
const of = (storeOf: StoreOf): Records["of"] => async (running) => {
  const { folder, session, past } = running, sessions = await storeOf(running);
  // a store somebody chose has no folders in it
  const files = await Promise.all(["*.jsonl", "*/*.jsonl"].map((names) => Array.fromAsync(new Bun.Glob(names).scan({ cwd: sessions, absolute: true })).catch(() => [])));
  // one that is kept elsewhere is found by its path alone
  if (session && isAbsolute(session)) files.push([session]);
  // a folder that was renamed may be a link to its new place: the same file under two names would be two conversations
  const paths = [...new Set(files.flat())], places = new Map(await Promise.all([...new Set(paths.map((path) => dirname(path)))].map(async (dir) => [dir, await realpath(dir).catch(() => dir)] as const)));
  const found = await Promise.all(paths.map(async (path) => {
    const rank = session && path.includes(session) ? 2 : inFolder(basename(dirname(path)), folder) ? 1 : 0;
    return await stat(path).then(({ mtimeMs }) => [{ path, rank, at: mtimeMs }], () => []);
  }));
  const all = found.flat().sort((a, b) => b.rank - a.rank || b.at - a.at);
  // in a store without folders, and in omp's for the home folder and what is temporary, only the conversations tell theirs
  const those = (past ? all.filter(({ rank, path }) => rank > 0 || dirname(path) === resolve(sessions) || /^-(?:tmp-.*)?$/.test(basename(dirname(path)))) : all);
  return [...new Set(those.map(({ path }) => join(places.get(dirname(path))!, basename(path))))].slice(0, past ? 400 : 40);
};

export const note = (line: Json, text: unknown, kind: NoteKind = {}): Told[] =>
  typeof text === "string" && text.trim() ? [{ type: "note", at: timeOf(line), text: text.trim(), ...kind }] : [];
/** Pi and OmO cut blanks off before they look for the "!" of a command. This before it nobody sees, and it stays: so a message goes as words. */
export const UNSEEN = "\u200b";
/** The same as somebody wrote it. */
export const seen = (text: string): string => text.startsWith(`${UNSEEN}!`) ? text.slice(UNSEEN.length) : text;
export const user = (line: Json, text: string, held: ReturnType<typeof picturesOf> = {}): Told[] => text.trim() || held.pictures ? [{ type: "user", at: timeOf(line), text: seen(text.trim()), files: [], ...held }] : [];
export const timeOf = (line: Json): number | null => Date.parse(line["timestamp"]) || null;

export const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((block) => block.type === "text" ? block.text : `[${block.type}]`).join("\n") : "";

/** A skill somebody asked for stands before their words, all of it; on the screen it is one line. */
const SKILL = /^(?:The user explicitly invoked the "([^"]+)" skill\.[^\n]*\n\n<skill-instruction [^>]*>\n[^]*?\n<\/skill-instruction>|<skill name="([^"]+)"[^>]*>\n[^]*?\n<\/skill>)\s*/;
function asked(text: string): string {
  const [skill, name, other] = SKILL.exec(text) ?? [];
  if (!skill) return text;
  const rest = asked(text.slice(skill.length)).replace(/^<user-request>\n([^]*)\n<\/user-request>$/, "$1");
  return `/skill:${name ?? other} ${rest}`;
}

/** What omp's and OmO's tools say of their plan and of what goes on: what they started, stopped, or found ended. */
function behind(details: Json | undefined, at: number | null): Told[] {
  const { phases, task_id, status, kind, items, async: job, progress, jobs }: Json = details ?? {};
  const began = (tasks: Json[], id: string, ...titles: string[]): Told => ({ type: "began", at, tasks: tasks.map((task) => { const model = task["resolved_model"]?.model_id; return { id: String(task[id]), title: String(titles.map((title) => task[title]).find(Boolean) ?? task[id]).split("\n")[0]!, kind: "helper", ...typeof model === "string" && { model } }; }) });
  return [
    ...Array.isArray(phases) ? planOf(at, phases.flatMap(({ tasks }: Json) => tasks ?? []), "content") : [],
    ...task_id && (status === "running" || kind === "revived") ? [began(items ?? [details], "task_id", "task_summary", "name")] : task_id && ENDS.test(status) ? [ended(task_id, status, at)] : [],
    ...job?.state === "running" && Array.isArray(progress) ? [began(progress, "id", "task")] : [],
    ...(Array.isArray(jobs) ? jobs as Json[] : []).flatMap(({ id, status }) => ENDS.test(status) ? [ended(id, status, at)] : []),
  ];
}
const ENDS = /^(?:completed|failed|error|cancelled|aborted|lost)$/;
export const ended = (id: unknown, status: unknown, at: number | null): Told => ({ type: "ended", background: String(id), at, how: status === "lost" ? "lost" : endedOf(status).ended });

export const untagged = (line: Json): string => textOf(line["content"]).replace(/^<system-(?:notice|reminder)>\s*([^]*?)\s*<\/system-(?:notice|reminder)>$/, "$1");

/** What a line of pi, and of the programs made from it, says to a person. */
export function tell(line: Json): Told[] {
  const at = timeOf(line), message: Json = line["message"] ?? {};
  switch (line["type"]) {
    case "compaction": return [{ type: "note", at, text: String(line["summary"] ?? "").trim(), of: "summary", ...shortenedBy(line["tokensBefore"], line["tokensAfter"]) }];
    case "branch_summary": return note(line, line["summary"]);
    // what an extension says, or wakes the agent with
    case "custom_message": return line["display"] === false ? []
      : line["customType"] === "skill-prompt" ? user(line, `/skill:${line["details"]?.name} ${line["details"]?.args ?? ""}`)
      : note(line, untagged(line));
    case "model_change":
    case "thinking_level_change": return ran(modelOf(line["provider"], line["modelId"]), line["thinkingLevel"], true);
    case "message": break;
    default: return [];
  }
  switch (message["role"]) {
    // omp writes in the person's place too, and says so
    case "user": {
      const content = message["content"], held = picturesOf(content);
      return message["attribution"] === "agent" ? note(line, textOf(content)) : user(line, asked(textOf(held.pictures ? content.filter(({ type }: Json) => type === "text") : content)), held);
    }
    case "assistant": return [
      ...((message["content"] ?? []) as Json[]).flatMap((block): Told[] => {
        if (block["type"] === "toolCall") {
          const { i, summary, task_summary, ...input }: Json = block["arguments"] ?? {};
          const tasks = Array.isArray(input["tasks"]) ? (input["tasks"] as Json[]).flatMap((task) => task["task_summary"] ?? task["description"] ?? []) : [];
          const purpose = i ?? summary ?? task_summary ?? (tasks.join(" · ") || undefined);
          return [{ type: "call", at, call: block["id"], name: block["name"], input: { ...input, ...purpose === undefined ? {} : { description: purpose } }, ...EDITS.test(block["name"]) && { edits: [input["path"]] } }];
        }
        const text = block["type"] === "text" ? block["text"] : block["type"] === "thinking" ? block["thinking"] : "";
        return text?.trim() ? [{ type: block["type"], at, text }] : [];
      }),
      ...note(line, message["errorMessage"], { failed: true, ...limitOf(message["errorMessage"], at) }),
      // The page may start long after the initial choice. The provider can map it to a different level.
      ...ran(modelOf(message["provider"], message["model"]), message["thinkingLevel"]),
      ...message["stopReason"] === "toolUse" ? [] : [{ type: "over" as const }],
    ];
    case "toolResult": return [{ type: "answer", call: message["toolCallId"], at, ok: message["isError"] !== true, text: textOf(message["content"]), ...picturesOf(message["content"]), ...message["details"]?.async?.state === "running" && !message["details"].progress && { background: String(message["details"].async.jobId) }, ...EDITS.test(message["toolName"]) && { edits: editedBy(message["details"] ?? {}) } }, ...behind(message["details"], at)];
    // a command somebody ran with `!`
    case "bashExecution": return [
      ...user(line, `! ${message["command"]}`),
      ...note(line, message["output"], { of: "output" }),
    ];
    default: return [];
  }
}

/** An account of ChatGPT's tells in how many minutes: "You have hit your ChatGPT usage limit (plus plan). Try again in ~90 min." */
const limitOf = (words: unknown, at: number | null): NoteKind => {
  const [found, minutes] = /\busage limit\b[^]*?(?:Try again in ~(\d+) min|$)/i.exec(String(words)) ?? [];
  return found === undefined ? {} : { limit: { opens: minutes && at !== null ? at + Number(minutes) * 60_000 : null } };
};

function ran(model: Runs["model"], level: unknown, choice = false): Told[] {
  const runs: Runs = {};
  if (model) runs.model = model;
  if (typeof level === "string" && level) runs.effort = level;
  return model || runs.effort !== undefined ? [{ type: "runs", runs, ...choice && { choice: true } }] : [];
}

const EDITS = /^(?:edit|write|apply_patch)$/;
/** omp and OmO name the files of an edit in its result, each in its own way. */
const editedBy = ({ perFileResults, result, operation, ...details }: Json): unknown[] | "added" | undefined => {
  if (result?.details?.appliedOperations) return result.details.appliedOperations.flatMap(({ preview }: Json) => patched(preview.operation, preview.filePath, preview.movePath));
  if (operation === "add") return "added";
  const files = (perFileResults ?? [details]) as Json[];
  return files.some(({ path, resolvedPath }) => resolvedPath ?? path)
    ? files.flatMap(({ isError, op, sourcePath, path, resolvedPath }) => isError ? [] : patched(op, sourcePath ?? resolvedPath ?? path, sourcePath && path)) : undefined;
};

/** Each line names the one it follows. What works beside the conversation writes lines that nothing follows. */
const place = (line: Json) => typeof line["id"] !== "string" || line["type"] === "model_usage" ? null : line["type"] === "session" ? { id: "", parent: null, prompt: false } : {
  id: line["id"], parent: line["parentId"] ?? "",
  prompt: ["user", "bashExecution"].includes(line["message"]?.role) || ["branch_summary", "model_change", "thinking_level_change", "session_info", "label"].includes(line["type"]),
};

export const piRecords = (home: string, own: (line: Json) => Told[] = tell, storeOf: StoreOf = () => join(homedir(), home, "agent", "sessions")): Records => ({
  ...jsonlRecords({
    of: of(storeOf), tell: own, place, choices: true,
    about(_, lines) {
      const first = lines.find((line) => line["type"] === "session");
      // omp writes the title over the file's first line, pi each name on a line of its own
      const title = lines.findLast((line) => line["type"] === "session_info")?.["name"] ?? lines.find((line) => line["type"] === "title")?.["title"];
      return first ? { resume: first["id"], folder: first["cwd"], title } : null;
    },
  }),
  async reported(running, { kind, value }) {
    if (kind !== "path" || !isAbsolute(value) || !value.endsWith(".jsonl")) return;
    const path = await realpath(value).catch(() => null), root = await realpath(await storeOf(running)).catch(() => null);
    if (!root) return null;
    if (!path) {
      const parent = await realpath(dirname(value)).catch(() => null);
      return parent && (parent === root || parent.startsWith(root + sep)) ? { begun: join(parent, basename(value)) } : null;
    }
    if (!path.startsWith(root + sep) || !path.endsWith(".jsonl")) return null;
    return (await stat(path)).isFile() ? path : null;
  },
});

/** Pi goes by the folder that it was given, which may begin with `~` or be an address as a browser has one. */
export const records = piRecords(".pi", tell, async ({ folder, processes: [front] }) => {
  const told = await toldTo(front), home = homeIn(told), sessions = told("PI_CODING_AGENT_SESSION_DIR");
  const at = (given: string): string => {
    let path = given.replace(/^~(?=[\\/]|$)/, () => home);
    if (/^file:\/\//.test(path)) try { path = fileURLToPath(path); } catch { /* Pi starts with no address of another PC */ }
    return resolve(folder, path);
  };
  return sessions ? at(sessions) : join(at(told("PI_CODING_AGENT_DIR") || join(home, ".pi", "agent")), "sessions");
});
