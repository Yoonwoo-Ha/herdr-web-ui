import { memo, useMemo, type ReactNode, type RefObject } from "react";
import { MessageSquare, SquareTerminal, X } from "lucide-react";
import { OPENCODE_LAST_SEEN_SOURCE } from "../../../packages/protocol/opencode-session.ts";
import { paneSessionKey } from "../../../packages/protocol/live-session.ts";
import { cn } from "./components/ui/cn.ts";
import { displayPaneTitle } from "./components/SidebarParts.tsx";
import { PaneCanvas, type PaneActions } from "./components/PaneCanvas.tsx";
import { MachineSessionsProvider } from "./lib/machineSessionContext.tsx";
import { PaneTerminal } from "./components/PaneTerminal.tsx";
import { claudeTarget, codexTarget, openCodeTarget } from "./lib/liveSessions.ts";
import { paneContentKey } from "./lib/panePresentation.ts";
import { PANE_TABPANEL_ID, paneTabPanelLabel } from "./lib/paneRegion.ts";
import { sessionHistoryAgent } from "./lib/sessionHistory.ts";
import { TabStrip } from "./components/TabStrip.tsx";
import { peekFor, type PeekRequest } from "./lib/terminalPeek.ts";
import { AppLayoutContext, MachineContext, appLayoutOf } from "./lib/machineContext.tsx";
import { showsChat } from "./lib/headerCrumb.ts";
import { paneContextPress } from "./lib/paneCanvas.ts";
import { PaneOpenFile } from "./components/PaneOpenFile.tsx";
import { DocPanel } from "./components/DocPanel.tsx";
import { BrowserPanelSlot } from "./components/BrowserPanelSlot.tsx";
import { keptPage, webPage as pageFor } from "./lib/webPanel.ts";
import { PANE_DRAG_TYPE, paneDragData, slotSide, type SplitSlot } from "./lib/split.ts";
import { PaneFollowContext } from "./lib/paneSubmitContext.ts";
import { SplitDividers } from "./components/SplitDividers.tsx";
import { SplitDropPreview } from "./components/SplitDropPreview.tsx";
import { CrashProbe, RegionCrash } from "./components/AppCrash.tsx";
import { RenderBoundary } from "./components/RenderBoundary.tsx";
import { storedView, type usePaneLens, type usePaneLensState, type usePaneViewPicks } from "./lib/usePaneLens.ts";
import { tally, usageCounters } from "./lib/usageCounters.ts";
import { useT } from "./lib/i18n.ts";
import { optimisticRoster } from "./lib/optimisticRoster.ts";
import type { useSettings } from "./lib/settings.ts";
import type { useAccessState } from "./lib/useAccess.ts";
import type { useRosterState } from "./lib/useMachineRoster.ts";
import type { useLinkLanding, useSelectPane, useSelectTarget, useSelectedLayout, useSelectedMachine, useSelectedPane, useSelectionState } from "./lib/useSelection.ts";
import type { useSidebarLayout } from "./lib/useSidebarLayout.ts";
import type { useSplitLayout, useSplitState } from "./lib/useSplitView.ts";
import type { AppActions, PaneControls, PaneView } from "./lib/actions.ts";
import type { useSearchRequest } from "./lib/useSearchRequest.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { useRenameRequest } from "./lib/useRenameRequest.ts";
import type { useFilePanels } from "./lib/useFilePanels.ts";
import type { useConnectionChip, useServerMessageHandler } from "./lib/useConnectionChip.ts";
import type { HerdrIdentity } from "../../../packages/protocol/machines.ts";
import type { useUnsentRecovery } from "./lib/useUnsentRecovery.ts";
import type { useTabSheet } from "./lib/useTabSheet.ts";

const KEY_FOCUS_MS = 1000;

function SlotSessions({ slot, machineIds, children }: { slot: SplitSlot; machineIds: readonly string[]; children: ReactNode }) {
  return slot !== "a" ? <MachineSessionsProvider machineIds={machineIds}>{children}</MachineSessionsProvider> : <>{children}</>;
}

export interface AppPaneSlotsProps {
  apple: boolean;
  terminalFontSize: number;
  terminalLineHeight: number;
  terminalWheelSpeed: ReturnType<typeof useSettings>["settings"]["terminalWheelSpeed"];
  terminalFontFamily: ReturnType<typeof useSettings>["settings"]["terminalFontFamily"];
  terminalColors: ReturnType<typeof useSettings>["resolvedEntry"]["terminal"];
  auth: ReturnType<typeof useAccessState>["auth"];
  machines: ReturnType<typeof useRosterState>["machines"];
  selectedMachineId: ReturnType<typeof useSelectedMachine>["selectedMachineId"];
  selectedMachine: ReturnType<typeof useSelectedMachine>["selectedMachine"];
  snapshot: ReturnType<typeof useSelectedMachine>["snapshot"];
  viewOnly: (machineId: string) => boolean;
  selectedPaneId: ReturnType<typeof useSelectionState>["selectedPaneId"];
  terminalPeek: ReturnType<typeof useSelectionState>["terminalPeek"];
  setTerminalPeek: ReturnType<typeof useSelectionState>["setTerminalPeek"];
  endPeek: ReturnType<typeof useSelectionState>["endPeek"];
  autoSelected: ReturnType<typeof useLinkLanding>["autoSelected"];
  /** The selected pane takes the keyboard although it is an automatic pick: it took the place of a pane that closed with the keyboard in it. */
  takesKeyboard: boolean;
  noPane: boolean;
  wideScreen: ReturnType<typeof useSidebarLayout>["wideScreen"];
  viewPicks: ReturnType<typeof usePaneLensState>["viewPicks"];
  split: ReturnType<typeof useSplitState>["split"];
  lastKeyAtRef: ReturnType<typeof useSplitState>["lastKeyAtRef"];
  paneDragging: ReturnType<typeof useSplitState>["paneDragging"];
  paneAreaRef: ReturnType<typeof useSplitState>["paneAreaRef"];
  tabDrag: ReturnType<typeof useSplitState>["tabDrag"];
  paneControls: RefObject<PaneControls | null>;
  findRequest: { paneId: string | null; serial: number };
  searchRequest: ReturnType<typeof useSearchRequest>["searchRequest"];
  requestSearch: ReturnType<typeof useSearchRequest>["requestSearch"];
  searchable: (machineId: string, pane: HerdrPane, lens: PaneView) => boolean;
  renameRequest: ReturnType<typeof useRenameRequest>["renameRequest"];
  clearRenameRequest: ReturnType<typeof useRenameRequest>["clearRenameRequest"];
  closeTabRequest: ReturnType<typeof useRenameRequest>["renameRequest"];
  clearCloseTabRequest: ReturnType<typeof useRenameRequest>["clearRenameRequest"];
  paneActionsRef: RefObject<PaneActions | null>;
  openFile: ReturnType<typeof useFilePanels>["openFile"];
  openDiff: ReturnType<typeof useFilePanels>["openDiff"];
  showPullRequests: ReturnType<typeof useSettings>["settings"]["showPullRequests"];
  /** the window has room for a document panel beside a pane (lib/docPanels.ts) */
  docPanels: boolean;
  /** a list may stand open in it (lib/panelLists.ts) */
  docLists: boolean;
  fileEditable: boolean;
  setConnected: ReturnType<typeof useConnectionChip>["setConnected"];
  setConnectedBefore: ReturnType<typeof useConnectionChip>["setConnectedBefore"];
  paneLost: ReturnType<typeof useConnectionChip>["paneLost"];
  setOutputStopped: ReturnType<typeof useConnectionChip>["setOutputStopped"];
  setReportedBy: ReturnType<typeof useConnectionChip>["setReportedBy"];
  handleServerMessage: ReturnType<typeof useServerMessageHandler>;
  picks: ReturnType<typeof useSelectTarget>["picks"];
  selectPane: ReturnType<typeof useSelectPane>["selectPane"];
  selectedPane: ReturnType<typeof useSelectedPane>["selectedPane"];
  selectedWorkspace: ReturnType<typeof useSelectedLayout>["selectedWorkspace"];
  targetHerdr: HerdrIdentity | undefined;
  selectedTitle: string | null;
  tabPanelLabel: string | null;
  terminalAttach: boolean;
  lenses: ReturnType<typeof usePaneLens>["lenses"];
  collieAt: (machineId: string, paneId: string) => boolean;
  view: ReturnType<typeof usePaneLens>["view"];
  pickView: ReturnType<typeof usePaneViewPicks>["pickView"];
  setView: ReturnType<typeof usePaneViewPicks>["setView"];
  openUnsent: ReturnType<typeof useUnsentRecovery>["openUnsent"];
  splitOn: ReturnType<typeof useSplitLayout>["splitOn"];
  others: ReturnType<typeof useSplitLayout>["others"];
  shownSlots: ReturnType<typeof useSplitLayout>["shownSlots"];
  rects: ReturnType<typeof useSplitLayout>["rects"];
  follows: ReturnType<typeof useSplitLayout>["follows"];
  activateSlot: ReturnType<typeof useSplitLayout>["activateSlot"];
  closeSlot: ReturnType<typeof useSplitLayout>["closeSlot"];
  selectInSlot: ReturnType<typeof useSplitLayout>["selectInSlot"];
  dockSide: ReturnType<typeof useSplitLayout>["dockSide"];
  splitDragOn: ReturnType<typeof useSplitLayout>["splitDragOn"];
  paneDragOver: ReturnType<typeof useSplitLayout>["paneDragOver"];
  paneDragLeave: ReturnType<typeof useSplitLayout>["paneDragLeave"];
  paneDrop: ReturnType<typeof useSplitLayout>["paneDrop"];
  dividers: ReturnType<typeof useSplitLayout>["dividers"];
  resizeDivider: ReturnType<typeof useSplitLayout>["resizeDivider"];
  gridPreview: ReturnType<typeof useSplitLayout>["gridPreview"];
  actions: AppActions;
  tabsInHeader: ReturnType<typeof useTabSheet>["tabsInHeader"];
  tabSheet: ReturnType<typeof useTabSheet>["sheet"];
  closeTabSheet: ReturnType<typeof useTabSheet>["close"];
  classicStripInHeader: boolean;
  paneHeadInMore: boolean;
  paneSplit: boolean;
}

/** The pane area: one slot per shown half of a split, each with its tab row, its pane and its terminal. */
export const AppPaneSlots = memo(function AppPaneSlots({
  apple, terminalFontSize, terminalLineHeight, terminalWheelSpeed, terminalFontFamily, terminalColors, auth, machines, selectedMachineId, selectedMachine, snapshot, viewOnly, selectedPaneId, terminalPeek, setTerminalPeek, endPeek,
  autoSelected, takesKeyboard, noPane, wideScreen, viewPicks, split, lastKeyAtRef, paneDragging, paneAreaRef, tabDrag, paneControls, findRequest, searchRequest, requestSearch, searchable,
  renameRequest, clearRenameRequest, closeTabRequest, clearCloseTabRequest, paneActionsRef, openFile, openDiff, showPullRequests, docPanels, docLists, fileEditable, setConnected, setConnectedBefore, paneLost, setOutputStopped,
  setReportedBy, handleServerMessage, picks, selectPane, selectedPane, selectedWorkspace, targetHerdr, selectedTitle, tabPanelLabel, terminalAttach, lenses, collieAt, view,
  pickView, setView, openUnsent, splitOn, others, shownSlots, rects, follows, activateSlot, closeSlot, selectInSlot, dockSide, splitDragOn, paneDragOver, paneDragLeave,
  paneDrop, dividers, resizeDivider, gridPreview, actions, tabsInHeader, tabSheet, closeTabSheet, classicStripInHeader, paneHeadInMore, paneSplit
}: AppPaneSlotsProps) {
  const t = useT();
  const machineIds = useMemo(() => machines.map((item) => item.id), [machines]);
  return (
    <div ref={paneAreaRef} className={cn("pane-split relative flex flex-auto min-w-0 min-h-0 bg-surface-canvas", paneSplit && "is-split")} onDragEnterCapture={paneDragOver} onDragOverCapture={paneDragOver} onDragLeave={paneDragLeave} onDropCapture={paneDrop}>
      {shownSlots.map((slot) => {
        const active = !splitOn || split!.active === slot;
        const other = active ? undefined : others.get(slot);
        if (!active && !other) return null;
        const machineId = other ? other.target.machineId : selectedMachineId;
        const paneId = other ? other.target.paneId : selectedPaneId;
        const machine = other ? other.machine : selectedMachine;
        const herdr = other ? other.herdr : targetHerdr;
        const pane = other ? other.pane : selectedPane;
        const workspace = other ? other.workspace : selectedWorkspace;
        const slotSnapshot = other ? other.machine?.snapshot ?? null : snapshot;
        const attach = other ? other.attach : terminalAttach;
        const rect = rects?.get(slot);
        const side = paneSplit ? slotSide(split!, slot) : null;
        const lensOf = (item: HerdrPane): PaneView => active && item.pane_id === selectedPaneId ? view
          : storedView(lenses, viewPicks, item.pane_id, machineId, item.agent != null, attach, collieAt(machineId, item.pane_id));
        const slotView = active ? view : pane ? lensOf(pane) : "terminal";
        const onSelect = active ? selectPane : (id: string, focusInput = true) => selectInSlot(slot, machineId, id, focusInput);
        const slotPanelId = !paneSplit || slot === "a" ? PANE_TABPANEL_ID : `${PANE_TABPANEL_ID}-${slot}`;
        const slotPanelLabel = active ? tabPanelLabel : paneTabPanelLabel(slotSnapshot, pane, t);
        const slotPeek = active && pane ? peekFor(terminalPeek, slot, machineId, pane.pane_id) : null;
        const shownView: PaneView = slotPeek !== null ? "terminal" : slotView;
        const toggleSlotView = (): void => {
          if (slotPeek !== null) { endPeek(slotPeek); return; }
          const next = slotView === "chat" ? "terminal" : "chat";
          if (active) setView(next, "pane"); else if (pane) pickView(machineId, pane.pane_id, next, "pane");
        };
        const slotEnd = paneSplit ? <div className="pane-slot-grip flex items-center justify-end gap-[var(--space-2)] flex-auto min-w-0 pr-[var(--space-1)] pl-[var(--space-2)]" draggable={paneId !== null}
          onDragStart={(event) => {
            if (paneId === null) return;
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData(PANE_DRAG_TYPE, paneDragData({ machineId, paneId }));
          }}>
          {machines.length > 1 && <span className="pane-slot-machine flex-none text-text-dim">{machine?.name ?? machineId}</span>}
          {pane && <button type="button" className="icon-button pane-slot-action w-[var(--pointer-target)] h-[var(--pointer-target)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]" aria-label={t(shownView === "chat" ? "Show the terminal" : "Show the chat")} title={t(shownView === "chat" ? "Show the terminal" : "Show the chat")} onClick={toggleSlotView}>
            {shownView === "chat" ? <SquareTerminal /> : <MessageSquare />}
          </button>}
          <button type="button" className="icon-button pane-slot-action w-[var(--pointer-target)] h-[var(--pointer-target)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]" aria-label={t(shownSlots.length > 2 ? "Remove from the split" : "Close this half")} title={t(shownSlots.length > 2 ? "Remove from the split" : "Close this half")} onClick={() => closeSlot(slot)}>
            <X />
          </button>
        </div> : undefined;
        const slotBar = paneSplit ? <div className={`pane-slot-bar flex flex-none items-center gap-[var(--space-2)] h-[var(--pane-bar-h)] pr-[var(--space-1)] pl-[var(--space-3)] border-b [border-bottom-width:var(--hairline)] bg-panel text-xs ${active ? "text-text-strong border-b-border-strong" : "text-text-dim border-b-border"}`}><span className={cn("pane-slot-title flex-auto min-w-0 overflow-hidden text-ellipsis whitespace-nowrap", active && "font-[var(--fw-selected)]")}>{pane ? displayPaneTitle(pane) : t("Pane closed")}</span>{slotEnd}</div> : null;
        return (
          <MachineContext.Provider key={slot} value={machineId}><AppLayoutContext.Provider value={appLayoutOf(herdr)}><SlotSessions slot={slot} machineIds={machineIds}><PaneFollowContext.Provider value={follows(slot)}>
          <div
            className={cn("pane-slot flex flex-[1_1_0] flex-col min-w-0 min-h-0", showsChat(pane, slotView) && "is-chat", paneSplit && (active ? "is-active absolute" : "is-inactive absolute"), rect && rect.x + rect.w < 0.999 && "joins-right border-r-0", rect && rect.y + rect.h < 0.999 && "joins-below border-b-0")}
            style={rect ? { left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` } : undefined}
            data-slot={slot}
            data-machine={machineId}
            data-side={side ?? undefined}
            // React delivers events from a menu this half portaled out to these handlers too: such a press
            // is not in the half, and activating would close the menu before its item's click lands
            onPointerDownCapture={active ? undefined : (event) => {
              if (!event.currentTarget.contains(event.target as Node)) return;
              if (event.button === 0 && !paneContextPress(event, apple) && !(event.target as Element).closest(".pane-slot-action")) activateSlot(slot);
            }}
            onFocusCapture={active ? undefined : (event) => { if (event.currentTarget.contains(event.target as Node) && Date.now() - lastKeyAtRef.current < KEY_FOCUS_MS && !(event.target as Element).closest(".pane-slot-action")) activateSlot(slot, true); }}
            onDropCapture={active ? undefined : (event) => { if (!event.dataTransfer.types.includes(PANE_DRAG_TYPE)) activateSlot(slot); }}
          >
            <RenderBoundary resetKey={`${machineId}:${paneId ?? ""}`} fallback={(retry) => <>{slotBar}<RegionCrash message={t("This pane can't be shown.")} retry={retry} onShown={active ? paneLost : undefined} /></>}>
            <CrashProbe region="pane" />
            {!(slotSnapshot && pane && workspace) && slotBar}
            {slotSnapshot && pane && workspace && !(active && classicStripInHeader) && (
              <TabStrip snapshot={slotSnapshot} workspace={workspace} selectedPane={pane} panelId={slotPanelId} splitDrag={wideScreen} browserTabs={paneSplit && wideScreen && !tabsInHeader} onSelectPane={onSelect} picks={active ? picks : undefined}
                inHeader={tabsInHeader} sheet={active ? tabSheet : null} onSheetClose={closeTabSheet} end={slotEnd} closable={auth?.role !== "watch"}
                renameRequest={active && renameRequest?.machineId === machineId && renameRequest.paneId === pane.pane_id ? renameRequest : null}
                onRenameHandled={clearRenameRequest}
                closeRequest={active && closeTabRequest?.machineId === machineId && closeTabRequest.paneId === pane.pane_id ? closeTabRequest : null}
                onCloseHandled={clearCloseTabRequest}
                onNewTab={() => { tally(() => usageCounters.paneUse("new_tab_by_button", machineId)); actions.openNewTab(active ? undefined : { machineId, workspaceId: workspace.workspace_id }); }}
                onNewTerminal={() => { tally(() => usageCounters.paneUse("new_tab_by_button", machineId)); return actions.openTerminalTab(active ? undefined : { machineId, workspaceId: workspace.workspace_id }); }}
                onMoveToWorkspace={(tabId, workspaceId) => actions.moveTabToWorkspace({ machineId, tabId, workspaceId })}
                paneActions={active ? (paneId) => {
                  const target = snapshot?.panes.find((item) => item.pane_id === paneId);
                  if (!target || !paneActionsRef.current) return [];
                  return paneActionsRef.current(target).map((item) => ({ ...item, run: () => paneActionsRef.current?.(target).find((fresh) => fresh.id === item.id)?.run() }));
                } : undefined} />
            )}
            <main className="terminal-host relative flex-auto min-w-0 min-h-0 overflow-hidden bg-[var(--term-bg)] pt-0 pr-[env(safe-area-inset-right,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] [&.has-composer]:pb-0 [@media(pointer:coarse),(max-width:768px)]:[&.has-key-bar]:pb-0 [:root[data-fold-rail=right]_&]:pr-0 [:root[data-fold-rail=left]_&]:pl-0">
              <div id={slotPanelId} className="terminal-tabpanel contents" role={slotPanelLabel === null ? undefined : "tabpanel"} aria-label={slotPanelLabel ?? undefined}>
              <PaneCanvas key={machineId} snapshot={slotSnapshot} pane={pane} selectedPaneId={paneId} noPane={active && noPane} onSelect={onSelect} onChanged={actions.refresh} actionsRef={active ? paneActionsRef : undefined} watching={viewOnly(machineId)}
                mirrored={herdr?.terminal_attach === false || herdr?.terminal_mirror === true}
                onOpenInHalf={wideScreen ? (id, side) => dockSide({ machineId, paneId: id }, side) : undefined}
                onRecoverUnsent={(target) => openUnsent({ machineId, pane: target })}
                onSearchConversation={(target) => searchable(machineId, target, lensOf(target)) && !(slotPeek !== null && target.pane_id === pane?.pane_id) ? () => requestSearch(slot, machineId, target.pane_id) : null}
                onNewTab={workspace ? () => { tally(() => usageCounters.paneUse("new_tab_by_button", machineId)); actions.openNewTab(active ? undefined : { machineId, workspaceId: workspace.workspace_id }); } : undefined}
                onNewTerminal={workspace ? () => { tally(() => usageCounters.paneUse("new_tab_by_button", machineId)); return actions.openTerminalTab(active ? undefined : { machineId, workspaceId: workspace.workspace_id }); } : undefined}
                onMoveToWorkspace={(tabId, workspaceId) => actions.moveTabToWorkspace({ machineId, tabId, workspaceId })}
                tabsInHeader={tabsInHeader} headInMore={active && paneHeadInMore}
                renameRequest={active && pane && renameRequest?.machineId === machineId && renameRequest.paneId === pane.pane_id ? renameRequest : null}
                closeTabRequest={active && pane && closeTabRequest?.machineId === machineId && closeTabRequest.paneId === pane.pane_id ? closeTabRequest : null}
                docLists={docLists} renderDocPanel={docPanels ? (owner, panel, shown, list) => <DocPanel pane={owner} panel={panel} list={list} shown={shown} editable={fileEditable} watching={auth?.role === "watch"} reachable={machine?.state === "connected"} machineName={machine?.name ?? machineId}
                  onOpenFile={(path, listed = false) => openFile({ path, paneId: owner.pane_id, machineId, ...(listed ? { presentation: "split" as const } : {}) })} onPopup={(path) => openFile({ path, paneId: owner.pane_id, machineId, presentation: "popup" })}
                  onOpenDiff={(comparison, file) => openDiff({ machineId, paneId: owner.pane_id, directory: owner.foreground_cwd ?? owner.cwd ?? null, ...comparison, path: file.path, oldPath: file.old_path })} pullRequests={showPullRequests}
                  renderPage={(doc, close, inView) => {
                    // the page as this window frames it; an address it cannot frame has no page to show, and its tab says so.
                    // Its connection is its own PC's, as the roster says: the header's chip speaks for the terminal in front alone
                    const page = doc.panelId === undefined ? pageFor(doc.url, machineId, window.location, true) : keptPage(doc.url, machineId, window.location);
                    return page === null ? null : <BrowserPanelSlot placed panelId={doc.panelId} page={page} watching={auth?.role === "watch"} live={machine?.state === "connected"}
                      machines={machines} machineId={machineId} pane={owner} close={close} inView={inView} />;
                  }} /> : undefined}
                renderPane={(item, itemActive, herdrSplit) => <PaneOpenFile paneId={item?.pane_id ?? null} machineId={machineId} open={openFile}>
                  <PaneTerminal
                    presentationKey={paneContentKey(machine, item, item ? lensOf(item) : slotView)}
                    deviceWatching={viewOnly(machineId)}
                    finishEpoch={machine?.snapshot?.finish_epoch}
                    finishId={item?.finish_id}
                    title={item ? displayPaneTitle(item) : active ? selectedTitle : null}
                    // Wait for the roster before attaching: the loading placeholder is replaced
                    // by the keyed tile, and must never claim the pane on a throwaway connection.
                    paneId={item?.restore_error ? null : item?.pane_id ?? null}
                    terminalId={optimisticRoster.stableTerminalId(machineId, item?.pane_id, item?.terminal_id)}
                    mirrored={herdr ? herdr.terminal_attach === false || herdr.terminal_mirror === true : null}
                    restoreError={item?.restore_error ?? null}
                    agent={item?.agent ?? null}
                    agentStatus={item?.agent_status}
                    agentSession={item ? paneSessionKey(item) : null}
                    claudeTarget={item ? claudeTarget(item, slotSnapshot?.herdr_lifetime) : null}
                    codexTarget={item ? codexTarget(item, slotSnapshot?.herdr_lifetime) : null}
                    openCodeTarget={item ? openCodeTarget(item, slotSnapshot?.herdr_lifetime) : null}
                    agentSessionLastSeen={item?.agent_session?.source === OPENCODE_LAST_SEEN_SOURCE}
                    backgroundTasks={item?.background_tasks ?? 0}
                    plan={machine?.state === "connected" ? (item as HerdrPane | undefined)?.plan ?? null : null}
                    backgroundWait={item?.background_wait === true}
                    turnFailed={item?.turn_failed === true}
                    cwd={item?.cwd ?? null}
                    workspaceLabel={slotSnapshot?.workspaces.find((workspace) => workspace.workspace_id === item?.workspace_id)?.label ?? null}
                    machineName={machine?.name ?? machineId}
                    view={item ? lensOf(item) : slotView}
                    onOpenTerminal={item ? () => { if (active && item.pane_id === selectedPaneId) setView("terminal", "pane"); else pickView(machineId, item.pane_id, "terminal", "pane"); } : undefined}
                    peek={active && item?.pane_id === selectedPaneId ? peekFor(terminalPeek, slot, machineId, item.pane_id) : null}
                    onPeek={active && item && item.pane_id === selectedPaneId && attach ? (request: PeekRequest) => setTerminalPeek({ ...request, slot, machineId, paneId: item.pane_id }) : undefined}
                    onEndPeek={endPeek}
                    onOpenHistory={item && sessionHistoryAgent(item.agent) !== null ? () => actions.openSessionHistory({ machineId, workspaceId: item.workspace_id, agent: item.agent, scope: "pane", paneId: item.pane_id }) : undefined}
                    active={active && itemActive}
                    controls={active && itemActive ? paneControls : undefined}
                    findRequest={active && findRequest.paneId === item?.pane_id ? findRequest.serial : 0}
                    searchRequest={searchRequest.slot === slot && searchRequest.machineId === machineId && searchRequest.paneId === item?.pane_id ? searchRequest.serial : 0}
                    autoSelected={active ? autoSelected && !takesKeyboard : true}
                    terminalFontSize={terminalFontSize}
                    terminalLineHeight={terminalLineHeight}
                    split={herdrSplit || paneSplit}
                    terminalWheelSpeed={terminalWheelSpeed}
                    terminalFontFamily={terminalFontFamily}
                    colors={terminalColors}
                    onConnectionChange={active && itemActive ? (next, before) => { setConnected(next); setConnectedBefore(before); setReportedBy(`${slot}:${machineId}`); if (next) setOutputStopped(false); } : undefined}
                    onServerMessage={active && itemActive ? handleServerMessage : undefined}
                  />
                </PaneOpenFile>} />
              </div>
            </main>
            </RenderBoundary>
          </div>
          </PaneFollowContext.Provider></SlotSessions></AppLayoutContext.Provider></MachineContext.Provider>
        );
      })}
      {dividers.length > 0 && <SplitDividers dividers={dividers} areaRef={paneAreaRef} onResize={resizeDivider} />}
      <SplitDropPreview visible={splitDragOn && (paneDragging || (tabDrag !== null && !tabDrag.workspaceTarget))} grid={gridPreview} />
    </div>
  );
});
