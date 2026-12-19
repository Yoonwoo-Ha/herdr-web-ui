import { createHash } from "node:crypto";
import { join } from "node:path";
import { DELEGATION_ENDED, type Delegation } from "../../../packages/protocol/delegation.ts";
import { taskNeedsAttention, type NativeTask, type TaskReport, type TaskStart } from "../../../packages/protocol/native-task.ts";
import { readJsonOrUndefined } from "../platform/fs-json.ts";
import { writePrivateState } from "../platform/private-state.ts";

const RETENTION = 24 * 60 * 60_000;
const MAX_RECORDS = 256;
const MAX_WAITERS = 64;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

interface RecordEntry {
  task: NativeTask;
  readonly key: string;
  readonly request: string;
  /** The recipient, never an input grant. Keep the actual selection out of persistent storage. */
  targetHash?: string;
}

export class NativeTaskError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}

const live = (task: NativeTask) => task.state !== "needs_terminal" && (task.state === "opening" || !DELEGATION_ENDED.has(task.state));

/**
 * Keep the launch key before opening a tab. A previous process's unfinished writes are unknown,
 * never replayed. No prompt, transcript, CLI argument, device grant or environment is journaled.
 */
export class NativeTasks {
  private records: RecordEntry[] | undefined;
  private readonly waiters = new Set<() => void>();
  private readonly file: string | undefined;
  private stopped = false;
  private pending = false;
  constructor(stateDir?: string, private readonly now = Date.now) {
    if (stateDir) this.file = join(stateDir, "native-tasks-v1.json");
  }

  stop(): void {
    this.stopped = true;
    for (const wake of [...this.waiters]) wake();
    if (this.pending) {
      this.pending = false;
      try { this.save(); } catch { console.warn("Could not checkpoint native tasks on exit"); }
    }
  }

  private load(): RecordEntry[] {
    if (!this.records) {
      const stored = this.file ? readJsonOrUndefined(this.file) : undefined;
      if (stored !== undefined && (!Array.isArray(stored) || !stored.every(row =>
        row && typeof row.key === "string" && typeof row.request === "string" && typeof row.task?.id === "string"
          && Number.isSafeInteger(row.task.updatedAt)))) throw new Error("Unreadable native task journal");
      const rows: RecordEntry[] = stored ?? [];
      for (const row of rows) {
        if (live(row.task)) row.task = { ...row.task, state: "unknown", waiting: false, reason: "host_restarted" };
      }
      this.records = rows;
    }
    const cutoff = this.now() - RETENTION;
    this.records = this.records.filter(row => live(row.task) || row.task.updatedAt > cutoff);
    return this.records;
  }

  private save(): void {
    if (this.file) writePrivateState(this.file, this.records);
  }

  private changed(): void {
    for (const wake of [...this.waiters]) wake();
    // Status frames are on the host's event path. Batch their checkpoints outside it.
    if (this.stopped || this.pending || !this.file) return;
    this.pending = true;
    setImmediate(() => {
      if (this.stopped) return;
      this.pending = false;
      try { this.save(); } catch { console.warn("Could not checkpoint native task status"); }
    });
  }

  list(): NativeTask[] {
    return this.load().map(row => row.task).reverse();
  }

  private row(id: string): RecordEntry {
    const row = this.load().find(entry => entry.task.id === id);
    if (!row) throw new NativeTaskError("task_missing", "This PC has no record of the task.", 404);
    return row;
  }

  get(id: string): NativeTask { return this.row(id).task; }

  async wait(id: string, signal: AbortSignal): Promise<NativeTask> {
    while (!this.stopped && !signal.aborted && !taskNeedsAttention(this.get(id))) {
      if (this.waiters.size >= MAX_WAITERS) throw new NativeTaskError("task_busy", "Too many task readers.", 429);
      await new Promise<void>(resolve => {
        const wake = () => { this.waiters.delete(wake); signal.removeEventListener("abort", wake); resolve(); };
        this.waiters.add(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
    return this.get(id);
  }

  start(owner: string, input: TaskStart, run: (id: string) => Promise<void>): NativeTask {
    const rows = this.load();
    const key = digest([owner, input.key]);
    const request = digest([input.from, input.agent, input.prompt, input.label]);
    const old = rows.find(row => row.key === key);
    if (old) {
      if (old.request !== request) throw new NativeTaskError("task_key_reused", "Use a new key for a different native task.");
      return old.task;
    }
    if (rows.length >= MAX_RECORDS) throw new NativeTaskError("task_limit", "This PC's native task journal is full.", 429);
    const time = this.now();
    const task: NativeTask = { id: crypto.randomUUID(), agent: input.agent, from: input.from, state: "opening", createdAt: time, updatedAt: time };
    rows.push({ task, key, request });
    try { this.save(); } catch (error) { rows.pop(); throw error; }
    void run(task.id).catch(error => {
      this.opening(task.id, { state: "unknown", reason: error instanceof NativeTaskError ? error.code : "launch_unconfirmed" });
    });
    return task;
  }

  private update(row: RecordEntry, patch: Partial<NativeTask>): NativeTask {
    row.task = { ...row.task, ...patch, updatedAt: Math.max(this.now(), row.task.updatedAt + 1) };
    this.changed();
    return row.task;
  }

  isOpening(id: string): boolean { return !this.stopped && this.get(id).state === "opening"; }

  opening(id: string, patch: Partial<Pick<NativeTask, "state" | "to" | "reason">>): boolean {
    const row = this.row(id);
    if (this.stopped || row.task.state !== "opening") return false;
    this.update(row, patch);
    return true;
  }

  attach(id: string, binding: string, delegation: Delegation): void {
    const row = this.row(id);
    row.targetHash = digest(binding);
    this.update(row, { delegationId: delegation.id, state: delegation.state });
    this.observe([delegation]);
  }

  observe(changes: readonly Delegation[]): void {
    if (!this.records?.length) return;
    for (const row of this.records) {
      const task = row.task;
      if (!task.delegationId) continue;
      const d = changes.find(item => item.id === task.delegationId);
      if (!d || (d.state === task.state && d.from === task.from && d.to === task.to && !!d.waiting === !!task.waiting
        && d.turn_id === task.turnId && d.refused?.code === task.reason)) continue;
      this.update(row, { from: d.from, to: d.to, state: d.state, waiting: !!d.waiting,
        ...(d.turn_id && { turnId: d.turn_id }), ...(d.refused && { reason: d.refused.code }) });
    }
  }

  report(id: string, by: string, binding: string, report: TaskReport): NativeTask {
    const row = this.row(id);
    const task = row.task;
    if (task.to !== by || row.targetHash !== digest(binding) || !["accepted", "working", "done", "unknown"].includes(task.state)) {
      throw new NativeTaskError("task_target_changed", "Only the originally selected conversation can report this task.");
    }
    if (task.report) {
      if (digest(task.report) !== digest(report)) throw new NativeTaskError("task_reported", "The task already has a report.");
      return task;
    }
    const updated = this.update(row, { report });
    try { this.save(); } catch (error) { row.task = task; throw error; }
    return updated;
  }
}
