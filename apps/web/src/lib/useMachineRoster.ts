import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { DevicePairedEvent, DeviceRemovedEvent, Machine, MachineEvent } from "../../../../packages/protocol/machines.ts";
import { ApiError } from "@ovis/sdk/host";
import { authenticate, fetchMachines, paneSessionsMoving, verifySourceBoot } from "./api.ts";
import { observePaneSessions, paneSessionEvents } from "./liveSessions.ts";
import { openedFolders, passingFolder, recentDirectories } from "./recent-directories.ts";
import { RosterStore, sameData } from "./rosterStore.ts";
import { keepRosterFeed } from "./rosterFeed.ts";
import { MachineSessionRegistry } from "./machineSession.ts";
import { receiveSeen } from "./seenFinishes.ts";
import { withPairedNotice } from "./pairedNotices.ts";
import { takeAuthTokenFromUrl } from "./authLink.ts";
import { PaneStatusBuffer } from "./snapshot.ts";
import { currentOtherPcs, otherPcServer, pageRoster, useOtherPcFailures, useOtherPcRows, withOtherPcs } from "./relay/otherPcs.ts";
import { setAgentRowTokens } from "./agentRowTokens.ts";
import { stateWatch } from "./agentStateWatch.ts";
import { RosterLedger, type RosterAnswer } from "./rosterLedger.ts";
import { ReorderCoordinator } from "./workspaceOrder.ts";
import type { AppLink } from "../../../../next/bridge/lib/deepLink.ts";
import type { TerminalPeek } from "./terminalPeek.ts";
import type { NotificationTarget } from "../../../../next/bridge/lib/notificationTarget.ts";
import type { SelectionMark } from "./selectionMark.ts";
import { otherTargets, type SplitState } from "./split.ts";
import { deviceInUse, followsHerdrFocus, movingHerdrFocusOn } from "./followFocus.ts";
import { pruneWaitingSends } from "./sentWaiting.ts";
import { docPanels } from "./docPanels.ts";
import { browserPanels } from "./browserPanels.ts";
import { paneLifetimes } from "./paneLifetime.ts";
import { displayPaneTitle } from "../components/SidebarParts.tsx";
import { useHeaderConnection, type HeaderConnection } from "./headerConnection.ts";
import { CarrierDownError, getTransport } from "../../../../next/bridge/lib/transport.ts";
import { optimisticRoster } from "./optimisticRoster.ts";
import { tally, usageCounters } from "./usageCounters.ts";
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

export { sameData } from "./rosterStore.ts";

const REFETCH_DEBOUNCE_MS = 500;
const HIDDEN_PANE_STATUS_BATCH_MS = 250;

export function useRosterState() {
  const [machineSessions] = useState(() => new MachineSessionRegistry());
  useEffect(() => () => machineSessions.closeAll(), [machineSessions]);
  const [store] = useState(() => new RosterStore(currentOtherPcs()?.rows()));
  const pagePc = useOtherPcRows(store);
  const failures = useOtherPcFailures(currentOtherPcs());
  useSyncExternalStore(store.subscribe, store.structure, store.structure);
  const { roster, others, setMachines } = store;
  const optimisticVersion = useSyncExternalStore(optimisticRoster.subscribe, optimisticRoster.version, optimisticRoster.version);
  const machines = useMemo<Machine[]>(() => {
    // An older host can still list a watch link. Keep its position when the device opens that PC.
    const trees = new Map(others.map(pc => [pc.server_id, pc]));
    const listed = others.length === 0 ? roster : roster.map(pc => {
      const id = pc.relay?.server_id ?? pc.server_id;
      const tree = pc.view_only && id ? trees.get(id) : undefined;
      if (!id || !tree) return pc;
      trees.delete(id);
      if (pc.state === "connected" && tree.state === "disconnected" && failures.has(id)) return pc;
      return tree;
    });
    const base = withOtherPcs(listed, [...trees.values()], pagePc);
    return optimisticRoster.applyToMachines(base);
  }, [roster, others, pagePc, failures, optimisticVersion]);
  const [machineRosterLoaded, setMachineRosterLoaded] = useState(false);
  return { machineSessions, machines, store, setMachines, machineRosterLoaded, setMachineRosterLoaded };
}

/**
 * Signing out closes every socket, as unmounting the sessions provider did: one kept open would
 * carry its old authority behind the sign-in gate and be reused by the next sign-in.
 */
export function useCloseSessionsWhenLocked(machineSessions: Pick<MachineSessionRegistry, "closeAll">, locked: boolean | null): void {
  useEffect(() => { if (locked) machineSessions.closeAll(); }, [machineSessions, locked]);
}

export function useRecentFolderMemory({ machines }: { machines: Machine[] }) {
  // each PC's baseline per proven herdr lifetime: all pane IDs seen (even before cwd arrives) and any
  // workspace present on the first snapshot before its panes loaded, so initial hydration promotes nothing
  const seen = useRef(new Map<string, { lifetime: string | null; initialized: boolean; panes: Set<string>; hydratingWorkspaces: Set<string> }>());
  useEffect(() => {
    for (const machine of machines) {
      if (machine.state !== "connected" || !machine.snapshot) continue;
      const lifetime = machine.snapshot.herdr_lifetime ?? null;
      const linked = machine.snapshot.workspaces.filter((workspace) => workspace.worktree?.is_linked_worktree);
      const inLinked = new Set(linked.map((workspace) => workspace.workspace_id));
      const worktrees = linked.map((workspace) => workspace.worktree!.checkout_path);
      const kept = machine.snapshot.panes
        .filter((pane) => !pane.restore_error && !inLinked.has(pane.workspace_id) && !(pane.cwd && passingFolder(pane.cwd, worktrees)));
      recentDirectories.remember(machine.id, kept.map((pane) => pane.cwd).reverse());
      const previous = seen.current.get(machine.id);
      const sameLifetime = previous !== undefined && (lifetime === null || previous.lifetime === null || previous.lifetime === lifetime);
      const currentPanes = new Set(machine.snapshot.panes.map((pane) => pane.pane_id));
      const paneWorkspaces = new Set(machine.snapshot.panes.map((pane) => pane.workspace_id));
      if (sameLifetime && previous.initialized) {
        const opened = kept.filter((pane) => !previous.hydratingWorkspaces.has(pane.workspace_id));
        recentDirectories.remember(machine.id, openedFolders(previous.panes, opened), true);
        const remainingHydrating = new Set([...previous.hydratingWorkspaces].filter((id) => !paneWorkspaces.has(id)));
        seen.current.set(machine.id, { lifetime: lifetime ?? previous.lifetime, initialized: true, panes: currentPanes, hydratingWorkspaces: remainingHydrating });
      } else {
        const hydratingWorkspaces = new Set(machine.snapshot.workspaces.map((ws) => ws.workspace_id).filter((id) => !paneWorkspaces.has(id)));
        seen.current.set(machine.id, { lifetime, initialized: currentPanes.size > 0, panes: currentPanes, hydratingWorkspaces });
      }
    }
  }, [machines]);
}

export function useMachinesRef({ machines, store }: { machines: Machine[]; store: RosterStore }) {
  const listed = useRef(machines);
  listed.current = machines;
  const machinesRef = useMemo(() => ({ get current() { return optimisticRoster.applyToMachines(store.machines(listed.current)); } }), [store]);
  /** the same as the PCs told them: what their next events are read against */
  const toldMachinesRef = useMemo(() => ({ get current() { return optimisticRoster.applyToMachines(store.toldMachines(listed.current)); } }), [store]);
  return { machinesRef, toldMachinesRef };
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
  const ledger = useRef(new RosterLedger());
  const stream = useRef({ open: false, localConnected: false, polling: false });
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
  const onRosterStream = useCallback((update: RosterStreamUpdate, pollingOnly = false) => {
    setLink((previous) => rosterLinkAfter(previous, update));
    // a roster pushed over the carrier proves it is back, though no read has got through: on a busy PC the PC's own
    // news overtakes every read (RosterLedger), and the lost carrier would be told on long after its return
    if (Array.isArray(update)) { stateWatch.pushed(); carrierBack(); }
    else stateWatch.subscription(update);
    const previous = stream.current.open && stream.current.localConnected;
    if (Array.isArray(update)) stream.current.localConnected = localConnectedIn(update);
    // Every opening, a switch from SSE to the terminal socket included, waits for its own first
    // roster (each subscription sends one at once) rather than trusting the last transport's.
    else if (update === "opened") stream.current = { open: true, localConnected: false, polling: pollingOnly };
    else stream.current = { open: false, localConnected: false, polling: false };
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
    stream.current = { open: false, localConnected: false, polling: false };
    polling.current?.(true);
  }, [locked]);
  const loadRef = useRef<() => Promise<void>>(async () => {});
  const [reorderCoordinator] = useState(() => new ReorderCoordinator({ verify: verifySourceBoot, onSettled: () => void loadRef.current() }));
  // the PCs whose pushed compact roster could not be read: the next full read gives their rows
  const recovery = useRef(new Set<string>());
  const read = useCallback(async (full: boolean) => {
    const started = reorderCoordinator.loadStarted();
    const asked = stateWatch.asked();
    const readAfter = paneSessionEvents();
    const ticket = ledger.current.begin();
    try {
      const next = await fetchMachines(undefined, full).then(pageRoster);
      const answer = ledger.current.answer(next, ticket);
      if (answer === null) return;
      // only the rows this read gave: a PC whose newer row is shown says nothing through it
      paneLifetimes.observe(answer.rows, displayPaneTitle);
      pruneWaitingSends(answer.rows);
      docPanels.observe(answer.rows);
      observePaneSessions(answer.rows, readAfter);
      if (answer.taken.has("local") && stream.current.localConnected && !localConnectedIn(answer.rows)) {
        stream.current.localConnected = false;
        polling.current?.(false);
      }
      reorderCoordinator.roster(withOtherPcs(next), { kind: "load", started });
      for (const id of answer.taken) recovery.current.delete(id);
      optimisticRoster.reconcileMachines(answer.rows);
      setMachines((previous) => shownAfter(previous, answer));
      rosterIn();
      stateWatch.read(asked);
      setMachineRosterLoaded(true);
      carrierBack();
      setError(null); setLocked(false);
    }
    catch (err) {
      ledger.current.end(ticket);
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

  /** the tabs made whose rows did not come yet, each with the PC it was made on and when that PC is asked for it */
  const afterCreate = useRef(new Map<() => boolean, { readonly machineId: string; readonly due: number }>());
  const refetchWanted = useRef({ full: false, plain: false });
  const armRefetch = useCallback((ms: number) => {
    if (refetchTimer.current !== null) return;
    refetchTimer.current = window.setTimeout(() => {
      refetchTimer.current = null;
      const wanted = refetchWanted.current;
      refetchWanted.current = { full: false, plain: false };
      const fullRead = wanted.full && recovery.current.size > 0;
      const now = Date.now();
      const missingOn = new Set<string>();
      let next = Infinity;
      for (const [missing, { machineId, due }] of afterCreate.current) {
        // more than the whole wait: the clock was set back meanwhile
        const left = due - now > REFETCH_DEBOUNCE_MS ? 0 : due - now;
        if (left > 0) { next = Math.min(next, left); continue; }
        afterCreate.current.delete(missing);
        if (missing()) missingOn.add(otherPcServer(machineId) === null ? "local" : machineId);
      }
      if (next !== Infinity) armRefetch(next);
      if (lockedRef.current === true) return;
      const missingHere = missingOn.delete("local");
      if (fullRead || wanted.plain || missingHere) void read(fullRead);
      for (const machineId of missingOn) currentOtherPcs()?.readRoster(machineId);
    }, ms);
  }, [read]);
  const scheduleRefetch = useCallback((full = false) => {
    refetchWanted.current[full ? "full" : "plain"] = true;
    armRefetch(REFETCH_DEBOUNCE_MS);
  }, [armRefetch]);

  useEffect(() => () => {
    if (refetchTimer.current !== null) window.clearTimeout(refetchTimer.current);
    carrierBack();
  }, [carrierBack]);
  /** A tab was made on `machineId`: that PC is asked for its roster unless its own push brings the row in time. */
  const afterTabCreate = useCallback((missing: () => boolean, machineId = "local") => {
    if (!missing()) return;
    const other = otherPcServer(machineId) === null ? null : currentOtherPcs();
    const pushed = other === null ? stream.current.open && !stream.current.polling : other.pushes(machineId);
    if (pushed) {
      afterCreate.current.set(missing, { machineId, due: Date.now() + REFETCH_DEBOUNCE_MS });
      armRefetch(REFETCH_DEBOUNCE_MS);
    } else if (other === null) void load();
    else other.readRoster(machineId);
  }, [load, armRefetch]);
  return { ledger, recovery, reorderCoordinator, load, afterTabCreate, scheduleRefetch, onRosterStream, rosterConnection };
}

/** The rows a roster's answer leaves shown over `previous` (RosterLedger), the same list when they equal it. */
function shownAfter(previous: Machine[], answer: RosterAnswer): Machine[] {
  const next = pageRoster(answer.over(previous));
  return sameData(previous, next) ? previous : next;
}

export function useRosterEvents({ onPaneMoved, onRosterOpened, machineSessions, locked, onRosterStream, receivePreferencesRef, ledger, recovery, onRoster, onPcRoster, reorderCoordinator, setMachines, rosterIn, setMachineRosterLoaded, machinesRef, onPaneStatus, onPaneExited, onTerminalsLost, followFocusRef, selectionRef, splitShownRef, splitRef, pendingLink, selectionHint, onGo, setSelectedPaneId, setNotificationViewTarget, setTerminalPeek, setAutoSelected, scheduleRefetch, preferencesResubscribedRef, preferencesDisconnectedRef, preferencesClosedRef, dropIn, chime, setPairedNotices, setRemovedNotices, getTakeNotificationTargetRef }: {
  machineSessions: MachineSessionRegistry;
  locked: boolean | null;
  onRosterStream: (update: RosterStreamUpdate, pollingOnly?: boolean) => void;
  receivePreferencesRef: RefObject<ReturnType<typeof usePreferencesSync>["receive"]>;
  ledger: RefObject<RosterLedger>;
  recovery: RefObject<Set<string>>;
  onRoster: ReturnType<typeof useAlertSignals>["onRoster"];
  onPcRoster: ReturnType<typeof useAlertSignals>["onPcRoster"];
  reorderCoordinator: ReorderCoordinator;
  setMachines: Dispatch<SetStateAction<Machine[]>>;
  rosterIn: () => void;
  setMachineRosterLoaded: Dispatch<SetStateAction<boolean>>;
  machinesRef: RefObject<Machine[]>;
  onPaneStatus: ReturnType<typeof useAlertSignals>["onPaneStatus"];
  onPaneExited: ReturnType<typeof useAlertSignals>["onPaneExited"];
  onTerminalsLost: ReturnType<typeof useAlertSignals>["onTerminalsLost"];
  /** the roster feed is connected, the first time or again: its first roster follows */
  onRosterOpened: () => void;
  /** herdr moved a pane of a PC under a new ID (the server's pane-moved, #1503) */
  onPaneMoved: (machineId: string, from: string, to: string) => void;
  followFocusRef: RefObject<boolean>;
  selectionRef: RefObject<SelectionMark>;
  splitShownRef: RefObject<boolean>;
  splitRef: RefObject<SplitState | null>;
  pendingLink: RefObject<AppLink | null>;
  selectionHint: RefObject<{ machine: string; pane: string; workspace: string } | null>;
  /** herdr's focus is followed to this pane, wherever it is drawn now */
  onGo?: (machineId: string, paneId: string) => void;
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
  setRemovedNotices: Dispatch<SetStateAction<readonly DeviceRemovedEvent[]>>;
  getTakeNotificationTargetRef: () => RefObject<(target: NotificationTarget) => void>;
}) {
  useCloseSessionsWhenLocked(machineSessions, locked);
  // The local socket watches every PC, even when no terminal is selected; older servers use SSE.
  useEffect(() => {
    if (locked !== false) return;
    let pendingStatuses = new Map<string, PaneStatusBuffer>();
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
    const applyPendingToMachine = (machine: Machine): Machine => pendingStatuses.get(machine.id)?.apply(machine) ?? machine;
    const flushPaneStatuses = (): void => {
      cancelStatusFlush();
      if (pendingStatuses.size === 0) return;
      const batch = pendingStatuses;
      pendingStatuses = new Map();
      setMachines((list) => {
        let changed = false;
        const next = list.map((m) => {
          const updates = batch.get(m.id);
          if (updates === undefined) return m;
          const shown = updates.apply(m);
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
      if (pendingStatuses.size === 0) return;
      if (!pageHidden() && statusBatchHidden) {
        flushPaneStatuses();
      } else if (pageHidden() && statusFrame !== null) {
        cancelStatusFlush();
        statusBatchHidden = true;
        statusTimer = window.setTimeout(flushPaneStatuses, HIDDEN_PANE_STATUS_BATCH_MS);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const onMessage = (event: MachineEvent, kept: ReadonlySet<string>, answer?: RosterAnswer) => {
      // the hosted app's other PCs are told by their own sessions alone (relay/otherPcs.ts), never by this PC
      if (event.type === "machine-message" && otherPcServer(event.machine_id) !== null) return;
      if (event.type !== "machine-message" || event.message.type !== "pane-status") flushPaneStatuses();
      const payload: MachineEvent = event.type === "machines" ? { ...event, machines: pageRoster(event.machines) } : event;
      stateWatch.heard();
      if (payload.type === "preferences") { receivePreferencesRef.current(payload.preferences); return; }
      if (payload.type === "browser-panels") { browserPanels.changedOnServer(); return; }
      if (payload.type === "herdr-sidebar") { setAgentRowTokens(payload.agents); return; }
      if (payload.type === "seen") { receiveSeen(payload.finishes); return; }
      if (payload.type === "device-paired") { setPairedNotices((list) => withPairedNotice(list, payload)); return; }
      // another window of this PC saw it
      if (payload.type === "device-paired-seen") { setPairedNotices((list) => list.filter((item) => item.event_id !== payload.event_id)); return; }
      if (payload.type === "device-removed") { setRemovedNotices((list) => withPairedNotice(list, payload)); return; }
      if (payload.type === "machines") {
        // the rows it gave, and the whole list as it will be shown: the statuses heard during its read on them
        const rows = answer === undefined ? payload.machines.filter((machine) => !kept.has(machine.id)) : pageRoster([...answer.rows]);
        const listed = answer === undefined ? payload.machines : pageRoster(answer.over(machinesRef.current));
        for (const machine of rows) recovery.current.delete(machine.id);
        if (kept.size === 0 || rows.length > 0) onRosterStream(listed);
        paneLifetimes.observe(rows, displayPaneTitle);
        pruneWaitingSends(rows);
        docPanels.observe(rows);
        observePaneSessions(rows);
        onRoster(withOtherPcs(listed), kept);
        reorderCoordinator.roster(withOtherPcs(listed), { kind: "event" });
        optimisticRoster.reconcileMachines(rows);
        setMachines((previous) => answer === undefined ? (sameData(previous, payload.machines) ? previous : payload.machines) : shownAfter(previous, answer));
        rosterIn();
        setMachineRosterLoaded(true);
        return;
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
      // a paired PC's own panels changed there (its own `browser-panels` frame): this PC's are told as a machine event
      if (message.type === "browser-panels") { if (machine.id !== "local") browserPanels.changedOnPc(machine.id); return; }
      if (message.type === "pane-status") {
        const batch = pendingStatuses.get(machine.id) ?? new PaneStatusBuffer(machine.snapshot);
        if (!batch.add(message)) return;
        pendingStatuses.set(machine.id, batch);
        onPaneStatus(machine, message, takeNotificationTargetRef);
        schedulePaneStatusFlush();
        return;
      }
      if (message.type === "pane-exited") {
        if (machine.id === "local") window.dispatchEvent(new Event("herdr-usage-changed"));
        onPaneExited(machine, message, takeNotificationTargetRef);
      }
      if (message.type === "terminals-lost") onTerminalsLost(machine);
      if (message.type === "pane-focused" && followsHerdrFocus({
        enabled: followFocusRef.current, machineId: machine.id, paneId: message.pane_id, selection: selectionRef.current,
        splitOthers: splitShownRef.current ? otherTargets(splitRef.current) : [], linkPending: pendingLink.current !== null,
        busy: deviceInUse(selectionRef.current), ownMove: movingHerdrFocusOn(machine.id),
      })) {
        tally(() => usageCounters.paneUse("herdr_focus_followed", machine.id));
        selectionHint.current = null;
        onGo?.(machine.id, message.pane_id);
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
      docPanels.observe([row]);
      observePaneSessions([row], readAfter);
      onPcRoster(row);
      optimisticRoster.reconcileMachines([row]);
      reorderCoordinator.roster(withOtherPcs(pageRoster(machinesRef.current)), { kind: "event" });
    });
    // the same feed as another PC's row: the socket's events, then the stream, then the roster read in their place
    let pollingOnly = false;
    const stop = keepRosterFeed(machineSessions.get("local").socket, getTransport(), {
      ledger: ledger.current,
      polling: (on) => { pollingOnly = on; },
      // a paired PC's word about its own browser panels sent while the stream was down was lost: each of their lists is read again
      opened: () => { flushPaneStatuses(); onRosterOpened(); onRosterStream("opened", pollingOnly); preferencesResubscribedRef.current(); browserPanels.changedOnPcs(); },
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
        for (const id of machineIds) recovery.current.add(id);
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
