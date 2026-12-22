import { createHash } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DELEGATION_ENDED, type Delegation } from "../../../packages/protocol/delegation.ts";
import { TASK_REPORT_REFUSALS, taskNeedsAttention, type NativeTask, type TaskAssignRequest, type TaskReport, type TaskStart, type WorkerArtifact } from "../../../packages/protocol/native-task.ts";
import { readJsonOrUndefined } from "../platform/fs-json.ts";
import { writePrivateState } from "../platform/private-state.ts";
import { delegatedText } from "./delegation-send.ts";
import type { DelegationEnding } from "./delegations.ts";
import { isRecipient, placeOf, recipientOf, type Recipient, type SeenWorker } from "./task-worker.ts";

const RETENTION = 24 * 60 * 60_000;
const MAX_RECORDS = 256;
const MAX_WAITERS = 64;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Why a sent task ended with no report. None of them is a result: the caller reads the worker's conversation. */
const UNREPORTED: Record<DelegationEnding, string> = {
  finished: "task_report_missing", lost: "task_turn_unknown", undelivered: "task_delivery_unknown", gone: "task_worker_gone",
};

interface RecordEntry extends Recipient {
  task: NativeTask;
  readonly key: string;
  readonly request: string;
  /** Where the worker's pane is, when that is not the task's own workspace. */
  workerWorkspaceId?: string;
}

export class NativeTaskError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}

const REPORTABLE: ReadonlySet<NativeTask["state"]> = new Set(["accepted", "working", "done", "unknown"]);
const live = (task: NativeTask) => task.state !== "needs_terminal" && (task.state === "opening" || !DELEGATION_ENDED.has(task.state));

/**
 * Keep the launch key before opening a tab. A previous process's unfinished writes are unknown,
 * never replayed. No prompt, transcript, CLI argument, device grant or environment is journaled.
 */
export class NativeTasks {
  // Preserve reservations written by older releases without exposing incompatible
  // records as native tasks or reusing their keys for a new launch.
  private readonly reserved: RecordEntry[] = [];
  private records: RecordEntry[] | undefined;
  private readonly waiters = new Set<() => void>();
  private readonly file: string | undefined;
  private readonly temporary = new Map<string, readonly WorkerArtifact[]>();
  /** The tasks that opened a tab of their own. Each keeps that tab until it is sent. */
  private readonly holding = new WeakSet<RecordEntry>();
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

  private artifactPath(id: string): string {
    return this.file + "." + digest(id) + ".artifacts";
  }

  // A crash between the upload and journal writes, or a rollback to a host without
  // uploads, can leave a file with no report. Only touch names reserved by this journal.
  private sweepArtifacts(rows: readonly RecordEntry[]): void {
    if (!this.file) return;
    const keep = new Set(rows.map(row => this.artifactPath(row.task.id)));
    const dir = dirname(this.file);
    try {
      for (const file of readdirSync(dir)) {
        if (!/^native-tasks-v1\.json\.[a-f0-9]{64}\.artifacts$/.test(file)) continue;
        const path = join(dir, file);
        if (!keep.has(path)) this.removeUpload(path);
      }
    } catch { console.warn("Could not check expired task uploads"); }
  }

  private removeUpload(path: string): void {
    try { rmSync(path, { force: true }); }
    catch { console.warn("Could not remove an expired task upload. The next host start will retry."); }
  }

  private discardArtifacts(id: string): void {
    this.temporary.delete(id);
    if (this.file) this.removeUpload(this.artifactPath(id));
  }

  private load(): RecordEntry[] {
    if (!this.records) {
      const stored = this.file ? readJsonOrUndefined(this.file) : undefined;
      if (stored !== undefined && (!Array.isArray(stored) || !stored.every(row =>
        row && typeof row.key === "string" && typeof row.request === "string" && typeof row.task?.id === "string"
          && Number.isSafeInteger(row.task.updatedAt)))) throw new Error("Unreadable native task journal");
      const rows: RecordEntry[] = [];
      for (const row of stored ?? []) {
        if ("backend" in row.task || "surface" in row.task) this.reserved.push(row);
        else rows.push(row);
      }
      for (const row of rows) {
        if (live(row.task)) row.task = { ...row.task, state: "unknown", waiting: false, reason: "host_restarted" };
      }
      this.sweepArtifacts([...rows, ...this.reserved]);
      this.records = rows;
    }
    const cutoff = this.now() - RETENTION;
    this.records = this.records.filter(({ task }) => {
      if (live(task) || task.updatedAt > cutoff) return true;
      this.discardArtifacts(task.id);
      return false;
    });
    return this.records;
  }

  private save(): void {
    if (this.file && this.records) writePrivateState(this.file, [...this.records, ...this.reserved]);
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

  start(owner: string, input: TaskStart | TaskAssignRequest, run: (id: string) => Promise<void>): NativeTask {
    const rows = this.load();
    const key = digest([owner, input.key]);
    // Keep the original start digest valid across upgrades. Only a digest of the caller's selection is saved.
    const identity = "target" in input
      ? ["assign", input.from, input.agent, input.prompt, input.to, input.target]
      : [input.from, input.agent, input.prompt, input.label];
    const request = digest(input.parentId ? [...identity, input.parentId] : identity);
    if (this.reserved.some(row => row.key === key)) {
      throw new NativeTaskError("task_key_reused", "Use a new key for a different native task.");
    }
    const old = rows.find(row => row.key === key);
    if (old) {
      if (old.request !== request) throw new NativeTaskError("task_key_reused", "Use a new key for a different native task.");
      return old.task;
    }
    if (rows.length >= MAX_RECORDS) throw new NativeTaskError("task_limit", "This PC's native task journal is full.", 429);
    const time = this.now();
    const task: NativeTask = { id: crypto.randomUUID(), agent: input.agent, from: input.from, ...("to" in input && { to: input.to }),
      state: "opening", createdAt: time, updatedAt: time };
    rows.push({ task, key, request });
    try { this.save(); } catch (error) { rows.pop(); throw error; }
    void run(task.id).catch(error => {
      this.opening(task.id, { state: "unknown", reason: error instanceof NativeTaskError ? error.code : "launch_unconfirmed" });
    });
    return task;
  }

  /** A reason belongs to the state it came with: each change names its own, or has none. */
  private update(row: RecordEntry, patch: Partial<Omit<NativeTask, "reason">>, reason?: string): NativeTask {
    const { reason: _before, ...task } = row.task;
    row.task = { ...task, ...patch, ...(reason && { reason }), updatedAt: Math.max(this.now(), row.task.updatedAt + 1) };
    this.changed();
    return row.task;
  }

  isOpening(id: string): boolean { return !this.stopped && this.get(id).state === "opening"; }

  /** Parent links only point backwards, to a task this pane started or works on, in the workspace that pane had in it. */
  workspace(id: string, workspaceId: string, parentId: string | undefined, workerWorkspaceId = workspaceId): boolean {
    const row = this.row(id);
    if (!this.isOpening(id)) return false;
    if (parentId) {
      const parent = this.load().find(entry => entry.task.id === parentId);
      const { from } = row.task;
      const home = parent?.task.from === from ? parent.task.workspaceId
        : parent?.task.to === from ? parent.workerWorkspaceId ?? parent.task.workspaceId : undefined;
      if (home !== workspaceId) {
        this.opening(id, { state: "failed", reason: "task_parent_unconfirmed" });
        return false;
      }
    }
    if (workerWorkspaceId !== workspaceId) row.workerWorkspaceId = workerWorkspaceId;
    this.update(row, { workspaceId, ...(parentId && { parentId }) });
    return true;
  }

  /** Moves a task not sent yet. What it waited for is over unless the patch names it again. */
  opening(id: string, patch: Partial<Pick<NativeTask, "state" | "to" | "waiting" | "reason">>): boolean {
    const row = this.row(id);
    if (this.stopped || row.task.state !== "opening") return false;
    if (patch.to) this.holding.add(row);
    this.update(row, { waiting: false, ...patch }, patch.reason);
    return true;
  }

  /** Whether the pane is the new tab of a task that is not sent yet: that task goes to it first. */
  awaits(paneId: string): boolean {
    return this.load().some(row => row.task.to === paneId && row.task.state === "opening" && this.holding.has(row));
  }

  attach(id: string, worker: SeenWorker, delegation: Delegation, message: string): void {
    const row = this.row(id);
    Object.assign(row, recipientOf(worker, digest, delegatedText(message)));
    this.update(row, { delegationId: delegation.id, state: delegation.state, waiting: false });
    this.observe([delegation]);
  }

  /** `ending`: how a delegation that is over ended (DelegationBook.ending). */
  observe(changes: readonly Delegation[], ending?: (id: string) => DelegationEnding | undefined): void {
    if (!this.records?.length) return;
    for (const row of this.records) {
      const task = row.task;
      if (!task.delegationId) continue;
      const d = changes.find(item => item.id === task.delegationId);
      if (!d) continue;
      const over = task.report ? undefined : ending?.(d.id);
      const reason = d.refused?.code ?? (over && UNREPORTED[over]);
      if ((d.state === task.state && d.from === task.from && d.to === task.to && !!d.waiting === !!task.waiting
        && d.turn_id === task.turnId && reason === task.reason)) continue;
      this.update(row, { from: d.from, to: d.to, state: d.state, waiting: !!d.waiting,
        ...(d.turn_id && { turnId: d.turn_id }) }, reason);
    }
  }

  /** The tasks that wait for a report with no delegation in this run of Ovis: nothing tells when the pane of one moves. */
  adrift(followed: (delegationId: string) => boolean, id?: string): string[] {
    return this.load().flatMap(({ task, placeHash }) => (id === undefined || task.id === id) && placeHash !== undefined && !task.report
      && REPORTABLE.has(task.state) && !(task.delegationId && followed(task.delegationId)) ? [task.id] : []);
  }

  /** Finds the panes of these tasks' workers by their terminals. One that was given a worker's old ID since is not its. */
  locate(ids: readonly string[], lifetime: string, panes: readonly { readonly pane_id: string; readonly terminal_id?: string | null }[]): void {
    const at = new Map(panes.map(({ pane_id, terminal_id }) => [terminal_id ? digest(placeOf(lifetime, terminal_id)) : undefined, pane_id]));
    for (const row of this.load()) {
      const to = ids.includes(row.task.id) && row.placeHash ? at.get(row.placeHash) : undefined;
      if (to && to !== row.task.to) this.update(row, { to }, row.task.reason);
    }
  }

  artifact(id: string, path: string): WorkerArtifact {
    const entry = this.get(id).report?.uploads?.find(item => item.path === path);
    if (entry) {
      const uploads = this.file ? readJsonOrUndefined(this.artifactPath(id)) : this.temporary.get(id);
      const item = Array.isArray(uploads) ? uploads.find(upload => upload?.path === path) : null;
      if (typeof item?.base64 === "string" && createHash("sha256").update(Buffer.from(item.base64, "base64")).digest("hex") === entry.sha256) {
        return { path, base64: item.base64 };
      }
    }
    throw new NativeTaskError("artifact_missing", "The worker did not publish this artifact or it is unavailable.", 404);
  }

  /** Whether only the first request of the conversation `worker` shows can tell that it got the task. */
  needsFirstRequest(id: string, worker: SeenWorker): boolean {
    const row = this.row(id);
    return row.openingHash !== undefined && !isRecipient(row, worker, digest);
  }

  /** `by`: the pane `worker` was seen in. It can have another ID than the task names: a move gives it one on Herdr. */
  report(id: string, by: string, worker: SeenWorker, report: TaskReport, uploads: readonly WorkerArtifact[] = [], first: string | null = null): NativeTask {
    const row = this.row(id);
    const task = row.task;
    if (!isRecipient(row, worker, digest, first)) {
      if (by !== task.to && row.placeHash !== digest(worker.place)) throw new NativeTaskError("task_access", TASK_REPORT_REFUSALS.pane, 403);
      throw new NativeTaskError("task_target_changed", TASK_REPORT_REFUSALS.conversation);
    }
    if (!REPORTABLE.has(task.state)) throw new NativeTaskError("task_target_changed", TASK_REPORT_REFUSALS.closed);
    if (task.report) {
      if (digest(task.report) !== digest(report)) throw new NativeTaskError("task_reported", "The task already has a report.");
      return by === task.to ? task : this.update(row, { to: by }, task.reason);
    }
    if (uploads.length) {
      if (this.file) writePrivateState(this.artifactPath(id), uploads);
      else this.temporary.set(id, uploads);
    }
    const before = { ...row };
    // as its conversation is named now, also for an older Ovis: an Agy had none when it was sent the task
    if (worker.conversation !== null) delete row.openingHash;
    Object.assign(row, recipientOf(worker, digest));
    const answered = Object.values(UNREPORTED).some(reason => reason === task.reason);
    const updated = this.update(row, { report, to: by }, answered ? undefined : task.reason);
    try { this.save(); } catch (error) {
      Object.assign(row, before);
      if (uploads.length) this.discardArtifacts(id);
      throw error;
    }
    return updated;
  }
}
