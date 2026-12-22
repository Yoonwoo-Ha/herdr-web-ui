import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { AgentStatus, HerdrPane, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { type AlertPrefs, paneWindowName, withWindowName } from "../../../../packages/protocol/notify-policy.ts";
import { paneStorageId, pcAlertKey, type Machine } from "../../../../packages/protocol/machines.ts";
import { keyedAlertPcs, readAlertFilters, updateAlertFilters } from "./alertFilters.ts";
import { alertPaneTitle } from "../components/SidebarParts.tsx";
import type { Settings } from "./settings-model.ts";
import type { SelectionMark } from "./selectionMark.ts";
import { alertPcAllowed, dismissedAlertStatus, dismissPaneNotifications, alertStatus, alertsAllow, paneAlertsMuted, showPaneEndedNotification, showPaneStatusNotification, showTerminalsLostNotification } from "./notifications.ts";
import { currentPaneMutes, subscribePaneMutes } from "./paneMutes.ts";
import type { NotificationTarget } from "./notificationTarget.ts";
import { dismissDroplet, dropletAllows, endedTurn, isNews, seedStatuses, showDroplet, trackTurn, type DropletKind } from "./droplet.ts";
import { canPlayAlertSound, playAlertSound, recheckAlertSounds, unlockAlertSound, type AlertSoundKind } from "./alertSound.ts";
import { createAlertTurnPlayer } from "./alertTurns.ts";
import { splitShows, type SplitState } from "./split.ts";

type PaneStatusMessage = Extract<ServerMessage, { type: "pane-status" }>;
type PaneExitedMessage = Extract<ServerMessage, { type: "pane-exited" }>;
type TakeNotificationTargetRef = RefObject<(target: NotificationTarget) => unknown>;

/** A pane's status as an alert takes it: at rest on a turn that stopped on an error, it is `failed`. */
function statusToTell(pane: Pick<HerdrPane, "agent_status" | "background_wait" | "turn_failed">): AgentStatus {
  const status = alertStatus(pane.agent_status, pane.background_wait);
  return status === "idle" && pane.turn_failed ? "failed" : status;
}

const alerting = (list: Machine[]) => list.map((machine) => ({
  id: machine.id,
  snapshot: machine.snapshot && { panes: machine.snapshot.panes.map((pane) => ({ pane_id: pane.pane_id, agent_status: statusToTell(pane) })) },
}));

/**
 * A status frame says that a pane asks, never what for: the roster that follows does (measured 0.3 to 0.6 s later on
 * herdr-core). An alert whose words or whose choice depend on it waits for that roster, at most this long.
 */
const ASKED_KIND_WAIT_MS = 1_500;

function dismissResolvedAlert({ machineId, paneId }: { machineId: string; paneId: string }, previous: AgentStatus | undefined, next: AgentStatus): void {
  const status = dismissedAlertStatus(previous, next);
  if (!status) return;
  void dismissPaneNotifications(paneId, machineId, status);
  if (status !== "done") dismissDroplet(machineId, paneId, status);
}

/** A pane's name in an alert: its sidebar name, then its window's (tab's) own name as the PC's roster lists it. */
function alertName(machine: Machine, pane: HerdrPane): string {
  return withWindowName(alertPaneTitle(pane), paneWindowName(pane, machine.snapshot?.tabs ?? []));
}

export interface AlertSignalsParams {
  locked: boolean | null;
  settings: Settings;
  selectionRef: RefObject<SelectionMark>;
  drawerOpenRef: RefObject<boolean>;
  splitRef: RefObject<SplitState | null>;
  splitShownRef: RefObject<boolean>;
  machinesRef: RefObject<Machine[]>;
  alertsRef: RefObject<AlertPrefs>;
  alertsOnRef: RefObject<boolean>;
  pushOnRef: RefObject<boolean>;
  statusRef: RefObject<Map<string, AgentStatus>>;
  turnStartRef: RefObject<Map<string, number>>;
  lastTurnRef: RefObject<Map<string, number>>;
  alertSoundRef: RefObject<boolean>;
}

export function useAlertSignals({ locked, settings, selectionRef, drawerOpenRef, splitRef, splitShownRef, machinesRef, alertsRef, alertsOnRef, pushOnRef, statusRef, turnStartRef, lastTurnRef, alertSoundRef }: AlertSignalsParams) {
  const dropIn = useCallback((machine: Machine, pane: HerdrPane, kind: DropletKind) => {
    if (!alertsOnRef.current || document.visibilityState !== "visible") return;
    const open = selectionRef.current;
    if (open.machineId === machine.id && open.paneId === pane.pane_id && !drawerOpenRef.current) return;
    if (splitShownRef.current && splitShows(splitRef.current, { machineId: machine.id, paneId: pane.pane_id }) && !drawerOpenRef.current) return;
    showDroplet({
      machineId: machine.id,
      paneId: pane.pane_id,
      agent: pane.agent ?? null,
      title: alertName(machine, pane),
      machine: machinesRef.current.length > 1 ? machine.name : null,
      kind,
    });
  }, []);

  // The alert sound (lib/alertSound.ts): heard also while the tab is hidden and a Focus silences
  // system notifications; never for the pane open in front of the user.
  const alertTurns = useRef<ReturnType<typeof createAlertTurnPlayer> | null>(null);
  useEffect(() => {
    const player = createAlertTurnPlayer({
      play: (kind, key) => {
        const [machineId, paneId] = JSON.parse(key) as [string, string];
        const wanted = () => alertsOnRef.current && alertSoundRef.current && !paneAlertsMuted(currentPaneMutes(), machineId, paneId);
        return wanted() && playAlertSound(kind, wanted);
      },
    });
    alertTurns.current = player;
    const stopMutes = subscribePaneMutes(recheckAlertSounds);
    return () => { stopMutes(); player.dispose(); alertTurns.current = null; };
  }, []);
  const chime = useCallback((machine: Machine, pane: HerdrPane, kind: AlertSoundKind) => {
    if (!alertsOnRef.current || !alertSoundRef.current || !canPlayAlertSound()) return;
    const open = selectionRef.current;
    if (document.visibilityState === "visible" && open.machineId === machine.id && open.paneId === pane.pane_id && !drawerOpenRef.current) return;
    if (document.visibilityState === "visible" && splitShownRef.current && splitShows(splitRef.current, { machineId: machine.id, paneId: pane.pane_id }) && !drawerOpenRef.current) return;
    alertTurns.current?.chime(JSON.stringify([machine.id, pane.pane_id, kind]), kind);
  }, []);

  // a page plays audio only after a tap or key on it: each one lets the next chime play. A mouse
  // activates the page on press, a touch only on release, so both ends of a tap try
  useEffect(() => {
    if (!settings.alertSound) return;
    const unlock = () => { void unlockAlertSound(); };
    const events = ["pointerdown", "pointerup", "keydown"] as const;
    for (const event of events) window.addEventListener(event, unlock, true);
    return () => { for (const event of events) window.removeEventListener(event, unlock, true); };
  }, [settings.alertSound]);
  /** the questions told once what they ask for is known, by pane */
  const asked = useRef(new Map<string, { machineId: string; tell: (agentKind?: string) => void; timer: ReturnType<typeof setTimeout> }>());
  const settleAsked = useCallback((key: string, told: { agentKind?: string } | null) => {
    const waiting = asked.current.get(key);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    asked.current.delete(key);
    if (told) waiting.tell(told.agentKind);
  }, []);
  const dropAsked = useCallback((machineId?: string) => {
    for (const [key, waiting] of asked.current) if (machineId === undefined || waiting.machineId === machineId) settleAsked(key, null);
  }, []);
  // a device locked out is told nothing more
  useEffect(() => () => { dropAsked(); }, [locked]);
  // the next roster lists the pane under its new ID only: its question is told now, as it was asked
  const onAlertPaneMoved = useCallback((machineId: string, from: string) => { settleAsked(paneStorageId(machineId, from), {}); }, []);
  /** Panes as last listed whose question was answered since: the page keeps such a row for a moment, and what it asked with it. */
  const answered = useRef(new WeakSet<HerdrPane>());
  /** A PC's roster says what its panes ask, or that they ask nothing any more. */
  const settleByRoster = useCallback((machine: Machine) => {
    if (!machine.snapshot) return;
    const listed = new Map(machine.snapshot.panes.map((pane) => [paneStorageId(machine.id, pane.pane_id), pane]));
    for (const [key, { machineId }] of asked.current) {
      if (machineId !== machine.id) continue;
      const pane = listed.get(key);
      if (!pane || statusToTell(pane) !== "blocked") settleAsked(key, null);
      else if (pane.agent_kind) settleAsked(key, { agentKind: pane.agent_kind });
    }
  }, []);
  const onRoster = useCallback((machines: Machine[]) => {
    const { pcsOff } = readAlertFilters();
    const keyed = keyedAlertPcs(pcsOff, machines);
    if (keyed !== pcsOff) updateAlertFilters({ pcsOff: keyed });
    const next = alerting(machines);
    for (const machine of next) for (const pane of machine.snapshot?.panes ?? []) {
      dismissResolvedAlert({ machineId: machine.id, paneId: pane.pane_id }, statusRef.current.get(paneStorageId(machine.id, pane.pane_id)), pane.agent_status);
    }
    for (const machine of machines) settleByRoster(machine);
    seedStatuses(statusRef.current, next, { started: turnStartRef.current, lasted: lastTurnRef.current });
  }, []);
  const onPaneStatus = useCallback((machine: Machine, message: PaneStatusMessage, takeNotificationTargetRef: TakeNotificationTargetRef) => {
    const key = paneStorageId(machine.id, message.pane_id);
    const previous = statusRef.current.get(key);
    const status = statusToTell(message);
    statusRef.current.set(key, status);
    dismissResolvedAlert({ machineId: machine.id, paneId: message.pane_id }, previous, status);
    const pane = machine.snapshot?.panes.find((p) => p.pane_id === message.pane_id);
    const worked = trackTurn(turnStartRef.current, key, previous, status, Date.now());
    if (worked !== null) lastTurnRef.current.set(key, worked);
    if (status !== "blocked") {
      settleAsked(key, null);
      if (pane) answered.current.add(pane);
    }
    if (!pane || !isNews(previous, status)) return;
    const heard = () => !paneAlertsMuted(currentPaneMutes(), machine.id, message.pane_id) && alertPcAllowed(alertsRef.current, pcAlertKey(machine), machine.name);
    // one rule for the card, the sound and the notification: what this device chose to hear
    const tell = (surfaces: { inApp: boolean; notification: boolean }, agentKind?: string): boolean => {
      if (!heard() || !dropletAllows(alertsRef.current, status, worked, agentKind)) return false;
      if (surfaces.inApp) {
        const kind = status === "blocked" ? "blocked" : status === "failed" ? "failed" : "done";
        dropIn(machine, pane, kind);
        chime(machine, pane, kind === "done" ? "done" : "blocked");
      }
      if (surfaces.notification && alertsOnRef.current && !pushOnRef.current) void showPaneStatusNotification(message.pane_id, `${machine.name} · ${alertName(machine, pane)}`, status, () => takeNotificationTargetRef.current({ machine_id: machine.id, pane_id: message.pane_id, view: "chat", workspace_id: pane.workspace_id }), machine.id, pane.workspace_id, agentKind);
      return true;
    };
    const agentKind = answered.current.has(pane) ? undefined : pane.agent_kind;
    if (status !== "blocked" || agentKind) { tell({ inApp: true, notification: true }, agentKind); return; }
    // the card and the sound do not name what is asked: they wait only where this device chose the two apart
    const alike = alertsAllow(alertsRef.current, "blocked", "permission") === alertsAllow(alertsRef.current, "blocked");
    // what is off as the question comes stays quiet, all of it
    if (alike && !tell({ inApp: true, notification: false })) return;
    settleAsked(key, null);
    asked.current.set(key, {
      machineId: machine.id,
      tell: (agentKind) => tell({ inApp: !alike, notification: true }, agentKind),
      timer: setTimeout(() => settleAsked(key, {}), ASKED_KIND_WAIT_MS),
    });
  }, []);
  const onPaneExited = useCallback((machine: Machine, message: PaneExitedMessage, takeNotificationTargetRef: TakeNotificationTargetRef) => {
    const pane = machine.snapshot?.panes.find((p) => p.pane_id === message.pane_id);
    const key = paneStorageId(machine.id, message.pane_id);
    const worked = endedTurn(turnStartRef.current, lastTurnRef.current, key, Date.now());
    settleAsked(key, null);
    if (!pane || !alertPcAllowed(alertsRef.current, pcAlertKey(machine), machine.name)) return;
    if (paneAlertsMuted(currentPaneMutes(), machine.id, message.pane_id) || !dropletAllows(alertsRef.current, "done", worked)) return;
    dropIn(machine, pane, "ended");
    chime(machine, pane, "done");
    if (alertsOnRef.current && !pushOnRef.current) void showPaneEndedNotification(message.pane_id, `${machine.name} · ${alertName(machine, pane)}`, () => takeNotificationTargetRef.current({ machine_id: machine.id, pane_id: message.pane_id, view: "chat", workspace_id: pane.workspace_id }), machine.id, pane.workspace_id);
  }, []);
  // one notice for the PC, which the ended alerts' choice governs: none of its panes tells its own end
  const onTerminalsLost = useCallback((machine: Machine) => {
    dropAsked(machine.id);
    if (alertsRef.current.done === "off" || !alertPcAllowed(alertsRef.current, pcAlertKey(machine), machine.name)) return;
    if (alertsOnRef.current && document.visibilityState === "visible") showDroplet({ machineId: machine.id, paneId: "", agent: null, title: machine.name, machine: null, kind: "lost" });
    if (alertsOnRef.current && !pushOnRef.current) void showTerminalsLostNotification(machine.name, machine.id);
  }, []);
  return { dropIn, chime, onRoster, onPcRoster: settleByRoster, onAlertPaneMoved, onPaneStatus, onPaneExited, onTerminalsLost };
}
