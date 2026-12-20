/**
 * Formal TLA-ts model of browser WebSocket submit / insert / probe / lease gating
 * (`apps/web/src/lib/wsState.ts` + `apps/web/src/lib/wsSubmit.ts`).
 *
 * Imports and drives production `SocketState`, `submit`, `insert`, `resolveRequest`, and
 * `settleSubmits` directly, verifying safety across async `featuresSeen` + `probeSettled`
 * awaits, role switches (`interact <-> observe`), input-lease changes, legacy bridges without
 * `submit`/`agent-only`, and disconnect settlement.
 *
 * Bounds:
 * - 1 pane (`"p1"`), 1 active operation at a time (up to 2 total ops), 1 deterministic feature/probe gate.
 *
 * Traceability: `apps/web/src/lib/wsState.ts`, `apps/web/src/lib/wsSubmit.ts`, `apps/web/src/lib/wsInput.ts`
 */
import type { ClientMessage, ServerFeature } from "../packages/protocol/protocol.ts";
import type { OvisChannel } from "../packages/sdk/channel.ts";
import { SocketState, type SocketPorts } from "../apps/web/src/lib/wsState.ts";
import { DISCONNECTED, insert, matchesRequest, resolveRequest, settleSubmits, submit } from "../apps/web/src/lib/wsSubmit.ts";

// Shim browser `window.setTimeout` for Node/JS.tla without firing spurious real timers
const scheduledTimeouts: (() => void)[] = [];
(globalThis as Record<string, unknown>)["window"] = {
  setTimeout: (fn: () => void, _ms: number) => {
    scheduledTimeouts.push(fn);
    return scheduledTimeouts.length;
  },
};

const PANE = "p1";
const conn = new SocketState();
const fakeChannel = {} as OvisChannel;
conn.socket = fakeChannel;
conn.inputReady.add(PANE);

let resolveFeatures: (() => void) | null = null;
let resolveProbe: ((ok: boolean) => void) | null = null;
let probeAlive = true;
let connected = true;
let leaseVersion = 1;
let inFlightOp = false;
let opCount = 0;
let currentOpKind: "none" | "submit-agent-only" | "submit-plain" | "insert" = "none";
let insertLeaseAtStart = 0;
let violationMsg: string | null = null;

function armGates(): void {
  conn.featuresSeen = new Promise<void>((resolve) => { resolveFeatures = resolve; });
}
armGates();

const ports: SocketPorts = {
  trace: { record: () => {} } as unknown as SocketPorts["trace"],
  connected: () => connected,
  probing: () => resolveProbe !== null,
  rawSend: (msg: ClientMessage) => {
    // Safety checks right at the wire send boundary!
    if (conn.mode === "observe") {
      violationMsg = `Transmitted ${msg.type} while in observe mode`;
    }
    if (!probeAlive) {
      violationMsg = `Transmitted ${msg.type} after probe failed`;
    }
    if (!conn.featuresKnown) {
      violationMsg = `Transmitted ${msg.type} while featuresKnown=false`;
    }
    if (currentOpKind === "submit-agent-only" && msg.type === "input") {
      violationMsg = "agentOnly submit downgraded to raw terminal input";
    }
    if (currentOpKind === "insert" && leaseVersion !== insertLeaseAtStart) {
      violationMsg = "insert transmitted after inputLease changed";
    }
  },
  // the pane frames a resume may deliver late: a submit or an insert never goes this way
  send: (msg: ClientMessage) => {
    violationMsg = `${msg.type} went through send(), which keeps frames for a resume`;
    return false;
  },
  emit: () => {},
  changeLease: () => { leaseVersion += 1; },
  inputLease: () => `lease-${String(leaseVersion)}`,
  accountOpensAll: () => false,
  endProbe: () => {},
  probe: () => {},
  probeSettled: () => new Promise<boolean>((resolve) => { resolveProbe = resolve; }),
  attach: () => {},
  takesKey: () => connected && conn.mode === "interact",
  canQueueMessages: () => conn.features.has("submit"),
  canHoldMessages: () => conn.features.has("submit"),
  sendInput: () => true,
};

function trackOp(p: ReturnType<typeof submit>, kind: typeof currentOpKind): void {
  if (p === null) return;
  inFlightOp = true;
  currentOpKind = kind;
  void p.then(() => {
    inFlightOp = false;
    currentOpKind = "none";
  });
}

export const startSubmit = (agentOnly: boolean): void => {
  if (inFlightOp || opCount >= 2 || !connected) return;
  opCount += 1;
  const p = submit(conn, ports, PANE, "hello", "hello", false, "immediate", undefined, false, undefined, undefined, agentOnly);
  trackOp(p, agentOnly ? "submit-agent-only" : "submit-plain");
};

export const startInsert = (): void => {
  if (inFlightOp || opCount >= 2 || !connected) return;
  opCount += 1;
  insertLeaseAtStart = leaseVersion;
  const p = insert(conn, ports, PANE, "draft");
  trackOp(p, "insert");
};

export const deliverFeatures = (mode: "none" | "legacy-no-submit" | "full"): void => {
  if (resolveFeatures === null) return;
  const done = resolveFeatures;
  resolveFeatures = null;
  if (mode === "none") {
    // Simulates FEATURES_WAIT_MS timeout without features arriving
    done();
    return;
  }
  conn.featuresKnown = true;
  const feats: ServerFeature[] = mode === "full" ? ["submit", "agent-only", "terminal-insert"] : [];
  conn.features = new Set(feats);
  done();
};

export const finishProbe = (ok: boolean): void => {
  if (resolveProbe === null) return;
  const done = resolveProbe;
  resolveProbe = null;
  probeAlive = ok;
  done(ok);
};

export const switchToObserve = (): void => {
  if (conn.mode === "observe") return;
  conn.mode = "observe";
};

export const bumpInputLease = (): void => {
  if (leaseVersion >= 2) return;
  leaseVersion += 1;
};

export const ackOrDisconnect = (ack: boolean): void => {
  if (conn.submits.size === 0) return;
  if (ack) {
    const id = conn.nextSubmit - 1;
    const req = conn.requests.get(id);
    if (req && !matchesRequest(conn, id, req.type, req.paneId)) {
      violationMsg = `matchesRequest rejected valid in-flight id=${String(id)}`;
    }
    resolveRequest(conn, ports, id, { ok: true });
  } else {
    connected = false;
    settleSubmits(conn, DISCONNECTED);
  }
};

export const safetyInvariants = (): boolean => violationMsg === null;
export const submitsAndRequestsMatch = (): boolean => conn.submits.size === conn.requests.size;
export const actionsDrainedWhenIdle = (): boolean => inFlightOp || conn.actions.size === 0;
