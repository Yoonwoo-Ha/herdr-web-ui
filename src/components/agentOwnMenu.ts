import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Bell, BellOff, FolderInput, FolderOutput, Lock, LockOpen, Pause, Pin, PinOff } from "lucide-react";
import type { Machine } from "../../shared/machines.ts";
import { sidebarAgents } from "../../shared/agent-roster.ts";
import { holdAcpChildren } from "../lib/api.ts";
import { splitBackgroundRows, type AgentRow } from "../lib/agentRoster.ts";
import { useHiddenMachines } from "../lib/hiddenMachines.ts";
import { useT } from "../lib/i18n.ts";
import { assignAgentGroup, liveGroupKeys, rowAgentGroup } from "../lib/namedAgentGroups.ts";
import { lockedPinKeys, locksAfterPinToggle, toggleAgentLock } from "../lib/paneLocks.ts";
import { currentPaneMutes, paneMuteKey, prunePaneMutes, setPaneMutes, subscribePaneMutes, togglePaneMute } from "../lib/paneMutes.ts";
import { useSettings } from "../lib/settings.ts";
import { currentSidebarPins, pruneSidebarPins, setSidebarPins, sidebarPinKey, subscribeSidebarPins, toggleSidebarPin } from "../lib/sidebarPins.ts";
import type { RowMenuItem } from "./RowMenu.tsx";

const STOP_ERROR_MS = 5000;

/**
 * The agent's own items of a sidebar agent row's menu (#4250), the same in the Agents list and under a workspace:
 * Pin / Unpin, Lock, the named groups and Mute alerts, then Stop agents it called where the caller offers it.
 * A watching device sees them disabled (it sends no settings); a locked agent keeps its pin.
 */
export function agentOwnMenuItems({ pinnable = true, pinned, locked, locks, groups, called, muted, watching, viewOnly, run, t }: {
  /** false leaves Pin / Unpin out, where a pin would change nothing in sight */
  pinnable?: boolean;
  pinned: boolean;
  locked: boolean;
  /** Settings → Agent locks */
  locks: boolean;
  /** the named groups it can move to and the one it was put in; null without named groups, or for a background agent */
  groups: { names: readonly string[]; current: string | null; own: string | undefined } | null;
  /** how many ACP children it started still take new work from it; 0 leaves Stop agents it called out */
  called: number;
  /** null where this browser keeps no mutes */
  muted: boolean | null;
  watching: boolean;
  viewOnly: boolean;
  run: { pin(): void; lock(): void; group(name: string | null): void; stopCalled(): void; mute(): void };
  t: (key: string, vars?: Record<string, string | number>) => string;
}): RowMenuItem[] {
  return [
    ...(locked || !pinnable ? [] : [pinned
      ? { id: "unpin", label: t("Unpin agent"), icon: PinOff, run: run.pin }
      : { id: "pin", label: t("Pin agent"), icon: Pin, run: run.pin }]),
    ...(!pinned || !locks ? [] : [{
      id: locked ? "unlock" : "lock", label: locked ? t("Unlock agent") : t("Lock agent"), icon: locked ? LockOpen : Lock, disabled: watching, run: run.lock,
    }]),
    // Settings -> Named agent groups: into each other group, and out of the one it was put in
    ...(groups === null ? [] : groups.names.filter((name) => name !== groups.current).map((name) => ({
      id: `group:${name}`, label: t("Move to {group}", { group: name }), icon: FolderInput, disabled: watching, run: () => run.group(name),
    }))),
    ...(groups === null || groups.own === undefined || !groups.names.includes(groups.own) ? [] : [{
      id: "ungroup", label: t("Remove from {group}", { group: groups.own }), icon: FolderOutput, disabled: watching, run: () => run.group(null),
    }]),
    ...(called === 0 ? [] : [{
      id: "stop-called", label: t("Stop agents it called ({count})", { count: called }), icon: Pause, disabled: watching || viewOnly, run: run.stopCalled,
    }]),
    // one switch for every alert channel and every browser (lib/paneMutes.ts)
    ...(muted === null ? [] : [{
      id: "mute", label: muted ? t("Unmute alerts") : t("Mute alerts"), icon: muted ? Bell : BellOff, checked: muted, disabled: watching, run: run.mute,
    }]),
  ];
}

/**
 * The pins, locks, mutes and named groups behind an agent row's own items, from the shared stores and settings, so
 * the Agents list and the host tree (Sidebar.tsx, through MachineSidebar.tsx) change the same state the same way.
 * `machines` is every PC the sidebar lists: a pin or a group of a PC left out would be taken for a gone pane's.
 */
export function useAgentOwnMenu(machines: readonly Machine[], watching: boolean) {
  const t = useT();
  const { settings, update: updateSettings } = useSettings();
  const pinned = useSyncExternalStore(subscribeSidebarPins, currentSidebarPins, currentSidebarPins);
  const muted = useSyncExternalStore(subscribePaneMutes, currentPaneMutes, currentPaneMutes);
  const locked = useMemo(() => lockedPinKeys(settings.lockedAgents, pinned, settings.agentLocks), [settings.lockedAgents, pinned, settings.agentLocks]);
  // the PCs this device hides are not in `machines`: their pins are kept, not taken for gone panes
  const hidden = useHiddenMachines();
  const allRows = useMemo(() => machines.flatMap((machine) => sidebarAgents(machine.snapshot).map((entry): AgentRow => ({ machine, entry }))), [machines]);
  const groupNames = settings.agentNamedGroups ? settings.agentGroupNames : [];

  const togglePin = (key: string): void => {
    // pins of panes gone from this server leave with a change of the user's, never by themselves: the
    // list is shared, and a pane this page has not seen yet (a PC still loading) is not gone
    const live = new Set(allRows.map(({ machine, entry }) => sidebarPinKey(machine.id, entry.pane.pane_id)));
    const next = toggleSidebarPin(pruneSidebarPins(pinned, live, machines, hidden), key);
    setSidebarPins(next);
    // a lock leaves with its pin, so a pane that later takes the same id is not locked by it; a fresh pin starts unlocked,
    // also of a lock only another tab of this browser saved (lib/settings.ts: a change made from the stored settings)
    updateSettings(({ lockedAgents }) => ({ lockedAgents: locksAfterPinToggle(lockedAgents, next, key) }));
  };
  const toggleMute = (machineId: string, paneId: string): void => {
    if (muted !== null) setPaneMutes(togglePaneMute(prunePaneMutes(muted, machines), paneMuteKey(machineId, paneId)));
  };
  const setGroup = (key: string, name: string | null): boolean => {
    const kept = liveGroupKeys(settings.agentGroupOf, machines, hidden);
    const next = assignAgentGroup(settings.agentGroupOf, key, name, (held) => kept.has(held));
    if (next === null) return false;
    updateSettings({ agentGroupOf: next });
    return true;
  };
  // a person's Stop holds every ACP child the agent started that still takes new work from it; the list shows `stopError`
  const [stopError, setStopError] = useState<string | null>(null);
  useEffect(() => {
    if (stopError === null) return;
    const timer = window.setTimeout(() => setStopError(null), STOP_ERROR_MS);
    return () => window.clearTimeout(timer);
  }, [stopError]);
  const stopCalled = ({ machine, entry }: AgentRow): void => {
    const failed = t("Some agents it called were not stopped. Try again.");
    void holdAcpChildren(entry.pane.pane_id, machine.id).then(({ failed: panes }) => { if (panes.length > 0) setStopError(failed); }, () => setStopError(failed));
  };

  /**
   * the items for one row; `pin` and `grouped` let the Agents list keep its own focus and folds. `listed: false` (Settings →
   * Hide the Agents list) leaves out what only that list shows: the named groups, and a pin unless Agent locks makes it the
   * way to a lock
   */
  const items = (row: AgentRow, options: { pin?: () => void; grouped?: (name: string) => void; listed?: boolean } = {}): RowMenuItem[] => {
    const listed = options.listed ?? true;
    const { machine, entry } = row;
    const key = sidebarPinKey(machine.id, entry.pane.pane_id);
    const isPinned = pinned.includes(key);
    const background = groupNames.length > 0 && splitBackgroundRows([row], () => undefined, allRows).background.length > 0;
    return agentOwnMenuItems({
      pinnable: listed || settings.agentLocks,
      pinned: isPinned,
      locked: locked.has(key),
      locks: settings.agentLocks,
      groups: !listed || groupNames.length === 0 || background ? null : { names: groupNames, current: rowAgentGroup(row, settings.agentGroupOf, groupNames, allRows), own: settings.agentGroupOf[key] },
      called: (machine.snapshot?.panes ?? []).filter((pane) => pane.acp_child === true && pane.acp_hold === undefined && pane.parent_pane_id === entry.pane.pane_id).length,
      muted: muted === null ? null : muted.includes(paneMuteKey(machine.id, entry.pane.pane_id)),
      watching,
      viewOnly: machine.view_only === true,
      run: {
        pin: options.pin ?? (() => togglePin(key)),
        lock: () => updateSettings({ lockedAgents: toggleAgentLock(settings.lockedAgents, pinned, key) }),
        group: (name) => { if (setGroup(key, name) && name !== null) options.grouped?.(name); },
        stopCalled: () => stopCalled(row),
        mute: () => toggleMute(machine.id, entry.pane.pane_id),
      },
      t,
    });
  };
  /** the row of a pane on a PC, as the host tree names it */
  const rowOf = (machineId: string, paneId: string): AgentRow | undefined => allRows.find(({ machine, entry }) => machine.id === machineId && entry.pane.pane_id === paneId);
  return { pinned, muted, locked, allRows, togglePin, items, rowOf, stopError };
}
