import { hasOngoingWork, hasStatusMark } from "../../../../packages/protocol/agent-status.ts";
/** The + opens a shell tab at once, as herdr's own new tab does. */
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ArrowLeft, ArrowRight, ArrowRightToLine, Bot, ChevronDown, CopyX, Ellipsis, Folder, FolderInput, Pencil, Pin, PinOff, Plus, Terminal, X } from "lucide-react";

import { flushSync } from "react-dom";
import "./TabStrip.css";

import type { HerdrPane, HerdrTab, PaneInfo, SessionSnapshot, TabMoved, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { MAX_LABEL_CHARS } from "../../../../packages/protocol/labels.ts";
import { ApiError, routeMissing } from "@ovis/sdk/host";
import { useFacesArrived } from "../lib/fontFaces.ts";
import { focusWorkspaceListToggle } from "../lib/focus.ts";
import { useT } from "../lib/i18n.ts";
import type { RenameRequest } from "../lib/useRenameRequest.ts";
import { autoTabLabel, customTabLabel, tabLabel } from "../lib/tabName.ts";
import { shownTabLabels, subscribeTabLabels } from "../lib/tabLabels.ts";
import { STRIP_AT_REST, stripPlaced, stripScrolled, stripSelected, type StripScroll } from "../lib/tabStripScroll.ts";
import { TAB_MIN_WIDTH, tabsInRow } from "../lib/tabOverflow.ts";
import { offeredTabs, stillOffered, tabsToBulkClose, type TabCloseScope, type TabOffer } from "../lib/tabBulkClose.ts";
import { herdrTabBoundary } from "../lib/tabOrder.ts";
import { pinnedFirst, pinnedTabIds, tabPinKey, toggleTabPin, withoutTabPins } from "../lib/tabPins.ts";
import { PANE_TABPANEL_ID, paneTabPanelLabel } from "../lib/paneRegion.ts";
import { CRAMPED_QUERY, paneInput, SOLO_PANE_QUERY, tabRowHidden, withoutTabTwins } from "../lib/paneCanvas.ts";
import { rosterPanes } from "../lib/dagPane.ts";
import { moveDestinations } from "../lib/layoutTargets.ts";
import { useAppLayout, useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { PanePressContext } from "../lib/paneSubmitContext.ts";
import { usePaneLocked } from "../lib/paneLocks.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { useTabReorder } from "../lib/useTabReorder.ts";
import { knownStatus, paneStatus, rollupStatus, STATUS_WORD, type KnownStatus } from "../lib/status.ts";
import { StatusMark } from "./StatusMark.tsx";
import { useSidebarStatus } from "../lib/sidebarActivity.tsx";
import { RosterPanes, useRosterSnapshot, useRosterStore } from "../lib/rosterStore.ts";
import { shallowEqual, useSettingsSelector, useSettingsStore } from "../lib/settingsSelectors.ts";
import { AgentMark } from "./AgentMark.tsx";
import { collieTabs } from "../lib/collie.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { displayPaneTitle } from "./SidebarParts.tsx";
import { RowMenu, type RowMenuItem } from "./RowMenu.tsx";
import { paneDrag } from "../lib/paneDrag.ts";
import { lastViewedPane, rememberViewedPane } from "../lib/lastViewedPane.ts";
import { paneAfterClose } from "../lib/paneAfterClose.ts";
import { optimisticRoster, useOptimisticSnapshot } from "../lib/optimisticRoster.ts";
import { prefetchAgentKinds } from "../lib/dialogCache.ts";
import { cancelHoverPrefetch, immediatePanePrefetch, scheduleHoverPrefetch, warmPaneSwitch } from "../lib/hoverPrefetch.ts";
import { wheelSideways } from "../lib/wheelSideways.ts";
import { cn } from "./ui/cn.ts";

const DOT_STATUS_COLOR: Partial<Record<KnownStatus, string>> = {
  working: "text-status-working",
  waiting: "text-status-working",
  blocked: "text-status-blocked",
  failed: "text-status-blocked",
  done: "text-status-done",
};

const DROP_BEFORE_CLS =
  "is-drop-before before:content-[''] before:absolute before:top-[var(--space-1)] before:bottom-[var(--space-1)] before:left-0 before:w-[var(--space-half)] before:bg-accent before:pointer-events-none";
const DROP_AFTER_CLS =
  "is-drop-after after:content-[''] after:absolute after:top-[var(--space-1)] after:bottom-[var(--space-1)] after:right-0 after:w-[var(--space-half)] after:bg-accent after:pointer-events-none";
const TAB_MENU_TARGET_CLS =
  "tab-strip-menu-target block overflow-hidden text-text text-meta font-medium text-ellipsis whitespace-nowrap [.row-sheet-head_&]:text-text-strong [.row-sheet-head_&]:text-md [.row-sheet-head_&]:font-semibold";
const TOUCH_TARGET_CLS =
  "[@media(pointer:coarse),(max-width:768px)]:w-[var(--touch-target)] [@media(pointer:coarse),(max-width:768px)]:h-[var(--touch-target)] [@media(pointer:coarse),(max-width:768px)]:min-w-[var(--touch-target)] [@media(pointer:coarse),(max-width:768px)]:min-h-[var(--touch-target)]";

let focusHandoff: { workspaceId: string; wide: boolean; at: number } | null = null;
const renameDraftStore = new Map<string, string>();
let renameHandoff: { owner: string; tabId: string; value: string; layout: string; at: number } | null = null;
const stripsShowing = new Map<string, number>();
const stripLayout = (): string => typeof window === "undefined" || !window.matchMedia ? "" : `${window.matchMedia(HEADER_TABS_QUERY).matches}|${window.matchMedia(SHEET_QUERY).matches}`;
const FOCUS_HANDOFF_MS = 500;
const HEADER_TABS_QUERY = "(min-width: 769px)";
const EMPTY_WORKSPACE_TARGETS: ReadonlySet<string> = new Set();
/** the open tab's own actions a phone's tab list offers under its tabs: the list is where a phone manages its tabs */
const SHEET_TAB_ACTIONS: ReadonlySet<string> = new Set(["move-left", "move-right", "pin-tab", "unpin-tab", "close-others", "close-right"]);

/** the tabs each bulk close of a tab was offered over, as they stood when its menu opened (lib/tabBulkClose.ts) */
type TabOffers = Readonly<Record<TabCloseScope, TabOffer>>;
interface TabMenu { anchor: HTMLElement; tab: HerdrTab; point?: { x: number; y: number } | undefined; previousFocus: HTMLElement | null; touch: boolean; workspaces?: true; typing?: true; offers: TabOffers }

const said = (reason: unknown): string => reason instanceof ApiError ? reason.detail : reason instanceof Error ? reason.message : String(reason);

export interface TabStripProps {
  snapshot: SessionSnapshot;
  workspace: WorkspaceInfo;
  selectedPane: PaneInfo;
  onSelectPane: (paneId: string, focusInput?: boolean) => void;
  /**
   * The user's picks of a pane so far, from anywhere on the page (App's `picks`), for the strip of the page's own
   * selection: a split view's other halves pick without it. A close answered after one opens nothing: herdr can publish
   * the tab's removal first, the page then takes this strip off and mounts another, and this strip's last open tab, the
   * closed one, no longer says what is open.
   */
  picks?: RefObject<number> | undefined;
  onNewTab: () => void;
  onNewTerminal: () => Promise<void>;
  onMoveToWorkspace?: (tabId: string, workspaceId: string) => Promise<void>;
  paneActions?: ((paneId: string) => RowMenuItem[]) | undefined;
  panelId?: string;
  splitDrag?: boolean;
  renameRequest?: RenameRequest | null;
  onRenameHandled?: () => void;
  closeRequest?: RenameRequest | null;
  onCloseHandled?: () => void;
  end?: ReactNode;
  inHeader?: boolean;
  sheet?: HTMLElement | null;
  onSheetClose?: () => void;
  /** the header's row (App, from 769px): browser tabs, each with its icon (a shell's glyph when no agent) and,
   *  unless `closable` is false (a watching device), a close */
  browserTabs?: boolean;
  closable?: boolean;
  phoneRow?: boolean;
}

export const LONG_PRESS_MS = 450;
export const LONG_PRESS_SLOP = 8;
/** the click a lifted long press still sends is the press's, not a pick; a later one (a key, a mouse) is a pick again */
export const LONG_PRESS_CLICK_MS = 600;

export function TabStrip({ snapshot, workspace, selectedPane, onSelectPane, picks, onNewTab, onNewTerminal, onMoveToWorkspace, paneActions, panelId = PANE_TABPANEL_ID, splitDrag = false, renameRequest = null, onRenameHandled, closeRequest = null, onCloseHandled, end, inHeader = false, sheet = null, onSheetClose, browserTabs = false, closable = true, phoneRow = false }: TabStripProps) {
  const t = useT();
  const { update: updateSettings } = useSettingsStore();
  const settings = useSettingsSelector(
    (s) => ({
      phoneTabs: s.phoneTabs,
      pinnedTabs: s.pinnedTabs,
      collie: s.collie,
      autoTabNames: s.autoTabNames,
      statusIndicators: s.statusIndicators,
    }),
    shallowEqual,
  );
  const machineId = useMachineId();
  const roster = useRosterStore();
  const sidebarStatus = useSidebarStatus();
  // a tab holding a locked pinned agent (lib/paneLocks.ts) is closed from no button, key or click here
  const paneLocked = usePaneLocked(machineId);
  const pressPane = useContext(PanePressContext);
  const { closeTab, fetchAgentKinds, renameTab, moveTab } = useMachineApi();
  snapshot = useOptimisticSnapshot(machineId, snapshot);
  // the Herdr app's window owns this PC's tabs (lib/machineContext.tsx): no rename, no move, no other workspace
  // what the PC's herdr answers for its tabs (lib/machineContext.tsx): herdr-core never reorders them
  const { rename: renameOffered, move: moveOffered, arrange } = useAppLayout();
  const touchMenu = useMediaQuery("(pointer: coarse), (max-width: 768px)");
  const hoverMenu = useMediaQuery("(hover: hover) and (pointer: fine) and (min-width: 769px)");
  const menuButton = touchMenu || hoverMenu;
  const popup = useMediaQuery(SHEET_QUERY) ? "dialog" : "menu";
  const soloPanes = useMediaQuery(SOLO_PANE_QUERY);
  const cramped = useMediaQuery(CRAMPED_QUERY);
  const strip = useRef<HTMLDivElement>(null);
  const stripId = useId();
  const [picker, setPicker] = useState<TabMenu | null>(null);
  // whether the press on the row came while a pane's field held the typing (a phone's keyboard up): read before the press moves the focus
  const typingAtPress = useRef(false);
  // the sample is the press's own: taken once by the menu that press opens, and never by a keyboard's activation
  const takeTyping = (fromPointer: boolean): { typing?: true } => {
    const typing = typingAtPress.current && fromPointer;
    typingAtPress.current = false;
    return typing ? { typing: true } : {};
  };
  const [editing, setEditing] = useState<{ tabId: string; value: string } | null>(null);
  const [sent, setSent] = useState<{ tabId: string; label: string } | null>(null);
  const [confirm, setConfirm] = useState<{ tab: HerdrTab; title: string; body: string } | null>(null);
  // one question for a bulk close: `offer` is the tabs its menu was opened over, so a yes closes none but those
  const [bulk, setBulk] = useState<{ tabId: string; scope: TabCloseScope; offer: TabOffer } | null>(null);
  // the phone's tab list is the open tab's menu too: its offers, from when the list opened for that tab
  const [listOffers, setListOffers] = useState<{ tabId: string; offers: TabOffers } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [room, setRoom] = useState<{ width: number; add: number; open: number; gap: number } | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const refocus = useRef<string | null>(null);
  const closing = useRef(new Set<string>());
  const closed = useRef<{ tabId: string; beside: string } | null>(null);
  const latest = useRef({ machineId, workspaceId: workspace.workspace_id, tabId: selectedPane.tab_id });
  const stripTab = (): HTMLElement | null => strip.current?.querySelector<HTMLElement>('.tab-strip-item.is-active [role="tab"]')
    ?? strip.current?.querySelector<HTMLElement>('[role="tab"]') ?? null;
  latest.current = { machineId, workspaceId: workspace.workspace_id, tabId: selectedPane.tab_id };
  const owner = JSON.stringify([machineId, workspace.workspace_id]);
  const draftKey = (tabId: string): string => JSON.stringify([owner, tabId]);
  const renameDrafts = { current: {
    get: (tabId: string) => renameDraftStore.get(draftKey(tabId)),
    set: (tabId: string, value: string) => { renameDraftStore.set(draftKey(tabId), value); },
    delete: (tabId: string) => { renameDraftStore.delete(draftKey(tabId)); },
  } };
  const renameField = useRef<HTMLInputElement>(null);
  const renameComposing = useRef(false);
  const editingNow = useRef(editing);
  editingNow.current = editing;
  useLayoutEffect(() => {
    stripsShowing.set(owner, (stripsShowing.get(owner) ?? 0) + 1);
    const handoff = renameHandoff;
    renameHandoff = null;
    const mountedIn = `${stripLayout()}|${settings.phoneTabs}`;
    if (handoff && handoff.owner === owner && handoff.layout !== mountedIn && performance.now() - handoff.at < FOCUS_HANDOFF_MS
      && currentTabs.current.some((tab) => tab.tab_id === handoff.tabId)) setEditing({ tabId: handoff.tabId, value: handoff.value });
    return () => {
      const open = editingNow.current;
      if (open) renameHandoff = { owner, tabId: open.tabId, value: open.value, layout: mountedIn, at: performance.now() };
      stripsShowing.set(owner, (stripsShowing.get(owner) ?? 1) - 1);
      queueMicrotask(() => {
        if ((stripsShowing.get(owner) ?? 0) > 0) return;
        stripsShowing.delete(owner);
        for (const key of renameDraftStore.keys()) if ((JSON.parse(key) as [string, string])[0] === owner) renameDraftStore.delete(key);
      });
    };
  }, [owner]);
  const previousOwner = useRef(owner);
  const longPress = useRef<{ timer: number; x: number; y: number; owner: string; tabId: string; fired: boolean; until: number } | null>(null);
  const cancelLongPress = (): void => {
    if (longPress.current) window.clearTimeout(longPress.current.timer);
    longPress.current = null;
  };
  useEffect(() => () => { if (longPress.current) window.clearTimeout(longPress.current.timer); }, []);
  useLayoutEffect(() => {
    if (previousOwner.current === owner) return;
    previousOwner.current = owner;
    // a press held across the change (an alert opening another PC) would open the previous PC's tab menu over this one's
    cancelLongPress();
    // Native IDs can repeat on another PC. A pending dialog never changes its target PC.
    setPicker(null); setEditing(null); setConfirm(null); setBulk(null); setSent(null); setError(null);
    refocus.current = null; closed.current = null;
  }, [owner]);
  const menuSnapshot = useOptimisticSnapshot(machineId, useRosterSnapshot(machineId, snapshot, picker !== null || moreAnchor !== null || sheet !== null));
  const panes = rosterPanes(menuSnapshot.panes.filter((pane) => pane.workspace_id === workspace.workspace_id), selectedPane.pane_id);
  const panesOf = (tab: HerdrTab): HerdrPane[] => panes.filter((pane) => pane.tab_id === tab.tab_id);
  // The snapshot order is authoritative; number identifies a tab and does not change on a move.
  const ordered = snapshot.tabs.filter((tab) => tab.workspace_id === workspace.workspace_id);
  // the row draws pinned tabs first (lib/tabPins.ts); a tab's place in a name, and a move told to herdr, go by `ordered`
  const pinnedIds = pinnedTabIds(settings.pinnedTabs, machineId, snapshot.panes);
  // the panes this strip has had in its roster, by pin key: only such a pane, gone since, tells that its pin is a closed tab's
  const seenPanes = useRef(new Set<string>());
  useEffect(() => { for (const pane of snapshot.panes) seenPanes.current.add(tabPinKey(machineId, pane)); }, [machineId, snapshot.panes]);
  const collies = collieTabs(settings, snapshot);
  const tabs = pinnedFirst(ordered, pinnedIds, collies);
  const pinnedCount = ordered.filter((tab) => pinnedIds.has(tab.tab_id)).length;
  // a Collie's tab stands before the pinned ones and does not move
  const still = ordered.filter((tab) => collies.has(tab.tab_id)).length;
  const lead = ordered.filter((tab) => collies.has(tab.tab_id) || pinnedIds.has(tab.tab_id)).length;
  const openCompact = pinnedIds.has(selectedPane.tab_id) && editing?.tabId !== selectedPane.tab_id;
  // every tab still open on this PC: a tab moved to another workspace keeps its unfinished name
  const tabIds = snapshot.tabs.map((tab) => tab.tab_id).join("\n");
  // herdr numbers a new tab after the highest one left, so a closed tab's id comes back: its unfinished name must not come back with it
  useEffect(() => {
    const open = new Set(tabIds.split("\n"));
    for (const key of renameDraftStore.keys()) {
      const [keyOwner, tabId] = JSON.parse(key) as [string, string];
      if (keyOwner === owner && !open.has(tabId)) renameDraftStore.delete(key);
    }
  }, [owner, tabIds]);
  const moveToWorkspace = (tab: HerdrTab, targetWorkspaceId: string): void => {
    setError(null);
    void onMoveToWorkspace?.(tab.tab_id, targetWorkspaceId).catch((reason: unknown) => setError(routeMissing(reason) ? t("This PC's bridge does not offer this yet") : t("Move failed: {reason}", { reason: said(reason) })));
  };
  // Re-evaluated from the latest snapshot on move, refresh, and drop so a tab that splits or loses
  // move eligibility mid-drag clears its sidebar highlight and never moves on drop.
  const workspaceDropTargets = (tabId: string): ReadonlySet<string> => {
    if (!closable || onMoveToWorkspace === undefined || !moveOffered) return EMPTY_WORKSPACE_TARGETS;
    const tab = tabs.find((entry) => entry.tab_id === tabId);
    if (!tab) return EMPTY_WORKSPACE_TARGETS;
    const ownAll = snapshot.panes.filter((entry) => entry.tab_id === tab.tab_id);
    if (ownAll.length !== 1 || !panes.some((entry) => entry.tab_id === tab.tab_id)) return EMPTY_WORKSPACE_TARGETS;
    const targets = moveDestinations(snapshot.workspaces, ownAll[0], workspace.workspace_id);
    return targets.length > 0 ? new Set(targets.map((entry) => entry.workspace_id)) : EMPTY_WORKSPACE_TARGETS;
  };
  const latestWorkspaceDrag = useRef({
    targets: workspaceDropTargets,
    move: (tabId: string, targetWorkspaceId: string): void => {
      if (!workspaceDropTargets(tabId).has(targetWorkspaceId)) return;
      const tab = tabs.find((entry) => entry.tab_id === tabId);
      if (tab) moveToWorkspace(tab, targetWorkspaceId);
    },
  });
  latestWorkspaceDrag.current = {
    targets: workspaceDropTargets,
    move: (tabId: string, targetWorkspaceId: string): void => {
      if (!workspaceDropTargets(tabId).has(targetWorkspaceId)) return;
      const tab = tabs.find((entry) => entry.tab_id === tabId);
      if (tab) moveToWorkspace(tab, targetWorkspaceId);
    },
  };
  // a watching device moves no tab (the server refuses it read_only): the order is fixed for it as for the Herdr app's
  const reorderable = arrange && closable;
  const externalDragActive = useRef(false);
  // herdr keeps its own order: a move in the drawn row is told to it there, and that order is what answers the move
  const moveDrawnTab = async (tabId: string, boundary: number): Promise<TabMoved> => {
    const told = herdrTabBoundary(ordered.map((tab) => tab.tab_id), tabs.map((tab) => tab.tab_id), lead, tabId, boundary, still);
    return told === null ? { ok: true, tabs: ordered } : moveTab(tabId, told);
  };
  const reorder = useTabReorder({ owner: `${machineId}:${workspace.workspace_id}`, tabs, order: ordered, strip, moveTab: moveDrawnTab, fixed: !reorderable, lead, still,
    failed: (reason) => setError(t("Move failed: {reason}", { reason: said(reason) })),
    stale: () => setError(t("Tab order did not refresh. Try again.")),
    outside: splitDrag ? {
      start: (tabId) => {
        const tab = tabs.find((entry) => entry.tab_id === tabId);
        const pane = tab ? paneFor(tab) : undefined;
        if (!tab || !pane) return;
        externalDragActive.current = true;
        paneDrag.start(
          { machineId, paneId: pane.pane_id },
          {
            targets: () => latestWorkspaceDrag.current.targets(tab.tab_id),
            move: (targetWorkspaceId) => latestWorkspaceDrag.current.move(tab.tab_id, targetWorkspaceId),
          },
        );
      },
      move: paneDrag.move,
      back: paneDrag.back,
      drop: (x, y) => { externalDragActive.current = false; paneDrag.drop(x, y); },
      cancel: () => { externalDragActive.current = false; paneDrag.cancel(); },
    } : undefined,
  });
  const draggedTabId = reorder.drag?.tabId ?? null;
  const draggedWorkspaceTargets = draggedTabId === null ? "" : [...workspaceDropTargets(draggedTabId)].join("\0");
  useLayoutEffect(() => {
    if (draggedTabId !== null) paneDrag.refresh();
  }, [draggedTabId, draggedWorkspaceTargets]);
  useLayoutEffect(() => {
    if (!splitDrag && externalDragActive.current) {
      externalDragActive.current = false;
      reorder.cancelDrag();
      paneDrag.cancel();
    }
  }, [splitDrag]);
  const firstLines = useSyncExternalStore(subscribeTabLabels, shownTabLabels, shownTabLabels);
  const placeOf = (tab: HerdrTab): number => ordered.findIndex((candidate) => candidate.tab_id === tab.tab_id) + 1;
  const givenName = (tab: HerdrTab): string => sent?.tabId === tab.tab_id ? sent.label : tabLabel(tab, t, placeOf(tab));
  // a tab herdr still names by its number shows a few words of its first message (#2019); never herdr's own label
  const nameOf = (tab: HerdrTab, own: readonly HerdrPane[] = panesOf(tab)): string => {
    if (!settings.autoTabNames || sent?.tabId === tab.tab_id) return givenName(tab);
    return autoTabLabel(tab, own, machineId, firstLines, placeOf(tab)) ?? givenName(tab);
  };

  useEffect(() => {
    rememberViewedPane("tab", machineId, selectedPane.tab_id, selectedPane.pane_id);
  }, [machineId, selectedPane.tab_id, selectedPane.pane_id]);

  useEffect(() => {
    const here = (tabId: string): boolean => tabs.some((tab) => tab.tab_id === tabId);
    if (picker && !here(picker.tab.tab_id)) setPicker(null);
    if (editing && !here(editing.tabId)) setEditing(null);
    if (confirm && !here(confirm.tab.tab_id)) setConfirm(null);
    if (sent && tabs.find((tab) => tab.tab_id === sent.tabId)?.label.trim() === sent.label) setSent(null);
  });
  useLayoutEffect(() => {
    if (picker?.touch && (!menuButton || picker.tab.tab_id !== selectedPane.tab_id)) setPicker(null);
  }, [menuButton, selectedPane.tab_id, picker]);
  useLayoutEffect(() => {
    if (editing || !refocus.current) return;
    strip.current?.querySelector<HTMLElement>(`[role="tab"][data-tab-id="${CSS.escape(refocus.current)}"]`)?.focus();
    refocus.current = null;
  }, [editing]);
  useLayoutEffect(() => {
    const was = closed.current;
    if (!was || tabs.some((tab) => tab.tab_id === was.tabId)) return;
    closed.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && !strip.current?.contains(active)) return;
    const beside = strip.current?.querySelector<HTMLElement>(`[role="tab"][data-tab-id="${CSS.escape(was.beside)}"]`) ?? stripTab();
    if (beside) beside.focus(); else focusWorkspaceListToggle();
  });
  const focusedTab = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const was = focusedTab.current;
    if (!was || was.isConnected) return;
    focusedTab.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const tab = stripTab();
    if (tab) tab.focus(); else focusWorkspaceListToggle();
  });
  const menuOpen = useRef(false);
  const menuClosedAt = useRef(-Infinity);
  useLayoutEffect(() => {
    if (menuOpen.current && picker === null) menuClosedAt.current = performance.now();
    menuOpen.current = picker !== null;
  }, [picker]);
  const workspaceId = workspace.workspace_id;
  useLayoutEffect(() => {
    const row = strip.current;
    const wide = window.matchMedia(HEADER_TABS_QUERY).matches;
    const handoff = focusHandoff;
    if (handoff && handoff.workspaceId === workspaceId && handoff.wide !== wide && performance.now() - handoff.at < FOCUS_HANDOFF_MS
      && (!document.activeElement || document.activeElement === document.body)) {
      focusHandoff = null;
      row?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    }
    return () => {
      const dropped = !document.activeElement || document.activeElement === document.body;
      if (row?.contains(document.activeElement) || menuOpen.current || (dropped && performance.now() - menuClosedAt.current < FOCUS_HANDOFF_MS)) {
        focusHandoff = { workspaceId, wide, at: performance.now() };
      }
    };
  }, [workspaceId]);
  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => setSent(null), 8000);
    return () => window.clearTimeout(timer);
  }, [sent]);
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), 6000);
    return () => window.clearTimeout(timer);
  }, [error]);

  const shown = panes.length > 0;
  const scroll = useRef<StripScroll>(STRIP_AT_REST);
  const bringOpenTab = (): void => {
    const row = strip.current;
    if (!row) { scroll.current = STRIP_AT_REST; return; }
    const open = row.querySelector<HTMLElement>(".tab-strip-item.is-active");
    if (!open) return;
    const view = row.getBoundingClientRect();
    const item = open.getBoundingClientRect();
    const end = row.querySelector<HTMLElement>(".tab-strip-add")?.getBoundingClientRect().left ?? view.right;
    const before = row.scrollLeft;
    if (item.left < view.left) row.scrollLeft -= view.left - item.left;
    else if (item.right > end) row.scrollLeft += item.right - end;
    if (row.scrollLeft !== before || scroll.current.at === null) scroll.current = stripPlaced(scroll.current, row.scrollLeft);
  };
  useLayoutEffect(() => {
    scroll.current = stripSelected(scroll.current);
  }, [selectedPane.tab_id]);
  useLayoutEffect(bringOpenTab, [selectedPane.tab_id, tabs.length, shown, menuButton]);
  const faces = useFacesArrived();
  useLayoutEffect(() => {
    if (!scroll.current.moved) bringOpenTab();
  }, [faces]);
  // a mouse wheel moves a strip whose tabs do not fit sideways (lib/wheelSideways.ts); `end` coming or going (a
  // split opened or closed) draws the strip as a new node, which needs the listener again.
  const tabsHidden = !phoneRow && tabRowHidden(cramped, tabs.length, inHeader);
  const currentTabs = useRef(tabs);
  currentTabs.current = tabs;
  const openLongPress = (pressed: NonNullable<typeof longPress.current>, anchor: HTMLElement, tab: HerdrTab, active: boolean): void => {
    window.clearTimeout(pressed.timer);
    if (longPress.current !== pressed || pressed.fired) return;
    if (pressed.owner !== previousOwner.current || !anchor.isConnected || !currentTabs.current.some((entry) => entry.tab_id === pressed.tabId)) { longPress.current = null; return; }
    pressed.fired = true;
    pressed.until = Infinity;
    openMenu({ anchor, tab, previousFocus: anchor, touch: active, ...takeTyping(true) });
  };
  const liftLongPress = (): void => {
    const pressed = longPress.current;
    if (!pressed) return;
    if (pressed.fired) pressed.until = performance.now() + LONG_PRESS_CLICK_MS;
    else cancelLongPress();
  };
  useLayoutEffect(() => {
    if (tabsHidden && editing === null) setPicker(null);
  }, [tabsHidden, editing]);
  useLayoutEffect(() => {
    const row = strip.current;
    if (!browserTabs || !row) { setRoom(null); return; }
    const measure = (): void => {
      const add = row.querySelector<HTMLElement>(".tab-strip-add");
      const addWidth = add ? add.getBoundingClientRect().width + (Number.parseFloat(getComputedStyle(add).marginLeft) || 0) : 0;
      const openTab = row.querySelector<HTMLElement>(".tab-strip-item.is-active");
      // a pinned tab does not shrink: its drawn width, with the menu button beside it, is what it needs
      const openWidth = (openTab && (openTab.classList.contains("is-compact") ? openTab.getBoundingClientRect().width : Number.parseFloat(getComputedStyle(openTab).minWidth))) || TAB_MIN_WIDTH;
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      setRoom((was) => was?.width === row.clientWidth && was.add === addWidth && was.open === openWidth && was.gap === gap ? was : { width: row.clientWidth, add: addWidth, open: openWidth, gap });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [browserTabs, shown, tabsHidden, openCompact, menuButton]);
  useEffect(() => {
    const row = strip.current;
    return row ? wheelSideways(row) : undefined;
  }, [shown, tabsHidden, end === undefined]);
  const onScroll = (): void => {
    const row = strip.current;
    if (row) scroll.current = stripScrolled(scroll.current, row.scrollLeft, row.scrollWidth - row.clientWidth);
  };

  const beginRename = (tab: HerdrTab): void => {
    setError(null);
    // a field closed mid-composition fires no compositionend
    renameComposing.current = false;
    const saved = sent?.tabId === tab.tab_id ? sent.label : customTabLabel(tab, placeOf(tab)) ?? "";
    const draft = renameDrafts.current.get(tab.tab_id);
    setEditing({ tabId: tab.tab_id, value: draft !== undefined ? draft : saved });
  };
  useLayoutEffect(() => {
    if (renameRequest === null) return;
    const tab = tabs.find((candidate) => candidate.tab_id === selectedPane.tab_id);
    if (tab && shown && !tabsHidden && editing?.tabId !== tab.tab_id && renameOffered) beginRename(tab);
    onRenameHandled?.();
  }, [renameRequest]);
  useLayoutEffect(() => {
    if (closeRequest === null) return;
    const tab = tabs.find((candidate) => candidate.tab_id === selectedPane.tab_id);
    if (tab && shown && !tabsHidden && closable) {
      if (closeRequest.scope === undefined) requestClose(tab);
      // the palette lists no tabs: the question that follows says how many its bulk close takes
      else requestBulkClose(tab, closeRequest.scope, offersOf(tab)[closeRequest.scope]);
    }
    onCloseHandled?.();
  }, [closeRequest]);

  // the More list is long (it holds every tab that does not fit): letters typed over it jump to the next tab whose
  // name starts with them, as a native menu's typeahead does (G-160). RowMenu's own type-ahead does it; a second
  // one here would move the focus twice per letter and skip a tab sharing its first letter
  if (!shown) return null;
  const rowShown = !tabsHidden || editing !== null;
  const openIndex = Math.max(0, tabs.findIndex((tab) => tab.tab_id === selectedPane.tab_id));
  const editingIndex = editing ? tabs.findIndex((tab) => tab.tab_id === editing.tabId) : -1;
  const inRow = room === null ? null : new Set(tabsInRow(tabs.length, openIndex, room.width, room.add, room.open, editingIndex, room.gap, pinnedCount, lead));
  const leftOut = inRow === null ? [] : tabs.filter((_, index) => !inRow.has(index));
  const drawnNext = (index: number): boolean => inRow === null ? index + 1 < tabs.length : inRow.has(index + 1);
  if (moreAnchor && leftOut.length === 0) setMoreAnchor(null);

  const paneFor = (tab: HerdrTab, own: readonly HerdrPane[] = panesOf(tab)): HerdrPane | undefined => {
    const pick = (id: string | null | undefined) => (id ? own.find((pane) => pane.pane_id === id) : undefined);
    return pick(lastViewedPane("tab", machineId, tab.tab_id))
      ?? pick(snapshot.layouts?.find((layout) => layout.tab_id === tab.tab_id)?.focused_pane_id)
      ?? own.find((pane) => pane.focused)
      ?? own[0];
  };

  // a name someone gave the tab is never covered
  const chipName = (tab: HerdrTab, name: string, open: PaneInfo | undefined): string => {
    if (!open || sent?.tabId === tab.tab_id || customTabLabel(tab, placeOf(tab)) !== null) return name;
    // the pane's own name first: a line learned from its terminal's first message never covers it
    return open.label?.trim() || (settings.autoTabNames ? autoTabLabel(tab, [open], machineId, firstLines, placeOf(tab)) : null) || displayPaneTitle(open);
  };
  const agentPaneOf = (tab: HerdrTab, own: readonly HerdrPane[]): HerdrPane | undefined => {
    const opens = paneFor(tab, own);
    return opens?.agent ? opens : own.find((candidate) => candidate.agent);
  };
  const statusOf = (own: readonly HerdrPane[]): KnownStatus => rollupStatus(own.map((pane) => sidebarStatus(machineId, pane)));
  // `compact`: beside the icon of a pinned tab, which draws no name for the mark to stand after
  const statusMark = (status: KnownStatus, inSheet = false, compact = false): ReactNode => {
    const classicIdle = inSheet && settings.statusIndicators === "classic" && (status === "idle" || status === "unknown");
    return (
      <span
        className={cn(
          "tab-strip-dot inline-flex flex-none items-center justify-center",
          !inSheet && (compact ? "order-2" : (browserTabs || phoneRow) && "order-2 ml-auto"),
          settings.statusIndicators !== "classic" && "tab-strip-glyph",
          classicIdle
            ? "w-[var(--dot-size)] min-w-0 h-[var(--dot-size)] rounded-pill shadow-[inset_0_0_0_1.5px_var(--status-marker-idle)]"
            : "min-w-[calc(var(--dot-size)+3px)] h-[calc(var(--dot-size)+3px)]",
          DOT_STATUS_COLOR[status],
        )}
        data-status={status}
        aria-hidden="true"
      >
        <StatusMark status={status} indicators={settings.statusIndicators} />
      </span>
    );
  };
  const newTerminal = (): void => {
    setError(null);
    void onNewTerminal().catch((reason: unknown) => setError(t("New terminal failed: {reason}", { reason: said(reason) })));
  };

  const focusTab = (tabId: string): void => {
    window.requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>(`[role="tab"][data-tab-id="${CSS.escape(tabId)}"]`)?.focus());
  };

  // an empty name is not sent: herdr would keep it, and its own tab row would show nothing
  // `typed`: the field's DOM value, which holds a composition's last syllable before any render does
  const saveRename = (tab: HerdrTab, typed: string): void => {
    const label = typed.trim();
    if (label === "") { setError(t("A tab needs a name.")); return; }
    renameDrafts.current.delete(tab.tab_id);
    refocus.current = tab.tab_id;
    setEditing(null);
    if (label === givenName(tab)) return;
    setSent({ tabId: tab.tab_id, label });
    void renameTab(tab.tab_id, label).catch((reason: unknown) => {
      if (latest.current.machineId !== machineId || latest.current.workspaceId !== workspace.workspace_id) return;
      setSent((current) => current?.tabId === tab.tab_id ? null : current);
      setError(t("Rename failed: {reason}", { reason: said(reason) }));
    });
  };

  // `stays`: the tab a bulk close was asked on, which takes the selection and the focus in place of a neighbour that may be closing too
  const close = (tab: HerdrTab, stays?: HerdrTab): void => {
    const index = tabs.findIndex((candidate) => candidate.tab_id === tab.tab_id);
    const beside = stays ?? tabs[index + 1] ?? tabs[index - 1];
    // a pinned tab's panes as they are now: its pin leaves by them, and a closed tab has none
    const pinnedPanes = pinnedIds.has(tab.tab_id) ? snapshot.panes.filter((pane) => pane.tab_id === tab.tab_id) : [];
    const key = JSON.stringify([machineId, workspace.workspace_id, tab.tab_id]);
    if (closing.current.has(key)) return;
    closing.current.add(key);
    const focusAfterClose = beside ? { tabId: tab.tab_id, beside: beside.tab_id } : null;
    if (focusAfterClose) closed.current = focusAfterClose;
    const beforeSnapshot = snapshot;
    const besidePane = beside ? paneFor(beside) : undefined;
    const stripFocused = Boolean(strip.current?.contains(document.activeElement) || document.activeElement === document.body);
    const closingActive = latest.current.tabId === tab.tab_id;
    const handle = optimisticRoster.tombstoneTab(machineId, tab.tab_id);
    if (closingActive) {
      if (beside && besidePane) {
        onSelectPane(besidePane.pane_id);
        if (stripFocused) focusTab(beside.tab_id);
      } else if (!beside) {
        const afterSnapshot = optimisticRoster.applyToSnapshot(machineId, beforeSnapshot);
        const fallback = paneAfterClose(beforeSnapshot, afterSnapshot, selectedPane.pane_id, null, (scope, id) => lastViewedPane(scope, machineId, id));
        if (fallback) onSelectPane(fallback, false);
        focusWorkspaceListToggle();
      }
    } else if (beside && stripFocused) {
      focusTab(beside.tab_id);
    }
    const pickedAfter = picks?.current;
    void closeTab(tab.tab_id).then(
      () => {
        handle.commit();
        if (pinnedPanes.length > 0) updateSettings(({ pinnedTabs }) => ({ pinnedTabs: withoutTabPins(pinnedTabs, machineId, pinnedPanes) }));
        // If a parent controlled snapshot did not apply the optimistic switch (e.g. standalone test), ensure selection settles unless user made a newer pick.
        if (latest.current.machineId !== machineId || latest.current.workspaceId !== workspace.workspace_id) return;
        if (beside && besidePane && latest.current.tabId === tab.tab_id && picks?.current === pickedAfter) {
          onSelectPane(besidePane.pane_id);
        }
      },
      (reason: unknown) => {
        handle.rollback();
        if (closed.current === focusAfterClose) closed.current = null;
        if (latest.current.machineId === machineId && latest.current.workspaceId === workspace.workspace_id) {
          setError(t("Close failed: {reason}", { reason: said(reason) }));
        }
      },
    ).finally(() => {
      closing.current.delete(key);
    });
  };
  // every pane of the tab by id, the ones the strip leaves out of its list (a DAG viewer's) included
  const tabLocked = (tab: HerdrTab): boolean => snapshot.panes.some((pane) => pane.tab_id === tab.tab_id && paneLocked(pane.pane_id));
  // a lock that lands while the confirmation is open (from another browser) takes the confirmation with it
  if (confirm && tabLocked(confirm.tab)) setConfirm(null);
  const ownPanes = (tab: HerdrTab): HerdrPane[] => snapshot.panes.filter((pane) => pane.tab_id === tab.tab_id).map((pane) => roster.pane(machineId, pane));
  // a turn that waits on its background work would lose that work too
  // also one the strip draws at work while herdr still reads it at rest: the tab's own mark says it is
  const tabAtWork = (tab: HerdrTab): boolean => rosterPanes(ownPanes(tab), selectedPane.pane_id).some((pane) => hasOngoingWork(paneStatus(pane)) || hasOngoingWork(sidebarStatus(machineId, pane)));
  // what closes with a tab, as a question names it: its one pane, or how many it has
  const whatCloses = (own: readonly HerdrPane[]): string => own.length === 1 && own[0] ? displayPaneTitle(own[0]) : t("{n} panes", { n: own.length });
  const requestClose = (tab: HerdrTab): void => {
    if (tabLocked(tab)) return;
    setError(null);
    // a pinned tab closes on no stray press (a middle click, a key, a Close beside it): its own Close asks first, whatever it holds
    if (tabs.length > 1 && !tabAtWork(tab) && !pinnedIds.has(tab.tab_id)) {
      close(tab);
      return;
    }
    const own = ownPanes(tab);
    const name = whatCloses(own);
    setConfirm({
      tab,
      title: t("Close tab {name}?", { name: nameOf(tab, rosterPanes(own, selectedPane.pane_id)) }),
      body: tabs.length === 1
        ? t("Closes {name}. It is the last tab of {workspace}: the workspace closes with it, and the agents and shells in it stop.", { name, workspace: workspace.label })
        : tabAtWork(tab)
          ? t("Closes {name}. An agent in it is still at work, and stops with the tab.", { name })
          : t("Closes {name}, a pinned tab.", { name }),
    });
  };
  // never a pinned tab or one holding a locked agent, and never for a watching device (lib/tabBulkClose.ts)
  const bulkTargets = (tab: HerdrTab, scope: TabCloseScope): HerdrTab[] => closable ? tabsToBulkClose(snapshot, machineId, tab.tab_id, scope, settings.pinnedTabs, paneLocked, collies) : [];
  const offersOf = (tab: HerdrTab): TabOffers => ({ others: offeredTabs(snapshot.panes, bulkTargets(tab, "others")), right: offeredTabs(snapshot.panes, bulkTargets(tab, "right")) });
  // a tab's menu opens with the tabs each of its bulk closes would take as they stand at that moment
  const openMenu = (menu: Omit<TabMenu, "offers">): void => setPicker({ ...menu, offers: offersOf(menu.tab) });
  // what a bulk close closes now: the tabs it was offered over that it may still take. One that came, moved into its
  // reach or changed its terminals since the menu opened is not among them, and neither is one pinned or locked since
  const offered = (tab: HerdrTab, scope: TabCloseScope, offer: TabOffer): HerdrTab[] => stillOffered(offer, snapshot.panes, bulkTargets(tab, scope));
  const bulkStays = bulk ? tabs.find((tab) => tab.tab_id === bulk.tabId) : undefined;
  const bulkClosing = bulk && bulkStays ? offered(bulkStays, bulk.scope, bulk.offer) : [];
  // no tab it was asked about is left to close: the question goes, and nothing closes
  if (bulk && bulkClosing.length === 0) setBulk(null);
  // A bulk close always asks. A tab close ends what runs in the tab, and the roster does not tell a shell at its prompt
  // from one running a command, or from an agent that has only just started: no bulk close is known to end nothing
  const requestBulkClose = (tab: HerdrTab, scope: TabCloseScope, offer: TabOffer): void => {
    if (offered(tab, scope, offer).length === 0) return;
    setError(null);
    setBulk({ tabId: tab.tab_id, scope, offer });
  };
  // a tab holds an agent where a pane names one, whatever its status, or tells a status that only an agent tells: herdr
  // reads a shell as idle or unknown, and may tell an agent's status before it names the agent
  const holdsAgent = (tab: HerdrTab): boolean => ownPanes(tab).some((pane) =>
    !!pane.agent || [paneStatus(pane), knownStatus(sidebarStatus(machineId, pane))].some((status) => status !== "idle" && status !== "unknown"));
  // the question as it stands now, while it is open: how many tabs a yes closes, and how many of them hold an agent, at work or not
  const bulkQuestion = (targets: readonly HerdrTab[]): { title: string; body: string; confirmLabel: string } => {
    const agents = targets.filter(holdsAgent).length;
    const [only] = targets;
    if (targets.length === 1 && only) {
      const own = ownPanes(only);
      const name = whatCloses(own);
      return {
        title: t("Close tab {name}?", { name: nameOf(only, rosterPanes(own, selectedPane.pane_id)) }),
        body: agents === 1
          ? t("Closes {name}. Its agent and every command still running in it end with the tab.", { name })
          : t("Closes {name}. Every command still running in it ends with the tab.", { name }),
        confirmLabel: t("Close tab"),
      };
    }
    const n = targets.length;
    return {
      title: t("Close {n} tabs?", { n }),
      body: agents > 0
        ? t("Closes {n} tabs, {m} with an agent. Every agent and every command still running in them ends.", { n, m: agents })
        : t("Closes {n} tabs. Every command still running in them ends.", { n }),
      confirmLabel: t("Close {n} tabs", { n }),
    };
  };
  const togglePin = (tab: HerdrTab): void => {
    setError(null);
    updateSettings(({ pinnedTabs }) => ({ pinnedTabs: toggleTabPin(pinnedTabs, machineId, tab.tab_id, snapshot.panes, seenPanes.current) }));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    typingAtPress.current = false;
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault(); event.stopPropagation();
      const tabId = buttons[index]?.dataset["tabId"];
      if (tabId && !event.repeat) reorder.moveAdjacent(tabId, event.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      const anchor = buttons[index]!;
      const tab = tabs.find((candidate) => candidate.tab_id === anchor.dataset["tabId"]);
      if (tab && !event.repeat) openMenu({ anchor, tab, previousFocus: anchor, touch: false });
      return;
    }
    if (event.key === "F2" && !renameOffered) return;
    if (event.key === "F2" || event.key === "Delete") {
      // a held key is one press: the focus moves to the tab beside a closed one
      if (event.repeat) { event.preventDefault(); return; }
      const tab = tabs.find((candidate) => candidate.tab_id === buttons[index]?.dataset["tabId"]);
      if (!tab) return;
      event.preventDefault();
      if (event.key === "F2") beginRename(tab); else requestClose(tab);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  // A pick from the tab's pane list, made while a pane's field held the typing (a phone's keyboard up),
  // gives the typing to the picked pane's field, still inside the tap: the pane is drawn at once and
  // focused, so the keyboard comes back on the pane now shown and the next letter goes there.
  const typingInPane = (): boolean => document.activeElement instanceof HTMLElement && document.activeElement.closest(".pane-frame") !== null
    && (document.activeElement.matches("input, textarea") || document.activeElement.isContentEditable);
  const pickPane = (pane: PaneInfo, typing: boolean): void => {
    if (!typing) { onSelectPane(pane.pane_id); return; }
    flushSync(() => onSelectPane(pane.pane_id));
    // the picked pane's tab, zoomed, goes on showing herdr's zoomed pane (useSelection returns the pick to it): the typing goes to the pane in view
    const layout = snapshot.layouts?.find((entry) => entry.tab_id === pane.tab_id);
    const shown = layout?.zoomed ? layout.focused_pane_id : pane.pane_id;
    const frame = strip.current?.closest(".pane-slot, .pane-column")?.querySelector(`[data-layout-pane="${CSS.escape(shown)}"]`)
      ?? document.querySelector(`[data-layout-pane="${CSS.escape(shown)}"]`);
    const field = paneInput(frame);
    // never a field the canvas does not draw (a hidden pane's is visibility: hidden): the focus would go nowhere
    if (field && getComputedStyle(field).visibility === "visible") field.focus({ preventScroll: true });
  };

  const openPicker = (event: MouseEvent<HTMLElement>, tab: HerdrTab): void => {
    reorder.cancelDrag();
    const touch = event.type !== "contextmenu";
    const pointerType = (event.nativeEvent as { pointerType?: string } | undefined)?.pointerType;
    const fromPointer = touch
      ? event.detail !== 0
      : event.clientX !== 0 || event.clientY !== 0 || pointerType === "touch" || pointerType === "pen";
    const typing = takeTyping(fromPointer);
    const tabButton = event.currentTarget.parentElement?.querySelector<HTMLElement>('[role="tab"]') ?? null;
    if (touch && picker?.tab.tab_id === tab.tab_id) { setPicker(null); return; }
    openMenu({ anchor: event.currentTarget, tab,
      point: !touch && (event.clientX !== 0 || event.clientY !== 0) ? { x: event.clientX, y: event.clientY } : undefined,
      previousFocus: touch ? tabButton : document.activeElement instanceof HTMLElement ? document.activeElement : null, touch,
      ...typing });
  };

  // A one-pane-at-a-time canvas omits split and zoom, but must keep unzoom to free the other panes.
  const pickerItems = (tab: HerdrTab, touch: boolean, typing: boolean, offers: TabOffers): RowMenuItem[] => {
    const own = soloPanes ? panesOf(tab) : [];
    const layout = snapshot.layouts?.find((entry) => entry.tab_id === tab.tab_id);
    const tabItems = tabActions(tab, offers);
    const paneList = own.length < 2 ? [] : own.map((pane): RowMenuItem => ({
      id: `pane:${pane.pane_id}`, label: displayPaneTitle(pane), icon: Terminal,
      glyph: pane.agent ? <AgentMark agent={pane.agent} size={16} /> : undefined,
      current: pane.pane_id === selectedPane.pane_id, run: () => pickPane(pane, typing),
    }));
    // the pane's actions list the tab's panes too where the tab row counts as hidden (the header's tabs): once is enough
    const listed = [...tabItems, ...paneList];
    const paneItems = touch && tab.tab_id === selectedPane.tab_id
      ? withoutTabTwins((paneActions?.(selectedPane.pane_id) ?? []).filter((item) => !listed.some((own) => own.id === item.id) && (!soloPanes
        || (item.id === "zoom" ? layout?.zoomed : item.id !== "split-right" && item.id !== "split-down" && item.id !== "bring-pane"))), [...tabItems, ...(paneActions?.(selectedPane.pane_id) ?? [])], panesOf(tab).length === 1) : [];
    const groups: RowMenuItem[][] = [
      paneList,
      paneItems,
      tabItems,
    ].filter((group) => group.length > 0);
    return groups.flatMap((group, at) => at === 0 ? group : group.map((item, index) => index === 0 ? { ...item, divider: true } : item));
  };
  // herdr moves a tab to another workspace only as its one pane: a split tab is not offered it
  const destinations = (tab: HerdrTab) => moveDestinations(snapshot.workspaces, snapshot.panes.find((pane) => pane.tab_id === tab.tab_id), workspace.workspace_id);
  const canMoveOut = (tab: HerdrTab): boolean => onMoveToWorkspace !== undefined && moveOffered && panesOf(tab).length === 1 && destinations(tab).length > 0;
  const workspaceItems = (tab: HerdrTab): RowMenuItem[] => destinations(tab).map((entry) => ({
    id: `workspace:${entry.workspace_id}`, label: entry.label, icon: Folder, run: () => moveToWorkspace(tab, entry.workspace_id),
  }));
  const tabActions = (tab: HerdrTab, offers: TabOffers): RowMenuItem[] => {
    const name = nameOf(tab);
    const about = (label: string): string => `${label} · ${name}`;
    const at = tabs.findIndex((entry) => entry.tab_id === tab.tab_id);
    const pinned = pinnedIds.has(tab.tab_id);
    // a tab moves only among its own group: the pinned tabs, or the ones drawn after them
    const [first, last] = at < still ? [at, at] : at < lead ? [still, lead - 1] : [lead, tabs.length - 1];
    return [
      ...(reorderable && !reorder.moving && at > first
        ? [{ id: "move-left", label: t("Move tab left"), title: about(t("Move tab left")), icon: ArrowLeft, run: () => reorder.moveAdjacent(tab.tab_id, -1) }] : []),
      ...(reorderable && !reorder.moving && at < last
        ? [{ id: "move-right", label: t("Move tab right"), title: about(t("Move tab right")), icon: ArrowRight, run: () => reorder.moveAdjacent(tab.tab_id, 1) }] : []),
      ...(canMoveOut(tab) ? [{ id: "move-workspace", label: t("Move to workspace…"), title: t("Move {tab} to", { tab: name }), icon: FolderInput, disabled: !closable,
        run: () => { if (picker) setPicker({ ...picker, workspaces: true }); } }] : []),
      { id: "new-agent-tab", label: t("New tab with agent…"), icon: Bot, disabled: !closable, run: onNewTab },
      ...(!renameOffered ? [] : [{ id: "rename-tab", label: t("Rename tab"), title: about(t("Rename tab")), icon: Pencil, disabled: !closable, run: () => beginRename(tab) }]),
      pinned
        ? { id: "unpin-tab", label: t("Unpin tab"), title: about(t("Unpin tab")), icon: PinOff, disabled: !closable, run: () => togglePin(tab) }
        : { id: "pin-tab", label: t("Pin tab"), title: about(t("Pin tab")), icon: Pin, disabled: !closable, run: () => togglePin(tab) },
      ...(tabLocked(tab) || !closable ? [] : [{ id: "close-tab", label: t("Close tab"), title: t("Close {tab}", { tab: name }), icon: X, danger: true, run: () => requestClose(tab) }]),
      ...(offered(tab, "others", offers.others).length === 0 ? [] : [{ id: "close-others", label: t("Close other tabs"), title: about(t("Close other tabs")), icon: CopyX, danger: true, run: () => requestBulkClose(tab, "others", offers.others) }]),
      ...(offered(tab, "right", offers.right).length === 0 ? [] : [{ id: "close-right", label: t("Close tabs to the right"), title: about(t("Close tabs to the right")), icon: ArrowRightToLine, danger: true, run: () => requestBulkClose(tab, "right", offers.right) }]),
    ];
  };

  const panePanel = paneTabPanelLabel(snapshot, selectedPane, t) !== null ? panelId : undefined;
  const row = (
      <div
        ref={strip}
        className={cn(
          "tab-strip flex [contain:style] overflow-x-auto overflow-y-hidden [scrollbar-width:none]",
          phoneRow
            ? "items-center gap-0 flex-auto min-w-0 h-[var(--touch-target)] min-h-0 p-0 border-b-0 bg-transparent touch-pan-x overscroll-x-contain [scroll-padding-inline:var(--space-3)] [mask-image:linear-gradient(to_right,var(--bg)_calc(100%-var(--space-5)),transparent)]"
            : browserTabs
              ? "items-center gap-[var(--space-1)] flex-auto min-w-0 h-full min-h-[var(--control-h)] p-0 border-b-0 [--strip-bg:var(--strip-tint)] bg-[var(--strip-bg)]"
              : cn(
                  "items-stretch gap-[var(--space-1)] min-h-[var(--control-h)] px-[var(--space-3)] [--strip-bg:var(--tab-strip-bg)] [@media(min-width:769px)]:[--strip-bg:var(--term-bg)] [@media(min-width:769px)]:[.pane-column.is-chat_&,.pane-slot.is-chat_&]:[--strip-bg:var(--bg)] bg-[var(--strip-bg)] [:root[data-fold-cover][data-fold-rail]_.pane-column_&]:pl-[calc(var(--touch-target-header)+var(--space-2))]",
                  end !== undefined ? "flex-[0_1_auto] min-w-0 border-b-0" : "flex-none border-b [border-bottom-width:var(--hairline)] border-border",
                ),
        )}
        role="tablist"
        onPointerDownCapture={(event) => { if (event.currentTarget.contains(event.target as Node)) typingAtPress.current = typingInPane(); }} aria-label={t("Tabs of {workspace}", { workspace: workspace.label })} aria-busy={reorder.moving} onKeyDown={onKeyDown} onScroll={onScroll}
        onFocus={(event) => { if (event.target.getAttribute("role") === "tab") focusedTab.current = event.target; }}
        onBlur={(event) => { if (event.relatedTarget !== null) focusedTab.current = null; }}>
        {tabs.map((tab, index) => inRow !== null && !inRow.has(index) ? null : <RosterPanes key={tab.tab_id} machineId={machineId} panes={panesOf(tab)}>{(own) => {
          const active = tab.tab_id === selectedPane.tab_id;
          const status = statusOf(own);
          // A split tab showing one pane takes that pane's name and mark. The sheet keeps the tab's own.
          const open = soloPanes && active && own.length > 1 ? own.find((pane) => pane.pane_id === selectedPane.pane_id) ?? selectedPane : undefined;
          const marked = open ?? agentPaneOf(tab, own);
          const agent = marked?.agent;
          const agentName = agent ? marked?.display_agent?.trim() || agent : null;
          const pickerOpen = picker?.tab.tab_id === tab.tab_id;
          const name = nameOf(tab, own);
          const shownName = chipName(tab, name, open);
          const tabStatusId = `${stripId}-desc-${tab.tab_id}`;
          const pinned = pinnedIds.has(tab.tab_id);
          // a pinned tab is its icon and status alone; its name stays the button's name, and its rename field takes a full tab's room
          const compact = pinned && editing?.tabId !== tab.tab_id;
          const tabDescription = [agentName ?? (browserTabs || phoneRow || compact ? t("Shell") : null), status !== "unknown" ? t(STATUS_WORD[status]) : null, pinned ? t("Pinned") : null].filter(Boolean).join(" · ");
          const paneTitle = own.length === 1 && own[0] ? displayPaneTitle(own[0]) : t("{n} panes", { n: own.length });
          const tabTitle = paneTitle.includes(shownName) ? paneTitle : `${shownName} — ${paneTitle}`;
          const dropBefore = reorder.drag?.boundary === index;
          const dropAfter = reorder.drag?.boundary === index + 1 && !drawnNext(index);
          return (
            <div
              className={cn(
                "tab-strip-item relative flex",
                own.length > 1 && "has-panes",
                pinned && "is-pinned",
                compact && "is-compact",
                editing?.tabId === tab.tab_id && "is-editing",
                reorder.drag?.tabId === tab.tab_id && "is-dragging opacity-55",
                phoneRow
                  ? cn(
                      "items-center flex-none min-w-0 h-[var(--touch-target)] mb-0 bg-transparent border-0 rounded-sm",
                      active
                        ? "is-active max-w-[min(7rem,100%)] before:content-[''] before:absolute before:inset-y-[var(--space-1-5)] before:inset-x-0 before:bg-[var(--tab-open-bg)] before:border-[length:var(--hairline)] before:border-solid before:border-[var(--tab-open-border)] before:shadow-[var(--tab-open-shadow)] before:rounded-sm before:pointer-events-none"
                        : "max-w-[6rem]",
                    )
                  : browserTabs
                    ? cn(
                        "items-center h-[var(--tab-h)] mb-0 border-[length:var(--hairline)] border-solid rounded-sm bg-clip-padding transition-[background-color,border-color,box-shadow] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none [@media(pointer:coarse)]:h-[var(--touch-target)]",
                        compact ? "flex-none" : "flex-[0_1_auto] min-w-[var(--tab-min-w)] max-w-[var(--tab-max-w)]",
                        active
                          ? cn("is-active bg-[var(--tab-open-bg)] border-[var(--tab-open-border)] shadow-[var(--tab-open-shadow),var(--surface-highlight)] [@media(min-width:769px)]:[.pane-slot.is-inactive_&]:bg-transparent [@media(min-width:769px)]:[.pane-slot.is-inactive_&]:border-[var(--divider)] [@media(min-width:769px)]:[.pane-slot.is-inactive_&]:shadow-none", !compact && "[@media(pointer:coarse)]:min-w-[160px]")
                          : "border-transparent hover-fine:hover:bg-[var(--tab-hover-bg)] hover-fine:hover:border-[var(--border-hairline)] hover-fine:hover:shadow-[var(--surface-highlight)]",
                      )
                    : cn("items-stretch flex-none", active && "is-active bg-[var(--tab-open-bg)]"),
                dropBefore && (phoneRow && active ? "is-drop-before" : DROP_BEFORE_CLS),
                dropAfter && DROP_AFTER_CLS,
              )}
              data-tab-index={index}
            >
              {editing?.tabId === tab.tab_id ? (
                // a form, so a keyboard's own submit (an action key, an Enter the handler below leaves alone) saves too;
                // never while an IME composes
                <form className="contents" onSubmit={(event) => {
                  event.preventDefault();
                  if (!renameComposing.current && renameField.current) saveRename(tab, renameField.current.value);
                }}>
                  <input
                    ref={renameField}
                    className="input tab-strip-rename"
                    aria-label={t("Tab name")}
                    enterKeyHint="done"
                    autoFocus
                    size={Math.max(8, editing.value.length + 1)}
                    maxLength={MAX_LABEL_CHARS}
                    placeholder={name}
                    value={editing.value}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      renameDrafts.current.set(tab.tab_id, nextValue);
                      setEditing({ tabId: tab.tab_id, value: nextValue });
                    }}
                    onCompositionStart={() => { renameComposing.current = true; }}
                    onCompositionEnd={() => { renameComposing.current = false; }}
                    onBlur={() => { renameComposing.current = false; setEditing(null); }}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      // an IME's Enter and Escape are the composition's, not the field's
                      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || renameComposing.current) return;
                      // its default would submit the form a second time
                      if (event.key === "Enter") { event.preventDefault(); saveRename(tab, event.currentTarget.value); }
                      if (event.key === "Escape") { refocus.current = tab.tab_id; setEditing(null); }
                    }}
                  />
                </form>
              ) : (
                <button
                  type="button"
                  role="tab"
                  className={cn(
                    "tab-strip-tab inline-flex items-center bg-transparent border-0 text-sm whitespace-nowrap cursor-pointer hover:text-text-strong focus-visible:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] [@media(pointer:coarse),(max-width:768px)]:min-w-[var(--touch-target)] [@media(pointer:coarse),(max-width:768px)]:min-h-[var(--touch-target)]",
                    phoneRow
                      ? cn(
                          "relative flex-auto gap-[var(--space-1)] min-w-0 h-full py-0 px-[var(--space-2)] overflow-hidden select-none [-webkit-touch-callout:none] [&_.tab-strip-agent]:order-0 [&_.tab-strip-label]:order-1 [&_.tab-strip-label]:min-w-0 [&_.tab-strip-label]:overflow-hidden [&_.tab-strip-label]:text-ellipsis",
                          compact && "justify-center",
                          active ? "text-text-strong font-semibold" : "text-text-dim font-normal",
                        )
                      : browserTabs
                        ? cn(
                            "gap-[var(--space-1-5)] h-full py-0 overflow-hidden transition-colors duration-[var(--dur-fast)] ease-out motion-reduce:transition-none [&_.tab-strip-agent]:order-0 [&_.tab-strip-label]:order-1 [&_.tab-strip-label]:min-w-0 [&_.tab-strip-label]:overflow-hidden [&_.tab-strip-label]:text-ellipsis",
                            compact
                              ? "flex-none justify-center min-w-[calc(var(--tab-pinned-w)-2*var(--hairline))] px-[var(--space-1)]"
                              : cn("flex-auto min-w-0 pl-[var(--space-2)]", active && menuButton ? "pr-[var(--space-1)]" : "pr-[var(--space-1-5)]"),
                            active
                              ? "text-text-strong font-semibold tracking-[var(--tracking-tight)] [@media(min-width:769px)]:[.pane-slot.is-inactive_&]:text-text"
                              : "text-text-dim font-normal",
                          )
                        : cn(
                            "gap-[var(--space-2)] py-0 [.pane-slot_&]:gap-[var(--space-1)] [@media(max-width:768px)]:[.pane-slot_&_.tab-strip-label]:max-w-[min(var(--tab-max-w),40vw)] [@media(max-width:768px)]:[.pane-slot_&_.tab-strip-label]:overflow-hidden [@media(max-width:768px)]:[.pane-slot_&_.tab-strip-label]:text-ellipsis",
                            compact ? "justify-center min-w-[var(--tab-pinned-w)] px-[var(--space-1)]" : "px-[var(--space-3)] [.pane-slot_&]:px-[var(--space-2)]",
                            active ? "text-text-strong font-semibold" : "text-text-dim font-medium",
                            active && menuButton && !compact && "pr-[var(--space-1)] [.pane-slot_&]:pr-[var(--space-1)]",
                          ),
                  )}
                  data-tab-id={tab.tab_id}
                  aria-selected={active}
                  aria-haspopup={popup}
                  aria-keyshortcuts={!reorderable ? "Shift+F10" : "Shift+F10 Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"}
                  aria-controls={panePanel}
                  aria-describedby={tabDescription ? tabStatusId : undefined}
                  tabIndex={active ? 0 : -1}
                  title={tabTitle}
                  onPointerEnter={() => {
                    if (active) return;
                    const pane = paneFor(tab, own);
                    if (pane?.agent != null) scheduleHoverPrefetch(`tab:${machineId}:${pane.pane_id}`, () => warmPaneSwitch(pressPane, machineId, pane.pane_id));
                  }}
                  onPointerLeave={() => cancelHoverPrefetch()}
                  onFocus={() => {
                    if (active) return;
                    const pane = paneFor(tab, own);
                    if (pane?.agent != null) scheduleHoverPrefetch(`tab:${machineId}:${pane.pane_id}`, () => warmPaneSwitch(pressPane, machineId, pane.pane_id));
                  }}
                  onBlur={() => cancelHoverPrefetch()}
                  onPointerDown={(event) => {
                    cancelLongPress();
                    if (phoneRow && event.pointerType !== "mouse") {
                      const anchor = event.currentTarget;
                      const pressed = { x: event.clientX, y: event.clientY, owner, tabId: tab.tab_id, fired: false, until: Infinity, timer: 0 };
                      longPress.current = pressed;
                      pressed.timer = window.setTimeout(() => openLongPress(pressed, anchor, tab, active), LONG_PRESS_MS);
                    }
                    reorder.onPointerDown(event, tab.tab_id);
                    const pane = event.button === 0 && !event.ctrlKey && !active ? paneFor(tab, own) : undefined;
                    if (pane?.agent != null) immediatePanePrefetch(pressPane, machineId, pane.pane_id);
                  }}
                  onPointerMove={(event) => {
                    const pressed = longPress.current;
                    if (pressed && !pressed.fired && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > LONG_PRESS_SLOP) cancelLongPress();
                    reorder.onPointerMove(event);
                  }}
                  onPointerUp={(event) => { liftLongPress(); reorder.onPointerUp(event); }}
                  // the lift of a held press sends no mouse events or click: the focus they move would close the menu it opened
                  onTouchEnd={(event) => { if (longPress.current?.fired) event.preventDefault(); }}
                  onPointerCancel={() => { liftLongPress(); reorder.cancelDrag(); }}
                  onLostPointerCapture={reorder.cancelDrag}
                  onDragStart={(event) => event.preventDefault()}
                  onMouseDown={(event) => { if (event.button === 2 || (event.button === 0 && event.ctrlKey)) event.preventDefault(); }}
                  onClick={(event) => {
                    const pressed = longPress.current;
                    if (pressed?.fired) {
                      longPress.current = null;
                      if (performance.now() <= pressed.until) return;
                    }
                    if (reorder.consumeClick(event.detail) || event.ctrlKey) return;
                    event.currentTarget.focus({ preventScroll: true });
                    // the open split tab, one pane in view: a tap lists its panes, the menu its ⋯ and a long press open
                    if (active && soloPanes && own.length > 1) {
                      const anchor = event.currentTarget;
                      const typing = takeTyping(event.detail !== 0);
                      if (picker?.tab.tab_id === tab.tab_id) setPicker(null);
                      else openMenu({ anchor, tab, previousFocus: anchor, touch: true, ...typing });
                      return;
                    }
                    const pane = paneFor(tab);
                    if (pane && pane.pane_id !== selectedPane.pane_id) onSelectPane(pane.pane_id);
                  }}
                  onDoubleClick={!renameOffered || !closable ? undefined : () => beginRename(tab)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    // Android's own long-press contextmenu can come before the timer: one path opens the menu, once
                    const pressed = longPress.current;
                    if (phoneRow && pressed && pressed.tabId === tab.tab_id) { openLongPress(pressed, event.currentTarget, tab, active); return; }
                    openPicker(event, tab);
                  }}
                  // the middle button closes a tab, as it does a browser's
                  onAuxClick={(event) => { if (event.button === 1 && closable) { event.preventDefault(); requestClose(tab); } }}
                >
                  {hasStatusMark(status) && statusMark(status, false, compact)}
                  {agent ? <span className="tab-strip-agent" aria-hidden="true"><AgentMark agent={agent} size={14} /></span>
                    : (browserTabs || phoneRow || compact) && <span className="tab-strip-agent is-shell [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] [&_svg]:text-text-dim" aria-hidden="true"><Terminal /></span>}
                  <span className={compact ? "tab-strip-label visually-hidden" : "tab-strip-label"}>{shownName}</span>
                  {(phoneRow || soloPanes) && active && own.length > 1 && (() => {
                    const index = own.findIndex((pane) => pane.pane_id === selectedPane.pane_id) + 1;
                    return <span className={cn("tab-strip-position flex-none text-text-dim text-xs font-normal tabular-nums", phoneRow && "order-3")}><span aria-hidden="true">{index}/{own.length}</span><span className="visually-hidden">{", "}{t("Pane {index} of {count}", { index, count: own.length })}</span></span>;
                  })()}
                </button>
              )}
              {/* beside the tab, not in it: inside, its words would join the tab's name ("Tab 1Shell") */}
              {tabDescription && <span id={tabStatusId} className="visually-hidden">{tabDescription}</span>}
              {menuButton && active && !phoneRow && editing?.tabId !== tab.tab_id && (
                <button
                  type="button"
                  className={cn(
                    "tab-strip-menu items-center justify-center self-center flex-none p-0 bg-transparent border-0 rounded-sm text-text-dim cursor-pointer [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] hover:enabled:bg-hover hover:enabled:text-text-strong focus-visible:bg-hover focus-visible:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)]",
                    browserTabs ? "w-[var(--pointer-target)] h-[var(--pointer-target)] mx-[calc(-1*var(--hairline))]" : "w-[var(--bar-control-h)] h-[var(--bar-control-h)]",
                    TOUCH_TARGET_CLS,
                  )}
                  aria-label={t("Actions for {tab}", { tab: name })}
                  title={t("Actions for {tab}", { tab: name })}
                  aria-haspopup={popup}
                  aria-expanded={pickerOpen}
                  onPointerEnter={() => { if (closable) prefetchAgentKinds(machineId, fetchAgentKinds); }}
                  onFocus={() => { if (closable) prefetchAgentKinds(machineId, fetchAgentKinds); }}
                  onClick={(event) => openPicker(event, tab)}
                >
                  <Ellipsis aria-hidden="true" />
                </button>
              )}
              {browserTabs && closable && editing?.tabId !== tab.tab_id && !tabLocked(tab) && !pinned && (
                <button
                  type="button"
                  className={cn(
                    "tab-strip-close",
                    active
                      ? "inline-flex items-center justify-center flex-none w-[var(--pointer-target)] h-[var(--pointer-target)] -my-[var(--space-px-3)] -ml-[var(--space-px-3)] mr-[var(--hairline)] p-0 bg-transparent border-0 rounded-sm text-text-dim cursor-pointer [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] hover-fine:hover:bg-hover hover-fine:hover:text-text-strong active:bg-hover active:text-text-strong"
                      : "hidden",
                    active && TOUCH_TARGET_CLS,
                  )}
                  tabIndex={-1}
                  aria-label={t("Close {tab}", { tab: name })}
                  title={t("Close {tab}", { tab: name })}
                  onClick={() => requestClose(tab)}
                >
                  <X aria-hidden="true" />
                </button>
              )}
            </div>
          );
        }}</RosterPanes>)}
        {!phoneRow && (
          <button
            type="button"
            className={cn(
              "tab-strip-add sticky right-0 inline-flex items-center justify-center self-center flex-none p-0 border-0 rounded-sm bg-[var(--strip-bg)] text-text-dim cursor-pointer [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] hover:enabled:[background:linear-gradient(var(--tab-hover-bg),var(--tab-hover-bg))_var(--strip-bg)] hover:enabled:text-text-strong focus-visible:[background:linear-gradient(var(--tab-hover-bg),var(--tab-hover-bg))_var(--strip-bg)] focus-visible:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] disabled:opacity-55 disabled:cursor-default",
              browserTabs
                ? "w-[calc(var(--control-h)-var(--space-2))] h-[calc(var(--control-h)-var(--space-2))] ml-[var(--space-1)] shadow-none"
                : "w-[var(--bar-control-h)] h-[var(--bar-control-h)] shadow-[var(--space-3)_0_0_var(--strip-bg)]",
              TOUCH_TARGET_CLS,
            )}
            disabled={!closable}
            aria-label={t("New terminal")}
            title={!closable ? `${t("New terminal")} · ${t("View only")}` : t("New terminal")}
            onPointerEnter={() => { if (closable) prefetchAgentKinds(machineId, fetchAgentKinds); }}
            onFocus={() => { if (closable) prefetchAgentKinds(machineId, fetchAgentKinds); }}
            onClick={newTerminal}
          >
            <Plus aria-hidden="true" />
          </button>
        )}
        {leftOut.length > 0 && <button type="button" className="tab-strip-more inline-flex items-center justify-center gap-[var(--space-half)] self-center flex-none w-[var(--tab-more-w)] h-[var(--bar-control-h)] ml-[var(--space-1)] p-0 bg-transparent border-0 rounded-sm text-text-dim text-xs [font-variant-numeric:var(--font-numeric)] cursor-pointer [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] hover-fine:hover:bg-hover hover-fine:hover:text-text-strong focus-visible:bg-hover focus-visible:text-text-strong active:bg-hover active:text-text-strong aria-expanded:bg-hover aria-expanded:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)]" aria-label={t("{n} more tabs", { n: leftOut.length })} title={t("{n} more tabs", { n: leftOut.length })}
          aria-haspopup={popup} aria-expanded={moreAnchor !== null} onClick={(event) => setMoreAnchor(moreAnchor ? null : event.currentTarget)}>
          <ChevronDown aria-hidden="true" />{leftOut.length}
        </button>}
        {error && popup !== "dialog" && <span className="tab-strip-error self-center flex-none ml-[var(--space-2)] text-status-blocked text-meta whitespace-nowrap" role="alert">{error}</span>}
      </div>
  );
  const openTab = tabs.find((tab) => tab.tab_id === selectedPane.tab_id);
  const listTab = sheet !== null && onSheetClose !== undefined && closable ? openTab : undefined;
  if (listOffers?.tabId !== listTab?.tab_id) setListOffers(listTab ? { tabId: listTab.tab_id, offers: offersOf(listTab) } : null);
  // a menu left open draws the tab as it is now: a rename from elsewhere is not sent back over
  const pickedTab = picker ? tabs.find((tab) => tab.tab_id === picker.tab.tab_id) ?? picker.tab : null;
  const tabItem = (tab: HerdrTab): RowMenuItem => {
    const own = panesOf(tab);
    const status = statusOf(own);
    const agent = agentPaneOf(tab, own)?.agent;
    return {
      id: `tab:${tab.tab_id}`, label: nameOf(tab, own), icon: Terminal,
      glyph: <span className="tab-sheet-marks inline-grid [grid-template-columns:calc(var(--dot-size)+3px)_18px] items-center justify-items-center gap-[var(--space-2)] flex-none" aria-hidden="true">{statusMark(status, true)}{agent ? <AgentMark agent={agent} size={18} /> : <Terminal aria-hidden="true" />}</span>,
      ...(pinnedIds.has(tab.tab_id) || hasStatusMark(status) ? { hint: [pinnedIds.has(tab.tab_id) ? t("Pinned") : null, hasStatusMark(status) ? t(STATUS_WORD[status]) : null].filter(Boolean).join(" · ") } : {}),
      current: tab.tab_id === selectedPane.tab_id,
      run: () => {
        const pane = paneFor(tab);
        if (pane && pane.pane_id !== selectedPane.pane_id) onSelectPane(pane.pane_id);
      },
    };
  };
  const sheetItems = (): RowMenuItem[] => [
    ...tabs.map((tab): RowMenuItem => ({
      ...tabItem(tab),
      // no Close beside a pinned tab, as its tab in the header's row draws none: its own Close is in its menu
      ...(tabLocked(tab) || pinnedIds.has(tab.tab_id) || !closable ? {} : { aside: { label: t("Close {tab}", { tab: nameOf(tab) }), icon: X, run: () => requestClose(tab) } }),
    })),
    ...(listTab && listOffers?.tabId === listTab.tab_id ? tabActions(listTab, listOffers.offers).filter((item) => SHEET_TAB_ACTIONS.has(item.id)) : [])
      .map((item, index) => index === 0 ? { ...item, divider: true } : item),
    { id: "new-terminal", label: t("New terminal"), icon: Plus, divider: true, disabled: !closable, run: newTerminal },
    { id: "new-agent-tab", label: t("New tab with agent…"), icon: Bot, disabled: !closable, run: onNewTab },
  ];
  return (
    <>
      {!rowShown ? (error && <p className="pane-notice flex-none m-0 py-[var(--space-1)] px-[var(--space-3)] border-b [border-bottom-width:var(--hairline)] border-border text-status-blocked text-xs" role="alert">{error}</p>)
        : end === undefined ? row : (
          <div
            className={cn(
              "tab-strip-row relative flex flex-none min-w-0 bg-[var(--strip-bg)] border-b [border-bottom-width:var(--hairline)] border-border [.pane-slot.is-active_&]:border-b-border-strong",
              browserTabs
                ? "browser-tabs [--strip-bg:var(--tab-strip-bg)] [@media(min-width:769px)]:[--strip-tint:var(--tab-strip-bg)] [@media(min-width:769px)]:[--strip-bg:var(--strip-tint)] [@media(min-width:769px)]:items-center [@media(min-width:769px)]:min-h-[calc(var(--tab-h)+var(--space-2))] [@media(min-width:769px)]:py-[var(--space-1)] [@media(min-width:769px)]:px-[var(--space-2)] [@media(min-width:769px)]:border-[var(--divider)]"
                : "[--strip-bg:var(--tab-strip-bg)] [@media(min-width:769px)]:[--strip-bg:var(--term-bg)] [@media(min-width:769px)]:[.pane-column.is-chat_&,.pane-slot.is-chat_&]:[--strip-bg:var(--bg)]",
            )}
          >
            {row}
            <div
              className={cn(
                "tab-strip-end flex items-stretch flex-[1_0_auto] text-text-dim text-meta",
                browserTabs && "[@media(min-width:769px)]:flex-none [@media(min-width:769px)]:items-center [@media(min-width:769px)]:pl-[var(--space-1)]",
              )}
            >
              {end}
            </div>
          </div>
        )}
      {rowShown && error && popup === "dialog" && (
        <p className="pane-notice tab-strip-notice flex-none m-0 py-[var(--space-1)] px-[var(--space-3)] border-b [border-bottom-width:var(--hairline)] border-border text-status-blocked text-xs [.header-tabs_&]:fixed [.header-tabs_&]:top-[calc(var(--header-h)+env(safe-area-inset-top,0px))] [.header-tabs_&]:inset-x-0 [.header-tabs_&]:z-[var(--z-header)] [.header-tabs_&]:bg-panel" role="alert">
          {error}
        </p>
      )}
      {picker && pickedTab && <RowMenu key={picker.workspaces ? "workspaces" : "tab"} anchor={picker.anchor} point={picker.point} restoreFocusTo={picker.previousFocus}
        title={picker.workspaces ? t("Move {tab} to", { tab: nameOf(pickedTab) }) : nameOf(pickedTab)}
        header={<span className={TAB_MENU_TARGET_CLS}>{picker.workspaces ? t("Move {tab} to", { tab: nameOf(pickedTab) }) : nameOf(pickedTab)}</span>}
        items={picker.workspaces ? workspaceItems(pickedTab) : pickerItems(pickedTab, picker.touch, picker.typing === true, picker.offers)} align="start" onClose={() => setPicker(null)} />}
      {moreAnchor && leftOut.length > 0 && <RowMenu anchor={moreAnchor} restoreFocusTo={moreAnchor} title={t("More tabs")} items={leftOut.map(tabItem)} align="start" onClose={() => setMoreAnchor(null)} />}
      {sheet && onSheetClose && <RowMenu anchor={sheet} title={t("Tabs of {workspace}", { workspace: workspace.label })} items={sheetItems()} onClose={onSheetClose} />}
      {confirm && <ConfirmDialog title={confirm.title} body={confirm.body} confirmLabel={t("Close tab")} onConfirm={() => { const target = confirm.tab; setConfirm(null); close(target); }} onClose={() => setConfirm(null)} />}
      {bulk && bulkStays && bulkClosing.length > 0 && <ConfirmDialog {...bulkQuestion(bulkClosing)} onConfirm={() => { setBulk(null); for (const target of bulkClosing) close(target, bulkStays); }} onClose={() => setBulk(null)} />}
    </>
  );
}
