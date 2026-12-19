/**
 * Formal TLA-ts model of `TypingLeases` (`apps/host/terminal/typing-lease.ts`).
 *
 * Imports and exhaustively exercises the production `TypingLeases` class directly
 * (zero duplicated logic, zero AST pin drift) across grants, renewals, revocations,
 * re-entrant socket drops inside `tell`, retire/leave/endPane, unrestricted runtime
 * takeover `fence()` (including mid-revoke!), unsure write outcomes + `fresh()`,
 * synchronous `enter()`, asynchronous `admit()`, and non-deterministic expiry/fence timers.
 *
 * Regression coverage: directly exercises the real concurrency bug caught by `tla-ts`
 * (`request("a") -> admit("typing-b") -> startFence() -> release("a")`), proving that
 * queued revoke waiters re-check `this.fenced` and wait for the fence timer to fire.
 *
 * Bounds:
 * - 1 pane (`"p1"`), 2 connections (`"a" | "b"`, first grant canonicalized to `"a"`),
 *   3 writer kinds (`typing-a`, `typing-b`, `ovis`)
 * - Up to 1 grant cycle (plus 1 renewal & contending `"b"` refusal), 1 write (`syncEnter` or
 *   `asyncAdmit`, with optional re-entrant drop on revoke), 1 unrestricted `fence()`, and
 *   at most 1 concurrent active/waiting write.
 *
 * Traceability: `apps/host/terminal/typing-lease.ts`
 */
import { TypingLeases, type LeaseClock, type Pass } from "../apps/host/terminal/typing-lease.ts";
import type { LeaseServerFrame } from "../packages/protocol/typing-lease.ts";

type Conn = "a" | "b";
type WriterKind = "typing-a" | "typing-b" | "ovis";

const PANE = "p1";

const timers: { kind: "fence" | "expiry"; run: () => void }[] = [];

// Independent oracle state: what each client believes about its lease & what writes are active
const clientLease: Record<Conn, { seq: number; active: boolean; revoking: boolean; retired: boolean }> = {
  a: { seq: 0, active: false, revoking: false, retired: false },
  b: { seq: 0, active: false, revoking: false, retired: false },
};
const waitingWrites: { kind: WriterKind }[] = [];
const activeWrites: { kind: WriterKind; pass: Pass }[] = [];
let fenceActive = false;
let fenceCount = 0;
let pendingUnsure = false;
let grantCount = 0;
let renewCount = 0;
let writeCount = 0;
let violationMsg: string | null = null;
let schedulingKind: "fence" | "expiry" = "expiry";
let dropOnTell: Conn | null = null;

const clock: LeaseClock = {
  now: () => 0,
  after: (_ms: number, run: () => void) => {
    const entry = { kind: schedulingKind, run };
    timers.push(entry);
    return () => {
      const idx = timers.indexOf(entry);
      if (idx >= 0) timers.splice(idx, 1);
    };
  },
};

const leases = new TypingLeases(clock);

function checkGrantSafety(conn: Conn): void {
  const other: Conn = conn === "a" ? "b" : "a";
  if (clientLease[other].active) {
    violationMsg = `Double grant: ${conn} granted while ${other} active`;
  }
  const ownKind: WriterKind = conn === "a" ? "typing-a" : "typing-b";
  for (const w of activeWrites) {
    if (w.kind !== ownKind) {
      violationMsg = `Grant to ${conn} while foreign write ${w.kind} is active`;
    }
  }
  for (const w of waitingWrites) {
    if (w.kind !== ownKind) {
      violationMsg = `Grant to ${conn} while foreign write ${w.kind} is waiting in admit()`;
    }
  }
  if (fenceActive) violationMsg = `Grant to ${conn} while fence is active`;
  if (pendingUnsure) violationMsg = `Grant to ${conn} while pane is unsure`;
}

function checkWriteAdmittedSafety(kind: WriterKind): void {
  const otherConns: Conn[] = kind === "typing-a" ? ["b"] : kind === "typing-b" ? ["a"] : ["a", "b"];
  for (const oc of otherConns) {
    if (clientLease[oc].active) {
      violationMsg = `Write ${kind} admitted while ${oc} has active lease (retired=${String(clientLease[oc].retired)})`;
    }
  }
  if (fenceActive) violationMsg = `Write ${kind} admitted while fenced`;
}

function makeTell(conn: Conn): (frame: LeaseServerFrame) => void {
  return (frame: LeaseServerFrame) => {
    if (frame.type === "lease-grant") {
      checkGrantSafety(conn);
      clientLease[conn] = { seq: frame.seq, active: true, revoking: false, retired: false };
    } else if (frame.type === "lease-revoke") {
      if (clientLease[conn].active && clientLease[conn].seq === frame.seq) {
        clientLease[conn].revoking = true;
      }
      if (dropOnTell === conn) {
        dropOnTell = null;
        leases.leave(conn, PANE);
      }
    } else if (frame.type === "lease-end") {
      if (frame.reason !== "refused" && frame.seq !== undefined && clientLease[conn].seq === frame.seq) {
        if (frame.reason === "expired" || frame.reason === "timeout") {
          clientLease[conn].active = false;
          clientLease[conn].revoking = false;
          clientLease[conn].retired = false;
        } else if (frame.reason === "ended") {
          clientLease[conn].retired = true;
        }
      }
    }
  };
}

// Allocate tell handlers once at module init so JS.tla avoids per-request closure allocation
const TELL: Record<Conn, (frame: LeaseServerFrame) => void> = {
  a: makeTell("a"),
  b: makeTell("b"),
};

function writerOf(kind: WriterKind): { readonly kind: "typing"; readonly connection: string } | { readonly kind: "ovis"; readonly source: "composer" } {
  if (kind === "typing-a") return { kind: "typing", connection: "a" };
  if (kind === "typing-b") return { kind: "typing", connection: "b" };
  return { kind: "ovis", source: "composer" };
}

export const request = (conn: Conn): void => {
  const isRenewal = clientLease[conn].active;
  if (isRenewal) {
    if (renewCount >= 1) return;
  } else {
    // First fresh grant is canonicalized to "a"; "b" may still attempt contending requests while "a" holds
    if (grantCount === 0 && conn === "b") return;
    if (grantCount >= 1 && !clientLease.a.active) return;
  }
  schedulingKind = "expiry";
  leases.request(PANE, conn, TELL[conn]);
  if (isRenewal) renewCount += 1;
  else if (clientLease[conn].active) grantCount += 1;
};

/** @fair */
export const releaseOrAck = (conn: Conn, isAck: boolean): void => {
  const c = clientLease[conn];
  if (!c.active) return;
  if (isAck && !c.revoking) return;
  const seq = c.seq;
  c.active = false;
  c.revoking = false;
  c.retired = false;
  if (isAck) leases.ack(PANE, conn, seq);
  else leases.release(PANE, conn, seq);
};

export const retireLease = (via: "retire" | "leave" | "endPane"): void => {
  const holder: Conn | null = clientLease.a.active ? "a" : clientLease.b.active ? "b" : null;
  if (holder === null || clientLease[holder].retired) return;
  if (via === "retire") leases.retire(PANE, holder, clientLease[holder].seq);
  else if (via === "leave") leases.leave(holder, PANE);
  else leases.endPane(PANE);
};

export const startFence = (): void => {
  if (fenceActive || fenceCount >= 1) return;
  fenceActive = true;
  fenceCount += 1;
  schedulingKind = "fence";
  leases.fence();
};

export const fresh = (): void => {
  if (!pendingUnsure) return;
  pendingUnsure = false;
  leases.fresh(PANE);
};

export const syncEnter = (kind: WriterKind): void => {
  if (writeCount >= 1 || activeWrites.length + waitingWrites.length >= 1) return;
  const pass = leases.enter(PANE, writerOf(kind));
  if (pass === null) return;
  writeCount += 1;
  checkWriteAdmittedSafety(kind);
  activeWrites.push({ kind, pass });
};

export const asyncAdmit = (kind: WriterKind, closeOnRevoke: boolean): void => {
  if (writeCount >= 1 || activeWrites.length + waitingWrites.length >= 1) return;
  const holder: Conn | null = clientLease.a.active ? "a" : clientLease.b.active ? "b" : null;
  if (closeOnRevoke && holder === null) return;
  writeCount += 1;
  if (closeOnRevoke) dropOnTell = holder;
  const entry = { kind };
  waitingWrites.push(entry);
  void leases.admit(PANE, writerOf(kind)).then((pass) => {
    const idx = waitingWrites.indexOf(entry);
    if (idx >= 0) waitingWrites.splice(idx, 1);
    checkWriteAdmittedSafety(kind);
    activeWrites.push({ kind, pass });
  });
  dropOnTell = null;
};

/** @fair */
export const finishWrite = (markUnsure: boolean): void => {
  if (activeWrites.length === 0) return;
  const w = activeWrites.pop()!;
  if (markUnsure) {
    pendingUnsure = true;
    w.pass.unsure();
  } else {
    w.pass.leave();
  }
};

/** @fair */
export const fireTimer = (idx: 0 | 1): void => {
  if (idx >= timers.length) return;
  const t = timers[idx]!;
  timers.splice(idx, 1);
  if (t.kind === "fence") {
    fenceActive = false;
  } else {
    clientLease.a.active = false;
    clientLease.a.revoking = false;
    clientLease.a.retired = false;
    clientLease.b.active = false;
    clientLease.b.revoking = false;
    clientLease.b.retired = false;
  }
  t.run();
};

export const noExclusionViolation = (): boolean => violationMsg === null;
export const atMostOneActiveHolder = (): boolean => !(clientLease.a.active && clientLease.b.active);
export const fenceBlocksOpens = (): boolean =>
  !fenceActive || (!leases.opens(PANE, writerOf("typing-a")) && !leases.opens(PANE, writerOf("ovis")));

const _noWaitingWrites = (): boolean => waitingWrites.length === 0;
void _noWaitingWrites;
/** @leadsTo _noWaitingWrites */
export const waitingWritesEventuallyAdmitted = (): boolean => waitingWrites.length > 0;
