import type { OmoTask } from "../shared/protocol.ts";
import type { ListOnlyAgent } from "../shared/task-agents.ts";

type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const label = (v: unknown): string | undefined => typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : undefined;
const iso = (v: unknown): string | null => typeof v === "number" && Number.isFinite(new Date(v).getTime()) ? new Date(v).toISOString() : null;

export interface RecordedTaskState {
  tasks: Map<string, { at: number; due: number | null; row?: OmoTask }>;
  ended?: Map<string, OmoTask>;
  museLinks?: Map<string, { at: number; title?: string; bash: boolean }>;
}

function start(state: RecordedTaskState, id: string, at: number, category: string | null, title?: string): void {
  const started_at = iso(at);
  if (started_at === null) return;
  state.ended?.delete(id);
  state.tasks.set(id, { at, due: null, row: { id, title: title ?? id, category, status: "running", started_at,
    ended_at: null, model: null, turns: null, tool_calls: null, tokens: null, detail_kind: null } });
}

function outcome(value: unknown): Exclude<OmoTask["status"], "running"> | null {
  switch (value) {
    case "completed": return "completed";
    case "failed": case "timed_out": return "failed";
    case "cancelled": case "canceled": case "killed": return "cancelled";
    case "lost": return "lost";
    default: return null;
  }
}

function finish(state: RecordedTaskState, id: string, value: unknown, at: unknown): void {
  const task = state.tasks.get(id)?.row;
  state.tasks.delete(id);
  const status = outcome(value);
  if (!task || !status) return;
  const ended = state.ended ??= new Map();
  ended.set(id, { ...task, status, ended_at: iso(at) });
  if (ended.size > 10) ended.delete(ended.keys().next().value!);
}

export function recordedRows(state: RecordedTaskState, since: number, now: number): OmoTask[] {
  const running = [...state.tasks.values()].flatMap(({ at, row }) => at >= since && row ? [row] : []);
  const ended = [...state.ended?.values() ?? []].filter((row) => Date.parse(row.started_at ?? "") >= since
    && Date.parse(row.ended_at ?? row.started_at ?? "") >= now - 86_400_000);
  return [...running, ...ended.reverse()];
}

export function grokSnapshot(state: RecordedTaskState, tasks: unknown[]): void {
  state.tasks.clear();
  state.ended?.clear();
  for (const job of tasks) {
    if (!object(job) || typeof job.task_id !== "string") continue;
    start(state, job.task_id, Date.parse(String(job.started_at)), label(job.kind) ?? null,
      label(job.display_command) ?? label(job.command) ?? label(job.description));
    if (job.status !== "running") finish(state, job.task_id, job.status, Date.parse(String(job.ended_at)));
  }
}

function kimiRecord(state: RecordedTaskState, entry: Row): void {
  const info = entry.info;
  if (entry.agentId !== "main" || !object(info) || typeof info.taskId !== "string") return;
  if (entry.type === "task.started" && info.status === "running" && info.detached === true
    && typeof info.startedAt === "number" && (info.kind === "process" || info.kind === "agent")) {
    start(state, info.taskId, info.startedAt, info.kind === "process" ? "bash" : "subagent", label(info.description) ?? label(info.command));
  } else if (entry.type === "task.terminated") finish(state, info.taskId, info.status, info.endedAt ?? entry.time);
}

function museRecord(state: RecordedTaskState, entry: Row): void {
  const payload = entry.payload;
  if (!object(payload) || typeof entry.recorded_at !== "number") return;
  const at = Math.floor(entry.recorded_at / 1000);
  if (entry.payload_type === "runtime.session") {
    const e = payload.event;
    if (!object(e) || typeof e.task_id !== "string") return;
    const id = e.task_id;
    if (payload.kind === "run" && e.kind === "task_stream_linked" && e.execution_mode === "background") {
      (state.museLinks ??= new Map()).set(id, { at, title: object(e.display) ? label(e.display.prompt_preview) : undefined, bash: false });
    } else if (payload.kind === "task" && e.kind === "proposed") {
      // Subagents have a linked task stream too. Only tool.bash is a shell job.
      const link = state.museLinks?.get(id);
      if (link && e.task_kind === "tool.bash") link.bash = true;
      else state.museLinks?.delete(id);
    } else if (payload.kind === "task" && e.kind === "started") {
      const link = state.museLinks?.get(id);
      if (link?.bash) start(state, id, link.at, "bash", link.title);
      state.museLinks?.delete(id);
    } else if (payload.kind === "task" && e.kind === "output" && typeof e.chunk === "string" && state.tasks.has(id)) {
      let chunk: unknown;
      try { chunk = JSON.parse(e.chunk); } catch { return; }
      if (object(chunk) && outcome(chunk.terminal_status)) {
        const failed = chunk.terminal_status === "completed" && typeof chunk.exit_code === "number" && chunk.exit_code !== 0;
        finish(state, id, failed ? "failed" : chunk.terminal_status, at);
      }
    } else if (payload.kind === "task" && outcome(e.kind)) {
      state.museLinks?.delete(id);
      finish(state, id, e.kind, at);
    }
    return;
  }
  const rec = payload.record;
  if (!object(rec) || typeof rec.subagent_id !== "string") return;
  const id = rec.subagent_id;
  switch (entry.payload_type) {
    case "subagent.control.spawn_accepted": start(state, id, at, "subagent", label(rec.objective) ?? label(rec.role)); break;
    case "subagent.control.status_updated":
      if (outcome(rec.control_status)) finish(state, id, rec.control_status, at);
      break;
    case "subagent.control.result_ready":
      finish(state, id, rec.error_kind ? "failed" : rec.result_report_outcome === "reported" ? "completed" : "lost", at);
  }
}

export function readRecordedTask(agent: ListOnlyAgent, state: RecordedTaskState, line: string): void {
  if (agent === "kimi" && !/"task\.(started|terminated)"/.test(line)
    || agent === "muse" && !/"(?:task_stream_linked|proposed|started|output|completed|failed|cancelled|subagent\.control\.(?:spawn_accepted|status_updated|result_ready))"/.test(line)) return;
  let entry: unknown;
  try { entry = JSON.parse(line); } catch { return; }
  if (!object(entry)) return;
  switch (agent) {
    case "kimi": return kimiRecord(state, entry);
    case "muse": return museRecord(state, entry);
  }
}
