import { PIECE, piece } from "../../platform/pieces.ts";
import { remember } from "../../platform/remember.ts";
import { closeSync, type Dir, opendirSync } from "node:fs";
import { opendir } from "node:fs/promises";
import { join, sep } from "node:path";
import { AGENT_ID, blocksIn, commandEnds, row, stamp, taskNotification, type Row } from "./claude-command-ends.ts";
import { commandHistory, resetCommandHistory, sameHistory, vouchedEnds, type HistoryEvidence, type HistoryVersion } from "./claude-command-history.ts";
import type { OmoTask } from "../../../../packages/protocol/protocol.ts";
import type { SubagentDetail, TaskNotification } from "../common/subagent-detail.ts";
import { hcNotes } from "../common/transcript-records.ts";
import { FD_DIR, type Folder, folderId, folderIdAsync, folderVersion, folderVersionAsync, heldFolder, intact, intactAsync, openIn, openPlain, plain, plainAsync, type PlainStat, READ_BUDGET, readAt, readBytes, readLines, readPiece, sessionFolder, stillThere } from "./claude-subagent-files.ts";

/**
 * Claude keeps, beside the session's
 * transcript `<project>/<session>.jsonl`, a folder `<session>/subagents/` with one pair per
 * subagent: `agent-<id>.meta.json` (description, agent type, the tool call that started it) and
 * `agent-<id>.jsonl`, its own transcript. Whether it ended is told only by the parent
 * transcript: a background subagent by the `<task-notification>` Claude queues when it stops (a
 * teammate of an agent team gets none, and one's notice may not be written yet: its own file
 * ending in an `end_turn` answer or in the answer approving its lead's shutdown request, with
 * no message to it after, says it stopped), a synchronous one by the tool_result of its call
 * (the "Async agent launched" acknowledgement of a background call is no answer).
 *
 * A notification is carried up to three times (a user entry, a queue-operation, a queued_command
 * attachment) and the same agent notifies again each time it is resumed, so notices are kept per
 * agent, the newest of notice and answer wins, and an agent whose own file has entries newer than
 * that was resumed and is running again. A running agent lives inside the Claude process that
 * started it: one last written before the process now in the pane started is lost.
 *
 * Reading is cheap enough to run every few seconds per Claude pane: the parent transcript and
 * each subagent file are read only from where the last read stopped, at most READ_BUDGET bytes
 * per file per call (the first read of a parent covers its last PARENT_WINDOW bytes), by a poll in pieces
 * between which all else has its turn, before the state is made of all of it at once (readParent, readWorks); a file whose
 * size did not change is not opened; the folder listing is kept until the folder changes; only
 * files touched in the last day are looked at, at most MAX_AGENTS of them, and one found older is
 * checked again only every STALE_RECHECK_MS (a long-lived session keeps thousands, #2510); only
 * plain files are read; ids that become paths are plain words. Prompts and answers stay here.
 *
 * `tokens` is the total Claude's own footer shows for a subagent: what its last request held,
 * input + cache read + cache creation + output tokens of the last assistant entry (checked
 * against `totalTokens` in the tool result of a finished agent). Summing every entry instead
 * would count the cached context again on each turn.
 *
 * Background commands are listed with them, as Claude Code's footer counts both: a `Bash` call
 * whose answer carries a `backgroundTaskId` (`run_in_background`, Ctrl+B, or a call moved there
 * when it ran past its timeout), by the session or by a subagent. One ends with the
 * `<task-notification>` of its task id, in any transcript of the session, or with the answer
 * of the `TaskStop` (`KillShell` in older Claude Code) that stopped it, which no notice follows.
 * It lives in the Claude process that started it, as a running agent does. A `Workflow` run or a
 * `Monitor` counts as one such command: its call answers at once with a task id, and the same
 * notice ends it, so a turn waits on it as on a suite.
 */
export const PARENT_WINDOW = 16 * 1024 * 1024;
export const MAX_META_BYTES = 64 * 1024;
const MAX_AGENTS = 200;
const MAX_NAMES = 5000;
const RECENT_MS = 24 * 60 * 60 * 1000;
const RECENT_LIMIT = 10;
const STALE_RECHECK_MS = 60_000;
const TAIL_BYTES = 64 * 1024;
const STAT_CONCURRENCY = 8;
/** a process's start is known to the second, and the clock can step: only an agent quiet this long before the start is taken for another process's */
const START_SLACK_MS = 60_000;
export const text = (value: unknown): string | null => typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, 300) : null;
export const iso = (at: number | null): string | null => at === null ? null : new Date(at).toISOString();

export function lineNotifications(line: string): TaskNotification[] {
  if (!line.includes("<task-notification>")) return [];
  let entry: Row | null;
  try { entry = row(JSON.parse(line)); } catch { return []; }
  return entry === null ? [] : blocksIn(entry).flatMap((block) => taskNotification(block) ?? []);
}

interface Commands {
  calls: Map<string, string>;
  launches: Map<string, { at: number; title: string; call: string | null; seq: number }>;
  seq: number;
  ends: Map<string, CommandTold[]>;
  /** the `/loop` wakeup set and not fired yet, by its `ScheduleWakeup` call: a session has one at a time */
  wakeup?: string | undefined;
}
type CommandTold = { at: number; status: OmoTask["status"]; call: string | null; seq?: number; source?: Commands };
const ENDS_PER_ID = 4;
const noCommands = (): Commands => ({ calls: new Map(), launches: new Map(), ends: new Map(), seq: 0 });
const TITLE_LENGTH = 120;

const BACKGROUND_TOOLS = ["Bash", "Monitor", "ScheduleWakeup"];
const commandLine = (line: string): boolean => BACKGROUND_TOOLS.some((name) => line.includes(`"name":"${name}"`)) || line.includes('"backgroundTaskId"') || line.includes('"local_workflow"') || line.includes('"timeoutMs"') || line.includes('"scheduledFor"') || line.includes('"scheduled_task_fire"') || line.includes('"task_id"') || line.includes('"shell_id"');

function scanCommands(commands: Commands, entry: Row, at: number | null, notices: readonly TaskNotification[]): void {
  if (at === null) return;
  const seq = ++commands.seq;
  const content = row(entry["message"])?.["content"];
  const blocks = (Array.isArray(content) ? content : []).flatMap((value): Row[] => { const block = row(value); return block === null ? [] : [block]; });
  for (const block of blocks) {
    if (block["type"] !== "tool_use" || !BACKGROUND_TOOLS.includes(block["name"] as string) || typeof block["id"] !== "string") continue;
    const input = row(block["input"]);
    const title = text(input?.["description"]) ?? text(input?.["command"]) ?? text(input?.["reason"]);
    if (title !== null) remember(commands.calls, block["id"], title.slice(0, TITLE_LENGTH), 512);
  }
  const failed = blocks.some((block) => block["type"] === "tool_result" && block["is_error"] === true);
  const result = failed ? null : row(entry["toolUseResult"]);
  const workflow = result?.["taskType"] === "local_workflow" && result["status"] === "async_launched";
  // a Monitor's answer names its task and carries its `timeoutMs`
  const monitor = typeof result?.["timeoutMs"] === "number";
  const launched = workflow || monitor ? result?.["taskId"] : result?.["backgroundTaskId"];
  if (typeof launched === "string" && AGENT_ID.test(launched)) {
    const call = blocks.find((block) => block["type"] === "tool_result" && typeof block["tool_use_id"] === "string")?.["tool_use_id"] as string | undefined;
    const title = workflow ? text(result["workflowName"]) : call === undefined ? undefined : commands.calls.get(call);
    remember(commands.launches, launched, { at, title: title ?? "Background command", call: call ?? null, seq }, MAX_NAMES);
    if (call !== undefined) commands.calls.delete(call);
  }
  const scheduled = result?.["scheduledFor"];
  const fired = entry["type"] === "system" && entry["subtype"] === "scheduled_task_fire" && entry["taskKind"] === "loop";
  const ends = commandEnds(result, at, notices);
  if ((fired || typeof scheduled === "number") && commands.wakeup !== undefined) {
    ends.push({ id: commands.wakeup, at, status: "completed", call: null });
    commands.wakeup = undefined;
  }
  const wakeupCall = blocks.find((block) => block["type"] === "tool_result")?.["tool_use_id"];
  if (typeof scheduled === "number" && scheduled > 0 && typeof wakeupCall === "string" && AGENT_ID.test(wakeupCall)) {
    remember(commands.launches, wakeupCall, { at, title: commands.calls.get(wakeupCall) ?? "Wakeup", call: wakeupCall, seq }, MAX_NAMES);
    commands.calls.delete(wakeupCall);
    commands.wakeup = wakeupCall;
  }
  for (const end of ends) {
    const told = commands.ends.get(end.id) ?? [];
    // the same notice comes in more than one carrier: once is enough
    if (told.some((known) => known.at === end.at && known.status === end.status && known.call === end.call)) continue;
    remember(commands.ends, end.id, [...told, { at: end.at, status: end.status, call: end.call, seq }].slice(-ENDS_PER_ID), MAX_NAMES);
  }
}

/**
 * A prompt the person gave, which starts a turn. A notice's turn, a tool's answer, a message from
 * another session, an interruption and Claude Code's own records are not: Claude Code 2.1.2xx
 * marks the person's prompts with `origin` `human`, and older versions with a permission mode,
 * which the others lack. A prompt typed while a turn works is handed to that turn on the way
 * (a `queued_command` attachment): the same turn. An hc note (hcNotes) is typed into the terminal,
 * so Claude records it as `human`, but it is another session's message: a text-only prompt that is only notes,
 * once Claude's paste wrapper is taken off, as the chat reads it.
 */
function prompted(entry: Row): boolean {
  if (entry["type"] !== "user" || entry["isMeta"] === true || entry["isCompactSummary"] === true || entry["isSidechain"] === true) return false;
  const content = row(entry["message"])?.["content"];
  const textOnly = !Array.isArray(content) || content.every((block) => row(block)?.["type"] === "text");
  const text = textOnly ? blocksIn(entry).join("\n") : "";
  // the chat takes Claude's paste wrapper off (unwrapPastes); a prompt that is only notes is the same without its tags
  if (text.includes("<hc") && hcNotes(text.replace(/<\/?pasted_content id="[^"\r\n]{1,64}">/g, "")) !== null) return false;
  if (Array.isArray(content) && content.some((block) => row(block)?.["type"] === "tool_result")) return false;
  const origin = entry["origin"];
  const kind = typeof origin === "string" ? origin : row(origin)?.["kind"];
  if (kind !== undefined) return kind === "human";
  return typeof entry["permissionMode"] === "string" && !blocksIn(entry).join("").trimStart().startsWith("<task-notification>");
}

export interface Parent {
  version: HistoryVersion;
  historyLimit: number;
  id: string;
  offset: number;
  skipping: boolean;
  windowed: boolean;
  firstAt: number | null;
  behind: boolean;
  notes: Map<string, { at: number; status: TaskNotification["status"] }>;
  calls: Set<string>;
  results: Map<string, { at: number; error: boolean }>;
  commands: Commands;
  /**
   * `TaskStop` calls not answered yet, by call id: the task they name. A teammate is named by
   * the name it was spawned with, and the answer then carries a task id of its own that no file
   * of it holds, so the stop is kept under the name asked for as well as under that id.
   */
  stopCalls: Map<string, string>;
  stops: Map<string, number>;
  promptAt: number | null;
  restAt: number | null;
  whole: boolean;
  starts: Start[];
  turnOpen: boolean;
  loopAt: number | null;
  loopTime: number | null;
  echo: { command: string | null; restAt: number | null; promptAt: number | null; turnOpen: boolean; starts: Start[] } | null;
  /** the session's last entry of its own is the answer that ended its turn (endsTurn), with no request or prompt after it */
  answered: boolean;
  /** that answer is the last of its turn but its Stop hooks' feedback: a summary of hooks that stopped the turn ends it there */
  stopping: boolean;
  /**
   * The last turn of the session to end ran Stop hooks: it wrote their summary after its answer. Its next answer is
   * then no rest until their summary too. One that ended with none (a /goal's hook gone with its goal) ends that.
   */
  hooked: boolean;
}
export interface Start { end: number; at: number | null; turn: boolean }

export const turnAt = (parent: Parent): number | null => lastStart(parent.starts, (start) => start.turn)?.end ?? null;

export function lastStart(starts: readonly Start[], test: (start: Start) => boolean): Start | undefined {
  for (let index = starts.length - 1; index >= 0; index--) if (test(starts[index]!)) return starts[index];
  return undefined;
}
export const parents = new Map<string, Parent>();

/** `once`: only a piece of what is new. */
export function scanParent(path: string, once = false): Parent | null {
  const stat = plain(path);
  if (stat === null) return null;
  let parent = parents.get(path);
  if (!parent || parent.id !== stat.id || parent.offset > stat.size || !sameHistory(parent.version, stat)) {
    const from = Math.max(0, stat.size - PARENT_WINDOW);
    parent = { version: stat, historyLimit: from > 0 ? stat.size : 0, id: stat.id, offset: from, skipping: from > 0, windowed: from > 0, firstAt: null, behind: false, notes: new Map(), calls: new Set(), results: new Map(), commands: noCommands(), stopCalls: new Map(), stops: new Map(), promptAt: null, restAt: null, whole: false, starts: [], turnOpen: false, loopAt: null, loopTime: null, echo: null, answered: false, stopping: false, hooked: false };
  }
  parent.version = stat;
  remember(parents, path, parent, 256);
  const state = parent;
  if (state.offset >= stat.size) state.behind = false;
  for (let left = PARENT_WINDOW; state.offset < stat.size && left > 0;) {
    if (state.skipping) state.restAt = null;
    const read = (once ? readPiece : readLines)(path, state.offset, stat, READ_BUDGET, (line, end) => {
      if (state.firstAt === null) state.firstAt = stamp(line.match(/"timestamp":"([^"]+)"/)?.[1]);
      scanParentLine(state, line, end);
    }, state.skipping);
    const consumed = read.offset - state.offset;
    state.offset = read.offset;
    state.skipping = read.skipping;
    state.behind = read.more;
    state.whole = read.offset >= stat.size && !read.skipping;
    if (read.skipping) { state.restAt = null; state.echo = null; state.answered = false; state.stopping = false; openTurn(state, read.offset, null); }
    left -= consumed;
    if (consumed === 0 || once) break;
  }
  return state;
}

function openTurn(parent: Parent, end: number, at: number | null): void {
  if (parent.turnOpen) return;
  parent.turnOpen = true;
  addStart(parent, { end, at, turn: true });
}

function addStart(parent: Parent, start: Start): void {
  const last = parent.starts.at(-1);
  if (last?.end === start.end) { last.turn ||= start.turn; return; }
  parent.starts.push(start);
  if (parent.starts.length > 64) parent.starts.shift();
}

/**
 * A slash command's echo, which Claude Code writes as a user entry, begins a turn as a prompt does:
 * a skill or a custom command runs one. A local command (`/model`) runs none, and writes its output
 * right after the echo (`<local-command-stdout>`, as a user entry or a `local_command` one), with
 * its caveat before it: that output takes back what the echo began.
 */
const COMMAND_ECHO_RE = /"content":"<(?:command-name|command-message|command-args)>/;
/** A slash command as typed (\`/compact\`), which Claude Code writes before running it, with no \`origin\`. */
const SLASH_RE = /"role":"user","content":"\/[^"\s]/;

const commandOf = (line: string): string | null =>
  line.match(/"role":"user","content":"\/([^"\s\\]+)/)?.[1]
  ?? line.match(/"content":"(?:<command-message>[^<]*<\/command-message>(?:\\n|\s)*)?<command-name>\/?([^<\s]+)<\/command-name>/)?.[1] ?? null;
const LOCAL_OUTPUT_RE = /"content":"<local-command-(?:stdout|stderr)>/;
/**
 * Bash mode (\`!ls\`): its command and output, which Claude Code writes as user entries. They begin no
 * turn of their own; one that follows (2.1.311 answers the output) writes its request first.
 */
const BASH_RE = /"content":"<bash-(?:input|stdout|stderr)>/;
const LOCAL_CAVEAT_RE = /"content":"<local-command-caveat>/;

/**
 * A slash command's echo is the person's prompt too, though Claude Code writes it with neither
 * `origin` nor a permission mode (apps/host/fixtures/skill-invocations/claude.jsonl). One marked as
 * another's (a notice's `origin`) is not.
 */
function echoed(entry: Row, line: string): boolean {
  if (entry["isMeta"] === true || entry["isSidechain"] === true || !COMMAND_ECHO_RE.test(line)) return false;
  const origin = entry["origin"];
  const kind = typeof origin === "string" ? origin : row(origin)?.["kind"];
  return kind === undefined || kind === "human";
}

/** An `Agent` call's launch is answered at once, with an acknowledgement that is no answer. */
function acknowledgement(entry: Row, block: Row): boolean {
  if (row(entry["toolUseResult"])?.["status"] === "async_launched") return true;
  const content = block["content"];
  const words = typeof content === "string" ? content : (Array.isArray(content) ? content : []).map((part) => row(part)?.["text"]).filter((part) => typeof part === "string").join("");
  return words.startsWith("Async agent launched");
}

/**
 * The keys of the prompt of a turn Claude resumed by itself: Claude Code 2.1.318 writes it as a meta
 * user entry right after a `/loop` wakeup's fire, with `turnOrigin` `scheduled` and `wakeupSource`
 * `loop_wakeup`; a scheduled task that is no loop has `schedule_wakeup` there (2.1.321 gives every
 * prompt with a `wakeupSource` that `turnOrigin`). And the turn it resumes on a background task's
 * notice, when a subagent or a background command ends: its prompt is the notice itself as a user
 * entry, with `turnOrigin` `task_notification` (2.1.296 to 2.1.321). Its own keys only: words that
 * quote them are escaped inside a JSON string.
 */
const SELF_RESUMED_RE = /"turnOrigin":"(?:scheduled|task_notification)"|"wakeupSource":"/;

/**
 * A self-resumed turn's prompt (SELF_RESUMED_RE), which no person typed and no chat sent: it holds
 * the queue as a scheduled task's fire does (Parent.loopAt). After a fire of its own it only holds
 * on; with no fire between the rest before it and itself, it is what tells of the turn. So for the
 * second of two loops due in one tick, whose prompt runs right after the first loop turn's rest. And
 * for a task that came due while another turn worked, where Claude wrote its fire during that turn:
 * that turn's rest ended the fire's hold, as a rest ends whatever was told before it (scanParentLine),
 * and the task's own turn begins at once. Either turn is told by this line and not by its fire, so it
 * holds nothing from that rest until Claude has written this line, some tens of milliseconds into it.
 *
 * A notice's turn has no fire: this line alone tells of it. The notice Claude queues as the task ends
 * (a `queue-operation`) begins no turn by itself: with a turn at work it waits for that turn's rest,
 * or is taken into that turn (a `queued_command`), and neither holds. So that turn too holds nothing
 * until Claude has written this line, which it dates some tens of milliseconds after the task's end,
 * or after the rest of the turn the notice waited behind, and writes later than it dates it: 50 to
 * 190 ms later in the lines read as they reached their files, so up to a few tenths of a second
 * after the task's end or that rest.
 */
function selfResumed(parent: Parent, line: string, end: number): void {
  try {
    const entry = row(JSON.parse(line));
    const origin = entry?.["turnOrigin"];
    if (entry?.["type"] !== "user" || entry["isSidechain"] === true || (origin !== "scheduled" && origin !== "task_notification" && typeof entry["wakeupSource"] !== "string")) return;
    parent.loopAt = end;
    parent.loopTime = stamp(entry["timestamp"]);
  } catch {}
}

/**
 * The session's own answer that ends its turn: Claude Code writes the model's last message of a turn with stop reason
 * `end_turn`, one entry per block. An answer that calls a tool goes on, and an API error's (claudeTurnEnd) or a Code
 * Mode script's (`isVirtual`) is none.
 */
function endsTurn(line: string): boolean {
  if (!line.includes('"stop_reason":"end_turn"')) return false;
  try {
    const entry = row(JSON.parse(line));
    const message = row(entry?.["message"]);
    const content = message?.["content"];
    return entry?.["type"] === "assistant" && entry["isSidechain"] !== true && entry["isApiErrorMessage"] !== true && entry["isVirtual"] !== true
      && message?.["stop_reason"] === "end_turn" && !(Array.isArray(content) && content.some((block) => row(block)?.["type"] === "tool_use"));
  } catch { return false; }
}

function rests(parent: Parent, written: number | null, end: number): void {
  parent.restAt = written === null ? null : end;
  if (parent.restAt !== null) { parent.turnOpen = false; parent.loopAt = null; }
}

function scanParentLine(parent: Parent, line: string, end: number): void {
  const user = line.includes('"type":"user"');
  // Claude writes a local command's caveat and output with neither `origin` nor a permission mode, as a
  // person's prompt never is: a prompt that quotes these tags is the person's, and begins a turn
  const own = !line.includes('"origin":') && !line.includes('"permissionMode":');
  const local = !line.includes('"isSidechain":true') && ((user && own && (LOCAL_OUTPUT_RE.test(line) || BASH_RE.test(line) || (LOCAL_CAVEAT_RE.test(line) && line.includes('"isMeta":true')))) || line.includes('"subtype":"local_command"'));
  // Claude closes the session's turn with a `turn_duration` entry; a next turn writes its request, prompt or answer first.
  // Claude Code 2.1.326 writes none while an in-process teammate runs (an idle one too) or a detached tool call awaits
  // its result, until that work is over, and reports itself working meanwhile: the turn then ends at its answer
  // (endsTurn), and in a session that runs Stop hooks at their summary, written once they ran.
  // A `progress` entry carries a subagent's message inside it: the subagent's, not the session's
  if (local) {
    if (line.includes('"content":"<bash-input>')) addStart(parent, { end, at: stamp(line.match(/"timestamp":"([^"]+)"/)?.[1]), turn: false });
    const echo = parent.echo;
    if (echo !== null && LOCAL_OUTPUT_RE.test(line)) {
      parent.restAt = echo.restAt;
      parent.promptAt = echo.promptAt;
      parent.turnOpen = echo.turnOpen;
      parent.starts = echo.starts;
      parent.echo = null;
    }
  } else if (line.includes('"subtype":"turn_duration"')) {
    parent.echo = null;
    try {
      const entry = row(JSON.parse(line));
      if (entry?.["type"] === "system" && entry["isSidechain"] !== true) {
        if (parent.answered) parent.hooked = false;
        parent.answered = false;
        parent.stopping = false;
        rests(parent, stamp(entry["timestamp"]), end);
      }
    } catch {}
  } else if (line.includes('"subtype":"stop_hook_summary"')) {
    // a hook that blocked the stop wrote its feedback as a prompt before this summary, which took the answer back, and
    // one that gave the model context has the turn go on with it, unless a hook stopped it outright
    try {
      const entry = row(JSON.parse(line));
      if (entry?.["type"] === "system" && entry["isSidechain"] !== true) {
        const context = entry["hookAdditionalContext"];
        const stopped = entry["preventedContinuation"] === true;
        parent.hooked = true;
        if (!stopped && Array.isArray(context) && context.length > 0) parent.restAt = null;
        else if (parent.answered || (stopped && parent.stopping)) rests(parent, stamp(entry["timestamp"]), end);
        parent.answered = false;
        parent.stopping = false;
      }
    } catch {}
  } else if (line.includes('"subtype":"scheduled_task_fire"') && !line.includes('"isSidechain":true')) {
    // a /loop wakeup's fire begins the turn it resumes, before that turn writes its prompt: the rest before it is gone
    try {
      const entry = row(JSON.parse(line));
      if (entry?.["type"] === "system") {
        const written = stamp(entry["timestamp"]);
        if (entry["isSidechain"] !== true) { parent.loopAt = end; parent.loopTime = written; parent.answered = false; parent.stopping = false; }
        if (entry["taskKind"] === "loop") {
          parent.echo = null;
          parent.restAt = null;
          openTurn(parent, end, written);
        }
      }
    } catch {}
  } else if (user && line.includes('"isCompactSummary":true')) {
    // a compaction's summary is Claude Code's own: \`/compact\` is told by its command, an idle compaction runs no turn
  } else if (/"type":"(?:user|assistant|api-request)"/.test(line) && !line.includes('"isSidechain":true') && !line.includes('"type":"progress"')) {
    // a command's echo, and its line as typed before it (\`/compact\`): its output takes back what the
    // first of them began. Only the same command's: another's echo between them begins a turn of its own
    // Claude Code writes both with neither \`origin\` nor a permission mode: a prompt quoting them is the person's
    const echo = user && own && (COMMAND_ECHO_RE.test(line) || SLASH_RE.test(line));
    const command = echo ? commandOf(line) : null;
    parent.echo = !echo ? null : parent.echo !== null && parent.echo.command === command ? parent.echo
      : { command, restAt: parent.restAt, promptAt: parent.promptAt, turnOpen: parent.turnOpen, starts: parent.starts.map((start) => ({ ...start })) };
    parent.restAt = null;
    const written = stamp(line.match(/"timestamp":"([^"]+)"/)?.[1]);
    openTurn(parent, end, written);
    if (user && SELF_RESUMED_RE.test(line)) selfResumed(parent, line, end);
    // a request or a prompt after an answer with no summary between them: that turn ran no Stop hook. A hook's
    // feedback is a meta prompt written before its summary
    if (parent.answered && (line.includes('"type":"api-request"') || (user && !line.includes('"isMeta":true')))) parent.hooked = false;
    parent.answered = endsTurn(line);
    parent.stopping = parent.answered || (parent.stopping && user && line.includes('"isMeta":true') && !SELF_RESUMED_RE.test(line));
    if (parent.answered && !parent.hooked) rests(parent, written, end);
  } else if (line.includes('"queued_command"') && !line.includes('"isSidechain":true')) {
    try {
      const entry = row(JSON.parse(line));
      const attachment = row(entry?.["attachment"]);
      if (entry?.["type"] === "attachment" && attachment?.["type"] === "queued_command") {
        addStart(parent, { end, at: stamp(entry["timestamp"]), turn: false });
        parent.echo = null;
        parent.answered = false;
        parent.stopping = false;
        // a prompt taken into the turn after its answer: that turn goes on with it (claudeTurnEnd)
        if (attachment["commandMode"] === "prompt") parent.restAt = null;
      }
    } catch {}
  }
  const mentioned = line.includes("<task-notification>");
  const calling = line.includes('"name":"Agent"') || line.includes('"name":"Task"');
  const answering = parent.calls.size > 0 && line.includes('"tool_result"');
  const commanding = commandLine(line);
  // a tool's answer always names its call: a prompt is a user entry that does not
  const prompting = line.includes('"type":"user"') && !line.includes('"tool_use_id"');
  if (!mentioned && !calling && !answering && !commanding && !prompting) return;
  let entry: Row | null;
  try { entry = row(JSON.parse(line)); } catch { return; }
  if (entry === null) return;
  const at = stamp(entry["timestamp"]);
  if (prompting && !local && (prompted(entry) || echoed(entry, line))) {
    if (at !== null) parent.promptAt = at;
    // a prompt begins a turn also where no rest ended the one before (an interrupted turn writes none)
    addStart(parent, { end, at, turn: true });
    parent.turnOpen = true;
  }
  const notices = mentioned ? blocksIn(entry).flatMap((block) => taskNotification(block) ?? []) : [];
  if (at !== null) {
    for (const notice of notices) {
      const known = parent.notes.get(notice.taskId);
      if (notice.agent && (!known || at >= known.at)) parent.notes.set(notice.taskId, { at, status: notice.status });
    }
  }
  if (commanding || notices.length > 0) scanCommands(parent.commands, entry, at, notices);
  const content = row(entry["message"])?.["content"];
  for (const value of Array.isArray(content) ? content : []) {
    const block = row(value);
    if (block === null) continue;
    if (commanding) scanStop(parent, entry, block, at);
    if (calling && block["type"] === "tool_use" && (block["name"] === "Agent" || block["name"] === "Task") && typeof block["id"] === "string") parent.calls.add(block["id"]);
    else if (answering && block["type"] === "tool_result" && at !== null && typeof block["tool_use_id"] === "string" && parent.calls.has(block["tool_use_id"]) && !acknowledgement(entry, block)) {
      parent.results.set(block["tool_use_id"], { at, error: block["is_error"] === true });
    }
  }
  if (parent.calls.size > MAX_NAMES) parent.calls.clear();
  if (parent.stopCalls.size > MAX_NAMES) parent.stopCalls.clear();
  if (parent.results.size > MAX_NAMES) parent.results.clear();
}

function scanStop(parent: Parent, entry: Row, block: Row, at: number | null): void {
  if (block["type"] === "tool_use" && block["name"] === "TaskStop" && typeof block["id"] === "string") {
    const asked = text(row(block["input"])?.["task_id"]);
    if (asked !== null) remember(parent.stopCalls, block["id"], asked, MAX_NAMES);
    return;
  }
  if (block["type"] !== "tool_result" || typeof block["tool_use_id"] !== "string") return;
  const asked = parent.stopCalls.get(block["tool_use_id"]);
  if (asked === undefined) return;
  parent.stopCalls.delete(block["tool_use_id"]);
  if (at === null || block["is_error"] === true) return;
  const answered = row(entry["toolUseResult"])?.["task_id"];
  for (const id of new Set([asked, ...(typeof answered === "string" ? [answered] : [])])) remember(parent.stops, id, at, MAX_NAMES);
}

/** `title`: what it was called (description, else a teammate's name); a session resumed in a new file keeps neither toolUseId nor description */
interface Meta { title: string | null; name: string | null; agent: string | null; toolUseId: string | null }
const metas = new Map<string, { key: string; meta: Meta | null }>();

function readMeta(path: string, where: string, prefetched?: PlainStat | null): Meta | null {
  const stat = prefetched !== undefined ? prefetched : plain(where, MAX_META_BYTES);
  if (stat === null || stat.size > MAX_META_BYTES) return null;
  const key = `${stat.id}:${stat.mtimeMs}:${stat.size}`;
  const known = metas.get(path);
  if (known?.key === key) return known.meta;
  let meta: Meta | null = null;
  const opened = openPlain(where, stat.exact, MAX_META_BYTES);
  if (opened === null) return null;
  const fd = opened.fd;
  try {
    const record = row(JSON.parse(readAt(fd, 0, opened.size).toString("utf8")));
    if (record !== null) meta = { title: text(record["description"]) ?? text(record["name"]), name: text(record["name"]), agent: text(record["agentType"]), toolUseId: text(record["toolUseId"]) };
  } catch { return null; } finally { closeSync(fd); }
  remember(metas, path, { key, meta }, 4096);
  return meta;
}

interface Work {
  version: HistoryVersion;
  id: string;
  offset: number;
  skipping: boolean;
  behind: boolean;
  hungry: boolean;
  firstAt: number | null;
  lastAt: number | null;
  dispatchAt: number | null;
  model: string | null;
  turns: number;
  toolCalls: number;
  tokens: number | null;
  lastMessage: string | null;
  turnEndedAt: number | null;
  commands: Commands;
}
const works = new Map<string, Work>();

/** So many bytes of the subagents' files a poll reads. `over`: up to which size a file is not tried again in it, as nothing of it could be taken. */
interface Budget { left: number; over?: Map<Work, number> }

function scanWork(path: string, where: string, budget: Budget, prefetched?: PlainStat | null, readPart = readLines): Work | null {
  let stat = prefetched !== undefined ? prefetched : plain(where), work = works.get(path);
  // another poll looked later and read on: that is no new file
  if (stat && work && !sameHistory(work.version, stat) && sameHistory(stat, work.version)) stat = plain(where);
  if (stat === null) return null;
  if (!work || work.id !== stat.id || work.offset > stat.size || !sameHistory(work.version, stat)) {
    work = { version: stat, id: stat.id, offset: 0, skipping: false, behind: false, hungry: false, firstAt: null, lastAt: null, dispatchAt: null, model: null, turns: 0, toolCalls: 0, tokens: null, lastMessage: null, turnEndedAt: null, commands: noCommands() };
  }
  work.version = stat;
  remember(works, path, work, 4096);
  if (work.offset >= stat.size) { work.behind = false; work.hungry = false; return work; }
  if (stat.size <= (budget.over?.get(work) ?? -1)) return work;
  if (budget.left <= 0) { work.behind = true; work.hungry = true; return work; }
  const state = work;
  const limit = Math.min(budget.left, READ_BUDGET);
  const read = readPart(where, state.offset, stat, limit, (line) => {
    let entry: Row | null;
    try { entry = row(JSON.parse(line)); } catch { return; }
    if (entry === null) return;
    const at = stamp(entry["timestamp"]);
    if (at !== null) { state.firstAt ??= at; state.lastAt = at; }
    if (at !== null && isDispatch(entry)) state.dispatchAt = at;
    state.turnEndedAt = turnAfter(entry, at, state.turnEndedAt);
    const notices = line.includes("<task-notification>") ? blocksIn(entry).flatMap((block) => taskNotification(block) ?? []) : [];
    if (notices.length > 0 || commandLine(line)) scanCommands(state.commands, entry, at, notices);
    if (entry["type"] !== "assistant") return;
    const message = row(entry["message"]);
    // one request is written as one entry per content block, all with the same message id
    const id = text(message?.["id"]);
    if (id === null || id !== state.lastMessage) state.turns += 1;
    state.lastMessage = id;
    for (const block of Array.isArray(message?.["content"]) ? message["content"] : []) if (row(block)?.["type"] === "tool_use") state.toolCalls += 1;
    const model = text(message?.["model"]);
    if (model !== null && !model.startsWith("<")) state.model = model;
    const usage = row(message?.["usage"]);
    if (usage !== null) {
      const parts = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"].map((name) => typeof usage[name] === "number" ? usage[name] : 0);
      state.tokens = parts.reduce((sum, part) => sum + part, 0);
    }
  }, state.skipping);
  budget.left -= read.offset - state.offset;
  state.hungry = read.offset === state.offset && read.more && limit < READ_BUDGET;
  if (read.offset === state.offset) budget.over?.set(state, state.hungry ? Infinity : stat.size);
  state.offset = read.offset;
  state.skipping = read.skipping;
  state.behind = read.more;
  return state;
}

function isDispatch(entry: Row): boolean {
  if (entry["type"] !== "user" || entry["isMeta"] === true || entry["isCompactSummary"] === true) return false;
  if (blocksIn(entry).some((block) => block.trimStart().startsWith("<task-notification>"))) return false;
  const content = row(entry["message"])?.["content"];
  return typeof content === "string" ? content.trim().length > 0
    : Array.isArray(content) && content.some((block) => row(block)?.["type"] === "text")
      && !content.some((block) => row(block)?.["type"] === "tool_result");
}

/** a teammate that approves its lead's shutdown request exits right after this answer, with no end_turn after the request */
function approvedShutdown(entry: Row): boolean {
  const result = row(entry["toolUseResult"]);
  const requestId = result?.["request_id"];
  const message = result?.["message"];
  return result?.["success"] === true && typeof requestId === "string" && requestId.startsWith("shutdown-") && typeof message === "string" && message.startsWith("Shutdown approved");
}

function turnAfter(entry: Row, at: number | null, turnEndedAt: number | null): number | null {
  if (entry["type"] === "user" && approvedShutdown(entry)) return at;
  if (entry["type"] === "user") return null;
  if (entry["type"] !== "assistant") return turnEndedAt;
  return row(row(entry["message"]))?.["stop_reason"] === "end_turn" ? at : null;
}

interface Tail { known: boolean; firstAt: number | null; lastAt: number | null; dispatchAt: number | null; turnEndedAt: number | null }
const tails = new Map<string, { id: string; key: string; tail: Tail }>();

function keptTail(path: string, stat: { size: number; mtimeMs: number; id: string }): boolean {
  const kept = tails.get(path);
  return kept?.id === stat.id && kept.key === `${stat.size}:${stat.mtimeMs}`;
}

function readTail(path: string, where: string, stat: { size: number; mtimeMs: number; id: string; exact: string }): Tail {
  const key = `${stat.size}:${stat.mtimeMs}`;
  const kept = tails.get(path);
  if (keptTail(path, stat)) return kept!.tail;
  const tail: Tail = { known: false, firstAt: kept?.id === stat.id ? kept.tail.firstAt : null, lastAt: null, dispatchAt: null, turnEndedAt: null };
  if (stat.size === 0) { tail.known = true; return tail; }
  const from = Math.max(0, stat.size - TAIL_BYTES);
  const chunk = readBytes(where, stat.exact, from, stat.size - from);
  if (chunk === null) return tail;
  const end = chunk.lastIndexOf(0x0a) + 1;
  const start = from === 0 ? 0 : chunk.indexOf(0x0a) + 1;
  let decisive = false;
  if (end > start) {
    for (const line of chunk.subarray(start, end).toString("utf8").split("\n")) {
      let entry: Row | null;
      try { entry = row(JSON.parse(line)); } catch { continue; }
      if (entry === null) continue;
      const at = stamp(entry["timestamp"]);
      if (at !== null) { if (from === 0) tail.firstAt ??= at; tail.lastAt = at; }
      if (at !== null && isDispatch(entry)) tail.dispatchAt = at;
      if (entry["type"] === "user" || entry["type"] === "assistant") decisive = true;
      tail.turnEndedAt = turnAfter(entry, at, tail.turnEndedAt);
    }
  }
  tail.known = (from === 0 && end > 0) || decisive;
  if (tail.firstAt === null && from > 0) {
    const head = readBytes(where, stat.exact, 0, TAIL_BYTES);
    const newline = head?.indexOf(0x0a) ?? -1;
    if (head !== null && newline !== -1) { try { tail.firstAt = stamp(row(JSON.parse(head.subarray(0, newline).toString("utf8")))?.["timestamp"]); } catch {} }
  }
  remember(tails, path, { id: stat.id, key, tail }, 4096);
  return tail;
}

const subagentsDir = (parentPath: string): string => join(parentPath.replace(/\.jsonl$/, ""), "subagents");

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * The folder's listing, read again only when the folder changed. A folder's time is coarse: one
 * that changed within a second of the read may have changed again with the same time, so only a
 * listing read after the folder had been quiet for a second is kept.
 */
const listings = new Map<string, { sig: string; readAt: number; ids: string[]; chain: Folder["chain"] }>();
function agentIds(parentPath: string, folder: Folder | null): string[] {
  const dir = subagentsDir(parentPath);
  const { sig, latestMs } = folderVersion(dir);
  // the session's own folder only, as the detail read opens it: a link on the way, or one swapped in, lists nothing
  if (sig === "-" || folder === null) { listings.delete(dir); return []; }
  const known = listings.get(dir);
  // and only while each folder on the way is still the one listed: a session folder moved and replaced with a link to it
  // leaves the subagents folder as it was, and lists nothing as the detail read opens nothing
  if (known?.sig === sig && known.readAt - latestMs >= 1000 && known.chain.every((step) => folderId(step.path) === step.id)) return known.ids;
  const ids: string[] = [];
  let listing: Dir | undefined;
  try {
    listing = opendirSync(folder.fd === null ? folder.path : `${FD_DIR}/${folder.fd}`);
    for (let read = 0; read < MAX_NAMES; read += 1) {
      const entry = listing.readSync();
      if (entry === null) break;
      const id = /^agent-(.+)\.meta\.json$/.exec(entry.name)?.[1];
      if (id !== undefined && AGENT_ID.test(id)) ids.push(id);
    }
    // a folder on the way swapped while it was listed: what was listed may be another folder's
    if (!intact(folder)) return [];
  } catch { return []; } finally { listing?.closeSync(); }
  remember(listings, dir, { sig, readAt: Date.now(), ids, chain: folder.chain }, 256);
  return ids;
}

/** Off-event-loop equivalent of `agentIds`, using `fs.promises.opendir` and async folder-chain checks (#5891). */
async function agentIdsAsync(parentPath: string, folder: Folder | null): Promise<string[]> {
  const dir = subagentsDir(parentPath);
  const { sig, latestMs } = await folderVersionAsync(dir);
  if (sig === "-" || folder === null) { listings.delete(dir); return []; }
  const known = listings.get(dir);
  if (known?.sig === sig && known.readAt - latestMs >= 1000) {
    const chainOk = (await Promise.all(known.chain.map(async (step) => await folderIdAsync(step.path) === step.id))).every(Boolean);
    if (chainOk) return known.ids;
  }
  const ids: string[] = [];
  let listing: Dir | undefined;
  try {
    listing = await opendir(folder.fd === null ? folder.path : `${FD_DIR}/${folder.fd}`);
    for (let read = 0; read < MAX_NAMES; read += 1) {
      const entry = await listing.read();
      if (entry === null) break;
      const id = /^agent-(.+)\.meta\.json$/.exec(entry.name)?.[1];
      if (id !== undefined && AGENT_ID.test(id)) ids.push(id);
    }
    if (!await intactAsync(folder)) return [];
  } catch { return []; } finally {
    try { await listing?.close(); } catch {}
  }
  remember(listings, dir, { sig, readAt: Date.now(), ids, chain: folder.chain }, 256);
  return ids;
}

const staleAgents = new Map<string, { at: number; ids: Set<string>; gen: number }>();
let staleScanSeq = 0;
let staleEpoch = 0;
const staleFresh = (known: { at: number } | undefined, now: number): boolean => known !== undefined && now >= known.at && now - known.at < STALE_RECHECK_MS;

function formatSignature(dir: string, folder: { sig: string; latestMs: number }, watch: readonly string[], watched: readonly (PlainStat | null)[], now: number): { sig: string; latestMs: number } {
  const stale = staleAgents.get(dir);
  const old = stale === undefined ? "-" : stale.ids.size === 0 ? "0" : staleFresh(stale, now) ? `${stale.at}` : "due";
  return {
    sig: `${folder.sig}:${old}:${watch.join(",")}:${watched.map((stat, index) => stat ? `${stat.id}:${stat.size}:${stat.mtimeMs}:${index > 0 && now - stat.mtimeMs > RECENT_MS}` : "-").join(",")}`,
    latestMs: Math.max(folder.latestMs, ...watched.map((stat) => stat?.mtimeMs ?? 0)),
  };
}

export function subagentsSignature(parentPath: string, watch: readonly string[] = [], now = Date.now()): { sig: string; latestMs: number } {
  const dir = subagentsDir(parentPath);
  const folder = folderVersion(dir);
  // A file may grow in the same coarse mtime tick, or be replaced with one of the same size.
  const watched = [plain(parentPath), ...watch.map((id) => plain(join(dir, `agent-${id}.jsonl`)))];
  return formatSignature(dir, folder, watch, watched, now);
}

/** Off-event-loop equivalent of `subagentsSignature` over the full watched set (#5891). */
export async function subagentsSignatureAsync(parentPath: string, watch: readonly string[] = [], now = Date.now()): Promise<{ sig: string; latestMs: number }> {
  const dir = subagentsDir(parentPath);
  const [folder, parentStat, agentStats] = await Promise.all([
    folderVersionAsync(dir),
    plainAsync(parentPath),
    mapLimit(watch, STAT_CONCURRENCY, (id) => plainAsync(join(dir, `agent-${id}.jsonl`))),
  ]);
  return formatSignature(dir, folder, watch, [parentStat, ...agentStats], now);
}

/** The subagents named, by agent id, as their meta files say. An id that is not a plain word is none. */
export function subagentDetails(parentPath: string, ids: Iterable<string>): Map<string, SubagentDetail> {
  const found = new Map<string, SubagentDetail>();
  const wanted = [...new Set(ids)].filter((id) => AGENT_ID.test(id));
  if (wanted.length === 0) return found;
  // opened as the detail read opens them: another session's folder, linked or swapped in, titles nothing
  const folder = sessionFolder(parentPath);
  if (typeof folder === "string") return found;
  try {
    for (const id of wanted) {
      const meta = openIn(folder, `agent-${id}.meta.json`, MAX_META_BYTES);
      if (typeof meta === "string") continue;
      let record: Row | null;
      try { record = stillThere(meta) ? row(JSON.parse(readAt(meta.fd, 0, meta.size).toString("utf8"))) : null; } catch { record = null; } finally { closeSync(meta.fd); }
      if (record !== null) found.set(id, { title: text(record["description"]) ?? text(record["name"]), agent: text(record["agentType"]) });
    }
    return intact(folder) ? found : new Map();
  } finally { if (folder.fd !== null) closeSync(folder.fd); }
}

/**
 * Whether the session's transcripts started `id` as a background command (a `Bash` call's
 * `backgroundTaskId`): the parent's, and those of its agents the scanner has read. A command has
 * no transcript of its own, whatever files bear its id.
 */
export function backgroundCommand(parentPath: string, id: string): boolean {
  if (scanParent(parentPath)?.commands.launches.has(id)) return true;
  const dir = `${subagentsDir(parentPath)}${sep}`;
  for (const [path, work] of works) if (path.startsWith(dir) && work.commands.launches.has(id)) return true;
  return false;
}

const time = (value: string | null): number => value === null ? 0 : Date.parse(value) || 0;

const previous = new Map<string, Map<string, OmoTask>>();

export type ClaudeSubagentStateResult = {
  tasks: OmoTask[];
  historyNeeded: boolean;
  historyPending: boolean;
  settled: boolean;
  behind: boolean;
  watch: string[];
  running: number;
  turnRunning: number;
  promptAt: number | null;
  resting: boolean;
};

interface Looked { id: string; mtimeMs: number; stat: PlainStat; path: string; where: string }
interface PrefetchedFiles {
  folder: Folder | null;
  files: Looked[];
  metaStats: Map<string, PlainStat | null>;
}

export function claudeSubagentState(parentPath: string, live: boolean, now = Date.now(), since: number | null = null, history?: HistoryEvidence | null): ClaudeSubagentStateResult {
  using held = heldFolder(parentPath);
  return claudeSubagentStateCore(parentPath, live, now, since, history, held.folder, { left: READ_BUDGET });
}

/** What a poll that nobody waits for any more finds. */
const GIVEN_UP: ClaudeSubagentStateResult = { tasks: [], historyNeeded: false, historyPending: false, settled: false, behind: false, watch: [], running: 0, turnRunning: 0, promptAt: null, resting: false };

/** Reads the end of the session's transcript in pieces, all but the last one. */
async function readParent(path: string, wanted: () => boolean): Promise<void> {
  // one written anew all the time has an end too
  for (let from = -1, pieces = 4 * PARENT_WINDOW / PIECE; pieces > 0 && wanted(); pieces--) {
    const stat = plain(path), parent = parents.get(path);
    if (stat === null) return;
    // of one that was written anew all is new
    const offset = parent?.id === stat.id && sameHistory(parent.version, stat) ? parent.offset : null;
    if (stat.size - (offset ?? 0) <= PIECE || offset === from) return;
    from = offset ?? -1;
    await piece(() => wanted() && scanParent(path, true));
  }
}

/** The same of the subagents' files, in the order and as far as the state would read them at once. Says whether it read any. */
async function readWorks(files: readonly Looked[], budget: Required<Budget>, wanted: () => boolean): Promise<boolean> {
  const unread = ({ path, stat }: Looked): number => {
    const work = works.get(path);
    // longer by now than this look saw: read on by another poll
    const later = work !== undefined && work.version.size > stat.size && work.version.mtimeMs >= stat.mtimeMs;
    if (work?.id !== stat.id || !(later || sameHistory(work.version, stat))) return stat.size;
    return stat.size <= (budget.over.get(work) ?? -1) ? 0 : Math.max(0, stat.size - work.offset);
  };
  const had = budget.left, passed = new Set<Looked>();
  while (wanted() && budget.left > 0) {
    const left = files.filter((file) => !passed.has(file) && unread(file) > 0), [next] = left;
    if (!next || left.reduce((sum, file) => sum + unread(file), 0) <= PIECE) break;
    await piece(() => {
      const from = budget.left;
      if (wanted()) scanWork(next.path, next.where, budget, next.stat, readPiece);
      if (budget.left === from) passed.add(next);
    });
  }
  return budget.left < had;
}

/** The same of the ends of those files, two at a time, each once. */
async function readTails(files: readonly Looked[], had: Set<string>, wanted: () => boolean): Promise<boolean> {
  const left = files.filter(({ path, stat }) => stat.size > 0 && !had.has(path) && !keptTail(path, stat));
  let read = false;
  // the beginning is read too, until it is known
  const most = ({ path, stat }: Looked): number => { const kept = tails.get(path); return Math.min(stat.size, (kept?.id === stat.id && kept.tail.firstAt !== null ? 1 : 2) * TAIL_BYTES); };
  if (left.reduce((sum, file) => sum + most(file), 0) <= PIECE) return read;
  for (let at = 0; at < left.length && wanted(); at += 2) {
    await piece(() => { for (const { path, where, stat } of left.slice(at, at + 2)) { had.add(path); readTail(path, where, stat); } });
    read = true;
  }
  return read;
}

/**
 * Off-event-loop directory discovery and stat prefetch followed by the exact same state machine as `claudeSubagentState` (#5891).
 * What that reads is read before it, in pieces, as long as the state is `wanted`.
 */
export async function claudeSubagentStateAsync(parentPath: string, live: boolean, now = Date.now(), since: number | null = null, history?: HistoryEvidence | null, wanted: () => boolean = () => true): Promise<ClaudeSubagentStateResult> {
  const dir = subagentsDir(parentPath);
  const scanGen = ++staleScanSeq;
  const epoch = staleEpoch;
  await readParent(parentPath, wanted);
  // after that, which takes its time: the first agent may only have begun meanwhile
  using held = heldFolder(parentPath);
  const folder = held.folder;
  const inFolder = (name: string): string => folder === null ? join(dir, name) : folder.fd === null ? join(folder.path, name) : `${FD_DIR}/${folder.fd}/${name}`;
  let hungry: Set<string> | undefined;
  const look = async (): Promise<Looked[]> => {
    const listed = await agentIdsAsync(parentPath, folder);
    const known = staleAgents.get(dir);
    const skip = staleFresh(known, now) ? known!.ids : null;
    const stale = new Set<string>();
    const candidates: string[] = [];
    for (const id of listed) {
      if (skip?.has(id)) stale.add(id);
      else candidates.push(id);
    }
    const looked = await mapLimit(candidates, STAT_CONCURRENCY, async (id) => ({ id, stat: await plainAsync(inFolder(`agent-${id}.jsonl`)) }));
    const recent: Looked[] = [];
    for (const { id, stat } of looked) {
      if (stat !== null && now - stat.mtimeMs > RECENT_MS) stale.add(id);
      else if (stat !== null) recent.push({ id, mtimeMs: stat.mtimeMs, stat, path: join(dir, `agent-${id}.jsonl`), where: inFolder(`agent-${id}.jsonl`) });
    }
    const latestStale = staleAgents.get(dir);
    if (epoch === staleEpoch && (latestStale === undefined || scanGen >= latestStale.gen)) {
      remember(staleAgents, dir, { at: skip !== null ? known!.at : now, ids: stale, gen: scanGen }, 256);
    }
    // as they were before this poll read any
    const first = hungry ??= new Set(recent.filter(({ path }) => works.get(path)?.hungry).map(({ id }) => id));
    return recent.sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)) || b.mtimeMs - a.mtimeMs).slice(0, MAX_AGENTS);
  };
  const budget = { left: READ_BUDGET, over: new Map<Work, number>() }, ends = new Set<string>();
  let files = await look();
  // the state is to be of now, and not of when the reading began
  while (await readWorks(files, budget, wanted) || await readTails(files, ends, wanted)) files = await look();
  if (!wanted()) return GIVEN_UP;
  const metaLooked = await mapLimit(files, STAT_CONCURRENCY, async ({ id }) => [id, await plainAsync(inFolder(`agent-${id}.meta.json`), MAX_META_BYTES)] as const);
  const metaStats = new Map<string, PlainStat | null>(metaLooked);
  return claudeSubagentStateCore(parentPath, live, now, since, history, folder, budget, { folder, files, metaStats });
}

function claudeSubagentStateCore(parentPath: string, live: boolean, now: number, since: number | null, history: HistoryEvidence | null | undefined, folder: Folder | null, budget: Budget, prefetched?: PrefetchedFiles): ClaudeSubagentStateResult {
  const dir = subagentsDir(parentPath);
  const inFolder = (name: string): string => folder === null ? join(dir, name) : folder.fd === null ? join(folder.path, name) : `${FD_DIR}/${folder.fd}/${name}`;
  let files: Array<{ id: string; mtimeMs: number; stat: PlainStat }>;
  if (prefetched !== undefined) {
    files = prefetched.files;
  } else {
    const known = staleAgents.get(dir);
    const skip = staleFresh(known, now) ? known!.ids : null;
    const stale = new Set<string>();
    files = agentIds(parentPath, folder).flatMap((id) => {
      if (skip?.has(id)) { stale.add(id); return []; }
      const stat = plain(inFolder(`agent-${id}.jsonl`));
      if (stat !== null && now - stat.mtimeMs > RECENT_MS) stale.add(id);
      return stat !== null && now - stat.mtimeMs <= RECENT_MS ? [{ id, mtimeMs: stat.mtimeMs, stat }] : [];
    }).sort((a, b) => Number(works.get(join(dir, `agent-${b.id}.jsonl`))?.hungry ?? false) - Number(works.get(join(dir, `agent-${a.id}.jsonl`))?.hungry ?? false) || b.mtimeMs - a.mtimeMs).slice(0, MAX_AGENTS);
    remember(staleAgents, dir, { at: skip !== null ? known!.at : now, ids: stale, gen: ++staleScanSeq }, 256);
  }
  const parent = scanParent(parentPath);
  if (parent === null && files.length === 0) return { tasks: [], historyNeeded: false, historyPending: false, settled: true, behind: false, watch: [], running: 0, turnRunning: 0, promptAt: null, resting: false };
  let behind = false;
  const running: OmoTask[] = [];
  const ended: OmoTask[] = [];
  const promptAt = parent?.promptAt ?? null;
  let turnRunning = 0;
  const all = new Map<string, OmoTask>();
  const sources: Commands[] = parent === null ? [] : [parent.commands];
  const halts = new Map<Commands, number>();
  let settled = parent !== null && !parent.behind;
  for (const { id, stat } of files) {
    const meta = readMeta(join(dir, `agent-${id}.meta.json`), inFolder(`agent-${id}.meta.json`), prefetched ? prefetched.metaStats.get(id) ?? null : undefined);
    const work = scanWork(join(dir, `agent-${id}.jsonl`), inFolder(`agent-${id}.jsonl`), budget, stat);
    if (work?.behind) behind = true;
    if (work !== null) sources.push(work.commands);
    if (meta === null || work === null) { settled = false; continue; }
    if (work.behind) settled = false;
    const tail = readTail(join(dir, `agent-${id}.jsonl`), inFolder(`agent-${id}.jsonl`), stat);
    const view = tail.known ? tail : work.behind ? null : work;
    if (view === null) { settled = false; continue; }
    const counted = !work.behind;
    const firstAt = tail.firstAt ?? work.firstAt;
    let status: OmoTask["status"] | null = null;
    let endedAt: number | null = null;
    const note = parent?.notes.get(id);
    const answer = meta.toolUseId !== null ? parent?.results.get(meta.toolUseId) : undefined;
    const told = note && (!answer || note.at >= answer.at) ? { at: note.at, status: note.status, turn: false } : answer ? { at: answer.at, status: answer.error ? "failed" as const : "completed" as const, turn: false } : null;
    // its own file can say it stopped (a teammate gets no notification, and a notice may not be written yet)
    const stopped = view.turnEndedAt !== null ? { at: view.turnEndedAt, status: "completed" as const, turn: true } : null;
    const stopsAt = [parent?.stops.get(id), meta.name !== null ? parent?.stops.get(meta.name) : undefined].filter((at) => at !== undefined);
    const stopAt = stopsAt.length > 0 ? Math.max(...stopsAt) : undefined;
    const halted = stopAt !== undefined && firstAt !== null && firstAt <= stopAt && !work.behind && Math.max(tail.dispatchAt ?? 0, work.dispatchAt ?? 0) <= stopAt
      ? { at: stopAt, status: "cancelled" as const, turn: true } : null;
    const end = ([told, stopped, halted] as ({ at: number; status: OmoTask["status"]; turn: boolean } | null)[])
      .reduce((newest, next) => next !== null && (newest === null || next.at >= newest.at) ? next : newest, null);
    if (end === halted && halted !== null) halts.set(work.commands, halted.at);
    if (end && (end.turn || view.lastAt === null || view.lastAt <= end.at)) { status = end.status; endedAt = end.at; }
    else if (parent === null) continue;
    else if (parent.behind) {
      const old = previous.get(parentPath)?.get(id);
      if (!old) continue;
      status = old.status === "lost" ? "running" : old.status;
      endedAt = status === "running" ? null : time(old.ended_at) || null;
    }
    else if (parent.windowed && parent.firstAt !== null && (view.lastAt ?? 0) < parent.firstAt) continue;
    else status = "running";
    const orphan = status === "running" && since !== null && view.lastAt !== null && view.lastAt < since - START_SLACK_MS;
    const lost = status === "running" && (!live || orphan);
    const task: OmoTask = {
      id,
      title: meta.title ?? meta.agent ?? id,
      category: meta.agent,
      model: counted ? work.model : null,
      status: lost ? "lost" : status,
      started_at: iso(firstAt),
      ended_at: iso(status === "running" ? (lost ? view.lastAt : null) : endedAt),
      turns: counted ? work.turns : null,
      tool_calls: counted ? work.toolCalls : null,
      tokens: counted ? work.tokens : null,
      detail_kind: "claude-subagent",
    };
    keep(task, Math.max(tail.dispatchAt ?? 0, work.dispatchAt ?? 0, firstAt ?? 0));
  }
  // a folder on the way swapped while its files were read: what was read, and kept, may be another folder's, and an
  // agent found old there may be a recent one here
  if (folder !== null && !intact(folder)) {
    listings.delete(dir);
    staleAgents.delete(dir);
    for (const kept of [works, metas, tails]) for (const path of kept.keys()) if (path.startsWith(`${dir}${sep}`)) kept.delete(path);
    return { tasks: [], historyNeeded: false, historyPending: false, settled: false, behind: false, watch: [], running: 0, turnRunning: 0, promptAt: null, resting: false };
  }
  const ends = new Map<string, CommandTold[]>();
  const tell = (id: string, end: CommandTold) => { const told = ends.get(id); if (told) told.push(end); else ends.set(id, [end]); };
  for (const source of sources) for (const [id, told] of source.ends) for (const end of told) tell(id, { ...end, source });
  const endOf = (id: string, launch: { at: number; call: string | null; seq: number }, source: Commands) => {
    let first: CommandTold | undefined;
    for (const end of ends.get(id) ?? []) {
      const named = end.call !== null && launch.call !== null;
      const after = end.source === source && end.seq !== undefined && end.seq > launch.seq;
      if (end.at < launch.at || (named && end.call !== launch.call) || (end.at === launch.at && !named && !after)) continue;
      if (first === undefined || end.at < first.at) first = end;
    }
    return first;
  };
  const unresolved = () => sources.some((source) => [...source.launches].some(([id, launch]) => endOf(id, launch, source) === undefined && !(launch.at <= (halts.get(source) ?? -Infinity))));
  const historyNeeded = parent !== null && parent.windowed && unresolved();
  // Reused command IDs need only the endings from their earliest outstanding launch.
  const wanted = new Map<string, number>();
  for (const source of sources) for (const [id, launch] of source.launches) {
    if (endOf(id, launch, source) === undefined) wanted.set(id, Math.min(launch.at, wanted.get(id) ?? Infinity));
  }
  const evidence = historyNeeded ? history === undefined ? commandHistory(parentPath, parent!.historyLimit, true, wanted) : history : null;
  const current = evidence !== null && parent !== null && evidence.version.size === parent.version.size && evidence.version.mtimeMs === parent.version.mtimeMs;
  const told = evidence === null || parent === null || !sameHistory(evidence.version, parent.version) ? null
    : current ? evidence.ends : vouchedEnds(parentPath, parent.version.id, evidence.ends.filter((end) => wanted.has(end.id)));
  const validEvidence = told !== null;
  if (told !== null) for (const end of told) tell(end.id, end);
  const historyPending = historyNeeded && unresolved() && !(validEvidence && evidence!.complete && evidence!.through >= parent!.historyLimit);
  if (historyPending) settled = false;
  for (const source of sources) {
    for (const [id, launch] of source.launches) {
      if (all.has(id)) continue;
      const halt = halts.get(source);
      const end = endOf(id, launch, source) ?? (halt !== undefined && launch.at <= halt ? { at: halt, status: "cancelled" as const } : undefined);
      const lost = !live || (since !== null && launch.at < since - START_SLACK_MS);
      keep({ id, title: launch.title, category: "shell", model: null, status: end?.status ?? (lost ? "lost" : "running"), started_at: iso(launch.at), ended_at: iso(end?.at ?? null), turns: null, tool_calls: null, tokens: null, detail_kind: null });
    }
  }
  remember(previous, parentPath, all, 256);
  running.sort((a, b) => time(a.started_at) - time(b.started_at));
  const last = (task: OmoTask): number => time(task.ended_at) || time(task.started_at);
  ended.sort((a, b) => last(b) - last(a));
  const resting = parent !== null && !parent.behind && parent.whole && parent.restAt !== null;
  return { tasks: [...running, ...ended.slice(0, RECENT_LIMIT)], historyNeeded, historyPending, settled, behind: behind && budget.left < READ_BUDGET, watch: files.map(({ id }) => id), running: running.length, turnRunning, promptAt, resting };

  function keep(task: OmoTask, dispatched = time(task.started_at)): void {
    all.set(task.id, task);
    if (task.status === "running") {
      running.push(task);
      if (promptAt === null || dispatched >= promptAt) turnRunning += 1;
    }
    else {
      const at = time(task.ended_at) || time(task.started_at);
      if (at !== 0 && now - at <= RECENT_MS) ended.push(task);
    }
  }
}

export function wholeClaudeSubagents(parentPath: string, live: boolean, now = Date.now(), since: number | null = null, until = Infinity, clock: () => number = Date.now, history?: HistoryEvidence | null): OmoTask[] {
  for (;;) {
    const from = parents.get(parentPath)?.offset;
    const state = claudeSubagentState(parentPath, live, now, since, history);
    const parent = parents.get(parentPath);
    const parentBehind = parent !== undefined && parent.behind && parent.offset !== from;
    if (!(state.behind || parentBehind) || clock() >= until) return state.tasks;
  }
}

export function forgetSubagents(): void {
  resetCommandHistory();
  parents.clear();
  metas.clear();
  works.clear();
  tails.clear();
  listings.clear();
  staleEpoch += 1;
  staleAgents.clear();
  previous.clear();
}

export async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work.catch(() => undefined), new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  } finally { clearTimeout(timer); }
}
