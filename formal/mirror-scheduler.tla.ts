/**
 * Formal TLA-ts model of `MirrorReadScheduler` (`apps/host/terminal/mirror-scheduler.ts`).
 *
 * Imports and exhaustively exercises the production `MirrorReadScheduler` class directly
 * (with `yieldBetweenDispatches: true` via its deterministic `schedule` hook!) across
 * concurrent `enqueue` (normal & urgent), per-pane single-flight coalescing, `promote()`,
 * `cancelQueued()`, `cancel()` (in-flight), deferred drain firing, and async work completion/rejection.
 *
 * Verifies:
 * - `inFlightNeverExceedsCapacity`: `inFlight <= capacity` and matches actual running work callbacks.
 * - `singleFlightPerPaneKey`: never two concurrent in-flight reads for the same pane key.
 * - `cancelledQueuedNeverStarts`: any read cancelled via `cancelQueued()` never runs its work callback.
 * - Temporal (`@leadsTo`): `allWorkEventuallyDrains` — every queued/in-flight read eventually settles
 *   under `@fair` completion & drain scheduling.
 *
 * Bounds: `maxConcurrent = 1`, 2 pane keys (`"p1" | "p2"`, first enqueue starts on `"p1"` by symmetry),
 * up to 2 base enqueues plus a 3rd same-key coalescing enqueue while a read is queued, at most 1 rejection.
 *
 * Traceability: `apps/host/terminal/mirror-scheduler.ts`, `apps/host/terminal/mirror.ts`
 */
import { MirrorReadScheduler, type MirrorReadHandle } from "../apps/host/terminal/mirror-scheduler.ts";

type PaneKey = "p1" | "p2";

let drainCallback: (() => void) | null = null;
const scheduler = new MirrorReadScheduler({
  maxConcurrent: 1,
  yieldBetweenDispatches: true,
  schedule: (run) => {
    drainCallback = run;
    return () => {
      if (drainCallback === run) drainCallback = null;
    };
  },
});

interface ActiveJob {
  readonly key: PaneKey;
  readonly resolve: (val: string) => void;
  readonly reject: (err: Error) => void;
}

interface TrackedHandle {
  readonly key: PaneKey;
  readonly handle: MirrorReadHandle<string>;
  urgent: boolean;
  cancelledBeforeStart: boolean;
  started: boolean;
}

const inFlight: ActiveJob[] = [];
const handles: TrackedHandle[] = [];
let totalEnqueued = 0;
let failedOnce = false;
let controlUsed = false;
let violated: string | null = null;

function removeHandle(rec: TrackedHandle): void {
  const idx = handles.indexOf(rec);
  if (idx >= 0) handles.splice(idx, 1);
}

export const enqueue = (key: PaneKey, urgent: boolean): void => {
  // Symmetry: first enqueue always targets "p1" (normal) to avoid duplicate p1/p2 mirror branches.
  if (totalEnqueued === 0 && (key !== "p1" || urgent)) return;
  if (totalEnqueued >= 3) return;
  // 3rd enqueue specifically exercises same-key coalescing onto an already-queued read.
  if (totalEnqueued === 2) {
    const queued = handles.find((h) => !h.started);
    if (!queued || queued.key !== key) return;
  }
  totalEnqueued += 1;
  let rec!: TrackedHandle;
  const handle = scheduler.enqueue<string>(
    () =>
      new Promise<string>((resolve, reject) => {
        rec.started = true;
        if (rec.cancelledBeforeStart) {
          violated = `Read on ${key} started after cancelQueued() returned true`;
        }
        if (inFlight.length >= scheduler.capacity) {
          violated = `Concurrency exceeded capacity=${String(scheduler.capacity)} when starting ${key}`;
        }
        if (inFlight.some((j) => j.key === key)) {
          violated = `Duplicate in-flight read started for pane ${key}`;
        }
        inFlight.push({ key, resolve, reject });
      }),
    { key, urgent },
  );
  rec = { key, handle, urgent, cancelledBeforeStart: false, started: false };
  handles.push(rec);
  void handle.promise.then(
    () => { removeHandle(rec); },
    () => { removeHandle(rec); },
  );
};

/** @fair */
export const runDrain = (): void => {
  if (drainCallback === null) return;
  const fn = drainCallback;
  drainCallback = null;
  fn();
};

/** @fair */
export const finishRunning = (succeed: boolean): void => {
  if (inFlight.length === 0) return;
  if (!succeed && failedOnce) return;
  if (!succeed) failedOnce = true;
  const job = inFlight.shift()!;
  if (succeed) job.resolve("screen");
  else job.reject(new Error("read failed"));
};

export const cancelOrPromote = (action: "cancel-queued" | "cancel-inflight" | "promote"): void => {
  if (controlUsed) return;
  if (action === "cancel-inflight") {
    const rec = handles.find((h) => h.started);
    if (!rec) return;
    controlUsed = true;
    rec.handle.cancel();
    return;
  }
  const rec = handles.find((h) => !h.started);
  if (!rec) return;
  if (action === "cancel-queued") {
    controlUsed = true;
    if (rec.handle.cancelQueued()) rec.cancelledBeforeStart = true;
  } else if (!rec.urgent) {
    controlUsed = true;
    if (rec.handle.promote()) rec.urgent = true;
  }
};

export const schedulerInvariants = (): boolean =>
  violated === null
  && scheduler.inFlight <= scheduler.capacity
  && scheduler.inFlight === inFlight.length;

const _drained = (): boolean => scheduler.inFlight === 0 && scheduler.queued === 0 && inFlight.length === 0;
void _drained;
/** @leadsTo _drained */
export const allWorkEventuallyDrains = (): boolean => scheduler.inFlight > 0 || scheduler.queued > 0;
