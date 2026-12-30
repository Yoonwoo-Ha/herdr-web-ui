import type { OmoTask } from "../../../packages/protocol/protocol.ts";
import { readAgyTask, type AgyTaskState } from "../agents/agy/agy-task-ledger.ts";
import type { Swarm } from "../../../packages/agents/agy/swarm.ts";
import type { TaskAgent } from "../../../packages/protocol/task-agents.ts";
import { grokSnapshot, type RecordedTaskState } from "../agents/common/recorded-task-ledger.ts";

export const START_SLACK_MS = 60_000;
const DUE_GRACE_MS = 120_000;
const RECENT_MS = 24 * 3_600_000;
const RECENT_LIMIT = 10;

type GrokReminder =
  | { kind: "prefix"; index: number | null; prefix: string; at: number }
  | { kind: "notice"; index: number | null; tail: string };
export interface SessionTasks extends AgyTaskState, Omit<RecordedTaskState, "tasks"> {
  tasks: RecordedTaskState["tasks"];
  promptAt: number | null;
  grokReminder?: GrokReminder;
}
export interface TaskCount { running: number; turnRunning: number; promptAt: number | null; capped: boolean }

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Row : null;
const GROK_REMINDER = "<system-reminder>";
const GROK_REMINDER_END = "</system-reminder>";
const GROK_ANSWER = new Set<unknown>(["agent_message_chunk", "agent_thought_chunk", "tool_call", "turn_completed"]);

function grokNoticeChunk(state: SessionTasks, index: number | null, text: string, tail = ""): void {
  // Indexed chunks stay in the same prompt; older logs need the closing tag as their boundary.
  if (index !== null) {
    state.grokReminder = { kind: "notice", index, tail: "" };
    return;
  }
  const keep = GROK_REMINDER_END.length - 1;
  if (text.includes(GROK_REMINDER_END) || (tail + text.slice(0, keep)).includes(GROK_REMINDER_END)) delete state.grokReminder;
  else state.grokReminder = { kind: "notice", index, tail: (tail + text.slice(-keep)).slice(-keep) };
}

export function readTaskLine(agent: Exclude<TaskAgent, "pi">, state: SessionTasks, line: string): void {
  if (agent === "agy" ? !state.agyDispatch?.size && !/USER_INPUT|SYSTEM_MESSAGE|\/task-\d|"invoke_subagent"|"send_message"/.test(line)
    : !/"(?:background_tasks|user_message_chunk|rewind_marker)"/.test(line)
      && (!state.grokReminder || !/"(?:agent_message_chunk|agent_thought_chunk|tool_call|turn_completed)"/.test(line))) return;
  let entry: Row | null;
  try { entry = row(JSON.parse(line)); } catch { return; }
  if (entry === null) return;
  if (agent === "agy") {
    const at = Date.parse(String(entry["created_at"]));
    if (!Number.isFinite(at)) return;
    if (entry["type"] === "USER_INPUT") state.promptAt = at;
    readAgyTask(state, entry);
    return;
  }
  const update = row(row(entry["params"])?.["update"]);
  if (update?.["sessionUpdate"] === "background_tasks" && Array.isArray(update["tasks"])) {
    grokSnapshot(state, update["tasks"]);
  } else if (update?.["sessionUpdate"] === "rewind_marker") {
    delete state.grokReminder; // The next prompt can reuse the old index.
  } else if (GROK_ANSWER.has(update?.["sessionUpdate"])) {
    if (state.grokReminder?.kind === "prefix") state.promptAt = state.grokReminder.at;
    delete state.grokReminder;
  } else if (update?.["sessionUpdate"] === "user_message_chunk") {
    const text = row(update["content"])?.["text"];
    if (typeof text !== "string" || typeof entry["timestamp"] !== "number") return;
    const rawIndex = row(update["_meta"])?.["promptIndex"];
    const index = typeof rawIndex === "number" && Number.isSafeInteger(rawIndex) && rawIndex >= 0 ? rawIndex : null;
    const at = entry["timestamp"] * 1000;
    const previous = state.grokReminder;
    if (previous?.kind === "notice" && previous.index === index) {
      if (index === null) grokNoticeChunk(state, index, text, previous.tail);
      return;
    }
    if (previous?.kind === "prefix" && previous.index !== index) state.promptAt = previous.at;
    const prefix = previous?.kind === "prefix" && previous.index === index ? previous.prefix : "";
    const part = prefix === "" ? text.trimStart() : text;
    const remaining = GROK_REMINDER.length - prefix.length;
    const head = prefix + part.slice(0, remaining);
    if (head === GROK_REMINDER) {
      const body = part.slice(remaining);
      // A legacy one-record notice can have no closing tag. Only keep following unindexed
      // records as body when the split opener or the opener on its own shows more is coming.
      if (index === null && prefix === "" && body !== "") delete state.grokReminder;
      else grokNoticeChunk(state, index, body);
      return;
    }
    if (GROK_REMINDER.startsWith(head)) {
      // Keep at most the undecided opening tag, never the notice body.
      state.grokReminder = { kind: "prefix", index, prefix: head, at };
      return;
    }
    delete state.grokReminder;
    state.promptAt = at;
  }
}

/** A swarm's worker at work wakes the coordinator with a post, whichever turn it was added in: the turn holds for each. */
const workerRuns = (state: SessionTasks, { state: stands, at }: Swarm["workers"][number], started: number | null, slack: number): boolean =>
  stands === "runs" && (started === null || at >= started - slack) && at > (state.agyStopped ?? 0);
const WORKER_STATUS = { runs: "lost", done: "completed", failed: "failed", cancelled: "cancelled" } as const;
const isoOf = (at: number | null): string | null => at === null ? null : new Date(at).toISOString();

export function agyTasks(state: SessionTasks, started: number | null, now: number, slack = START_SLACK_MS): OmoTask[] {
  const running: OmoTask[] = [];
  const ended: Array<{ at: number; task: OmoTask }> = [];
  for (const rec of state.agyHistory?.values() ?? []) {
    let status = rec.status;
    let endedAt = rec.endedAt;
    if (status === "running") {
      if (started !== null && rec.startedAt < started - slack) status = "lost";
      else if (rec.due !== null && now >= rec.due + DUE_GRACE_MS) { status = "completed"; endedAt = rec.due; }
    }
    const task: OmoTask = {
      id: rec.id,
      title: rec.title,
      category: rec.category,
      model: rec.model,
      status,
      started_at: new Date(rec.startedAt).toISOString(),
      ended_at: endedAt === null ? null : new Date(endedAt).toISOString(),
      turns: null,
      tool_calls: null,
      tokens: null,
      detail_kind: null,
    };
    if (status === "running") running.push(task);
    else {
      const at = endedAt ?? rec.startedAt;
      if (now - at <= RECENT_MS) ended.push({ at, task });
    }
  }
  for (const worker of state.agySwarm?.workers ?? []) {
    const { id, title, began, at } = worker, runs = workerRuns(state, worker, started, slack);
    const task: OmoTask = { id, title, category: "worker", model: worker.model ?? null, status: runs ? "running" : WORKER_STATUS[worker.state], started_at: isoOf(began),
      ended_at: isoOf(worker.ended), turns: null, tool_calls: null, tokens: null, detail_kind: null };
    if (runs) running.push(task); else if (now - at <= RECENT_MS) ended.push({ at, task });
  }
  running.sort((a, b) => Date.parse(b.started_at ?? "") - Date.parse(a.started_at ?? ""));
  ended.sort((a, b) => b.at - a.at);
  return [...running, ...ended.slice(0, RECENT_LIMIT).map((entry) => entry.task)];
}

export function taskCount(state: SessionTasks, started: number | null, now: number, slack = START_SLACK_MS): TaskCount {
  const live = [...state.tasks.values()].filter((task) => (started === null || task.at >= started - slack) && (task.due === null || now < task.due + DUE_GRACE_MS));
  const turn = live.filter((task) => state.promptAt === null || task.at >= state.promptAt);
  const workers = state.agySwarm?.workers.filter((worker) => workerRuns(state, worker, started, slack)).length ?? 0;
  // a timer surely resumes the turn when it is due, whatever runs beside it; commands alone are held to the limit
  return { running: live.length + workers, turnRunning: turn.length + workers, promptAt: state.promptAt, capped: !turn.some((task) => task.due !== null) };
}
