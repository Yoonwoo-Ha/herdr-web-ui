import { constants } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { Entry, Runs } from "../../wire/v1.ts";
import type { Claim, Records, Running } from "../agent.ts";
import { upwards } from "../commands.ts";
import { homesFor } from "../homes.ts";
import { beside, endedOf, goalIn, type Json, jsonlRecords, newestOf, type NoteKind, planOf, shortenedBy, type Told, unescaped } from "../jsonl.ts";
import { isSaid, summaryOf } from "../summary.ts";

/** The folders the programs of a pane may keep their conversations in. */
export const homesOf = async ({ processes, past }: Pick<Running, "processes" | "past">): Promise<string[]> =>
  (await homesFor({ processes, past }, ".kimi-code", "KIMI_CODE_HOME", async (home) => (await marksIn(home)).some(({ pid }) => processes.some((one) => one.pid === pid)))).map(({ at }) => at);
/** A conversation is `sessions/wd_<folder>_<hash>/session_<id>`, with a log for each of its agents. */
const logOf = (session: string): string => join(session, "agents", "main", "wire.jsonl"), sessionOf = (record: string): string => dirname(dirname(dirname(record)));
/** What Kimi calls the group of a project's conversations. */
export function groupOf(folder: string): string {
  const path = folder.replaceAll("\\", "/").replace(/\/+$/, ""), bare = (name: string): string => name.replace(/^-+|-+$/g, ""), name = bare(bare(path.split("/").at(-1)!.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")).slice(0, 40));
  return `wd_${/^\.{0,2}$/.test(name) ? "workspace" : name}_${new Bun.CryptoHasher("sha256").update(path).digest("hex").slice(0, 12)}`;
}

/** Since some version after 2.8 a program marks each conversation that it has open, for as long as it has: `<session>/presence/<pid>-<id>.json`. */
interface Mark { path: string; pid: number }
const marksIn = async (home: string): Promise<Mark[]> => (await Array.fromAsync(new Bun.Glob("*/session_*/presence/*.json").scan({ cwd: join(home, "sessions"), absolute: true })).catch(() => []))
  .flatMap((path) => { const pid = Number(/^(\d+)-[^/\\]+\.json$/.exec(basename(path))?.[1]); return pid ? [{ path, pid }] : []; });

/** Whose child each of these processes is, and since when it runs. */
async function processesOf(pids: readonly number[]): Promise<Map<number, { parent: number; began: number }>> {
  const told = pids.length > 0 && process.platform !== "win32" ? await Bun.$`ps -o pid=,ppid=,etime= -p ${pids.join()}`.quiet().nothrow().text().catch(() => "") : "", now = Date.now();
  return new Map(told.split("\n").flatMap((line) => {
    const [, pid, parent, days = 0, hours = 0, minutes, seconds] = /^\s*(\d+)\s+(\d+)\s+(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(line) ?? [];
    return seconds === undefined ? [] : [[Number(pid), { parent: Number(parent), began: now - (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1_000 }] as const];
  }));
}
/** So much later than a mark says its program may seem to have begun, as Kimi itself has it. */
const SLACK_MS = 5_000;
/** By process, the mark it was found with last, which counts for so long: its number may be another one's by then. And until when nobody looks again for one that has none, as each of 2.8. */
const marked = new Map<number, Mark & { until: number }>(), KEPT_MS = 10_000, missed = new Map<number, number>(), MISSED_MS = 2_000;

/**
 * The marks of the program in a pane. After an update Kimi goes on as a child of the one that stands in front there. One that
 * crashed leaves its mark, and another program may have its number by now: that one began later than the mark says.
 */
async function openIn(running: Running, fresh: boolean): Promise<Mark[]> {
  const pids = running.processes.map(({ pid }) => pid), known = pids.flatMap((pid) => marked.get(pid) ?? []);
  if (known.length > 0 && !fresh && known.every(({ until }) => Date.now() < until) && (await Promise.all(known.map(({ path }) => stat(path).then(() => true, () => false)))).every(Boolean)) return known;
  if (!fresh && pids.every((pid) => (missed.get(pid) ?? 0) > Date.now())) return [];
  const all = (await Promise.all((await homesOf(running)).map(marksIn))).flat(), told = await processesOf([...new Set(all.map(({ pid }) => pid))]);
  const mine = (await Promise.all(all.map(async (mark) => {
    const is = told.get(mark.pid), pid = is && [mark.pid, is.parent].find((pid) => pids.includes(pid));
    const startedAt: unknown = pid && (await beside(mark.path).then(JSON.parse).catch(() => null))?.startedAt;
    return pid && typeof startedAt === "number" && is.began <= startedAt + SLACK_MS ? [{ ...mark, of: pid }] : [];
  }))).flat();
  if (marked.size > 1_000) marked.clear();
  if (missed.size > 1_000) missed.clear();
  for (const pid of pids) {
    const [one, ...more] = mine.filter((mark) => mark.of === pid);
    if (one && more.length === 0) marked.set(pid, { ...one, until: Date.now() + KEPT_MS }); else marked.delete(pid);
    if (one) missed.delete(pid); else missed.set(pid, Date.now() + MISSED_MS);
  }
  return mine;
}

/** The conversation that its own mark says is open. On its way to another one it has both for a moment, and as `/fork` makes a copy, which it does not go to: then the screen tells. */
const own = async (running: Running, fresh = false): Promise<Claim> => {
  if (running.processes.length === 0) return;
  const records = [...new Set((await openIn(running, fresh)).map(({ path }) => logOf(dirname(dirname(path)))))], [record] = records;
  return records.length > 1 ? { among: records } : record && await stat(record).then(() => record, () => ({ begun: record }));
};

/** While it works, and a little longer, it also locks its conversation. That is all that 2.8 tells of itself. */
async function lockedBy(home: string, pids: readonly number[]): Promise<string[]> {
  const locks = join(home, "locks", "sessions"), names = (await readdir(locks).catch(() => [])).filter((name) => /^session_.*\.lock$/.test(name));
  return (await Promise.all(names.map(async (name) => pids.includes((await beside(join(locks, name)).then(JSON.parse).catch(() => null))?.pid) ? [basename(name, ".lock")] : []))).flat();
}

/** The one it has open or locked, then the newest of the project: those of all folders of a repository stand together. The one that herdr names stays the first of the program, also once that is in another. */
const of: Records["of"] = async (running) => {
  const { folder, processes, past } = running, folders = new Set([folder, await realpath(folder).catch(() => folder)]);
  const groups = [...new Set((await Promise.all([...folders].map(async (at) => [at, ...await upwards(at)]))).flat().map(groupOf))];
  const pids = processes.map(({ pid }) => pid), opened = past ? [] : (await openIn(running, false)).map(({ path }) => logOf(dirname(dirname(path)))), named = new Set<string>();
  const found = await Promise.all((await homesOf(running)).map(async (home) => {
    const all = join(home, "sessions"), names = past ? [] : await lockedBy(home, pids);
    const here = await Promise.all(groups.map(async (group) => (await readdir(join(all, group)).catch(() => [])).map((name) => logOf(join(all, group, name)))));
    // one may go on in another folder than it was begun in
    const there = await Promise.all(names.map((name) => Array.fromAsync(new Bun.Glob(`*/${name}/agents/main/wire.jsonl`).scan({ cwd: all, absolute: true })).catch(() => [])));
    for (const path of there.flat()) named.add(path);
    return [...here.flat(), ...there.flat()];
  }));
  const rank = (path: string): number => opened.includes(path) ? 2 : named.has(path) ? 1 : 0;
  const logs = await Promise.all([...new Set([...opened, ...found.flat()])].map((path) => stat(path).then(({ mtimeMs }) => [{ path, at: mtimeMs }], () => [])));
  // one that nobody wrote to since the program began is an earlier one: it marks its own only with the first message, and that may be the same as in another before
  const began = past ? [] : [...(await processesOf(pids)).values()].map((one) => one.began), since = began.length > 0 ? Math.min(...began) - SLACK_MS : 0;
  return logs.flat().filter(({ path, at }) => rank(path) > 0 || at >= since).sort((a, b) => rank(b.path) - rank(a.path) || b.at - a.at).slice(0, past ? 100 : 20).map(({ path }) => path);
};

const partsOf = (content: unknown): Json[] => typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content as Json[] : [];
const textOf = (content: unknown, between = "\n"): string => partsOf(content).flatMap(({ type, text }) => type === "text" && typeof text === "string" ? [text] : []).join(between);
/** `kimi-file://<id>` lies beside the conversation, where `picture` finds it. */
const FILE = "kimi-file://";
const picturesIn = (content: unknown) => { const pictures = partsOf(content).flatMap(({ type, imageUrl }) => type === "image_url" && String(imageUrl?.url).startsWith(FILE) ? [{ type: "", data: String(imageUrl.url) }] : []); return pictures.length > 0 ? { pictures } : {}; };
const tagged = (text: string, tag: string): string => unescaped(new RegExp(`<${tag}(?: [^>]*)?>([^]*)</${tag}>`).exec(text)?.[1] ?? "").trim();
/** How something ended that it started, by Kimi's words for it. */
const ENDS: Readonly<Record<string, Extract<Told, { type: "ended" }>["how"]>> = { failed: "failed", timed_out: "failed", killed: "cancelled", lost: "lost" };

/** What Kimi writes in a person's place says itself where it is from. */
function said({ content, origin, isError }: Json, at: number | null): Told[] {
  // the words of a skill, and those of a hook, stand beside theirs and are marked
  const parts = partsOf(content).filter(({ meta }) => meta?.source === undefined), whole = textOf(content).trim(), pictures = picturesIn(parts);
  const user = (text: string, more: { during?: true } = {}): Told[] => text || pictures.pictures ? [{ type: "user", at, text, files: [], ...pictures, ...more }] : [];
  const note = (text: string, kind: NoteKind = {}): Told[] => text ? [{ type: "note", at, text, ...kind }] : [];
  switch (origin?.kind ?? "user") {
    case "user": return user(textOf(parts).trim(), origin?.inTurn === true ? { during: true } : {});
    // a command that somebody ran: its model does nothing for it
    case "shell_command": return origin.phase === "input" ? user(`! ${tagged(whole, "bash-input")}`, { during: true })
      : note([tagged(whole, "bash-stdout"), tagged(whole, "bash-stderr")].filter(Boolean).join("\n"), { of: "output", ...isError === true && { failed: true } });
    case "skill_activation": return origin.trigger === "user-slash" ? user(`/${origin.skillSource === "builtin" ? "" : "skill:"}${origin.skillName} ${origin.skillArgs ?? ""}`.trim()) : [];
    case "plugin_command": return origin.trigger === "user-slash" ? user(`/${origin.pluginId}:${origin.commandName} ${origin.commandArgs ?? ""}`.trim()) : [];
    case "task": case "background_task": {
      const [, asked, title] = /^Severity: .*\n(?:Wall time: .*\n)?(?:The user (?:answered|dismissed) "(.*)".*|(.*?)(?: (?:completed|failed|timed out|lost|killed|was stopped(?: by user)?)\.(?: Reason: .*)?)?)$/m.exec(whole) ?? [];
      const came = tagged(whole, "output-preview").replace(/^(?:Complete task output:|Showing the last \d+ bytes\..*|No persisted full output is available;.*)(?:\n|$)/, "").trim();
      return [{ type: "note", at, text: came || answersIn(tagged(whole, "answer")), of: "task", title: unescaped(asked ?? title ?? String(origin.taskId)), ...endedOf(origin.status) }];
    }
    case "cron_job": return note(/<prompt>\n([^]*)\n<\/prompt>/.exec(whole)?.[1]?.trim() ?? "");
    case "hook_result": return note(whole.replace(/<\/?hook_result\b[^>]*>/g, "").trim());
    default: return [];
  }
}
/** What a person answered to a question that it did not wait for: `{"answers":{"Which way?":"By plane"}}`. */
function answersIn(text: string): string {
  try { return Object.entries(Object(JSON.parse(text).answers)).map(([question, answer]) => `${question} ${String(answer)}`).join("\n"); } catch { return text; }
}

/** By the name its own command takes, which begins with whom it is from. */
const modelOf = (alias: unknown): Pick<Runs, "model"> => typeof alias === "string" && alias ? { model: { id: alias, name: alias.split("/").at(-1)! } } : {};
const ran = (runs: Runs): Told[] => Object.keys(runs).length > 0 ? [{ type: "runs", runs }] : [];

/** What a line of its log says to a person. */
function tell(line: Json): Told[] {
  const at: number | null = Number.isSafeInteger(line["time"]) ? line["time"] : null, info: Json = line["info"] ?? {}, task = String(info["agentId"] ?? info["taskId"]);
  switch (line["type"]) {
    case "context.append_message": return line["message"]?.role === "user" ? said(line["message"], at) : [];
    case "context.append_loop_event": return worked(line["event"], at);
    case "turn.ended": {
      const { reason, error }: Json = line;
      const note: Told[] = reason === "cancelled" ? [{ type: "note", at, text: "Interrupted by user", of: "stop" }]
        : reason === "blocked" ? [{ type: "note", at, text: error?.message || "A hook stopped this message", failed: true }]
        // nothing says until when
        : reason === "failed" ? [{ type: "note", at, text: error?.message || "It failed", failed: true, ...error?.name === "APIProviderQuotaExhaustedError" && { limit: { opens: null } } }] : [];
      return [...note, { type: "over", ...at !== null && { at } }];
    }
    case "context.apply_compaction": {
      const { summary, tokensBefore, tokensAfter } = line;
      return [{ type: "note", at, text: (typeof summary === "string" ? summary : textOf(summary?.content)).trim(), of: "summary", ...shortenedBy(tokensBefore, tokensAfter) }];
    }
    case "tools.update_store": return line["key"] === "todo" ? planOf(at, line["value"], "title") : [];
    case "profile.bind": case "config.update": return ran({ ...modelOf(line["modelAlias"]), ...typeof line["thinkingEffort"] === "string" && { effort: line["thinkingEffort"] } });
    // what is said once at the beginning may be far above the last page
    case "usage.record": return ran(modelOf(line["model"]));
    case "plan_mode.enter": return ran({ plans: true });
    case "plan_mode.exit": case "plan_mode.cancel": return ran({ plans: false });
    case "goal.create": return goalIn({ objective: line["objective"], status: line["status"] ?? "active" });
    case "goal.update": return /^(?:active|paused|blocked|complete)$/.test(line["status"]) ? [{ type: "goal", goal: line["status"] === "complete" ? "done" : line["status"] }] : [];
    case "goal.clear": return goalIn(null);
    case "cron.add": return [{ type: "schedule", id: String(line["task"].id), at }];
    case "cron.delete": return (line["ids"] as unknown[]).map((id) => ({ type: "schedule", id: String(id), at, off: true }));
    // a helper goes on by its own name in another task. What it waits for itself is a call of its
    case "task.started": return info["detached"] === false ? [] : [{ type: "began", at, tasks: [{ id: task, title: String(info["description"] ?? task), ...info["kind"] === "agent" ? { kind: "helper" as const, ...typeof info["model"] === "string" && { model: modelOf(info["model"]).model!.name } } : info["kind"] === "process" ? { kind: "command" as const } : {} }] }];
    case "task.terminated": return [{ type: "ended", background: task, at, how: ENDS[info["status"]] }];
    default: return [];
  }
}
/** A plan that it makes in Plan mode lies beside its log, and is no file of the project. */
const PLAN = /[\\/]agents[\\/][\w-]+[\\/]plans[\\/][^\\/]+\.md$/;
/** What its model said and did. */
function worked(event: Json, at: number | null): Told[] {
  const { part, result, display } = event;
  switch (event["type"]) {
    case "step.begin": return [{ type: "asked" }];
    case "content.part": {
      const text: unknown = part?.type === "think" && part.hidden !== true ? part.think : part?.type === "text" ? part.text : "";
      return typeof text === "string" && text.trim() ? [{ type: part.type === "think" ? "thinking" : "text", at, text: text.trim() }] : [];
    }
    // the path it is given may begin in its folder, the one it shows is whole
    case "tool.call": return [{ type: "call", at, call: event["toolCallId"], name: event["name"], input: event["args"] ?? {}, .../^(?:Edit|Write)$/.test(event["name"]) && !PLAN.test(display?.path) && { edits: [display?.path] } }];
    case "tool.result": return [{ type: "answer", call: event["toolCallId"], at, ok: result?.isError !== true, text: textOf(result?.output), ...picturesIn(result?.output) }];
    default: return [];
  }
}

const kept = jsonlRecords({
  of, tell,
  // `/undo` names the turn that is out with all that came after it
  place: ({ type, turnId, fromTurnId }) => type === "turn.prompt" && Number.isInteger(turnId) ? { id: String(turnId), parent: null, prompt: false } : type === "context.undone" ? { without: String(fromTurnId) } : null,
  async about(record) {
    if (basename(dirname(record)) !== "main") return null;
    const { id, cwd, title, archived } = JSON.parse(await beside(join(sessionOf(record), "state.json"))) as Json;
    return archived === true ? null : { resume: id, folder: cwd, title };
  },
});

/** A call that somebody has to allow is written down only once they have. Until then what it asks them stands for it, in the log of whoever wants to do it. */
interface Ask { /** Whose it is, where that is a helper, and at which byte of its log. */ id: string; time: number | null; call: string; name: string; input: Json }
const isTurn = ({ type, event }: Json): boolean => type === "turn.prompt" || type === "turn.ended" || event?.type === "step.begin";
/** By log, how long it was, and what was asked there then. So many helpers are looked at, those that wrote last. */
const asked = new Map<string, { size: number; asks: Ask[] }>(), HELPERS = 20;
async function asksIn(log: string, size: number): Promise<Ask[]> {
  const known = asked.get(log), open = new Map<string, Ask>();
  if (known?.size === size) return known.asks;
  for (const { at, value } of await newestOf(log, undefined, isTurn)) {
    const { type, id, request, time }: Json = value;
    if (type === "interaction.request" && value["kind"] === "approval" && request) open.set(id, { id: String(at), time: time ?? null, call: String(request.toolCallId), name: String(request.toolName), input: givenIn(request.display ?? {}) });
    else if (type === "interaction.resolved") open.delete(id);
    else if (type === "turn.prompt" || type === "turn.ended") open.clear();
  }
  const asks = [...open.values()];
  if (asked.size > 1_000) asked.clear();
  asked.set(log, { size, asks });
  return asks;
}
async function asksOf(record: string): Promise<Ask[]> {
  const agents = dirname(dirname(record)), others = basename(dirname(record)) === "main" ? (await readdir(agents).catch(() => [])).filter((name) => name !== "main") : [];
  const helpers = (await Promise.all(others.map((name) => join(agents, name, "wire.jsonl")).map((log) => stat(log).then(({ size, mtimeMs }) => [{ log, size, at: mtimeMs }], () => [])))).flat().sort((a, b) => b.at - a.at).slice(0, HELPERS);
  const theirs = await Promise.all(helpers.map(async ({ log, size }) => (await asksIn(log, size)).map((ask) => ({ ...ask, id: `${basename(dirname(log))}/${ask.id}` }))));
  return [...await asksIn(record, (await stat(record)).size), ...theirs.flat()];
}
/** By the names that the call itself will have for them. */
function givenIn({ kind, ...display }: Json): Json {
  if (kind === "file_io") {
    const { operation, path, before, after, content } = display;
    return operation === "edit" ? { path, old_string: before, new_string: after } : operation === "write" ? { path, content } : { path };
  }
  if (kind === "plan_review") return { plan: display["plan"], planFilePath: display["path"], ...display["options"] && { options: display["options"] } };
  if (kind === "command") { const { command, cwd, description } = display; return { command, ...cwd && { cwd }, ...description && { description } }; }
  return kind === "generic" && display["detail"] && typeof display["detail"] === "object" ? display["detail"] as Json : display;
}
const entryOf = ({ id, time, name, input }: Ask): Entry => { const summary = summaryOf({ name, input }); return { type: "tool", id: `${id}.0`, at: time, name, summary, ...isSaid({ input }, summary) && { says: true }, ok: null, detail: true }; };

/** The kinds of picture it keeps, by the ends of their names. */
const KINDS: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" }, MOST = 16 * 1024 * 1024;

export const records: Records = {
  ...kept, holds: true,
  own: (running, _records, fresh) => own(running, fresh),
  /** `after` has behind a `?` what it asked then: once that is answered its call stands in the record, in another place. */
  async read(record, from = {}) {
    if ("before" in from && from.before !== undefined) return await kept.read(record, from);
    const [after, before] = "after" in from ? from.after.split("?") : [], asks = await asksOf(record), now = asks.map(({ id }) => id).join();
    if (before !== undefined && before !== now) return null;
    const page = await kept.read(record, after === undefined ? from : { ...from, after });
    return page && asks.length > 0 ? { ...page, entries: [...page.entries, ...asks.map(entryOf)], after: `${page.after}?${now}` } : page;
  },
  async detail(record, entry) {
    const ask = (await asksOf(record)).find(({ id }) => `${id}.0` === entry);
    return ask ? { given: ask.input, answer: null, call: ask.call } : await kept.detail(record, entry);
  },
  async helper(record, task) {
    const log = join(dirname(dirname(record)), task, "wire.jsonl");
    return /^agent-\d+$/.test(task) && await stat(log).then(() => true, () => false) ? log : null;
  },
  /** What its last request held. */
  async ran(record) {
    const { usage }: Json = (await newestOf(record, undefined, ({ type }) => type === "usage.record")).findLast(({ value }) => value["type"] === "usage.record")?.value ?? {};
    const tokens = [usage?.inputOther, usage?.inputCacheRead, usage?.inputCacheCreation].reduce((sum: number, some) => sum + (Number(some) || 0), 0);
    return tokens > 0 ? { tokens } : {};
  },
  async picture(record, entry, n) {
    const id = /^kimi-file:\/\/(f_[A-Za-z0-9][\w-]*)$/.exec((await kept.picture!(record, entry, n))?.data ?? "")?.[1], media = join(sessionOf(record), "media");
    const name = id && (await readdir(media).catch(() => [])).find((name) => KINDS[extname(name)] && basename(name, extname(name)) === id);
    if (!name) return null;
    await using file = await open(join(media, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const about = await file.stat();
    return about.isFile() && about.size <= MOST ? { type: KINDS[extname(name)]!, data: (await file.readFile()).toString("base64") } : null;
  },
};
