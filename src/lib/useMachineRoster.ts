import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { pcHeld } from "./relay/newPcHere.ts";
import type { DevicePairedEvent, DeviceRemovedEvent, Machine, MachineEvent, PendingKey, RelayPairingRequest } from "../../shared/machines.ts";
import type { ServerMessage } from "../../shared/protocol.ts";
import { ApiError, authenticate, fetchMachines, observePaneSessions, paneSessionEvents, paneSessionsMoving, verifySourceBoot } from "./api.ts";
import { passingFolder, recentDirectories } from "./recent-directories.ts";
import { keepRosterFeed } from "./rosterFeed.ts";
import { MachineSessionRegistry } from "./machineSession.ts";
import { receiveSeen } from "./seenFinishes.ts";
import { withPairedNotice } from "./pairedNotices.ts";
import { takeAuthTokenFromUrl } from "./authLink.ts";
import { machineWithPaneStatus } from "./snapshot.ts";
import { currentOtherPcs, otherPcServer, pageRoster, useOtherPcRows, withOtherPcs } from "./relay/otherPcs.ts";
import { setAgentRowTokens } from "./agentRowTokens.ts";
import { stateWatch } from "./agentStateWatch.ts";
import { SnapshotRequests } from "./snapshotRequests.ts";
import { ReorderCoordinator } from "./workspaceOrder.ts";
import type { AppLink } from "./deepLink.ts";
import type { TerminalPeek } from "./terminalPeek.ts";
import type { NotificationTarget } from "./notificationTarget.ts";
import type { SelectionMark } from "./selectionMark.ts";
import { otherTargets, type SplitState } from "./split.ts";
import { deviceInUse, followsHerdrFocus, movingHerdrFocusOn } from "./followFocus.ts";
import { pruneWaitingSends } from "./sentWaiting.ts";
import { paneLifetimes } from "./paneLifetime.ts";
import { displayPaneTitle } from "../components/Sidebar.tsx";
import { useHeaderConnection, type HeaderConnection } from "./headerConnection.ts";
import { CarrierDownError, getTransport } from "./transport.ts";
import type { usePreferencesSync } from "./preferencesSync.ts";
import type { useAlertSignals } from "./useAlertSignals.ts";

const POLL_MS = 5000;
/** A roster read that failed only because the relay carrier is reconnecting stays quiet this long before the card. */
export const CARRIER_GRACE_MS = 10_000;
const STREAM_BACKSTOP_MS = 30_000;
type RosterStreamUpdate = "opened" | "lost" | "closed" | Machine[];

export interface RosterLink { open: boolean; before: boolean }

export function rosterLinkAfter(link: RosterLink, update: RosterStreamUpdate): RosterLink {
  if (Array.isArray(update)) return link;
  if (update === "opened") return link.open ? link : { open: true, before: true };
  return link.open ? { open: false, before: link.before } : link;
}

/**
 * Structural equality for JSON-shaped roster/health records (plain objects, arrays, primitives,
 * treating omitted and `undefined` object fields as equal without allocating `JSON.stringify`).
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b);
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;
  if (aIsArray) {
    const arrA = a as readonly unknown[];
    const arrB = b as readonly unknown[];
    if (arrA.length !== arrB.length) return false;
    for (let i = 0; i < arrA.length; i += 1) {
      if (!sameData(arrA[i], arrB[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  let countA = 0;
  for (const key in objA) {
    if (!Object.prototype.hasOwnProperty.call(objA, key)) continue;
    const valA = objA[key];
    if (valA === undefined) continue;
    countA += 1;
    if (!Object.prototype.hasOwnProperty.call(objB, key) || !Object.prototype.propertyIsEnumerable.call(objB, key)) return false;
    if (!sameData(valA, objB[key])) return false;
  }
  let countB = 0;
  for (const key in objB) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) continue;
    if (objB[key] !== undefined) countB += 1;
  }
  return countA === countB;
}
type PaneStatus = Extract<ServerMessage, { type: "pane-status" }>;

const RECOVERY_DROPS = 2;
const RECOVERY_HELD = 64;
interface Recovering { entered: number; dropped: number; held: { told: number; message: PaneStatus }[] }

const REFETCH_DEBOUNCE_MS = 500;
const HIDDEN_PANE_STATUS_BATCH_MS = 250;

export function useRosterState(desktopDrive = false) {
  const [machineSessions] = useState(() => new MachineSessionRegistry());
  useEffect(() => () => machineSessions.closeAll(), [machineSessions]);
  const [roster, setMachines] = useState<Machine[]>([]);
  const others = useOtherPcRows();
  // Keep the wire roster intact. Every view in the own desktop window sees these PCs as driving.
  const machines = useMemo<Machine[]>(() => {
    const own: Machine[] = desktopDrive && roster.some((pc) => pc.own_window_drives === true && pc.view_only === true)
      ? roster.map((pc) => {
        if (pc.own_window_drives !== true || pc.view_only !== true) return pc;
        const { view_only, ...driving } = pc;
        return driving;
      }) : roster;
    if (others.length === 0) return own;
    // a PC the page's PC only lets this device watch is listed once, as the tree this device opens itself
    const trees = new Set(others.map((pc) => pc.server_id));
    return [...own.filter((pc) => !(pc.view_only === true && trees.has(pc.relay?.server_id ?? pc.server_id ?? ""))), ...others];
  }, [desktopDrive, roster, others]);
  const [machineRosterLoaded, setMachineRosterLoaded] = useState(false);
  return { machineSessions, machines, setMachines, machineRosterLoaded, setMachineRosterLoaded };
}

/**
 * Signing out closes every socket, as unmounting the sessions provider did: one kept open would
 * carry its old authority behind the sign-in gate and be reused by the next sign-in.
 */
export function useCloseSessionsWhenLocked(machineSessions: Pick<MachineSessionRegistry, "closeAll">, locked: boolean | null): void {
  useEffect(() => { if (locked) machineSessions.closeAll(); }, [machineSessions, locked]);
}

export function useRecentFolderMemory({ machines }: { machines: Machine[] }) {
  useEffect(() => {
    for (const machine of machines) {
      if (machine.state !== "connected" || !machine.snapshot) continue;
      const linked = machine.snapshot.workspaces.filter((workspace) => workspace.worktree?.is_linked_worktree);
      const inLinked = new Set(linked.map((workspace) => workspace.workspace_id));
      const worktrees = linked.map((workspace) => workspace.worktree!.checkout_path);
      recentDirectories.remember(machine.id, machine.snapshot.panes
        .filter((pane) => !pane.restore_error && !inLinked.has(pane.workspace_id) && !(pane.cwd && passingFolder(pane.cwd, worktrees)))
        .map((pane) => pane.cwd).reverse());
    }
  }, [machines]);
}

export function useMachinesRef({ machines }: { machines: Machine[] }) {
  const machinesRef = useRef(machines); machinesRef.current = machines;
  return { machinesRef };
}

export function useRosterError() {
  const [error, setError] = useState<string | null>(null);
  // when the roster last failed on a relay carrier that stayed down CARRIER_GRACE_MS (epoch ms): told beside the PC's
  // own row, not as the list's error, since the PC never saw those reads
  const [carrierLost, setCarrierLost] = useState<number | null>(null);
  return { error, setError, carrierLost, setCarrierLost };
}

export function useRefetchTimer() {
  const refetchTimer = useRef<number | null>(null);
  return { refetchTimer };
}

const localConnectedIn = (machines: readonly Machine[]): boolean => machines.some((machine) => machine.id === "local" && machine.state === "connected");

export function useRosterLoader({ locked, healthFailing, rosterIn, setMachines, setMachineRosterLoaded, setError, setCarrierLost, setLocked, loadHealth, lockedRef, refetchTimer }: {
  locked: boolean | null;
  healthFailing: boolean;
  rosterIn: () => void;
  setMachines: Dispatch<SetStateAction<Machine[]>>;
  setMachineRosterLoaded: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setCarrierLost: Dispatch<SetStateAction<number | null>>;
  setLocked: Dispatch<SetStateAction<boolean | null>>;
  loadHealth: () => Promise<void>;
  lockedRef: RefObject<boolean | null>;
  refetchTimer: RefObject<number | null>;
}) {
  const snapshotRequests = useRef(new SnapshotRequests());
  const stream = useRef({ open: false, localConnected: false });
  const polling = useRef<((readNow: boolean) => void) | null>(null);
  const [link, setLink] = useState<RosterLink>({ open: false, before: false });
  // reads failed on a reconnecting carrier: the header says Reconnecting, and the PC's row waits CARRIER_GRACE_MS from
  // the first of them (`timer` null once the row says it); the carrier's return reads again at once
  const carrierDown = useRef<{ timer: number | null } | null>(null);
  const carrierBack = useCallback(() => {
    if (carrierDown.current?.timer != null) window.clearTimeout(carrierDown.current.timer);
    carrierDown.current = null;
    setCarrierLost(null);
    // a state setter, like setError in read: it never changes, and the reads that depend on this must not either
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const rosterConnection: HeaderConnection = useHeaderConnection({ scope: "roster", reportedBy: "roster", connected: link.open, connectedBefore: link.before, outputStopped: false });
  const onRosterStream = useCallback((update: RosterStreamUpdate) => {
    setLink((previous) => rosterLinkAfter(previous, update));
    // a roster pushed over the carrier proves it is back, though no read has got through: on a busy PC the PC's own
    // news overtakes every read (SnapshotRequests), and the lost carrier would be told on long after its return
    if (Array.isArray(update)) { stateWatch.pushed(); carrierBack(); }
    else stateWatch.subscription(update);
    const previous = stream.current.open && stream.current.localConnected;
    if (Array.isArray(update)) stream.current.localConnected = localConnectedIn(update);
    // Every opening, a switch from SSE to the terminal socket included, waits for its own first
    // roster (each subscription sends one at once) rather than trusting the last transport's.
    else if (update === "opened") stream.current = { open: true, localConnected: false };
    else stream.current = { open: false, localConnected: false };
    const slow = stream.current.open && stream.current.localConnected;
    const reread = update === "opened" && carrierDown.current !== null;
    // Repeated pushed rosters must not postpone the backstop.
    if (previous !== slow || reread) polling.current?.((!slow || reread) && lockedRef.current !== true);
  }, [carrierBack]);
  const healthFailingRef = useRef(healthFailing);
  useEffect(() => {
    if (healthFailingRef.current === healthFailing) return;
    healthFailingRef.current = healthFailing;
    polling.current?.(false);
  }, [healthFailing]);
  useEffect(() => {
    if (locked !== true) return;
    stream.current = { open: false, localConnected: false };
    polling.current?.(true);
  }, [locked]);
  const loadRef = useRef<() => Promise<void>>(async () => {});
  const [reorderCoordinator] = useState(() => new ReorderCoordinator({ verify: verifySourceBoot, onSettled: () => void loadRef.current() }));
  const recovery = useRef({ machines: new Map<string, Recovering>(), told: new Map<string, number>() });
  const read = useCallback(async (full: boolean) => {
    const started = reorderCoordinator.loadStarted();
    const asked = stateWatch.asked();
    const readAfter = paneSessionEvents();
    const toldBefore = new Map(recovery.current.told);
    try {
      await snapshotRequests.current.read(() => fetchMachines(undefined, full).then(pageRoster), (next) => {
        paneLifetimes.observe(next, displayPaneTitle);
        pruneWaitingSends(next);
        observePaneSessions(next, readAfter);
        if (stream.current.localConnected && !localConnectedIn(next)) {
          stream.current.localConnected = false;
          polling.current?.(false);
        }
        reorderCoordinator.roster(withOtherPcs(next), { kind: "load", started });
        for (const machine of next) recovery.current.machines.delete(machine.id);
        setMachines((previous) => sameData(previous, next) ? previous : next);
        rosterIn();
        stateWatch.read(asked);
        setMachineRosterLoaded(true);
        carrierBack();
        setError(null); setLocked(false);
      }, full ? (next) => {
        // A PC whose own messages keep overtaking its reads would never recover: after RECOVERY_DROPS such
        // reads, the next one begun in this recovery is applied anyway, with the pane statuses that came while
        // it was out on top
        const { machines: waiting, told } = recovery.current;
        const recovered = next.flatMap((machine) => {
          const recovering = waiting.get(machine.id);
          if (!recovering) return [];
          const before = toldBefore.get(machine.id) ?? 0;
          if ((told.get(machine.id) ?? 0) !== before && (recovering.dropped < RECOVERY_DROPS || before < recovering.entered)) {
            recovering.dropped++;
            return [];
          }
          waiting.delete(machine.id);
          return [recovering.held.filter((held) => held.told > before).reduce((shown, held) => machineWithPaneStatus(shown, held.message), machine)];
        });
        if (recovered.length === 0) return;
        paneLifetimes.observe(recovered, displayPaneTitle);
        pruneWaitingSends(recovered);
        observePaneSessions(recovered, readAfter);
        setMachines((previous) => previous.map((machine) => recovered.find((read) => read.id === machine.id) ?? machine));
      } : undefined);
    }
    catch (err) {
      if (err instanceof ApiError && err.status === 401) { setLocked(true); return; }
      // an account-joined device on a PC from before it answered this read: the roster comes over the socket alone
      if (err instanceof ApiError && err.status === 403 && err.code === "local_only") { carrierBack(); setError(null); return; }
      if (err instanceof CarrierDownError) {
        if (carrierDown.current?.timer === null) setCarrierLost(Date.now());
        carrierDown.current ??= { timer: window.setTimeout(() => {
          if (carrierDown.current) carrierDown.current.timer = null;
          setCarrierLost(Date.now());
        }, CARRIER_GRACE_MS) };
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [rosterIn, reorderCoordinator, carrierBack]);
  const load = useCallback(() => read(false), [read]);
  loadRef.current = load;

  useEffect(() => {
    const tick = (): void => {
      if (document.visibilityState === "hidden") return;
      void loadHealth();
      // a locked tab only watches health, so a token entered in another tab still unlocks it
      if (lockedRef.current !== true) void load();
    };
    let timer = 0;
    let disposed = false;
    const schedule = (readNow: boolean): void => {
      window.clearInterval(timer);
      if (readNow) tick();
      const slow = lockedRef.current !== true && !healthFailingRef.current && stream.current.open && stream.current.localConnected;
      timer = window.setInterval(tick, slow ? STREAM_BACKSTOP_MS : POLL_MS);
    };
    void (async (): Promise<void> => {
      // a bookmarked `#auth=<token>` link unlocks without typing; the fragment is
      // stripped before anything renders, and a stale token falls through to the
      // gate the first health check mounts
      const linkToken = takeAuthTokenFromUrl();
      if (linkToken !== null) await authenticate(linkToken).catch(() => undefined);
      if (disposed) return;
      polling.current = schedule;
      schedule(true);
    })();
    const onVisible = (): void => {
      if (document.visibilityState === "visible" && !disposed) schedule(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      polling.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, loadHealth]);

  const refetchWanted = useRef({ full: false, plain: false });
  const scheduleRefetch = useCallback((full = false) => {
    refetchWanted.current[full ? "full" : "plain"] = true;
    if (refetchTimer.current !== null) return;
    refetchTimer.current = window.setTimeout(() => {
      refetchTimer.current = null;
      const wanted = refetchWanted.current;
      refetchWanted.current = { full: false, plain: false };
      const fullRead = wanted.full && recovery.current.machines.size > 0;
      if (lockedRef.current !== true && (fullRead || wanted.plain)) void read(fullRead);
    }, REFETCH_DEBOUNCE_MS);
  }, [read]);

  useEffect(() => () => {
    if (refetchTimer.current !== null) window.clearTimeout(refetchTimer.current);
    carrierBack();
  }, [carrierBack]);
  return { snapshotRequests, recovery, reorderCoordinator, load, scheduleRefetch, onRosterStream, rosterConnection };
}

export function useRosterEvents({ onPaneMoved, machineSessions, locked, onRosterStream, receivePreferencesRef, snapshotRequests, recovery, onRoster, reorderCoordinator, setMachines, rosterIn, setMachineRosterLoaded, machinesRef, onPaneStatus, onPaneExited, onTerminalsLost, followFocusRef, selectionRef, splitShownRef, splitRef, pendingLink, selectionHint, setSelectedPaneId, setNotificationViewTarget, setTerminalPeek, setAutoSelected, scheduleRefetch, preferencesResubscribedRef, preferencesDisconnectedRef, preferencesClosedRef, dropIn, chime, setPairedNotices, setRelayPairings, setRemovedNotices, setPendingKeys, getTakeNotificationTargetRef }: {
  machineSessions: MachineSessionRegistry;
  locked: boolean | null;
  onRosterStream: (update: RosterStreamUpdate) => void;
  receivePreferencesRef: RefObject<ReturnType<typeof usePreferencesSync>["receive"]>;
  snapshotRequests: RefObject<SnapshotRequests>;
  recovery: RefObject<{ machines: Map<string, Recovering>; told: Map<string, number> }>;
  onRoster: ReturnType<typeof useAlertSignals>["onRoster"];
  reorderCoordinator: ReorderCoordinator;
  setMachines: Dispatch<SetStateAction<Machine[]>>;
  rosterIn: () => void;
  setMachineRosterLoaded: Dispatch<SetStateAction<boolean>>;
  machinesRef: RefObject<Machine[]>;
  onPaneStatus: ReturnType<typeof useAlertSignals>["onPaneStatus"];
  onPaneExited: ReturnType<typeof useAlertSignals>["onPaneExited"];
  onTerminalsLost: ReturnType<typeof useAlertSignals>["onTerminalsLost"];
  /** herdr moved a pane of a PC under a new ID (the server's pane-moved, #1503) */
  onPaneMoved: (machineId: string, from: string, to: string) => void;
  followFocusRef: RefObject<boolean>;
  selectionRef: RefObject<SelectionMark>;
  splitShownRef: RefObject<boolean>;
  splitRef: RefObject<SplitState | null>;
  pendingLink: RefObject<AppLink | null>;
  selectionHint: RefObject<{ machine: string; pane: string; workspace: string } | null>;
  setSelectedPaneId: Dispatch<SetStateAction<string | null>>;
  setNotificationViewTarget: Dispatch<SetStateAction<NotificationTarget | null>>;
  setTerminalPeek: Dispatch<SetStateAction<TerminalPeek | null>>;
  setAutoSelected: Dispatch<SetStateAction<boolean>>;
  scheduleRefetch: (full?: boolean) => void;
  preferencesResubscribedRef: RefObject<ReturnType<typeof usePreferencesSync>["resubscribed"]>;
  preferencesDisconnectedRef: RefObject<ReturnType<typeof usePreferencesSync>["disconnected"]>;
  preferencesClosedRef: RefObject<ReturnType<typeof usePreferencesSync>["closed"]>;
  dropIn: ReturnType<typeof useAlertSignals>["dropIn"];
  chime: ReturnType<typeof useAlertSignals>["chime"];
  setPairedNotices: Dispatch<SetStateAction<readonly DevicePairedEvent[]>>;
  /** the devices waiting for this PC's screen (S2-34), as the PC lists them after each change */
  setPendingKeys: (pending: readonly PendingKey[]) => void;
  setRelayPairings: Dispatch<SetStateAction<readonly RelayPairingRequest[]>>;
  setRemovedNotices: Dispatch<SetStateAction<readonly DeviceRemovedEvent[]>>;
  getTakeNotificationTargetRef: () => RefObject<(target: NotificationTarget) => void>;
}) {
  useCloseSessionsWhenLocked(machineSessions, locked);
  // The local socket watches every PC, even when no terminal is selected; older servers use SSE.
  useEffect(() => {
    if (locked !== false) return;
    let pendingStatuses: Array<{ machineId: string; message: PaneStatus }> = [];
    let statusFrame: number | null = null;
    let statusTimer: number | null = null;
    let statusBatchHidden = false;
    const pageHidden = (): boolean => document.hidden === true || document.visibilityState === "hidden";
    const cancelStatusFlush = (): void => {
      if (statusFrame !== null) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(statusFrame);
        statusFrame = null;
      }
      if (statusTimer !== null) {
        window.clearTimeout(statusTimer);
        statusTimer = null;
      }
      statusBatchHidden = false;
    };
    const applyPendingToMachine = (machine: Machine): Machine => {
      let shown = machine;
      for (const item of pendingStatuses) {
        if (item.machineId === machine.id) shown = machineWithPaneStatus(shown, item.message);
      }
      return shown;
    };
    const flushPaneStatuses = (): void => {
      cancelStatusFlush();
      if (pendingStatuses.length === 0) return;
      const batch = pendingStatuses;
      pendingStatuses = [];
      const byMachine = new Map<string, PaneStatus[]>();
      for (const item of batch) {
        let updates = byMachine.get(item.machineId);
        if (updates === undefined) {
          updates = [];
          byMachine.set(item.machineId, updates);
        }
        updates.push(item.message);
      }
      setMachines((list) => {
        let changed = false;
        const next = list.map((m) => {
          const updates = byMachine.get(m.id);
          if (updates === undefined) return m;
          let shown = m;
          for (const msg of updates) shown = machineWithPaneStatus(shown, msg);
          if (shown !== m) changed = true;
          return shown;
        });
        return changed ? next : list;
      });
    };
    const schedulePaneStatusFlush = (): void => {
      if (statusFrame !== null || statusTimer !== null) return;
      if (pageHidden()) {
        statusBatchHidden = true;
        statusTimer = window.setTimeout(flushPaneStatuses, HIDDEN_PANE_STATUS_BATCH_MS);
      } else if (typeof requestAnimationFrame === "function") {
        statusFrame = requestAnimationFrame(flushPaneStatuses);
      } else {
        flushPaneStatuses();
      }
    };
    const onVisibilityChange = (): void => {
      if (pendingStatuses.length === 0) return;
      if (!pageHidden() && statusBatchHidden) {
        flushPaneStatuses();
      } else if (pageHidden() && statusFrame !== null) {
        cancelStatusFlush();
        statusBatchHidden = true;
        statusTimer = window.setTimeout(flushPaneStatuses, HIDDEN_PANE_STATUS_BATCH_MS);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const onMessage = (event: MachineEvent, kept: ReadonlySet<string>) => {
      // the hosted app's other PCs are told by their own sessions alone (relay/otherPcs.ts), never by this PC
      if (event.type === "machine-message" && otherPcServer(event.machine_id) !== null) return;
      if (event.type !== "machine-message" || event.message.type !== "pane-status") flushPaneStatuses();
      const payload: MachineEvent = event.type === "machines" ? { ...event, machines: pageRoster(event.machines) } : event;
      stateWatch.heard();
      if (payload.type === "preferences") { receivePreferencesRef.current(payload.preferences); return; }
      if (payload.type === "herdr-sidebar") { setAgentRowTokens(payload.agents); return; }
      if (payload.type === "seen") { receiveSeen(payload.finishes); return; }
      if (payload.type === "device-paired") { setPairedNotices((list) => withPairedNotice(list, payload)); return; }
      // another window of this PC saw it
      if (payload.type === "device-paired-seen") { setPairedNotices((list) => list.filter((item) => item.event_id !== payload.event_id)); return; }
      if (payload.type === "relay-pairings") { setRelayPairings(payload.pairings); return; }
      if (payload.type === "remote-pairings") return;
      if (payload.type === "device-removed") { setRemovedNotices((list) => withPairedNotice(list, payload)); return; }
      if (payload.type === "pending-redemptions") { setPendingKeys(payload.pending); return; }
      const fresh = payload.type === "machines" ? payload.machines.filter((machine) => !kept.has(machine.id)) : [];
      const vouches = payload.type !== "machines" || kept.size === 0 || fresh.length > 0;
      if (vouches) snapshotRequests.current.invalidate();
      const tell = (machineId: string) => { const { told } = recovery.current; told.set(machineId, (told.get(machineId) ?? 0) + 1); };
      if (payload.type === "machines") {
        for (const machine of fresh) { tell(machine.id); recovery.current.machines.delete(machine.id); }
        if (vouches) onRosterStream(payload.machines);
        paneLifetimes.observe(payload.machines, displayPaneTitle);
        pruneWaitingSends(payload.machines);
        observePaneSessions(fresh);
        onRoster(withOtherPcs(payload.machines));
        reorderCoordinator.roster(withOtherPcs(payload.machines), { kind: "event" });
        setMachines((previous) => sameData(previous, payload.machines) ? previous : payload.machines);
        rosterIn();
        setMachineRosterLoaded(true);
        return;
      }
      tell(payload.machine_id);
      const recovering = recovery.current.machines.get(payload.machine_id);
      if (recovering) {
        if (payload.message.type === "pane-status") {
          recovering.held.push({ told: recovery.current.told.get(payload.machine_id)!, message: payload.message });
          if (recovering.held.length > RECOVERY_HELD) recovering.held.shift();
        }
        scheduleRefetch(true);
      }
      machineMessage(payload);
    };
    // a PC's own message, from this PC's socket or (the hosted app's other PCs, relay/otherPcs.ts) from that PC's session
    const machineMessage = (payload: Extract<MachineEvent, { type: "machine-message" }>) => {
      if (payload.message.type !== "pane-status") flushPaneStatuses();
      const takeNotificationTargetRef = getTakeNotificationTargetRef();
      const machine = machinesRef.current.find((m) => m.id === payload.machine_id);
      if (!machine) return;
      const message = payload.message;
      if (message.type === "pane-status") {
        onPaneStatus(machine, message, takeNotificationTargetRef);
        pendingStatuses.push({ machineId: machine.id, message });
        schedulePaneStatusFlush();
        return;
      }
      if (message.type === "pane-exited") {
        if (machine.id === "local") window.dispatchEvent(new Event("herdr-usage-changed"));
        onPaneExited(machine, message, takeNotificationTargetRef);
      }
      if (message.type === "terminals-lost") onTerminalsLost(machine);
      // C3 pin 1 (#16): herdr's focus selects nothing of a PC new in the account here
      if (message.type === "pane-focused" && !(machine.id === "local" && pcHeld()) && followsHerdrFocus({
        enabled: followFocusRef.current, machineId: machine.id, paneId: message.pane_id, selection: selectionRef.current,
        splitOthers: splitShownRef.current ? otherTargets(splitRef.current) : [], linkPending: pendingLink.current !== null,
        busy: deviceInUse(selectionRef.current), ownMove: movingHerdrFocusOn(machine.id),
      })) {
        selectionHint.current = null;
        setSelectedPaneId(message.pane_id);
        setNotificationViewTarget(null); setTerminalPeek(null);
        setAutoSelected(true);
      }
      // told before the structure change of the move: the pane's state and view go to the new ID first
      if (message.type === "pane-moved") onPaneMoved(machine.id, message.from, message.to);
      if (message.type === "session-changed" || message.type === "pane-exited") {
        paneSessionsMoving(machine.id);
        // another PC's row is that PC's own roster, pushed over its session: this PC's read would not change it
        if (otherPcServer(machine.id) === null) scheduleRefetch();
      }
    };
    const others = currentOtherPcs();
    const stopOthers = others?.onMachineMessage(machineMessage);
    // another PC's pushed roster: the same bookkeeping as this PC's own, read after every message it sent before it
    const stopPushes = others?.onPush((row) => {
      flushPaneStatuses();
      const readAfter = paneSessionEvents();
      paneLifetimes.observe([row], displayPaneTitle);
      pruneWaitingSends([row]);
      observePaneSessions([row], readAfter);
      reorderCoordinator.roster(withOtherPcs(pageRoster(machinesRef.current)), { kind: "event" });
    });
    // the same feed as another PC's row: the socket's events, then the stream, then the roster read in their place
    const stop = keepRosterFeed(machineSessions.get("local").socket, getTransport(), {
      opened: () => { flushPaneStatuses(); onRosterStream("opened"); preferencesResubscribedRef.current(); },
      // lost (the browser reconnects by itself): a shared-settings save waits for that instead of retrying
      lost: () => { flushPaneStatuses(); onRosterStream("lost"); preferencesDisconnectedRef.current(); },
      // the browser gave up on it (a proxy's 502 during a restart): a save nobody refused stops waiting for
      // it while a new one is opened, and a refused one waits for that one's opening document (after a 401
      // the next poll locks the app, which ends this effect and its wait)
      closed: () => { flushPaneStatuses(); onRosterStream("closed"); preferencesClosedRef.current(); },
      message: onMessage,
      previous: (machineId) => {
        const base = machinesRef.current.find((machine) => machine.id === machineId);
        return base ? applyPendingToMachine(base) : undefined;
      },
      unreadable: (machineIds) => {
        flushPaneStatuses();
        const { machines: waiting, told } = recovery.current;
        for (const id of machineIds) if (!waiting.has(id)) waiting.set(id, { entered: told.get(id) ?? 0, dropped: 0, held: [] });
        scheduleRefetch(true);
      },
    }, {
      schedule: (run, ms) => { const timer = window.setInterval(run, ms); return () => window.clearInterval(timer); },
      // the reads that stand in for the stream pause with the page's own polls, and catch up when it is shown
      pause: {
        hidden: pageHidden,
        onShown: (run) => {
          const shown = (): void => { if (!pageHidden()) run(); };
          document.addEventListener("visibilitychange", shown);
          return () => document.removeEventListener("visibilitychange", shown);
        },
      },
    });
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      flushPaneStatuses();
      stop(); stopOthers?.(); stopPushes?.(); onRosterStream("closed");
    };
  }, [machineSessions, locked, scheduleRefetch, dropIn, chime, reorderCoordinator, onRosterStream]);
}
