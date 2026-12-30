import type { OmoTask, OmoTaskResult } from "../../../../packages/protocol/protocol.ts";
import type { Swarm } from "../../../../packages/agents/agy/swarm.ts";

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Row : null;
const label = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : null;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CREATED = new RegExp(`^Created the following subagent:\\s*\\{[\\s\\S]*?"conversationId"\\s*:\\s*"(${UUID})"`, "i");
const SUBAGENT = new RegExp(`^Subagent (${UUID}) (has gone idle\\b|(?:was |has been )?(killed|terminated|cancelled|canceled|failed|errored)\\b)`, "i");
const SYSTEM_MESSAGE_PREAMBLE = /^The following is a <SYSTEM_MESSAGE> not actually sent by the user\. It is provided by the system as important information to pay attention to\.\s*(?=<SYSTEM_MESSAGE>)/;
// Agy (1.5.x) writes this once its restarted server takes the next turn: whatever the last one ran stopped with it.
const RESTARTED = "[Notice] All your subagents and background tasks have been stopped due to server restart.";
const UNIT_MS: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000 };
const TIMER_LIMIT_MS = 24 * 3_600_000;

interface TaskRecord {
  id: string;
  title: string;
  category: string;
  model: string | null;
  status: OmoTask["status"];
  startedAt: number;
  endedAt: number | null;
  due: number | null;
}
type Dispatch =
  | { kind: "invoke"; title: string; category: string; model: string | null }
  | { kind: "send"; id: string; at: number };
export interface AgyTaskState {
  /** The workers of its swarm, read from their own transcripts (packages/agents/agy/swarm.ts). */
  agySwarm?: Swarm;
  /** When a restart of Agy last stopped all it ran. */
  agyStopped?: number;
  tasks: Map<string, { at: number; due: number | null }>;
  agyHistory?: Map<string, TaskRecord>;
  agyDispatch?: Map<number, Dispatch>;
}

function rememberDispatch(state: AgyTaskState, entry: Row, at: number): void {
  delete state.agyDispatch;
  const index = entry.step_index;
  if (typeof index !== "number" || !Number.isSafeInteger(index) || !Array.isArray(entry.tool_calls)) return;
  for (const [offset, raw] of entry.tool_calls.entries()) {
    const call = row(raw), args = row(call?.args);
    if (!args) continue;
    const slot = index + 1 + offset;
    if (call?.name === "invoke_subagent") {
      const category = label(args.TypeName), model = label(args.Model);
      (state.agyDispatch ??= new Map()).set(slot, { kind: "invoke", title: label(args.Role) ?? category ?? "Subagent",
        category: category ?? "subagent", model: model === "inherit" ? null : model });
    } else if (call?.name === "send_message" && typeof args.Recipient === "string") {
      (state.agyDispatch ??= new Map()).set(slot, { kind: "send", id: args.Recipient, at });
    }
  }
}

type Notice = { id: string; status: OmoTaskResult["status"]; body: string | null };

/** A system message's sender and what it says: only its first [Message] header is metadata. */
function message(content: string): { sender: string; text: string } | null {
  const message = content.replace(SYSTEM_MESSAGE_PREAMBLE, "");
  // Everything following content= belongs to that sender.
  const header = /^(?:<SYSTEM_MESSAGE>\s*)?\[Message\][ \t]+(?:timestamp=\S+[ \t]+)?sender=(\S+)[ \t]+(?:priority=\S+[ \t]+)?content=/.exec(message);
  if (!header) return null;
  return { sender: header[1] ?? "", text: message.slice(header[0].length).replace(/\r?\n<\/SYSTEM_MESSAGE>\s*$/, "") };
}

function notice(content: string): Notice | null {
  const told = message(content);
  if (!told) return null;
  const { sender, text } = told;
  if (/^[\w-]+\/task-\d+$/.test(sender)) {
    // a command past its notification timeout: Agy says it still runs, and tells its end later
    if (/^Background command is still running after \d+s\b/.test(text)) return null;
    // a task the model killed (manage_task): its own end, with no command result to show
    if (text.startsWith(`Task id "${sender}" was canceled`)) return { id: sender, status: "cancelled", body: null };
    const prefix = `Task id "${sender}" finished with result:`;
    // A timer's wakeup from its task id ends it too, but carries no command result card.
    const body = text.startsWith(prefix) ? text.slice(prefix.length).trim() : null;
    return { id: sender, status: body && /^Command exited with code [1-9]\d*\b/.test(body) ? "failed" : "completed", body };
  }
  if (sender !== "system") return null;
  const sub = SUBAGENT.exec(text);
  if (!sub?.[1]) return null;
  const verb = sub[3]?.toLowerCase();
  const rest = text.slice(sub[0].length);
  const body = verb === undefined ? rest.replace(/^\.?(?: This was the subagent's most recent response:)?/, "") : rest.replace(/^[.:]/, "");
  return { id: sub[1], status: verb === undefined ? "completed" : verb === "failed" || verb === "errored" ? "failed" : "cancelled", body: body.trim() };
}

function finish(state: AgyTaskState, id: string, status: OmoTaskResult["status"], at: number): void {
  state.tasks.delete(id);
  const rec = state.agyHistory?.get(id);
  if (rec) { rec.status = status; rec.endedAt = at; }
}

/**
 * Agy's restart notice: what still runs before it is lost, as a dead host's tasks are (agyTasks). That takes in a timer
 * past its due time too: its wakeup is what tells it fired, and without one the old server may have stopped before it,
 * whenever it went down between the due time and the notice. What ended before the notice keeps its end; what starts
 * after it is the new server's, even read before a notice that comes late, so no task ends before it began.
 */
function restarted(state: AgyTaskState, at: number): void {
  state.agyStopped = at;
  for (const rec of state.agyHistory?.values() ?? []) {
    if (rec.status !== "running" || rec.startedAt > at) continue;
    state.tasks.delete(rec.id);
    rec.status = "lost";
    rec.endedAt = at;
  }
}

/** Both the incremental task poll and the visible chat ledger read the same confirmed transitions. */
export function readAgyTask(state: AgyTaskState, entry: Row): OmoTaskResult | null {
  const content = typeof entry.content === "string" ? entry.content : "";
  const at = Date.parse(String(entry.created_at));
  if (entry.type === "SYSTEM_MESSAGE" && entry.status === "DONE") {
    if (entry.source === "SYSTEM" && Number.isFinite(at)) {
      const told = message(content);
      if (told?.sender === "system" && told.text.startsWith(RESTARTED)) {
        restarted(state, at);
        return null;
      }
    }
    const result = notice(content);
    if (!result) return null;
    const { id, status, body } = result;
    if (Number.isFinite(at)) finish(state, id, status, at);
    if (body === null) return null;
    const rec = state.agyHistory?.get(id);
    const command = id.includes("/task-");
    return { id, title: rec?.title ?? (command ? id.split("/")[1] ?? id : "Subagent"),
      agent: rec?.category ?? (command ? "command" : "subagent"), model: rec?.model ?? null, status,
      duration_ms: rec && at >= rec.startedAt ? at - rec.startedAt : null, turns: null, tool_calls: null, tokens: null,
      result: body.slice(0, 16_000), ...(body.length > 16_000 ? { result_cut: true } : {}) };
  }
  if (entry.type === "PLANNER_RESPONSE") {
    rememberDispatch(state, entry, at);
    return null;
  }
  if (entry.type === "USER_INPUT") delete state.agyDispatch;
  if (entry.type !== "GENERIC" || !Number.isFinite(at)) return null;
  let rec: TaskRecord | undefined;
  if (entry.status === "RUNNING") {
    const id = content.match(/background task with task id: ([\w-]+\/task-\d+)/)?.[1];
    if (!id) return null;
    const desc = label(content.match(/Task Description: ([^\n]+)/)?.[1]);
    const timer = desc?.match(/^Timer: ((?:\d+[hms]\s?)+)/)?.[1];
    const delay = timer ? [...timer.matchAll(/(\d+)([hms])/g)].reduce((sum, [, n, unit]) => sum + Number(n) * (UNIT_MS[unit ?? ""] ?? 0), 0) : null;
    rec = { id, title: desc ?? id.split("/")[1] ?? id, category: timer ? "timer" : "command", model: null, status: "running",
      startedAt: at, endedAt: null, due: delay !== null && delay <= TIMER_LIMIT_MS ? at + delay : null };
  } else {
    // agy assigns plannerIndex + 1 + dispatchOffset even when a sibling tool fails.
    const index = entry.step_index;
    const call = typeof index === "number" ? state.agyDispatch?.get(index) : undefined;
    if (typeof index === "number") state.agyDispatch?.delete(index);
    if (entry.status !== "DONE") return null;
    if (call?.kind === "invoke") {
      const id = CREATED.exec(content)?.[1];
      if (id) rec = { id, title: call.title, category: call.category, model: call.model, status: "running", startedAt: at, endedAt: null, due: null };
    } else if (call?.kind === "send" && /^Message sent(?:[.!]| to \S+[.!]?)?\s*$/i.test(content)) {
      const old = state.agyHistory?.get(call.id);
      if (old && old.status !== "running" && Number.isFinite(call.at) && (old.endedAt === null || old.endedAt <= call.at)) {
        rec = { ...old, startedAt: call.at, endedAt: null, status: "running" };
      }
    } else {
      const checked = /^(?:Created At:[^\n]*\n)?Task: ([\w-]+\/task-\d+)\s+Status: (\w+)/.exec(content);
      if (checked?.[1] && checked[2] && checked[2] !== "RUNNING") {
        const status = checked[2].toUpperCase();
        finish(state, checked[1], ["CANCELED", "CANCELLED", "KILLED"].includes(status) ? "cancelled" : ["FAILED", "ERROR"].includes(status) ? "failed" : "completed", at);
      }
    }
  }
  if (rec) {
    (state.agyHistory ??= new Map()).set(rec.id, rec);
    state.tasks.set(rec.id, { at: rec.startedAt, due: rec.due });
  }
  return null;
}
