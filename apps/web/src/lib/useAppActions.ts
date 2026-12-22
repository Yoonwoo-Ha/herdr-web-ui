import { useMemo, type Dispatch, type SetStateAction } from "react";

import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { LOCAL_MACHINE, pairedPc, paneStorageId, type Machine } from "../../../../packages/protocol/machines.ts";
import { ApiError } from "@ovis/sdk/host";
import { host } from "./host.ts";
import { layoutActions } from "./layoutActions.ts";
import { storedBackgroundFolded, storedWorktreeCollapsed } from "../components/SidebarParts.tsx";
import type { PaneActions } from "../components/PaneCanvas.tsx";
import { worktreesStartHere } from "./repositoryWorkspaces.ts";
import { sessionHistoryListAgent, sessionHistorySourcePane } from "./sessionHistory.ts";
import { shellMode } from "./shellMode.ts";
import { rosterPanes } from "./dagPane.ts";
import { adjacentTabPane, adjacentWorkspacePane, agentStepOrder, drawnAgentList, numberedTabPane, drawnWorkspaceRows, sidebarWorkspaceSteps, stepAgent, zoomedAway, type AgentTarget, type ViewedPane } from "./adjacentTarget.ts";
import { lastViewedPane } from "./lastViewedPane.ts";
import { currentSidebarPins, pinnedWorkspaceIds } from "./sidebarPins.ts";
import { pinnedTabIds } from "./tabPins.ts";
import { collieTabs } from "./collie.ts";
import { sortWorkspacesByName } from "./workspaceOrder.ts";
import type { AppActions, PaneView, PaneControls } from "./actions.ts";
import { selectionStill } from "./selectionMark.ts";
import { lensOwner, type usePaneLens, type usePaneViewPicks } from "./usePaneLens.ts";
import { appCounted, closeFromPaneMenu, type AppCountingState } from "./appCounting.ts";
import { catchTypeAhead } from "./typeAhead.ts";
import { optimisticRoster } from "./optimisticRoster.ts";
import type { appLayoutOf } from "./machineContext.tsx";
import { useSettingsRef, type useSettings } from "./settings.ts";
import type { usePaneLocked } from "./paneLocks.ts";
import type { useAccessState } from "./useAccess.ts";
import type { useMachinesRef, useRosterLoader } from "./useMachineRoster.ts";
import type { useMachineDialog } from "./useMachineDialog.ts";
import type { useNewSessionMachine, useNewSessionState } from "./useNewSessionDialog.ts";
import type { useCommandPalette } from "./useCommandPalette.ts";
import type { useRenameRequest } from "./useRenameRequest.ts";
import type { useSearchRequest } from "./useSearchRequest.ts";
import type { useFilePanels } from "./useFilePanels.ts";
import type { useSettingsDialog } from "./useSettingsDialog.ts";
import type { useLayoutRefused, useMoveRefused } from "./useLayoutNotice.ts";
import type { useSplitState } from "./useSplitView.ts";
import type { useSelectionMark, useSelectionState, useSelectPane, useSelectTarget, useSelectedPane } from "./useSelection.ts";
import type { useSidebarLayout } from "./useSidebarLayout.ts";
import type { useNotificationSwitch } from "./useNotifications.ts";
import type { alertsBell } from "./alertsBell.ts";

/** What App's actions read: App owns every one of them, and the hook only builds the actions over them. */
export interface AppActionInputs {
  selectPane: ReturnType<typeof useSelectPane>["selectPane"];
  snapshotRef: { readonly current: SessionSnapshot | null };
  selectedPaneId: string | null;
  selectedMachineId: string;
  selectedPane: ReturnType<typeof useSelectedPane>["selectedPane"];
  reorderCoordinator: ReturnType<typeof useRosterLoader>["reorderCoordinator"];
  load: ReturnType<typeof useRosterLoader>["load"];
  afterTabCreate: ReturnType<typeof useRosterLoader>["afterTabCreate"];
  settings: ReturnType<typeof useSettings>["settings"];
  updateSettings: ReturnType<typeof useSettings>["update"];
  resolvedTheme: ReturnType<typeof useSettings>["resolvedTheme"];
  setView: ReturnType<typeof usePaneViewPicks>["setView"];
  view: PaneView;
  terminalPeek: ReturnType<typeof useSelectionState>["terminalPeek"];
  endPeek: ReturnType<typeof useSelectionState>["endPeek"];
  setDrawerOpen: ReturnType<typeof useSidebarLayout>["setDrawerOpen"];
  setSidebarCollapsed: ReturnType<typeof useSidebarLayout>["setSidebarCollapsed"];
  openSidebarFilter: ReturnType<typeof useSidebarLayout>["openSidebarFilter"];
  paneControls: { readonly current: PaneControls | null };
  paneActionsRef: { readonly current: PaneActions | null };
  setNewSessionMachineId: ReturnType<typeof useNewSessionMachine>["setNewSessionMachineId"];
  setNewTab: ReturnType<typeof useNewSessionState>["setNewTab"];
  setNewSessionOpen: ReturnType<typeof useNewSessionState>["setNewSessionOpen"];
  setSessionHistory: ReturnType<typeof useNewSessionState>["setSessionHistory"];
  setWorktreeFor: ReturnType<typeof useNewSessionState>["setWorktreeFor"];
  tabStripMounted: boolean;
  appLayout: ReturnType<typeof appLayoutOf>;
  requestRename: ReturnType<typeof useRenameRequest>["requestRename"];
  requestCloseTab: ReturnType<typeof useRenameRequest>["requestRename"];
  selectionRef: ReturnType<typeof useSelectionMark>["selectionRef"];
  movingPanes: ReturnType<typeof useSelectionMark>["movingPanes"];
  selectTarget: ReturnType<typeof useSelectTarget>["selectTarget"];
  selectTargetRef: ReturnType<typeof useSelectTarget>["selectTargetRef"];
  picks: ReturnType<typeof useSelectTarget>["picks"];
  machinesRef: ReturnType<typeof useMachinesRef>["machinesRef"];
  /** The PCs the sidebar shows (no hidden one), for Previous/Next agent with no Agents list drawn */
  shownMachinesRef: { readonly current: readonly Machine[] };
  followPaneMove: (machineId: string, from: string, to: string) => void;
  moveRefused: ReturnType<typeof useMoveRefused>;
  layoutRefused: ReturnType<typeof useLayoutRefused>;
  openPalette: ReturnType<typeof useCommandPalette>["openPalette"];
  lenses: ReturnType<typeof usePaneLens>["lenses"];
  setFindRequest: Dispatch<SetStateAction<{ paneId: string | null; serial: number }>>;
  setSettingsSection: ReturnType<typeof useSettingsDialog>["setSettingsSection"];
  setSettingsOpen: ReturnType<typeof useSettingsDialog>["setSettingsOpen"];
  setUpdateRemote: Dispatch<SetStateAction<boolean>>;
  addPcFocusReturn: ReturnType<typeof useMachineDialog>["addPcFocusReturn"];
  setAddPcPreset: ReturnType<typeof useMachineDialog>["setAddPcPreset"];
  setMachineDialog: ReturnType<typeof useMachineDialog>["setMachineDialog"];
  auth: ReturnType<typeof useAccessState>["auth"];
  canSignOut: ReturnType<typeof useAccessState>["canSignOut"];
  lock: () => Promise<void>;
  bell: ReturnType<typeof alertsBell>["bell"];
  enableNotifications: ReturnType<typeof useNotificationSwitch>["enableNotifications"];
  revealFiles: ReturnType<typeof useFilePanels>["revealFiles"];
  canReopenPanel: ReturnType<typeof useFilePanels>["canReopenPanel"];
  reopenClosedPanel: ReturnType<typeof useFilePanels>["reopenClosedPanel"];
  openWebPage: ReturnType<typeof useFilePanels>["openWebPage"];
  selectedSearchable: boolean;
  requestSearch: ReturnType<typeof useSearchRequest>["requestSearch"];
  split: ReturnType<typeof useSplitState>["split"];
  soloSlot: ReturnType<typeof useSplitState>["soloSlot"];
  guideShown: boolean;
  paneLocked: ReturnType<typeof usePaneLocked>;
}

/** The app's actions (keys, palette, menus, the sidebar) over App's state, built once per change of what they read. */
export function useAppActions({
  selectPane, snapshotRef, selectedPaneId, selectedMachineId, selectedPane, reorderCoordinator, load, afterTabCreate, settings, updateSettings, resolvedTheme, setView, view,
  terminalPeek, endPeek, setDrawerOpen, setSidebarCollapsed, openSidebarFilter, paneControls, paneActionsRef, setNewSessionMachineId, setNewTab, setNewSessionOpen,
  setSessionHistory, setWorktreeFor, tabStripMounted, appLayout, requestRename, requestCloseTab, selectionRef, movingPanes, selectTarget, selectTargetRef, picks,
  machinesRef, shownMachinesRef, followPaneMove, moveRefused, layoutRefused, openPalette, lenses, setFindRequest, setSettingsSection, setSettingsOpen, setUpdateRemote, addPcFocusReturn,
  setAddPcPreset, setMachineDialog, auth, canSignOut, lock, bell, enableNotifications, revealFiles, canReopenPanel, reopenClosedPanel, openWebPage, selectedSearchable,
  requestSearch, split, soloSlot, guideShown, paneLocked
}: AppActionInputs): AppActions {
  const latestSettings = useSettingsRef();
  const newTabTarget = (target?: { machineId: string; workspaceId: string }) => {
    const machineId = target?.machineId ?? selectionRef.current.machineId;
    const roster = machinesRef.current.find((m) => m.id === machineId)?.snapshot;
    // pane ids repeat across PCs: the selected pane counts only on the PC the tab is for
    const selectedPaneId = selectionRef.current.machineId === machineId ? selectionRef.current.paneId : null;
    const workspaceId = target?.workspaceId ?? roster?.panes.find((pane) => pane.pane_id === selectedPaneId)?.workspace_id;
    const workspace = roster?.workspaces.find((candidate) => candidate.workspace_id === workspaceId);
    if (!roster || !workspace) return null;
    const panes = roster.panes.filter((pane) => pane.workspace_id === workspace.workspace_id);
    const inFront = panes.find((pane) => pane.pane_id === selectedPaneId)
      ?? panes.find((pane) => pane.pane_id === roster.layouts?.find((layout) => layout.tab_id === workspace.active_tab_id)?.focused_pane_id)
      ?? panes[0];
    return { machineId, workspace, cwd: workspace.worktree?.checkout_path ?? inFront?.cwd ?? null, agent: inFront?.agent ?? null, panes };
  };

  const closeOffered = selectedPane !== null && auth?.role !== "watch" && !guideShown && !paneLocked(selectedPane.pane_id);
  const tabCloseOffered = selectedPane !== null && tabStripMounted && auth?.role !== "watch" && !guideShown;
  // a sidebar row's Rename tab and Close tab: the pick leaves the inbox (useSelectTarget's onPick), and the request waits
  // for the tab row that pick mounts (useRenameRequest keeps a request aimed at the pane being selected). It is aimed at
  // the pane the pick shows: a pick of a zoomed tab's other pane lands on the zoomed one (useSelectedLayout). A picked
  // terminal takes the focus in its own effects (PaneTerminal.tsx), and a tab the pick changes drops what its canvas
  // opened (PaneCanvas.tsx): the request comes a frame later, as a double-click's second press does on a tab its first
  // press opened, so the field or the confirmation stays
  const askTabOf = (ask: (machineId: string, paneId: string) => void) => ({ machineId, paneId }: { machineId: string; paneId: string }): void => {
    const snapshot = machinesRef.current.find((machine) => machine.id === machineId)?.snapshot;
    const tabId = snapshot?.panes.find((pane) => pane.pane_id === paneId)?.tab_id;
    const layout = snapshot?.layouts.find((entry) => entry.tab_id === tabId);
    const shown = layout?.zoomed && snapshot?.panes.some((pane) => pane.pane_id === layout.focused_pane_id) ? layout.focused_pane_id : paneId;
    // the row's own pane already selected: nothing moves, so the request can go now
    const picked = machineId === selectedMachineId && paneId === selectedPaneId;
    selectTarget(machineId, paneId);
    if (picked) ask(machineId, shown);
    else window.requestAnimationFrame(() => ask(machineId, shown));
  };
  const actions = useMemo<AppActions>(
    () => ({
      selectPane,
      selectAdjacentPane: (direction) => {
        const panes = rosterPanes(snapshotRef.current?.panes ?? [], selectedPaneId);
        if (panes.length === 0) return;
        const index = panes.findIndex((pane) => pane.pane_id === selectedPaneId);
        const next = panes[(index + direction + panes.length) % panes.length];
        if (next) selectPane(next.pane_id);
      },
      selectAdjacentTab: (direction) => {
        const roster = snapshotRef.current;
        const viewed: ViewedPane = (scope, id) => lastViewedPane(scope, selectedMachineId, id);
        const next = roster ? adjacentTabPane(roster, selectedPaneId, direction, viewed, pinnedTabIds(latestSettings.current.pinnedTabs, selectedMachineId, roster.panes), collieTabs(latestSettings.current, roster)) : null;
        if (next) selectPane(next);
      },
      selectTabNumber: (number) => {
        const roster = snapshotRef.current;
        const viewed: ViewedPane = (scope, id) => lastViewedPane(scope, selectedMachineId, id);
        const next = roster ? numberedTabPane(roster, selectedPaneId, number, viewed, pinnedTabIds(latestSettings.current.pinnedTabs, selectedMachineId, roster.panes), collieTabs(latestSettings.current, roster)) : null;
        if (next) selectPane(next);
      },
      selectAdjacentWorkspace: (direction) => {
        const roster = snapshotRef.current;
        if (!roster) return;
        const unfolded = (): string[] => {
          const byId = new Map(roster.workspaces.map((workspace) => [workspace.workspace_id, workspace]));
          const ordered = reorderCoordinator.order(selectedMachineId, roster.workspaces.map((workspace) => workspace.workspace_id)).flatMap((id) => byId.get(id) ?? []);
          const selectedWorkspaceId = roster.panes.find((pane) => pane.pane_id === selectedPaneId)?.workspace_id ?? null;
          const folded = (repoKey: string) => repoKey !== "" && storedWorktreeCollapsed(selectedMachineId, [repoKey]).has(repoKey);
          const backgroundFolded = settings.sidebarBackgroundWorkspaces ? storedBackgroundFolded(selectedMachineId) : null;
          const blocked = new Set(roster.panes.filter((pane) => pane.agent_status === "blocked").map((pane) => pane.workspace_id));
          return sidebarWorkspaceSteps(ordered, pinnedWorkspaceIds(currentSidebarPins(), selectedMachineId), folded, selectedWorkspaceId, backgroundFolded, blocked);
        };
        const order = drawnWorkspaceRows(selectedMachineId) ?? unfolded();
        const viewed: ViewedPane = (scope, id) => lastViewedPane(scope, selectedMachineId, id);
        const next = adjacentWorkspacePane(roster, order, selectedPaneId, direction, viewed);
        if (next) selectPane(next);
      },
      selectAdjacentAgent: (direction) => {
        const current = selectedPaneId === null ? null : { machineId: selectedMachineId, paneId: selectedPaneId };
        // a pane behind another one's zoom is passed over: picking it would land on the zoomed pane
        const reachable = (target: AgentTarget): boolean => !zoomedAway(shownMachinesRef.current, target);
        const drawn = drawnAgentList();
        const list = drawn === null ? null : { visible: drawn.visible.filter(reachable), all: drawn.all };
        const next = stepAgent(list, () => agentStepOrder(shownMachinesRef.current, currentSidebarPins()).filter(reachable), current, direction);
        if (next) selectTarget(next.machineId, next.paneId);
      },
      setView,
      counted: appCounted((): AppCountingState => ({ actions, machineId: selectedMachineId, tabTarget: newTabTarget() !== null })),
      toggleView: (source) => { if (terminalPeek !== null) endPeek(); else setView(view === "chat" ? "terminal" : "chat", source); setDrawerOpen(false); },
      focusInput: () => { paneControls.current?.focusInput(); },
      scrollPage: (direction) => paneControls.current?.scrollPage(direction),
      openNewSession: () => {
        setDrawerOpen(false);
        setNewSessionMachineId(selectedMachineId);
        setNewTab(null);
        setNewSessionOpen(true);
      },
      openNewTab: (target) => {
        const found = newTabTarget(target);
        if (!found) return;
        const { machineId, workspace, cwd } = found;
        setDrawerOpen(false);
        setNewSessionMachineId(machineId);
        setNewTab({ workspaceId: workspace.workspace_id, workspaceLabel: workspace.label, cwd, number: workspace.tab_count + 1, collie: target?.collie === true });
        setNewSessionOpen(true);
      },
      renameTab: () => {
        if (selectedPaneId === null || !tabStripMounted || !appLayout.rename) return;
        setDrawerOpen(false);
        requestRename(selectedMachineId, selectedPaneId);
      },
      openTerminalTab: async (target) => {
        const found = newTabTarget(target);
        if (!found) return;
        const asked = selectionRef.current;
        const ahead = catchTypeAhead();
        let created: Awaited<ReturnType<typeof host.workspaces.createTab>>;
        try {
          const ask = (cwd: string | null) => host.workspaces.createTab({ workspace_id: found.workspace.workspace_id, cwd, label: null, agent: null }, found.machineId);
          // the workspace's folder is gone (a removed worktree): asked with no folder, the server starts the tab where a
          // split would, at home once the workspace's own folder is gone too (#4819)
          created = await ask(found.cwd).catch((reason: unknown) => {
            if (found.cwd !== null && reason instanceof ApiError && reason.code === "invalid_cwd") return ask(null);
            throw reason;
          });
        } catch (reason) {
          ahead?.drop();
          throw reason;
        }
        const alreadyInRoster = machinesRef.current.find((machine) => machine.id === found.machineId)?.snapshot?.panes.some((pane) => pane.pane_id === created.pane_id) === true;
        if (!alreadyInRoster) {
          optimisticRoster.injectProvisionalTab(found.machineId, {
            workspaceId: found.workspace.workspace_id,
            paneId: created.pane_id,
            tabId: (created as { tab_id?: string }).tab_id,
            label: null,
            cwd: found.cwd,
            agent: null,
          });
        }
        afterTabCreate(() => optimisticRoster.isProvisionalPane(found.machineId, created.pane_id)
          || !machinesRef.current.find((machine) => machine.id === found.machineId)?.snapshot?.panes.some((pane) => pane.pane_id === created.pane_id));
        const still = selectionStill(asked, selectionRef.current);
        ahead?.handTo(found.machineId, created.pane_id, still);
        if (still) selectTargetRef.current(found.machineId, created.pane_id);
      },
      moveTabToWorkspace: async ({ machineId, tabId, workspaceId, notice }) => {
        const roster = machinesRef.current.find((m) => m.id === machineId)?.snapshot;
        const from = roster?.panes.find((pane) => pane.tab_id === tabId)?.pane_id ?? null;
        const moving = from === null ? null : paneStorageId(machineId, from);
        if (moving !== null) movingPanes.current.add(moving);
        try {
          const moved = await host.workspaces.moveTabToWorkspace(tabId, workspaceId, machineId);
          if (from === null) return;
          // the pane changed its ID with its workspace: what was kept under the old one, and the view showing it,
          // go with it; the server's pane-moved for the same move finds nothing left to carry
          followPaneMove(machineId, from, moved.pane_id);
        } catch (err) {
          if (notice) moveRefused(err);
          throw err;
        } finally {
          if (moving !== null) movingPanes.current.delete(moving);
          void load();
        }
      },
      openSessionHistory: (target) => {
        const found = newTabTarget(target);
        if (!found) return;
        const agent = sessionHistoryListAgent(target, found.agent, found.panes.map((pane) => pane.agent));
        if (agent === null) return;
        const selected = selectionRef.current.machineId === found.machineId ? selectionRef.current.paneId : null;
        const tabs = machinesRef.current.find((m) => m.id === found.machineId)?.snapshot?.tabs ?? [];
        const tabNumber = (tabId: string) => tabs.find((tab) => tab.tab_id === tabId)?.number ?? Number.MAX_SAFE_INTEGER;
        const askingPaneId = target?.paneId ?? null;
        const paneId = sessionHistorySourcePane(agent, [...found.panes].sort((one, other) => tabNumber(one.tab_id) - tabNumber(other.tab_id)), { workspaceId: found.workspace.workspace_id, askingPaneId, selectedPaneId: selected });
        setDrawerOpen(false);
        setSessionHistory({ machineId: found.machineId, workspaceId: found.workspace.workspace_id, agent, paneId, askingPaneId, selectedPaneId: selected });
      },
      openWorktree: (mode) => {
        const found = newTabTarget();
        const machine = machinesRef.current.find((candidate) => candidate.id === found?.machineId);
        if (!found || machine?.state !== "connected" || !worktreesStartHere(found.machineId, found.workspace, machine.snapshot?.herdr_lifetime)) return;
        setDrawerOpen(false);
        setWorktreeFor({ machineId: found.machineId, machineName: machine.name, workspace: found.workspace, mode });
      },
      openPalette,
      agentStarted: (machineId, paneId) => lenses.startedAgent(lensOwner(machineId, paneId), window.matchMedia?.("(pointer: coarse)").matches === true),
      openFind: () => {
        if (selectedPaneId === null) return;
        if (terminalPeek?.paneId !== selectedPaneId || terminalPeek.machineId !== selectedMachineId) setView("terminal", null);
        setDrawerOpen(false);
        setFindRequest((request) => ({ paneId: selectedPaneId, serial: request.serial + 1 }));
      },
      openSettings: () => {
        setDrawerOpen(false);
        setSettingsSection(null);
        setSettingsOpen(true);
      },
      openAddPc: (preset) => {
        setSettingsOpen(false);
        setUpdateRemote(false);
        addPcFocusReturn.current = true;
        setAddPcPreset(preset ?? null);
        setMachineDialog("new");
      },
      connectPc: (machine, update = false) => {
        setSettingsOpen(false);
        if (pairedPc(machine) && !update) {
          const at = picks.current;
          void load().finally(() => { if (picks.current === at) selectTarget(machine.id, null); });
          return;
        }
        setUpdateRemote(update);
        addPcFocusReturn.current = true;
        setMachineDialog(machine);
      },
      toggleSidebar: () => {
        if (window.matchMedia("(max-width: 768px)").matches) setDrawerOpen((open) => !open);
        else setSidebarCollapsed((collapsed) => !collapsed);
      },
      openSidebarFilter,
      sortWorkspacesByName: auth?.role === "watch" ? null : (machineId) => {
        const roster = machinesRef.current.find((machine) => machine.id === machineId);
        if (roster?.snapshot == null || roster.state !== "connected" || roster.view_only === true) return;
        sortWorkspacesByName(reorderCoordinator, machineId, roster.snapshot.workspaces, pinnedWorkspaceIds(currentSidebarPins(), machineId), (move) => host.workspaces.moveWorkspace(move.workspaceId, move.insertIndex, machineId))
          .catch((err: unknown) => moveRefused(err));
      },
      toggleTheme: () => updateSettings({ theme: resolvedTheme === "dark" ? "light" : "dark" }),
      lock: canSignOut ? lock : null,
      enableNotifications: bell.run === enableNotifications ? () => void enableNotifications() : null,
      refresh: () => void load(),
      openFiles: selectedPaneId !== null ? () => { setDrawerOpen(false); revealFiles(); } : null,
      reopenPanel: canReopenPanel ? () => { setDrawerOpen(false); reopenClosedPanel(); } : null,
      // the page is this PC's whichever PC is selected: the browser reaches it under the app's own host,
      // which in the hosted shell is not the PC (and its frame-src frames no other port)
      openLocalPage: settings.webLinks === "panel" && shellMode() !== "relay" ? (url) => { setDrawerOpen(false); openWebPage(url, false, LOCAL_MACHINE); } : null,
      searchConversation: selectedSearchable && selectedPaneId !== null ? () => requestSearch(split ? split.active : soloSlot, selectedMachineId, selectedPaneId) : null,
      ...layoutActions({ selectedPaneId, offer: appLayout, paneSplits: !selectedPane?.own_tab, selection: selectionRef, roster: snapshotRef, load, selectPane, layoutRefused }),
      closePane: !closeOffered ? null : () => {
        const target = snapshotRef.current?.panes.find((pane) => pane.pane_id === selectionRef.current.paneId);
        if (target) closeFromPaneMenu(paneActionsRef.current, target);
      },
      closeTab: !tabCloseOffered ? null : () => requestCloseTab(selectedMachineId, selectedPaneId!),
      closeOtherTabs: !tabCloseOffered ? null : () => requestCloseTab(selectedMachineId, selectedPaneId!, "others"),
      closeTabsToRight: !tabCloseOffered ? null : () => requestCloseTab(selectedMachineId, selectedPaneId!, "right"),
      // the row's menu offers Rename only on a PC whose layout renames, and the tab row checks that and the lock again, as for the palette
      renameTabOf: auth?.role === "watch" || guideShown ? null : askTabOf(requestRename),
      closeTabOf: auth?.role === "watch" || guideShown ? null : askTabOf(requestCloseTab),
    }),
    [closeOffered, tabCloseOffered, requestCloseTab, requestRename, auth?.role, guideShown, revealFiles, canReopenPanel, reopenClosedPanel, selectPane, selectTarget, selectedPaneId, selectedPane?.own_tab, selectedMachineId, appLayout, reorderCoordinator, tabStripMounted, setView, view, terminalPeek, endPeek, updateSettings, resolvedTheme, canSignOut, lock, bell.run, enableNotifications, load, afterTabCreate, layoutRefused, moveRefused, lenses, openSidebarFilter, selectedSearchable, requestSearch, split, soloSlot, settings.webLinks, settings.sidebarBackgroundWorkspaces, openWebPage],
  );
  return actions;
}
