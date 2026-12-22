import { hasOngoingWork, paneStatus } from "../../../../packages/protocol/agent-status.ts";
import { tally, usageCounters } from "../lib/usageCounters.ts";
import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type DragEvent, type MouseEvent, type MutableRefObject, type PointerEvent, type ReactNode } from "react";
import { ArchiveRestore, Bot, Columns2, Ellipsis, Eraser, Folder, FolderInput, Import, LockOpen, Maximize2, Minimize2, MoveHorizontal, Pencil, Plus, Rows2, ArrowLeftRight, Terminal, TextSearch, TextWrap, X } from "lucide-react";
import type { HerdrPane, HerdrTab, PaneLayoutSnapshot, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { MAX_LABEL_CHARS } from "../../../../packages/protocol/labels.ts";
import { customTabLabel, tabLabel } from "../lib/tabName.ts";
import { focusWorkspaceListToggle } from "../lib/focus.ts";
import { moveDestinations } from "../lib/layoutTargets.ts";
import { useAppLayout, useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { PANE_DRAG_TYPE, paneDragData, type SplitSide } from "../lib/split.ts";
import { PaneSubmitRetention } from "../lib/paneSubmitRetention.ts";
import { keepPressedButtonClick } from "../lib/pressedButton.ts";
import { PaneCachedContext, PanePresentedContext, PaneShownContext, PaneSubmitContext, PaneWatchedContext } from "../lib/paneSubmitContext.ts";
import { cachedPaneCells, orderedPaneCells, visitPaneTab } from "../lib/paneTabCache.ts";
import { routeMissing } from "@ovis/sdk/host";
import { besideCells, layoutCells, previewSplitLayout, zoomMode, type PanelCell } from "../lib/layoutMap.ts";
import { clampDocRatio, DOC_RATIO_STEP, docPanels, MAX_DOC_RATIO, MIN_DOC_RATIO, type DocPanel } from "../lib/docPanels.ts";
import { panelLists, type PanelList } from "../lib/panelLists.ts";
import { besideListStyle, listAloneStyle, paneCardStyle, usePaneMotion } from "../lib/usePaneMotion.ts";
import { beginLayoutResize } from "../lib/resizeHold.ts";
import { CRAMPED_QUERY, layoutTopology, paneContextPress, paneFieldTarget, paneInput, SOLO_PANE_QUERY, soloPane, splitPath, splitRatioAt, tabRowHidden } from "../lib/paneCanvas.ts";
import { RosterPane, useRosterSnapshot, useRosterStore } from "../lib/rosterStore.ts";
import { rosterPanes } from "../lib/dagPane.ts";
import { useT } from "../lib/i18n.ts";
import { terminalWrapsWide } from "../lib/settings.ts";
import { shallowEqual, useSettingsSelector, useSettingsStore } from "../lib/settingsSelectors.ts";
import { MIRROR_WRAP_QUERY, wideGridKey, wideGrids } from "../lib/terminalFold.ts";
import { userErrorMessage, type UserError } from "../lib/userError.ts";
import { paneMoveNotice } from "../lib/useLayoutNotice.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import type { RenameRequest } from "../lib/useRenameRequest.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { usePaneLocked } from "../lib/paneLocks.ts";
import { sidebarPinKey } from "../lib/sidebarPins.ts";
import { pinnedTabIds } from "../lib/tabPins.ts";
import { optimisticRoster, useOptimisticSnapshot } from "../lib/optimisticRoster.ts";
import { AgentMark } from "./AgentMark.tsx";
import { displayPaneTitle } from "./SidebarParts.tsx";
import { RowMenu, type RowMenuItem } from "./RowMenu.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Button } from "./ui/Button.tsx";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";
import { cn } from "./ui/cn.ts";
import "./PaneCanvas.css";

const MENU_TARGET =
  "pane-frame-menu-target block overflow-hidden text-text text-meta font-medium text-ellipsis whitespace-nowrap [.row-sheet-head_&]:text-text-strong [.row-sheet-head_&]:text-md [.row-sheet-head_&]:font-semibold";

type PaneLayoutSplit = PaneLayoutSnapshot["splits"][number];
export type PaneActions = (target: HerdrPane, options?: { readonly counted?: boolean; readonly includeTabRow?: boolean }) => RowMenuItem[];
/** Reports whether a pane currently renders its terminal find bar so `.pane-frame` toggles `.has-find-bar` without `:has()`. */
export const PaneFindContext = createContext<((paneId: string, open: boolean) => void) | null>(null);

interface Props {
  snapshot: SessionSnapshot | null;
  pane: HerdrPane | null;
  selectedPaneId: string | null;
  /** no pane is selected and none is on its way: the pane shown last does not stay up meanwhile */
  noPane?: boolean;
  onSelect: (paneId: string, focusInput?: boolean) => void;
  onChanged: () => void;
  renderPane: (pane: HerdrPane | null, active: boolean, split: boolean) => ReactNode;
  /**
   * What stands inside the document panel of a pane (lib/docPanels.ts), where this browser may draw one: a pane that
   * has a panel then shares its cell with it. Without it no panel is drawn and every pane keeps its whole cell.
   * `panel` is null while the panel holds a list and no document.
   */
  renderDocPanel?: ((pane: HerdrPane, panel: DocPanel | null, shown: boolean, list: PanelList | null) => ReactNode) | undefined;
  /** a list may stand open in a pane's panel (lib/panelLists.ts): Settings > Chat > Open files > In a split */
  docLists?: boolean;
  actionsRef?: MutableRefObject<PaneActions | null> | undefined;
  onOpenInHalf?: ((paneId: string, side: SplitSide) => void) | undefined;
  mirrored?: boolean;
  onRecoverUnsent?: (target: HerdrPane) => void;
  onSearchConversation?: (target: HerdrPane) => (() => void) | null;
  onNewTab?: (() => void) | undefined;
  onNewTerminal?: (() => Promise<void>) | undefined;
  onMoveToWorkspace?: (tabId: string, workspaceId: string) => Promise<void>;
  renameRequest?: RenameRequest | null;
  closeTabRequest?: RenameRequest | null;
  tabsInHeader?: boolean;
  /** The header's tab strip and More stand over a lone pane (from 769px): its own floating ⋯ is not drawn, More lists its actions. */
  headInMore?: boolean;
  /** a watching device sends no settings: it sees a locked pane's Unlock and cannot use it, as in the Agents list */
  watching?: boolean;
}
type Menu = { paneId: string; anchor: HTMLElement; point?: { x: number; y: number } | undefined; previousFocus: HTMLElement | null };
interface Drag {
  owner: number;
  split: PaneLayoutSplit;
  layout: PaneLayoutSnapshot;
  path: boolean[];
  topology: string;
  box: DOMRect;
  pointerId: number;
  element: HTMLElement;
  latest: number | null;
  done: boolean;
  cancelled: boolean;
  frame: number | null;
  startX: number;
  startY: number;
  startRatio: number;
  releaseHold: () => void;
}
interface ActiveSplitPreview {
  readonly owner: number;
  readonly splitId: string;
  readonly ratio: number;
  readonly topology: string;
}
interface PendingSplitCommit {
  readonly owner: number;
  readonly tabId: string;
  readonly splitId: string;
  readonly ratio: number;
  readonly topology: string;
  readonly resolved: boolean;
  readonly baseAfterResolve: number | null;
  readonly ignoredRatios: readonly number[];
}
interface SplitWriteTask {
  readonly owner: number;
  readonly tabId: string;
  readonly splitId: string;
  readonly path: boolean[];
  readonly ratio: number;
  readonly topology: string;
  readonly send: (tabId: string, path: boolean[], ratio: number) => Promise<void>;
  readonly canDispatch: () => boolean;
  readonly onSuperseded: () => void;
  readonly onSettled: () => void;
  readonly onFailed: (reason: unknown) => void;
}
interface SplitWriteQueue {
  inFlight: boolean;
  queued: SplitWriteTask | null;
  sentRatios: number[];
}

// Machine-scoped write queues survive PaneCanvas unmounts so completed gestures still flush in order.
// React retains local state under a hidden Activity and ignores updates after a real unmount.
const splitWriteQueues = new Map<string, SplitWriteQueue>();

function scheduleSplitWrite(key: string, task: SplitWriteTask): readonly number[] {
  const existing = splitWriteQueues.get(key);
  const priorSent = existing ? [...existing.sentRatios] : [];
  if (existing?.inFlight) {
    existing.queued?.onSuperseded();
    existing.queued = task;
    return priorSent;
  }
  const queue: SplitWriteQueue = existing ?? { inFlight: false, queued: null, sentRatios: [] };
  splitWriteQueues.set(key, queue);
  queue.inFlight = true;
  const runNext = (nextTask: SplitWriteTask): void => {
    queue.sentRatios.push(nextTask.ratio);
    const finish = (failed: boolean, reason?: unknown): void => {
      const queued = queue.queued;
      if (queued) {
        queue.queued = null;
        if (queued.canDispatch()) {
          nextTask.onSuperseded();
          runNext(queued);
          return;
        }
        queued.onSuperseded();
      }
      queue.inFlight = false;
      splitWriteQueues.delete(key);
      if (failed) nextTask.onFailed(reason);
      else nextTask.onSettled();
    };
    void nextTask.send(nextTask.tabId, nextTask.path, nextTask.ratio).then(
      () => finish(false),
      (reason) => finish(true, reason),
    );
  };
  runNext(task);
  return priorSent;
}

export function PaneCanvas({ snapshot, pane, selectedPaneId, noPane = false, onSelect, onChanged, renderPane, renderDocPanel, docLists = false, actionsRef, onOpenInHalf, mirrored = false, onRecoverUnsent, onSearchConversation, onNewTab, onNewTerminal, onMoveToWorkspace, renameRequest = null, closeTabRequest = null, tabsInHeader = false, headInMore = false, watching = false }: Props) {
  const t = useT();
  const { update: updateSettings } = useSettingsStore();
  const settings = useSettingsSelector(
    (s) => ({
      pinnedTabs: s.pinnedTabs,
      terminalDisplayMode: s.terminalDisplayMode,
      terminalMirrorWrap: s.terminalMirrorWrap,
    }),
    shallowEqual,
  );
  const narrowScreen = useMediaQuery(MIRROR_WRAP_QUERY);
  const mirrorWraps = terminalWrapsWide(settings, narrowScreen);
  const wideGrid = useSyncExternalStore(wideGrids.subscribe, wideGrids.snapshot, wideGrids.snapshot);
  const machineId = useMachineId();
  // the Herdr app's window owns this PC's splits (lib/machineContext.tsx): its panes are not named, swapped, split, zoomed or resized here
  const appLayout = useAppLayout();
  const apple = /Mac|iPhone|iPad/.test(navigator.platform);
  const coarse = useMediaQuery("(pointer: coarse)");
  const popup = useMediaQuery(SHEET_QUERY) ? "dialog" : "menu";
  const narrow = useMediaQuery(SOLO_PANE_QUERY);
  const cramped = useMediaQuery(CRAMPED_QUERY);
  const api = useMachineApi();
  const canvas = useRef<HTMLDivElement>(null);
  const [submits] = useState(() => new PaneSubmitRetention());
  const retainedIds = useSyncExternalStore(submits.subscribe, submits.snapshot, submits.snapshot);
  const lastCells = useRef(new Map<string, ReturnType<typeof layoutCells>[number]>());
  const lastPanelCells = useRef(new Map<string, PanelCell & { kept: boolean }>());
  useSyncExternalStore(docPanels.subscribe, docPanels.snapshot, docPanels.snapshot);
  useSyncExternalStore(panelLists.subscribe, panelLists.snapshot, panelLists.snapshot);
  const [docDrag, setDocDrag] = useState<{ paneId: string; ratio: number } | null>(null);
  const docDragging = useRef<{ paneId: string; pointerId: number; left: number; width: number; ratio: number; release: () => void } | null>(null);
  const paneOrder = useRef<readonly string[]>([]);
  const visitedTabs = useRef<readonly string[]>([]);
  useEffect(() => {
    const live = new Set(snapshot?.panes.map((item) => item.pane_id) ?? []);
    submits.reconcile(live);
    for (const id of lastCells.current.keys()) if (!live.has(id)) lastCells.current.delete(id);
  }, [snapshot, submits]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState<HerdrPane | null>(null);
  const [renamingTab, setRenamingTab] = useState<HerdrTab | null>(null);
  const renameDrafts = useRef(new Map<string, string>());
  const [movingTab, setMovingTab] = useState<{ tab: HerdrTab; anchor: HTMLElement } | null>(null);
  const [bringing, setBringing] = useState<{ target: HerdrPane; anchor: HTMLElement; point?: { x: number; y: number } | undefined } | null>(null);
  const [closingTab, setClosingTab] = useState<HerdrTab | null>(null);
  const store = useRosterStore();
  const rawSnapshot = useRosterSnapshot(machineId, snapshot, menu !== null || bringing !== null || closingTab !== null);
  snapshot = useOptimisticSnapshot(machineId, rawSnapshot);
  const [closing, setClosing] = useState<HerdrPane | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [findOpenPanes, setFindOpenPanes] = useState<ReadonlySet<string>>(() => new Set());
  const reportFindBar = useCallback((paneId: string, open: boolean): void => {
    setFindOpenPanes((prev) => {
      if (prev.has(paneId) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(paneId);
      else next.delete(paneId);
      return next;
    });
  }, []);
  const paneLocked = usePaneLocked(machineId);
  const tabLocked = (tabId: string): boolean => snapshot?.panes.some((item) => item.tab_id === tabId && paneLocked(item.pane_id)) === true;
  if (closing && paneLocked(closing.pane_id)) setClosing(null);
  if (closingTab && tabLocked(closingTab.tab_id)) setClosingTab(null);
  const previousPane = useRef(pane);
  if (pane) previousPane.current = pane;
  const previousTab = previousPane.current?.tab_id;
  const previousLayout = snapshot?.layouts.find((item) => item.tab_id === previousTab);
  const presented = noPane ? null : pane
    ?? snapshot?.panes.find((item) => item.pane_id === previousPane.current?.pane_id)
    ?? snapshot?.panes.find((item) => item.tab_id === previousTab && item.pane_id === previousLayout?.focused_pane_id)
    ?? snapshot?.panes.find((item) => item.tab_id === previousTab)
    ?? null;
  const layout = snapshot?.layouts.find((item) => item.tab_id === presented?.tab_id) ?? null;
  const latestLayouts = useRef(snapshot?.layouts ?? []);
  latestLayouts.current = snapshot?.layouts ?? [];
  const tabTopology = (tabId: string): string | null => {
    const layouts = alive.current ? latestLayouts.current : store.snapshot(machineId)?.layouts;
    const tabLayout = layouts?.find((item) => item.tab_id === tabId);
    return tabLayout ? layoutTopology(tabLayout) : null;
  };
  const loneRowHidden = presented !== null
    && tabRowHidden(cramped, snapshot?.tabs.filter((tab) => tab.workspace_id === presented.workspace_id).length ?? 0, tabsInHeader);
  const topology = layout ? layoutTopology(layout) : "";
  const latest = useRef({ topology, tabId: presented?.tab_id, paneId: selectedPaneId, selection: 0 });
  latest.current = { topology, tabId: presented?.tab_id, paneId: selectedPaneId,
    selection: latest.current.selection + (latest.current.paneId === selectedPaneId ? 0 : 1) };
  const alive = useRef(true);
  const drag = useRef<Drag | null>(null);
  const dragSeq = useRef(0);
  const [activePreview, setActivePreview] = useState<ActiveSplitPreview | null>(null);
  const [pendingSplits, setPendingSplits] = useState<readonly PendingSplitCommit[]>([]);
  const closeMenu = useCallback(() => setMenu(null), []);
  const fail = (reason: unknown): void => {
    if (!alive.current) return;
    if (routeMissing(reason)) { setError({ message: t("This PC's bridge does not offer this yet"), detail: null }); return; }
    const failure = userErrorMessage(reason);
    setError({ message: t("Layout change failed: {reason}", { reason: failure.message }), detail: failure.detail });
  };
  const cancelDrag = (): void => {
    const current = drag.current;
    if (!current) return;
    current.cancelled = true;
    if (current.frame !== null) cancelAnimationFrame(current.frame);
    if (current.element.isConnected && current.element.hasPointerCapture(current.pointerId)) current.element.releasePointerCapture(current.pointerId);
    drag.current = null;
    setActivePreview(null);
    current.releaseHold();
  };
  const cancelDragRef = useRef(cancelDrag);
  cancelDragRef.current = cancelDrag;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      cancelDragRef.current();
      docDragging.current?.release();
      docDragging.current = null;
    };
  }, []);
  useEffect(() => {
    cancelDragRef.current();
    setActivePreview(null);
  }, [topology]);
  useEffect(() => {
    const layouts = snapshot?.layouts;
    if (!layouts) return;
    const byTab = new Map(layouts.map((item) => [item.tab_id, item]));
    const prefix = `${machineId}:`;
    for (const [key, queue] of splitWriteQueues) {
      if (!key.startsWith(prefix) || !queue.queued) continue;
      const origin = byTab.get(queue.queued.tabId);
      if (!origin || layoutTopology(origin) !== queue.queued.topology) {
        queue.queued.onSuperseded();
        queue.queued = null;
      }
    }
    setPendingSplits((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((entry) => {
        const origin = byTab.get(entry.tabId);
        if (!origin || layoutTopology(origin) !== entry.topology) return false;
        const live = origin.splits.find((split) => split.id === entry.splitId);
        if (!live) return false;
        const matchesCommitted = Math.abs(live.ratio - entry.ratio) < 1e-3;
        if (matchesCommitted && (entry.resolved || entry.ignoredRatios.length === 0)) return false;
        if (entry.resolved && entry.baseAfterResolve !== null
          && Math.abs(live.ratio - entry.baseAfterResolve) >= 1e-4
          && !entry.ignoredRatios.some((ignored) => Math.abs(live.ratio - ignored) < 1e-3)) return false;
        return true;
      });
      return next.length === prev.length ? prev : next;
    });
  }, [machineId, snapshot?.layouts]);
  const draggingSplit = activePreview !== null;
  useEffect(() => {
    if (!draggingSplit) return;
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancelDragRef.current();
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [draggingSplit]);
  const tabScope = JSON.stringify([machineId, snapshot?.herdr_lifetime, presented?.tab_id, watching]);
  const lastDraftScope = useRef(tabScope);
  useEffect(() => {
    setMenu(null); setRenaming(null); setRenamingTab(null); setMovingTab(null); setBringing(null); setClosingTab(null); setClosing(null); setError(null);
    // React restarts effects when uncovering the same tab. Preserve only its drafts, never a pending dialog.
    if (lastDraftScope.current !== tabScope) renameDrafts.current.clear();
    lastDraftScope.current = tabScope;
  }, [tabScope]);
  useLayoutEffect(() => {
    if (renameRequest === null || !loneRowHidden || !appLayout.rename || !presented) return;
    const tab = snapshot?.tabs.find((entry) => entry.tab_id === presented.tab_id);
    if (tab) setRenamingTab(tab);
  }, [renameRequest]);
  useLayoutEffect(() => {
    // a close asked for several tabs is the tab row's (TabStrip): a lone tab with no row has no other tab to close
    if (closeTabRequest === null || closeTabRequest.scope !== undefined || !loneRowHidden || tabsInHeader || !presented || watching) return;
    rowItems(presented)?.tab.find((item) => item.id === "close-tab" && !item.disabled)?.run();
  }, [closeTabRequest]);
  useEffect(() => { if (menu && !snapshot?.panes.some((item) => item.pane_id === menu.paneId)) setMenu(null); }, [snapshot, menu]);
  // the picker's target gone, or moved to another tab by another client: its list and destination would be another tab's
  useEffect(() => { if (bringing && snapshot?.panes.find((item) => item.pane_id === bringing.target.pane_id)?.tab_id !== bringing.target.tab_id) setBringing(null); }, [snapshot, bringing]);

  const run = (operation: () => Promise<unknown>): void => {
    const tabId = pane?.tab_id;
    setError(null);
    void operation().then(() => { if (alive.current) onChanged(); }).catch((reason) => {
      if (latest.current.tabId === tabId) fail(reason);
    });
  };
  const showMenu = (target: HerdrPane, anchor: HTMLElement, point?: { x: number; y: number }): void => {
    setMenu({ paneId: target.pane_id, anchor, point,
      previousFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null });
  };
  const touchPress = useRef(false);
  const pressedButton = useRef<AbortController | null>(null);
  const context = (event: MouseEvent<HTMLElement>, target: HerdrPane): void => {
    const pointer = (event.nativeEvent as Partial<globalThis.PointerEvent>).pointerType;
    // Android Chrome ends a dragged text selection with a second contextmenu typed "mouse" and no
    // press of its own: only a mouse or the keyboard pressing since the touch makes it the app's
    if (pointer === "touch" || pointer === "pen" || touchPress.current || paneFieldTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    showMenu(target, event.currentTarget, { x: event.clientX || rect.left + 8, y: event.clientY || rect.top + 8 });
  };
  const split = async (target: HerdrPane, direction: "right" | "down"): Promise<void> => {
    const tabId = latest.current.tabId;
    const selection = latest.current.selection;
    const made = await api.splitPane(target.pane_id, direction, true);
    const current = store.snapshot(machineId);
    if (current && current.herdr_lifetime !== snapshot?.herdr_lifetime) return;
    if (!current?.panes.some((item) => item.pane_id === made.pane_id)) {
      optimisticRoster.injectSplit(machineId, target.pane_id, direction, made, snapshot?.herdr_lifetime);
    }
    if (alive.current && latest.current.tabId === tabId && latest.current.selection === selection) onSelect(made.pane_id);
  };
  // a close herdr has not yet taken out of the roster, by workspace: until then the roster still counts
  // the pane, so a second close there (another press of a bound key) would take the workspace's last pane
  // without asking, or ask herdr for the same pane again; it waits for the roster instead
  const closingIn = useRef(new Map<string, string>());
  useEffect(() => {
    for (const [workspace, paneId] of closingIn.current) if (!rawSnapshot?.panes.some((item) => item.pane_id === paneId)) closingIn.current.delete(workspace);
  }, [rawSnapshot]);
  const closePaneOptimistic = (target: HerdrPane): void => {
    const tabId = latest.current.tabId;
    setError(null);
    closingIn.current.set(target.workspace_id, target.pane_id);
    const handle = optimisticRoster.tombstonePanes(machineId, [target.pane_id]);
    void api.closePane(target.pane_id).then(
      () => {
        handle.commit();
        if (alive.current) onChanged();
      },
      (reason: unknown) => {
        handle.rollback();
        if (closingIn.current.get(target.workspace_id) === target.pane_id) closingIn.current.delete(target.workspace_id);
        if (alive.current && latest.current.tabId === tabId) fail(reason);
      },
    );
  };
  const closeTabOptimistic = (tab: HerdrTab): void => {
    const tabId = latest.current.tabId;
    setError(null);
    const handle = optimisticRoster.tombstoneTab(machineId, tab.tab_id);
    const active = document.activeElement;
    if (!active || active === document.body || canvas.current?.contains(active) || active.closest(".confirm-dialog")) focusWorkspaceListToggle();
    void api.closeTab(tab.tab_id).then(
      () => {
        handle.commit();
        if (alive.current) onChanged();
      },
      (reason: unknown) => {
        handle.rollback();
        if (alive.current && latest.current.tabId === tabId) fail(reason);
      },
    );
  };
  const lastInWorkspace = (target: HerdrPane): boolean => (snapshot?.panes.filter((item) => item.workspace_id === target.workspace_id).length ?? 1) === 1;
  // a tab closes with its last pane: a pinned tab's asks first, as the tab's own Close does (TabStrip)
  const endsPinnedTab = (target: HerdrPane): boolean => {
    const inTab = snapshot?.panes.filter((item) => item.tab_id === target.tab_id) ?? [];
    return inTab.length === 1 && pinnedTabIds(settings.pinnedTabs, machineId, inTab).has(target.tab_id);
  };
  const requestClose = (pane: HerdrPane): void => {
    const target = store.pane(machineId, pane);
    if (closingIn.current.has(target.workspace_id)) return;
    if (lastInWorkspace(target) || endsPinnedTab(target) || hasOngoingWork(paneStatus(target))) setClosing(target);
    else closePaneOptimistic(target);
  };
  const zoom = (target: HerdrPane): void => run(async () => {
    const tabId = latest.current.tabId;
    const selection = latest.current.selection;
    await api.zoomPane(target.pane_id, layout ? zoomMode(layout, target.pane_id) : "on");
    if (alive.current && latest.current.tabId === tabId && latest.current.selection === selection) onSelect(target.pane_id);
  });
  // the panes of this PC's other tabs, for Bring pane here…: the target's workspace first, then the others, each
  // in the order its sidebar lists workspaces, tabs and panes
  const broughtFrom = (target: HerdrPane): HerdrPane[] => {
    const workspaces = snapshot?.workspaces ?? [];
    return [...workspaces.filter((workspace) => workspace.workspace_id === target.workspace_id), ...workspaces.filter((workspace) => workspace.workspace_id !== target.workspace_id)]
      .flatMap((workspace) => snapshot?.tabs.filter((tab) => tab.workspace_id === workspace.workspace_id && tab.tab_id !== target.tab_id) ?? [])
      .flatMap((tab) => rosterPanes(snapshot?.panes.filter((item) => item.tab_id === tab.tab_id) ?? []));
  };
  // the pane's tab in its workspace, and the workspace when it is another: a workspace's one tab says no more than its name
  const placeOf = (item: HerdrPane, target: HerdrPane): string => {
    const tabs = snapshot?.tabs.filter((tab) => tab.workspace_id === item.workspace_id) ?? [];
    const at = tabs.findIndex((tab) => tab.tab_id === item.tab_id);
    const tab = at === -1 ? "" : tabLabel(tabs[at]!, t, at + 1);
    if (item.workspace_id === target.workspace_id) return tab;
    const workspace = snapshot?.workspaces.find((candidate) => candidate.workspace_id === item.workspace_id)?.label ?? "";
    return tabs.length === 1 ? workspace : `${workspace} · ${tab}`;
  };
  // herdr's pane.move into the target's tab, right of it as Split right puts a new pane: the pane keeps its terminal
  // and process, and a tab it leaves empty closes (apps/host/herdr/client.ts `paneMoveBeside`); a drag of its title then
  // puts it on another side
  const bring = (moving: HerdrPane, target: HerdrPane): void => {
    const tabId = latest.current.tabId;
    setError(null);
    void api.movePaneBeside(moving.pane_id, target.pane_id, "right").then((moved) => {
      if (!alive.current) return;
      onChanged();
      // a bridge from before panes moved between tabs answers cross_tab
      const notice = !moved.changed && moved.reason === "cross_tab" ? t("This PC's bridge does not offer this yet") : paneMoveNotice(moved, "right", t);
      if (notice !== null && latest.current.tabId === tabId) setError({ message: notice, detail: null });
    }, (reason: unknown) => { if (latest.current.tabId === tabId) fail(reason); });
  };
  const target = menu ? snapshot?.panes.find((item) => item.pane_id === menu.paneId) : null;
  type MenuUse = (name: "split_by_menu" | "close_pane_by_menu") => void;
  const layoutItems = (target: HerdrPane, use: MenuUse): RowMenuItem[] => [
    // herdr-core names no pane, and swaps, zooms and resizes none (lib/machineContext.tsx `arrange`)
    ...(!appLayout.arrange ? [] : [{ id: "rename", label: t("Rename pane"), icon: Pencil, run: () => setRenaming(target) }]),
    ...(appLayout.arrange && target.label ? [{ id: "clear-name", label: t("Clear pane name"), icon: Eraser, run: () => run(() => api.renamePane(target.pane_id, "")) }] : []),
    ...(appLayout.arrange && pane && target.pane_id !== pane.pane_id ? [{ id: "swap-focused", label: t("Swap with focused pane"), icon: ArrowLeftRight,
      run: () => run(() => api.swapPaneWith(pane.pane_id, target.pane_id)) }] : []),
    ...(!appLayout.split || target.own_tab ? [] : [
      { id: "split-right", label: t("Split right"), icon: Columns2, run: () => { use("split_by_menu"); run(() => split(target, "right")); } },
      { id: "split-down", label: t("Split down"), icon: Rows2, run: () => { use("split_by_menu"); run(() => split(target, "down")); } },
    ]),
    // a running pane of another tab joins this one beside the target, as tmux's join-pane brings one in
    ...(!appLayout.split || !appLayout.move || target.own_tab || broughtFrom(target).length === 0 ? [] : [{ id: "bring-pane", label: t("Bring pane here…"), icon: Import, run: () => {
      const anchor = menu?.anchor ?? document.querySelector<HTMLElement>(".header-more-button") ?? canvas.current;
      if (anchor) setBringing({ target, anchor, point: menu?.point });
    } }]),
    ...(!appLayout.arrange ? [] : [{ id: "zoom", label: t(layout && zoomMode(layout, target.pane_id) === "off" ? "Unzoom pane" : "Zoom pane"), icon: Maximize2,
      run: () => zoom(target) }]),
  ];
  const rowItems = (target: HerdrPane): { panes: RowMenuItem[]; tab: RowMenuItem[] } => {
    const tab = snapshot?.tabs.find((entry) => entry.tab_id === target.tab_id);
    const own = rosterPanes(snapshot?.panes.filter((item) => item.tab_id === target.tab_id) ?? [], selectedPaneId);
    const workspaceTabs = snapshot?.tabs.filter((entry) => entry.workspace_id === target.workspace_id).length ?? 0;
    const rowHidden = tabRowHidden(cramped, workspaceTabs, tabsInHeader);
    return {
      panes: own.length < 2 ? [] : own.map((item): RowMenuItem => ({
        id: `pane:${item.pane_id}`, label: displayPaneTitle(item), icon: Terminal,
        glyph: item.agent ? <AgentMark agent={item.agent} size={16} /> : undefined,
        current: item.pane_id === selectedPaneId, run: () => onSelect(item.pane_id),
      })),
      tab: [
        ...(onNewTerminal && !tabsInHeader && (!headInMore || rowHidden) ? [{ id: "new-terminal", label: t("New terminal"), icon: Plus, disabled: watching, run: () => {
          const tabId = latest.current.tabId;
          setError(null);
          void onNewTerminal().catch((reason: unknown) => {
            if (alive.current && latest.current.tabId === tabId) setError({ message: t("New terminal failed: {reason}", { reason: userErrorMessage(reason).message }), detail: null });
          });
        } }] : []),
        // herdr moves a tab to another workspace only as its one pane, a DAG viewer the roster hides
        // counted too; the workspaces are picked in a second menu at the header's More, which this
        // menu opened from, as the row's menu lists them in place (TabStrip)
        ...(onMoveToWorkspace && appLayout.move && tab && (snapshot?.panes.filter((item) => item.tab_id === target.tab_id).length ?? 0) === 1
          && moveDestinations(snapshot?.workspaces ?? [], target, target.workspace_id).length > 0
          ? [{ id: "move-workspace", label: t("Move to workspace…"), icon: FolderInput, disabled: watching, run: () => {
            const anchor = document.querySelector<HTMLElement>(".header-more-button") ?? canvas.current;
            if (anchor) setMovingTab({ tab, anchor });
          } }] : []),
        ...(onNewTab && !tabsInHeader && (!headInMore || rowHidden) ? [{ id: "new-agent-tab", label: t("New tab with agent…"), icon: Bot, disabled: watching, run: onNewTab }] : []),
        ...(!appLayout.rename || !tab ? [] : [{ id: "rename-tab", label: t("Rename tab"), icon: Pencil, disabled: watching, run: () => setRenamingTab(tab) }]),
        ...(tab && !tabLocked(tab.tab_id) ? [{ id: "close-tab", label: t("Close tab"), icon: X, danger: true, disabled: watching, run: () => setClosingTab(tab) }] : []),
      ],
    };
  };
  const itemsFor: PaneActions = (target, { counted = true, includeTabRow = false } = {}) => {
    const use: MenuUse = (name) => { if (counted) tally(() => usageCounters.paneUse(name, machineId)); };
    const tabs = snapshot?.tabs.filter((tab) => tab.workspace_id === target.workspace_id).length ?? 0;
    if (!includeTabRow && !tabRowHidden(cramped, tabs, tabsInHeader)) return paneItemsFor(target, use);
    const row = rowItems(target);
    // a one-pane-at-a-time canvas omits split and zoom, but keeps unzoom to free the other panes
    const own = paneItemsFor(target, use).filter((item) => !narrow || (item.id === "zoom" ? layout?.zoomed : item.id !== "split-right" && item.id !== "split-down" && item.id !== "bring-pane"));
    return [row.panes, own, row.tab].filter((group) => group.length > 0)
      .flatMap((group, at) => at === 0 ? group : group.map((item, index) => index === 0 ? { ...item, divider: true } : item));
  };
  const paneItemsFor = (target: HerdrPane, use: MenuUse): RowMenuItem[] => {
    const search = onSearchConversation?.(target) ?? null;
    return [
      ...(search ? [{ id: "search-conversation", label: t("Search conversation"), icon: TextSearch, run: search }] : []),
      ...layoutItems(target, use),
      ...(mirrored || wideGrid.has(wideGridKey(machineId, target.pane_id)) ? [{ id: "mirror-width", label: t(mirrorWraps ? "Original width" : "Wrap to screen"),
        icon: mirrorWraps ? MoveHorizontal : TextWrap,
        run: () => updateSettings(settings.terminalDisplayMode === "fit"
          ? { terminalMirrorWrap: !mirrorWraps }
          : { terminalDisplayMode: mirrorWraps ? "original" : "wrap" }) }] : []),
      ...(onRecoverUnsent && paneLifetimes.unsent().length > 0 ? [{ id: "recover-unsent", label: t("Recover unsent text"), icon: ArchiveRestore, run: () => onRecoverUnsent(target) }] : []),
      ...(paneLocked(target.pane_id)
        ? [{ id: "unlock", label: t("Unlock agent"), icon: LockOpen, disabled: watching, run: () => {
          const key = sidebarPinKey(machineId, target.pane_id);
          updateSettings(({ lockedAgents }) => ({ lockedAgents: lockedAgents.filter((held) => held !== key) }));
        } }]
        : [{ id: "close", label: t("Close pane"), icon: X, danger: true, run: () => { use("close_pane_by_menu"); requestClose(target); } }]),
    ];
  };
  const items = target ? itemsFor(target) : [];
  const published = useRef<{ ref: MutableRefObject<PaneActions | null>; items: PaneActions } | null>(null);
  if (actionsRef) { actionsRef.current = itemsFor; published.current = { ref: actionsRef, items: itemsFor }; }
  useEffect(() => () => {
    const last = published.current;
    if (last && last.ref.current === last.items) last.ref.current = null;
  }, []);

  const pendingLayout = layout
    ? pendingSplits.reduce((projected, entry) => {
        if (entry.tabId !== layout.tab_id || entry.topology !== topology) return projected;
        if (activePreview && activePreview.topology === topology && activePreview.splitId === entry.splitId) return projected;
        return previewSplitLayout(projected, entry.splitId, entry.ratio);
      }, layout)
    : null;
  const activeLayout = pendingLayout && activePreview && activePreview.topology === topology
    ? previewSplitLayout(pendingLayout, activePreview.splitId, activePreview.ratio)
    : pendingLayout;

  const enqueueSplitWrite = (task: Pick<SplitWriteTask, "owner" | "tabId" | "splitId" | "path" | "ratio" | "topology">): void => {
    const key = `${machineId}:${task.tabId}:${task.splitId}`;
    const priorFromQueue = scheduleSplitWrite(key, {
      ...task,
      send: api.setSplitRatio,
      canDispatch: () => tabTopology(task.tabId) === task.topology,
      onSuperseded: () => {
        setPendingSplits((prev) => prev.filter((entry) => entry.owner !== task.owner));
      },
      onSettled: () => {
        const liveRatio = latestLayouts.current
          .find((item) => item.tab_id === task.tabId)
          ?.splits.find((split) => split.id === task.splitId)?.ratio ?? null;
        setPendingSplits((prev) => prev.flatMap((entry) => {
          if (entry.owner !== task.owner) return [entry];
          if (liveRatio !== null && Math.abs(liveRatio - entry.ratio) < 1e-3) return [];
          return [{ ...entry, resolved: true, baseAfterResolve: liveRatio }];
        }));
        if (alive.current) onChanged();
      },
      onFailed: (reason) => {
        setPendingSplits((prev) => prev.filter((entry) => entry.owner !== task.owner));
        if (latest.current.tabId === task.tabId) fail(reason);
      },
    });
    setPendingSplits((prev) => {
      const priorEntry = prev.find((entry) => entry.tabId === task.tabId && entry.splitId === task.splitId);
      // Carry forward unacknowledged ratios across completed write queues so a delayed snapshot
      // from an earlier resolved POST cannot clear a newer commit's preview.
      const ignoredRatios = [
        ...priorFromQueue,
        ...(priorEntry ? [...priorEntry.ignoredRatios, priorEntry.ratio] : []),
      ];
      return [
        ...prev.filter((entry) => !(entry.tabId === task.tabId && entry.splitId === task.splitId)),
        { owner: task.owner, tabId: task.tabId, splitId: task.splitId, ratio: task.ratio, topology: task.topology, resolved: false, baseAfterResolve: null, ignoredRatios },
      ];
    });
  };

  const commitDrag = (current: Drag): void => {
    setActivePreview((prev) => (prev?.owner === current.owner ? null : prev));
    if (current.cancelled || latest.current.topology !== current.topology) return;
    const ratio = current.latest;
    if (ratio === null || Math.abs(ratio - current.startRatio) < 1e-4) return;
    enqueueSplitWrite({
      owner: current.owner,
      tabId: current.layout.tab_id,
      splitId: current.split.id,
      path: current.path,
      ratio,
      topology: current.topology,
    });
  };
  const startDrag = (event: PointerEvent<HTMLDivElement>, item: PaneLayoutSplit): void => {
    const path = splitPath(item.id);
    if (event.button !== 0 || drag.current !== null || !activeLayout || !canvas.current || path === null) return;
    event.preventDefault(); event.stopPropagation();
    const element = event.currentTarget;
    element.setPointerCapture(event.pointerId);
    const releaseHold = beginLayoutResize();
    const owner = ++dragSeq.current;
    drag.current = { owner, split: item, layout: activeLayout, path, topology, box: canvas.current.getBoundingClientRect(),
      pointerId: event.pointerId, element, latest: null, done: false, cancelled: false, frame: null,
      startX: event.clientX, startY: event.clientY, startRatio: item.ratio, releaseHold };
    setActivePreview({ owner, splitId: item.id, ratio: item.ratio, topology });
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>, done = false): void => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || current.cancelled) return;
    event.preventDefault(); event.stopPropagation();
    const initial = splitRatioAt(current.split, current.layout, current.box, current.startX, current.startY);
    current.latest = Math.max(0.1, Math.min(0.9, current.startRatio + splitRatioAt(current.split, current.layout, current.box, event.clientX, event.clientY) - initial));
    current.done = done;
    if (done) {
      if (current.frame !== null) { cancelAnimationFrame(current.frame); current.frame = null; }
      if (current.element.isConnected && current.element.hasPointerCapture(event.pointerId)) current.element.releasePointerCapture(event.pointerId);
      drag.current = null;
      commitDrag(current);
      current.releaseHold();
      return;
    }
    if (current.frame === null) {
      current.frame = requestAnimationFrame(() => {
        current.frame = null;
        if (current.cancelled || current.latest === null) return;
        setActivePreview({ owner: current.owner, splitId: current.split.id, ratio: current.latest, topology: current.topology });
      });
    }
  };
  const wholeCells = activeLayout ? layoutCells(activeLayout) : pane ? [{ paneId: pane.pane_id, left: 0, top: 0, width: 100, height: 100, focused: true }] : [];
  // a menu or dialog opened on a tab names it as the snapshot does now: a rename that lands after it opened shows
  const liveTab = (tab: HerdrTab): HerdrTab => snapshot?.tabs.find((entry) => entry.tab_id === tab.tab_id) ?? tab;
  const shownMovingTab = movingTab && liveTab(movingTab.tab);
  const shownClosingTab = closingTab && liveTab(closingTab);
  const shownRenamingTab = renamingTab && liveTab(renamingTab);
  const closingTabPanes = closingTab ? snapshot?.panes.filter((item) => item.tab_id === closingTab.tab_id) ?? [] : [];
  const closingTabWhat = closingTabPanes.length === 1 && closingTabPanes[0] ? displayPaneTitle(closingTabPanes[0]) : t("{n} panes", { n: closingTabPanes.length });
  const alone = soloPane(layout, wholeCells.map((cell) => cell.paneId), selectedPaneId, narrow);
  // a document panel takes its share of its pane's cell while the tab draws every pane; a pane shown alone keeps all of it
  const beside = (owner: HerdrPane): { panel: DocPanel | null; list: PanelList | null } => ({ panel: docPanels.of(machineId, owner), list: docLists ? panelLists.of(machineId, owner) : null });
  const drawnPanels = new Map<string, { owner: HerdrPane; panel: DocPanel | null; list: PanelList | null }>();
  if (renderDocPanel && alone === null) {
    for (const cell of wholeCells) {
      const owner = snapshot?.panes.find((item) => item.pane_id === cell.paneId);
      const held = owner ? beside(owner) : null;
      if (owner && held && (held.panel !== null || held.list !== null)) drawnPanels.set(cell.paneId, { owner, ...held });
    }
  }
  const { cells, panels: panelCells } = besideCells(wholeCells, new Map([...drawnPanels].map(([paneId, { panel }]) => [paneId, panel === null ? "list" : docDrag?.paneId === paneId ? docDrag.ratio : panel.ratio])));
  // a divider that goes while it is dragged (its panel closed in another window, the window turned too narrow for
  // one) hears no pointer up or cancel: the drag ends with it, and the terminals are let to fit again
  const dragLost = docDrag !== null && !drawnPanels.get(docDrag.paneId)?.panel;
  useEffect(() => {
    if (!dragLost) return;
    docDragging.current?.release();
    docDragging.current = null;
    setDocDrag(null);
  }, [dragLost]);
  const tiled = presented && alone === null && !narrow && !draggingSplit && !docDrag && panelCells.length === 0;
  usePaneMotion(canvas, tiled ? tabScope : null, cells);
  const dividersShown = alone === null && appLayout.arrange && (activeLayout?.splits.length ?? 0) > 0;
  useEffect(() => {
    if (!dividersShown) { cancelDragRef.current(); setActivePreview(null); }
  }, [dividersShown]);
  const stacked = alone !== null && !layout?.zoomed;
  const zoomable = appLayout.arrange && !narrow && cells.length > 1;
  for (const cell of cells) lastCells.current.set(cell.paneId, alone === cell.paneId || stacked
    ? { ...cell, left: 0, top: 0, width: 100, height: 100 } : cell);
  const shownIds = new Set(cells.map((cell) => cell.paneId));
  visitedTabs.current = visitPaneTab(visitedTabs.current, presented?.tab_id ?? null,
    new Set(snapshot?.panes.map((item) => item.tab_id) ?? []));
  const watchedTabs = new Set(visitedTabs.current.slice(0, narrowScreen ? 2 : 4));
  const cachedCells = cachedPaneCells(visitedTabs.current, presented?.tab_id ?? null, snapshot?.panes ?? [], lastCells.current, shownIds);
  const cachedIds = new Set(cachedCells.map((cell) => cell.paneId));
  const mounted = [...cells.map((cell) => ({ ...cell, retained: false, cached: false })),
    ...cachedCells.map((cell) => ({ ...cell, retained: retainedIds.includes(cell.paneId), cached: true })),
    ...retainedIds.flatMap((id) => {
    const cell = lastCells.current.get(id);
    return !shownIds.has(id) && !cachedIds.has(id) && cell ? [{ ...cell, retained: true, cached: false }] : [];
  })];
  // React moves a keyed frame whose rank changes, and a moved frame loses the scroll of what it scrolls:
  // a pane keeps its place, and only the frames the tab draws follow the layout's own order
  const mountedCells = orderedPaneCells(paneOrder.current, mounted, shownIds);
  paneOrder.current = mountedCells.map((cell) => cell.paneId);
  const mountedIds = new Set(mountedCells.map((cell) => cell.paneId));
  for (const id of lastCells.current.keys()) if (!mountedIds.has(id)) lastCells.current.delete(id);
  // a panel of a pane kept mounted behind what is drawn (another tab's, or one a zoom covers) stays mounted with it,
  // where it last stood, so coming back finds the document as it was left; so does a list that was shut, with its
  // folders as they were, for as long as its pane stays mounted
  for (const cell of panelCells) lastPanelCells.current.set(cell.paneId, { ...cell, kept: lastPanelCells.current.get(cell.paneId)?.kept === true || drawnPanels.get(cell.paneId)!.list !== null });
  const docFrames = panelCells.map((cell) => ({ cell, ...drawnPanels.get(cell.paneId)!, hidden: false }));
  for (const [paneId, cell] of lastPanelCells.current) {
    if (drawnPanels.has(paneId)) continue;
    const owner = mountedIds.has(paneId) && renderDocPanel ? snapshot?.panes.find((item) => item.pane_id === paneId) : undefined;
    const held = owner ? beside(owner) : null;
    if (owner && held && (held.panel !== null || (docLists && cell.kept))) docFrames.push({ cell, owner, ...held, hidden: true });
    else lastPanelCells.current.delete(paneId);
  }
  const endDocDrag = (): void => {
    const current = docDragging.current;
    if (!current) return;
    docDragging.current = null;
    setDocDrag(null);
    current.release();
  };
  return <PaneSubmitContext.Provider value={submits}><PaneFindContext.Provider value={reportFindBar}><div className={cn("pane-canvas", !pane && presented && "is-pending pointer-events-none")} ref={canvas} aria-busy={!pane && presented ? true : undefined}>
    {cells.length === 0 && renderPane(pane, true, false)}
    {mountedCells.map((cell) => {
      const base = snapshot?.panes.find((item) => item.pane_id === cell.paneId);
      if (!base) return null;
      const offTab = cell.retained || cell.cached;
      const hidden = offTab || (alone !== null && alone !== base.pane_id);
      return <RosterPane key={cell.paneId} machineId={machineId} pane={base} watching={!hidden}>{(item) => {
      const active = !offTab && item.pane_id === selectedPaneId;
      const single = offTab ? cell.width === 100 && cell.height === 100 && !cell.listed : (cells.length === 1 && panelCells.length === 0) || (alone === item.pane_id && !zoomable);
      const zoomedHere = alone === item.pane_id && layout?.zoomed === true;
      const hasFrameHead = !single;
      const hasFindBar = findOpenPanes.has(item.pane_id);
      // Capture contextmenu before xterm focuses its helper textarea; the menu keeps focus on the original pane.
      return <section data-layout-pane={item.pane_id}
        className={`pane-frame${active ? " is-current" : ""}${single ? " is-single" : ""}${hidden ? " is-hidden" : ""}${hasFrameHead ? " has-frame-head" : ""}${hasFindBar ? " has-find-bar" : ""}`}
        aria-label={displayPaneTitle(item)} aria-current={active ? "true" : undefined} aria-hidden={hidden || undefined} inert={hidden || undefined} tabIndex={-1}
        style={!offTab && (alone === item.pane_id || stacked) ? paneCardStyle(0, 0, 100, 100)
          : cell.listed ? besideListStyle(cell) : paneCardStyle(cell.left, cell.top, cell.width, cell.height)}
        // a menu asked for from the keyboard (Shift+F10, the Menu key) comes with no pointer: the last touch is not it
        onKeyDownCapture={() => { touchPress.current = false; }}
        onPointerDownCapture={(event) => {
          touchPress.current = event.pointerType === "touch" || event.pointerType === "pen";
          if (event.button === 0 && !paneContextPress(event, apple) && !active) {
            onSelect(item.pane_id, false);
            keepPressedButtonClick(event, pressedButton);
          }
          const element = event.target instanceof Element ? event.target : null;
          const titleOrFrame = element?.closest(".pane-frame-head") || element === event.currentTarget;
          if (event.button === 0 && !paneContextPress(event, apple) && !coarse && titleOrFrame && !element?.closest("button")) {
            // Cancelling pointerdown also cancels the title's native mouse drag.
            // A click focuses below; a drag suppresses that click.
            if (onOpenInHalf && element?.closest(".pane-frame-head")) return;
            event.preventDefault();
            const frame = event.currentTarget;
            paneInput(frame)?.focus({ preventScroll: true });
          }
        }}
        onDropCapture={() => { if (!active) onSelect(item.pane_id, false); }}
        onFocusCapture={(event) => { if (!active && event.currentTarget.contains(event.target)) onSelect(item.pane_id, false); }}
        onMouseDownCapture={(event) => {
          if (paneContextPress(event, apple) && !paneFieldTarget(event.target)) { event.preventDefault(); event.stopPropagation(); }
        }}
        onMouseUpCapture={(event) => {
          if (paneContextPress(event, apple) && !paneFieldTarget(event.target)) { event.preventDefault(); event.stopPropagation(); }
        }}
        onContextMenuCapture={(event) => context(event, item)}>
        {hasFrameHead && <div className="pane-frame-head" draggable={onOpenInHalf !== undefined && !coarse}
          onDragStart={(event: DragEvent<HTMLDivElement>) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData(PANE_DRAG_TYPE, paneDragData({ machineId, paneId: item.pane_id }));
          }}>
          <span className="pane-frame-title" role={active && !offTab ? "heading" : undefined} aria-level={active && !offTab ? 2 : undefined}><span role="button" tabIndex={0} onClick={(event) => {
            // a tap would raise the on-screen keyboard over the pane it only meant to pick
            if (!coarse && !paneContextPress(event, apple)) paneInput(event.currentTarget.closest(".pane-frame"))?.focus({ preventScroll: true });
          }} onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            paneInput(event.currentTarget.closest(".pane-frame"))?.focus({ preventScroll: true });
          }}>{displayPaneTitle(item)}</span></span>
          <button type="button" className="icon-button pane-frame-menu" aria-label={t("Pane actions for {name}", { name: displayPaneTitle(item) })} title={t("Pane actions for {name}", { name: displayPaneTitle(item) })} aria-haspopup={popup} aria-expanded={menu?.paneId === item.pane_id}
            onClick={(event) => showMenu(item, event.currentTarget)}><Ellipsis aria-hidden="true" /></button>
          {zoomable && !offTab && <button type="button" className="icon-button pane-frame-zoom" aria-label={t(zoomedHere ? "Unzoom pane" : "Zoom pane")} title={t(zoomedHere ? "Unzoom pane" : "Zoom pane")}
            onClick={(event) => { zoom(item); if (event.detail > 0) paneInput(event.currentTarget.closest(".pane-frame"))?.focus({ preventScroll: true }); }}>{zoomedHere ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}</button>}
          {zoomable && !offTab && !paneLocked(item.pane_id) && <button type="button" className="icon-button pane-frame-close" aria-label={t("Close pane")} title={t("Close pane")} disabled={watching}
            // Safari focuses no button a click pressed: focused here, it is the confirmation's opener, which Cancel and Escape hand back to
            // a double click's second press may land on the neighbour that took this corner: only a first press closes
            onClick={(event) => { if (event.detail > 1) return; event.currentTarget.focus({ preventScroll: true }); tally(() => usageCounters.paneUse("close_pane_by_button", machineId)); requestClose(item); }}><X aria-hidden="true" /></button>}
        </div>}
        <div className="pane-frame-body relative flex-1 min-w-0 min-h-0"><PaneCachedContext.Provider value={cell.cached && !cell.retained}><PaneWatchedContext.Provider value={cell.cached && !cell.retained && watchedTabs.has(item.tab_id)}><PanePresentedContext.Provider value={!offTab}><PaneShownContext.Provider value={!hidden}>{renderPane(item, active, alone === null && (cells.length > 1 || panelCells.length > 0))}</PaneShownContext.Provider></PanePresentedContext.Provider></PaneWatchedContext.Provider></PaneCachedContext.Provider></div>
      </section>;
      }}</RosterPane>;
    })}
    {renderDocPanel && docFrames.map(({ cell, owner, panel, list, hidden }) => <section key={`docs:${cell.paneId}`} data-doc-panel={cell.paneId}
      className={cn("doc-panel", hidden && "is-hidden")} aria-hidden={hidden || undefined} inert={hidden || undefined}
      style={cell.listed ? listAloneStyle(cell) : paneCardStyle(cell.left, cell.top, cell.width, cell.height)}
      onPointerDownCapture={(event) => { if (event.button === 0 && !paneContextPress(event, apple) && owner.pane_id !== selectedPaneId) onSelect(owner.pane_id, false); }}>
      {renderDocPanel(owner, panel, !hidden, list)}
    </section>)}
    {panelCells.map((cell) => {
      const found = drawnPanels.get(cell.paneId);
      const rest = cells.find((item) => item.paneId === cell.paneId);
      if (!found?.panel || !rest) return null;
      const { owner, panel } = found;
      const ratio = docDrag?.paneId === cell.paneId ? docDrag.ratio : panel.ratio;
      return <div key={`docs-divider:${cell.paneId}`} role="separator" tabIndex={0} aria-label={t("Resize split")} aria-orientation="vertical"
        aria-valuemin={Math.round(MIN_DOC_RATIO * 100)} aria-valuemax={Math.round(MAX_DOC_RATIO * 100)} aria-valuenow={Math.round(ratio * 100)}
        className="pane-divider is-vertical doc-panel-divider" style={{ left: `${cell.left}%`, top: `${cell.top}%`, height: `${cell.height}%` }}
        onPointerDown={(event) => {
          if (event.button !== 0 || docDragging.current !== null || !canvas.current) return;
          event.preventDefault(); event.stopPropagation();
          const box = canvas.current.getBoundingClientRect();
          event.currentTarget.setPointerCapture(event.pointerId);
          docDragging.current = { paneId: cell.paneId, pointerId: event.pointerId, left: box.left + box.width * rest.left / 100, width: box.width * (rest.width + cell.width) / 100, ratio, release: beginLayoutResize() };
          setDocDrag({ paneId: cell.paneId, ratio });
        }}
        onPointerMove={(event) => {
          const current = docDragging.current;
          if (!current || current.pointerId !== event.pointerId) return;
          current.ratio = clampDocRatio((event.clientX - current.left) / Math.max(1, current.width));
          setDocDrag({ paneId: current.paneId, ratio: current.ratio });
        }}
        onPointerUp={(event) => {
          const current = docDragging.current;
          if (!current || current.pointerId !== event.pointerId) return;
          docPanels.resize(machineId, owner, current.ratio);
          endDocDrag();
        }}
        onPointerCancel={endDocDrag} onLostPointerCapture={endDocDrag}
        onKeyDown={(event) => {
          const step = event.key === "ArrowLeft" ? -DOC_RATIO_STEP : event.key === "ArrowRight" ? DOC_RATIO_STEP : 0;
          if (!step || docDragging.current !== null) return;
          event.preventDefault(); event.stopPropagation();
          docPanels.resize(machineId, owner, panel.ratio + step);
        }} />;
    })}
    {dividersShown && activeLayout?.splits.map((item) => {
      const vertical = item.direction === "right";
      const path = splitPath(item.id);
      if (path === null) return null;
      const area = activeLayout.area;
      const left = ((item.rect.x - area.x + (vertical ? item.rect.width * item.ratio : 0)) / Math.max(1, area.width)) * 100;
      const top = ((item.rect.y - area.y + (vertical ? 0 : item.rect.height * item.ratio)) / Math.max(1, area.height)) * 100;
      return <div key={item.id} role="separator" tabIndex={0} aria-label={t("Resize split")}
        aria-orientation={vertical ? "vertical" : "horizontal"} aria-valuemin={10} aria-valuemax={90} aria-valuenow={Math.round(item.ratio * 100)}
        className={`pane-divider ${vertical ? "is-vertical" : "is-horizontal"}`}
        style={vertical ? { left: `${left}%`, top: `${top}%`, height: `${item.rect.height / area.height * 100}%` }
          : { left: `${left}%`, top: `${top}%`, width: `${item.rect.width / area.width * 100}%` }}
        onPointerDown={(event) => startDrag(event, item)} onPointerMove={(event) => moveDrag(event)} onPointerUp={(event) => moveDrag(event, true)}
        onPointerCancel={(event) => { if (drag.current?.pointerId === event.pointerId) cancelDrag(); }}
        onLostPointerCapture={(event) => { if (drag.current && drag.current.pointerId === event.pointerId && !drag.current.done) cancelDrag(); }}
        onKeyDown={(event) => {
          const step = event.key === (vertical ? "ArrowLeft" : "ArrowUp") ? -0.05 : event.key === (vertical ? "ArrowRight" : "ArrowDown") ? 0.05 : 0;
          if (!step || drag.current !== null) return;
          event.preventDefault(); event.stopPropagation();
          const nextRatio = Math.max(0.1, Math.min(0.9, item.ratio + step));
          if (Math.abs(nextRatio - item.ratio) < 1e-4) return;
          enqueueSplitWrite({
            owner: ++dragSeq.current,
            tabId: activeLayout.tab_id,
            splitId: item.id,
            path,
            ratio: nextRatio,
            topology,
          });
        }} />;
    })}
    {error && <div className="pane-canvas-error absolute z-[var(--z-modal)] top-[var(--space-2)] right-[var(--space-2)] max-w-[min(30rem,90%)] p-[var(--space-2)] bg-elevated text-status-blocked border-[length:var(--hairline)] border-solid border-border" role="alert">{error.message}{error.detail !== null && <><br /><code>{error.detail}</code></>}<Button variant="icon" className="[@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]" aria-label={t("Dismiss")} onClick={() => setError(null)}><X /></Button></div>}
    {menu && target && <RowMenu anchor={menu.anchor} point={menu.point} restoreFocusTo={menu.previousFocus} title={t("Pane actions for {name}", { name: displayPaneTitle(target) })}
        header={<span className={MENU_TARGET}>{displayPaneTitle(target)}</span>} items={items} onClose={closeMenu} />}
    {renaming && <RenameDialog title={`${t("Rename pane")} · ${displayPaneTitle(renaming)}`} field={t("Pane name")} initial={renameDrafts.current.get(`pane:${renaming.pane_id}`) ?? renaming.label ?? ""} placeholder={displayPaneTitle(renaming)} maxLength={80}
      onDraft={(value) => renameDrafts.current.set(`pane:${renaming.pane_id}`, value)}
      onClose={() => setRenaming(null)}
      onCancel={() => { renameDrafts.current.delete(`pane:${renaming.pane_id}`); setRenaming(null); }}
      onSave={async (label) => { await api.renamePane(renaming.pane_id, label); renameDrafts.current.delete(`pane:${renaming.pane_id}`); onChanged(); }} />}
    {renamingTab && shownRenamingTab && <RenameDialog title={`${t("Rename tab")} · ${tabLabel(shownRenamingTab, t, 1)}`} field={t("Tab name")} initial={renameDrafts.current.get(`tab:${renamingTab.tab_id}`) ?? customTabLabel(shownRenamingTab, 1) ?? ""} placeholder={tabLabel(shownRenamingTab, t, 1)} maxLength={MAX_LABEL_CHARS} required={t("A tab needs a name.")}
      onDraft={(value) => renameDrafts.current.set(`tab:${renamingTab.tab_id}`, value)}
      onClose={() => setRenamingTab(null)}
      onCancel={() => { renameDrafts.current.delete(`tab:${renamingTab.tab_id}`); setRenamingTab(null); }}
      onSave={async (label) => { await api.renameTab(renamingTab.tab_id, label); renameDrafts.current.delete(`tab:${renamingTab.tab_id}`); onChanged(); }} />}
    {movingTab && shownMovingTab && <RowMenu anchor={movingTab.anchor} title={t("Move {tab} to", { tab: tabLabel(shownMovingTab, t, 1) })} align="start" onClose={() => setMovingTab(null)}
      items={moveDestinations(snapshot?.workspaces ?? [], snapshot?.panes.find((item) => item.tab_id === movingTab.tab.tab_id), shownMovingTab.workspace_id).map((entry): RowMenuItem => ({
        id: `workspace:${entry.workspace_id}`, label: entry.label, icon: Folder, run: () => {
          const tabId = latest.current.tabId;
          setError(null);
          void onMoveToWorkspace?.(movingTab.tab.tab_id, entry.workspace_id).catch((reason: unknown) => {
            if (alive.current && latest.current.tabId === tabId) setError({ message: routeMissing(reason) ? t("This PC's bridge does not offer this yet") : t("Move failed: {reason}", { reason: userErrorMessage(reason).message }), detail: null });
          });
        },
      }))} />}
    {bringing && <RowMenu anchor={bringing.anchor} point={bringing.point} title={t("Bring a pane right of {name}", { name: displayPaneTitle(bringing.target) })} align="start" onClose={() => setBringing(null)}
      header={<span className={MENU_TARGET}>{t("Bring a pane right of {name}", { name: displayPaneTitle(bringing.target) })}</span>}
      items={broughtFrom(bringing.target).map((item): RowMenuItem => ({
        id: `bring:${item.pane_id}`, label: displayPaneTitle(item), hint: placeOf(item, bringing.target), icon: Terminal,
        glyph: item.agent ? <AgentMark agent={item.agent} size={16} /> : undefined, run: () => bring(item, bringing.target),
      }))} />}
    {closingTab && shownClosingTab && <ConfirmDialog title={t("Close tab {name}?", { name: tabLabel(shownClosingTab, t, 1) })}
      body={t("Closes {name}. It is the last tab of {workspace}: the workspace closes with it, and the agents and shells in it stop.", { name: closingTabWhat, workspace: snapshot?.workspaces.find((entry) => entry.workspace_id === shownClosingTab.workspace_id)?.label ?? "" })}
      confirmLabel={t("Close tab")} onClose={() => setClosingTab(null)}
      onConfirm={() => {
        const target = closingTab;
        setClosingTab(null);
        closeTabOptimistic(target);
      }} />}
    {closing && <ConfirmDialog title={t("Close pane {name}?", { name: displayPaneTitle(closing) })}
      body={endsPinnedTab(closing) && !lastInWorkspace(closing)
        ? t("The pane's running processes will stop. It is the last pane of a pinned tab, which closes with it.")
        : t("The pane's running processes will stop. Closing its last pane also closes the workspace.")}
      confirmLabel={t("Close pane")} onClose={() => setClosing(null)} onConfirm={() => { const target = closing; setClosing(null); closePaneOptimistic(target); }} />}
  </div></PaneFindContext.Provider></PaneSubmitContext.Provider>;
}

function RenameDialog({ title, field, initial, placeholder, maxLength, required, onDraft, onClose, onCancel, onSave }: { title: string; field: string; initial: string; placeholder?: string; maxLength: number; required?: string; onDraft?: (value: string) => void; onClose: () => void; onCancel?: () => void; onSave: (label: string) => Promise<void> }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UserError | null>(null);
  return (
    <UiDialog open onClose={onClose} busy={busy} aria-label={title} initialFocus={input}>
      <form
        className="pane-rename-form flex min-h-0 flex-1 flex-col gap-[var(--space-3)]"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          if (required !== undefined && value.trim() === "") { setError({ message: required, detail: null }); return; }
          setBusy(true);
          void onSave(value.trim()).then(onClose, (reason) => { setError(userErrorMessage(reason)); setBusy(false); });
        }}
      >
        <UiDialogHeader><UiDialogTitle>{title}</UiDialogTitle></UiDialogHeader>
        <UiDialogBody>
          <label className="field mb-0">
            <span className="field-label">{field}</span>
            <input
              ref={input}
              className="input [@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]"
              value={value}
              placeholder={placeholder}
              disabled={busy}
              maxLength={maxLength}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => { setValue(event.target.value); onDraft?.(event.target.value); }}
            />
          </label>
          {error && <p role="alert">{error.message}{error.detail !== null && <><br /><code>{error.detail}</code></>}</p>}
        </UiDialogBody>
        <UiDialogFooter>
          <Button className="[@media(pointer:coarse)]:min-h-[var(--touch-target)]" disabled={busy} onClick={onCancel ?? onClose}>{t("Cancel")}</Button>
          <Button variant="primary" type="submit" className="[@media(pointer:coarse)]:min-h-[var(--touch-target)]" disabled={busy}>{t("Save")}</Button>
        </UiDialogFooter>
      </form>
    </UiDialog>
  );
}
