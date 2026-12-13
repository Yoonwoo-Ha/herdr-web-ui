import type { ReactNode, RefObject } from "react";
import { ChevronDown, Ellipsis, Eye, FolderOpen, Menu, MessageCircle, PanelLeft, Plus, Search, SquareTerminal, Target, X } from "lucide-react";
import { AgentMark } from "./components/AgentMark.tsx";
import { agentName } from "./lib/runtimeMove.ts";
import { TabStrip } from "./components/TabStrip.tsx";
import { machineTitle } from "./lib/relay/otherPcs.ts";
import { RowMenu, type RowMenuItem } from "./components/RowMenu.tsx";
import { useAnnouncedText } from "./lib/useAnnouncedText.ts";
import { useT } from "./lib/i18n.ts";
import { connectionWord, type HeaderConnection } from "./lib/headerConnection.ts";
import { LensToggle } from "./components/LensToggle.tsx";
import logoDark from "./assets/brand/logo-dark.png";
import logoLight from "./assets/brand/logo-light.png";
import { PanePressContext } from "./lib/paneSubmitContext.ts";
import { RegionCrash } from "./components/AppCrash.tsx";
import { RenderBoundary } from "./components/RenderBoundary.tsx";
import { OvisMark } from "./components/OvisMark.tsx";
import { goalStatusWord, type sessionMenuLines, type useSessionStats } from "./lib/sessionStats.ts";
import type { useSettings } from "./lib/settings.ts";
import type { useAccessState } from "./lib/useAccess.ts";
import type { useLinkLanding, useSelectPane, useSelectTarget, useSelectedLayout, useSelectedMachine, useSelectedPane, useSelectionState } from "./lib/useSelection.ts";
import type { useLocalHealth } from "./lib/useLocalHealth.ts";
import type { useSidebarLayout } from "./lib/useSidebarLayout.ts";
import type { useSidebarPeek } from "./lib/sidebarPeek.ts";
import type { useCommandPalette } from "./lib/useCommandPalette.ts";
import type { useRenameRequest } from "./lib/useRenameRequest.ts";
import type { addPcExit } from "./components/MachineSidebar.tsx";
import type { PaneActions } from "./components/PaneCanvas.tsx";
import type { useFilePanels } from "./lib/useFilePanels.ts";
import type { HerdrIdentity } from "../../../packages/protocol/machines.ts";
import type { usePaneLens, usePaneViewPicks } from "./lib/usePaneLens.ts";
import type { alertsBell } from "./lib/alertsBell.ts";
import { SessionSummaryContext, type SessionSummary, type TabPosition } from "./lib/headerSessions.ts";
import type { AppActions } from "./lib/actions.ts";
import type { useHerdrPrefixKeys } from "./lib/herdrKeys.ts";
import type { useMediaQuery } from "./lib/useMediaQuery.ts";
import type { useTabSheet } from "./lib/useTabSheet.ts";
import type { MoreMenu } from "./lib/moreMenu.ts";

function HeaderNote({ note }: { note: string | null }) {
  const shown = useAnnouncedText(note);
  return (
    <div className={shown === null ? "visually-hidden" : "context"}>
      <span className={shown === null ? undefined : "pill header-note"} role="status" style={{ minWidth: 0 }}>
        <span className="header-note-text">{shown}</span>
      </span>
    </div>
  );
}

function ConnectingNote() {
  const t = useT();
  const shown = useAnnouncedText(t("Connecting…"));
  return <p className={shown === null ? "visually-hidden" : "tree-state"} role="status">{shown}</p>;
}

function ConnectionChip({ connected, word, title, quiet }: { connected: boolean; word: string; title: string | undefined; quiet: boolean }) {
  const shown = useAnnouncedText(word);
  return (
    <span className={`conn ${connected ? "conn-live" : "conn-reconnecting"}${quiet ? " conn-quiet" : ""}`} role="status" title={title}>
      <span className="conn-dot" aria-hidden="true" />
      <span className="conn-text">{shown}</span>
    </span>
  );
}

function SidebarBrand({ dark }: { dark: boolean }) {
  return (
    <div className="brand sidebar-brand">
      <img src={dark ? logoDark : logoLight} alt="Ovis" width="68" height="24" />
    </div>
  );
}

/** a phone's header over its open drawer: the PC and workspace the list is on, not the pane's agent and name */
function DrawerHeadTitle({ machine, workspace, connection, watching, pcSwitch }: { machine: string; workspace: string; connection: HeaderConnection; watching: boolean; pcSwitch: (name: string, className: string) => ReactNode }) {
  const t = useT();
  return (
    <div className={`context drawer-head-title${connection === null ? "" : " has-connection"}`} title={`${machine} › ${workspace}`}>
      <div className="context-title">{pcSwitch(machine, "context-title-text")}</div>
      <div className={`context-sub${connection === null ? "" : ` context-connection is-${connection}`}`}>
        {watching && <><span className="context-watch">{t("View only")}</span><span className="context-sep" aria-hidden="true">·</span></>}
        <span>{connection === null ? workspace : connectionWord(connection, t)}</span>
      </div>
    </div>
  );
}

function Brand() {
  return (
    <h1 className="brand">
      <img src="/icons/icon-192.png?v=mono1" alt="" width="22" height="22" className="brand-mark" />
      <span className="brand-name">
        Ovis
      </span>
    </h1>
  );
}

/** the page before the access state is known: the shell without the terminal, and so without a WebSocket */
export function AppStarting() {
  const t = useT();
  return (
    <div className="app">
      <header className="app-header">
        <Brand />
      </header>
      <div className="app-body">
        <aside className="sidebar">
          <ConnectingNote />
        </aside>
        <main className="terminal-host">
          <div className="terminal-placeholder">
            <div className="terminal-placeholder-inner">
              <span>{t("Connecting to Ovis…")}</span>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

export interface AppHeaderProps {
  settings: ReturnType<typeof useSettings>["settings"];
  resolvedTheme: ReturnType<typeof useSettings>["resolvedTheme"];
  auth: ReturnType<typeof useAccessState>["auth"];
  selectedMachineId: ReturnType<typeof useSelectedMachine>["selectedMachineId"];
  selectedMachine: ReturnType<typeof useSelectedMachine>["selectedMachine"];
  snapshot: ReturnType<typeof useSelectedMachine>["snapshot"];
  viewOnly: (machineId: string) => boolean;
  health: ReturnType<typeof useLocalHealth>["health"];
  localFreshness: ReturnType<typeof useLocalHealth>["localFreshness"];
  terminalPeek: ReturnType<typeof useSelectionState>["terminalPeek"];
  note: ReturnType<typeof useLinkLanding>["note"];
  drawerOpen: ReturnType<typeof useSidebarLayout>["drawerOpen"];
  setDrawerOpen: ReturnType<typeof useSidebarLayout>["setDrawerOpen"];
  toggleDrawerByButton: ReturnType<typeof useSidebarLayout>["toggleDrawerByButton"];
  secondTapOfOpening: ReturnType<typeof useSidebarLayout>["secondTapOfOpening"];
  wideScreen: ReturnType<typeof useSidebarLayout>["wideScreen"];
  sidebarCollapsed: ReturnType<typeof useSidebarLayout>["sidebarCollapsed"];
  setSidebarCollapsed: ReturnType<typeof useSidebarLayout>["setSidebarCollapsed"];
  peekToggleRef: ReturnType<typeof useSidebarPeek>["toggleRef"];
  peekToggleHandlers: ReturnType<typeof useSidebarPeek>["toggleHandlers"];
  openPalette: ReturnType<typeof useCommandPalette>["openPalette"];
  renameRequest: ReturnType<typeof useRenameRequest>["renameRequest"];
  clearRenameRequest: ReturnType<typeof useRenameRequest>["clearRenameRequest"];
  closeTabRequest: ReturnType<typeof useRenameRequest>["renameRequest"];
  clearCloseTabRequest: ReturnType<typeof useRenameRequest>["clearRenameRequest"];
  addPcTo: ReturnType<typeof addPcExit>;
  paneActionsRef: RefObject<PaneActions | null>;
  filesDocked: ReturnType<typeof useFilePanels>["filesDocked"];
  guideShown: boolean;
  drawerHead: boolean;
  picks: ReturnType<typeof useSelectTarget>["picks"];
  selectPane: ReturnType<typeof useSelectPane>["selectPane"];
  selectedPane: ReturnType<typeof useSelectedPane>["selectedPane"];
  selectedWorkspace: ReturnType<typeof useSelectedLayout>["selectedWorkspace"];
  targetHerdr: HerdrIdentity | undefined;
  shownHerdr: HerdrIdentity | undefined;
  selectedAgent: NonNullable<NonNullable<ReturnType<typeof useSelectedPane>["selectedPane"]>["agent"]> | null;
  terminalAttach: boolean;
  view: ReturnType<typeof usePaneLens>["view"];
  pressPane: ReturnType<typeof usePaneLens>["pressPane"];
  setView: ReturnType<typeof usePaneViewPicks>["setView"];
  alertsOffDot: ReturnType<typeof alertsBell>["alertsOffDot"];
  headerConnection: HeaderConnection;
  chipConnected: boolean;
  connWord: string;
  session: ReturnType<typeof useSessionStats>;
  sessionLines: ReturnType<typeof sessionMenuLines> | null;
  sessionShort: string[];
  position: (TabPosition & { words: string }) | null;
  actions: AppActions;
  herdrPrefixWaiting: ReturnType<typeof useHerdrPrefixKeys>;
  pcSwitch: (name: string, className: string) => ReactNode;
  shortcutTitle: (label: string, id: "palette" | "toggle-sidebar" | "toggle-view" | "settings") => string;
  isSheetWidth: ReturnType<typeof useMediaQuery>;
  tabsInHeader: ReturnType<typeof useTabSheet>["tabsInHeader"];
  tabSheet: ReturnType<typeof useTabSheet>["sheet"];
  toggleTabSheet: ReturnType<typeof useTabSheet>["toggle"];
  closeTabSheet: ReturnType<typeof useTabSheet>["close"];
  more: MoreMenu["more"];
  toggleMore: MoreMenu["toggleMore"];
  closeMore: MoreMenu["closeMore"];
  moreGroup: MoreMenu["group"];
  closeMoreGroup: MoreMenu["closeGroup"];
  groupItems: RowMenuItem[];
  moreItems: (summary: SessionSummary) => RowMenuItem[];
  chatShown: boolean;
  preloadFiles: () => void;
  phoneTabRow: boolean;
  workspaceTabCount: number;
  stripInHeader: boolean;
  statusBarShown: boolean;
  showWaiting: boolean;
  moreBase: string;
  moreCrumbGoal: string | null;
  filesBeside: boolean;
  toggleFiles: () => void;
  fapAvailable?: boolean;
  fapOpen?: boolean;
  onToggleFap?: () => void;
}

/** The app's header and its More menus: what it draws comes from App, which owns all of it. */
export function AppHeader({
  settings, resolvedTheme, auth, selectedMachineId, selectedMachine, snapshot, viewOnly, health, localFreshness, terminalPeek, note, drawerOpen, setDrawerOpen,
  toggleDrawerByButton, secondTapOfOpening, wideScreen, sidebarCollapsed, setSidebarCollapsed, peekToggleRef, peekToggleHandlers, openPalette, renameRequest,
  clearRenameRequest, closeTabRequest, clearCloseTabRequest, addPcTo, paneActionsRef, filesDocked, guideShown, drawerHead, picks, selectPane, selectedPane,
  selectedWorkspace, targetHerdr, shownHerdr, selectedAgent, terminalAttach, view, pressPane, setView, alertsOffDot, headerConnection, chipConnected,
  connWord, session, sessionLines, sessionShort, position, actions, herdrPrefixWaiting, pcSwitch, shortcutTitle, isSheetWidth, tabsInHeader, tabSheet,
  toggleTabSheet, closeTabSheet, more, toggleMore, closeMore, moreGroup, closeMoreGroup, groupItems, moreItems, chatShown, preloadFiles, phoneTabRow,
  workspaceTabCount, stripInHeader, statusBarShown, showWaiting, moreBase, moreCrumbGoal, filesBeside, toggleFiles,
  fapAvailable = false, fapOpen = false, onToggleFap
}: AppHeaderProps) {
  const t = useT();
  const moreButton = <SessionSummaryContext.Consumer>{({ waiting }) => {
    const waitingDot = showWaiting && waiting > 0;
    const moreLabel = waitingDot ? `${moreBase} · ${t("{count} waiting for you", { count: waiting })}` : moreBase;
    return (
    <span className="header-more">
      <button
        type="button"
        className="icon-button header-more-button"
        aria-label={moreLabel}
        title={moreLabel}
        aria-haspopup={isSheetWidth ? "dialog" : "menu"}
        aria-expanded={more !== null || groupItems.length > 0}
        onClick={(event) => toggleMore(event.currentTarget)}
      >
        <Ellipsis />
      </button>
      {waitingDot ? <span className="header-more-dot is-waiting" data-count={waiting} aria-hidden="true" /> : alertsOffDot && <span className="header-more-dot" aria-hidden="true" />}
    </span>
    );
  }}</SessionSummaryContext.Consumer>;
  return (
    <>
      <header className={`app-header is-zoned${chatShown ? " is-chat" : ""}${stripInHeader && !phoneTabRow ? " has-tab-row" : ""}${phoneTabRow && stripInHeader ? " has-phone-tabs" : ""}`}>
        <div className="header-side">
          {wideScreen && !sidebarCollapsed && <SidebarBrand dark={resolvedTheme === "dark"} />}
          <button
            type="button"
            id="drawer-toggle"
            className={`icon-button drawer-toggle${drawerHead ? " is-mark" : ""}`}
            aria-label={t(drawerOpen ? "Close workspace list" : "Open workspace list")}
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            aria-controls="workspace-drawer"
            onClick={(event) => {
              // the mark stands where the menu button was: the opening double tap's second half does not close it
              if (drawerHead && secondTapOfOpening(event.timeStamp)) return;
              toggleDrawerByButton(event.timeStamp);
            }}
          >
            {drawerHead ? <OvisMark width="22" height="22" /> : drawerOpen ? <X /> : <Menu />}
          </button>
          {wideScreen && !sidebarCollapsed && settings.sidebarRows !== "two" && <button type="button" className="icon-button new-workspace-button" disabled={viewOnly(selectedMachineId) || selectedMachine?.state !== "connected"} aria-label={t("New workspace")} title={viewOnly(selectedMachineId) ? `${t("New workspace")} · ${t("View only")}` : t("New workspace")} onClick={() => { actions.counted?.("new_workspace", "button"); actions.openNewSession(); }}>
            <Plus aria-hidden="true" />
          </button>}
          <button type="button" className="icon-button palette-button" aria-label={t("Command palette")} title={shortcutTitle(t("Command palette"), "palette")} onClick={() => openPalette()}>
            <Search />
          </button>
          <button
            type="button"
            className="icon-button header-desktop-only sidebar-toggle"
            aria-label={t(sidebarCollapsed ? "Show workspace list" : "Hide workspace list")}
            aria-pressed={!sidebarCollapsed}
            title={shortcutTitle(t("Toggle sidebar"), "toggle-sidebar")}
            onClick={() => { actions.counted?.("sidebar", "button"); setSidebarCollapsed((collapsed) => !collapsed); }}
            ref={peekToggleRef}
            {...peekToggleHandlers}
          >
            <PanelLeft />
          </button>
        </div>
        <HeaderNote note={herdrPrefixWaiting ? t("herdr prefix: press a key") : note} />
        {stripInHeader && snapshot !== null && selectedPane !== null && selectedWorkspace !== null ? (
          <div className={`header-tabs${phoneTabRow ? " is-phone" : ""}`}>
            <RenderBoundary resetKey={`${selectedMachineId}:${selectedPane.pane_id}`} fallback={(retry) => <RegionCrash message={t("This pane can't be shown.")} retry={retry} />}>
            <PanePressContext.Provider value={pressPane}>
              <TabStrip snapshot={snapshot} workspace={selectedWorkspace} selectedPane={selectedPane} onSelectPane={selectPane} picks={picks} splitDrag={!phoneTabRow} browserTabs={!phoneTabRow} phoneRow={phoneTabRow}
                sheet={phoneTabRow ? tabSheet : null} onSheetClose={closeTabSheet} closable={auth?.role !== "watch"}
                renameRequest={renameRequest?.machineId === selectedMachineId && renameRequest.paneId === selectedPane.pane_id ? renameRequest : null}
                onRenameHandled={clearRenameRequest}
                closeRequest={closeTabRequest?.machineId === selectedMachineId && closeTabRequest.paneId === selectedPane.pane_id ? closeTabRequest : null}
                onCloseHandled={clearCloseTabRequest}
                onNewTab={() => { actions.counted?.("new_tab", "button"); actions.openNewTab(); }}
                onNewTerminal={() => { actions.counted?.("new_tab", "button"); return actions.openTerminalTab(); }}
                onMoveToWorkspace={(tabId, workspaceId) => actions.moveTabToWorkspace({ machineId: selectedMachineId, tabId, workspaceId })}
                paneActions={(paneId) => {
                  const target = snapshot.panes.find((item) => item.pane_id === paneId);
                  if (!target || !paneActionsRef.current) return [];
                  return paneActionsRef.current(target).map((item) => ({ ...item, run: () => paneActionsRef.current?.(target).find((fresh) => fresh.id === item.id)?.run() }));
                }} />
            </PanePressContext.Provider>
            </RenderBoundary>
            {phoneTabRow && headerConnection !== null && <span className={`header-tabs-connection is-${headerConnection}`}>{connectionWord(headerConnection, t)}</span>}
            {phoneTabRow && viewOnly(selectedMachineId) && <span className="header-tabs-watch" title={t("View only")}><Eye aria-hidden="true" /><span className="visually-hidden">{t("View only")}</span></span>}
            {phoneTabRow && <button type="button" className="icon-button header-tabs-sheet" aria-label={t("Tabs of {workspace}", { workspace: selectedWorkspace.label })}
              title={t("Tabs of {workspace}", { workspace: selectedWorkspace.label })} aria-haspopup="dialog" aria-expanded={tabSheet !== null} onClick={(event) => toggleTabSheet(event.currentTarget)}>
              {workspaceTabCount > 1 && <span className="header-tabs-count" aria-hidden="true">{workspaceTabCount}</span>}
              <ChevronDown aria-hidden="true" />
            </button>}
          </div>
        ) : note !== null ? null : selectedPane ? (
          <SessionSummaryContext.Consumer>{({ title, crumb }) => crumb && (drawerHead ? (
          <DrawerHeadTitle machine={crumb.machine} workspace={crumb.workspace} connection={headerConnection} watching={viewOnly(selectedMachineId)} pcSwitch={pcSwitch} />
        ) : (
          <div className={`context${headerConnection === null ? "" : " has-connection"}${tabsInHeader && selectedWorkspace && !guideShown ? " has-tabs" : ""}`} title={crumb.tooltip}>
            <div className="context-title">
              {selectedAgent && <AgentMark agent={selectedAgent} size={18} />}
              <span className="context-title-text" role="group" aria-label={[selectedAgent ? agentName(selectedAgent) : null, crumb.fullContext].filter((part) => part !== null).join(" · ")}>{title}</span>
              {position && <span className="context-position" title={position.words}>
                <span aria-hidden="true">{position.index}/{position.count}</span>
                <span className="visually-hidden">{position.words}</span>
              </span>}
              {tabsInHeader && selectedWorkspace && !guideShown && <button type="button" className="context-tabs" aria-label={t("Tabs of {workspace}", { workspace: selectedWorkspace.label })}
                aria-haspopup="dialog" aria-expanded={tabSheet !== null} onClick={(event) => toggleTabSheet(event.currentTarget)}>
                <ChevronDown aria-hidden="true" />
              </button>}
            </div>
            <div className={`context-sub${headerConnection === null ? "" : ` context-connection is-${headerConnection}`}`}>
              {viewOnly(selectedMachineId) && !statusBarShown && <><span className="context-watch">{t("View only")}</span><span className="context-sep" aria-hidden="true">·</span></>}
              {headerConnection !== null ? <span>{connectionWord(headerConnection, t)}</span> : <>
                {(crumb.showMachine || addPcTo !== null) && <>{pcSwitch(crumb.machine, "machine-context-name")}<span className="context-sep" aria-hidden="true">›</span></>}
                <span>{crumb.workspace}</span>
                {crumb.folder !== null && (
                  <>
                    <span className="context-sep" aria-hidden="true">›</span>
                    <span>{crumb.folder}</span>
                  </>
                )}
              </>}
            </div>
            {headerConnection === null && session !== null && sessionLines !== null && (sessionShort.length > 0 || session.goal !== null) && (
              <div className="context-sub context-session" title={[sessionLines.totals, sessionLines.goal].filter((line) => line !== null).join("\n")}>
                {sessionShort.length > 0 && <span>{sessionShort.join(" · ")}</span>}
                {session.goal !== null && <span className="context-session-goal"><Target aria-hidden="true" />{goalStatusWord(session.goal.status)}</span>}
              </div>
            )}
          </div>
          ))}</SessionSummaryContext.Consumer>
        ) : (
          <><Brand /><span className="machine-context-name">{machineTitle(selectedMachine, selectedMachineId)}</span></>
        )}
        <div className="header-trailing">
        {selectedPane && isSheetWidth && (
          <LensToggle view={view} peek={terminalPeek !== null} terminalAttach={terminalAttach}
            title={(label) => shortcutTitle(label, "toggle-view")} onToggle={() => actions.toggleView("header")} />
        )}
        {selectedPane && !isSheetWidth && (
          <div className="view-switch" data-view={view} role="group" aria-label={`${t("Chat")} / ${t("Terminal")}`}>
            <button type="button" className="lens-option is-chat" aria-pressed={view === "chat"} aria-label={t("Chat")} title={shortcutTitle(t("Chat transcript"), "toggle-view")}
              onClick={() => { setView("chat", "header"); setDrawerOpen(false); }}>
              <MessageCircle aria-hidden="true" />
              <span className="lens-label">{t("Chat")}</span>
            </button>
            <button type="button" className="lens-option is-terminal" aria-pressed={view === "terminal"} aria-label={terminalAttach ? t("Terminal") : `${t("Terminal")} · ${t("soon")}`}
              title={!terminalAttach ? t("Live terminal: coming to Windows PCs once herdr can attach there") : shortcutTitle(t("Live terminal"), "toggle-view")}
              onClick={() => { setView("terminal", "header"); setDrawerOpen(false); }}>
              <SquareTerminal aria-hidden="true" />
              <span className="lens-label">{t("Terminal")}</span>
              {!terminalAttach && <span className="pill pill-soon">{t("soon")}</span>}
            </button>
            <span className="lens-thumb" aria-hidden="true" />
          </div>
        )}
        {fapAvailable && onToggleFap && (
          <button
            type="button"
            className="header-text-button"
            data-testid="fap-toggle-btn"
            aria-pressed={fapOpen}
            onClick={onToggleFap}
          >
            Agent Link
          </button>
        )}
        {selectedPane && wideScreen && (
          <button type="button" className="header-text-button header-files-button is-icon" aria-label={t("Browse files")} title={t("Files")} aria-pressed={filesDocked ? filesBeside : undefined} onPointerEnter={preloadFiles} onFocus={preloadFiles} onClick={toggleFiles}>
            <FolderOpen aria-hidden="true" />
          </button>
        )}
        <div className="header-meta">
          {!guideShown && <ConnectionChip
            connected={chipConnected}
            word={connWord}
            quiet={((headerConnection === "reconnecting" || headerConnection === "failed") && note === null && ((selectedPane !== null && !stripInHeader) || (phoneTabRow && stripInHeader))) || statusBarShown}
            title={[chipConnected ? null : connWord, shownHerdr ? (shownHerdr.runtime === "herdr-core" ? t("herdr-core {version} · protocol {protocol}", { version: shownHerdr.version, protocol: shownHerdr.protocol }) : t("herdr {version} · protocol {protocol}", { version: shownHerdr.version, protocol: shownHerdr.protocol })) : null].filter((part) => part !== null).join(" · ") || undefined}
          />}
          {selectedMachineId !== "local"
            // a PC out of the roster (one the window opens again as it shows, lib/useSelection.ts) says nothing of its herdr
            ? selectedMachine !== undefined && !targetHerdr && <span className="pill pill-offline">{t("herdr offline")}</span>
            : localFreshness === "unknown"
              ? <span className="pill pill-stale" title={health ? (health.herdr.runtime === "herdr-core" ? t("The last health check failed. Last seen: herdr-core {version} · protocol {protocol}", { version: health.herdr.version, protocol: health.herdr.protocol }) : t("The last health check failed. Last seen: herdr {version} · protocol {protocol}", { version: health.herdr.version, protocol: health.herdr.protocol })) : t("The health check failed")}>{t("Status unknown")}</span>
              : localFreshness === "unavailable" && (health?.herdr.runtime === "herdr-core"
                ? <span className="pill pill-offline" title={t("Open the Herdr app on this PC, or check HC_SESSION and HC_SOCKET.")}>{t("herdr-core unavailable")}</span>
                : <span className="pill pill-offline" title={t("Start herdr on this PC, or check HERDR_SOCKET.")}>{t("herdr unavailable")}</span>)}
          {moreButton}
        </div>
        </div>
      </header>
      {more && <SessionSummaryContext.Consumer>{(waiting) => (
        <RowMenu
          anchor={more.anchor}
          title={t("More")}
          header={waiting.crumb && ((!statusBarShown && waiting.crumb.path !== null) || moreCrumbGoal !== null) ? (
            <div className="header-more-crumb">
              {!statusBarShown && waiting.crumb.path !== null && <span className="header-more-path">{waiting.crumb.path}</span>}
              {moreCrumbGoal !== null && <span>{moreCrumbGoal}</span>}
            </div>
          ) : undefined}
          items={moreItems(waiting)}
          onClose={closeMore}
        />
      )}</SessionSummaryContext.Consumer>}
      {moreGroup && groupItems.length > 0 && <RowMenu anchor={moreGroup.anchor} title={t(moreGroup.kind === "find" ? "Find…" : "Pane and tab…")} items={groupItems} onClose={closeMoreGroup} />}
    </>
  );
}
