import type { ReactNode, RefObject } from "react";
import { ChevronDown, Ellipsis, Eye, FolderOpen, GitPullRequest, Menu, MessageCircle, MessagesSquare, PanelLeft, Plus, Search, SquareTerminal, Target, X } from "lucide-react";
import { cn } from "./components/ui/cn.ts";
import { AgentMark } from "./components/AgentMark.tsx";
import { agentName } from "./lib/runtimeMove.ts";
import { TabStrip } from "./components/TabStrip.tsx";
import { machineTitle } from "./lib/relay/otherPcs.ts";
import { RowMenu, type RowMenuItem } from "./components/RowMenu.tsx";
import { useAnnouncedText } from "./lib/useAnnouncedText.ts";
import { useT } from "./lib/i18n.ts";
import { connectionWord, type HeaderConnection } from "./lib/headerConnection.ts";
import { LensToggle } from "./components/LensToggle.tsx";
import { loadChatView } from "./components/chatViewLoader.ts";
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

export const LENS_OPTION_CLS =
  "lens-option relative z-[1] inline-flex items-center justify-center gap-[calc(var(--space-1)+var(--hairline))] min-w-0 px-[calc(var(--space-2-5)+var(--hairline))] py-0 bg-transparent border-0 rounded-sm text-text-dim text-xs cursor-pointer whitespace-nowrap [transition:color_var(--dur-fast)_var(--ease-out),background-color_var(--dur-fast)_var(--ease-out)] [&_svg]:flex-none [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] aria-pressed:text-text-strong aria-pressed:font-[var(--fw-selected)] aria-pressed:[&_svg]:text-text-strong [@media(hover:hover)]:[&:hover:not([aria-pressed='true'])]:text-text [&:active:not([aria-pressed='true'])]:text-text-strong [@media(min-width:769px)_and_(hover:hover)]:[&:hover:not([aria-pressed='true'])]:[background:color-mix(in_srgb,var(--text)_5%,transparent)] [@media(min-width:769px)]:[&:active:not([aria-pressed='true'])]:[background:color-mix(in_srgb,var(--text)_9%,transparent)] [@media(max-width:768px)]:[--lens-h:calc(var(--control-h)-var(--space-1))] [@media(max-width:768px)]:min-w-[var(--touch-target-header)] [@media(max-width:768px)]:h-[var(--touch-target-header)] [@media(max-width:768px)]:my-[calc((var(--lens-h)-var(--touch-target-header))/2)] [@media(max-width:768px)]:px-[var(--space-2)] [@media(max-width:768px)]:before:content-[''] [@media(max-width:768px)]:before:absolute [@media(max-width:768px)]:before:inset-0 [@media(max-width:768px)]:after:content-[''] [@media(max-width:768px)]:after:absolute [@media(max-width:768px)]:after:inset-x-0 [@media(max-width:768px)]:after:inset-y-[calc((var(--touch-target-header)-var(--lens-h))/2)] [@media(max-width:768px)]:after:[z-index:-1] [@media(max-width:768px)]:after:rounded-sm [@media(max-width:768px)]:after:pointer-events-none [@media(max-width:768px)]:after:[transition:background-color_var(--dur-fast)_var(--ease-out)] [@media(max-width:768px)_and_(hover:hover)]:[&:hover:not([aria-pressed='true'])]:after:[background:color-mix(in_srgb,var(--text)_5%,transparent)] [@media(max-width:768px)]:[&:active:not([aria-pressed='true'])]:after:[background:color-mix(in_srgb,var(--text)_9%,transparent)] [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:w-[var(--touch-target-header)] [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:h-[var(--touch-target-header)] [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:p-0";
const LENS_LABEL_CLS =
  "lens-label font-ui font-semibold [@media(max-width:768px)]:hidden [:root[data-fold-rail]_&]:hidden";

const PILL_SHAPE_CLS =
  "pill inline-flex items-center h-[var(--chip-h)] px-[var(--space-2)] border [border-width:var(--hairline)] rounded-pill text-meta [font-variant-numeric:var(--font-numeric)] whitespace-nowrap";
const PILL_CLS = `${PILL_SHAPE_CLS} border-border font-mono text-text-dim`;
const PILL_OFFLINE_CLS = `${PILL_SHAPE_CLS} pill-offline font-mono text-status-blocked border-status-blocked bg-danger-tint [@media(max-width:480px)]:hidden [:root[data-fold-rail]_&]:hidden`;
const BRAND_CLS =
  "brand inline-flex items-center gap-[var(--space-2)] flex-none m-0 text-lg font-bold tracking-[var(--tracking-tight)] leading-[var(--lh-tight)] text-text-strong whitespace-nowrap";
const CONTEXT_BASE_CLS =
  "context [--context-line:calc(var(--fs-lg)*var(--lh-base))] flex flex-row items-center justify-start gap-x-[var(--space-3)] gap-y-[var(--header-h)] flex-auto [.app-header.has-tab-row>&,.app-header.has-phone-tabs>&]:flex-[0_1_auto] min-w-0 mr-[var(--space-1)] overflow-hidden leading-[var(--lh-tight)]";
const CONTEXT_STACKED_CLS =
  "flex-nowrap [@media(max-width:768px)]:flex-col [@media(max-width:768px)]:items-start [@media(max-width:768px)]:justify-start [@media(max-width:768px)]:gap-y-0 [@media(max-width:768px)]:max-h-[var(--touch-target)] [@media(max-width:768px)]:my-[calc(-1*var(--tabs-pad,0px))] [@media(max-width:768px)]:pt-[var(--space-2-5)] [@media(max-width:768px)]:pb-0";
const CONTEXT_TITLE_CLS =
  "context-title flex items-center gap-[var(--space-2)] flex-[0_1_auto] min-w-0 max-w-full min-h-[var(--context-line)] text-md font-semibold text-text-strong tracking-[var(--tracking-tight)] [&_.agent-mark]:inline-flex [&_.agent-mark]:flex-none";
const CONTEXT_TITLE_STACKED_CLS =
  "[@media(max-width:768px)]:shrink-0 [@media(max-width:768px)]:min-h-0 [@media(max-width:768px)]:leading-none";
const CONTEXT_SUB_LAYOUT_CLS =
  "context-sub flex items-center gap-[var(--space-1)] flex-none text-xs whitespace-nowrap [&_.machine-context-name]:max-w-none [&_.machine-context-name]:overflow-visible";
const CONTEXT_SUB_CLS = `${CONTEXT_SUB_LAYOUT_CLS} text-text-dim`;
const CONTEXT_SUB_STACKED_CLS =
  "[@media(max-width:768px)]:shrink-0 [@media(max-width:768px)]:min-h-0 [@media(max-width:768px)]:mt-[var(--space-px-3)] [@media(max-width:768px)]:leading-none";
const HEADER_TEXT_BTN_CLS =
  "header-text-button inline-flex items-center gap-[var(--space-1)] flex-none h-[var(--bar-control-h)] bg-[var(--tool-pill-bg,transparent)] bg-clip-padding border [border-width:var(--hairline)] border-[var(--tool-pill-border,transparent)] rounded-pill [.app-header.has-tab-row_&]:shadow-[var(--tab-open-shadow)] text-text text-xs font-medium whitespace-nowrap cursor-pointer transition-[background-color,border-color,color,box-shadow] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none [&_svg]:flex-none [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] hover-fine:hover:bg-hover hover-fine:hover:text-text-strong focus-visible:bg-hover focus-visible:text-text-strong active:bg-hover active:text-text-strong aria-pressed:bg-hover aria-pressed:text-text-strong [@media(max-width:768px)]:justify-center [@media(max-width:768px)]:min-w-[var(--touch-target-header)] [@media(max-width:768px)]:h-[var(--touch-target-header)]";

function HeaderNote({ note }: { note: string | null }) {
  const shown = useAnnouncedText(note);
  return (
    <div className={shown === null ? "visually-hidden" : `${CONTEXT_BASE_CLS} flex-wrap max-h-[var(--context-line)] [:root[data-fold-cover][data-fold-rail]_&]:max-h-none`}>
      <span className={shown === null ? undefined : `${PILL_SHAPE_CLS} border-border font-ui text-text-dim header-note`} role="status" style={{ minWidth: 0 }}>
        <span className="header-note-text min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{shown}</span>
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
  const hidden = connected || quiet;
  return (
    <span className={cn("conn inline-flex items-center gap-[var(--space-2)] whitespace-nowrap rounded-pill", hidden ? "absolute w-[1px] h-[1px] -m-[1px] p-0 overflow-hidden [clip:rect(0,0,0,0)]" : "relative h-[var(--chip-h)] px-[var(--space-2)] bg-elevated [@media(max-width:480px)]:px-[var(--space-1)] [@media(max-width:480px)]:bg-transparent [:root[data-fold-rail]_&]:gap-0", connected ? "conn-live text-text-dim" : "conn-reconnecting text-status-reconnecting [@media(max-width:900px)]:[.app-header:not(.has-tab-row)_&]:gap-0", quiet && "conn-quiet")} role="status" title={title}>
      <span className={cn("conn-dot flex-none w-[var(--dot-size)] h-[var(--dot-size)] rounded-pill", connected ? "bg-status-done" : "bg-status-reconnecting", !connected && !quiet && "[animation:pulse_var(--dur-pulse)_var(--ease-pulse)_infinite] motion-reduce:animate-none")} aria-hidden="true" />
      <span className={cn("conn-text", !connected && "[@media(max-width:900px)]:[.app-header:not(.has-tab-row)_&]:absolute [@media(max-width:900px)]:[.app-header:not(.has-tab-row)_&]:w-[1px] [@media(max-width:900px)]:[.app-header:not(.has-tab-row)_&]:h-[1px] [@media(max-width:900px)]:[.app-header:not(.has-tab-row)_&]:overflow-hidden [@media(max-width:900px)]:[.app-header:not(.has-tab-row)_&]:[clip:rect(0,0,0,0)] [@media(max-width:900px)]:[.app-header:not(.has-tab-row)_&]:whitespace-nowrap")}>{shown}</span>
    </span>
  );
}

function SidebarBrand({ dark }: { dark: boolean }) {
  return (
    <div className={`${BRAND_CLS} sidebar-brand [@media(min-width:769px)]:[.app:not(.sidebar-collapsed)_&]:mr-auto`}>
      <img className="block w-auto h-[var(--space-5)]" src={dark ? logoDark : logoLight} alt="Ovis" width="68" height="24" />
    </div>
  );
}

/** a phone's header over its open drawer: the PC and workspace the list is on, not the pane's agent and name */
function DrawerHeadTitle({ machine, workspace, connection, watching, pcSwitch }: { machine: string; workspace: string; connection: HeaderConnection; watching: boolean; pcSwitch: (name: string, className: string) => ReactNode }) {
  const t = useT();
  const stacked = connection !== null || watching;
  return (
    <div className={`${CONTEXT_BASE_CLS} max-h-[var(--context-line)] drawer-head-title${connection === null ? "" : " has-connection"} ${stacked ? CONTEXT_STACKED_CLS : "flex-wrap"}`} title={`${machine} › ${workspace}`}>
      <div className={`${CONTEXT_TITLE_CLS}${stacked ? ` ${CONTEXT_TITLE_STACKED_CLS}` : ""}`}>{pcSwitch(machine, "context-title-text min-w-0 overflow-hidden text-ellipsis whitespace-nowrap")}</div>
      <div className={`${CONTEXT_SUB_LAYOUT_CLS} ${connection === null ? "text-text-dim" : `context-connection shrink min-w-0 max-w-full [&>span]:min-w-0 [&>span]:overflow-hidden [&>span]:text-ellipsis [&>span]:whitespace-nowrap is-${connection} ${connection === "connected" ? "text-status-done" : "text-text-dim"}`}${stacked ? ` ${CONTEXT_SUB_STACKED_CLS}` : ""}`}>
        {watching && <><span className="context-watch text-text-strong font-medium">{t("View only")}</span><span className="context-sep" aria-hidden="true">·</span></>}
        <span>{connection === null ? workspace : connectionWord(connection, t)}</span>
      </div>
    </div>
  );
}

function Brand() {
  return (
    <h1 className={BRAND_CLS}>
      <img src="/icons/icon-192.png?v=sheep2" alt="" width="22" height="22" className="brand-mark block w-[var(--mark-size)] h-[var(--mark-size)] rounded-sm" />
      <span className="brand-name [@media(max-width:480px)]:hidden">
        Ovis
      </span>
    </h1>
  );
}

/** the page before the access state is known: the shell without the terminal, and so without a WebSocket */
export function AppStarting() {
  const t = useT();
  return (
    <div className="app [--sidebar-shown-w:min(var(--sidebar-user-w,var(--sidebar-w)),50vw)] [--file-panel-shown-w:min(max(320px,min(var(--file-panel-user-w,min(42vw,560px)),60vw)),calc(100vw-var(--sidebar-shown-w)-320px))] flex flex-col h-[var(--app-height,100dvh)]">
      <header className="app-header">
        <Brand />
      </header>
      <div className="app-body flex flex-auto min-h-0">
        <aside className="sidebar relative flex flex-col w-[var(--sidebar-shown-w)] flex-[0_0_var(--sidebar-shown-w)] min-h-0 bg-nav border-r [border-right-width:var(--hairline)] border-[var(--divider)] pl-[env(safe-area-inset-left,0px)] [@media(max-width:768px)]:fixed [@media(max-width:768px)]:top-[calc(var(--header-h)+env(safe-area-inset-top,0px))] [@media(max-width:768px)]:bottom-0 [@media(max-width:768px)]:left-0 [@media(max-width:768px)]:z-[var(--z-drawer)] [@media(max-width:768px)]:w-[min(80vw,calc(var(--sidebar-w)-var(--space-5)))] [@media(max-width:768px)]:-translate-x-full [@media(max-width:768px)]:invisible">
          <ConnectingNote />
        </aside>
        <main className="terminal-host relative flex-auto min-w-0 min-h-0 overflow-hidden bg-[var(--term-bg)] pt-0 pr-[env(safe-area-inset-right,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)]">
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
  onOpenPullRequests?: (() => void) | undefined;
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
  fapAvailable = false, fapOpen = false, onToggleFap, onOpenPullRequests
}: AppHeaderProps) {
  const t = useT();
  const moreButton = <SessionSummaryContext.Consumer>{({ waiting }) => {
    const waitingDot = showWaiting && waiting > 0;
    const moreLabel = waitingDot ? `${moreBase} · ${t("{count} waiting for you", { count: waiting })}` : moreBase;
    return (
    <span className="header-more relative inline-flex">
      <button
        type="button"
        className={`icon-button header-more-button${stripInHeader && !phoneTabRow ? " w-[var(--bar-control-h)] h-[var(--bar-control-h)] bg-[var(--tool-pill-bg)] border-[var(--tool-pill-border)] shadow-[var(--tab-open-shadow)] rounded-pill" : ""}`}
        aria-label={moreLabel}
        title={moreLabel}
        aria-haspopup={isSheetWidth ? "dialog" : "menu"}
        aria-expanded={more !== null || groupItems.length > 0}
        onClick={(event) => toggleMore(event.currentTarget)}
      >
        <Ellipsis />
      </button>
      {waitingDot ? <span className="header-more-dot is-waiting absolute top-[var(--space-1)] right-[var(--space-1)] w-[var(--dot-size)] h-[var(--dot-size)] rounded-pill bg-status-blocked pointer-events-none after:content-[attr(data-count)] after:absolute after:top-1/2 after:right-0 after:-translate-y-1/2 after:box-border after:min-w-[calc(1em*var(--lh-tight))] after:px-[var(--space-half)] after:rounded-pill after:bg-status-blocked after:text-status-ink after:text-meta after:font-semibold after:leading-[var(--lh-tight)] after:text-center after:[font-variant-numeric:var(--font-numeric)]" data-count={waiting} aria-hidden="true" /> : alertsOffDot && <span className="header-more-dot absolute top-[var(--space-1)] right-[var(--space-1)] w-[var(--dot-size)] h-[var(--dot-size)] rounded-pill bg-accent pointer-events-none" aria-hidden="true" />}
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
            className={cn("icon-button drawer-toggle hidden [@media(max-width:768px)]:inline-flex", drawerHead && "is-mark")}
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
          <button type="button" className="icon-button palette-button [@media(max-width:480px)]:hidden [:root[data-fold-cover][data-fold-rail]_&]:inline-flex" aria-label={t("Command palette")} title={shortcutTitle(t("Command palette"), "palette")} onClick={() => openPalette()}>
            <Search />
          </button>
          <button
            type="button"
            className="icon-button header-desktop-only sidebar-toggle [@media(max-width:768px)]:hidden"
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
          <div className={`header-tabs flex flex-auto self-stretch min-w-0 ${phoneTabRow ? "is-phone items-center gap-0 pr-0" : "items-stretch pr-[var(--space-4)]"}`}>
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
            {phoneTabRow && headerConnection !== null && <span className={`header-tabs-connection is-${headerConnection} flex-[0_1_auto] min-w-0 mx-[var(--space-1)] overflow-hidden text-xs text-ellipsis whitespace-nowrap ${headerConnection === "connected" ? "text-status-done" : "text-text-dim"}`}>{connectionWord(headerConnection, t)}</span>}
            {phoneTabRow && viewOnly(selectedMachineId) && <span className="header-tabs-watch inline-flex items-center flex-none text-text-dim [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]" title={t("View only")}><Eye aria-hidden="true" /><span className="visually-hidden">{t("View only")}</span></span>}
            {phoneTabRow && <button type="button" className="icon-button header-tabs-sheet flex-none gap-[var(--space-half)] w-auto min-w-[var(--touch-target)] h-[var(--touch-target)] px-[var(--space-1-5)] [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)]" aria-label={t("Tabs of {workspace}", { workspace: selectedWorkspace.label })}
              title={t("Tabs of {workspace}", { workspace: selectedWorkspace.label })} aria-haspopup="dialog" aria-expanded={tabSheet !== null} onClick={(event) => toggleTabSheet(event.currentTarget)}>
              {workspaceTabCount > 1 && <span className="header-tabs-count text-text-dim text-xs font-medium tabular-nums" aria-hidden="true">{workspaceTabCount}</span>}
              <ChevronDown aria-hidden="true" />
            </button>}
          </div>
        ) : note !== null ? null : selectedPane ? (
          <SessionSummaryContext.Consumer>{({ title, crumb }) => {
            if (!crumb) return null;
            if (drawerHead) return <DrawerHeadTitle machine={crumb.machine} workspace={crumb.workspace} connection={headerConnection} watching={viewOnly(selectedMachineId)} pcSwitch={pcSwitch} />;
            const showWatch = viewOnly(selectedMachineId) && !statusBarShown;
            const stacked = headerConnection !== null || showWatch;
            const hasTabs = tabsInHeader && selectedWorkspace !== null && !guideShown;
            return (
          <div className={`${CONTEXT_BASE_CLS}${headerConnection === null ? "" : " has-connection"} ${hasTabs ? "has-tabs [--tabs-pad:max(0px,calc((var(--touch-target)-var(--context-line))/2))] relative [:root[data-fold-rail=top]_&]:absolute [:root[data-fold-cover][data-fold-rail]_&]:absolute max-h-[calc(var(--context-line)+2*var(--tabs-pad))] my-[calc(-1*var(--tabs-pad))] py-[var(--tabs-pad)]" : "max-h-[var(--context-line)]"} ${stacked ? CONTEXT_STACKED_CLS : "flex-wrap"}`} title={crumb.tooltip}>
            <div className={`${CONTEXT_TITLE_CLS}${stacked ? ` ${CONTEXT_TITLE_STACKED_CLS}` : ""}`}>
              {selectedAgent && <AgentMark agent={selectedAgent} size={18} />}
              <span className="context-title-text min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" role="group" aria-label={[selectedAgent ? agentName(selectedAgent) : null, crumb.fullContext].filter((part) => part !== null).join(" · ")}>{title}</span>
              {position && <span className="context-position flex-none text-xs font-medium tabular-nums text-text-dim [@media(max-width:419px)]:hidden" title={position.words}>
                <span aria-hidden="true">{position.index}/{position.count}</span>
                <span className="visually-hidden">{position.words}</span>
              </span>}
              {hasTabs && <button type="button" className="context-tabs [--tabs-btn-size:var(--pointer-target)] [@media(pointer:coarse),(max-width:768px)]:[--tabs-btn-size:var(--touch-target)] inline-flex items-center justify-end flex-none w-[var(--tabs-btn-size)] h-[var(--tabs-btn-size)] my-[calc((var(--icon-size-md)-var(--tabs-btn-size))/2)] ml-[calc(-1*var(--space-1)+var(--icon-size-md)-var(--tabs-btn-size))] mr-0 p-0 bg-transparent border-0 text-text-dim cursor-pointer [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] after:content-[''] after:absolute after:inset-0 after:rounded-sm focus-visible:outline-none focus-visible:after:[outline:var(--ring)] focus-visible:after:outline-offset-[calc(-1*var(--ring-offset))] aria-expanded:text-text-strong" aria-label={t("Tabs of {workspace}", { workspace: selectedWorkspace.label })}
                aria-haspopup="dialog" aria-expanded={tabSheet !== null} onClick={(event) => toggleTabSheet(event.currentTarget)}>
                <ChevronDown aria-hidden="true" />
              </button>}
            </div>
            <div className={`${CONTEXT_SUB_LAYOUT_CLS} ${headerConnection === null ? "text-text-dim" : `context-connection shrink min-w-0 max-w-full [&>span]:min-w-0 [&>span]:overflow-hidden [&>span]:text-ellipsis [&>span]:whitespace-nowrap is-${headerConnection} ${headerConnection === "connected" ? "text-status-done" : "text-text-dim"}`}${stacked ? ` ${CONTEXT_SUB_STACKED_CLS}` : ""}`}>
              {showWatch && <><span className="context-watch text-text-strong font-medium">{t("View only")}</span><span className="context-sep" aria-hidden="true">·</span></>}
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
              <div className={`${CONTEXT_SUB_CLS} context-session gap-[var(--space-2)] [font-variant-numeric:var(--font-numeric)] [@media(max-width:768px)]:hidden`} title={[sessionLines.totals, sessionLines.goal].filter((line) => line !== null).join("\n")}>
                {sessionShort.length > 0 && <span>{sessionShort.join(" · ")}</span>}
                {session.goal !== null && <span className="context-session-goal inline-flex items-center gap-[var(--space-1)] [&_svg]:w-[1em] [&_svg]:h-[1em]"><Target aria-hidden="true" />{goalStatusWord(session.goal.status)}</span>}
              </div>
            )}
          </div>
            );
          }}</SessionSummaryContext.Consumer>
        ) : (
          <><Brand /><span className="machine-context-name">{machineTitle(selectedMachine, selectedMachineId)}</span></>
        )}
        <div className="header-trailing">
        {selectedPane && isSheetWidth && (
          <LensToggle view={view} peek={terminalPeek !== null} terminalAttach={terminalAttach}
            title={(label) => shortcutTitle(label, "toggle-view")} onToggle={() => actions.toggleView("header")} />
        )}
        {selectedPane && !isSheetWidth && (
          <div className="view-switch group/vs relative inline-grid grid-cols-2 gap-x-[var(--space-half)] flex-none h-[var(--bar-control-h)] p-[var(--space-half)] bg-[var(--switch-track-bg)] rounded-md shadow-[var(--shadow-inset),inset_0_0_0_var(--hairline)_var(--divider)] [@media(max-width:768px)]:h-[var(--control-h)] [@media(max-width:768px)]:shadow-[inset_0_0_0_var(--hairline)_var(--divider)] [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:grid-cols-[auto] [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:grid-rows-2 [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:gap-y-[var(--space-half)] [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:h-auto [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:w-[calc(var(--touch-target-header)+2*var(--space-half))]" data-view={view} role="group" aria-label={`${t("Chat")} / ${t("Terminal")}`}>
            <button type="button" className={`${LENS_OPTION_CLS} is-chat`} aria-pressed={view === "chat"} aria-label={t("Chat")} title={shortcutTitle(t("Chat transcript"), "toggle-view")}
              onPointerEnter={loadChatView} onFocus={loadChatView}
              onClick={() => { setView("chat", "header"); setDrawerOpen(false); }}>
              <MessageCircle aria-hidden="true" />
              <span className={LENS_LABEL_CLS}>{t("Chat")}</span>
            </button>
            <button type="button" className={`${LENS_OPTION_CLS} is-terminal`} aria-pressed={view === "terminal"} aria-label={terminalAttach ? t("Terminal") : `${t("Terminal")} · ${t("soon")}`}
              title={!terminalAttach ? t("Live terminal: coming to Windows PCs once herdr can attach there") : shortcutTitle(t("Live terminal"), "toggle-view")}
              onClick={() => { setView("terminal", "header"); setDrawerOpen(false); }}>
              <SquareTerminal aria-hidden="true" />
              <span className={LENS_LABEL_CLS}>{t("Terminal")}</span>
              {!terminalAttach && <span className="pill pill-soon inline-flex items-center h-auto px-[var(--space-1)] ml-[var(--space-1)] border [border-width:var(--hairline)] border-accent rounded-pill bg-accent-tint font-mono text-meta [font-variant-numeric:var(--font-numeric)] text-accent uppercase whitespace-nowrap [:root[data-fold-rail]_&]:hidden">{t("soon")}</span>}
            </button>
            <span className={cn("lens-thumb absolute top-[var(--space-half)] bottom-[var(--space-half)] left-[var(--space-half)] w-[calc(50%-var(--space-px-3))] bg-[var(--tab-open-bg)] rounded-sm shadow-thumb [transition:transform_var(--dur-base)_var(--ease-spring)] motion-reduce:transition-none [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:right-[var(--space-half)] [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:w-auto [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:h-[calc(50%-var(--space-px-3))] [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:bottom-auto", view === "terminal" && "[transform:translateX(calc(100%+var(--space-half)))] [:root[data-fold-rail=right]_&,:root[data-fold-rail=left]_&]:[transform:translateY(calc(100%+var(--space-half)))]")} aria-hidden="true" />
          </div>
        )}
        {fapAvailable && onToggleFap && (
          <button
            type="button"
            className={`${HEADER_TEXT_BTN_CLS} is-icon w-[var(--bar-control-h)] p-0 justify-center aria-pressed:bg-accent-tint aria-pressed:text-accent`}
            title={t("Background threads")}
            aria-label={t("Background threads")}
            data-testid="fap-toggle-btn"
            aria-pressed={fapOpen}
            onClick={onToggleFap}
          >
            <MessagesSquare aria-hidden="true" />
          </button>
        )}
        {onOpenPullRequests && wideScreen && (
          <button type="button" className={`${HEADER_TEXT_BTN_CLS} is-icon w-[var(--bar-control-h)] p-0 justify-center`} aria-label={t("Pull requests")} title={t("Pull requests")} onClick={onOpenPullRequests}>
            <GitPullRequest aria-hidden="true" />
          </button>
        )}
        {selectedPane && wideScreen && (
          <button type="button" className={`${HEADER_TEXT_BTN_CLS} header-files-button is-icon w-[var(--bar-control-h)] p-0 justify-center`} aria-label={t("Browse files")} title={t("Files")} aria-pressed={filesDocked ? filesBeside : undefined} onPointerEnter={preloadFiles} onFocus={preloadFiles} onClick={toggleFiles}>
            <FolderOpen aria-hidden="true" />
          </button>
        )}
        <div className="header-meta inline-flex items-center gap-[var(--space-2)] flex-none ml-auto text-xs [:root[data-fold-rail]_&]:ml-0 [:root[data-fold-rail=left]_&]:flex-col [:root[data-fold-rail=right]_&]:flex-col">
          {!guideShown && <ConnectionChip
            connected={chipConnected}
            word={connWord}
            quiet={((headerConnection === "reconnecting" || headerConnection === "failed") && note === null && ((selectedPane !== null && !stripInHeader) || (phoneTabRow && stripInHeader))) || statusBarShown}
            title={[chipConnected ? null : connWord, shownHerdr ? (shownHerdr.runtime === "herdr-core" ? t("herdr-core {version} · protocol {protocol}", { version: shownHerdr.version, protocol: shownHerdr.protocol }) : t("herdr {version} · protocol {protocol}", { version: shownHerdr.version, protocol: shownHerdr.protocol })) : null].filter((part) => part !== null).join(" · ") || undefined}
          />}
          {selectedMachineId !== "local"
            // a PC out of the roster (one the window opens again as it shows, lib/useSelection.ts) says nothing of its herdr
            ? selectedMachine !== undefined && !targetHerdr && <span className={PILL_OFFLINE_CLS}>{t("herdr offline")}</span>
            : localFreshness === "unknown"
              ? <span className={`${PILL_CLS} pill-stale [@media(max-width:480px)]:hidden [:root[data-fold-rail]_&]:hidden`} title={health ? (health.herdr.runtime === "herdr-core" ? t("The last health check failed. Last seen: herdr-core {version} · protocol {protocol}", { version: health.herdr.version, protocol: health.herdr.protocol }) : t("The last health check failed. Last seen: herdr {version} · protocol {protocol}", { version: health.herdr.version, protocol: health.herdr.protocol })) : t("The health check failed")}>{t("Status unknown")}</span>
              : localFreshness === "unavailable" && (health?.herdr.runtime === "herdr-core"
                ? <span className={PILL_OFFLINE_CLS} title={t("Open the Herdr app on this PC, or check HC_SESSION and HC_SOCKET.")}>{t("herdr-core unavailable")}</span>
                : <span className={PILL_OFFLINE_CLS} title={t("Start herdr on this PC, or check HERDR_SOCKET.")}>{t("herdr unavailable")}</span>)}
          {moreButton}
        </div>
        </div>
      </header>
      {more && <SessionSummaryContext.Consumer>{(waiting) => (
        <RowMenu
          anchor={more.anchor}
          title={t("More")}
          header={waiting.crumb && ((!statusBarShown && waiting.crumb.path !== null) || moreCrumbGoal !== null) ? (
            <div className="header-more-crumb flex flex-col max-h-[calc(6em*var(--lh-base))] overflow-y-auto overscroll-contain text-text-dim text-xs leading-[var(--lh-base)] [overflow-wrap:anywhere]">
              {!statusBarShown && waiting.crumb.path !== null && <span className="header-more-path text-text font-mono whitespace-pre-wrap select-text">{waiting.crumb.path}</span>}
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
