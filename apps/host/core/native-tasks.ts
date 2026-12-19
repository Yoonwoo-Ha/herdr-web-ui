import { createHash } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DELEGATION_ENDED, type Delegation } from "../../../packages/protocol/delegation.ts";
import { taskNeedsAttention, type BackgroundTaskStart, type NativeTask, type TaskAssignRequest, type TaskReport, type TaskStart, type WorkerArtifact } from "../../../packages/protocol/native-task.ts";
import type { FapTaskRef, FapTaskUpdate } from "../services/fap/task-worker.ts";
import { readJsonOrUndefined } from "../platform/fs-json.ts";
import { writePrivateState } from "../platform/private-state.ts";
import { delegatedText } from "./delegation-send.ts";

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
  private readers = 0;
  private readonly interrupting = new Set<string>();
  private readonly file: string | undefined;
  private readonly temporary = new Map<string, readonly WorkerArtifact[]>();
  /** An Agy that creates its conversation on the first send can prove that turn only on this host run. */
  private readonly agyRequests = new WeakMap<RecordEntry, string>();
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
      const rows: RecordEntry[] = stored ?? [];
      for (const row of rows) {
        if (live(row.task)) row.task = { ...row.task, state: "unknown", waiting: false, reason: "host_restarted" };
      }
      this.sweepArtifacts(rows);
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
    while (!this.stopped && !signal.aborted) {
      const task = this.get(id);
      if (taskNeedsAttention(task) || (task.backend === "fap" && task.threadId)) return task;
      if (this.waiters.size >= MAX_WAITERS) throw new NativeTaskError("task_busy", "Too many task readers.", 429);
      await new Promise<void>(resolve => {
        const wake = () => { this.waiters.delete(wake); signal.removeEventListener("abort", wake); resolve(); };
        this.waiters.add(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
    return this.get(id);
  }

  start(owner: string, input: TaskStart | TaskAssignRequest | BackgroundTaskStart, run: (id: string) => Promise<void>): NativeTask {
    const rows = this.load();
    const key = digest([owner, input.key]);
    // Keep the original start digest valid across upgrades. Only a digest of the caller's selection is saved.
    const identity = "target" in input
      ? ["assign", input.from, input.agent, input.prompt, input.to, input.target]
      : input.backend === "fap"
        ? ["background", input.from, input.agent, input.prompt, input.label, input.surface, input.permission, input.model]
        : [input.from, input.agent, input.prompt, input.label];
    const request = digest(input.parentId ? [...identity, input.parentId] : identity);
    const old = rows.find(row => row.key === key);
    if (old) {
      if (old.request !== request) throw new NativeTaskError("task_key_reused", "Use a new key for a different native task.");
      return old.task;
    }
    if (rows.length >= MAX_RECORDS) throw new NativeTaskError("task_limit", "This PC's native task journal is full.", 429);
    const time = this.now();
    const task: NativeTask = { id: crypto.randomUUID(), agent: input.agent, from: input.from, ...("to" in input && { to: input.to }),
      ...(input.backend === "fap" && { backend: "fap", surface: input.surface, permission: input.permission }),
      state: "opening", createdAt: time, updatedAt: time };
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

  /** Parent links only point backwards to an existing task in this workspace. */
  workspace(id: string, workspaceId: string, parentId: string | undefined): boolean {
    const row = this.row(id);
    if (!this.isOpening(id)) return false;
    if (parentId) {
      const parent = this.load().find(entry => entry.task.id === parentId)?.task;
      if (parent?.workspaceId !== workspaceId || (parent.from !== row.task.from && parent.to !== row.task.from)) {
        this.opening(id, { state: "failed", reason: "task_parent_unconfirmed" });
        return false;
      }
    }
    this.update(row, { workspaceId, ...(parentId && { parentId }) });
    return true;
  }

  /** Never treat a dispatched create with no receipt as cancelled or retry it on reconnect. */
  backgroundStarted(id: string, ref: FapTaskRef | null, reason?: string, uncertain = false): void {
    const row = this.row(id);
    if (this.stopped || row.task.backend !== "fap" || !["opening", "sent"].includes(row.task.state)) return;
    this.update(row, ref ? { hostId: ref.hostId, threadId: ref.threadId, turnId: ref.turnId, state: "accepted" }
      : { state: uncertain ? "unknown" : "failed", reason: reason ?? "launch_unconfirmed" });
    this.save();
  }

  /** Limit long reads separately so a full set of waiting clients cannot prevent an interrupt. */
  admitBackground(id: string, cancel: boolean): () => void {
    if (this.stopped) throw new NativeTaskError("task_unavailable", "The task service is stopping.", 503);
    if (cancel) {
      if (this.interrupting.has(id)) throw new NativeTaskError("task_busy", "An interrupt is already in progress.");
      this.interrupting.add(id);
      return () => { this.interrupting.delete(id); };
    }
    if (this.readers >= MAX_WAITERS) throw new NativeTaskError("task_busy", "Too many task readers.", 429);
    this.readers++;
    return () => { this.readers--; };
  }

  /** A final result for the same turn can supersede a racing progress read, never the reverse. */
  backgroundUpdate(before: NativeTask, change: FapTaskUpdate): NativeTask {
    const row = this.row(before.id);
    const current = row.task;
    if (this.stopped || current.backend !== "fap" || current.report ||
      (current !== before && (!live(current) || !["done", "failed", "cancelled"].includes(change.state)
        || current.hostId !== before.hostId || current.threadId !== before.threadId || current.turnId !== before.turnId))) return current;
    if (before.state === change.state && before.reason === change.reason && !!before.waiting === change.waiting && !change.report) return before;
    const { reason: _previous, ...kept } = row.task;
    row.task = kept;
    const next = this.update(row, change);
    if (!live(next)) this.save();
    return next;
  }

  opening(id: string, patch: Partial<Pick<NativeTask, "state" | "to" | "reason">>): boolean {
    const row = this.row(id);
    if (this.stopped || row.task.state !== "opening") return false;
    this.update(row, patch);
    return true;
  }

  attach(id: string, binding: string, delegation: Delegation, message: string): void {
    const row = this.row(id);
    row.targetHash = digest(binding);
    if (row.task.agent === "agy") this.agyRequests.set(row, digest(delegatedText(message)));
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

  needsFirstRequest(id: string, binding: string): boolean {
    const row = this.row(id);
    return this.agyRequests.has(row) && row.targetHash !== digest(binding);
  }

  report(id: string, by: string, binding: string, report: TaskReport, uploads: readonly WorkerArtifact[] = [],
    first?: { request: string; bindings: (string | null)[] } | null): NativeTask {
    const row = this.row(id);
    const task = row.task;
    const matches = row.targetHash === digest(binding) || (first && this.agyRequests.get(row) === digest(first.request)
      && first.bindings.some(original => original && digest(original) === row.targetHash));
    if (task.to !== by || !matches || !["accepted", "working", "done", "unknown"].includes(task.state)) {
      throw new NativeTaskError("task_target_changed", "Only the originally selected conversation can report this task.");
    }
    if (task.report) {
      if (digest(task.report) !== digest(report)) throw new NativeTaskError("task_reported", "The task already has a report.");
      return task;
    }
    if (uploads.length) {
      if (this.file) writePrivateState(this.artifactPath(id), uploads);
      else this.temporary.set(id, uploads);
    }
    const original = row.targetHash;
    row.targetHash = digest(binding);
    const updated = this.update(row, { report });
    try { this.save(); } catch (error) {
      row.task = task;
      if (original) row.targetHash = original;
      if (uploads.length) this.discardArtifacts(id);
      throw error;
    }
    this.agyRequests.delete(row);
    return updated;
  }
}
