import type { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { Records, Running } from "../agent.ts";
import { type Home, homesFor } from "../homes.ts";
import { modelOf } from "./models.ts";
import { goalIn, type Json, jsonlRecords, newestOf, patched, pictureOf, picturesOf, planOf, titled, type Told, unescaped } from "../jsonl.ts";
import { readStore } from "../stores.ts";
import { patchedIn } from "../summary.ts";
import { homeAt, joined } from "./segments.ts";

/** What Codex's own list of its conversations in this home says; undefined where there is none yet. */
function inList<Result>(home: string, read: (list: Database) => Result): Result | undefined {
  const list = (existsSync(home) ? readdirSync(home) : []).filter((name) => /^state_\d+\.sqlite$/.test(name)).sort().at(-1);
  return list ? readStore(join(home, list), read) : undefined;
}

/** The conversation its screen is in, by its id: today's Ovis starts Codex through a socket of its own, and notes beside that which one it shows. */
async function shownBy(processes: Running["processes"]): Promise<string | undefined> {
  for (const { argv } of processes) {
    const at = argv.indexOf("--remote"), remote = at >= 0 ? argv[at + 1] : argv.find((word) => word.startsWith("--remote="))?.slice(9);
    const folder = /^unix:\/\/(\/.*\/ovis-codex-\w+)\/view\.sock$/.exec(remote ?? "")?.[1];
    if (!folder) continue;
    const { threadId }: Json = await Bun.file(join(folder, "selection.json")).json().catch(() => null) ?? {};
    // The viewer is between conversations: nothing on the old screen may choose one for it.
    return typeof threadId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(threadId) ? threadId : "";
  }
  return undefined;
}

const isWindows = (path: string): boolean => /^(?:[a-z]:)?\\/i.test(path);
/** One name for a folder: Codex writes `\\?\` before those of Windows, where a letter is the same small and large. */
function placed(cwd: string): string {
  const path = cwd.replace(/^\\\\\?\\(?:UNC(?=\\))?/i, (prefix) => prefix.length > 4 ? "\\" : "");
  return isWindows(path) ? path.toLowerCase() : path;
}
/** As Codex may have written this folder down: on Windows in letters that only its list tells. */
const spelled = (list: Database, folder: string): string[] => isWindows(placed(folder))
  ? list.query<{ cwd: string }, []>("SELECT DISTINCT cwd FROM threads WHERE archived = 0").all().flatMap(({ cwd }) => placed(cwd) === placed(folder) ? cwd : []) : [folder, `\\\\?\\${folder}`];

interface Row { path: string; named: number; here: number; at: number }
/**
 * The named ones, the newest of a folder, and the newest of all; of one second the one made later goes first. There may be tens
 * of thousands, many of them long, and a look every second: so the last are chosen by what stands in Codex's indexes, and no
 * other row is read. The pluses keep SQLite in the one by time, which it leaves once there are enough.
 */
const NEWEST = `WITH near AS (SELECT id FROM threads WHERE id IN (?1, ?2)
    UNION SELECT * FROM (SELECT id FROM threads WHERE cwd IN (SELECT value FROM json_each(?3)) AND source IN ('cli', 'vscode') AND archived = 0 ORDER BY updated_at DESC, id DESC LIMIT 40)
    UNION SELECT * FROM (SELECT id FROM threads WHERE +rowid IN (SELECT rowid FROM threads WHERE source IN ('cli', 'vscode')) AND +rowid NOT IN (SELECT rowid FROM threads WHERE archived > 0)
      ORDER BY updated_at DESC, id DESC LIMIT 40))
  SELECT rollout_path AS path, id = ?1 AS named, id = ?2 OR cwd IN (SELECT value FROM json_each(?3)) AS here, updated_at AS at FROM threads WHERE id IN near
  ORDER BY id IN (?1, ?2) DESC, here DESC, at DESC, id DESC LIMIT 40`;
const ID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/;
/** What is given the word behind it, as Codex's `--help` has them. */
const GIVEN = /^(?:-[acimpsC]|--(?:add-dir|ask-for-approval|cd|config|disable|enable|env|image|local-provider|model|profile|remote|remote-auth-token-env|sandbox))$/;
/** The ID that a command goes on with: the first word behind `resume` that is neither an option nor given to one, for a folder may be called by such an ID too. */
function resumedBy(argv: readonly string[]): string | undefined {
  const words = argv.filter((word, n) => !word.startsWith("-") && !GIVEN.test(argv[n - 1] ?? "")), id = words[words.indexOf("resume") + 1];
  return words.includes("resume") && id !== undefined && ID.exec(id)?.[0] === id ? id : undefined;
}
/** The conversation that is noted or that herdr names, then this folder's, the one its command names among them as `/new` leaves that, and all others by Codex's own list: one goes on in any folder. An old one is compressed. */
async function newest({ folder, processes, session, past }: Running): Promise<string[]> {
  const resumed = processes.map(({ argv }) => resumedBy(argv)).find(Boolean);
  const named = [await shownBy(processes) ?? session ?? "", resumed ?? ""].map((name) => ID.exec(name)?.[0] ?? "");
  const found = (await homesFor({ processes, past }, ".codex", "CODEX_HOME")).flatMap(({ at }) => {
    try {
      // the rest is what programs and Codex's own helpers said to it
      return inList(at, (list) => list.query<Row, string[]>(NEWEST).all(...named as [string, string], JSON.stringify(spelled(list, folder)))) ?? [];
    } catch { return []; /* a copy, or an older Codex's */ }
  });
  return found.sort((a, b) => b.named - a.named || b.here - a.here || b.at - a.at).map(({ path }) => path).filter((path) => existsSync(path) || (past && existsSync(`${path}.zst`)));
}

/** What a home's list says of a conversation. */
const listed = (home: string, record: string): Json | null | undefined => inList(home, (list) => {
  // most files end with their conversation's id, which the list finds at once
  const at = (where: string, ...values: string[]): Json | null => list.query<Json, string[]>(`SELECT * FROM threads WHERE ${where}rollout_path = ?`).get(...values, record);
  return at("id = ? AND ", basename(record, ".jsonl").slice(-36)) ?? at("");
});
/** The home of these processes: where several may be it, the one that conversation went on in last. One that began as a copy of another lists the same. */
export async function homeOf(processes: Running["processes"], record?: string): Promise<Home> {
  const homes = await homesFor({ processes }, ".codex", "CODEX_HOME");
  if (!record || homes.length === 1) return homes[0]!;
  const last = homes.map(({ at }): number => { try { return listed(at, record)?.["updated_at"] ?? 0; } catch { return 0; } });
  return homes[last.indexOf(Math.max(...last))]!;
}

const about: Records["about"] = (record) => {
  // an older Codex has no names
  const row = listed(homeAt(record), record), title: string | undefined = row?.["name"] || row?.["title"] || row?.["first_user_message"];
  return Promise.resolve(row && title ? { resume: row["id"], folder: row["cwd"].replace(/^\\\\\?\\(?=[a-z]:\\)/i, ""), title: titled(title), at: row["updated_at"] * 1000 } : null);
};

/** What stands around a picture or a sound. */
const LABEL = /^\s*<(?:(?:image|audio)(?: name=\[[^\n]*)?|\/(?:image|audio))>\s*$/;
/**
 * What Codex tells the model in the person's place, as it knows that itself (codex-rs/core/src/context): by all of a part,
 * for somebody may write of such words or paste them into their own.
 */
const CONTEXT = new RegExp(`^\\s*(?:# AGENTS\\.md instructions[^]*</INSTRUCTIONS>|<(${[
  "environment_context", "permissions instructions", "user_instructions", "turn_aborted", "subagent_notification", "agent_message_board_notification", "skill", "codex_internal_context", "goal_context",
  "recommended_plugins", "hook_prompt", "external_[^\\s>]+",
  // of a review, which stands in the answer after it once more
  "user_action",
].join("|")})\\b[^>]*>[^]*</\\1>)\\s*$`, "i");
/** What somebody did with their goal, in words of Codex's own. One of more bytes than so many is left out there. */
const GOAL = /^<codex_internal_context source="user_goal">\s*(?:User set the goal: (.*)|User set goal status: "(\w+)"\.|User (cleared) the goal\.)[^]*<\/codex_internal_context>$/, GOAL_BYTES = 700;
/** What they did, where Codex tells the model only what came of it; undefined where this is no such thing. It may be done while the agent works, and stopping the agent pauses it. */
function goalOf(text: string, at: number | null): Told[] | undefined {
  const [is, set, status, cleared] = GOAL.exec(text) ?? [];
  if (!is) return undefined;
  if (cleared || status === "paused") return [{ type: "note", at, text: cleared ? "Goal cleared" : "Goal paused" }, { type: "goal", goal: cleared ? null : "paused" }];
  if (status) return status === "active" ? [{ type: "user", at, text: "/goal resume", files: [] }, { type: "goal", goal: "active" }] : [];
  // one that was left out stands in the event after it
  try { return [{ type: "user", at, text: `/goal ${JSON.parse(set!) as string}`, files: [] }]; } catch { return []; }
}

const inside = (text: string, tag: string): string => { const from = text.indexOf(`<${tag}>`), to = text.lastIndexOf(`</${tag}>`); return from < 0 || to < from ? "" : text.slice(from + tag.length + 2, to).trim(); };
/** What a schedule says for somebody, or they said to its voice; undefined where this is neither. */
function spokenIn(text: string, kind: unknown): string | undefined {
  const is = (tag: string): boolean => text.startsWith(`<${tag}>`) && text.endsWith(`</${tag}>`);
  if (is("heartbeat") && (kind === undefined || kind === "user.heartbeat")) return inside(text, "instructions") || undefined;
  if (!is("realtime_delegation") || !text.includes("<input>")) return undefined;
  // once they have hung up it asks something of Codex's own, and what was said last stands beside it
  const said = unescaped((!text.includes("<source>transcript_tail_flush</source>") && inside(text, "input")) || inside(text, "transcript_delta"));
  return /^(?:user|assistant): /.test(said) ? said.split(/\n(?=(?:user|assistant): )/).flatMap((line) => line.startsWith("user: ") ? line.slice(6) : []).join("\n") : said;
}

/** A review somebody asked for. */
const review = (at: number | null, { type, instructions }: Json, about: unknown): Told[] =>
  [{ type: "user", at, text: type === "custom" ? `/review ${instructions}` : "/review", files: [] }, ...type !== "custom" && typeof about === "string" ? [{ type: "note" as const, at, text: about }] : []];

const ASIDE = "request_user_input_async";
const editedBy = (changes: Record<string, Json>): Told[] => [{ type: "edited", edits: Object.entries(changes).flatMap(([path, { type, move_path, unified_diff: patch, content: all }]) => patched(type, path, move_path, { patch, all })) }];

/** What it says of a helper, that goes by its path among them. A mere word to it is told like more work for it. */
const helping = (at: number | null, { kind, agent_path: path, id: call }: Json): Told[] =>
  kind === "started" || kind === "interacted" ? [{ type: "began", at, tasks: [{ id: path, title: basename(path), kind: "helper" }], ...kind === "interacted" && { by: { call, name: "followup_task" } } }]
    : kind === "completed" || kind === "interrupted" ? [{ type: "ended", background: path, at, how: kind === "completed" ? "done" : "cancelled" }] : [];
/** With some models a helper has no path, and goes by the id of its conversation. How it ends its own record says. */
function helpingBy(at: number | null, { tool, prompt, receiver_agents: agents, agents_states: states }: Json): Told[] {
  if (tool !== "spawn_agent" && tool !== "send_input") return [];
  const title = String(prompt ?? "").trim().split("\n")[0], those = (agents as Json[]).filter(({ thread_id: id }) => states[id] !== "not_found");
  return [{ type: "began", at, tasks: those.map(({ thread_id: id, agent_nickname: name }) => ({ id, title: title || name || id, kind: "helper" as const })) }];
}

const planning = (mode: unknown): Told[] => typeof mode === "string" ? [{ type: "runs", runs: { plans: mode === "plan" } }] : [];
const turnIs = (over: boolean): Told => ({ type: "runs", runs: { over } });

/** Which of its memories an answer used is for itself, and its own screen leaves that out; in code it is somebody's word. */
const MEMORIES = /(`+)[^]*?\1(?!`)|<oai-mem-citation>[^]*?(?:<\/oai-mem-citation>|$)/g;
const withoutMemories = (text: string): string => text.includes("<oai-mem-citation>") ? text.replace(MEMORIES, (part) => part.startsWith("`") ? part : "") : text;

/** "try again at 10:58 PM.", or "at Dec 29th, 2026 1:54 PM." where that is on another day, as the clock of this PC has it. */
function opensAt(words: string, at: number | null): number | null {
  const [, day, year, clock] = /\btry again at (?:(\w+ \d+)(?:st|nd|rd|th), (\d{4}) )?(\d+:\d\d [AP]M)\b/i.exec(words) ?? [];
  const opens = clock && at !== null ? Date.parse(`${day ? `${day}, ${year}` : new Date(at).toDateString()} ${clock}`) : NaN;
  // it is given to the minute; one from before is of the hour that comes twice as summer time ends
  return opens > at! - 60_000 ? opens : null;
}

function tell(line: Json): Told[] {
  const at = Date.parse(line["timestamp"]) || null, payload: Json = line["payload"] ?? {};
  const note = (text: unknown): Told[] => typeof text === "string" && text ? [{ type: "note", at, text }] : [];
  const text = (type: "text" | "thinking", words: string, update = false): Told[] => words.trim() ? [type === "text" && update ? { type, at, text: words.trim(), update } : { type, at, text: words.trim() }] : [];
  if (line["type"] === "compacted") return [{ type: "note", at, text: "", of: "summary" }];
  // going back to an earlier message goes on in a new file, which begins there (segments.ts)
  if (line["type"] === "session_meta") return payload["history_base"] ? note("Conversation reverted to this point") : [];
  if (line["type"] === "turn_context") return [{ type: "runs", runs: { model: modelOf(payload["model"]), effort: payload["effort"] ?? null } }];
  switch (payload["type"]) {
    case "token_count": {
      const { last_token_usage: last, model_context_window: window }: Json = payload["info"] ?? {};
      return last?.total_tokens > 0 && window > 0 ? [{ type: "runs", runs: { context: { used: last.total_tokens, window } } }] : [];
    }
    case "thread_goal_updated": {
      const { objective, status }: Json = payload["goal"] ?? {};
      return [...!payload["turnId"] && status === "active" && Buffer.byteLength(JSON.stringify(objective)) > GOAL_BYTES ? [{ type: "user" as const, at, text: `/goal ${objective}`, files: [] }] : [], ...goalIn(payload["goal"] ?? {})];
    }
    // a goal, for one, begins a turn without a word of anybody
    case "task_started": return [...planning(payload["collaboration_mode_kind"]), turnIs(false)];
    case "thread_settings_applied": return planning(payload["thread_settings"]?.collaboration_mode?.mode);
    case "turn_aborted": return [...note(payload["reason"] === "interrupted" ? "Conversation interrupted" : null).map((told) => ({ ...told, of: "stop" as const })), { type: "over" }, turnIs(true)];
    case "task_complete": return [...note(payload["error"]?.message).map((told) => ({ ...told, failed: true as const, ...payload["error"].codex_error_info === "usage_limit_exceeded" && { limit: { opens: opensAt(payload["error"].message, at) } } })), { type: "over" }, turnIs(true)];
    case "reasoning": return text("thinking", textOf(payload["summary"]));
    case "message": return payload["role"] === "user" ? said(payload["content"], at, payload["internal_chat_message_metadata_passthrough"]?.content_item_kinds)
      : payload["role"] === "assistant" ? text(payload["channel"] === "analysis" ? "thinking" : "text", withoutMemories(textOf(payload["content"])), payload["phase"] === "commentary").map((told) => payload["phase"] === "final_answer" ? { ...told, ends: true as const } : told) : [];
    case "item_completed": {
      const item: Json = payload["item"] ?? {};
      if (item["type"] === "EnteredReviewMode") return review(at, item["target"] ?? {}, item["user_facing_hint"]);
      if (item["type"] === "SubAgentActivity") return helping(at, item);
      if (item["type"] === "CollabAgentToolCall") return helpingBy(at, item);
      if (item["type"] === "FileChange" && item["status"] === "completed") return editedBy(item["changes"]);
      // it runs its commands in a script, and that one is over says nothing of how they went
      if ((item["type"] === "CommandExecution" || item["type"] === "McpToolCall") && item["status"] === "failed") return foundNothing(item) ? [] : [{ type: "failed", what: item["id"] }];
      // what it says while its turn goes on. What it asks then is told with the call
      return item["delivery"] === "async" && !item["questions"] ? text("text", textOf(item["content"]), true) : [];
    }
    // the same in a conversation that an older Codex began
    case "sub_agent_activity": return helping(at, { ...payload, id: payload["event_id"] });
    case "entered_review_mode": return review(at, payload["target"] ?? {}, payload["user_facing_hint"]);
    case "patch_apply_end": return payload["success"] ? editedBy(payload["changes"]) : [];
    case "image_generation_call": { const drawn = pictureOf(payload["result"]); return drawn.pictures ? [{ type: "text", at, text: "", update: true, ...drawn }] : []; }
    case "function_call": case "custom_tool_call": {
      const input = inputOf(payload["arguments"] ?? payload["input"]);
      // a question it goes on without: a message answers it
      if (payload["name"] === ASIDE) return text("text", ((input["questions"] ?? []) as Json[]).map(({ title, options }) => [title, ...(options ?? []).map((option: string) => `- ${option}`)].join("\n")).join("\n\n")).map((told) => ({ ...told, asks: true, call: payload["call_id"] }));
      // a patch is one, also where the shell or a script is given it. What else such a script does is a call of its own
      const { path, patch, ...rest }: Json = input, call = { type: "call" as const, at, call: payload["call_id"], name: payload["name"], input }, isPatch = patch && /^(?:exec|shell)/.test(call.name);
      if (isPatch && input["script"]) return [{ ...call, call: `${call.call}${IN_SCRIPT}`, name: "apply_patch", input: { path, patch } }, { ...call, input: rest }];
      return [isPatch ? { ...call, name: "apply_patch" } : call, ...call.name === "update_plan" ? planOf(at, input["plan"], "step") : []];
    }
    case "function_call_output": case "custom_tool_call_output": {
      const answer = textOf(payload["output"]), call = payload["call_id"];
      // where the patch did not go in, what stands behind it never ran. Only a script with a patch in it has a call of that name
      return [{ type: "answer", call: `${call}${IN_SCRIPT}`, ok: !UNPATCHED.test(answer), text: "", maybe: true }, { type: "answer", call, ok: !failed(answer), text: printed(answer), ...picturesOf(payload["output"]) }];
    }
    default: return [];
  }
}

/** `kinds`: what each part is, as a newer Codex says it beside them. */
function said(content: unknown, at: number | null, kinds: unknown): Told[] {
  const all = (Array.isArray(content) ? content : []).map((part) => String(part.text ?? "")), whole = all.join("\n").trim(), [kind]: unknown[] = Array.isArray(kinds) ? kinds : [];
  const goal = kind === undefined || (typeof kind === "string" && kind.startsWith("user.goal")) ? goalOf(whole, at) : undefined;
  if (goal) return goal;
  const words = spokenIn(whole, kind) ?? all.filter((part, i) => !LABEL.test(part) && (!CONTEXT.test(part) || (Array.isArray(kinds) && kinds[i] === "user.text"))).join("\n").trim();
  const [, command, result] = /^<user_shell_command>\s*<command>\n([\s\S]*?)\n<\/command>\s*<result>\n([\s\S]*?)\s*<\/result>/.exec(words) ?? [];
  if (command) return [{ type: "user", at, text: `! ${command}`, files: [] }, { type: "note", at, text: result!.replace(/^Exit code: 0\nDuration: [^\n]*\nOutput:\n/, ""), of: "output" }];
  const [, reply] = /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/.exec(words) ?? [];
  let answers = words;
  try {
    if (reply) answers = (JSON.parse(reply) as { answer?: string }[]).map(({ answer }) => answer ?? "").join("\n");
  } catch { /* somebody's own words after all */ }
  // the answer to what it asked by the way begins no turn
  const held = picturesOf(content);
  return answers || held.pictures ? [{ type: "user", at, text: answers, files: [], ...held, ...reply && { during: true } }] : [];
}

/** The patches in a script, out of the quotes they are written in, and what stands around them; none where the end of one is missing. */
function patchesIn(script: string): { patches: string[]; around: string } {
  const patches: string[] = [];
  let around = "", at = 0;
  for (let from; (from = script.indexOf("*** Begin Patch", at)) >= 0;) {
    const quote = script[from - 1];
    if (quote !== '"' && quote !== "`" && quote !== "'") return { patches: [...patches, script.slice(from)], around: around + script.slice(at, from) };
    let end = from;
    while (end < script.length && script[end] !== quote) end += script[end] === "\\" ? 2 : 1;
    if (end >= script.length) return { patches: [], around: script };
    const inside = script.slice(from, end);
    patches.push(/String\.raw`$/.test(script.slice(0, from)) ? inside : unquoted(inside));
    around += `${script.slice(at, from)}…`;
    at = end;
  }
  return { patches, around: around + script.slice(at) };
}
const unquoted = (text: string): string => text.replace(/\\(u[\da-f]{4}|[^])/gi, (_, sign: string) => sign.length > 1 ? String.fromCharCode(parseInt(sign.slice(1), 16)) : ({ n: "\n", t: "\t", r: "\r" })[sign] ?? sign);

/** A command that is nothing but a patch: `apply_patch <<'PATCH'`. Codex puts it in itself. */
const SHELL_PATCH = /^\s*(?:cd\s+([^\s'"$&;]+)\s*&&\s*)?apply_?patch\s*<<\s*(["']?)(\w+)\2\n([^]*?)\n\3\s*$/;
/** By this name goes the patch of a script that does something else too. */
const IN_SCRIPT = "+patch";

/** What a tool was given: JSON, or a script or a patch as it is. */
function inputOf(given: unknown): Json {
  if (typeof given !== "string") return {};
  try {
    const { cmd, command: said = cmd, ...rest } = JSON.parse(given);
    if (said === undefined) return rest;
    // one of its shells is given a program with all that it is to do: `bash -lc "…"`, or the patch itself
    const isPatch = Array.isArray(said) && /^apply_?patch$/.test(said[0]), command = Array.isArray(said) ? /^-\w*c$/.test(said[1]) || isPatch ? said.at(-1) : said.join(" ") : said;
    const [, folder, , , plain = isPatch ? command : ""] = SHELL_PATCH.exec(command) ?? [], patch = folder ? plain.replace(/^(\*\*\* (?:Add|Update|Delete) File: )(?!\/)/gm, `$1${folder}/`) : plain, files = patchedIn(patch);
    // the `run` that Ovis gives a Collie asks what it is for
    return files.length > 0 ? { path: files.join(", "), patch, ...rest } : { command, ...rest, ...typeof rest.why === "string" && { description: rest.why } };
  } catch {
    const { patches, around } = patchesIn(given), patch = patches.length > 0 ? patches.join("\n") : given, files = patchedIn(patch);
    // a script is known by the first command it runs
    const [, , cmd] = /\bcmd["']?\s*:\s*(["'`])((?:\\[^]|(?!\1)[^\\])*)\1/.exec(around) ?? [];
    const command = cmd?.replace(/\\([^])/g, (_, char: string) => ({ n: "\n", t: "\t" })[char] ?? char);
    const script = { ...command ? { command } : {}, script: around };
    return files.length > 0 ? { path: files.join(", "), patch, ...patches.length > 0 && /\btools(?:\.|\[["'`])(?!apply_patch\b)/.test(around) && script } : { ...script, script: given };
  }
}

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((part) => part.text ?? `[${part.type}]`).join("\n") : "";

/** Its last command looked for something that is not there, or for a difference and found one: Claude Code calls neither a failure. */
function foundNothing({ exit_code: code, command }: Json): boolean {
  const all = String(command?.at?.(-1) ?? "").replace(/"(?:\\[^]|[^"\\])*"|'[^']*'/g, "…").replace(/\d?>&?\s*[\w/.]+/g, "").trimEnd();
  // behind `&&` it may never have run, for what stands before it failed. Of a folder that is not there it would be said seldom
  const last = all.split(/;|\n|\|\|/).at(-1)!.replace(/^\s*cd\s+\S+\s*&&/, "");
  return code === 1 && !last.includes("&&") && /(?:^|[|&({]|\b(?:then|do)\b)\s*(?:(?:git\s+)?[efuz]?grep|rg|diff|git\s+diff(?=.*\s--(?:exit-code|quiet|check|no-index)\b))\b[^|&]*$/.test(last);
}
/** By the words its runner puts first: an older Codex keeps no other sign, and of a script that broke off no newer one does. */
const failed = (answer: string): boolean => /^(?:Script failed\b|(?:Process exited with code|Exit code:) [1-9]|apply_patch verification failed|(?:patch|exec command) rejected\b|(?:command )?aborted by user\b)/m.test(answer.slice(0, 2000)) && !/^Script completed\b/m.test(answer.slice(0, 2000));
/** The patch itself did not go in, or a person did not let it. */
const UNPATCHED = /\b(?:apply_patch verification failed|patch rejected)\b/;

/** What a command printed. Of what Codex's runner says before that a person needs only that it goes on, or how it ended where that was not well. */
function printed(answer: string): string {
  const [head = ""] = /^(?:.+\n){0,4}?Wall time:? [\d.]+ seconds\n(?:.+\n){0,4}?Output:\n?/.exec(answer) ?? [];
  return head.replace(/^(?:Chunk ID:|Wall time|Original token count:|Total output lines:|Script completed|Output:|(?:Process exited with code|Exit code:) 0$).*\n?/gm, "") + answer.slice(head.length);
}

const kept = jsonlRecords({
  of: newest, tell, heads: true,
  // a helper may be given what was said before it
  copied: (first, line) => line["ordinal"] < first["payload"]?.subagent_history_start_ordinal,
});

/** So many conversations are kept in mind at most, each to be asked for anew. */
const KEPT = 200;
/** By a conversation, as long as it was then, where the records of its helpers lie: by the path and by the id of each. */
const helpers = new Map<string, { mark: string; at: Map<string, string> }>();
/** By Codex's own list, whom this conversation has started: the last one of a name has it. */
function startedBy(record: string): Map<string, string> {
  const at = new Map<string, string>();
  try {
    const home = homeAt(record), own = listed(home, record)?.["id"] ?? "";
    const all = inList(home, (list) => list.query<{ id: string; name: string | null; path: string }, [string]>(`SELECT id, agent_path AS name, rollout_path AS path FROM thread_spawn_edges JOIN threads ON id = child_thread_id
      WHERE parent_thread_id = ? ORDER BY created_at`).all(own)) ?? [];
    for (const { id, name, path } of all) for (const key of [id, name]) if (key) at.set(key, path);
  } catch { /* an older Codex's */ }
  return at;
}
async function helperOf(record: string, task: string): Promise<string | null> {
  const mark = await kept.mark(record).catch(() => ""), known = helpers.get(record);
  let path = known?.mark === mark ? known.at.get(task) : undefined;
  if (!path) {
    if (helpers.size > KEPT) helpers.clear();
    const at = startedBy(record);
    helpers.set(record, { mark, at });
    path = at.get(task);
  }
  // an old one is compressed
  return path?.endsWith(".jsonl") && existsSync(path) ? path : null;
}

/** How a helper, or the conversation itself, stands by its own record, as far as that was read: when its last turn began, where that was seen, and ended, when it wrote last, and whether that was anything of a turn. */
interface Stands { mark: string; end: number; at: number; began?: number | undefined; ended?: "done" | "failed" | "cancelled" | undefined; wrote?: true }
const stood = new Map<string, Stands>();
const TURN = /^(?:task_started|task_complete|turn_aborted)$/, isTurn = ({ type, payload }: Json): boolean => type === "event_msg" && TURN.test(payload?.type);
async function standsOf(helper: string): Promise<Stands | undefined> {
  const mark = await kept.mark(helper), known = stood.get(helper);
  if (known?.mark === mark) return known;
  const lines = await newestOf(helper, known?.end, isTurn), stands: Stands = { at: 0, end: 0, ...known, mark };
  for (const { end, value } of lines) {
    stands.end = end;
    const at = Date.parse(value["timestamp"]);
    // what it writes after the end of its turn is no more work
    if (at && (!stands.ended || isTurn(value))) stands.at = at;
    if (value["type"] === "response_item") stands.wrote = true;
    if (!isTurn(value)) continue;
    const { type, error }: Json = value["payload"];
    if (type === "task_started") [stands.began, stands.ended] = [at, undefined]; else stands.ended = type === "turn_aborted" ? "cancelled" : error ? "failed" : "done";
  }
  if (!stands.at) return undefined;
  if (stood.size > KEPT) stood.clear();
  stood.set(helper, stands);
  return stands;
}

export const records: Records = {
  ...kept, ...joined({ ...kept, known: kept.known!, picture: kept.picture! }), about, anywhere: true, helper: helperOf,
  async own(running, records) {
    const id = await shownBy(running.processes);
    if (!id) return id === "" ? null : undefined;
    // A paginated rollout can have a segment after the thread id. An id in a
    // parent directory or at the start of another id names no such thread.
    const paths = records.length ? records : await newest(running);
    const matches = [...new Set(paths.filter((path) => basename(path).replace(/(?:_[a-f0-9-]{36})?\.jsonl$/i, "").endsWith(`-${id}`)))];
    if (matches.length > 1) return null;
    return matches[0] ?? { begun: `${(await homeOf(running.processes)).at}#${id}` };
  },
  /** By its last beginning or end, however far up: a command may tell what it printed long after its turn was broken off. Of one that began further up than is looked there is nothing but what it writes. */
  async inTurn(record, since = 0) {
    const { at = 0, began, ended, wrote } = await standsOf(record) ?? {};
    return !ended && at >= since && (began !== undefined || wrote === true);
  },
  /** A command says by its number that it runs on, also to a script of Codex's own, which may do so in turn; only what a script prints is here. */
  async leaves(record, since) {
    const calls = new Map<unknown, unknown>(), open = new Set<string>();
    for (const { value } of await newestOf(record, undefined, () => false)) {
      const { type, call_id: call, arguments: given, input, output } = (value["payload"] ?? {}) as Json;
      if (type === "function_call") try { const { session_id: session, cell_id: cell } = JSON.parse(given) as Json; calls.set(call, cell === undefined ? session : `cell ${cell}`); } catch { /* another kind of tool */ }
      if (type === "custom_tool_call") calls.set(call, /\bsession_id"?:\s*(\d+)/.exec(String(input))?.[1]);
      if ((type !== "function_call_output" && type !== "custom_tool_call_output") || Date.parse(value["timestamp"]) < since) continue;
      const parts: string[] = (Array.isArray(output) ? output : [output]).map((part) => typeof part === "string" ? part : String(part?.text ?? "")), said = parts.join("\n");
      const own = parts.map((part) => /^\{(?=.*"wall_time_seconds")(?!.*"exit_code":\s*-?\d).*?"session_id":\s*(\d+)/s.exec(part)?.[1]).find(Boolean);
      const running = /Process running with session ID (\d+)/.exec(said)?.[1] ?? own ?? /^Script running with (cell ID \d+)/.exec(said)?.[1]?.replace(" ID", "");
      const about = String(calls.get(call));
      if (running) open.add(running); else if ((about.startsWith("cell ") ? /^Script (?:completed|failed)/ : /Process exited with code|"exit_code":\s*-?\d/).test(said)) open.delete(about);
    }
    return open.size > 0;
  },
  /**
   * The conversation names its helpers, and the own record of each says how it stands: of one that fails, or that somebody
   * stops or writes to in its own terminal, nothing is told here. And all terminals share one program, which goes on after theirs.
   */
  async work(record, far = false) {
    const work = await kept.work(record, far);
    if (far) await Promise.all(work.tasks().map(async ({ id, title }) => {
      const helper = await helperOf(record, id), own = helper ? await standsOf(helper).catch(() => undefined) : undefined, task = work.tasks().find((task) => task.id === id);
      // what it did before is none of what is told of it here
      if (!own || !task || (task.ended === null ? own.at < (task.began ?? 0) : own.at <= task.ended)) return;
      if (task.state !== "runs") work.take({ type: "began", at: own.began ?? task.began, tasks: [{ id, title }] });
      if (own.ended) work.take({ type: "ended", background: id, at: own.at, how: own.ended }); else work.lives(id, own.at);
    }));
    return work;
  },
};
