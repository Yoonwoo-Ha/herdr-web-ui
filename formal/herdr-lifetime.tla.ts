/**
 * Formal TLA-ts model of `HerdrLifetime` (`apps/host/herdr-host/herdr-lifetime.ts`).
 *
 * Imports and exhaustively drives the production `HerdrLifetime` class directly (with its
 * optional deterministic `newEpoch` DI seam) across anonymous (`null`) startup, daemon
 * identification, daemon replacement (`h1 -> h2`), checkpoints, `frameBatch()` re-entrant
 * sampling, registered map/set resets, and `store()` instance retirement.
 *
 * Verifies:
 * - `checkpointInvalidatedAfterReplace`: any checkpoint captured under an earlier daemon
 *   identity returns `current() === false` once a different daemon identity is observed.
 * - `anonymousNotBaseline`: transitioning from `null` to `"h1"` triggers a fresh epoch and resets stores.
 * - `retiredStoreNeverCurrent`: replaced `store()` instances are stopped and report `current() === false`.
 * - `frameBatchSeesConsistentIdentity`: nested `observe()` calls inside one `frameBatch` delivery
 *   see the batch's sampled identity even if the underlying `identify()` changes mid-delivery.
 *
 * Bounds: 2 daemon IDs (`"h1" | "h2"`) + `null`, up to 2 daemon switches, up to 2 checkpoints, 1 store.
 *
 * Traceability: `apps/host/herdr-host/herdr-lifetime.ts`
 */
import { HerdrLifetime } from "../apps/host/herdr-host/herdr-lifetime.ts";

type DaemonId = "h1" | "h2" | null;

let currentDaemon: DaemonId = null;
let epochSeq = 0;
let switches = 0;
let resets = 0;
let violationMsg: string | null = null;

const lifetime = new HerdrLifetime(
  () => currentDaemon,
  () => `e${String(++epochSeq)}`,
);

const trackedMap = lifetime.map<string, string>();
lifetime.onReplace(() => { resets += 1; });

interface StoreInst {
  readonly id: number;
  readonly current: () => boolean;
  stopped: boolean;
}

let storeSeq = 0;
const stores: StoreInst[] = [];
let activeStore: StoreInst = lifetime.store<StoreInst>(
  (current) => {
    const inst: StoreInst = { id: ++storeSeq, current, stopped: false };
    stores.push(inst);
    return inst;
  },
  (next) => { activeStore = next; },
  (old) => { old.stopped = true; },
);

const checkpoints: { identity: DaemonId; epoch: string; check: () => boolean }[] = [];

export const switchDaemon = (next: DaemonId): void => {
  if (next === currentDaemon || switches >= 2) return;
  switches += 1;
  currentDaemon = next;
};

export const observeNow = (): void => {
  const beforeKnown = lifetime.known;
  const beforeEpoch = lifetime.epoch;
  const beforeResets = resets;
  const observed = lifetime.observe();
  if (observed !== currentDaemon) {
    violationMsg = `observe() returned ${String(observed)}, expected ${String(currentDaemon)}`;
  }
  if (currentDaemon !== null && currentDaemon !== beforeKnown) {
    if (lifetime.epoch === beforeEpoch) violationMsg = "Daemon change did not advance epoch";
    if (resets !== beforeResets + 1) violationMsg = "Daemon change did not trigger onReplace reset";
    if (trackedMap.size !== 0) violationMsg = "Daemon change did not clear registered map";
  }
  if (currentDaemon === null && lifetime.epoch !== beforeEpoch) {
    violationMsg = "Anonymous null observation unexpectedly advanced epoch";
  }
};

export const writeMapEntry = (): void => {
  if (trackedMap.has("p1")) return;
  trackedMap.set("p1", "working");
};

export const takeCheckpoint = (): void => {
  if (checkpoints.length >= 2) return;
  const cp = lifetime.checkpoint();
  checkpoints.push({ identity: cp.identity as DaemonId, epoch: lifetime.epoch, check: cp.current });
};

export const runFrameBatch = (flipMidBatch: boolean): void => {
  const batch = lifetime.frameBatch();
  let firstSeen: string | null = null;
  let secondSeen: string | null = null;
  batch(() => {
    firstSeen = lifetime.observe();
    if (flipMidBatch && switches < 2) {
      const next: DaemonId = currentDaemon === "h1" ? "h2" : "h1";
      switches += 1;
      currentDaemon = next;
    }
    secondSeen = lifetime.observe();
  });
  if (firstSeen !== secondSeen) {
    violationMsg = `frameBatch saw inconsistent identities: ${String(firstSeen)} vs ${String(secondSeen)}`;
  }
};

export const verifyRetirementsAndCheckpoints = (): void => {
  // Check retired stores and stale checkpoints in an action (calling `current()`/`check()` invokes `observe()`).
  for (const s of stores) {
    if (s !== activeStore) {
      if (!s.stopped) violationMsg = `Retired store ${String(s.id)} was not stopped`;
      if (s.current()) violationMsg = `Retired store ${String(s.id)} still reported current=true`;
    }
  }
  for (const cp of checkpoints) {
    if (lifetime.known !== null && (cp.identity !== lifetime.known || cp.epoch !== lifetime.epoch)) {
      if (cp.check()) violationMsg = `Stale checkpoint (${String(cp.identity)}/${cp.epoch}) reported current=true`;
    }
  }
};

export const noLifetimeViolation = (): boolean => violationMsg === null;

export const retiredStoresStopped = (): boolean => {
  for (const s of stores) {
    if (s !== activeStore && !s.stopped) return false;
  }
  return true;
};
