import { useEffect, useRef, type ReactNode } from "react";
import { MachineContext } from "./lib/machineContext.tsx";
import { availableTarget, loadRecentTargets, rememberTarget, RECENT_KEY } from "./lib/machinePalette.ts";
import { usePhoneSheetBack } from "./lib/sheetHistory.ts";
import { openPresentation } from "./lib/filePresentation.ts";
import { liveGroupKeys } from "./lib/namedAgentGroups.ts";
import { ownWindowHere } from "./lib/account/addThisPc.ts";
import { noteBlock, noteBlockWord } from "./lib/diffLineNotes.ts";
import { fileViewerKey, type useFilePanels } from "./lib/useFilePanels.ts";
import { Droplet } from "./components/Droplet.tsx";
import "./components/CommandPalette.css";
import { MarkdownLinkMenu } from "./components/MarkdownLinkMenu.tsx";
import { LazySurface } from "./components/LazySurface.tsx";
import { MachineDialog, NewSessionDialog, PullRequestsOverviewDialog, SessionHistory, SettingsDialog, WorkspacePullRequestsDialog, WorktreeRequestDialog } from "./components/lazySurfaces.ts";
import { lazyComponent } from "./lib/lazyChunk.ts";

const CommandPalette = lazyComponent(() => import("./components/CommandPalette.tsx").then((m) => m.CommandPalette));
const UnsentTextDialog = lazyComponent(() => import("./components/UnsentText.tsx").then((m) => m.UnsentTextDialog));
import { LOCAL_MACHINE } from "../../../packages/protocol/machines.ts";
import type { WorkspacePrSelection } from "./lib/useSidebarPullRequests.ts";
import { FileViewer, RepoDiffViewer } from "./components/lazyViewers.ts";
import { useT } from "./lib/i18n.ts";
import { optimisticRoster } from "./lib/optimisticRoster.ts";
import type { useSettings } from "./lib/settings.ts";
import type { useHiddenMachines } from "./lib/hiddenMachines.ts";
import type { useAccessState } from "./lib/useAccess.ts";
import type { useMachinesRef, useRosterLoader, useRosterState } from "./lib/useMachineRoster.ts";
import type { useSelectTarget, useSelectedMachine, useSelectedPane, useSelectionState } from "./lib/useSelection.ts";
import type { useMachineDialog } from "./lib/useMachineDialog.ts";
import type { useNewSessionMachine, useNewSessionState, useSessionHistoryList } from "./lib/useNewSessionDialog.ts";
import type { useLocalHealth } from "./lib/useLocalHealth.ts";
import type { useUpdates } from "./lib/updates.ts";
import type { useSidebarLayout } from "./lib/useSidebarLayout.ts";
import type { useCommandPalette } from "./lib/useCommandPalette.ts";
import type { usePaneObserving } from "./lib/paneObserving.ts";
import type { useSettingsDialog } from "./lib/useSettingsDialog.ts";
import type { usePreferencesSync } from "./lib/preferencesSync.ts";
import type { useNotificationSwitch } from "./lib/useNotifications.ts";
import type { usePaneLens, usePaneViewPicks } from "./lib/usePaneLens.ts";
import type { useUnsentRecovery } from "./lib/useUnsentRecovery.ts";
import type { AppActions } from "./lib/actions.ts";

export interface AppDialogsProps {
  settings: ReturnType<typeof useSettings>["settings"];
  hiddenMachines: ReturnType<typeof useHiddenMachines>;
  auth: ReturnType<typeof useAccessState>["auth"];
  security: ReturnType<typeof useAccessState>["security"];
  readBridgeHealth: ReturnType<typeof useAccessState>["readBridgeHealth"];
  machineSessions: ReturnType<typeof useRosterState>["machineSessions"];
  machines: ReturnType<typeof useRosterState>["machines"];
  selectedMachineId: ReturnType<typeof useSelectedMachine>["selectedMachineId"];
  selectedMachine: ReturnType<typeof useSelectedMachine>["selectedMachine"];
  snapshot: ReturnType<typeof useSelectedMachine>["snapshot"];
  machinesRef: ReturnType<typeof useMachinesRef>["machinesRef"];
  updateRemote: boolean;
  machineDialog: ReturnType<typeof useMachineDialog>["machineDialog"];
  addPcPreset: ReturnType<typeof useMachineDialog>["addPcPreset"];
  closeMachineDialog: ReturnType<typeof useMachineDialog>["closeMachineDialog"];
  newSessionMachineId: ReturnType<typeof useNewSessionMachine>["newSessionMachineId"];
  viewOnly: (machineId: string) => boolean;
  health: ReturnType<typeof useLocalHealth>["health"];
  shownHealth: ReturnType<typeof useLocalHealth>["shownHealth"];
  readLocalHealth: ReturnType<typeof useLocalHealth>["readLocalHealth"];
  updates: ReturnType<typeof useUpdates>;
  selectedPaneId: ReturnType<typeof useSelectionState>["selectedPaneId"];
  terminalPeek: ReturnType<typeof useSelectionState>["terminalPeek"];
  filePanelAvailable: ReturnType<typeof useSidebarLayout>["filePanelAvailable"];
  paletteOpen: ReturnType<typeof useCommandPalette>["paletteOpen"];
  paletteQuery: ReturnType<typeof useCommandPalette>["paletteQuery"];
  setPaletteOpen: ReturnType<typeof useCommandPalette>["setPaletteOpen"];
  filesOpen: ReturnType<typeof useFilePanels>["filesOpen"];
  setFilesOpen: ReturnType<typeof useFilePanels>["setFilesOpen"];
  filesDocked: ReturnType<typeof useFilePanels>["filesDocked"];
  viewing: ReturnType<typeof useFilePanels>["viewing"];
  openFile: ReturnType<typeof useFilePanels>["openFile"];
  closeFile: ReturnType<typeof useFilePanels>["closeFile"];
  diffViewing: ReturnType<typeof useFilePanels>["diffViewing"];
  closeDiff: ReturnType<typeof useFilePanels>["closeDiff"];
  releaseDiff: ReturnType<typeof useFilePanels>["releaseDiff"];
  presentation: ReturnType<typeof useFilePanels>["presentation"];
  fileDocked: ReturnType<typeof useFilePanels>["fileDocked"];
  webPage: ReturnType<typeof useFilePanels>["webPage"];
  openDiffFile: ReturnType<typeof useFilePanels>["openDiffFile"];
  reportFileKind: ReturnType<typeof useFilePanels>["reportFileKind"];
  toggleFilePresentation: ReturnType<typeof useFilePanels>["toggleFilePresentation"];
  diffPaneObserving: ReturnType<typeof usePaneObserving>;
  settingsOpen: ReturnType<typeof useSettingsDialog>["settingsOpen"];
  settingsLinkPage: ReturnType<typeof useSettingsDialog>["settingsLinkPage"];
  settingsLinkSection: ReturnType<typeof useSettingsDialog>["settingsLinkSection"];
  settingsSection: ReturnType<typeof useSettingsDialog>["settingsSection"];
  closeSettings: ReturnType<typeof useSettingsDialog>["closeSettings"];
  onSettingsPage: ReturnType<typeof useSettingsDialog>["onSettingsPage"];
  newSessionOpen: ReturnType<typeof useNewSessionState>["newSessionOpen"];
  newPrefill: ReturnType<typeof useNewSessionState>["newPrefill"];
  setNewFields: ReturnType<typeof useNewSessionState>["setNewFields"];
  newSessionPending: ReturnType<typeof useNewSessionState>["newSessionPending"];
  newTab: ReturnType<typeof useNewSessionState>["newTab"];
  sessionHistory: ReturnType<typeof useNewSessionState>["sessionHistory"];
  worktreeFor: ReturnType<typeof useNewSessionState>["worktreeFor"];
  setWorktreeFor: ReturnType<typeof useNewSessionState>["setWorktreeFor"];
  settingsSaveError: ReturnType<typeof usePreferencesSync>["saveError"];
  settingsSavePaused: ReturnType<typeof usePreferencesSync>["paused"];
  settingsSaveRetrying: ReturnType<typeof usePreferencesSync>["retrying"];
  retrySettingsSave: ReturnType<typeof usePreferencesSync>["retry"];
  fileEditable: boolean;
  load: ReturnType<typeof useRosterLoader>["load"];
  afterTabCreate: ReturnType<typeof useRosterLoader>["afterTabCreate"];
  enableNotifications: ReturnType<typeof useNotificationSwitch>["enableNotifications"];
  selectTarget: ReturnType<typeof useSelectTarget>["selectTarget"];
  selectTargetRef: ReturnType<typeof useSelectTarget>["selectTargetRef"];
  selectedPane: ReturnType<typeof useSelectedPane>["selectedPane"];
  picturesByDefault: boolean;
  view: ReturnType<typeof usePaneLens>["view"];
  pickView: ReturnType<typeof usePaneViewPicks>["pickView"];
  unsentFor: ReturnType<typeof useUnsentRecovery>["unsentFor"];
  closeUnsent: ReturnType<typeof useUnsentRecovery>["closeUnsent"];
  recover: ReturnType<typeof useUnsentRecovery>["recover"];
  actions: AppActions;
  sidebarMachines: ReturnType<typeof useRosterState>["machines"];
  closeNewSession: ReturnType<typeof useSessionHistoryList>["closeNewSession"];
  closeSessionHistory: ReturnType<typeof useSessionHistoryList>["closeSessionHistory"];
  recentResumes: ReturnType<typeof useSessionHistoryList>["recentResumes"];
  rememberResume: ReturnType<typeof useSessionHistoryList>["rememberResume"];
  sessionHistoryWorkspace: ReturnType<typeof useSessionHistoryList>["sessionHistoryWorkspace"];
  filesDialog: (docked: boolean) => ReactNode;
  prOverviewOpen: boolean;
  onClosePrOverview: () => void;
  workspacePrDialog: WorkspacePrSelection | null;
  onCloseWorkspacePr: () => void;
  onOpenGitUrl: (url: string) => void;
  onOpenNewWorkspace: () => void;
}

/** The dialogs over the app (new workspace, history, PCs, settings, files, diffs, the palette): App opens and closes them. */
export function AppDialogs({
  settings, hiddenMachines, auth, security, readBridgeHealth, machineSessions, machines, selectedMachineId, selectedMachine, snapshot, machinesRef, updateRemote,
  machineDialog, addPcPreset, closeMachineDialog, newSessionMachineId, viewOnly, health, shownHealth, readLocalHealth, updates, selectedPaneId, terminalPeek,
  filePanelAvailable, paletteOpen, paletteQuery, setPaletteOpen, filesOpen, setFilesOpen, filesDocked, viewing, openFile, closeFile, diffViewing, closeDiff, releaseDiff,
  presentation, fileDocked, webPage, openDiffFile, reportFileKind, toggleFilePresentation, diffPaneObserving, settingsOpen, settingsLinkPage, settingsLinkSection,
  settingsSection, closeSettings, onSettingsPage, newSessionOpen, newPrefill, setNewFields, newSessionPending, newTab, sessionHistory, worktreeFor, setWorktreeFor,
  settingsSaveError, settingsSavePaused, settingsSaveRetrying, retrySettingsSave, fileEditable, load, afterTabCreate, enableNotifications, selectTarget, selectTargetRef, selectedPane,
  picturesByDefault, view, pickView, unsentFor, closeUnsent, recover, actions, sidebarMachines, closeNewSession, closeSessionHistory, recentResumes, rememberResume,
  sessionHistoryWorkspace, filesDialog, prOverviewOpen, onClosePrOverview, workspacePrDialog, onCloseWorkspacePr, onOpenGitUrl, onOpenNewWorkspace
}: AppDialogsProps) {
  const t = useT();
  const paletteCanCloseRef = useRef<() => boolean>(() => true);
  useEffect(() => { if (!paletteOpen) paletteCanCloseRef.current = () => true; }, [paletteOpen]);
  usePhoneSheetBack(() => (paletteCanCloseRef.current() ? (setPaletteOpen(false), undefined) : false), paletteOpen);

  const recentMachineIds = JSON.stringify(sidebarMachines.map((machine) => machine.id));
  const selectedAvailable = selectedPaneId !== null && availableTarget(sidebarMachines, { machineId: selectedMachineId, paneId: selectedPaneId }) !== null;
  useEffect(() => {
    if (selectedPaneId === null || !selectedAvailable) return;
    const ids = JSON.parse(recentMachineIds) as string[];
    const recent = loadRecentTargets(
      (key) => window.localStorage.getItem(key),
      [selectedMachineId, ...ids.filter((id) => id !== selectedMachineId)],
    );
    try {
      window.localStorage.setItem(RECENT_KEY, JSON.stringify(rememberTarget({ machineId: selectedMachineId, paneId: selectedPaneId }, recent)));
    } catch { /* private mode: keep this page's history */ }
  }, [selectedPaneId, selectedMachineId, recentMachineIds, selectedAvailable]);

  return (
    <>
      {newSessionOpen && <MachineContext.Provider value={newSessionMachineId}><LazySurface mode="sheet" onClose={closeNewSession} resetKey={newSessionMachineId}><NewSessionDialog
        key={newSessionMachineId}
        machineName={machines.find((m) => m.id === newSessionMachineId)?.name ?? newSessionMachineId}
        worktrees={machines.find((m) => m.id === newSessionMachineId)?.snapshot?.workspaces.flatMap((workspace) => workspace.worktree?.is_linked_worktree ? [workspace.worktree.checkout_path] : []) ?? []}
        open={newSessionOpen}
        tab={newTab}
        defaultCwd={newSessionMachineId === selectedMachineId ? selectedPane?.cwd ?? null : null}
        prefill={newPrefill}
        onDraft={setNewFields}
        onClose={closeNewSession}
        onPending={(pending) => { newSessionPending.current = pending; }}
        onOpenPane={(paneId) => { closeNewSession(); selectTarget(newSessionMachineId, paneId, "terminal"); void load(); }}
        watching={viewOnly(newSessionMachineId)}
        groupKept={(groupOf) => liveGroupKeys(groupOf, machines, hiddenMachines)}
        onCreated={(paneId, agentStarted, messageWaits = false) => {
          closeNewSession();
          if (agentStarted) actions.agentStarted(newSessionMachineId, paneId);
          if (messageWaits) pickView(newSessionMachineId, paneId, "chat", null);
          selectTarget(newSessionMachineId, paneId);
          afterTabCreate(() => optimisticRoster.isProvisionalPane(newSessionMachineId, paneId)
            || !machinesRef.current.find((m) => m.id === newSessionMachineId)?.snapshot?.panes.some((p) => p.pane_id === paneId));
        }}
      /></LazySurface></MachineContext.Provider>}
      {sessionHistory && sessionHistoryWorkspace && <MachineContext.Provider value={sessionHistory.machineId}><LazySurface mode="sheet" label={t("Earlier sessions…")} onClose={closeSessionHistory} resetKey={sessionHistory}><SessionHistory
        paused={paletteOpen}
        workspace={sessionHistoryWorkspace.workspace}
        machineName={machines.find((m) => m.id === sessionHistory.machineId)?.name}
        panes={sessionHistoryWorkspace.panes}
        agent={sessionHistory.agent}
        sourcePaneId={sessionHistory.paneId}
        askingPaneId={sessionHistory.askingPaneId}
        selectedPaneId={sessionHistory.selectedPaneId}
        recent={recentResumes}
        onClose={closeSessionHistory}
        onSelectPane={(paneId, view) => {
          closeSessionHistory();
          selectTarget(sessionHistory.machineId, paneId, view);
          if (view === "terminal") void load();
        }}
        onResumed={(opened, session) => {
          closeSessionHistory();
          if (opened.agent_started) {
            rememberResume({ machineId: sessionHistory.machineId, workspaceId: sessionHistory.workspaceId, agent: session.agent, id: session.id, store: session.store, paneId: opened.pane_id });
            actions.agentStarted(sessionHistory.machineId, opened.pane_id);
          }
          selectTarget(sessionHistory.machineId, opened.pane_id);
          void load();
        }}
      /></LazySurface></MachineContext.Provider>}
      {machineDialog && <LazySurface mode="sheet" label={machineDialog === "new" ? t("Add PC") : machineDialog.name} onClose={closeMachineDialog} resetKey={machineDialog}><MachineDialog updateRemote={updateRemote} machine={machineDialog === "new" ? undefined : machineDialog} preset={machineDialog === "new" ? addPcPreset ?? undefined : undefined} onClose={closeMachineDialog} onConnected={(id) => { closeMachineDialog(); selectTarget(id, null); void load(); }} /></LazySurface>}
      <Droplet onOpen={(machineId, paneId) => {
        if (!machinesRef.current.find((m) => m.id === machineId)?.snapshot?.panes.some((p) => p.pane_id === paneId)) return;
        // Files lists the pane it was opened on, and would open its paths on the new one
        setFilesOpen(false);
        selectTargetRef.current(machineId, paneId);
      }} />
      {settingsOpen && <LazySurface mode="modal" onClose={closeSettings} resetKey={settingsOpen}><SettingsDialog opensAll={() => ownWindowHere(health?.auth) && machineSessions.peek("local")?.socket?.accountOpensAll() === true} withdrawn={() => machineSessions.peek("local")?.socket?.accountReleaseWithdrawn() === true} machines={machines} auth={auth} picturesByDefault={picturesByDefault} herdrVersion={shownHealth?.herdr?.version ?? null} herdrRuntime={shownHealth?.herdr ? shownHealth.herdr.runtime ?? "herdr" : null} herdrCore={shownHealth?.herdr_core ?? null} herdrRuntimeFacts={shownHealth?.herdr_runtime ?? null} herdrRestoreScreen={shownHealth?.herdr?.restore_screen === true} bootId={shownHealth?.web_ui?.boot_id ?? null} onServerRestarted={() => { void readLocalHealth(); void readBridgeHealth(); void load(); }} security={security} open={settingsOpen} section={settingsSection} linkPage={settingsLinkPage} linkSection={settingsLinkSection} onPage={onSettingsPage} onClose={closeSettings} onUsageLogin={(paneId) => { closeSettings(); selectTarget("local", paneId, "terminal"); void load(); }} onOpenPane={(machineId, paneId) => { closeSettings(); selectTarget(machineId, paneId, "terminal"); void load(); }} actions={actions} updates={updates} onEnableNotifications={enableNotifications} saveError={settingsSaveError} savePaused={settingsSavePaused} saveRetrying={settingsSaveRetrying} onRetrySave={retrySettingsSave} overPreview={(viewing !== null && !fileDocked) || diffViewing !== null || (webPage !== null && !filePanelAvailable)} /></LazySurface>}
      {filesOpen && !filesDocked && filesDialog(false)}
      {diffViewing !== null && <MachineContext.Provider value={diffViewing.machineId}><LazySurface mode="modal" onClose={closeDiff} resetKey={`${diffViewing.scope}:${diffViewing.path}`}>
        <RepoDiffViewer key={`${diffViewing.scope}:${diffViewing.path}`} target={diffViewing} onClose={closeDiff} onOpenFile={(path) => void (async () => {
          try {
            if (await openDiffFile({ path, paneId: diffViewing.paneId, machineId: diffViewing.machineId })) { if (!filesDocked) setFilesOpen(false); return; }
          } catch {
            // A rejected traversal does not tell us which entry is current: keep Files and the diff.
            return;
          }
          const docked = filePanelAvailable && openPresentation(path, settings.fileOpen) === "panel";
          if (docked) {
            if (!filesDocked) setFilesOpen(false);
            releaseDiff();
          }
          openFile({ path, paneId: diffViewing.paneId, machineId: diffViewing.machineId }, docked);
        })()} keyboardActive={!settingsOpen && (viewing === null || fileDocked)} note={(() => {
          // only the diff's own pane on its own PC takes its notes, never the one selected now
          const machine = machines.find((item) => item.id === diffViewing.machineId);
          const block = noteBlock({ paneId: diffViewing.paneId, pane: machine?.snapshot?.panes.find((pane) => pane.pane_id === diffViewing.paneId), terminal: undefined, watching: auth?.role === "watch", observing: diffPaneObserving === "watching", mounted: diffPaneObserving !== "unknown", reachable: machine?.state === "connected" });
          return { machine: machine?.name ?? diffViewing.machineId, blocked: block === null ? null : noteBlockWord(t, block) };
        })()} />
      </LazySurface></MachineContext.Provider>}
      {viewing !== null && !fileDocked && <MachineContext.Provider value={viewing.machineId}><LazySurface mode="modal" onClose={closeFile} resetKey={fileViewerKey(viewing)}>
        <FileViewer key={fileViewerKey(viewing)} path={viewing.path} paneId={viewing.paneId} onClose={closeFile} onOpen={(path) => openFile({ ...viewing, path, presentation })} onKind={reportFileKind} onTogglePresentation={toggleFilePresentation} keyboardActive={!settingsOpen} editable={fileEditable} />
      </LazySurface></MachineContext.Provider>}
      {worktreeFor && <LazySurface mode="sheet" onClose={() => setWorktreeFor(null)} resetKey={worktreeFor}><WorktreeRequestDialog request={worktreeFor} onClose={() => setWorktreeFor(null)} onOpenPane={(paneId) => { setWorktreeFor(null); selectTarget(worktreeFor.machineId, paneId); }} onOpened={(opened) => {
        const machineId = worktreeFor.machineId;
        setWorktreeFor(null);
        if (opened.agent_started === true) actions.agentStarted(machineId, opened.pane_id);
        selectTarget(machineId, opened.pane_id);
        afterTabCreate(() => optimisticRoster.isProvisionalPane(machineId, opened.pane_id)
          || !machinesRef.current.find((m) => m.id === machineId)?.snapshot?.panes.some((p) => p.pane_id === opened.pane_id));
      }} /></LazySurface>}
      {unsentFor && <LazySurface mode="sheet" onClose={closeUnsent} resetKey={unsentFor}><UnsentTextDialog machines={machines} target={unsentFor} canRecover={unsentFor.pane.agent != null} onClose={closeUnsent} onRecover={recover} /></LazySurface>}
      {paletteOpen && <LazySurface mode="modal" onClose={() => setPaletteOpen(false)} resetKey={selectedMachineId}><CommandPalette key={selectedMachineId} machines={sidebarMachines} onSelect={selectTarget} open={paletteOpen} initialQuery={paletteQuery} onClose={() => setPaletteOpen(false)} manageBack={false} canCloseRef={paletteCanCloseRef} snapshot={snapshot} online={selectedMachine?.state === "connected"} selectedPaneId={selectedPaneId}
        view={terminalPeek !== null ? "terminal" : view} actions={actions} watching={viewOnly(selectedMachineId)} /></LazySurface>}
      {prOverviewOpen && <MachineContext.Provider value={selectedMachineId}>
        <LazySurface mode="modal" onClose={onClosePrOverview} resetKey={selectedMachineId}>
          <PullRequestsOverviewDialog
            open={prOverviewOpen}
            machineName={selectedMachine?.name ?? selectedMachineId}
            onClose={onClosePrOverview}
            onSelectPane={(paneId) => { selectTarget(selectedMachineId, paneId); }}
            onOpenGitUrl={onOpenGitUrl}
            onOpenNewWorkspace={onOpenNewWorkspace}
          />
        </LazySurface>
      </MachineContext.Provider>}
      {workspacePrDialog && (() => {
        const prMachine = machines.find((machine) => machine.id === workspacePrDialog.machineId);
        if (!prMachine || (prMachine.snapshot && !prMachine.snapshot.panes.some((pane) => pane.pane_id === workspacePrDialog.paneId))) {
          return null;
        }
        return (
          <MachineContext.Provider value={workspacePrDialog.machineId}>
            <LazySurface mode="modal" onClose={onCloseWorkspacePr} resetKey={`${workspacePrDialog.machineId}:${workspacePrDialog.paneId}:${workspacePrDialog.checkoutPath}`}>
              <WorkspacePullRequestsDialog
                target={workspacePrDialog}
                machineName={workspacePrDialog.machineId !== LOCAL_MACHINE || machines.length > 1
                  ? prMachine.name
                  : undefined}
                onClose={onCloseWorkspacePr}
              />
            </LazySurface>
          </MachineContext.Provider>
        );
      })()}
      <MarkdownLinkMenu />
    </>
  );
}
