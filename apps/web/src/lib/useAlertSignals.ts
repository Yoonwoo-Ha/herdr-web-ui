import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { AgentStatus, HerdrPane, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { type AlertPrefs, finishDue, paneWindowName, withWindowName } from "../../../../packages/protocol/notify-policy.ts";
import { paneStorageId, pcAlertKey, type Machine } from "../../../../packages/protocol/machines.ts";
import { keyedAlertPcs, readAlertFilters, updateAlertFilters } from "../../../../next/bridge/lib/alertFilters.ts";
import { alertPaneTitle } from "../components/SidebarParts.tsx";
import type { Settings } from "./settings-model.ts";
import { loadSeen } from "./seenFinishes.ts";
import type { SelectionMark } from "./selectionMark.ts";
import { alertIsOver, alertPcAllowed, closeAlerts, dismissedAlertStatus, dismissPaneNotifications, alertStatus, alertsAllow, paneAlertsMuted, showPaneEndedNotification, showPaneStatusNotification, showTerminalsLostNotification } from "../../../../next/bridge/lib/notifications.ts";
import { AgentPanes } from "../../../../packages/protocol/agent-panes.ts";
import { isAgentBusy } from "../../../../packages/protocol/agent-status.ts";
import { toldStatus } from "./rosterStore.ts";
import { shownPaneMutes as currentPaneMutes, subscribeShownPaneMutes as subscribePaneMutes } from "./otherPcMutes.ts";
import type { NotificationTarget } from "../../../../next/bridge/lib/notificationTarget.ts";
import { pageInFront } from "./presence.ts";
import { machineOnline } from "./relay/pcSession.ts";
import { dismissDroplet, dropletAllows, endedTurn, isNews, seedStatuses, showDroplet, trackTurn, type DropletKind } from "./droplet.ts";
import { canPlayAlertSound, playAlertSound, recheckAlertSounds, unlockAlertSound, type AlertSoundKind } from "./alertSound.ts";
import { createAlertTurnPlayer } from "./alertTurns.ts";
import { splitShows, type SplitState } from "./split.ts";

type PaneStatusMessage = Extract<ServerMessage, { type: "pane-status" }>;
type PaneExitedMessage = Extract<ServerMessage, { type: "pane-exited" }>;
/** What a frame or a roster's row says of a finish that waits. */
type HeldWord = Pick<HerdrPane, "pane_id" | "agent_status" | "background_wait" | "turn_failed" | "finish_alert"> & Pick<PaneStatusMessage, "finish_id" | "finish_epoch">;
type TakeNotificationTargetRef = RefObject<(target: NotificationTarget) => unknown>;

/** A pane's status as an alert takes it: at rest on a turn that stopped on an error, it is `failed`. */
function statusToTell(pane: Pick<HerdrPane, "agent_status" | "background_wait" | "turn_failed">): AgentStatus {
  const status = alertStatus(pane.agent_status, pane.background_wait);
  return status === "idle" && pane.turn_failed ? "failed" : status;
}

const NO_PANES: ReadonlySet<string> = new Set();
type Alerting = { id: string; snapshot: { panes: { pane_id: string; agent_status: AgentStatus }[] } | null }[];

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
  /** the panes of a PC whose question card waits for its person (useWaitingAsks.ts): they ask, whatever the agent says */
  askingOf?: ((machineId: string) => ReadonlySet<string>) | undefined;
}

export function useAlertSignals({ locked, settings, selectionRef, drawerOpenRef, splitRef, splitShownRef, machinesRef, alertsRef, alertsOnRef, pushOnRef, statusRef, turnStartRef, lastTurnRef, alertSoundRef, askingOf = () => NO_PANES }: AlertSignalsParams) {
  const askingRef = useRef(askingOf); askingRef.current = askingOf;
  const toTell = useCallback((machineId: string, pane: Parameters<typeof statusToTell>[0] & Pick<HerdrPane, "pane_id">): AgentStatus =>
    askingRef.current(machineId).has(pane.pane_id) ? "blocked" : statusToTell(pane), []);
  const alerting = useCallback((list: readonly Machine[]): Alerting => list.map((machine) => ({
    id: machine.id,
    snapshot: machine.snapshot && { panes: machine.snapshot.panes.map((pane) => ({ pane_id: pane.pane_id, agent_status: toTell(machine.id, pane) })) },
  })), []);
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
      play: (kind, key, waiting) => {
        const [machineId, paneId] = JSON.parse(key) as [string, string];
        const wanted = () => waiting() && alertsOnRef.current && alertSoundRef.current && !paneAlertsMuted(currentPaneMutes(), machineId, paneId);
        return wanted() && playAlertSound(kind, wanted);
      },
      silence: recheckAlertSounds,
    });
    alertTurns.current = player;
    const stopMutes = subscribePaneMutes(recheckAlertSounds);
    return () => { stopMutes(); player.dispose(); alertTurns.current = null; };
  }, []);
  const chime = useCallback((machine: Machine, pane: HerdrPane, kind: AlertSoundKind) => {
    if (!alertsOnRef.current || !alertSoundRef.current) return;
    const key = JSON.stringify([machine.id, pane.pane_id, kind]);
    const open = selectionRef.current;
    const shown = (open.machineId === machine.id && open.paneId === pane.pane_id) || (splitShownRef.current && splitShows(splitRef.current, { machineId: machine.id, paneId: pane.pane_id }));
    if (document.visibilityState === "visible" && shown && !drawerOpenRef.current) {
      // read here, so another window of Ovis has nothing to say about it either
      if (pageInFront()) alertTurns.current?.heard(key, kind);
      return;
    }
    if (canPlayAlertSound()) alertTurns.current?.chime(key, kind);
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
  const agentPanes = useRef(new AgentPanes());
  /** the questions told once what they ask for is known, by pane */
  const asked = useRef(new Map<string, { machineId: string; tell: (agentKind?: string) => void; timer: ReturnType<typeof setTimeout> }>());
  const settleAsked = useCallback((key: string, told: { agentKind?: string } | null) => {
    const waiting = asked.current.get(key);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    asked.current.delete(key);
    if (told) waiting.tell(told.agentKind);
  }, []);
  /** The question cards that came before the roster that seeds their pane's status (`onRoster`), which tells them. */
  const early = useRef(new Map<string, { machineId: string; paneId: string; takeNotificationTargetRef: TakeNotificationTargetRef }>());
  /** The finishes that wait for the agent that gave the task to tell its own (notify-policy.ts `FinishAlert`), by pane. */
  const held = useRef(new Map<string, { machineId: string; tell: (machine: Machine, pane: HerdrPane, word?: string) => void }>());
  /** What the pane says of its finish now: told by the other agent, or alerted after all, unless somebody read it meanwhile. */
  const settleHeld = useCallback((key: string, machine: Machine, said: HeldWord | undefined) => {
    const waiting = held.current.get(key);
    if (!waiting) return;
    const due = said && statusToTell(said) === "done" ? finishDue(alertsRef.current, said.finish_alert) : "never";
    // herdr may have moved the pane since, and a frame can come before the roster that lists it there: that one tells it then
    const pane = said && machine.snapshot?.panes.find((listed) => listed.pane_id === said.pane_id);
    if (due === "wait" || (due === "now" && !pane)) return;
    held.current.delete(key);
    if (due === "never" || !said || !pane) return;
    const epoch = said.finish_epoch ?? machine.snapshot?.finish_epoch;
    if (epoch && said.finish_id && (loadSeen(machine.id, epoch)[said.pane_id] ?? 0) >= said.finish_id) return;
    waiting.tell(machine, pane, said.finish_alert);
  }, []);
  const dropAsked = useCallback((machineId?: string) => {
    for (const [key, waiting] of asked.current) if (machineId === undefined || waiting.machineId === machineId) settleAsked(key, null);
    for (const [key, waiting] of held.current) if (machineId === undefined || waiting.machineId === machineId) held.current.delete(key);
  }, []);
  // a device locked out is told nothing more
  useEffect(() => () => { dropAsked(); }, [locked]);
  /** Panes as last listed whose question was answered since: the page keeps such a row for a moment, and what it asked with it. */
  const answered = useRef(new WeakSet<HerdrPane>());
  /** A PC's roster says what its panes ask, or that they ask nothing any more, and which of them an agent runs in. */
  const settleByRoster = useCallback((machine: Machine) => {
    if (!machine.snapshot) return;
    const listed = new Map(machine.snapshot.panes.map((pane) => [paneStorageId(machine.id, pane.pane_id), pane]));
    for (const [key, pane] of listed) agentPanes.current.see(key, pane);
    for (const [key, { machineId }] of asked.current) {
      if (machineId !== machine.id) continue;
      const pane = listed.get(key);
      if (!pane || statusToTell(pane) !== "blocked") settleAsked(key, null);
      else if (pane.agent_kind) settleAsked(key, { agentKind: pane.agent_kind });
    }
    for (const [key, { machineId }] of held.current) if (machineId === machine.id) settleHeld(key, machine, listed.get(key));
  }, []);
  /**
   * Each connected PC's panes by its newest roster (no other can say that a pane is gone), and those `told` a status
   * since, which is the newer word: a question asked meanwhile is not over.
   */
  const latest = useRef(new Map<string, { panes: ReadonlyMap<string, AgentStatus>; told: Set<string> }>());
  /** the new ID of each pane herdr moved: its alert is up under the old one, and what it asks may still wait */
  const moved = useRef(new Map<string, string>());
  const onRosterOpened = useCallback(() => { latest.current.clear(); }, []);
  const onAlertPaneMoved = useCallback((machineId: string, from: string, to: string) => {
    const before = paneStorageId(machineId, from);
    // the next roster lists the pane under its new ID only: its question is told now, as it was asked
    settleAsked(before, {});
    const after = paneStorageId(machineId, to);
    moved.current.set(before, after);
    agentPanes.current.moved(before, after);
    const waiting = held.current.get(before);
    if (!waiting) return;
    held.current.delete(before);
    held.current.set(after, waiting);
  }, []);
  /** Closes what is over among the alerts already up: one shown while no page was open, or for a pane that closed. */
  const tidyAlerts = useCallback((machines: readonly Machine[]) => {
    // a PC that just came (back), or one that lost a pane: nothing else ends unseen
    let unseen = false;
    for (const { id, snapshot } of alerting(machines.filter(machineOnline))) {
      if (!snapshot) continue;
      const before = latest.current.get(id);
      const panes = new Map(snapshot.panes.map((pane) => [paneStorageId(id, pane.pane_id), pane.agent_status]));
      latest.current.set(id, { panes, told: new Set() });
      unseen ||= !before || [...before.panes.keys()].some((key) => !panes.has(key));
    }
    if (!unseen) return;
    void closeAlerts(({ machineId, paneId, kind }) => {
      // by the newest roster, which may have come while the worker listed its alerts
      const newest = latest.current.get(machineId);
      if (!newest) return false;
      const { panes: listed, told } = newest;
      let key = paneStorageId(machineId, paneId);
      for (let moves = moved.current.size; moves > 0 && !listed.has(key); moves -= 1) key = moved.current.get(key) ?? key;
      return alertIsOver(kind, told.has(key) ? statusRef.current.get(key) : listed.get(key));
    });
  }, []);
  const dismissResolved = useCallback((machines: Alerting) => {
    for (const machine of machines) for (const pane of machine.snapshot?.panes ?? []) {
      dismissResolvedAlert({ machineId: machine.id, paneId: pane.pane_id }, statusRef.current.get(paneStorageId(machine.id, pane.pane_id)), pane.agent_status);
    }
  }, []);
  /** `kept`: the PCs whose roster could not be read. Their rows are the ones shown before it, and say nothing new. */
  const onRoster = useCallback((machines: Machine[], kept?: ReadonlySet<string>) => {
    const { pcsOff } = readAlertFilters();
    const keyed = keyedAlertPcs(pcsOff, machines);
    if (keyed !== pcsOff) updateAlertFilters({ pcsOff: keyed });
    const next = alerting(machines);
    dismissResolved(next);
    for (const machine of machines) settleByRoster(machine);
    seedStatuses(statusRef.current, next, { started: turnStartRef.current, lasted: lastTurnRef.current });
    const read = machines.filter((machine) => machineOnline(machine) && !kept?.has(machine.id));
    for (const id of [...latest.current.keys()]) if (!read.some((machine) => machine.id === id)) latest.current.delete(id);
    tidyAlerts(read);
    for (const { machineId, paneId, takeNotificationTargetRef } of [...early.current.values()]) onAsk(machineId, paneId, true, takeNotificationTargetRef, machines);
  }, []);
  // another PC's own roster: its statuses are not seeded, which would forget the panes of every PC not in the list
  const onPcRoster = useCallback((machine: Machine) => {
    dismissResolved(alerting([machine]));
    settleByRoster(machine);
    tidyAlerts([machine]);
  }, []);
  /** `asks`: a question card began to wait in the pane, which is news whatever the agent itself says. */
  const onPaneStatus = useCallback((machine: Machine, message: PaneStatusMessage, takeNotificationTargetRef: TakeNotificationTargetRef, asks = false) => {
    const key = paneStorageId(machine.id, message.pane_id);
    agentPanes.current.heard(key, message.agent_status);
    const pane = machine.snapshot?.panes.find((p) => p.pane_id === message.pane_id);
    const own = statusToTell(message);
    const card = askingRef.current(machine.id).has(message.pane_id);
    const status = card ? "blocked" : own;
    // a prompt of the agent itself beside its waiting card is one more question, and so is a card beside its prompt
    const previous = own === "blocked" && (asks || (card && pane && statusToTell(pane) !== "blocked")) ? "working" : statusRef.current.get(key);
    statusRef.current.set(key, status);
    latest.current.get(machine.id)?.told.add(key);
    dismissResolvedAlert({ machineId: machine.id, paneId: message.pane_id }, previous, status);
    const worked = trackTurn(turnStartRef.current, key, previous, status, Date.now());
    if (worked !== null) lastTurnRef.current.set(key, worked);
    if (own !== "blocked") {
      settleAsked(key, null);
      if (pane) answered.current.add(pane);
    }
    settleHeld(key, machine, message);
    if (!pane || !isNews(previous, status)) return;
    // the finish of an agent that finishes for the ones it gave tasks to counts as one after a long turn
    const turnAs = (word?: string): number | null => status === "done" && word === "long" ? null : worked;
    // one rule for the card, the sound and the notification: what this device chose to hear
    const tell = (surfaces: { inApp: boolean; notification: boolean }, agentKind?: string, at = { machine, pane, turn: turnAs(message.finish_alert) }): boolean => {
      const { machine, pane, turn } = at;
      if (paneAlertsMuted(currentPaneMutes(), machine.id, pane.pane_id) || !alertPcAllowed(alertsRef.current, pcAlertKey(machine), machine.name)) return false;
      if (!dropletAllows(alertsRef.current, status, turn, agentKind)) return false;
      if (surfaces.inApp) {
        const kind = status === "blocked" ? "blocked" : status === "failed" ? "failed" : "done";
        dropIn(machine, pane, kind);
        chime(machine, pane, kind === "done" ? "done" : "blocked");
      }
      if (surfaces.notification && alertsOnRef.current && !pushOnRef.current) void showPaneStatusNotification(pane.pane_id, `${machine.name} · ${alertName(machine, pane)}`, status, () => takeNotificationTargetRef.current({ machine_id: machine.id, pane_id: pane.pane_id, view: "chat", workspace_id: pane.workspace_id }), machine.id, pane.workspace_id, agentKind);
      return true;
    };
    if (status === "done") {
      const due = finishDue(alertsRef.current, message.finish_alert);
      if (due === "never") return;
      if (due === "wait") { held.current.set(key, { machineId: machine.id, tell: (machine, pane, word) => { tell({ inApp: true, notification: true }, undefined, { machine, pane, turn: turnAs(word) }); } }); return; }
    }
    const agentKind = asks || (card && own !== "blocked") ? "question" : answered.current.has(pane) ? undefined : pane.agent_kind;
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
  /**
   * A question card began to wait in the pane (`news`), which is told as any agent's question is, also beside another card.
   * Without news nothing is told: the card was there before this page, or it ended, and the person was there or the agent
   * works on.
   */
  const onAsk = useCallback((machineId: string, paneId: string, news: boolean, takeNotificationTargetRef: TakeNotificationTargetRef, machines: readonly Machine[] = machinesRef.current) => {
    const key = paneStorageId(machineId, paneId);
    const machine = machines.find(({ id }) => id === machineId);
    const pane = machine?.snapshot?.panes.find((listed) => listed.pane_id === paneId);
    const previous = statusRef.current.get(key);
    early.current.delete(key);
    if (!machine || !pane || previous === undefined) {
      if (news) early.current.set(key, { machineId, paneId, takeNotificationTargetRef });
      return;
    }
    const own = statusToTell({ ...pane, ...toldStatus(pane) });
    statusRef.current.set(key, own);
    if (news) {
      onPaneStatus(machine, { type: "pane-status", pane_id: paneId, agent_status: own, finish_id: pane.finish_id }, takeNotificationTargetRef, true);
      return;
    }
    const next = toTell(machine.id, pane);
    statusRef.current.set(key, next);
    if (!isAgentBusy(next)) turnStartRef.current.delete(key);
    dismissResolvedAlert({ machineId: machine.id, paneId }, previous, next);
  }, []);
  const onPaneExited = useCallback((machine: Machine, message: PaneExitedMessage, takeNotificationTargetRef: TakeNotificationTargetRef) => {
    const pane = machine.snapshot?.panes.find((p) => p.pane_id === message.pane_id);
    const key = paneStorageId(machine.id, message.pane_id);
    const worked = endedTurn(turnStartRef.current, lastTurnRef.current, key, Date.now());
    settleAsked(key, null);
    held.current.delete(key);
    if (pane) agentPanes.current.see(key, pane);
    const agentRan = agentPanes.current.had(key);
    // the ID may name a new terminal next, whose agent is told by its status first
    agentPanes.current.delete(key);
    if (!pane || !agentRan || !alertPcAllowed(alertsRef.current, pcAlertKey(machine), machine.name)) return;
    if (finishDue(alertsRef.current, pane.finish_alert) === "never") return;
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
  return { dropIn, chime, onRoster, onRosterOpened, onPcRoster, onAlertPaneMoved, onPaneStatus, onAsk, onPaneExited, onTerminalsLost };
}
