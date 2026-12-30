import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import * as z from "zod/mini";
import type { Claim, Records, Running } from "../agent.ts";
import { homedir, readJson, settingsOf } from "../homes.ts";
import { endedOf, goalIn, type Json, jsonlRecords, type Place, type Told, unescaped } from "../jsonl.ts";
import { ended, note, tell, textOf, timeOf, UNSEEN, user } from "../pi/records.ts";

/** What gjc notes of a conversation that a process has open for writing, for as long as it has. */
const Owner = z.object({ sessionId: z.string(), pid: z.number(), processIncarnation: z.nullable(z.string()) });

/** Whether that note is not of a dead process that had the same number: by the start of it, as gjc writes that. */
async function isOf(pid: number, start: string | null): Promise<boolean> {
  const [, system, at] = /^(linux|darwin):(\d+)/.exec(start ?? "") ?? [];
  if (system !== process.platform) return false;
  if (system === "linux") return /^.*\) (?:\S+ ){19}(\d+)/s.exec(await readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""))?.[1] === at;
  const told = await Bun.$`/bin/ps -o lstart= -p ${pid}`.env({ LC_ALL: "C", TZ: "UTC" }).quiet().nothrow().text();
  return Date.parse(`${told.trim().replace(/\s+/g, " ")} UTC`) / 1_000 === Number(at);
}

/** The folder of a folder's conversations is named after a sum of its path. */
async function scopeOf(folder: string): Promise<string> {
  const bytes = createHash("sha256").update(`gjc-managed-session-scope\0identity-v1\0${process.platform === "win32" ? "win32" : "posix"}\0${await realpath(folder).catch(() => folder)}`).digest();
  let bits = [...bytes].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  bits = bits.padEnd(Math.ceil(bits.length / 5) * 5, "0");
  return `v2-${bits.match(/.{5}/g)!.map((five) => "abcdefghijklmnopqrstuvwxyz234567"[parseInt(five, 2)]).join("")}`;
}

const isThere = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);
/** The folder gjc has for the person, and the one in it for what an agent needs, which may be another one altogether; with what else it was given. */
export async function homeOf(folder: string, one?: Running["processes"][number]): Promise<{ root: string; agent: string; isUsual: boolean; told: (name: string) => string }> {
  const given = one ? await settingsOf(one.pid, one.argv) : undefined, told = (name: string): string => (given ? given(name) : process.env[name]) || "";
  const root = join(homedir(), told("GJC_CONFIG_DIR") || told("PI_CONFIG_DIR") || ".gjc"), set = told("GJC_CODING_AGENT_DIR") || told("PI_CODING_AGENT_DIR");
  return { root, agent: set ? resolve(folder, set) : join(root, "agent"), isUsual: !set, told };
}
/** Where these processes keep their conversations: in a folder of its own by the word on their command, else in that one. */
async function storesOf({ folder, processes }: Pick<Running, "folder" | "processes">): Promise<string[]> {
  const stores = await Promise.all((processes.length > 0 ? processes : [undefined]).map(async (one) => {
    const argv = one?.argv ?? [], at = argv.findIndex((word) => /^--session-dir(?:=|$)/.test(word)), named = at < 0 ? undefined : argv[at]!.slice("--session-dir=".length) || argv[at + 1];
    if (named) return resolve(folder, named);
    const { agent, isUsual, told } = await homeOf(folder, one), data = isUsual && told("XDG_DATA_HOME");
    return data && await isThere(join(data, "gjc")) ? join(data, "gjc", "sessions") : join(agent, "sessions");
  }));
  return [...new Set(stores)];
}

/** Those of this folder, then all others, the newest first. In a store somebody chose they lie side by side, and only they tell their folder. */
const of: Records["of"] = async (running) => {
  const scope = await scopeOf(running.folder), found = await Promise.all((await storesOf(running)).map(async (store) => {
    const names = await Promise.all(["*.jsonl", "v2-*/*.jsonl"].map((names) => Array.fromAsync(new Bun.Glob(names).scan({ cwd: store, absolute: true })).catch(() => [])));
    return await Promise.all(names.flat().map(async (path) => {
      const isOne = dirname(path) === resolve(store), rank = Number(basename(dirname(path)) === scope);
      return running.past && !isOne && !rank ? [] : await stat(path).then(({ mtimeMs }) => [{ path, rank, at: mtimeMs }], () => []);
    }));
  }));
  return found.flat(2).sort((a, b) => b.rank - a.rank || b.at - a.at).slice(0, running.past ? 400 : 40).map(({ path }) => path);
};

/** Where the conversation of this id is, or will be from its first message on: nobody knows the time in its name before that, and any will do. */
async function placeOf(id: string, running: Running): Promise<Claim> {
  const scope = await scopeOf(running.folder), stores = await storesOf(running);
  for (const store of stores) for (const at of [store, join(store, scope), ...(await readdir(store).catch(() => [])).filter((name) => name.startsWith("v2-") && name !== scope).map((name) => join(store, name))]) {
    const name = (await readdir(at).catch(() => [])).find((name) => name.endsWith(`_${id}.jsonl`));
    if (name) return join(at, name);
  }
  const at = await isThere(join(stores[0]!, scope)) ? join(stores[0]!, scope) : stores[0]!;
  return { begun: join(at, `1970-01-01T00-00-00-000Z_${id}.jsonl`) };
}

/**
 * gjc lets only one process write a conversation. For each that one has open there is a note in the person's folder, wherever
 * the conversation itself is, and beside it a lock that holds its path from the second thing on that was written.
 */
async function own(running: Running): Promise<Claim> {
  const { processes, past } = running, pids = new Set(processes.map(({ pid }) => pid)), notes = join(homedir(), ".gjc", "runtime", "session-owners");
  if (past || pids.size === 0) return;
  const names = (await readdir(notes).catch(() => [])).filter((name) => name.endsWith(".owner.json"));
  const held = (await Promise.all(names.map(async (name) => {
    const owner = await readJson(join(notes, name), Owner);
    return owner && pids.has(owner.pid) && await isOf(owner.pid, owner.processIncarnation) ? [{ id: owner.sessionId, lock: name.replace(/\.owner\.json$/, ".session-owner") }] : [];
  }))).flat();
  // on its way to another one it has both
  if (held.length !== 1) return held.length > 1 ? null : undefined;
  const [{ id, lock }] = held as [typeof held[number]], path = (await readFile(join(notes, lock), "utf8").catch(() => "")).trim();
  return isAbsolute(path) && await isThere(path) ? path : await placeOf(id, running);
}

/** Of what a program outside its turn has to tell it: what stands between the tags for it, as it was. */
const inTags = (text: string, tag: string): string => unescaped(new RegExp(`<${tag}>\\s*([^]*?)\\s*</${tag}>`).exec(text)?.[1] ?? "");

/** What wakes it, each written for the model: a job that has ended, what a monitor saw, and a time that has come. */
function woken(line: Json): Told[] | null {
  const { customType, details }: Json = line, at = timeOf(line), text = textOf(line["content"]);
  switch (customType) {
    case "async-result": {
      // each has words of its own, in which no such tag can stand, and of several each begins with its name
      const parts = [...text.matchAll(/<untrusted-content>\s*([^]*?)\s*<\/untrusted-content>/g)].map(([, part]) => unescaped(part!).replace(/^── Job .* ──\n/, ""));
      return (Array.isArray(details?.jobs) ? details.jobs as Json[] : []).flatMap(({ jobId, label }, n): Told[] => {
        const said = parts[n] ?? "", status = /^<status>(\w+)<\/status>$/m.exec(said)?.[1] ?? (/(?:^|\n)Command exited with code [1-9]\d*\s*(?:\n|$)/.test(said) ? "failed" : "completed");
        const result = /<(synopsis|preview|error)\b[^>]*>\s*([^]*?)\s*<\/\1>/.exec(said)?.[2] ?? said.replace(/\n+This result came from a folded bash-managed wait [^]*$/, "");
        return [{ type: "note", at, text: result, of: "task", title: String(label ?? jobId), ...endedOf(status) }, ended(jobId, status, at)];
      });
    }
    case "task-notification": {
      const { taskId, description, sequence, exitCode }: Json = details ?? {}, seen = inTags(text, "monitor-output");
      // one that is to wait for a single line is over with that
      return [...note(line, seen, { of: "task", title: String(description ?? taskId) }), ...sequence === 0 || exitCode !== undefined ? [ended(taskId, "completed", at)] : []];
    }
    case "cron-fire": return note(line, text.replace(/^<system-reminder>[^]*?<\/system-reminder>\s*/, ""), { of: "task", title: String(details?.cron_expression ?? details?.id) });
    // also where the model asked for it itself, which counts as the person's for gjc
    case "skill-prompt": return line["skillInvocation"] ? null : note(line, `/skill:${details?.name} ${details?.args ?? ""}`);
    default: return null;
  }
}

/** What its tools say of what they started, stopped, or found ended. */
function behind({ toolName, details, content }: Json, at: number | null): Told[] {
  const { op, id, recurring, nextFireAt, jobs, cancelled, subagents }: Json = details ?? {}, list = (all: unknown): Json[] => Array.isArray(all) ? all : [];
  if (toolName === "task" && details?.async?.state === "running") {
    const tasks = [...textOf(content).matchAll(/^- `[^`]+` \(job `([^`]+)`\)(?: — (.+))?$/gm)].map(([, id, title]) => ({ id: id!, title: title ?? id!, kind: "helper" as const }));
    return tasks.length > 0 ? [{ type: "began", at, tasks }] : [];
  }
  if (toolName === "cron" && typeof id === "string") return op === "delete" ? [{ type: "schedule", id, at, off: true }, { type: "wakes", at: 0 }] : op !== "create" ? [] : recurring ? [{ type: "schedule", id, at }] : typeof nextFireAt === "number" ? [{ type: "wakes", at: nextFireAt }] : [];
  if (toolName !== "job" && toolName !== "subagent") return [];
  return [...list(jobs), ...list(subagents)].flatMap(({ id, jobId, status }) => /^(?:already_)?(?:completed|failed|cancelled|paused)$/.test(status) ? [ended(jobId ?? id, String(status).replace("already_", ""), at)] : [])
    .concat(list(cancelled).map(({ id }) => ended(id, "cancelled", at)));
}

/** gjc is made from pi, and writes as that does but for what it does more. */
function said(line: Json): Told[] {
  const at = timeOf(line), message: Json = line["message"] ?? {};
  switch (line["type"]) {
    case "model_change": {
      const id: unknown = line["model"], slash = String(id).indexOf("/");
      return typeof id === "string" && slash > 0 && /^(?:undefined|default)$/.test(String(line["role"])) ? [{ type: "runs", runs: { model: { id, name: id.slice(slash + 1) } }, choice: true }] : [];
    }
    case "thinking_level_change": return line["thinkingLevel"] === "inherit" ? [] : tell(line);
    case "mode_change": return line["mode"] === "goal" || line["mode"] === "goal_paused" ? goalIn(line["data"]?.goal ?? null) : goalIn(null);
    case "custom": return line["customType"] === "context_clear" ? note(line, "Context cleared") : [];
    case "custom_message": return woken(line) ?? tell(line);
    case "message": break;
    default: return tell(line);
  }
  switch (message["role"]) {
    // it reminds itself in the person's place
    case "user": return message["attribution"] === "agent" && /^\s*<system-reminder>/.test(textOf(message["content"])) ? [] : tell(line).map((told) => told.type === "user" ? { ...told, text: told.text.replace(UNSEEN, "") } : told);
    case "assistant": {
      const given = new Map(((message["content"] ?? []) as Json[]).map((block) => [block["id"], block["arguments"]])), stopped = message["stopReason"] === "aborted";
      const told = tell(stopped ? { ...line, message: { ...message, errorMessage: undefined } } : line).map((told): Told => {
        if (told.type !== "call") return told;
        // what a call is for stands under `_i`, and `i` is a word of its search
        const { _i: purpose, ...input }: Json = given.get(told.call) ?? {}, tasks = Array.isArray(input["tasks"]) ? (input["tasks"] as Json[]).flatMap(({ description }) => description ?? []).join(" · ") : "";
        return { ...told, input: { ...input, ...purpose || tasks ? { description: purpose || tasks } : {} } };
      });
      // it says nothing where it goes on by itself after that
      return stopped && !/^__gjc\./.test(String(message["errorMessage"])) ? [...told.filter(({ type }) => type !== "over"), { type: "note", at, text: "Operation aborted", of: "stop" }, { type: "over" }] : told;
    }
    // Python that somebody ran with `$`
    case "pythonExecution": return [...user(line, `$ ${message["code"]}`), ...note(line, message["output"], { of: "output" })];
    case "toolResult": {
      const { toolName, details }: Json = message, watch = toolName === "monitor" ? details?.taskId : undefined;
      return [...tell(line).flatMap((told): Told[] => told.type === "began" || told.type === "ended" ? [] : told.type !== "answer" ? [told] : [{ ...told, background: toolName === "task" ? undefined : watch ?? told.background }]), ...behind(message, at)];
    }
    default: return tell(line);
  }
}

/**
 * Each line names the one it follows, and any may be the first after somebody went back: gjc writes some of its own before
 * their words. What patches the head of the file, as with a new name, stands beside them. After `/clear` it begins anew in
 * the same conversation, and what was said before is still to be read.
 */
const place = (line: Json): Place | null => typeof line["id"] !== "string" ? null : line["type"] === "session" ? { id: "", parent: null, prompt: false } : { id: line["id"], parent: line["parentId"] ?? "", prompt: line["customType"] !== "context_clear" };

const kept = jsonlRecords({
  of, tell: said, place, choices: true,
  about(_, lines) {
    const first = lines.find((line) => line["type"] === "session"), latest = (key: string): string | undefined => lines.findLast((line) => line["type"] === "header_patch" && line["patch"]?.[key])?.["patch"][key];
    return first ? { resume: first["id"], folder: latest("cwd") ?? first["cwd"], title: latest("title") ?? first["title"] } : null;
  },
});

export const records: Records = {
  ...kept, holds: true, own,
  /** A helper's lies in the folder of the conversation that started it. */
  async helper(record, task) {
    const path = join(record.slice(0, -".jsonl".length), `${task}.jsonl`);
    return /^[\w.-]+$/.test(task) && await isThere(path) ? path : null;
  },
};
