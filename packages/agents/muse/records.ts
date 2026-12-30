import type { Database } from "bun:sqlite";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Records } from "../agent.ts";
import { homesFor } from "../homes.ts";
import { goalIn, type Json, jsonlRecords, newestOf, planOf, type Place, shortenedBy, type Told, unescaped } from "../jsonl.ts";
import { readStore } from "../stores.ts";
import { openIn, ownRecord, SIDE } from "./owner.ts";

/** Muse keeps what it has below the folder for data, a person's own or the one it was started with. */
export const homes = async (running: Parameters<typeof homesFor>[0]): Promise<string[]> =>
  (await homesFor(running, join(".local", "share"), "XDG_DATA_HOME")).map(({ at }) => join(at, "muse"));

/** What its own list of its conversations says; undefined where there is none yet. */
function inIndex<Result>(home: string, read: (list: Database) => Result): Result | undefined {
  const path = join(home, "session-index.db");
  return existsSync(path) ? readStore(path, read) : undefined;
}

/** The one this process is in, with a side chat of it, then the ones its command names, this folder's, and all others by Muse's own list. One that was branched off and never opened has no folder there. */
const of: Records["of"] = async (running) => {
  const { folder, processes, past } = running, places = await homes(running), own = past ? undefined : await ownRecord(running, places), sides = past ? [] : (await openIn(running, places)).flatMap(({ record, side }) => side ? record : []);
  const named = processes.flatMap(({ argv }) => argv.filter((_, at) => argv[at - 1] === "resume"));
  const found = places.flatMap((home) => {
    try {
      return inIndex(home, (list) => list.query<{ path: string; at: number | null; named: number; here: number }, [string, string]>(`SELECT session_log_path AS path, updated_at_us AS at, session_id IN (SELECT value FROM json_each(?1)) AS named, workspace_root IS ?2 AS here
        FROM sessions ${past ? "WHERE here " : ""}ORDER BY named DESC, here DESC, at DESC LIMIT ${past ? 100 : 40}`).all(JSON.stringify(named), folder)) ?? [];
    } catch { return []; /* it is being written, or is another version's */ }
  });
  const paths = found.sort((a, b) => b.named - a.named || b.here - a.here || (b.at ?? 0) - (a.at ?? 0)).map(({ path }) => path).filter((path) => existsSync(path));
  return [...new Set([...typeof own === "string" ? [own] : [], ...sides, ...paths])];
};

/** What a person's list has of it; null for a side chat's, which goes with the conversation it is beside, and a helper's. */
function about(record: string, lines: readonly Json[]): { resume: string; folder: string; title: string | null } | null {
  const resume = basename(dirname(record)), root = lines.flatMap((line) => line["payload_type"] === "runtime.session.metadata" ? line["payload"]?.record?.workspace_root ?? [] : []).at(-1);
  if (basename(dirname(dirname(record))) === "subagent" || lines.some((line) => line["payload_type"] === SIDE)) return null;
  let row: Json | null | undefined;
  try {
    row = inIndex(join(record, "../../../../../.."), (list) => list.query<Json, [string]>("SELECT * FROM sessions WHERE session_id = ?").get(resume));
  } catch { /* its lines tell the folder too */ }
  const folder = row?.["workspace_root"] ?? root;
  return folder ? { resume, folder, title: row?.["session_name"] || row?.["effective_long_title"] || null } : null;
}

const jsonOf = (text: unknown): Json => { try { return Object(JSON.parse(String(text))) as Json; } catch { return {}; } };
/** A person's words: the parts of a message, with the pictures that lie beside the record under their digest. */
function said(blocks: readonly Json[], at: number | null): Told[] {
  const text = blocks.flatMap(({ kind, text }) => kind === "text" ? [String(text)] : []).join("\n").trim(), assets = blocks.flatMap(({ kind, asset }) => kind === "asset" ? [asset as Json] : []);
  const drawn = assets.filter(({ media_type: type }) => /^image\/(?:png|jpeg|gif|webp)$/.test(type)), others = assets.filter((asset) => !drawn.includes(asset));
  return text || assets.length > 0 ? [{ type: "user", at, text, files: others.map(({ source_path: path, media_type: type }) => path ? basename(path) : String(type)), ...drawn.length > 0 && { pictures: drawn.map(({ media_type: type, digest: data }) => ({ type, data })) } }] : [];
}

const PURPOSES: Readonly<Record<string, string>> = { subagent_spawn: "objective", subagent_send_message: "message", cron_create: "prompt", workflow: "name", create_goal: "objective", send_session_message: "body" };
function called({ call_id: call, name, args }: Json, at: number | null): Told[] {
  const input = jsonOf(args);
  // it goes on without an answer: a message is one
  if (name === "request_user_input_async") {
    const asked = ((input["questions"] ?? []) as Json[]).map(({ question, options }) => [question, ...((options ?? []) as string[]).map((option) => `- ${option}`)].join("\n")).join("\n\n");
    return asked ? [{ type: "text", at, text: asked, asks: true, call }] : [];
  }
  return [{ type: "call", at, call, name, input, purpose: input[PURPOSES[name] ?? ""] }];
}

/** How an answer begins of a tool that did not do its work, or was not let: by a person, or by the model that Muse has look at what asks for leave. */
const UNDONE = /^(?:tool (?:failed|denied): |tool cancelled$|Auto-review refused this action: )/;
/** What a tool answered: words, or JSON with what a command printed and how it ended. */
function answered({ tool_call_id: call, text }: Json, at: number | null): Told[] {
  const told = String(text ?? ""), undone = UNDONE.test(told), json = told.startsWith("{") ? jsonOf(told) : {}, { output, exit_code: code, terminal_status: ended, terminal_reason: why, status, subagent_id: helper } = json, isCommand = typeof output === "string";
  // a tool of somebody else's may tell of something that failed, and be right
  const ok = !undone && !(isCommand && (code || /^(?:failed|cancelled|timed_out)$/.test(ended))) && !(status === "rejected" && json["reason"]) && !(status === "interrupted" && json["answers"]);
  const [, job, off] = /^(?:Scheduled ([\da-f]{8}) \((?!.*, once\)$)|Removed scheduled job ([\da-f]{8})\.)/.exec(told) ?? [];
  return [
    { type: "answer", call, at, ok, text: isCommand ? output.trimEnd() || (ok ? "" : String(why ?? "")) : undone ? told.replace(/^tool (?:failed|denied): /, "") : told, ...status === "accepted" && helper && { background: String(helper), makes: true } },
    ...typeof json["goal"]?.status === "string" ? goalIn(json["goal"]) : [],
    // that one which comes once is over stands nowhere
    ...job ? [{ type: "schedule" as const, id: job, at }] : off ? [{ type: "schedule" as const, id: off, at, off: true as const }] : [],
  ];
}
const endOf = (how: unknown): "failed" | "cancelled" | undefined => how === "completed" ? undefined : how === "cancelled" ? "cancelled" : "failed";

const firstLine = (text: unknown): string => typeof text === "string" ? text.trim().split("\n")[0]! : "";
/** What goes on beside its answer: a command says so as it is let go, a watch or a workflow as it begins, and all of them that they are over. */
function working(event: Json, at: number | null): Told[] {
  const { kind, task_id: id, chunk, display } = event;
  if (kind === "task_stream_linked") return /^(?:monitor|workflow)$/.test(display?.role) ? [{ type: "began", at, tasks: [{ id, title: String(display.label), kind: display.role }] }] : [];
  if (/^(?:completed|failed|cancelled)$/.test(kind)) return [{ type: "ended", background: id, at, how: endOf(kind) }];
  const { execution_state: state, description, command }: Json = kind === "output" && String(chunk).startsWith("{") ? jsonOf(chunk) : {};
  return state === "background_running" ? [{ type: "began", at, tasks: [{ id, title: firstLine(description || command), kind: "command" }] }] : [];
}

/** What a finished command's notice says to the model, without what stands around its output. */
const NOTICE = /^(?:.*\n)*?output:\n/;
const noticed = (body: string, name: string): string | undefined => new RegExp(`^${name}: (.+)$`, "m").exec(body.split("\noutput:\n")[0]!)?.[1];

/** Something for the model from outside of its turn: a person's words, of a command that ended, a line somebody has it watch for, or another session's. */
function queued({ source, body, summary }: Json, at: number | null): Told[] {
  const text = String(body ?? ""), note = (told: Omit<Extract<Told, { type: "note" }>, "type" | "at">): Told[] => [{ type: "note", at, ...told }];
  switch (source?.source) {
    case "user_steer": return [{ type: "queued", at, text: text.trim() }];
    case "background_task_terminal": {
      const how = endOf(source.terminal_kind), title = noticed(text, "bash_description") ?? noticed(text, "command") ?? noticed(text, "display_label") ?? "";
      const output = NOTICE.test(text) ? text.replace(NOTICE, "").trim() : "", made = /^<workflow-launch-reconciled>([^]*)<\/workflow-launch-reconciled>$/.exec(output)?.[1];
      return note({ of: "task", title, text: made === undefined ? output : String(jsonOf(made)["final_summary"]?.summary ?? ""), ...how && { ended: how } });
    }
    case "subagent_result": return note({ of: "task", text: String(summary ?? "").trim() });
    case "monitor_event": return text.trim() ? note({ of: "task", title: String(summary).replace(/^Monitor event: /, ""), text: text.trim() }) : [];
    case "scheduled": return text.trim() ? note({ of: "session", title: "Scheduled", text: text.trim() }) : [];
    // what somebody did with their goal
    case "goal_control": {
      const objective = unescaped(/<objective>([^]*?)<\/objective>/.exec(text)?.[1] ?? "").trim(), { action } = source, said = action === "set" ? objective : action === "edit" ? `edit ${objective}` : String(action);
      return [{ type: "user", at, text: `/goal ${said}`, files: [] }, ...action === "clear" ? goalIn(null) : goalIn({ objective, status: action === "pause" ? "paused" : "active" })];
    }
    default: return [];
  }
}

/** Muse counts in millionths of a second. */
const time = (at: unknown): number | null => typeof at === "number" ? Math.floor(at / 1000) : null;
/** A turn that a conversation was given as it was branched off another: all of it in one line. */
function copied({ prompt, answer, tool, refill_blocks: blocks, source }: Json): Told[] {
  const last = time(source?.answer_recorded_at);
  return [
    ...said([...prompt === undefined ? [] : [{ kind: "text", text: prompt }], ...(blocks ?? []).filter(({ kind }: Json) => kind === "asset")], time(source?.started_recorded_at)),
    ...((tool ?? []) as Json[]).flatMap((one) => [...called(one, time(one["call_recorded_at"])), ...one["result"] === undefined ? [] : answered({ tool_call_id: one["call_id"], text: one["result"] }, time(one["result_recorded_at"])).flatMap((told): Told[] => told.type === "answer" ? [{ ...told, background: undefined }] : [])]),
    ...String(answer ?? "").trim() ? [{ type: "text" as const, at: last, text: String(answer).trim() }] : [], { type: "over" },
  ];
}

const GOES_ON = /^Continue working toward the active session goal\.\n[^]*?<objective>\n?([^]*?)\n?<\/objective>/;
/** The runs whose message had pictures, which only the line before their first one tells. */
const pictured = new Set<unknown>();
/** What a run's own events say. Of its many kinds most are how it was asked, and what that took. */
function ran(event: Json, run: unknown, at: number | null): Told[] {
  const text = String(event["text"] ?? "").trim();
  switch (event["kind"]) {
    case "started": {
      const prompt = String(event["prompt"] ?? ""), goal = GOES_ON.exec(prompt)?.[1];
      return [{ type: "runs", runs: { over: false } }, ...goal !== undefined ? [{ type: "note" as const, at, text: `Goal continues: ${unescaped(goal).trim()}` }, ...goalIn({ objective: unescaped(goal), status: "active" })] : pictured.has(run) ? [] : said([{ kind: "text", text: prompt }], at), { type: "asked" }];
    }
    case "assistant_message_committed": return text ? [{ type: "text", at, text, ...event["phase"] === "commentary" && { update: true as const }, ...event["phase"] === "final_answer" && { ends: true as const } }] : [];
    case "reasoning_summary_committed": return text ? [{ type: "thinking", at, text }] : [];
    case "assistant_tool_calls_committed": return ((event["tool_calls"] ?? []) as Json[]).flatMap((call) => called(call, at));
    case "tool_result_batch_committed": return ((event["results"] ?? []) as Json[]).flatMap((result) => answered(result, at));
    case "task_stream_linked": return working(event, at);
    case "todo_snapshot_updated": return planOf(at, event["items"], "text");
    case "inbox_item_queued": return queued(event, at);
    case "inbox_item_drained": {
      const { source, body }: Json = event["delivery_snapshot"] ?? {}, words = String(body ?? "").trim();
      // somebody took it back into their line, or what it told of was heard otherwise
      if (!source) return [{ type: "queued", at, text: null, out: true }];
      if (source.source === "session_message") return [{ type: "note", at, of: "session", ...source.sender_session_name && { title: String(source.sender_session_name) }, text: words }];
      return source.source === "user_steer" ? [{ type: "queued", at, text: words, out: true }, ...said([{ kind: "text", text: words }], at)] : [];
    }
    case "context_compaction_installed": return [{ type: "note", at, text: String(event["replacement"]?.text ?? "").trim(), of: "summary", ...shortenedBy(event["budget_before"]?.estimated_prompt_tokens, event["budget_after"]?.estimated_prompt_tokens) }];
    case "terminal": {
      const { terminal, reason } = event, lost = /orphaned_by_process_loss/.test(reason);
      return [...terminal === "failed" ? [{ type: "note" as const, at, text: String(reason ?? "").trim() || "Failed", failed: true as const }] : terminal === "cancelled" ? [{ type: "note" as const, at, text: "Interrupted", of: lost ? "cut" as const : "stop" as const }] : [], { type: "over" }, { type: "runs", runs: { over: true } }];
    }
    default: return [];
  }
}

const PATCH = /^(.*[\\/]sessions[\\/]\d{4}[\\/]\d\d[\\/]\d\d[\\/]([\da-f-]{36}))[\\/]tool-outputs[\\/](?:[\w-]+[\\/]){0,3}[\w-]+-tool_patch\.json$/, MOST_PATCH = 8 * 1024 * 1024;
/** The lines that an edit put in and took out, which stand in a small file of its own beside the record: only there each path is whole. */
function patched({ kind, path }: Json, conversation: unknown): Told[] {
  // the line says where, and is taken at its word only for a file of the conversation it is of, which no link leads out of
  const [, folder, id] = (kind === "tool_patch" && PATCH.exec(path)) || [];
  if (!folder || id !== conversation) return [];
  let files: Json[];
  try {
    if (realpathSync(path) !== realpathSync(folder) + path.slice(folder.length)) return [];
    files = statSync(path).size > MOST_PATCH ? [] : jsonOf(readFileSync(path, "utf8"))["files"] as Json[];
  } catch { return []; }
  return !Array.isArray(files) || files.length === 0 ? [] : [{ type: "edited", edits: files.map(({ path, hunks }) => ({ [hunks.length === 1 && hunks[0].oldLines === 0 ? "added" : "changed"]: path, patch: hunks })) }];
}

function tell(line: Json): Told[] {
  const at = time(line["recorded_at"]), payload: Json = line["payload"] ?? {}, { record, event }: Json = payload;
  const runs = ({ model_id: id, display_label: name }: Json): Told[] => id ? [{ type: "runs", runs: { model: { id, name: name || id } } }] : [];
  switch (line["payload_type"]) {
    // what somebody said stands where its run begins, also a command, or a message after a goal was cleared, which have no such line
    case "runtime.user_intent.accepted": {
      const blocks = ((payload["model_messages"] ?? []) as Json[]).flatMap(({ content }) => content ?? []), run = payload["intent_id"];
      // a conversation that was branched off has each message once more beside its turn, sent by what branched it
      if (payload["wake_policy"] === "do_not_wake" || line["causation_id"] !== run || !blocks.some(({ kind }: Json) => kind === "asset")) return [];
      if (pictured.size > 10_000) pictured.clear();
      pictured.add(run);
      return said(blocks, at);
    }
    case "session.fork.turn": return copied(payload["turn"]);
    case "runtime.session": return payload["kind"] === "run" ? ran(event, payload["run_id"], at) : payload["kind"] !== "task" ? [] : event.kind === "tool_output_ref" ? patched(event.output_ref, line["stream"]?.id) : working(event, at);
    case "run.model.configured": return runs(record);
    case "runtime.model_reconfigure.completed": return runs(record.effective);
    case "session.goal_control.applied": return goalIn(record.goal ?? null);
    // the shell in its own line, which asks no model
    case "user_shell.command": return [{ type: "user", at, text: `! ${record.command_text}`, files: [], during: true }];
    case "user_shell.result": return [{ type: "note", at, text: String(record.visible_output ?? "").replace(/^tool failed: exit status: \d+\n/, "").trim(), of: "output" }];
    // a helper, by what it is to do; one that is given more goes on
    case "subagent.control.resume_context_recorded": return [{ type: "began", at, tasks: [{ id: record.subagent_id, title: firstLine(record.objective), kind: "helper" }] }];
    case "subagent.control.attempt_admitted": return record.admission_kind === "spawn" ? [] : [{ type: "began", at, tasks: [{ id: record.subagent_id, title: record.subagent_id, kind: "helper" }] }];
    case "subagent.control.result_ready": return [{ type: "ended", background: record.subagent_id, at, how: /cancel/.test(record.error_kind) ? "cancelled" : record.error_kind ? "failed" : undefined }];
    default: return [];
  }
}

/** Whoever stops it before it said a word has their message back in the line, and it is out of the conversation. */
function place(line: Json): Place | null {
  const { payload_type: type, payload } = line, begins = (id: unknown): Place => ({ id: String(id), parent: null, prompt: false });
  // a side chat was given what was said before it, and shows none of that
  if (type === "session.fork.turn") return begins(payload.turn_index);
  if (type === "session.side.boundary") return { without: "0" };
  if (type === "runtime.user_intent.accepted") return payload.wake_policy === "do_not_wake" ? null : begins(payload.intent_id);
  if (type !== "runtime.session" || payload.kind !== "run") return null;
  return payload.event.kind === "run_retracted" ? { without: String(payload.run_id) } : /^(?:started|inbox_item_drained)$/.test(payload.event.kind) ? begins(payload.run_id) : null;
}

const kept = jsonlRecords({ of, tell, place, about, steers: true });

/** By the helper, in which folder its own record lies. */
const helpers = new Map<string, string>();
export const records: Records = {
  ...kept, holds: true,
  own: async (running, _records, fresh) => await ownRecord(running, running.past ? [] : await homes(running), fresh),
  async helper(record, task) {
    const is = (line: Json): boolean => line["payload_type"] === "subagent.control.child_session_bound" && line["payload"].record.subagent_id === task;
    let child = helpers.get(task);
    if (!child) {
      child = (await newestOf(record, undefined, is)).findLast(({ value }) => is(value))?.value["payload"].record.child_session_id as string | undefined;
      if (helpers.size > 1_000) helpers.clear();
      if (child) helpers.set(task, child);
    }
    const path = child && /^[\da-f-]{36}$/.test(child) ? join(dirname(record), "subagent", child, "session.jsonl") : null;
    return path && await stat(path).then(() => true, () => false) ? path : null;
  },
  /** The lines tell a picture by its digest, under which it lies beside them. */
  async picture(record, entry, n) {
    const told = await kept.picture!(record, entry, n), digest = told?.data ?? "";
    if (!told || !/^[\da-f]{64}$/.test(digest)) return null;
    const folder = join(dirname(record), "input-assets"), [version] = (await readdir(folder)).filter((name) => /^v\d+$/.test(name)).sort().reverse();
    return { type: told.type, data: (await readFile(join(folder, version ?? "v1", "sha256", digest.slice(0, 2), digest))).toString("base64") };
  },
};
