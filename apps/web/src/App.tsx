import { RosterContext, useRosterMachines } from "./lib/rosterStore.ts";
import { cn } from "./components/ui/cn.ts";
import { PagePcs } from "./components/PagePcs.tsx";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Bell, CircleHelp, FolderOpen, GitPullRequest, Link, PanelsTopLeft, Search, TextSearch } from "lucide-react";

import type { HerdrPane, PaneDirection } from "../../../packages/protocol/protocol.ts";
import { authenticate, declinePendingKey, fetchAgentKinds, movePaneBeside, shareSeen, swapPaneWith } from "./lib/api.ts";
import { useOptimisticMachines } from "./lib/optimisticRoster.ts";
import { prefetchAgentKinds } from "./lib/dialogCache.ts";
import { warmPaneSwitch } from "./lib/hoverPrefetch.ts";
import { hostedAccountItems, openGroupItems, useGroupClosedWhenEmpty, useMoreMenu } from "./lib/moreMenu.ts";
import { displayPaneTitle, tabPaneTitle } from "./components/SidebarParts.tsx";
import { endSignIn } from "./lib/signOut.ts";
import { type PaneActions } from "./components/PaneCanvas.tsx";
import { MachineSessionsProvider } from "./lib/machineSessionContext.tsx";
import { paneCovered, paneContentKey, paneContentPresented } from "./lib/panePresentation.ts";
import { finishPaneTiming, firstScreenPaint, startPaneTiming } from "./lib/deviceTimings.ts";
import { paneTabPanelLabel } from "./lib/paneRegion.ts";
import { AccessGate } from "./components/AccessGate.tsx";
import { SetupGuideResume } from "./components/SetupGuideResume.tsx";
import { useOtherDevice, useSetupGuide } from "./lib/useSetupGuide.ts";
import { armHints, browserStorage, setupRowState } from "./lib/firstHints.ts";
import { alertsFailed, alertsHere, alertsSurfaces } from "./lib/setupGuideFlow.ts";
import { pushSupported, registeredPushEndpoint } from "./lib/push.ts";
import { confirmation } from "./lib/pushConfirm.ts";
import { SetupProgressRow } from "./components/SetupProgressRow.tsx";
import { askAddConnection } from "./lib/addConnectionRequest.ts";
import { FirstStartHints } from "./components/FirstStartHints.tsx";
import { useUnsentRecovery } from "./lib/useUnsentRecovery.ts";
import { usePreferencesSync } from "./lib/preferencesSync.ts";
import { setTabLabelLearning, settleTabLabels, subscribeTabLabels } from "./lib/tabLabels.ts";
import { customTabLabel, tabLabel } from "./lib/tabName.ts";
import { loadedOnSettingsEntry } from "./lib/settingsHistory.ts";
import { useSettingsDialog } from "./lib/useSettingsDialog.ts";
import { usePhoneSheetBack } from "./lib/sheetHistory.ts";
import { SHEET_QUERY } from "./lib/sheets.ts";
import { linksSomewhere, readLink } from "./lib/deepLink.ts";
import { pageAddress, pageSearch } from "./lib/pageQuery.ts";
import { copyText } from "./lib/clipboard.ts";
import { AppLayoutContext, appLayoutOf, MachineContext } from "./lib/machineContext.tsx";
import { addPcExit, addPcMoreItem, MachineActionBanner, MachineSidebar } from "./components/MachineSidebar.tsx";
import { HeaderPcSwitch } from "./components/HeaderPcSwitch.tsx";
import { machineTitle } from "./lib/relay/otherPcs.ts";
import { machineLogoutWarning } from "./components/MachineLogoutMark.tsx";
import { SidebarResizer } from "./components/SidebarResizer.tsx";
import { SidebarRail } from "./components/SidebarRail.tsx";
import { BackgroundAgentAnnouncer } from "./components/BackgroundAgentAnnouncer.tsx";
import { type PanePresence, SidebarActivityProvider, useSidebarActivityState } from "./lib/sidebarActivity.tsx";
import { useAgentStateStamping } from "./lib/useAgentStateSince.ts";
import { FilePanelResizer } from "./components/FilePanelResizer.tsx";
import { type RowMenuItem } from "./components/RowMenu.tsx";
import { headerCrumb, showsChat } from "./lib/headerCrumb.ts";
import { type Machine, LOCAL_MACHINE, paneStorageId } from "../../../packages/protocol/machines.ts";
import type { WorkspacePrSelection } from "./lib/useSidebarPullRequests.ts";
import { inNativeApp } from "./lib/nativeApp.ts";
import { useTellAppWhichPc } from "./lib/useTellAppWhichPc.ts";
import { setUsageMachines } from "./lib/usage.ts";
import { serverIdOfPath, shellMode } from "./lib/shellMode.ts";
import { usePairedNotices } from "./lib/usePairedNotices.ts";
import { takeAuthTokenFromUrl } from "./lib/authLink.ts";
import { rosterPanes } from "./lib/dagPane.ts";
import { syncAgentStep } from "./lib/adjacentTarget.ts";
import { lastViewedPane, rememberViewedPane } from "./lib/lastViewedPane.ts";
import { movedSidebarPins } from "./lib/sidebarPins.ts";
import { movedAgentGroup } from "./lib/namedAgentGroups.ts";
import { ReorderContext } from "./lib/machineContext.tsx";
import { pcLoadOn, shownSidebarLists, useSettings } from "./lib/settings.ts";
import { usePaneLocked } from "./lib/paneLocks.ts";
import { useHiddenMachines, useShownMachines } from "./lib/hiddenMachines.ts";
import { formatKeys, shortcutDisplayKeys, useShortcuts } from "./lib/shortcuts.ts";
import { useHerdrPrefixKeys } from "./lib/herdrKeys.ts";
import { useMediaQuery } from "./lib/useMediaQuery.ts";
import { CRAMPED_QUERY, tabRowHidden, withoutTabTwins } from "./lib/paneCanvas.ts";
import { useTabSheet } from "./lib/useTabSheet.ts";
import type { PaneView, PaneControls } from "./lib/actions.ts";
import { removePushSubscription } from "./lib/push.ts";
import { resetPushHealth, usePushHealth } from "./lib/pushHealth.ts";
import { useUpdates } from "./lib/updates.ts";
import { desktopUpdateBridge, useDesktopUpdate } from "./lib/desktopUpdate.ts";
import { DesktopUpdateNotice, UpdateNotice } from "./components/UpdateControls.tsx";
import { RestoreNotice } from "./components/RestoreNotice.tsx";
import { LanExposureNotice } from "./components/LanExposureNotice.tsx";
import { PushHealthNotice } from "./components/PushHealthNotice.tsx";
import { RelayNotice } from "./components/RelayNotice.tsx";
import { MoveSuggestion } from "./components/MoveSuggestion.tsx";
import { SecurityNotice } from "./components/SecurityNotice.tsx";
import { InstallHint } from "./components/InstallHint.tsx";
import { DesktopAppHint } from "./components/DesktopAppHint.tsx";
import { DevicePairedNotice, DeviceRemovedNotice } from "./components/DevicePairedNotice.tsx";
import { UnconfirmedPcNotices } from "./components/UnconfirmedPcNotices.tsx";
import "./components/RelayShell.css";
import "./components/AccountPcs.css";
import "./components/AccountMethods.css";
import { useHostedSignIn } from "./lib/account/hostedSignIn.ts";
import { ownWindowHere } from "./lib/account/addThisPc.ts";
import { desktopAccount } from "./lib/account/desktop.ts";
import { PendingKeys } from "./components/PendingKeys.tsx";
import { RelayPairingPrompt } from "./components/RelayPairingPrompt.tsx";
import { RemotePairingPrompt } from "./components/RemotePairingPrompt.tsx";
import { useOwnWindowPrompts } from "./lib/useOwnWindowPrompts.ts";
import { TelemetryNotice } from "./components/TelemetryControls.tsx";
import { folderQueryFor } from "./lib/paletteFolders.ts";
import { BrowserPanelSlot } from "./components/BrowserPanelSlot.tsx";
import { WebPanelContext } from "./lib/webPanel.ts";
import { directHostOf, useDirectNotice } from "./lib/directNotice.ts";
import { relayNoticeOf, useRelayNotice } from "./lib/relayNotice.ts";
import { useAccountSignedIn } from "./lib/account/useAccountSignedIn.ts";
import { usePaneObserving } from "./lib/paneObserving.ts";
import { OpenFileContext } from "./lib/filePaths.ts";
import { useAccessState, useLockedRef, usePairFromAddress } from "./lib/useAccess.ts";
import { useLocalHealth } from "./lib/useLocalHealth.ts";
import { useMachinesRef, useRecentFolderMemory, useRefetchTimer, useRosterError, useRosterEvents, useRosterLoader, useRosterState } from "./lib/useMachineRoster.ts";
import { useMachineDialog } from "./lib/useMachineDialog.ts";
import { useNewSessionMachine, useNewSessionState, useSessionHistoryList } from "./lib/useNewSessionDialog.ts";
import { useCommandPalette } from "./lib/useCommandPalette.ts";
import { useRenameRequest } from "./lib/useRenameRequest.ts";
import { useSearchRequest } from "./lib/useSearchRequest.ts";
import { fileViewerKey, useFilePanels } from "./lib/useFilePanels.ts";
import { usePaneCoverage } from "./lib/usePaneCoverage.ts";
import { useT } from "./lib/i18n.ts";
import { useConnectionChip, useServerMessageHandler } from "./lib/useConnectionChip.ts";
import { connectionWord, useHeaderConnection } from "./lib/headerConnection.ts";
import { useRestoreHeld } from "./lib/pageRestore.ts";
import { StatusBar } from "./components/StatusBar.tsx";
import { NoticeSlot } from "./components/NoticeSlot.tsx";
import { StoppedSessionsNotice } from "./components/StoppedSessionsNotice.tsx";
import { StoppedSessionsContext, useStoppedSessions } from "./lib/stoppedSessions.ts";
import { PcLoadStatus } from "./components/MachineStats.tsx";
import { SessionSummaryContext, type SessionSummary, nextWaitingTarget, pageTitle, sessionCountsAcross, setIconBadge, tabPosition, useDrawerDialog, useWaitingRosters } from "./lib/headerSessions.ts";
import { carryMovedPane, movedView } from "./lib/paneMove.ts";
import { useScreenWakeLock } from "./lib/wakeLock.ts";
import { useSidebarLayout } from "./lib/useSidebarLayout.ts";
import { useSidebarPeek } from "./lib/sidebarPeek.ts";
import { useAlertPrefs, useAlertRefs } from "./lib/useAlerts.ts";
import { useAlertSignals } from "./lib/useAlertSignals.ts";
import { useNotificationState, useNotificationSwitch } from "./lib/useNotifications.ts";
import { alertsBell } from "./lib/alertsBell.ts";
import { type SplitTarget } from "./lib/split.ts";
import { paneMoveNotice, useLayoutNotice, useLayoutRefused, useMoveRefused } from "./lib/useLayoutNotice.ts";
import { PaneOpenContext, PanePressContext } from "./lib/paneSubmitContext.ts";
import { CrashProbe, RegionCrash } from "./components/AppCrash.tsx";
import { RenderBoundary } from "./components/RenderBoundary.tsx";
import { usePaneLens, usePaneLensState, usePaneViewPicks } from "./lib/usePaneLens.ts";
import { useShownCount } from "./lib/usageCounters.ts";
import { moreFilesRun } from "./lib/appCounting.ts";
import { useSplitLayout, useSplitRecheck, useSplitState } from "./lib/useSplitView.ts";
import { linkSelects, useLinkLanding, useMachineGone, useNotificationTargets, useSelectedLayout, useSelectedMachine, useSelectedPane, useSelectionMark, useSelectionState, useSelectPane, useSelectTarget } from "./lib/useSelection.ts";
import { useAddressBar } from "./lib/useAddressBar.ts";
import { sessionMenuLines, sizeWords, useSessionStats, workedWords } from "./lib/sessionStats.ts";
import { LazyFilesHost, LazySurface } from "./components/LazySurface.tsx";
import { FapThreadView, FilesDialog, SettingsDialog, SetupGuide } from "./components/lazySurfaces.ts";
import { FileViewer } from "./components/lazyViewers.ts";
import { readFapLink, stripFapParams, writeFapParams, type FapSurfaceLink } from "./lib/fapSurface.ts";

import { AppHeader, AppStarting } from "./AppHeader.tsx";
import { AppPaneSlots } from "./AppPaneSlots.tsx";
import { AppDialogs } from "./AppDialogs.tsx";
import { useAppActions } from "./lib/useAppActions.ts";
const APP_TITLE = "Ovis";

function RosterActivity({ listed, shown, selectedMachineId, selectedPaneId, presentedPaneId, panePresence, onOpen, children }: {
  listed: Machine[]; shown: Machine[]; selectedMachineId: string; selectedPaneId: string | null; presentedPaneId: string | null;
  panePresence: () => PanePresence; onOpen: (machineId: string, paneId: string) => void; children: ReactNode;
}) {
  const machines = useOptimisticMachines(useRosterMachines(listed));
  const sidebarMachines = useOptimisticMachines(useRosterMachines(shown));
  const activity = useSidebarActivityState(machines, selectedMachineId, presentedPaneId, panePresence, shareSeen);
  useAgentStateStamping(machines, activity);

  const machine = machines.find((m) => m.id === selectedMachineId);
  const pane = machine?.snapshot?.panes.find((p) => p.pane_id === selectedPaneId);
  const title = pane ? displayPaneTitle(pane) : null;
  const tabTitle = pane ? tabPaneTitle(pane) : null;
  const workspace = machine?.snapshot?.workspaces.find((w) => w.workspace_id === pane?.workspace_id)?.label ?? pane?.workspace_id;
  const name = machineTitle(machine, selectedMachineId);
  const waitingRosters = useWaitingRosters(sidebarMachines, machine, activity.status);
  const sessionTally = sessionCountsAcross(waitingRosters);
  useEffect(() => {
    document.title = pageTitle(tabTitle, APP_TITLE, sessionTally.waiting);
  }, [tabTitle, sessionTally.waiting]);
  // the badge is the app's, shared with other windows: one that has read no roster yet leaves it alone; once one has,
  // the badge follows this window's count as the title does, cleared when its rosters go away
  const hasWaitingRoster = waitingRosters.length > 0;
  const badgeOwned = useRef(false);
  useEffect(() => {
    if (hasWaitingRoster) badgeOwned.current = true;
    if (badgeOwned.current) setIconBadge(sessionTally.waiting);
  }, [hasWaitingRoster, sessionTally.waiting]);
  const nextWaiting = nextWaitingTarget(waitingRosters, { machineId: selectedMachineId, paneId: selectedPaneId });
  const nextMachine = nextWaiting?.machineId;
  const nextPane = nextWaiting?.paneId;
  const summary = useMemo(() => ({
    title,
    crumb: title !== null && workspace !== undefined ? headerCrumb({ machine: name, machineCount: machines.length, workspace, title, cwd: pane?.cwd }) : null,
    waiting: sessionTally.waiting,
    openNext: nextMachine !== undefined && nextPane !== undefined ? () => onOpen(nextMachine, nextPane) : null,
  }), [title, workspace, name, machines.length, pane?.cwd, sessionTally.waiting, nextMachine, nextPane, onOpen]);
  return <SidebarActivityProvider value={activity}><SessionSummaryContext.Provider value={summary}>
    <BackgroundAgentAnnouncer machines={sidebarMachines} openMachineId={selectedMachineId} openPaneId={presentedPaneId} />
    {children}
  </SessionSummaryContext.Provider></SidebarActivityProvider>;
}

export function App() {
  const t = useT();
  const apple = /Mac|iPhone|iPad/.test(navigator.platform);
  const { settings, resolvedTheme, resolvedEntry, resolvedLanguage, update: updateSettings } = useSettings();
  const hiddenMachines = useHiddenMachines();
  const { alerts, alertsRef, alertsOn, alertsOnRef } = useAlertPrefs({ settings, resolvedLanguage });
  const { locked, setLocked, lockReason, pairCode, consumePairCode, pairingUnconfirmed, onPaired, auth, canSignOut, security, readBridgeHealth } = useAccessState({ ui: settings.uiFontFamily, chat: settings.chatFontFamily });
  const desktop = desktopAccount() !== null;
  const desktopDrive = desktop && locked === false && auth?.role === "drive" && ownWindowHere(auth) && shellMode() !== "relay";
  const { machineSessions, machines, store, setMachines, machineRosterLoaded, setMachineRosterLoaded, desktopAccountVisible } = useRosterState(desktopDrive);
  const [initialLink] = useState(() => {
    if (!linksSomewhere(pageSearch())) return null;
    const link = readLink(pageSearch());
    return loadedOnSettingsEntry() ? { ...link, settings: null, section: null } : link;
  });
  const [fapSurface, setFapSurface] = useState<{
    readonly link: FapSurfaceLink | null;
    readonly open: boolean;
    readonly activated: boolean;
  }>(() => {
    const initial = readFapLink(pageSearch());
    return { link: initial, open: initial !== null, activated: initial !== null };
  });
  const fapLink = fapSurface.link;
  const fapOpen = fapSurface.open;
  const fapActivated = fapSurface.activated;
  const fapOpenRef = useRef(fapOpen);
  fapOpenRef.current = fapOpen;
  const closeFapSurface = useCallback(() => {
    fapOpenRef.current = false;
    setFapSurface((prev) => (prev.open ? { ...prev, open: false } : prev));
    const nextSearch = stripFapParams(pageSearch());
    if (nextSearch !== pageSearch()) {
      window.history.replaceState(window.history.state, "", pageAddress(window.location.pathname, nextSearch, window.location.hash));
    }
  }, []);
  const closeFapIfOpen = useCallback(() => {
    if (fapOpenRef.current) closeFapSurface();
  }, [closeFapSurface]);
  const toggleFapSurface = useCallback(() => {
    const nextOpen = !fapOpenRef.current;
    fapOpenRef.current = nextOpen;
    if (nextOpen) {
      const active = fapLink ?? {};
      setFapSurface({ link: active, open: true, activated: true });
      const nextSearch = writeFapParams(pageSearch(), active);
      if (nextSearch !== pageSearch()) {
        window.history.replaceState(window.history.state, "", pageAddress(window.location.pathname, nextSearch, window.location.hash));
      }
    } else {
      setFapSurface((prev) => (prev.open ? { ...prev, open: false } : prev));
      const nextSearch = stripFapParams(pageSearch());
      if (nextSearch !== pageSearch()) {
        window.history.replaceState(window.history.state, "", pageAddress(window.location.pathname, nextSearch, window.location.hash));
      }
    }
  }, [fapLink]);
  const handleFapThreadChange = useCallback((threadId: string | undefined, harness?: string) => {
    setFapSurface((prev) => {
      const next: FapSurfaceLink = {
        ...(prev.link ?? {}),
        threadId,
        ...(harness !== undefined ? { harness } : {}),
      };
      const nextSearch = writeFapParams(pageSearch(), next);
      if (nextSearch !== pageSearch()) {
        window.history.replaceState(window.history.state, "", pageAddress(window.location.pathname, nextSearch, window.location.hash));
      }
      return { ...prev, link: next };
    });
  }, []);
  const handleFapPop = useCallback((search: string) => {
    const parsed = readFapLink(search);
    if (parsed !== null) {
      fapOpenRef.current = true;
      setFapSurface({ link: parsed, open: true, activated: true });
    } else if (fapOpenRef.current) {
      fapOpenRef.current = false;
      setFapSurface((prev) => (prev.open ? { ...prev, open: false } : prev));
    }
  }, []);
  useRecentFolderMemory({ machines });
  const { selectedMachineId, setSelectedMachineId, selectedMachine, snapshot } = useSelectedMachine({ initialLink, machines });
  const { machinesRef } = useMachinesRef({ machines, store });
  const [updateRemote, setUpdateRemote] = useState(false);
  const { machineDialog, setMachineDialog, addPcPreset, setAddPcPreset, addPcFocusReturn, closeMachineDialog } = useMachineDialog();
  const { newSessionMachineId, setNewSessionMachineId } = useNewSessionMachine();
  // a PC this one only watches there (Machine.view_only) is drawn as a watching device draws every PC
  const viewOnly = useCallback((machineId: string): boolean => auth?.role === "watch" || machines.find((machine) => machine.id === machineId)?.view_only === true, [auth?.role, machines]);
  const stoppedSessions = useStoppedSessions(machines, (machineId) => !viewOnly(machineId));
  const { health, localFreshness, shownHealth, readLocalHealth } = useLocalHealth();
  useTellAppWhichPc(health === null ? undefined : health.web_ui?.server_id ?? "", machines.find((machine) => machine.id === LOCAL_MACHINE)?.name);
  useEffect(() => { setUsageMachines(machines); }, [machines]);
  const exposure = health?.lan_exposure ?? health?.direct_exposure;
  const exposureDirect = !health?.lan_exposure || health.lan_exposure.direct === true;
  const noticeScope = serverIdOfPath(window.location.pathname) ?? "";
  const directNotice = useDirectNotice(noticeScope, directHostOf(health));
  const accountSignedIn = useAccountSignedIn();
  const relayNoticeInfo = relayNoticeOf(health, accountSignedIn !== null);
  const relayNotice = useRelayNotice(noticeScope, relayNoticeInfo);
  const { error, setError, carrierLost, setCarrierLost } = useRosterError();
  const { layoutNotice, setLayoutNotice } = useLayoutNotice();
  const pendingAccess = locked === true ? false : auth === null ? undefined : auth.authenticated && auth.role === "drive" && auth.via !== "open";
  const { pairedNotices, setPairedNotices, dismissPairedNotice, relayPairings, setRelayPairings, remotePairings, setRemotePairings, removedNotices, setRemovedNotices, dismissRemovedNotice, pendingKeys, setPendingKeys, clearPendingKeys } = usePairedNotices(pendingAccess, auth?.role === "watch");
  const ownWindow = ownWindowHere(health?.auth);
  const { prompts, reread: rereadOwnJoins } = useOwnWindowPrompts(relayPairings, pendingKeys, { ownWindow, unlocked: locked === false, machineSessions });
  const updates = useUpdates(locked === false);
  const desktopUpdate = useDesktopUpdate();
  const { selectedPaneId, setSelectedPaneId, notificationViewTarget, setNotificationViewTarget, terminalPeek, setTerminalPeek, endPeek, pendingLink, linkLanded, setLinkLanded, rosterSeq, linkSince, selectionSince, rosterTick, setRosterTick, linkTick, setLinkTick } = useSelectionState({ initialLink });
  const { otherRecheck, otherRosterTick, setOtherRosterTick } = useSplitRecheck();
  const { rosterIn, pendingFile, selectionHint, setHeaderNote, note, autoSelected, setAutoSelected } = useLinkLanding({ initialLink, otherRecheck, setOtherRosterTick, pendingLink, rosterSeq, setRosterTick, linkLanded, t });
  const { drawerOpen, setDrawerOpen, drawerOpenRef, toggleDrawerByButton, secondTapOfOpening, wideScreen, sidebarCollapsed, setSidebarCollapsed, sidebarWidth, setSidebarWidth, filePanelAvailable, filePanelWidth, setFilePanelWidth, sidebarFilterRequest, openSidebarFilter } = useSidebarLayout({ initialLink });
  const { peeking: sidebarPeeking, sidebarRef: peekSidebarRef, toggleRef: peekToggleRef, toggleHandlers: peekToggleHandlers, sidebarHandlers: peekSidebarHandlers } = useSidebarPeek(settings.sidebarPeek && wideScreen && sidebarCollapsed);
  const { selectionRef, movingPanes } = useSelectionMark({ selectedMachineId, selectedPaneId });
  const { lens, setLens, viewPicks, setViewPicks } = usePaneLensState();
  const { split, setSplit, soloSlot, endSplit, splitRef, splitShownRef, lastKeyAtRef, paneDragging, setPaneDragging, gridDrop, gridDropRef, showGridDrop, hideDropTarget, clearDropPreview, paneAreaRef, tabDrag, draggedPaneRef, markSwap, markMove } = useSplitState();
  const { paletteOpen, paletteQuery, openPalette, setPaletteOpen } = useCommandPalette();
  const paneControls = useRef<PaneControls | null>(null);
  const [findRequest, setFindRequest] = useState<{ paneId: string | null; serial: number }>({ paneId: null, serial: 0 });
  const { searchRequest, requestSearch } = useSearchRequest(setDrawerOpen);
  const searchable = useCallback((machineId: string, pane: HerdrPane, lens: PaneView): boolean =>
    showsChat(pane, lens) && machineSessions.peek(machineId)?.socket.canSearchConversation() === true, [machineSessions]);
  const { renameRequest, requestRename, clearRenameRequest } = useRenameRequest(selectedMachineId, selectedPaneId);
  const { renameRequest: closeTabRequest, requestRename: requestCloseTab, clearRenameRequest: clearCloseTabRequest } = useRenameRequest(selectedMachineId, selectedPaneId);
  const hostedSignIn = useHostedSignIn();
  // where Add a PC leads on a phone: a PC reached through the hosted app (in a browser or in the phone app, which opens
  // it there) goes to the hosted app's Add a PC, one the phone app opened by its address to the app's own screens
  const addPcTo = addPcExit({ nativeApp: inNativeApp(), relayShell: shellMode() === "relay", pathname: window.location.pathname });
  const paneActionsRef = useRef<PaneActions | null>(null);
  const paneLocked = usePaneLocked(selectedMachineId);
  const findPane = useCallback((machineId: string, paneId: string) => machinesRef.current.find((machine) => machine.id === machineId)?.snapshot?.panes.find((pane) => pane.pane_id === paneId), [machinesRef]);
  const { filesOpen, setFilesOpen, filesDocked, filesCovered, revealFiles, viewing, openFile, openPaneFile, closeFile, leaveFile, restoreFile, fileFromPop, forgetLeftFiles, diffViewing, openDiff, closeDiff, releaseDiff, presentation, fileDocked, webPage, closeWebPage, openWebPage, showWebPage, placeBrowserPanel, openDiffFile, reportFileKind, toggleFilePresentation, viewFile, canReopenPanel, reopenClosedPanel } = useFilePanels({ settings, filePanelAvailable, selectedPaneId, selectedMachineId, findPane });
  // a diff's line notes go to its own pane: none while this window only watches that pane
  const diffPaneObserving = usePaneObserving(diffViewing?.paneId ? paneStorageId(diffViewing.machineId, diffViewing.paneId) : null);
  const { settingsOpen, setSettingsOpen, settingsLinkPage, setSettingsLinkPage, settingsLinkSection, setSettingsLinkSection, settingsPage, settingsSection, setSettingsSection, closeSettings, closeSettingsForLanding, onSettingsPage } = useSettingsDialog(initialLink);
  const { newSessionOpen, setNewSessionOpen, newPrefill, setNewPrefill, newFields, setNewFields, pendingCreate, newSessionPending, newTab, setNewTab, sessionHistory, setSessionHistory, worktreeFor, setWorktreeFor } = useNewSessionState({ initialLink, watching: auth?.role === "watch" });
  const { connected, setConnected, connectedBefore, setConnectedBefore, paneLost, outputStopped, setOutputStopped, reportedBy, setReportedBy } = useConnectionChip();
  const { notifications, setNotifications, pushOn, setPushOn, pushOnRef } = useNotificationState();
  const { receive: receivePreferences, saveError: settingsSaveError, paused: settingsSavePaused, retrying: settingsSaveRetrying, retry: retrySettingsSave, resubscribed: preferencesResubscribed, disconnected: preferencesDisconnected, closed: preferencesClosed, known: sharedSettingsKnown } = usePreferencesSync(locked === false);
  const tabLabelWatching = auth?.role === "watch";
  // a file is edited only from a browser that drives this PC, as the server checks too (apps/host/services/files/file-edit.ts)
  const fileEditable = auth?.role === "drive" && auth.via !== "portal" && auth.via !== "open";
  useEffect(() => {
    setTabLabelLearning(settings.autoTabNames, tabLabelWatching);
    const settle = (): void => settleTabLabels(machines);
    settle();
    return subscribeTabLabels(settle);
  }, [machines, settings.autoTabNames, tabLabelWatching]);
  const receivePreferencesRef = useRef(receivePreferences); receivePreferencesRef.current = receivePreferences;
  const preferencesResubscribedRef = useRef(preferencesResubscribed); preferencesResubscribedRef.current = preferencesResubscribed;
  const preferencesDisconnectedRef = useRef(preferencesDisconnected); preferencesDisconnectedRef.current = preferencesDisconnected;
  const preferencesClosedRef = useRef(preferencesClosed); preferencesClosedRef.current = preferencesClosed;
  const { lockedRef } = useLockedRef({ locked });
  const { statusRef, turnStartRef, lastTurnRef, alertSoundRef } = useAlertRefs({ settings });
  const followFocusRef = useRef(settings.followHerdrFocus);
  followFocusRef.current = settings.followHerdrFocus;
  const { refetchTimer } = useRefetchTimer();
  const snapshotRef = useRef<typeof snapshot>(null);
  snapshotRef.current = snapshot;

  const loadHealth = useCallback(async () => {
    await Promise.all([readBridgeHealth(), readLocalHealth()]);
  }, []);
  usePairFromAddress({ locked, pairCode, auth, consumePairCode, onPaired, loadHealth });
  const { ledger, recovery, reorderCoordinator, load, afterTabCreate, scheduleRefetch, onRosterStream } = useRosterLoader({ locked, healthFailing: localFreshness === "unknown" || localFreshness === "unavailable", rosterIn, setMachines, setMachineRosterLoaded, setError, setCarrierLost, setLocked, loadHealth, lockedRef, refetchTimer });

  const { dropIn, chime, onRoster, onPaneStatus, onPaneExited, onTerminalsLost } = useAlertSignals({ settings, selectionRef, drawerOpenRef, splitRef, splitShownRef, machinesRef, alertsRef, alertsOnRef, pushOnRef, statusRef, turnStartRef, lastTurnRef, alertSoundRef });

  // herdr moved a pane under a new ID, from anywhere (the server's pane-moved): followPaneMove below, called at the event
  useRosterEvents({ onPaneMoved: (machineId, from, to) => followPaneMove(machineId, from, to), machineSessions, locked, onRosterStream, receivePreferencesRef, ledger, recovery, onRoster, reorderCoordinator, setMachines, rosterIn, setMachineRosterLoaded, machinesRef, onPaneStatus, onPaneExited, onTerminalsLost, followFocusRef, selectionRef, splitShownRef, splitRef, pendingLink, selectionHint, setSelectedPaneId, setNotificationViewTarget, setTerminalPeek, setAutoSelected, scheduleRefetch, preferencesResubscribedRef, preferencesDisconnectedRef, preferencesClosedRef, dropIn, chime, setPairedNotices, setRelayPairings, setRemotePairings, setRemovedNotices, setPendingKeys, getTakeNotificationTargetRef: () => takeNotificationTargetRef });

  const handleServerMessage = useServerMessageHandler(setOutputStopped);

  const { enableNotifications, disableNotifications, repairNotifications } = useNotificationSwitch({ updateSettings, locked, notifications, setNotifications, alerts, alertsRef, alertsOn, setPushOn });
  const localSnapshot = machines.find((machine) => machine.id === "local")?.snapshot ?? null;
  const setupGuide = useSetupGuide({
    enabled: locked === false,
    workspaces: machineRosterLoaded && localSnapshot !== null ? localSnapshot.workspaces.length : null,
    // undefined holds the decision until the access facts and this device's role are in: a failed read decides nothing
    pairingGate: security.state === "loading" || security.state === "error" || auth === null ? undefined : security.state === "known" ? security.summary.pairing_gate : null,
    watching: auth?.role === "watch",
    showUsage: settings.showUsage,
  });
  const guideShown = setupGuide.guide !== null && !setupGuide.paused;
  const rowFacts = setupGuide.guide === null && auth?.role !== "watch" && localSnapshot !== null;
  const rowStore = browserStorage();
  const rowOn = rowFacts && rowStore !== null && setupRowState(rowStore) === "on";
  const otherDevicePaired = useOtherDevice(rowOn, [...pairedNotices, ...removedNotices].map((notice) => notice.event_id).join(" "), true);
  const alertsHealth = usePushHealth();
  const rowAlerts = alertsSurfaces(alertsHere({ alertsOn, notifications, desktop: desktopUpdateBridge() !== null, pushSupported: pushSupported(), pushOn, push: { checked: alertsHealth.checked, problem: alertsHealth.health.problem, delivered: alertsHealth.delivered }, confirmed: confirmation(registeredPushEndpoint()) })).row;
  const setupRow = rowOn && otherDevicePaired !== undefined && rowAlerts !== "wait"
    ? <SetupProgressRow facts={{ workspace: localSnapshot.workspaces.length > 0, phone: otherDevicePaired !== null, alerts: rowAlerts === "done" }} actions={{
      workspace: () => actions.openNewSession(),
      // Add a connection on the Ovis relay tab, which needs no Tailscale; Tailscale only when picked there
      phone: () => { askAddConnection("relay"); setSettingsLinkPage("environments"); setSettingsOpen(true); },
      // the guide's alerts step's own call; a browser that refused says why in Settings → Alerts
      alerts: () => { void enableNotifications().then((result) => { if (alertsFailed(result, desktopUpdateBridge() !== null)) { setSettingsLinkPage("alerts"); setSettingsOpen(true); } }); },
    }} />
    : null;
  const desktopPcMode = desktop ? desktopDrive || (locked === false && auth?.role !== "watch" ? "links" : false) : undefined;
  const pcSettingsShown = settingsOpen && settingsPage === "environments";
  const pcListShown = pcSettingsShown || (wideScreen ? !sidebarCollapsed : drawerOpen);
  // a phone's open drawer: the header's toggle is the Ovis mark, and its title the PC and workspace
  const drawerHead = !wideScreen && drawerOpen;


  const unlock = useCallback(() => {
    setLocked(false);
    void loadHealth();
    void load();
  }, [load, loadHealth]);

  // pasting the auth link into an already-open tab is a fragment-only navigation:
  // no reload happens, so the boot consumer never re-runs. Watch for the arrival
  // of the fragment instead; a wrong token just leaves the gate as it is.
  useEffect(() => {
    const onHashChange = (): void => {
      const linkToken = takeAuthTokenFromUrl();
      if (linkToken === null) return;
      void authenticate(linkToken)
        .then(unlock)
        .catch(() => undefined);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [unlock]);

  const lock = useCallback(async () => {
    setDrawerOpen(false);
    clearPendingKeys();
    // before signOut: the unsubscribe call needs the cookie, and a locked device must stop
    // receiving pane titles
    await removePushSubscription().catch(() => undefined);
    setPushOn(false);
    resetPushHealth();
    let reload = false;
    try {
      ({ reload } = await endSignIn(auth?.via));
    } catch {
      throw new Error(t("Could not sign out. Try again."));
    } finally {
      // The response may have been lost after the cookie was cleared.
      if (!reload) await loadHealth();
    }
    if (reload) window.location.reload();
  }, [auth?.via, clearPendingKeys, loadHealth, t]);

  const { selectedMachineRef, selectTarget, selectTargetRef, picks, takesKeyboard } = useSelectTarget({ selectedMachineId, setConnected, setConnectedBefore, setSelectedMachineId, setSelectedPaneId, setAutoSelected, setDrawerOpen, setOutputStopped, setNotificationViewTarget, setTerminalPeek, pendingLink, pendingFile, setLinkLanded, selectionHint, selectionSince, rosterSeq, snapshot, selectedMachine, selectedPaneId, setHeaderNote, linkTick, movingPanes, onPick: () => { setupGuide.stepAside(); } });

  const { selectPane } = useSelectPane({ pendingLink, pendingFile, setLinkLanded, selectionHint, selectedPaneId, setSelectedPaneId, setNotificationViewTarget, setTerminalPeek, setAutoSelected, setDrawerOpen, setHeaderNote, onPick: (id, leaves) => {
    if (fapOpenRef.current) closeFapSurface();
    if (leaves) startPaneTiming(paneStorageId(selectedMachineId, id));
    picks.current += 1; setupGuide.stepAside();
  } });

  const layoutRefused = useLayoutRefused(setLayoutNotice, t);
  const moveRefused = useMoveRefused(setLayoutNotice, t);
  const swapPanes = (dragged: SplitTarget, targetPaneId: string): void => {
    void swapPaneWith(dragged.paneId, targetPaneId, dragged.machineId).then((swap) => {
      if (!swap.changed) {
        const reason = swap.reason === "cross_tab" ? t("The panes are in different tabs.")
          : swap.reason === "same_pane" ? t("Choose two different panes.")
          : swap.reason === "not_found" ? t("A pane is no longer available.")
          : swap.reason === "no_neighbor" ? t("There is no pane on that side.")
          : t("The pane swap could not be completed. Try again.");
        setLayoutNotice(t("Pane swap was refused: {reason}", { reason }));
      }
      void load();
    }).catch((err) => layoutRefused("pane swap failed", err));
  };
  const movePanes = (dragged: SplitTarget, targetPaneId: string, side: PaneDirection): void => {
    void movePaneBeside(dragged.paneId, targetPaneId, side, dragged.machineId).then((move) => {
      const notice = paneMoveNotice(move, side, t);
      if (notice !== null) setLayoutNotice(notice);
      void load();
    }).catch((err: unknown) => { moveRefused(err); void load(); });
  };

  // Nothing is sent: held text waits for its Send or Discard
  const followPaneMove = (machineId: string, from: string, to: string): void => {
    carryMovedPane(machineId, from, to);
    if (lastViewedPane("pc", machineId, machineId) === from) rememberViewedPane("pc", machineId, machineId, to);
    updateSettings(({ lockedAgents, agentGroupOf }) => ({
      lockedAgents: [...movedSidebarPins(lockedAgents, machineId, from, to)],
      agentGroupOf: { ...movedAgentGroup(agentGroupOf, machineId, from, to) },
    }));
    const view = movedView(selectionRef.current, splitRef.current, machineId, from, to);
    if (view.split !== null) setSplit(view.split);
    if (view.selection === null) return;
    // the shown pane moved, not picked: its note stays
    selectTargetRef.current(machineId, view.selection, undefined, true);
  };
  const { takeNotificationTargetRef } = useNotificationTargets({ machinesRef, selectTargetRef, selectionHint, pendingLink, pendingFile, setLinkLanded, linkSince, rosterSeq, setLinkTick, load, onLanding: closeSettingsForLanding });


  const { selectedPane } = useSelectedPane({ store, selectedMachineId, snapshot, selectedPaneId });
  useScreenWakeLock(settings.keepScreenOn && locked === false && selectedPane !== null);
  const { selectedWorkspace, presentedPaneId } = useSelectedLayout({ selectedPane, snapshot, drawerOpen, selectedMachineId, selectedPaneId, setSelectedPaneId, setAutoSelected });
  const tabStripMounted = selectedPane !== null && selectedWorkspace !== null;
  const targetHerdr = selectedMachineId === "local" ? health?.herdr : selectedMachine?.herdr;
  const appLayout = appLayoutOf(targetHerdr);
  const herdrOn = useCallback((machineId: string) => machineId === "local" ? health?.herdr : machines.find((machine) => machine.id === machineId)?.herdr, [health?.herdr, machines]);
  const appLayoutOn = useCallback((machineId: string) => appLayoutOf(herdrOn(machineId)), [herdrOn]);
  const shownHerdr = selectedMachineId === "local" ? shownHealth?.herdr : targetHerdr;
  const shownTerminal = machineSessions.peek(selectedMachineId)?.socket;
  const picturesByDefault = shownTerminal?.hasTerminalHistory() === true
    || (shownTerminal?.featuresListed() !== true && shownHerdr?.runtime === "herdr-core" && shownHerdr.terminal_attach !== false);
  const selectedTitle = selectedPane ? displayPaneTitle(selectedPane) : null;
  const tabPanelLabel = paneTabPanelLabel(snapshot, selectedPane, t);
  const selectedAgent = selectedPane?.agent ?? null;
  // a herdr not heard from yet (or a server that predates the flag) counts as attach-capable; a failed
  // health read keeps this PC's last answer (lib/healthPresentation.ts)
  const terminalAttach = targetHerdr?.terminal_attach !== false || targetHerdr?.terminal_mirror === true;
  const attachOn = (machineId: string): boolean => { const herdr = herdrOn(machineId); return herdr?.terminal_attach !== false || herdr?.terminal_mirror === true; };

  const { lenses, view, pressPane: basePressPane } = usePaneLens({ settings, selectedPaneId, selectedMachineId, selectedPane, selectedAgent, terminalAttach, attachOn, notificationViewTarget, setNotificationViewTarget, lens, setLens, viewPicks, terminalPeek, setTerminalPeek });
  const pressPane = useCallback((machineId: string, paneId: string): void => {
    warmPaneSwitch(basePressPane, machineId, paneId);
  }, [basePressPane]);
  const selectedSearchable = selectedPane !== null && terminalPeek === null && searchable(selectedMachineId, selectedPane, view);

  const contentKey = paneContentKey(selectedMachine, selectedPane, view);
  const { dialogCover, webDialogCover, contentReady } = usePaneCoverage({ contentKey });
  // a page load that showed the sign-in screen first would count the time spent on it
  const lockedOnce = useRef(false);
  useEffect(() => {
    if (locked === true) lockedOnce.current = true;
    else if (locked === false && !lockedOnce.current) firstScreenPaint(() => document.querySelector(".app-header.is-zoned") !== null);
  }, [locked]);
  useEffect(() => {
    if (selectedPaneId !== null && contentReady && !dialogCover && !drawerOpen)
      finishPaneTiming(paneStorageId(selectedMachineId, selectedPaneId), () => paneContentPresented(contentKey) && !paneCovered());
  }, [contentKey, contentReady, dialogCover, drawerOpen, selectedMachineId, selectedPaneId]);
  const panePresence = useCallback((): PanePresence => !(locked === false && linkLanded && pendingFile.current === null && pendingCreate.current === null
    && !drawerOpen && !settingsOpen && !newSessionOpen && !fapOpen
    && !(filesOpen && !filesDocked) && !machineDialog && !paletteOpen && !diffViewing && !(viewing && !fileDocked)
    && !dialogCover && !paneCovered()) ? "covered"
    : contentReady && paneContentPresented(contentKey) ? "front" : "loading",
  [locked, linkLanded, drawerOpen, settingsOpen, newSessionOpen, fapOpen, filesOpen, filesDocked, machineDialog, paletteOpen, diffViewing, viewing, fileDocked, dialogCover, contentReady, contentKey]);
  const agentOf = (machineId: string, paneId: string) => machines.find((machine) => machine.id === machineId)?.snapshot?.panes.find((pane) => pane.pane_id === paneId)?.agent;
  const { pickView, setView } = usePaneViewPicks({ setViewPicks, setNotificationViewTarget, setTerminalPeek, setLens, setAutoSelected, selectedPaneId, selectedMachineId, view, agentOf });
  const { unsentFor, openUnsent, closeUnsent, recover } = useUnsentRecovery({ selectedMachineId, selectedPaneId, setView, pickView });
  useShownCount("view_switch_header", selectedPane !== null, selectedMachineId);
  usePhoneSheetBack(() => endPeek(), terminalPeek !== null, true);

  const { splitOn, others, shownSlots, rects, follows, activateSlot, activateSlotOf, closeSlot, selectInSlot, dockSide, splitDragOn, paneDragOver, paneDragLeave, paneDrop, dividers, resizeDivider, gridPreview } = useSplitLayout({ machines, split, wideScreen, selectedPaneId, selectedPane, selectedMachineId, splitShownRef, health, machineRosterLoaded, endSplit, otherRecheck, otherRosterTick, setSplit, soloSlot, setConnected, setConnectedBefore, setSelectedMachineId, setSelectedPaneId, setAutoSelected, setOutputStopped, setHeaderNote, splitRef, selectPane, paneAreaRef, gridDrop, gridDropRef, clearDropPreview, tabDrag, showGridDrop, hideDropTarget, setPaneDragging, movingPanes, draggedPaneRef, markSwap, markMove, swapPanes, movePanes, followPaneMove, arrangeRefused: (machineId) => !appLayoutOn(machineId).arrange });

  useAddressBar({ newSessionOpen, selectedPane, selectedPaneId, selectedWorkspace, viewing, selectedMachineId, leaveFile, restoreFile, fileFromPop, forgetLeftFiles, locked, machines, snapshot, linkLanded, view, settingsOpen, settingsPage, settingsLinkPage, settingsLinkSection, wideScreen, sidebarCollapsed, newTab, newFields, autoSelected, pendingFile, selectedMachine, openFile, machinesRef, selectTargetRef, pendingLink, setLinkLanded, linkSince, rosterSeq, setNewSessionOpen, pendingCreate, setHeaderNote, selectionRef, onPopSearch: handleFapPop });


  const { bell, alertsOffDot } = alertsBell({ t, alertsOn, notifications, pushOn, enableNotifications, disableNotifications });
  // a page the phone app restored whose reload waits for the person (RestoreNotice): while it is not connected it says
  // so as stopped output does, never that it is reconnecting
  const restoreHeld = useRestoreHeld() > 0;
  const waitsForPerson = outputStopped || (restoreHeld && !connected);
  const headerConnection = useHeaderConnection({ scope: `${split ? split.active : soloSlot}:${selectedMachineId}`, reportedBy, connected, connectedBefore, outputStopped: waitsForPerson });
  // a reconnect the header does not name yet (its first second) shows the connection as it was: nothing flashes
  const chipConnected = connected || (connectedBefore && !waitsForPerson && headerConnection === null);
  const connWord = t(chipConnected ? "live" : waitsForPerson ? "disconnected" : connectedBefore ? "reconnecting" : "connecting");
  const session = useSessionStats(selectedMachineId, selectedPane?.pane_id ?? null);
  const sessionLines = session === null ? null : sessionMenuLines(session);
  const sessionShort = session === null ? [] : [workedWords(session), sizeWords(session)].filter((part) => part !== null);
  const tabPlace = snapshot ? tabPosition(snapshot, selectedPaneId) : null;
  const position = tabPlace && { ...tabPlace, words: t("Tab {index} of {count}", { index: tabPlace.index, count: tabPlace.count }) };

  // the PCs the sidebar shows (no hidden one), for Previous/Next agent with no Agents list drawn; set as they are read below
  const shownMachinesRef = useRef(machines);
  useEffect(() => {
    syncAgentStep(selectedPaneId === null ? null : { machineId: selectedMachineId, paneId: selectedPaneId });
  }, [selectedMachineId, selectedPaneId]);
  const actions = useAppActions({
    selectPane, snapshotRef, selectedPaneId, selectedMachineId, selectedPane, reorderCoordinator, load, afterTabCreate, settings, updateSettings, resolvedTheme, setView, view,
    terminalPeek, endPeek, setDrawerOpen, setSidebarCollapsed, openSidebarFilter, paneControls, paneActionsRef, setNewSessionMachineId, setNewTab, setNewSessionOpen,
    setSessionHistory, setWorktreeFor, tabStripMounted, appLayout, requestRename, requestCloseTab, selectionRef, movingPanes, selectTarget, selectTargetRef, picks,
    machinesRef, shownMachinesRef, closeFapIfOpen, followPaneMove, moveRefused, layoutRefused, openPalette, lenses, setFindRequest, setSettingsSection, setSettingsOpen, setUpdateRemote, addPcFocusReturn,
    setAddPcPreset, setMachineDialog, auth, canSignOut, lock, bell, enableNotifications, revealFiles, canReopenPanel, reopenClosedPanel, openWebPage, selectedSearchable,
    requestSearch, split, soloSlot, guideShown, paneLocked
  });
  // an agent a restart stopped that starts fresh: its last conversation is resumed through Earlier sessions, for its pane
  const stoppedApi = useMemo(() => ({ ...stoppedSessions, openHistory: (machineId: string, paneId: string, agent: string) => {
    const pane = machines.find((machine) => machine.id === machineId)?.snapshot?.panes.find((candidate) => candidate.pane_id === paneId);
    if (pane) actions.openSessionHistory({ machineId, workspaceId: pane.workspace_id, agent, scope: "pane", paneId });
  } }), [stoppedSessions, machines, actions]);

  useShortcuts(actions, locked === false);
  const herdrPrefixWaiting = useHerdrPrefixKeys(actions, locked === false, setLayoutNotice);

  useMachineGone({ machines, pendingLink, pendingFile, pendingCreate, selectedMachineRef, linkSince, selectionSince, rosterSeq, setLinkLanded, setHeaderNote, selectTargetRef, rosterTick, linkTick });
  const sidebarMachines = useShownMachines({ machines, selectedMachineRef, selectTargetRef, picks, restored: !linkSelects(initialLink) });
  shownMachinesRef.current = sidebarMachines;
  const singlePcLogoutWarning = sidebarMachines.length === 1 ? machineLogoutWarning(selectedMachine) : undefined;
  const pcSwitch = (name: string, className: string): ReactNode => <HeaderPcSwitch name={name} className={className} machines={sidebarMachines} listed={machines} selectedMachineId={selectedMachineId} logoutWarning={singlePcLogoutWarning} onPick={(machineId, paneId) => { if (fapOpenRef.current) closeFapSurface(); if (paneId !== null) activateSlotOf({ machineId, paneId }); selectTarget(machineId, paneId); }} />;
  // a lost carrier is told beside the PC's own row; with no such row drawn (none read yet, hidden here,
  // or the sidebar switch's Agents alone) the list says it
  const listError = error ?? (carrierLost !== null && (shownSidebarLists(settings) === "agents" || !sidebarMachines.some((machine) => machine.id === "local")) ? t("Can't reach the PC. Check your connection, then try again.") : null);

  const [createTick, setCreateTick] = useState(0);
  useEffect(() => {
    const linked = pendingCreate.current;
    if (linked === null || !linkLanded || machines.length === 0 || newSessionOpen) return;
    if (linked.kind === "tab" && !selectedPane) return;
    pendingCreate.current = null;
    const fields = { cwd: linked.cwd, name: linked.name, agent: linked.agent };
    setNewPrefill(fields);
    setNewFields(fields);
    if (linked.kind === "tab") actions.openNewTab({ machineId: selectedMachineId, workspaceId: selectedPane!.workspace_id });
    else { setNewSessionMachineId(selectedMachineId); setNewTab(null); setNewSessionOpen(true); }
  }, [linkLanded, machines.length, newSessionOpen, selectedPane, selectedMachineId, actions, createTick]);
  useEffect(() => {
    const onPop = (): void => setCreateTick((tick) => tick + 1);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const { closeNewSession, closeSessionHistory, recentResumes, rememberResume, sessionHistoryWorkspace } = useSessionHistoryList({ machines, sessionHistory, setSessionHistory, setNewSessionOpen, setNewPrefill, setNewFields });

  const keyboardLikely = useMediaQuery("(hover: hover) and (pointer: fine)");
  const paletteKeys = keyboardLikely ? formatKeys(shortcutDisplayKeys("palette", settings.shortcutOverrides)).join("+") : "";
  const shortcutTitle = (label: string, id: "palette" | "toggle-sidebar" | "toggle-view" | "settings"): string => {
    const keys = formatKeys(shortcutDisplayKeys(id, settings.shortcutOverrides));
    return keys.length === 0 ? label : `${label} (${keys.join("+")})`;
  };
  const isSheetWidth = useMediaQuery(SHEET_QUERY);
  // a phone's open drawer is a dialog over the pane (G-003): Tab stays in it, the pane column is inert under it, Escape
  // closes it and the focus goes back to the toggle that opened it (lib/headerSessions.ts useDrawerDialog)
  // only once the shell is drawn: a drawer a link opens behind the access gate takes its focus when it mounts
  const drawerModal = locked === false && drawerOpen && !wideScreen;
  const { ref: drawerRef } = useDrawerDialog(drawerModal, setDrawerOpen, [peekSidebarRef]);
  usePhoneSheetBack(() => setDrawerOpen(false), drawerModal, true);
  const { tabsInHeader, sheet: tabSheet, toggle: toggleTabSheet, close: closeTabSheet } = useTabSheet(selectedPane !== null && !guideShown ? JSON.stringify([selectedMachineId, selectedPane.workspace_id]) : null);
  const cramped = useMediaQuery(CRAMPED_QUERY);
  const classicStripInHeader = (wideScreen ? !splitOn && !tabsInHeader : tabsInHeader) && !guideShown && snapshot !== null && selectedPane !== null && selectedWorkspace !== null;
  // A lone pane draws no header of its own: fold its actions into More so nothing disappears.
  const paneHeadInMore = selectedPane !== null
    && rosterPanes(snapshot?.panes.filter((item) => item.tab_id === selectedPane.tab_id) ?? []).length === 1;
  const paneMenuInMore = selectedPane !== null
    && (paneHeadInMore || tabRowHidden(cramped, snapshot?.tabs.filter((tab) => tab.workspace_id === selectedPane.workspace_id).length ?? 0, tabsInHeader));
  const moreMenu = useMoreMenu(selectedPane ? paneStorageId(selectedMachineId, selectedPane.pane_id) : null, paneMenuInMore, isSheetWidth);
  const { more, toggleMore, closeMore, group: moreGroup, openGroup: openMoreGroup, closeGroup: closeMoreGroup, paneActionsInMore } = moreMenu;
  const currentTabInMore = paneActionsInMore && selectedPane ? snapshot?.tabs.find((tab) => tab.tab_id === selectedPane.tab_id) : undefined;
  const currentTabPlace = currentTabInMore && snapshot ? snapshot.tabs.filter((tab) => tab.workspace_id === selectedPane!.workspace_id).indexOf(currentTabInMore) + 1 : 1;
  const currentTabName = currentTabInMore ? (customTabLabel(currentTabInMore, currentTabPlace) ?? tabLabel(currentTabInMore, t, currentTabPlace)) : null;
  const paneRowItems = paneActionsInMore && selectedPane ? paneActionsRef.current?.(selectedPane, { includeTabRow: true }) ?? [] : [];
  const paneMoreItems = !selectedPane ? [] : withoutTabTwins(paneRowItems, paneRowItems, rosterPanes(snapshot?.panes.filter((item) => item.tab_id === selectedPane.tab_id) ?? []).length === 1).map((item, index): RowMenuItem => ({
    ...item, divider: index === 0 || item.divider,
    ...(item.id === "rename-tab" && currentTabName ? { hint: currentTabName, title: `${item.label} · ${currentTabName}` } : {}),
    run: () => {
      const fresh = paneActionsRef.current?.(selectedPane, { includeTabRow: true }).find((action) => action.id === item.id);
      if (fresh && !fresh.disabled) fresh.run();
    },
  }));
  const moreBase = alertsOffDot ? t("More · alerts are off") : t("More");
  const findInTerminal: RowMenuItem[] = selectedPane && !selectedPane.restore_error ? [{ id: "find", label: t("Find in terminal"), icon: Search, run: actions.openFind }] : [];
  const findGroup = [...findInTerminal, ...paneMoreItems.filter((item) => item.id === "search-conversation")].map((item) => ({ ...item, divider: false }));
  const paneGroup = paneMoreItems.filter((item) => item.id !== "search-conversation" && !item.id.startsWith("pane:"));
  const foldFind = isSheetWidth && findGroup.length > 1;
  const foldPane = isSheetWidth && paneGroup.length > 1;
  const groupItems = openGroupItems(moreGroup?.kind ?? null, isSheetWidth, findGroup, paneGroup);
  useGroupClosedWhenEmpty(moreMenu, groupItems.length === 0);
  const moreItems = ({ waiting, openNext }: SessionSummary): RowMenuItem[] => [
    // a phone's way to another PC (relay step 1): the hosted app's Add a PC, or the phone app's own screens
    // on a phone only, as the approved flow draws it: a desktop adds a PC from Settings → Devices and PCs
    ...[addPcMoreItem(addPcTo, isSheetWidth)].filter((item) => item !== null),
    ...(waiting > 0 && openNext !== null ? [{ id: "next-waiting", label: t("Open the next session waiting for you"), hint: String(waiting), icon: CircleHelp, run: openNext }] : []),
    { id: "palette", label: t("Search panes and actions"), icon: Search, ...(paletteKeys ? { hint: paletteKeys } : {}), run: () => openPalette() },
    ...(foldFind && more ? [{ id: "find-group", label: t("Find…"), icon: TextSearch, run: () => openMoreGroup("find", more.anchor) }] : findInTerminal),
    ...(selectedPane && !wideScreen ? [{ id: "files", label: t("Browse files"), icon: FolderOpen, run: moreFilesRun(actions.counted, () => setFilesOpen(true)) }] : []),
    ...(!wideScreen && settings.showPullRequests && selectedMachine?.state === "connected" ? [{ id: "pull-requests", label: t("Pull requests"), icon: GitPullRequest, run: () => setPrOverviewOpen(true) }] : []),
    { id: "copy-link", label: t("Copy link"), icon: Link, run: () => void copyText(window.location.href).then((ok) => { if (ok) setHeaderNote("copied"); }) },
    { id: "alerts", label: t("Alerts"), hint: bell.state, checked: bell.on, title: bell.title, icon: Bell, run: () => void bell.run() },
    ...paneMoreItems.filter((item) => !(foldFind && item.id === "search-conversation") && (!foldPane || item.id.startsWith("pane:")))
      .map((item, index) => index === 0 ? { ...item, divider: true } : item),
    ...(foldPane && more ? [{ id: "pane-group", label: t("Pane and tab…"), icon: PanelsTopLeft, divider: true, run: () => openMoreGroup("pane", more.anchor) }] : []),
    ...(isSheetWidth ? hostedAccountItems(hostedSignIn, t, () => { setSettingsLinkPage("environments"); setSettingsLinkSection("account"); setSettingsOpen(true); }) : []),
  ];

  const chatShown = showsChat(selectedPane, view);
  const tabTouchMenu = useMediaQuery("(pointer: coarse), (max-width: 768px)");
  const tabHoverMenu = useMediaQuery("(hover: hover) and (pointer: fine) and (min-width: 769px)");
  const tabMenuButton = tabTouchMenu || tabHoverMenu;
  const hasTabMenu = tabMenuButton && !guideShown && shownSlots.some((slot) => {
    const active = !splitOn || split!.active === slot;
    const other = active ? undefined : others.get(slot);
    if (!active && !other) return false;
    const slotSnapshot = other ? other.machine?.snapshot ?? null : snapshot;
    const pane = other ? other.pane : selectedPane;
    const workspace = other ? other.workspace : selectedWorkspace;
    if (!slotSnapshot || !pane || !workspace || (active && classicStripInHeader)) return false;
    const panes = rosterPanes(slotSnapshot.panes.filter((item) => item.workspace_id === workspace.workspace_id), pane.pane_id);
    if (panes.length === 0) return false;
    const tabs = slotSnapshot.tabs.filter((tab) => tab.workspace_id === workspace.workspace_id);
    return !tabRowHidden(cramped, tabs.length, tabsInHeader) && tabs.some((tab) => tab.tab_id === pane.tab_id);
  });
  const paneColumnRef = useRef<HTMLDivElement>(null);
  const [glassHeader, setGlassHeader] = useState(false);
  const unlocked = locked === false;
  useLayoutEffect(() => {
    if (!unlocked || wideScreen || !chatShown || guideShown) {
      setGlassHeader(false);
      return;
    }
    const check = (): boolean => {
      const column = paneColumnRef.current;
      const splitEl = paneAreaRef.current;
      if (!column || !splitEl || column.firstElementChild !== splitEl) return false;
      for (let slot = splitEl.firstElementChild; slot !== null; slot = slot.nextElementSibling) {
        if (slot.classList.contains("pane-slot") && slot.firstElementChild?.classList.contains("terminal-host")) return true;
      }
      return false;
    };
    const update = (): void => setGlassHeader(check());
    update();
    if (typeof MutationObserver === "undefined") return;
    const column = paneColumnRef.current;
    const splitEl = paneAreaRef.current;
    if (!column || !splitEl) return;
    let observedSlots: Element[] = [];
    const observer = new MutationObserver(() => {
      syncSlots();
      update();
    });
    const syncSlots = (): void => {
      const nextSlots: Element[] = [];
      for (let child = splitEl.firstElementChild; child !== null; child = child.nextElementSibling) {
        if (child.classList.contains("pane-slot")) nextSlots.push(child);
      }
      if (nextSlots.length === observedSlots.length && nextSlots.every((el, i) => el === observedSlots[i])) return;
      observer.disconnect();
      observer.observe(column, { childList: true });
      observer.observe(splitEl, { childList: true });
      for (const slot of nextSlots) observer.observe(slot, { childList: true });
      observedSlots = nextSlots;
    };
    observer.observe(column, { childList: true });
    observer.observe(splitEl, { childList: true });
    syncSlots();
    return () => observer.disconnect();
  }, [unlocked, wideScreen, chatShown, guideShown]);
  const preloadFiles = useCallback((): void => { void FilesDialog.preload().catch(() => undefined); }, []);
  const preloadSettings = useCallback((): void => { void SettingsDialog.preload().catch(() => undefined); }, []);
  const preloadSidebarSettings = useCallback((event: { target: EventTarget | null }): void => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(".sidebar-footer-settings") !== null) {
      preloadSettings();
    }
    const newTrigger = event.target.closest(".machine-new, .machine-new-row, .sidebar-lists-new");
    if (newTrigger !== null) {
      const targetMachineId = newTrigger.closest<HTMLElement>("[data-machine]")?.dataset.machine ?? selectedMachineRef.current;
      if (!viewOnly(targetMachineId)) prefetchAgentKinds(targetMachineId, () => fetchAgentKinds(targetMachineId));
    }
  }, [preloadSettings, viewOnly]);
  // From 769px with one pane in view the header is one row, a browser's tab strip: the workspace's tabs and +,
  // then the lens switch, Files and More (styles.css .header-tabs, THIRD_PARTY_NOTICES.md).
  const phoneTabRow = tabsInHeader;
  const workspaceTabCount = selectedPane ? snapshot?.tabs.filter((tab) => tab.workspace_id === selectedPane.workspace_id).length ?? 0 : 0;
  const stripInHeader = classicStripInHeader;
  // from 769px with a mouse the pane column ends in the Herdr app's status bar: where the pane is, its branch,
  // the connection.
  const statusBarShown = wideScreen && keyboardLikely && selectedPane !== null && !guideShown && !fapOpen;
  // the agent link is always this PC's: its carrier is the local terminal socket, read live, not the selected pane's
  // chip (another PC's, or a reconnect grace) nor the last HTTP health read
  const fapHostConnected = (): boolean => machineSessions.peek(LOCAL_MACHINE)?.socket.connected === true;
  // one count per screen: More's dot when no status bar or drawer is shown
  const showWaiting = !statusBarShown && !drawerModal;
  // More's header keeps only the path (the status bar's tooltip has it from 769px) and an omo goal
  const moreCrumbGoal = sessionLines?.goal ?? null;
  const [prOverviewOpen, setPrOverviewOpen] = useState(false);
  const [workspacePrDialog, setWorkspacePrDialog] = useState<WorkspacePrSelection | null>(null);
  useEffect(() => {
    if (!workspacePrDialog) return;
    const machine = machines.find((item) => item.id === workspacePrDialog.machineId);
    if (!machine || (machine.snapshot && !machine.snapshot.panes.some((pane) => pane.pane_id === workspacePrDialog.paneId))) {
      setWorkspacePrDialog(null);
    }
  }, [workspacePrDialog, machines]);
  // Show pull requests turned off, here or on another device, closes them for good: turning it on again opens neither
  useEffect(() => {
    if (settings.showPullRequests) return;
    setPrOverviewOpen(false);
    setWorkspacePrDialog(null);
  }, [settings.showPullRequests]);
  const openNewOn = useCallback((id: string): void => { setNewSessionMachineId(id); setNewTab(null); setNewSessionOpen(true); setDrawerOpen(false); }, []);
  const openNewGitUrl = useCallback((gitUrl: string): void => {
    setNewSessionMachineId(selectedMachineId);
    setNewTab(null);
    setNewPrefill({ cwd: null, name: null, agent: null, gitUrl });
    setNewSessionOpen(true);
    setDrawerOpen(false);
  }, [selectedMachineId]);
  const openWorkspacePr = useCallback((selection: WorkspacePrSelection): void => {
    if (fapOpenRef.current) closeFapSurface();
    selectTarget(selection.machineId, selection.paneId, undefined, false, false);
    setWorkspacePrDialog(selection);
    setDrawerOpen(false);
  }, [closeFapSurface, selectTarget]);
  const machineIds = useMemo(() => machines.map((machine) => machine.id), [machines]);
  const onRosterOpen = useCallback((machineId: string, paneId: string | null, focusInput = true): void => { if (fapOpenRef.current) closeFapSurface(); selectTarget(machineId, paneId, undefined, false, focusInput); }, [closeFapSurface, selectTarget]);
  const closeDrawer = useCallback((): void => setDrawerOpen(false), []);
  const onSidebarUsageLogin = useCallback((paneId: string): void => { selectTarget("local", paneId, "terminal"); void load(); }, [selectTarget, load]);
  const onSidebarSetup = useCallback((machine: Machine, update = false): void => { setUpdateRemote(update); setMachineDialog(machine); }, []);
  const carrierLostProp = useMemo(() => carrierLost === null ? null : { at: carrierLost, retry: () => void load() }, [carrierLost, load]);
  const onRailExpand = useCallback((): void => setSidebarCollapsed(false), []);
  const onRailPalette = useCallback((): void => openPalette(), [openPalette]);
  const onRailSettings = useCallback((): void => setSettingsOpen(true), []);
  const paneSplit = splitOn;
  useShownCount("view_switch_pane", paneSplit, selectedMachineId);

  if (locked === null) {
    // the auth state is unknown until /api/health or /api/session answers (ten seconds when
    // herdr is down): show the shell without the terminal, and so without a WebSocket,
    // instead of a blank page.
    return <AppStarting />;
  }
  if (locked) return <AccessGate reason={lockReason} initialCode={pairCode} consumePairCode={consumePairCode} pairingUnconfirmed={pairingUnconfirmed} onPaired={onPaired} onUnlocked={unlock} />;

  const filesBeside = filesOpen && filesDocked && selectedPane !== null && !filesCovered;
  const toggleFiles = (): void => {
    if (filesBeside) setFilesOpen(false);
    else { actions.counted?.("files", "button"); revealFiles(); }
  };
  const filesDialog = (docked: boolean): ReactNode => selectedPane && (
    <LazyFilesHost docked={docked} covered={filesCovered} viewing={(viewing !== null && !fileDocked) || diffViewing !== null} onClose={() => setFilesOpen(false)} resetKey={`${selectedMachineId}:${selectedPane.pane_id}:${docked}`}>
      <FilesDialog phoneBackOwned pullRequestTab={settings.showPullRequests} docked={docked} covered={docked && filesCovered} panelStart={docked ? <FilePanelResizer width={filePanelWidth} onResize={setFilePanelWidth} /> : undefined}
        start={selectedPane.foreground_cwd ?? selectedPane.cwd ?? ""} paneId={selectedPane.pane_id} viewing={(viewing !== null && !fileDocked) || diffViewing !== null} onOpenFile={viewFile}
        onOpenDiff={(comparison, file) => openDiff({ machineId: selectedMachineId, paneId: selectedPane.pane_id, directory: selectedPane.foreground_cwd ?? selectedPane.cwd ?? null, ...comparison, path: file.path, oldPath: file.old_path })}
        onBrowseFolders={(path) => actions.openPalette(folderQueryFor(path, null))}
        onReopenPanel={actions.reopenPanel}
        machineName={selectedMachineId !== LOCAL_MACHINE || machines.length > 1 ? selectedMachine?.name : undefined}
        onClose={() => setFilesOpen(false)} />
    </LazyFilesHost>
  );

  return (
    <RosterContext.Provider value={store}>
    <PagePcs browserDrive={auth?.role === "drive" && auth.via !== "portal" && auth.via !== "open"} machines={machines} onAdded={actions.connectPc} desktopMode={desktopPcMode} desktopAccountVisible={desktopAccountVisible} shown={pcListShown} watching={auth?.role === "watch"} carrierLost={carrierLost !== null} terminal={machineSessions.peek("local")?.socket}>
    <RosterActivity listed={machines} shown={sidebarMachines} selectedMachineId={selectedMachineId} selectedPaneId={selectedPaneId}
      presentedPaneId={presentedPaneId} panePresence={panePresence}
      onOpen={onRosterOpen}>
    <MachineSessionsProvider sessions={machineSessions} machineIds={machineIds}><MachineContext.Provider value={selectedMachineId}><AppLayoutContext.Provider value={appLayout}><div className={cn("app [--file-panel-shown-w:min(max(320px,min(var(--file-panel-user-w,min(42vw,560px)),60vw)),calc(100vw-var(--sidebar-shown-w)-320px))] flex flex-col h-[var(--app-height,100dvh)]", sidebarCollapsed ? "sidebar-collapsed [--sidebar-shown-w:0px]" : "[--sidebar-shown-w:min(var(--sidebar-user-w,var(--sidebar-w)),50vw)]", glassHeader && "has-glass-header [@media(max-width:768px)]:[--header-over:calc(var(--header-h)+env(safe-area-inset-top,0px))] [:root[data-fold-cover][data-fold-rail]_&]:[--header-over:0px]")} style={sidebarWidth === null && filePanelWidth === null ? undefined : {
      ...(sidebarWidth === null ? {} : { "--sidebar-user-w": `${sidebarWidth}px` }),
      ...(filePanelWidth === null ? {} : { "--file-panel-user-w": `${filePanelWidth}px` }),
    } as CSSProperties}>
      {selectedPane !== null && !guideShown && <h1 className="visually-hidden"><SessionSummaryContext.Consumer>{({ title }) => title}</SessionSummaryContext.Consumer></h1>}
      <AppHeader
        settings={settings} resolvedTheme={resolvedTheme} auth={auth} selectedMachineId={selectedMachineId} selectedMachine={selectedMachine} snapshot={snapshot}
        viewOnly={viewOnly} health={health} localFreshness={localFreshness} terminalPeek={terminalPeek} note={note} drawerOpen={drawerOpen} setDrawerOpen={setDrawerOpen}
        toggleDrawerByButton={toggleDrawerByButton} secondTapOfOpening={secondTapOfOpening} wideScreen={wideScreen} sidebarCollapsed={sidebarCollapsed}
        setSidebarCollapsed={setSidebarCollapsed} peekToggleRef={peekToggleRef} peekToggleHandlers={peekToggleHandlers} openPalette={openPalette}
        renameRequest={renameRequest} clearRenameRequest={clearRenameRequest} closeTabRequest={closeTabRequest} clearCloseTabRequest={clearCloseTabRequest}
        addPcTo={addPcTo} paneActionsRef={paneActionsRef} filesDocked={filesDocked} guideShown={guideShown} drawerHead={drawerHead} picks={picks} selectPane={selectPane}
        selectedPane={selectedPane} selectedWorkspace={selectedWorkspace} targetHerdr={targetHerdr} shownHerdr={shownHerdr}
        selectedAgent={selectedAgent} terminalAttach={terminalAttach} view={view} pressPane={pressPane} setView={setView} alertsOffDot={alertsOffDot}
        headerConnection={headerConnection} chipConnected={chipConnected} connWord={connWord} session={session} sessionLines={sessionLines} sessionShort={sessionShort}
        position={position} actions={actions} herdrPrefixWaiting={herdrPrefixWaiting} pcSwitch={pcSwitch} shortcutTitle={shortcutTitle}
        isSheetWidth={isSheetWidth} tabsInHeader={tabsInHeader} tabSheet={tabSheet} toggleTabSheet={toggleTabSheet} closeTabSheet={closeTabSheet} more={more}
        toggleMore={toggleMore} closeMore={closeMore} moreGroup={moreGroup} closeMoreGroup={closeMoreGroup} groupItems={groupItems}
        moreItems={moreItems} chatShown={chatShown} preloadFiles={preloadFiles} phoneTabRow={phoneTabRow} workspaceTabCount={workspaceTabCount}
        stripInHeader={stripInHeader} statusBarShown={statusBarShown} showWaiting={showWaiting} moreBase={moreBase}
        moreCrumbGoal={moreCrumbGoal} filesBeside={filesBeside} toggleFiles={toggleFiles}
        fapAvailable={fapActivated} fapOpen={fapOpen} onToggleFap={toggleFapSurface}
        onOpenPullRequests={settings.showPullRequests && selectedMachine?.state === "connected" ? () => setPrOverviewOpen(true) : undefined} />

      <PanePressContext.Provider value={pressPane}>
      <PaneOpenContext.Provider value={onRosterOpen}>
      <div className="app-body flex flex-auto min-h-0">
        {wideScreen && sidebarCollapsed && (
          <SidebarRail
            machines={sidebarMachines}
            selectedMachineId={selectedMachineId}
            selectedPaneId={selectedPaneId}
            newDisabled={viewOnly(selectedMachineId) || selectedMachine?.state !== "connected"}
            onExpand={onRailExpand}
            onNew={() => { actions.counted?.("new_workspace", "button"); actions.openNewSession(); }}
            onSelect={onRosterOpen}
            onPalette={onRailPalette}
            onSettings={onRailSettings}
          />
        )}
        <aside id="workspace-drawer" className={cn("sidebar relative flex flex-col w-[var(--sidebar-shown-w)] flex-[0_0_var(--sidebar-shown-w)] min-h-0 bg-nav border-r [border-right-width:var(--hairline)] border-[var(--divider)] pl-[env(safe-area-inset-left,0px)] [:root[data-fold-rail=left]_&]:pl-0 [&>.sidebar-shell]:bg-nav [@media(max-width:768px)]:fixed [@media(max-width:768px)]:top-[calc(var(--header-h)+env(safe-area-inset-top,0px))] [:root[data-fold-cover][data-fold-rail]_&]:top-[calc(var(--fold-cover-bar-h)+env(safe-area-inset-top,0px))] [@media(max-width:768px)]:bottom-0 [@media(max-width:768px)]:left-0 [@media(max-width:768px)]:z-[var(--z-drawer)] [@media(max-width:768px)]:w-[min(80vw,calc(var(--sidebar-w)-var(--space-5)))] [@media(max-width:768px)]:touch-pan-y [@media(max-width:768px)]:will-change-transform [@media(max-width:768px)]:[contain:layout_style] [@media(max-width:768px)]:[&[role=dialog]:focus]:outline-none", drawerOpen ? "is-open [@media(max-width:768px)]:shadow-drawer [@media(max-width:768px)]:[transform:translate3d(0,0,0)] [@media(max-width:768px)]:visible [@media(max-width:768px)]:motion-safe:[transition:transform_var(--dur-base)_var(--ease-out),visibility_0s_linear_0s]" : "[@media(max-width:768px)]:[&[data-dragging]]:shadow-drawer [@media(max-width:768px)]:[transform:translate3d(-100%,0,0)] [@media(max-width:768px)]:invisible [@media(max-width:768px)]:motion-safe:[transition:transform_var(--dur-base)_var(--ease-out),visibility_0s_linear_var(--dur-base)]", sidebarCollapsed && !sidebarPeeking && "[@media(min-width:769px)]:hidden", sidebarPeeking && "is-peek [@media(min-width:769px)]:flex [@media(min-width:769px)]:fixed [@media(min-width:769px)]:top-[calc(var(--header-h)+env(safe-area-inset-top,0px))] [@media(min-width:769px)]:bottom-0 [@media(min-width:769px)]:left-0 [@media(min-width:769px)]:z-[var(--z-drawer)] [@media(min-width:769px)]:w-[min(var(--sidebar-user-w,var(--sidebar-w)),50vw)] [@media(min-width:769px)]:shadow-drawer")} role={drawerModal ? "dialog" : undefined} aria-modal={drawerModal ? true : undefined} tabIndex={drawerModal ? -1 : undefined} aria-label={drawerModal ? t("Workspace list") : undefined}
          aria-owns={drawerModal ? "drawer-toggle" : undefined} ref={drawerRef} {...peekSidebarHandlers} onPointerOver={preloadSidebarSettings} onFocus={preloadSidebarSettings}>
          {drawerHead && <button type="button" className="visually-hidden drawer-close focus-visible:static focus-visible:flex focus-visible:items-center focus-visible:w-auto focus-visible:h-[var(--control-h)] focus-visible:mt-[var(--space-2)] focus-visible:mx-[var(--space-3)] focus-visible:mb-0 focus-visible:px-[var(--space-3)] focus-visible:overflow-visible focus-visible:[clip:auto] focus-visible:bg-elevated focus-visible:border focus-visible:[border-width:var(--hairline)] focus-visible:border-border focus-visible:rounded-md focus-visible:text-text-strong" aria-controls="workspace-drawer" aria-expanded="true" onClick={() => setDrawerOpen(false)}>{t("Close workspace list")}</button>}
          {listError && <div className="error-state m-[var(--space-2)] p-[var(--space-3)] border [border-width:var(--hairline)] border-status-blocked rounded-md bg-danger-tint" role="alert"><p>{listError}</p><button className="btn" onClick={() => void load()}>{t("Retry")}</button></div>}
          <RenderBoundary resetKey={null} fallback={(retry) => <RegionCrash message={t("The sidebar can't be shown.")} retry={retry} />}>
            <CrashProbe region="sidebar" />
            <ReorderContext.Provider value={reorderCoordinator}><MachineSidebar machines={sidebarMachines} allMachines={machines} watching={auth?.role === "watch"} appLayout={appLayoutOn} drawerOpen={drawerOpen} filterRequest={sidebarFilterRequest} selectedMachineId={selectedMachineId} selectedPaneId={selectedPaneId} actions={actions} onSelect={onRosterOpen} closeDrawer={closeDrawer} onUsageLogin={onSidebarUsageLogin} onSetup={onSidebarSetup} onNew={openNewOn}
              onOpenWorkspacePr={settings.showPullRequests ? openWorkspacePr : undefined}
              carrierLost={carrierLostProp}
              footerStart={setupRow} /></ReorderContext.Provider>
          </RenderBoundary>
          <SidebarResizer width={sidebarWidth} onResize={setSidebarWidth} />
        </aside>

        <div className={cn("scrim hidden [@media(max-width:768px)]:block [@media(max-width:768px)]:fixed [@media(max-width:768px)]:inset-x-0 [@media(max-width:768px)]:bottom-0 [@media(max-width:768px)]:top-[calc(var(--header-h)+env(safe-area-inset-top,0px))] [:root[data-fold-cover][data-fold-rail]_&]:top-[calc(var(--fold-cover-bar-h)+env(safe-area-inset-top,0px))] [@media(max-width:768px)]:z-[var(--z-scrim)] [@media(max-width:768px)]:bg-scrim [@media(max-width:768px)]:touch-none [@media(max-width:768px)]:will-change-[opacity] [@media(max-width:768px)]:motion-safe:[transition:opacity_var(--dur-base)_var(--ease-out)]", drawerOpen ? "is-open [@media(max-width:768px)]:opacity-100 [@media(max-width:768px)]:pointer-events-auto" : "[@media(max-width:768px)]:opacity-0 [@media(max-width:768px)]:pointer-events-none")} aria-hidden="true" onClick={() => setDrawerOpen(false)} />

        <StoppedSessionsContext.Provider value={stoppedApi}>
        <OpenFileContext.Provider value={selectedPaneId !== null ? viewFile : null}>
        <WebPanelContext.Provider value={openWebPage}>
        <div ref={paneColumnRef} className={cn("pane-column flex flex-auto flex-col min-w-0 min-h-0", chatShown && "is-chat", hasTabMenu && "has-tab-menu")} inert={drawerModal || undefined}>
        {/* Actionable PC and pairing requests always render directly, never folded into NoticeSlot. */}
        <MachineActionBanner machines={machines} onSetup={(machine, update = false) => { setDrawerOpen(false); setUpdateRemote(update); setMachineDialog(machine); }} />
        <StoppedSessionsNotice api={stoppedApi} pcName={(machineId) => machines.find((machine) => machine.id === machineId)?.name ?? machineId} />
        {prompts.length > 0 && <RelayPairingPrompt pairings={prompts} onDecided={rereadOwnJoins} />}
        <RemotePairingPrompt pairings={remotePairings} pcName={machines.find((machine) => machine.id === "local")?.name} />
        {/* the hosted app's sign-in again comes back to this page, which goes on with the add */}
        {health !== null && <UnconfirmedPcNotices enabled={machineSessions.peek("local")?.socket?.accountOpensAll() === true}
          onSignInAgain={hostedSignIn?.signInAgain} />}
        {/* The PC's pending-redemptions stream owns the list; a decline response can arrive after a newer event. */}
        <PendingKeys pending={ownWindow ? [] : pendingKeys} onDecline={(id) => { void declinePendingKey(id).catch((error: unknown) => console.warn("Ovis: the device was not declined", error instanceof Error ? error.name : error)); }} />
        {setupGuide.guide !== null && !fapOpen && <MachineContext.Provider value="local"><LazySurface mode="page" hidden={setupGuide.paused} onClose={setupGuide.close} resetKey={setupGuide.guide.step}><SetupGuide auth={auth} security={security} opensAll={machineSessions.peek("local")?.socket?.accountOpensAll() === true} onEnableAlerts={enableNotifications} settingsOpen={settingsOpen} pushOn={pushOn} sharedSettingsKnown={sharedSettingsKnown} notifications={notifications} hidden={setupGuide.paused} state={setupGuide.guide} dispatch={setupGuide.dispatch} onClose={setupGuide.close} onOpenSettings={(page) => { setSettingsLinkPage(page); setSettingsOpen(true); }}
          onOpenTelemetry={() => { setSettingsLinkPage("about"); setSettingsLinkSection("telemetry"); setSettingsOpen(true); }}
          // the tab was just made: picked before the roster has it, the pick would be released as a closed pane
          onOpenTerminal={(paneId) => { const at = picks.current; const latest = setupGuide.ticket(); void load().finally(() => { if (latest() && picks.current === at) selectTarget("local", paneId, "terminal"); }); }}
          onStarting={setupGuide.voidTickets}
          onPaired={() => void loadHealth()}
          onOpened={(paneId, agentStarted) => { if (agentStarted) actions.agentStarted("local", paneId);
            if (agentStarted && setupGuide.guide?.reopened !== true) { try { armHints(window.localStorage); } catch {} } setupGuide.finish(() => selectTarget("local", paneId)); void load(); }} /></LazySurface></MachineContext.Provider>}
        {fapOpen ? (
          <div
            className="fap-surface-host"
            data-testid="fap-surface"
            style={{ display: "flex", flex: "1 1 auto", flexDirection: "column", minWidth: 0, minHeight: 0 }}
          >
            <LazySurface mode="page" onClose={closeFapSurface} resetKey={fapLink?.threadId ?? "list"}>
              <FapThreadView
                threadId={fapLink?.threadId}
                bootId={health?.web_ui?.boot_id ?? undefined}
                harness={fapLink?.harness}
                cwd={
                  fapLink?.cwd ??
                  (selectedMachineId === LOCAL_MACHINE
                    ? (selectedPane?.foreground_cwd ?? selectedPane?.cwd ?? undefined)
                    : undefined)
                }
                terminalConnected={fapHostConnected}
                hostName={machines.find((machine) => machine.id === LOCAL_MACHINE)?.name}
                onSwitchToTerminal={closeFapSurface}
                onThreadChange={handleFapThreadChange}
              />
            </LazySurface>
          </div>
        ) : guideShown ? null :
        <AppPaneSlots
          apple={apple} terminalFontSize={settings.terminalFontSize} terminalWheelSpeed={settings.terminalWheelSpeed} terminalFontFamily={settings.terminalFontFamily} terminalColors={resolvedEntry.terminal} auth={auth} machines={machines} selectedMachineId={selectedMachineId}
          selectedMachine={selectedMachine} snapshot={snapshot} viewOnly={viewOnly} selectedPaneId={selectedPaneId} terminalPeek={terminalPeek}
          setTerminalPeek={setTerminalPeek} endPeek={endPeek} autoSelected={autoSelected} takesKeyboard={takesKeyboard} wideScreen={wideScreen} viewPicks={viewPicks} split={split}
          lastKeyAtRef={lastKeyAtRef} paneDragging={paneDragging} paneAreaRef={paneAreaRef} tabDrag={tabDrag} paneControls={paneControls} findRequest={findRequest}
          searchRequest={searchRequest} requestSearch={requestSearch} searchable={searchable} renameRequest={renameRequest} clearRenameRequest={clearRenameRequest}
          closeTabRequest={closeTabRequest} clearCloseTabRequest={clearCloseTabRequest} paneActionsRef={paneActionsRef} openFile={openPaneFile} docPanels={filePanelAvailable} fileEditable={fileEditable} setConnected={setConnected}
          setConnectedBefore={setConnectedBefore} paneLost={paneLost} setOutputStopped={setOutputStopped} setReportedBy={setReportedBy}
          handleServerMessage={handleServerMessage} picks={picks} selectPane={selectPane} selectedPane={selectedPane} selectedWorkspace={selectedWorkspace}
          targetHerdr={targetHerdr} selectedTitle={selectedTitle} tabPanelLabel={tabPanelLabel} terminalAttach={terminalAttach} lenses={lenses} view={view}
          pickView={pickView} setView={setView} openUnsent={openUnsent} splitOn={splitOn} others={others} shownSlots={shownSlots} rects={rects} follows={follows}
          activateSlot={activateSlot} closeSlot={closeSlot} selectInSlot={selectInSlot} dockSide={dockSide} splitDragOn={splitDragOn} paneDragOver={paneDragOver}
          paneDragLeave={paneDragLeave} paneDrop={paneDrop} dividers={dividers} resizeDivider={resizeDivider} gridPreview={gridPreview} actions={actions}
          tabsInHeader={tabsInHeader} tabSheet={tabSheet} closeTabSheet={closeTabSheet} classicStripInHeader={classicStripInHeader} paneHeadInMore={paneHeadInMore}
          paneSplit={paneSplit} />}
        <NoticeSlot>
          <SecurityNotice machineId={selectedMachineId} pc={selectedMachine?.name} row={selectedMachine} />
          <RestoreNotice />
          {layoutNotice && <p className="pane-notice flex-none m-0 py-[var(--space-1)] px-[var(--space-3)] border-b [border-bottom-width:var(--hairline)] border-border text-status-blocked text-xs" role="alert">{layoutNotice}</p>}
          {/* the last answer that got through: a listener does not stop because herdr's ping failed */}
          {exposure && !(exposureDirect && directNotice.dismissed) && <LanExposureNotice host={exposure.host} direct={exposureDirect} onOpen={() => { setSettingsLinkPage("environments"); setSettingsOpen(true); }} onDismiss={directNotice.dismiss} />}
          {relayNoticeInfo && !relayNotice.dismissed && <RelayNotice notice={relayNoticeInfo} onOpen={() => { setSettingsLinkPage("environments"); setSettingsLinkSection("account"); setSettingsOpen(true); }} onDismiss={relayNotice.dismiss} />}
          <PushHealthNotice onRepair={repairNotifications} onOpen={() => { setSettingsLinkPage("alerts"); setSettingsOpen(true); }} />
          {/* always there: it keeps what an approval left to say after its request is gone from this PC */}
          {pairedNotices.length > 0 && <DevicePairedNotice events={pairedNotices} onDismiss={dismissPairedNotice} onOpen={(event) => { dismissPairedNotice(event); setSettingsLinkPage("environments"); setSettingsOpen(true); }} />}
          {removedNotices.length > 0 && <DeviceRemovedNotice events={removedNotices} onDismiss={dismissRemovedNotice} />}
          <UpdateNotice updates={updates} onOpen={() => { setSettingsSection("updates"); setSettingsOpen(true); }} />
          <DesktopUpdateNotice update={desktopUpdate} />
          {health !== null && <MoveSuggestion key={health.web_ui?.server_id ?? ""} pc={health.web_ui?.server_id ?? ""} enabled={locked === false && auth?.role === "drive" && setupGuide.settled && !guideShown && selectedMachineId === LOCAL_MACHINE} onStarted={() => { setSettingsLinkPage("runtime"); setSettingsOpen(true); }} />}
          {setupGuide.guide !== null && setupGuide.paused && <SetupGuideResume onResume={setupGuide.resume} />}
          <TelemetryNotice enabled={locked === false && setupGuide.settled && !guideShown} onOpen={() => { setSettingsLinkPage("about"); setSettingsLinkSection("telemetry"); setSettingsOpen(true); }} />
          <InstallHint />
          <DesktopAppHint />
          {setupGuide.guide === null && <FirstStartHints active={locked === false} />}
        </NoticeSlot>
        {statusBarShown && selectedPane && <SessionSummaryContext.Consumer>{({ waiting, openNext, crumb }) => crumb && <StatusBar machineId={selectedMachineId} workspaceId={selectedPane.workspace_id}
           machine={crumb.machine} logoutWarning={singlePcLogoutWarning} place={crumb.folder === null ? crumb.workspace : `${crumb.workspace} › ${crumb.folder}`} path={crumb.path}
          session={sessionShort.length > 0 ? sessionShort.join(" · ") : null}
          pcLoad={pcLoadOn(settings, machines) ? <PcLoadStatus key={selectedMachine?.id ?? ""} machine={selectedMachine ?? null} /> : null}
          watching={viewOnly(selectedMachineId)}
          waiting={waiting} onNextWaiting={openNext}
          connection={headerConnection ?? (chipConnected ? "live" : "lost")}
          connectionWord={headerConnection === "reconnecting" || headerConnection === "failed" ? connectionWord(headerConnection, t) : chipConnected ? t("Connected") : connWord} />}</SessionSummaryContext.Consumer>}
        </div>
        </WebPanelContext.Provider>
        </OpenFileContext.Provider>
        </StoppedSessionsContext.Provider>
        {viewing !== null && fileDocked && <MachineContext.Provider value={viewing.machineId}><LazySurface mode="docked" onClose={closeFile} resetKey={fileViewerKey(viewing)}>
          <FileViewer key={fileViewerKey(viewing)} docked panelStart={<FilePanelResizer width={filePanelWidth} onResize={setFilePanelWidth} />} path={viewing.path} paneId={viewing.paneId} onClose={closeFile} onOpen={(path) => openFile({ ...viewing, path, presentation })} onKind={reportFileKind} onTogglePresentation={toggleFilePresentation} keyboardActive={!settingsOpen} editable={fileEditable} />
        </LazySurface></MachineContext.Provider>}
        {filesOpen && filesDocked && filesDialog(true)}
        <BrowserPanelSlot page={webPage} hidden={viewing !== null && fileDocked} docked={filePanelAvailable} covered={webDialogCover} watching={auth?.role === "watch"} live={connected}
          machines={machines} machineId={selectedMachineId} pane={selectedPane} open={showWebPage} close={closeWebPage} place={placeBrowserPanel}
          panelStart={filePanelAvailable ? <FilePanelResizer width={filePanelWidth} onResize={setFilePanelWidth} /> : undefined} />
      </div>
      </PaneOpenContext.Provider>
      </PanePressContext.Provider>

      <AppDialogs
        settings={settings} hiddenMachines={hiddenMachines} auth={auth} security={security} readBridgeHealth={readBridgeHealth} machineSessions={machineSessions}
        machines={machines} selectedMachineId={selectedMachineId} selectedMachine={selectedMachine} snapshot={snapshot} machinesRef={machinesRef}
        updateRemote={updateRemote} machineDialog={machineDialog} addPcPreset={addPcPreset} closeMachineDialog={closeMachineDialog}
        newSessionMachineId={newSessionMachineId} viewOnly={viewOnly} health={health} shownHealth={shownHealth} readLocalHealth={readLocalHealth} updates={updates}
        selectedPaneId={selectedPaneId} terminalPeek={terminalPeek} filePanelAvailable={filePanelAvailable} paletteOpen={paletteOpen} paletteQuery={paletteQuery}
        setPaletteOpen={setPaletteOpen} filesOpen={filesOpen} setFilesOpen={setFilesOpen} filesDocked={filesDocked} viewing={viewing} openFile={openFile}
        closeFile={closeFile} diffViewing={diffViewing} closeDiff={closeDiff} releaseDiff={releaseDiff} presentation={presentation} fileDocked={fileDocked}
        webPage={webPage} openDiffFile={openDiffFile} reportFileKind={reportFileKind} toggleFilePresentation={toggleFilePresentation}
        diffPaneObserving={diffPaneObserving} settingsOpen={settingsOpen} settingsLinkPage={settingsLinkPage} settingsLinkSection={settingsLinkSection}
        settingsSection={settingsSection} closeSettings={closeSettings} onSettingsPage={onSettingsPage} newSessionOpen={newSessionOpen} newPrefill={newPrefill}
        setNewFields={setNewFields} newSessionPending={newSessionPending} newTab={newTab} sessionHistory={sessionHistory} worktreeFor={worktreeFor}
        setWorktreeFor={setWorktreeFor} settingsSaveError={settingsSaveError} settingsSavePaused={settingsSavePaused} settingsSaveRetrying={settingsSaveRetrying}
        retrySettingsSave={retrySettingsSave} fileEditable={fileEditable} load={load} afterTabCreate={afterTabCreate} enableNotifications={enableNotifications} selectTarget={selectTarget}
        selectTargetRef={selectTargetRef} selectedPane={selectedPane} picturesByDefault={picturesByDefault} view={view} pickView={pickView} unsentFor={unsentFor}
        closeUnsent={closeUnsent} recover={recover} actions={actions} sidebarMachines={sidebarMachines} closeNewSession={closeNewSession}
        closeSessionHistory={closeSessionHistory} recentResumes={recentResumes} rememberResume={rememberResume} sessionHistoryWorkspace={sessionHistoryWorkspace}
        filesDialog={filesDialog}
        prOverviewOpen={prOverviewOpen && settings.showPullRequests}
        onClosePrOverview={() => setPrOverviewOpen(false)}
        workspacePrDialog={settings.showPullRequests ? workspacePrDialog : null}
        onCloseWorkspacePr={() => setWorkspacePrDialog(null)}
        onOpenGitUrl={openNewGitUrl}
        onOpenNewWorkspace={() => openNewOn(selectedMachineId)} />
    </div></AppLayoutContext.Provider></MachineContext.Provider></MachineSessionsProvider>
    </RosterActivity>
    </PagePcs>
    </RosterContext.Provider>
  );
}
