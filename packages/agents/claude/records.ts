import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import * as z from "zod/mini";
import type { Runs } from "../../wire/v1.ts";
import type { Records, Running } from "../agent.ts";
import { type Home, homedir, homesFor, readJson } from "../homes.ts";
import { projectOf, recordsIn, saidIn } from "./projects.ts";
import { modelOf, runsAfter } from "./models.ts";
import { pagesIn } from "./pages.ts";
import { scratch } from "./scratch.ts";
import { answeredBy, answeredTo, delivered, isPoll } from "./scripts.ts";
import { restOf, stopOf, teamOf, workersOf } from "./team.ts";
import { endedOf, type Json, jsonlRecords, newestOf, type NoteKind, picturesOf, planOf, shortenedBy, stepIs, type Told } from "../jsonl.ts";

const homesOf = (running: Parameters<typeof homesFor>[0]): Promise<Home[]> =>
  homesFor(running, ".claude", "CLAUDE_CONFIG_DIR", async (at) => (await Promise.all(running.processes.map(({ pid }) => noteOf([{ at }], pid)))).some(Boolean));
/** The home of these processes: the one that conversation is in, where several may be it. Of a Claude that stands behind them, with a home that none of them was given, its record alone says so. */
export async function homeOf(processes: Running["processes"], record = ""): Promise<Home> {
  const homes = await homesOf({ processes }), own = dirname(dirname(dirname(record)));
  return homes.find(({ at }) => record.startsWith(join(at, "projects", sep))) ?? (record.startsWith(join(own, "projects", sep)) ? { at: own, given: own } : homes[0]!);
}

/** What Claude notes of this process, the conversation it is in among it. */
const noteOf = async (homes: readonly Pick<Home, "at">[], pid: number): Promise<Json | null> => {
  const notes = await Promise.all(homes.map(({ at }) => readFile(join(at, "sessions", `${pid}.json`), "utf8").then(JSON.parse).catch(() => null)));
  return notes.find((note) => typeof note?.sessionId === "string") ?? null;
};
/** Whether that note is not of a dead process that had the same number: by the start of it, as Claude writes that. On Windows nobody tells. */
async function isOf(pid: number, start: string): Promise<boolean> {
  if (process.platform === "linux") return /^.*\) (?:\S+ ){19}(\d+)/s.exec(await readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""))?.[1] === start;
  if (process.platform !== "darwin") return false;
  const told = await Bun.$`/bin/ps -o lstart= -p ${pid}`.env({ LC_ALL: "C", TZ: "UTC" }).quiet().nothrow().text(), words = (text: string): string => text.trim().replace(/\s+/g, " ");
  return words(told) !== "" && words(told) === words(start);
}

/** By record, how far it was read for who wrote its last lines, and whether that was a program. */
const writers = new Map<string, { end: number; fed: boolean }>();
/** `claude -p` wrote its last lines, or the SDK. One that somebody goes on with in a terminal is theirs again. */
async function fed(record: string): Promise<boolean> {
  const { size } = await stat(record), known = writers.get(record), before = known && known.end <= size ? known : undefined;
  if (before?.end === size) return before.fed;
  const lines = await newestOf(record, before?.end, ({ type }) => type === "user" || type === "assistant");
  const by = lines.findLast(({ value }) => typeof value["entrypoint"] === "string")?.value["entrypoint"] as string | undefined;
  const now = { end: lines.at(-1)?.end ?? before?.end ?? 0, fed: by?.startsWith("sdk") ?? before?.fed ?? false };
  if (writers.size > 1_000) writers.clear();
  writers.set(record, now);
  return now.fed;
}

/** The conversation Claude says this process is in, or herdr, then the newest of its folder: among them the one its command names, which `/clear` leaves. */
const of: Records["of"] = async ({ folder, processes, session, past }) => {
  const named: string[] = [], begun: string[] = [], noted: { pid: number; cwd: string; parked: boolean }[] = [], homes = await homesOf({ processes, past });
  for (const { pid, argv } of processes) {
    const own = await noteOf(homes, pid);
    if (typeof own?.["cwd"] === "string") noted.push({ pid, cwd: own["cwd"], parked: Boolean(own["parkedJobId"]) });
    // one that went on in the background and was opened again here is another by now, and the note stays on the old one
    if (own && !own["parkedJobId"]) named.unshift(own["sessionId"]);
    begun.push(argv[argv.findIndex((word) => /^(?:--resume|-r|--session-id)$/.test(word)) + 1] ?? "");
  }
  if (session) named.push(basename(session, ".jsonl"));
  const ids = [...new Set([...named, ...begun])].filter((name) => /^[\da-f-]{36}$/.test(name));
  const found = (await Promise.all(homes.map(async ({ at }) => {
    const all = join(at, "projects");
    // where its pane is, and where Claude says that it is
    const here = [...past ? await saidIn(all, folder) : await inFolder(all, folder), ...await existing(noted.filter(({ cwd }) => cwd !== folder).flatMap(({ cwd }) => ids.map((id) => join(all, projectOf(cwd), `${id}.jsonl`))))];
    // a parked note does not follow what is open here now
    const near = noted.length > 0 && !noted.some(({ parked }) => parked) ? JSON.stringify([folder, noted]) : null;
    const files = new Set([...await placesOf(all, ids, near, here), ...here]);
    const there = (await Promise.all([...files].map((path) => stat(path).then(({ mtimeMs }) => [{ path, at: mtimeMs, id: basename(path, ".jsonl") }], () => [])))).flat().sort((a, b) => b.at - a.at);
    let room = past ? 100 : 20;
    return there.filter(({ id }) => ids.includes(id) || room-- > 0);
  }))).flat();
  // a copy of a home has the same conversations, and all of them newer: of the same one that of the likelier home stands first
  const last = new Map<string, number>();
  for (const { id, at } of found) last.set(id, Math.max(at, last.get(id) ?? 0));
  const newest = found.filter(({ id }) => !named.includes(id)).sort((a, b) => last.get(b.id)! - last.get(a.id)!);
  return [...named.flatMap((name) => found.filter(({ id }) => id === name)), ...newest].map(({ path }) => path);
};

/** Those of these files that are there. */
const existing = async (paths: readonly string[]): Promise<string[]> => (await Promise.all(paths.map((path) => stat(path).then(() => [path], () => [])))).flat();
/** By home and conversation, the files it was found in last, when, and what stood beside it then. */
const placed = new Map<string, { at: number; beside: string; paths: string[] }>(), PLACED_MS = 15_000;
/**
 * The files of these conversations, in whichever folder. There may be hundreds of folders and a look every second, so where one
 * was found is remembered. Claude takes its file along when it goes to another folder, and a second one may come to be: so that
 * is forgotten as soon as what Claude notes, its pane or the folders are not as they were (`near`, null where nothing tells
 * of it and nothing is remembered), a file is gone, or one stands `here` that was not known, and after a while anyway.
 */
async function placesOf(all: string, ids: readonly string[], near: string | null, here: readonly string[]): Promise<string[]> {
  const beside = near && `${near}\0${await stat(all).then(({ mtimeMs }) => mtimeMs, () => 0)}`;
  let folders: Promise<string[]> | undefined;
  return (await Promise.all(ids.map(async (id) => {
    const key = `${all}\0${id}`, before = placed.get(key), at = performance.now(), name = `${id}.jsonl`;
    const holds = before !== undefined && before.beside === beside && at - before.at < PLACED_MS && here.every((path) => basename(path) !== name || before.paths.includes(path));
    if (holds && (await existing(before.paths)).length === before.paths.length) return before.paths;
    folders ??= readdir(all).catch(() => []);
    const paths = await existing((await folders).map((project) => join(all, project, name)));
    // another look may have been done meanwhile, and either may have passed a folder before a file came into it
    const other = placed.get(key), both = other !== before && other?.beside === beside ? other : { at, paths };
    if (placed.size > 1_000) placed.clear();
    // one that has no file yet is looked for each time
    if (beside && paths.length > 0) placed.set(key, { at: Math.min(at, both.at), beside, paths: [...new Set([...paths, ...both.paths])] });
    else placed.delete(key);
    return paths;
  }))).flat();
}

const inFolder = (projects: string, at: string): Promise<string[]> => recordsIn(join(projects, projectOf(at)));

/** A report without what frames it; its first line may be set in, as code is. */
const bare = (report: string | undefined): string | undefined => report?.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
/** By subagent, the report it handed back last, and what its notice said of it: they stand on lines of their own, in either order. */
const handed = new Map<string, NoteKind & { text?: string }>();
function hand(name: string, now: NoteKind & { text?: string }): NoteKind & { text?: string } {
  if (handed.size > 1_000) handed.clear();
  handed.set(name, now);
  return now;
}

/** By summary, how much shorter it made the conversation: that stands on a line some way before it. */
const shortened = new Map<string, Pick<NoteKind, "tokens">>();

/** Whether it is one of those lines. */
const leans = (told: readonly Told[]): boolean => told.some((item) => item.type === "ended" || (item.type === "note" && (item.same?.startsWith("task.") || (item.of === "summary" && !item.tokens))));

/** What a line says to a person. Claude keeps much more in it: its reminders to itself, its subagents' talk, its counts. */
function tell(line: Json): Told[] {
  const at = Date.parse(line["timestamp"]) || null;
  const note = (text: unknown, kind: NoteKind & { same?: string } = {}): Told[] => typeof text === "string" && text.trim() ? [{ type: "note", at, text: Bun.stripANSI(text).trim(), ...kind }] : [];
  /** What a command of the person's own answered. */
  const answered = (text: string): Told[] => {
    // somebody may have pasted such a line into a message
    const words = printed(text), runs = words && typeof line["permissionMode"] !== "string" && /^\s*<local-command-stdout>[^]*<\/local-command-stdout>\s*$/.test(text) ? runsAfter(Bun.stripANSI(words)) : null;
    return [...note(words, { of: "output" }), ...runs ? [{ type: "runs" as const, runs: { ...runs, ...runs.model && { context: null } } }] : []];
  };
  /** The report of a subagent. Up to three lines tell it: one waits, one is read, and a hand-back comes on its own. */
  const reported = (name: string, text: string, outcome: NoteKind, run = ""): Told[] => [{ type: "note", at, of: "task", ...outcome, text, same: `task.${name}.${Bun.hash(run + text).toString(36)}` }];
  /** Words in the person's place: theirs, or what Claude Code writes there for itself. */
  const said = (text: string, origin: Json | undefined, held: ReturnType<typeof picturesOf> = {}): Told[] => {
    const tagged = (tag: string, from = text): string | undefined => new RegExp(`<${tag}>([\\s\\S]*)</${tag}>`).exec(from)?.[1];
    if (origin?.["kind"] === "task-notification" || (!origin && text.startsWith("<task-notification>"))) {
      // what a subagent wrote, below, may hold such tags itself
      const cut = text.indexOf("\n<result>"), head = cut < 0 ? text : text.slice(0, cut), summary = tagged("summary", head) ?? "", status = tagged("status", head);
      // a watch also tells what it sees, without a status, and goes on until its time is over
      if (!status) return /<event>\[Monitor expired after \d/.test(head) ? over(tagged("task-id", head), at, undefined) : [];
      if (status === "completed" && /^Agent "[^]*" is waiting on its own background work$/.test(summary)) return [];
      // that a command has ended Claude tells itself, where it matters
      const [, title, why = ""] = /^Agent "([^]*?)" failed: ([^]*)$/.exec(summary) ?? /^Agent "([^]*)" [^":]*$/.exec(summary) ?? /^Agent "([^]*?)" [^":]*: ([^]*)$/.exec(summary) ?? [], name = tagged("task-id", head), result = cut < 0 ? "" : bare(tagged("result", text.slice(cut))) ?? "";
      const { ended } = endedOf(status), outcome = { title: title ?? "", ...ended && { ended } };
      if (!title || !name) return over(name, at, ended);
      if (!result.startsWith("This agent's report was delivered to you as a message")) return [...reported(name, result || why.trim(), outcome, tagged("tool-use-id", head)), ...over(name, at, ended)];
      const back = handed.get(name)?.text;
      hand(name, { ...back !== undefined && { text: back }, ...outcome });
      return [...line["type"] === "queue-operation" ? [] : reported(name, back ?? "", outcome), ...over(name, at, ended)];
    }
    if (origin?.["kind"] === "peer") {
      const body = String(origin["body"] ?? text), title = String(origin["name"] ?? "");
      const report = bare(/^\[Subagent hand-back\][^\n]*\n([^]*)$/.exec(body)?.[1]?.replace(/^ {2}/gm, "")), name = String(origin["senderTaskId"] ?? origin["from"]);
      if (report === undefined) return note(body, { of: "session", ...title && { title }, ...origin["msg_id"] && { same: `message.${origin["msg_id"]}` } });
      // what its notice said before belongs to this report, unless it had one
      const before = handed.get(name);
      return reported(name, report, hand(name, { ...before && (before.text ?? report) === report && before, text: report }));
    }
    if (line["isMeta"]) return [];
    // only what begins a turn says how much may be done in it: not `/model`, nor a command of the person's own
    const during = line["type"] !== "user" || typeof line["permissionMode"] !== "string";
    const user = (words: string): Told[] => words.trim() || held.pictures ? [{ type: "user", at, text: words.trim(), files: [], ...held, ...during && { during } }] : [];
    // in a message of the person's own, pasted, they are the person's words
    const team = !origin && during && line["type"] === "user" ? fromTeam(text) : null;
    // who leads the team says what to do, and the others only tell something
    if (team) {
      const all = team.map(({ who, words }) => ({ who, words, program: toldByProgram(words) }));
      return [...all.flatMap(({ who, words, program }): Told[] => program ? note(program.text, { of: "task", title: who, ...program.ended && { ended: program.ended } }) : who === "team-lead" ? user(words) : note(words, { of: "session", title: who })),
        ...all.flatMap(({ who, program }) => program?.rests ? over(restOf(who), program.rests.at ?? at, program.ended) : [])];
    }
    if (/^\s*<command-(?:name|message)>/.test(text)) return user(`${tagged("command-name")} ${tagged("command-args") ?? ""}`);
    if (!origin && /^\s*<bash-input>/.test(text)) return user(`! ${tagged("bash-input")}`);
    if (!origin && /^\s*<(?:bash|local-command)-std(?:out|err)>/.test(text)) return answered(text);
    if (!origin && blocks.length === 1 && /^\[Request interrupted by user[^\]]*\]$/.test(text)) return [...note(text.slice(1, -1), { of: "stop" }), { type: "over" }];
    // a long paste stands in tags for the model, and without them on the screen
    return user(text.replace(/<pasted_content id="([^"]+)">\r?\n([\s\S]*?)\r?\n<\/pasted_content id="\1">/g, "$2"));
  };
  if (line["isSidechain"]) return [];
  const content = line["message"]?.content;
  const blocks: Json[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  if (line["isCompactSummary"]) return note(textOf(content), { of: "summary", ...shortened.get(line["uuid"]) });
  const isText = ({ type }: Json): boolean => type === "text";
  switch (line["type"]) {
    case "user":
      // a picture without a word is a message too
      if (blocks.length > 0 && blocks.every((block) => block["type"] === "image")) { const held = picturesOf(blocks); return said(held.pictures ? "" : textOf(blocks), line["origin"], held); }
      return blocks.flatMap((block, i): Told[] => {
        // they stand with the first of its words
        if (block["type"] !== "tool_result") return isText(block) ? said(block["text"], line["origin"], blocks.findIndex(isText) === i ? picturesOf(blocks) : {}) : [];
        const ok = block["is_error"] !== true, result = ok ? line["toolUseResult"] : undefined, words = textOf(block["content"]);
        return answeredBy(line, block["tool_use_id"], ok, words)
          ?? [{ type: "answer", call: block["tool_use_id"], at, ok, text: words || answeredTo(line), ...picturesOf(block["content"]), background: startedBy(result), edits: editedBy(result) }, ...changedBy(result, at), ...ok ? scheduledBy(words, at) : []];
      });
    // a message that was sent while Claude worked
    case "attachment": {
      const { type, prompt, origin, wakeup, envelopes }: Json = line["attachment"] ?? {};
      if (type === "poll_events") return delivered(line, envelopes);
      // what still waits for its time, told anew where somebody has stopped some of it, and at `/clear` and `/compact`, which take it along
      if (type === "session_cron_carry") return [{ type: "wakes", at: typeof wakeup?.scheduledFor === "number" ? wakeup.scheduledFor : 0 }];
      return type === "queued_command" ? said(textOf(Array.isArray(prompt) ? prompt.filter(isText) : prompt), origin, picturesOf(prompt)) : [];
    }
    case "queue-operation": {
      // what it takes at the end of a turn is called by no words here, but says them as it is read
      const waits = typeof line["content"] === "string" ? line["content"] : "", told = NOTICE.test(waits) ? [] : said(waits, undefined);
      // a notice comes once more where Claude reads it, if it does
      return [{ type: "queued", at, text: told.find((one) => one.type === "user")?.text ?? null, ...line["operation"] !== "enqueue" && { out: true } }, ...waits.startsWith("<task-notification>") ? told : []];
    }
    case "assistant": return [...blocks.flatMap((block): Told[] => {
      if (block["type"] === "tool_use") return !line["isVirtual"] && isPoll(block) ? [] : [{ type: "call", at, call: block["id"], name: block["name"], input: block["input"] ?? {}, hands: block["name"] === "SendUserFile" ? handedOver(block["input"] ?? {}, String(line["cwd"] ?? "")) : undefined, stops: block["name"] === "TaskStop" ? stoppedBy(block["input"]) : undefined, late: line["isVirtual"] === true }];
      const text: string = block["type"] === "text" ? block["text"] : block["type"] === "thinking" ? block["thinking"] : "";
      if (!text.trim()) return [];
      // what the API refused, and what Claude Code says in the model's place
      if (line["isApiErrorMessage"]) return note(text, { failed: true, ...line["apiError"] === "usage_limit_reached" && { limit: { opens: opensAt(line["apiErrorParams"]?.rate_limit_info?.resetsAt) } } });
      // it fills the place of an answer that never came with this, once it goes on with the conversation
      if (line["message"].model === "<synthetic>" && text === "No response requested.") return [{ type: "over" }];
      const isLast = block["type"] === "text" && /^(?:end_turn|stop_sequence)$/.test(line["message"].stop_reason);
      // a thought that it shows as words of its own is said on the way
      return [block["type"] === "text" ? { type: "text", at, text } : line["thinkingDisplay"] === "updates" ? { type: "text", at, text, update: true } : { type: "thinking", at, text }, ...isLast ? [{ type: "over" as const }] : []];
    }), ...ranOn(line)];
    // where a conversation is shortened its summary follows
    // whether it goes on by itself then its screen tells, as long as that is so
    case "system":
      if (line["subtype"] === "compact_boundary") {
        const { preTokens, postTokens, preservedSegment, preservedMessages }: Json = line["compactMetadata"] ?? {}, summary = (preservedSegment ?? preservedMessages)?.anchorUuid;
        if (shortened.size > 1_000) shortened.clear();
        if (summary) shortened.set(summary, shortenedBy(preTokens, postTokens));
        return [{ type: "runs", runs: { context: null } }];
      }
      return /^(?:Usage limit reached(?: again)? · set to continue automatically|Automatic continue cancelled)\b/.test(line["content"]) ? [] : line["subtype"] === "local_command" ? answered(line["content"]) : line["subtype"] === "away_summary" ? note(line["content"]?.replace(/\s*\(turn off recaps in \/config\)\s*$/, ""), { of: "recap" }) : note(line["content"], /^Unknown command: /.test(line["content"]) ? { of: "output" } : {});
    default: return [];
  }
}

/** What waits in its queue beside a person's words: other agents' and sessions', and its own. */
const NOTICE = /^<(?:[a-z]+-)+message[ >]|^\[Cross-session delivery notice\]|^(?:\d+ background agents were|Background agent "[^\n]*" was) stopped by the user\b/;

const opensAt = (seconds: unknown): number | null => typeof seconds === "number" ? seconds * 1_000 : null;

/** Files that Claude hands to the person, as its words with a link to each, or with the picture itself. */
function handedOver({ files, caption }: Json, folder: string): string {
  const links = (Array.isArray(files) ? files : []).filter((file) => typeof file === "string").map((file) => {
    const path = isAbsolute(file) || file.startsWith("~") ? file : join(folder, file);
    return `${/\.(?:png|jpe?g|gif|webp|svg)$/i.test(path) ? "!" : ""}[${basename(path).replace(/[\\[\]*_`~<&]/g, "\\$&")}](<${path.replace(/[%<>#\\\n]/g, encodeURIComponent)}>)`;
  });
  return [...typeof caption === "string" && caption.trim() ? [caption.trim()] : [], ...links].join("\n\n");
}

/** What an answer ran at, and how much it had to read; another model counts that anew. Claude Code signs what it says itself as `<synthetic>`. `read` below knows the window. */
const ranOn = (line: Json): Told[] => {
  const { model: named, usage }: Json = line["message"], model: string = named ?? "", used = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"].reduce((sum, key) => sum + (Number(usage?.[key]) || 0), 0);
  return /^<|^$/.test(model) ? [] : [{ type: "runs", runs: { model: modelOf(model), ..."effort" in line && { effort: line["effort"] ?? null }, ...used > 0 && { context: { used, window: 0 } } } }];
};
/** Whether its model is asked with this line, or answers: also a command that ended, an event it watches for and thinking without a word set it to work, of which nothing else is told. Not what somebody does in its line without it, as `/model`. */
const asked = (line: Json, told: readonly Told[]): Told[] => {
  // what a script did is told once that is over
  if (line["isVirtual"]) return [];
  const { type, attachment } = line, content = line["message"]?.content, first = typeof content === "string" ? content : content?.[0]?.text;
  const asks = told.some((item) => item.type === "over") ? false : type === "assistant" ? true : type === "user" ? !/^\s*<(?:local-command|command-name|command-message|bash-)/.test(first ?? "") : type === "attachment" && attachment?.type === "queued_command";
  return asks ? [{ type: "asked" }] : [];
};
const planning = ({ permissionMode: mode }: Json): Told[] => typeof mode === "string" ? [{ type: "runs", runs: { plans: mode === "plan" } }] : [];

const Kept = z.object({ session_id: z.string(), model: z.string(), window: z.number() });
/**
 * How much the model of this conversation takes. Its record does not say, and of one model there may be two sizes. What
 * Claude Code gives the status line that Ovis puts in for it does, and that keeps it.
 */
async function windowOf(record: string, model: string | undefined): Promise<number | null> {
  const session = basename(record, ".jsonl"), folder = await realpath(dirname(dirname(dirname(record)))).catch(() => "");
  const kept = await readJson(join(homedir(), ".herdr", "statusline-context", `${createHash("sha256").update(folder).digest("hex").slice(0, 16)}-${session}.json`), Kept);
  return kept?.session_id === session && kept.model === model && kept.window > 0 ? kept.window : null;
}

/** What a tool started that goes on: a command, a watch, a subagent or a workflow; or a subagent that had ended and goes on by a message. */
const startedBy = (result: Json | undefined): string | undefined =>
  result?.["backgroundTaskId"] ?? result?.["resumedAgentId"] ?? (result?.["persistent"] !== undefined || result?.["status"] === "async_launched" ? result["taskId"] ?? result["agentId"] : undefined);
/** What it says that it changed. An edit that is `staged` waits until somebody has looked at it, and the file is as it was. */
function editedBy(result: Json | undefined): unknown[] | undefined {
  const { staged, type, filePath: path, originalFile: before, structuredPatch: patch, content: all, oldString: took, newString: put, replaceAll: each, notebook_path: notebook, original_file, updated_file }: Json = Object(result);
  return staged ? [] : patch ? [{ [type === "create" ? "added" : "changed"]: path, before, patch, all, took, put, each }] : updated_file ? [{ changed: notebook, before: original_file, all: updated_file }] : undefined;
}
const over = (background: unknown, at: number | null, how: "failed" | "cancelled" | undefined): Told[] => typeof background === "string" ? [{ type: "ended", background, at, how }] : [];
/** A helper that has a name may be stopped by that, and the answer then tells an id that stands nowhere else. */
const stoppedBy = (input: Json | undefined): string[] => typeof input?.["task_id"] === "string" ? [input["task_id"], stopOf(input["task_id"])] : [];
/** What a tool stopped, what it changed of the plan, or when it lets Claude go on by itself: 0 where no more. */
const changedBy = (result: Json | undefined, at: number | null): Told[] =>
  [...over(result?.["task_id"] ?? result?.["shell_id"], at, "cancelled"), ...planOf(at, result?.["newTodos"], "content"), ...stepBy(result, at), ...typeof result?.["scheduledFor"] === "number" ? [{ type: "wakes" as const, at: result["scheduledFor"] }] : []];

/** What its tools for schedules answer. One that comes once is not told again when it has. */
function scheduledBy(text: string, at: number | null): Told[] {
  const [, off, id] = /^(?:Scheduled (?:recurring job|one-shot task)|(Cancelled job)) ([\w-]+)/.exec(text) ?? [];
  return id ? [{ type: "schedule", id, at, ...off && { off: true } }] : [];
}

/** A step it wrote down or looked at, or how one stands now. */
function stepBy(result: Json | undefined, at: number | null): Told[] {
  const { id, subject, status = "pending" }: Json = result?.["task"] ?? {}, now = result?.["statusChange"]?.to;
  return id && typeof subject === "string" ? [{ type: "step", at, step: String(id), title: subject, state: stepIs(status) }] : now && result!["taskId"] ? [{ type: "step", at, step: String(result!["taskId"]), state: stepIs(now) }] : [];
}

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((block) => block.type === "text" ? block.text : `[${block.type}]`).join("\n") : "";

/** Whether somebody ran this in Claude's line, for itself or for the shell: a word that begins no turn. */
const isCommand = ({ type, parentUuid, isMeta, content, message }: Json): boolean => parentUuid !== undefined && !isMeta && (type === "user" || type === "system") && /^\s*(?:(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>|<bash-input>|Unknown command: \/)/.test(textOf(type === "user" ? message?.content : content));
/** What a command printed, without the tags around it; null for the command's own echo. */
const printed = (text: string): string | null =>
  /^\s*<(?:bash|local-command)-std/.test(text) ? text.replace(/<\/?(?:bash|local-command)-std(?:out|err)>/g, "\n") : null;

/** What a line of a helper tells of its own, and whether its model is asked by it. */
const tellsOwn = (line: Json): Told[] => { const own = { ...line, isSidechain: false }, told = tell(own); return [...told, ...asked(own, told)]; };
/** A helper's conversation lies in a file of its own beside that of the agent that started it, and each line of it says that it is one. */
const helpers = jsonlRecords({ of: () => Promise.resolve([]), leans, tell: (line) => tell({ ...line, isSidechain: false }).map((told) => told.type === "user" ? { ...told, text: told.text.replace(/^<fork-boilerplate>[^]*?<\/fork-boilerplate>\s*/, "") } : told) });
const TEAM = /^(?:Another Claude session sent a message[^\n:]*:\s*)?(<teammate-message teammate_id="[^]*)<\/teammate-message>\s*(?:This came from another Claude session\b[^]*)?$/;
/** What the agents of a team wrote to one of them, by who did: null where it is no such message, or one that cannot be read whole. */
function fromTeam(text: string): { who: string; words: string }[] | null {
  const all = TEAM.exec(text)?.[1]?.split(/<\/teammate-message>\s*(?=<teammate-message teammate_id=")/).map((one) => /^<teammate-message teammate_id="([^"]*)"(?: [\w-]+="[^"]*")*\s*>([^]*)$/.exec(one));
  return all?.every((one) => one !== null) ? all.map(([, who, words]) => ({ who: who!, words: words!.trim() })) : null;
}
/** What their programs tell each other: of that a person reads the last answer of one that rests, and why it failed, is to stop or does not. `rests`: since when, which may be long before that is told. */
function toldByProgram(words: string): { text: string; ended?: "failed"; rests?: { at: number | null } } | null {
  if (!words.startsWith("{")) return null;
  let told: Json;
  try { told = JSON.parse(words); } catch { return null; }
  return /^(?:idle_notification|teammate_terminated|shutdown_(?:request|approved|rejected))$/.test(told["type"]) ? { text: [told["result"], told["failureReason"], told["reason"]].filter(Boolean).join("\n\n"), ...told["failureReason"] && { ended: "failed" }, ...told["type"] === "idle_notification" && { rests: { at: Date.parse(told["timestamp"]) || null } } } : null;
}
const isHelper = (record: string): boolean => basename(dirname(record)) === "subagents";
const kept = jsonlRecords({
  of, leans, namedInLines: true, tell: (line) => {
    if (line["isSidechain"]) return [];
    const told = tell(line);
    return [...told, ...asked(line, told), ...planning(line)];
  },
  about(record, lines) {
    const resume = basename(record, ".jsonl"), folder = lines.find((line) => typeof line["cwd"] === "string")?.["cwd"] as string | undefined;
    // a conversation that goes on from another begins with that one's lines, its title too
    const named = (key: string) => lines.findLast((line) => line[key] && line["sessionId"] === resume)?.[key] as string | undefined;
    return folder ? { resume, folder, title: named("customTitle") ?? named("aiTitle") } : null;
  },
  place: (line) => typeof line["uuid"] !== "string" || line["isSidechain"] ? null
    : { id: line["uuid"], parent: line["parentUuid"] ?? line["logicalParentUuid"] ?? null, prompt: line["type"] === "user" && line["promptSource"] !== undefined, command: isCommand(line) },
});
/** What Claude runs by the lines of a record up to the byte `end`, from its last answer on: that names all of it. */
interface Chosen { end: number; runs: Runs }
const chosen = new Map<string, Promise<Chosen>>();
async function chosenIn(record: string, last: Chosen | undefined): Promise<Chosen> {
  const { size } = await stat(record), known = last && last.end <= size ? last : { end: 0, runs: {} };
  if (known.end === size) return known;
  const lines = await newestOf(record, known.end || undefined, (line) => !line["isSidechain"] && line["type"] === "assistant" && ranOn(line).length > 0);
  return { end: lines.at(-1)?.end ?? known.end, runs: Object.assign({}, known.runs, ...lines.flatMap(({ value }) => tell(value)).flatMap((item) => item.type === "runs" ? [item.runs] : [])) };
}
/** For a page that has no word of that, as where only commands for the shell came since. */
async function chosenOf(record: string): Promise<Runs> {
  const last = chosen.get(record), now = (async () => await chosenIn(record, await last?.catch(() => undefined)))();
  // the one asked for last stands last
  chosen.delete(record);
  chosen.set(record, now);
  if (chosen.size > 200) chosen.delete(chosen.keys().next().value!);
  return (await now).runs;
}
/** By record, what its newest answer read and at which model: the window may be told only after it. null where there is none. */
const newest = new Map<string, { used: number; model: string | undefined } | null>();
async function contextOf(record: string): Promise<Runs["context"]> {
  const last = newest.get(record), window = last ? await windowOf(record, last.model) : null;
  return window === null ? null : { used: last!.used, window };
}
export const records: Records = {
  ...kept, fed, scratch,
  pages: pagesIn,
  mark: async (record) => `${await kept.mark(record)} ${(await contextOf(record))?.window ?? ""}`,
  async work(record, far) {
    const { team, whole } = await teamOf(record, tellsOwn);
    // that somebody has stopped one stands here alone, and may be long ago
    const work = await kept.work(record, far || team.some(({ view }) => view.state === "runs" || view.open.size > 0));
    return Object.assign(work, { workers: workersOf(team, work.ends), unread: !whole });
  },
  async helper(record, task) {
    const path = join(record.slice(0, -".jsonl".length), "subagents", `agent-${task}.jsonl`);
    return /^[\w-]+$/.test(task) && await stat(path).then((file) => file.isFile(), () => false) ? path : null;
  },
  detail: (record, entry) => (isHelper(record) ? helpers : kept).detail(record, entry),
  picture: (record, entry, n) => (isHelper(record) ? helpers : kept).picture!(record, entry, n),
  async read(record, from = {}) {
    if (isHelper(record)) return await helpers.read(record, from);
    const page = await kept.read(record, from), isWhole = !("after" in from) && !("before" in from) && (page?.runs?.model === undefined || page.runs.effort === undefined);
    const stretch = page && isWhole ? { ...page, runs: { ...await chosenOf(record), ...page.runs } } : page, { context, model } = stretch?.runs ?? {};
    if (!stretch || "before" in from) return stretch;
    if (context !== undefined || !("after" in from)) newest.set(record, context ? { used: context.used, model: model?.id } : null);
    return newest.has(record) ? { ...stretch, runs: { ...stretch.runs, context: await contextOf(record) } } : stretch;
  },
  async reported(running, { kind, value }) {
    if (kind !== "id" || !/^[a-f\d-]{36}$/i.test(value)) return;
    // a Claude that runs inside the pane tells of itself as well, and `/branch` of nothing: the screen has to bear it out, for which there is a record
    const files = [...new Set((await of(running)).filter((path) => basename(path, ".jsonl") === value))], [file] = files;
    return files.length > 1 ? null : { hint: file && !await fed(file) ? file : undefined };
  },
  async own(running, records) {
    const { processes } = running;
    if (!processes.length) return;
    const homes = await homesOf({ processes });
    for (const { pid } of processes) {
      const note = await noteOf(homes, pid);
      if (!note || note["parkedJobId"] || (note["pid"] !== undefined && note["pid"] !== pid) ||
        (note["kind"] !== undefined && note["kind"] !== "interactive") || !await isOf(pid, String(note["procStart"]))) continue;
      const paths = records.length ? records : await of(running);
      // The process can name its new session before its first message creates the file.
      const matches = [...new Set(paths.filter((path) => basename(path, ".jsonl") === note["sessionId"]))];
      if (matches.length > 1 || !homes[0]) return null;
      return matches[0] ?? { begun: join(homes[0].at, "projects", projectOf(String(note["cwd"] ?? running.folder)), `${note["sessionId"]}.jsonl`) };
    }
  },
};
