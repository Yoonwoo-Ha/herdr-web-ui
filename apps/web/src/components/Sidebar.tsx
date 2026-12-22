import { tally, usageCounters } from "../lib/usageCounters.ts";
import { Fragment, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent } from "react";
import { Bot, ChevronDown, ChevronRight, Ellipsis, Folder, FolderOpen, GitBranch, History, Pencil, Pin, PinOff, Plus, Terminal, Trash2, X } from "lucide-react";

import "./Sidebar.css";

import type { HerdrWorkspaceWorktree, PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { paneTitle } from "../../../../packages/protocol/notify-policy.ts";
import { MAX_LABEL_CHARS } from "../../../../packages/protocol/labels.ts";
import { moveDestinations, renamesWorkspace } from "../lib/layoutTargets.ts";
import { useAppLayout, useMachineApi, useMachineId, useReorderCoordinator } from "../lib/machineContext.tsx";
import { PanePressContext } from "../lib/paneSubmitContext.ts";
import { usePaneLocked } from "../lib/paneLocks.ts";
import type { AppActions } from "../lib/actions.ts";
import { rollupStatus } from "../lib/status.ts";
import { AgentMark } from "./AgentMark.tsx";
import { CollieFace } from "./CollieFace.tsx";
import { collieOffer, shownCollies } from "../lib/collie.ts";
import { WorkspaceFavicon } from "./WorkspaceFavicon.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { agentTabMenuItems, agentTabMoveItems } from "./agentTabMenu.ts";
import { RowMenu, type RowMenuItem } from "./RowMenu.tsx";
import { WorktreeDialog, type WorktreeDialogMode } from "./WorktreeDialog.tsx";
import { focusWorkspaceListToggle } from "../lib/focus.ts";
import { folderName, isHomeTitle, unsaidLine } from "../lib/paneName.ts";
import { useT } from "../lib/i18n.ts";
import { userErrorMessage } from "../lib/userError.ts";
import { RosterPane, RosterPanes, useRosterStore } from "../lib/rosterStore.ts";
import { rosterPanes } from "../lib/dagPane.ts";
import { useSidebarStatus } from "../lib/sidebarActivity.tsx";
import { filterWorkspaceGroups, machineFilter } from "../lib/sidebarFilter.ts";
import { useSidebarFilter } from "../lib/sidebarFilterContext.ts";
import { showsWorkspaceTree } from "../lib/settings.ts";
import { shallowEqual, useSettingsSelector } from "../lib/settingsSelectors.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { useWorktreeBranches } from "../lib/useWorktreeBranches.ts";
import { useSessionHistoryOffered } from "../lib/useSessionHistoryOffered.ts";
import { useRepositoryWorkspaces } from "../lib/repositoryWorkspaces.ts";
import { watchTouchReorder } from "../lib/touchReorder.ts";
import { isBackgroundWorkspace, placeBlock, splitBackgroundGroups, workspaceMoves, worktreeGroups as groupWorktrees } from "../lib/workspaceOrder.ts";
import { worktreeLabel } from "../lib/worktreeName.ts";
import { lastViewedPane, rememberViewedPane } from "../lib/lastViewedPane.ts";
import { agentTabName, paneMark, sidebarAgents, workspaceAgentLabels, type SidebarAgent } from "../lib/sidebarAgents.ts";
import { shownTabLabels, subscribeTabLabels } from "../lib/tabLabels.ts";
import { customTabLabel, hasAgentConversationTitle, learnedAgentTitle } from "../lib/tabName.ts";
import { PANE_DRAG_TYPE, paneDragData } from "../lib/split.ts";
import { paneDrag } from "../lib/paneDrag.ts";
import { publishWorkspaceRows, workspaceRows } from "../lib/adjacentTarget.ts";
import { currentSidebarPins, pinnedGroupIds, pinnedWorkspaceIds, pruneWorkspacePins, reorderWorkspacePins, setSidebarPins, splitPinnedGroups, subscribeSidebarPins, toggleSidebarPin, workspacePinKey, type WorkspaceGroup } from "../lib/sidebarPins.ts";
import { worktreeCollapsedKey, storedWorktreeCollapsed, agentsFoldKey, storedAgentsFolded, backgroundFoldKey, storedBackgroundFolded, displayPaneTitle, RestoreErrorBadge, StatusBadge, BackgroundBadge, PlanBadge, ContextBadge, compactWorktreeName, sameName, compactBranch, onRowContextMenu } from "./SidebarParts.tsx";
import { paneAfterClose } from "../lib/paneAfterClose.ts";
import { optimisticRoster, useOptimisticSnapshot } from "../lib/optimisticRoster.ts";
import { invalidateWorktreeListing, prefetchAgentKinds, prefetchWorktreeListing } from "../lib/dialogCache.ts";
import { EMPTY_AGENTS, EMPTY_PANES, EMPTY_TABS, indexAgentsByWorkspace, indexPaneCountByTab, indexPanesByWorkspace, indexTabsByWorkspace } from "../lib/sidebarIndex.ts";
import { cancelHoverPrefetch, immediatePanePrefetch, scheduleHoverPrefetch, warmPaneSwitch } from "../lib/hoverPrefetch.ts";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { indexPrsByWorkspace, useMachinePullRequests, useSidebarPullRequestsContext } from "../lib/useSidebarPullRequests.ts";
import { WorkspacePrBadge } from "./WorkspacePrBadge.tsx";

const FILTER_NOTE_CLASS = badgeClasses("sidebar-filter-note flex-none", { tone: "neutral", radius: "sm" });
const PANE_META_CLASS = "sidebar-pane-meta absolute inset-y-0 right-0 inline-flex items-center justify-center flex-none w-[var(--space-6)] [&>.sidebar-status]:basis-full [&>.sidebar-status]:w-full";
const INLINE_ERROR_CLASS = "sidebar-inline-error m-0 pt-[var(--space-1)] pr-[var(--space-2)] pb-[var(--space-2)] pl-[var(--side-box)] text-status-blocked text-xs [overflow-wrap:anywhere]";
const PINNED_LABEL_CLASS = "sidebar-pinned-label flex items-center mt-[var(--space-1)] mx-0 mb-[var(--space-1)] px-[var(--space-2)] text-text-dim text-meta font-[var(--fw-semibold)] tracking-[var(--tracking-caps)] leading-[var(--lh-tight)] uppercase pointer-events-none";
const PINNED_LABEL_SPAN_CLASS = "inline-flex items-center gap-[var(--space-1)] [&_svg]:flex-none [&_svg]:w-[1em] [&_svg]:h-[1em]";
const PINNED_LIST_CLASS = "sidebar-pinned p-[var(--space-1)] rounded-lg bg-surface-well contrast-more:border contrast-more:border-border-contrast [&+ul]:mt-[var(--space-2)]";
const WORKSPACE_LIST_CLASS = "workspace-list m-0 p-0 list-none";
const FILTER_DIM_TEXT = "[.machine-group:not(.is-offline)_&]:text-text-dim";
const FILTER_DIM_MARK = "[.machine-group:not(.is-offline)_&]:text-text-dim [.machine-group:not(.is-offline)_&_.agent-mark]:text-text-dim";
const DROP_BEFORE_CLASS = "[box-shadow:inset_0_calc(2*var(--hairline))_0_var(--accent)]";
const DROP_AFTER_CLASS = "[box-shadow:inset_0_calc(-2*var(--hairline))_0_var(--accent)]";

const ERROR_NOTE_MS = 5000;

export { paneTitle };

interface InlineError {
  workspaceId?: string | undefined;
  message: string;
  detail: string | null;
}

/** `workspaces`: Move to workspace… turned the menu into its second level, the workspaces the tab can go to */
interface AgentMenuState { anchor: HTMLElement; point?: { x: number; y: number } | undefined; previousFocus?: HTMLElement | null | undefined; paneId: string; title: string; place: string | null; workspaces?: boolean }
interface MenuState { anchor: HTMLElement; point?: { x: number; y: number } | undefined; previousFocus?: HTMLElement | null | undefined; workspace: WorkspaceInfo; title: string; place: string }
/**
 * What a close takes, read from a roster: the workspace, with a group close the repository's other
 * workspaces as herdr finds them when it closes, and every pane in them by id.
 */
interface CloseScope { workspaceId: string; group: boolean; workspaces: string[]; panes: string[] }

function closeScope(shown: SessionSnapshot | null, workspaceId: string, group: boolean): CloseScope | null {
  const head = shown?.workspaces.find((candidate) => candidate.workspace_id === workspaceId);
  if (!shown || !head) return null;
  const repoKey = head.worktree?.repo_key;
  const others = group && repoKey !== undefined ? shown.workspaces.filter((candidate) => candidate.workspace_id !== workspaceId && candidate.worktree?.repo_key === repoKey) : [];
  const workspaces = [workspaceId, ...others.map((candidate) => candidate.workspace_id)].sort();
  const panes = shown.panes.filter((pane) => workspaces.includes(pane.workspace_id)).map((pane) => pane.pane_id).sort();
  return { workspaceId, group, workspaces, panes };
}

interface ConfirmState { title: string; body: string; action?: string; run: () => void | Promise<void>;
  closes?: CloseScope | undefined; escalation?: { label: string; code: string; run: () => void | Promise<void> } }

export interface SidebarProps {
  snapshot: SessionSnapshot | null;
  online: boolean;
  selectedPaneId: string | null;
  actions: AppActions;
  /** this device only watches: the row's menu offers no earlier sessions, which the server refuses it */
  watching?: boolean | undefined;
  /** an agent row's own items (Pin, Lock, named groups, Mute alerts), from the state the Agents list changes too (agentOwnMenu.ts) */
  agentOwnItems?: (paneId: string) => RowMenuItem[];
}

export const Sidebar = memo(function Sidebar({ snapshot: rawSnapshot, online, selectedPaneId, actions, watching = false, agentOwnItems }: SidebarProps) {
  const t = useT();
  const { twoLine, agentTree, backgroundApart, autoTabNames, sidebarContext, collie } = useSettingsSelector(
    (s) => ({
      collie: s.collie,
      twoLine: s.sidebarRows === "two",
      agentTree: showsWorkspaceTree(s),
      backgroundApart: s.sidebarBackgroundWorkspaces,
      autoTabNames: s.autoTabNames,
      sidebarContext: s.sidebarContext,
    }),
    shallowEqual,
  );
  const firstLines = useSyncExternalStore(subscribeTabLabels, shownTabLabels, shownTabLabels);
  const machineId = useMachineId();
  const snapshot = useOptimisticSnapshot(machineId, rawSnapshot);
  const pressPane = useContext(PanePressContext);
  const collies = shownCollies({ collie }, snapshot);
  // what the PC's herdr answers for its workspaces (lib/machineContext.tsx): herdr-core has no worktrees, and
  // renames and reorders them only where Ovis keeps its layout
  const { rename: renameOffered, move: moveOffered, arrange, worktrees: worktreesOffered } = useAppLayout();
  const sidebarStatus = useSidebarStatus();
  const store = useRosterStore();
  const { closeWorkspace, fetchAgentKinds, listWorktrees, moveWorkspace, readWorktreeInventory, removeWorktree, renameWorkspace } = useMachineApi();
  const historyOffered = useSessionHistoryOffered(online);
  const loadingWords = useAnnouncedText(snapshot ? null : t("Loading workspaces…"));
  const { repositoryWorkspaces, notCheckout } = useRepositoryWorkspaces({ machineId, snapshot, online, watching, offered: worktreesOffered, listWorktrees, readWorktreeInventory });
  const { branches, rememberOpened } = useWorktreeBranches(snapshot, online, true, repositoryWorkspaces, watching, notCheckout);
  const { filter, reportBranches } = useSidebarFilter();
  const prContext = useSidebarPullRequestsContext();
  const workspacePrSignature = useMemo(
    () => (snapshot?.workspaces ?? []).map((workspace) => `${workspace.workspace_id}:${workspace.worktree?.checkout_path ?? ""}`).join("|"),
    [snapshot],
  );
  const machinePrData = useMachinePullRequests(machineId, online && prContext !== null, workspacePrSignature);
  const prByWorkspace = useMemo(() => indexPrsByWorkspace(machinePrData), [machinePrData]);
  const filtered = machineFilter(filter, machineId);
  useEffect(() => {
    reportBranches(machineId, new Map([...branches].flatMap(([id, known]) => known.branch ? [[id, known.branch] as const] : [])));
  }, [branches, machineId, reportBranches]);
  const [filterFolds, setFilterFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const filtering = filtered !== null;
  const [backgroundCollapsed, setBackgroundCollapsed] = useState(() => storedBackgroundFolded(machineId));
  const [backgroundFilterFold, setBackgroundFilterFold] = useState<boolean | null>(null);
  useEffect(() => {
    if (filtering) return;
    setFilterFolds((current) => current.size === 0 ? current : new Map());
    setBackgroundFilterFold(null);
  }, [filtering]);
  const backgroundFolded = filtering ? backgroundFilterFold ?? false : backgroundCollapsed;
  const toggleBackground = (): void => {
    if (filtering) { setBackgroundFilterFold(!backgroundFolded); return; }
    setBackgroundCollapsed(!backgroundCollapsed);
    try { localStorage.setItem(backgroundFoldKey(machineId), backgroundCollapsed ? "0" : "1"); } catch { /* storage denied: this page keeps it */ }
  };
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  // a workspace holding a locked pinned agent (lib/paneLocks.ts) is closed or deleted from no menu here
  const paneLocked = usePaneLocked(machineId);
  const holdsLock = (workspaceIds: readonly string[]): boolean => snapshot?.panes.some((pane) => workspaceIds.includes(pane.workspace_id) && paneLocked(pane.pane_id)) === true;
  // a close goes only over what the user agreed to: read again at each render, the one a confirm's click lands
  // in too, and any workspace or pane come or gone, or a lock landed (from another browser), takes the
  // confirmation away unsent
  const stillAgreed = (agreed: CloseScope): boolean => {
    const now = closeScope(snapshot, agreed.workspaceId, agreed.group);
    return now !== null && JSON.stringify([now.workspaces, now.panes]) === JSON.stringify([agreed.workspaces, agreed.panes]) && !holdsLock(now.workspaces);
  };
  if (confirm?.closes && !stillAgreed(confirm.closes)) setConfirm(null);
  const [worktreeDialog, setWorktreeDialog] = useState<{ mode: WorktreeDialogMode; workspace: WorkspaceInfo } | null>(null);
  // worktrees are not offered to a watching device: one open when this device turns into one closes
  useEffect(() => { if (watching) setWorktreeDialog(null); }, [watching]);
  const [editingWorkspaceId, setEditingWorkspaceId] = useState<string | null>(null);
  const [workspaceLabel, setWorkspaceLabel] = useState("");
  const reorder = useReorderCoordinator();
  const orderVersion = useSyncExternalStore(reorder.subscribe, reorder.version, reorder.version);
  const workspaceOrder = useMemo(() => snapshot ? reorder.order(machineId, snapshot.workspaces.map((workspace) => workspace.workspace_id)) : [],
    [reorder, orderVersion, machineId, snapshot]);
  const [dragWorkspaceId, setDragWorkspaceId] = useState<string | null>(null);
  const [touchDrag, setTouchDrag] = useState<{ source: string; over: string | null } | null>(null);
  const tabDropWorkspaceId = useSyncExternalStore(
    paneDrag.subscribe,
    () => {
      const hit = paneDrag.snapshot()?.workspaceTarget;
      return hit && hit.machineId === machineId ? hit.workspaceId : null;
    },
    () => null,
  );
  // the browser's drag and drop is a mouse's: on a touch screen a long press lifts the row instead
  const coarsePointer = useMediaQuery("(pointer: coarse)");
  const sheet = useMediaQuery(SHEET_QUERY);
  const [inlineError, setInlineError] = useState<InlineError | null>(null);
  const rosterId = useId();
  const workspaceRoot = useRef<HTMLDivElement>(null);
  const revealOpenedWorkspace = useRef<string | null>(null);
  const [collapsedWorktrees, setCollapsedWorktrees] = useState<Set<string>>(() => storedWorktreeCollapsed(machineId, snapshot?.workspaces.flatMap((workspace) => workspace.worktree ? [workspace.worktree.repo_key] : []) ?? []));
  const viewedWorkspaceId = selectedPaneId ? snapshot?.panes.find((pane) => pane.pane_id === selectedPaneId)?.workspace_id : undefined;
  useEffect(() => {
    if (selectedPaneId && viewedWorkspaceId) rememberViewedPane("workspace", machineId, viewedWorkspaceId, selectedPaneId);
  }, [machineId, selectedPaneId, viewedWorkspaceId]);

  const worktreesFolded = (repoKey: string, children: readonly Pick<WorkspaceInfo, "workspace_id">[]): boolean => {
    if (filtered === null) return collapsedWorktrees.has(repoKey);
    return filterFolds.get(repoKey) ?? (collapsedWorktrees.has(repoKey) && !children.some((child) => filtered.revealedWorkspaces.has(child.workspace_id)));
  };
  const toggleWorktrees = (repoKey: string, folded: boolean): void => {
    if (filtered === null) setWorktreeCollapsed(repoKey, !folded);
    else setFilterFolds((current) => new Map(current).set(repoKey, !folded));
  };

  const setWorktreeCollapsed = (repoKey: string, collapsed: boolean): void => {
    setCollapsedWorktrees((current) => {
      if (current.has(repoKey) === collapsed) return current;
      const next = new Set(current);
      if (collapsed) next.add(repoKey); else next.delete(repoKey);
      return next;
    });
    try {
      if (collapsed) localStorage.setItem(worktreeCollapsedKey(machineId, repoKey), "1");
      else localStorage.removeItem(worktreeCollapsedKey(machineId, repoKey));
    } catch {}
  };

  const [foldedAgents, setFoldedAgents] = useState<ReadonlySet<string>>(() => storedAgentsFolded(machineId));
  const agentsFolded = (workspaceId: string, workers: readonly SidebarAgent[]): boolean => {
    if (filtered === null) return foldedAgents.has(workspaceId);
    return filterFolds.get(`agents:${workspaceId}`) ?? (foldedAgents.has(workspaceId) && !workers.some((entry) => filtered.matchedPanes.has(entry.pane.pane_id)));
  };
  const saveAgentsFold = (workspaceId: string, collapsed: boolean): void => {
    const live = new Set(snapshot?.workspaces.map((workspace) => workspace.workspace_id) ?? []);
    const next = new Set([...foldedAgents].filter((id) => live.has(id) && id !== workspaceId));
    if (collapsed) next.add(workspaceId);
    setFoldedAgents(next);
    try { localStorage.setItem(agentsFoldKey(machineId), JSON.stringify([...next])); } catch { /* storage denied: this page keeps it */ }
  };
  const toggleAgents = (workspaceId: string, folded: boolean): void => {
    if (filtered !== null) { setFilterFolds((current) => new Map(current).set(`agents:${workspaceId}`, !folded)); return; }
    saveAgentsFold(workspaceId, !folded);
  };
  const unfoldForNewAgent = (workspaceId: string, repoKey: string | undefined): void => {
    const key = repoKey ?? `agents:${workspaceId}`;
    if (filtered !== null) setFilterFolds((current) => new Map(current).set(key, false));
    if (repoKey !== undefined) setWorktreeCollapsed(repoKey, false);
    else if (foldedAgents.has(workspaceId)) saveAgentsFold(workspaceId, false);
  };

  useEffect(() => {
    if (inlineError === null) return;
    const timer = window.setTimeout(() => setInlineError(null), ERROR_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [inlineError]);

  useEffect(() => {
    if (!snapshot) return;
    setCollapsedWorktrees((current) => {
      const keys = snapshot.workspaces.flatMap((workspace) => workspace.worktree && !current.has(workspace.worktree.repo_key) ? [workspace.worktree.repo_key] : []);
      const stored = storedWorktreeCollapsed(machineId, keys);
      return stored.size === 0 ? current : new Set([...current, ...stored]);
    });
  }, [snapshot, machineId]);

  const orderedWorkspaces = useMemo(() => {
    if (!snapshot) return [];
    const byId = new Map(snapshot.workspaces.map((workspace) => [workspace.workspace_id, workspace]));
    return workspaceOrder.map((id) => byId.get(id)).filter((workspace): workspace is WorkspaceInfo => workspace !== undefined);
  }, [snapshot, workspaceOrder]);
  const roster = useMemo(() => rosterPanes(snapshot?.panes ?? [], selectedPaneId), [snapshot?.panes, selectedPaneId]);
  const panesByWorkspace = useMemo(() => indexPanesByWorkspace(roster), [roster]);
  const tabsByWorkspace = useMemo(() => indexTabsByWorkspace(snapshot?.tabs ?? []), [snapshot?.tabs]);
  const paneCountByTab = useMemo(() => indexPaneCountByTab(snapshot?.panes ?? []), [snapshot?.panes]);
  const agentRows = useMemo(() => sidebarAgents(snapshot), [snapshot]);
  const agentsByWorkspace = useMemo(() => indexAgentsByWorkspace(agentRows), [agentRows]);
  const agentByPane = useMemo(() => new Map(agentRows.map((entry) => [entry.pane.pane_id, entry])), [agentRows]);
  const tabById = useMemo(() => new Map((snapshot?.tabs ?? []).map((tab) => [tab.tab_id, tab])), [snapshot?.tabs]);
  const tabOrder = useMemo(() => new Map((snapshot?.tabs ?? []).map((tab, index) => [tab.tab_id, index])), [snapshot?.tabs]);
  const paneOrder = useMemo(() => new Map((snapshot?.panes ?? []).map((pane, index) => [pane.pane_id, index])), [snapshot?.panes]);
  const agentNames = useMemo(() => workspaceAgentLabels(agentRows), [agentRows]);
  const worktreeGroups = useMemo(() => groupWorktrees(orderedWorkspaces), [orderedWorkspaces]);
  const pins = useSyncExternalStore(subscribeSidebarPins, currentSidebarPins, currentSidebarPins);
  const pinnedIds = useMemo(() => pinnedWorkspaceIds(pins, machineId), [pins, machineId]);
  const shownGroups = useMemo(() => splitPinnedGroups(worktreeGroups, pinnedIds, (workspace) => workspace.workspace_id), [worktreeGroups, pinnedIds]);
  const visibleGroups = useMemo(() => filtered === null ? shownGroups : { pinned: filterWorkspaceGroups(shownGroups.pinned, filtered.workspaces), rest: filterWorkspaceGroups(shownGroups.rest, filtered.workspaces) }, [shownGroups, filtered]);
  const inSight = (group: WorkspaceGroup<WorkspaceInfo>): boolean => [group.workspace, ...group.children].some((member) => member.workspace_id === viewedWorkspaceId
    || (online && rollupStatus((panesByWorkspace.get(member.workspace_id) ?? EMPTY_PANES).map((pane) => sidebarStatus(machineId, store.pane(machineId, pane)))) === "blocked"));
  const drawnGroup = (group: WorkspaceGroup<WorkspaceInfo>): boolean => (panesByWorkspace.get(group.workspace.workspace_id)?.length ?? 0) > 0;
  const worktreeIds = new Set(worktreeGroups.flatMap((group) => group.children.map((child) => child.workspace_id)));
  type Parts = { people: WorkspaceGroup<WorkspaceInfo>[]; background: WorkspaceGroup<WorkspaceInfo>[]; shown: WorkspaceGroup<WorkspaceInfo>[] };
  const parts = (groups: WorkspaceGroup<WorkspaceInfo>[]): Parts => {
    if (!backgroundApart) return { people: groups, background: [], shown: [] };
    const { people, background } = splitBackgroundGroups(groups, worktreeIds);
    const drawn = background.filter(drawnGroup);
    return { people, background: drawn, shown: backgroundFolded ? drawn.filter(inSight) : drawn };
  };
  const visibleBackground = () => backgroundApart && backgroundFolded ? parts(visibleGroups.rest).shown.map((group) => group.workspace.workspace_id).join("\n") : "";
  useSyncExternalStore(store.subscribe, visibleBackground, visibleBackground);
  const visibleParts = parts(visibleGroups.rest);
  const movableParts = parts(shownGroups.rest);
  const drawnRows = workspaceRows([...visibleGroups.pinned, ...visibleParts.people, ...visibleParts.shown], (group) => worktreesFolded(group.workspace.worktree?.repo_key ?? "", group.children), viewedWorkspaceId ?? null).join("\n");
  useEffect(() => publishWorkspaceRows(machineId, drawnRows === "" ? [] : drawnRows.split("\n")), [machineId, drawnRows]);
  const fixedIds = useMemo(() => new Set([...pinnedGroupIds(worktreeGroups, pinnedIds, (workspace) => workspace.workspace_id)].filter((id) => !pinnedIds.includes(id))), [worktreeGroups, pinnedIds]);
  const stillIds = new Set(backgroundFolded ? movableParts.background.flatMap((group) => [group.workspace, ...group.children].map((member) => member.workspace_id)) : []);
  const movableGroups = [...movableParts.people, ...backgroundFolded ? [] : movableParts.background].filter((group) => !fixedIds.has(group.workspace.workspace_id));
  const partOf = (group: WorkspaceGroup<WorkspaceInfo>): boolean => backgroundApart && isBackgroundWorkspace(group.workspace) && !worktreeIds.has(group.workspace.workspace_id);
  // a pin moves the row to the other list, so React draws it anew: the row that had the focus gets it back
  const refocusRow = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = refocusRow.current;
    if (id === null) return;
    refocusRow.current = null;
    workspaceRoot.current?.querySelector<HTMLElement>(`.workspace-group[data-workspace="${CSS.escape(id)}"] > .workspace-header .workspace-select`)?.focus({ preventScroll: true });
  }, [pins]);
  const togglePin = (state: MenuState): void => {
    const id = state.workspace.workspace_id;
    const back = state.previousFocus === undefined ? state.anchor : state.previousFocus;
    if (back?.closest(`.workspace-group[data-workspace="${CSS.escape(id)}"]`)) refocusRow.current = id;
    const live = new Set(snapshot?.workspaces.map((workspace) => workspace.workspace_id) ?? []);
    setSidebarPins(toggleSidebarPin(pruneWorkspacePins(pins, machineId, live), workspacePinKey(machineId, id)));
  };

  useLayoutEffect(() => {
    const id = revealOpenedWorkspace.current;
    if (!id) return;
    const row = [...(workspaceRoot.current?.querySelectorAll<HTMLElement>(".workspace-group") ?? [])].find((candidate) => candidate.dataset.workspace === id);
    const scroller = workspaceRoot.current?.closest<HTMLElement>(".machine-list");
    if (!row || !scroller || scroller.clientHeight === 0) return;
    const item = row.getBoundingClientRect();
    const panel = scroller.getBoundingClientRect();
    if (item.top < panel.top || item.bottom > panel.bottom) {
      scroller.scrollTop += (item.top + item.bottom - panel.top - panel.bottom) / 2;
    }
    revealOpenedWorkspace.current = null;
  }, [snapshot, selectedPaneId, branches]);

  const noteError = (message: string, workspaceId?: string, detail: string | null = null): void => setInlineError({ message, workspaceId, detail });

  const currentPane = (workspace: WorkspaceInfo, panes: readonly PaneInfo[]): PaneInfo => {
    const pick = (id: string | null | undefined) => (id ? panes.find((pane) => pane.pane_id === id) : undefined);
    return pick(selectedPaneId)
      ?? pick(lastViewedPane("workspace", machineId, workspace.workspace_id))
      ?? pick(snapshot?.layouts?.find((layout) => layout.tab_id === workspace.active_tab_id)?.focused_pane_id)
      ?? panes.find((pane) => pane.focused)
      ?? panes[0]!;
  };

  const rowMark = (pane: PaneInfo, linked: boolean) => {
    const mark = paneMark(agentByPane.get(pane.pane_id));
    return (
      <span className="sidebar-mark" aria-hidden="true">
        {mark !== null ? <AgentMark agent={mark} size={18} /> : linked ? <GitBranch /> : <Terminal />}
      </span>
    );
  };
  const markName = (pane: PaneInfo): string => {
    const entry = agentByPane.get(pane.pane_id);
    return entry?.agentLabel ?? entry?.canonicalAgent ?? t("Shell");
  };
  const agentsTitle = (workspace: WorkspaceInfo): string | null => {
    const names = agentNames.get(workspace.workspace_id);
    return names ? t("Agents: {names}", { names: names.join(", ") }) : null;
  };
  // When a workspace row folds its agents (Agents under workspaces, or the sidebar switch's Workspaces view), clicking
  // the row folds instead of selecting a pane, so non-agent shell panes in that workspace are listed beside its agents
  // in tab/pane order to keep them reachable (#3884). A workspace without agents stays a direct-select leaf row.
  const workspaceWorkers = (workspace: WorkspaceInfo, workspacePanes: readonly PaneInfo[]): SidebarAgent[] => {
    if (!agentTree) return [];
    const workspaceAgents = agentsByWorkspace.get(workspace.workspace_id) ?? EMPTY_AGENTS;
    if (workspaceAgents.length === 0) return [];
    const agents = filtered === null ? workspaceAgents : workspaceAgents.filter((entry) => filtered.panes.has(entry.pane.pane_id));
    const shells = workspacePanes.filter((candidate) => !agentByPane.has(candidate.pane_id) && (filtered === null || filtered.panes.has(candidate.pane_id)));
    if (shells.length === 0) return [...agents];
    const tabCount = snapshot?.tabs.length ?? 0;
    const paneCount = snapshot?.panes.length ?? 0;
    return [
      ...agents,
      ...shells.map((candidate): SidebarAgent => {
        const tab = tabById.get(candidate.tab_id);
        return {
          pane: candidate,
          workspace,
          tab: tab?.workspace_id === candidate.workspace_id ? tab : null,
          agent: null,
          canonicalAgent: null,
          agentLabel: null,
        };
      }),
    ].sort((left, right) =>
      (tabOrder.get(left.tab?.tab_id ?? "") ?? tabCount) - (tabOrder.get(right.tab?.tab_id ?? "") ?? tabCount)
      || (paneOrder.get(left.pane.pane_id) ?? paneCount) - (paneOrder.get(right.pane.pane_id) ?? paneCount),
    );
  };

  const closeMenu = useCallback(() => setMenu(null), []);
  // an agent row's menu under its workspace (Agents under workspaces): the tab items of the Agents list's menu
  const [agentMenu, setAgentMenu] = useState<AgentMenuState | null>(null);
  const closeAgentMenu = useCallback(() => setAgentMenu(null), []);
  useEffect(() => {
    if (agentMenu === null) return;
    if (online && agentMenu.anchor.isConnected && snapshot?.panes.some((pane) => pane.pane_id === agentMenu.paneId)) return;
    setAgentMenu(null);
  }, [agentMenu, online, snapshot]);
  const agentMenuItems = (state: AgentMenuState): RowMenuItem[] => {
    const pane = snapshot?.panes.find((candidate) => candidate.pane_id === state.paneId);
    if (!pane) return [];
    const target = { machineId, paneId: pane.pane_id };
    const tabLocked = snapshot?.panes.some((candidate) => candidate.tab_id === pane.tab_id && paneLocked(candidate.pane_id)) === true;
    const { renameTabOf, closeTabOf } = actions;
    const own = agentOwnItems?.(pane.pane_id) ?? [];
    return [...own, ...agentTabMenuItems({
      // the menu closes before an item runs: the second level reopens it from the state it had, as the tab row's does
      move: agentMoveTargets(pane).length === 0 ? null : () => setAgentMenu({ ...state, workspaces: true }),
      newTab: () => {
        tally(() => usageCounters.paneUse("new_tab_by_menu", machineId));
        actions.openNewTab({ machineId, workspaceId: pane.workspace_id });
      },
      rename: renameTabOf === null || !renameOffered ? null : () => renameTabOf(target),
      close: closeTabOf === null || tabLocked ? null : () => closeTabOf(target),
      panes: snapshot?.panes.filter((candidate) => candidate.tab_id === pane.tab_id).length ?? 1,
      watching,
      divided: own.length > 0,
      t,
    })];
  };
  const agentMenuMoves = (state: AgentMenuState): RowMenuItem[] => {
    const pane = snapshot?.panes.find((candidate) => candidate.pane_id === state.paneId);
    return pane === undefined ? [] : agentTabMoveItems(agentMoveTargets(pane), (workspaceId) => {
      void actions.moveTabToWorkspace({ machineId, tabId: pane.tab_id, workspaceId, notice: true }).catch(() => undefined);
    });
  };
  // where an agent row's tab can move, as its tab row offers it: a one-pane tab, on a PC whose layout moves tabs
  const agentMoveTargets = (pane: PaneInfo): WorkspaceInfo[] => {
    if (snapshot === null || !moveOffered || snapshot.panes.filter((candidate) => candidate.tab_id === pane.tab_id).length !== 1) return [];
    return moveDestinations(snapshot.workspaces, pane, pane.workspace_id);
  };

  // A close takes the workspace with it, so it asks first, as herdr's ui.confirm_close does.
  // Non-escalating closes tombstone immediately, switch selection to the fallback pane, dismiss
  // the dialog right away, and roll back cleanly with an inline error if the request fails.
  const selectFallbackBeforeClose = (closingWorkspaceIds: readonly string[]): void => {
    const before = snapshotRef.current;
    if (!before || !selectedPaneId) return;
    const closingSet = new Set(closingWorkspaceIds);
    const activePane = before.panes.find((pane) => pane.pane_id === selectedPaneId);
    if (!activePane || !closingSet.has(activePane.workspace_id)) return;
    const after = optimisticRoster.applyToSnapshot(machineId, before);
    const fallback = paneAfterClose(before, after, selectedPaneId, null, (scope, id) => lastViewedPane(scope, machineId, id));
    if (fallback) actions.selectPane(fallback, false);
  };
  const leaveOptimistic = (closingWorkspaceIds: readonly string[], repoKey: string | undefined, close: () => Promise<void>): void => {
    const handle = optimisticRoster.tombstoneWorkspaces(machineId, closingWorkspaceIds);
    selectFallbackBeforeClose(closingWorkspaceIds);
    setConfirm(null);
    focusWorkspaceListToggle();
    void close().then(
      () => {
        handle.commit();
        if (repoKey) invalidateWorktreeListing(machineId, { repoKey });
      },
      (reason: unknown) => {
        handle.rollback();
        const failure = userErrorMessage(reason);
        noteError(failure.message, closingWorkspaceIds[0], failure.detail);
      },
    );
  };
  const leave = async (closingWorkspaceIds: readonly string[], repoKey: string | undefined, close: () => Promise<void>): Promise<void> => {
    await close();
    const handle = optimisticRoster.tombstoneWorkspaces(machineId, closingWorkspaceIds);
    handle.commit();
    selectFallbackBeforeClose(closingWorkspaceIds);
    if (repoKey) invalidateWorktreeListing(machineId, { repoKey });
    setConfirm(null);
    focusWorkspaceListToggle();
  };

  const menuItems = (state: MenuState): RowMenuItem[] => {
    const workspace = snapshot?.workspaces.find((candidate) => candidate.workspace_id === state.workspace.workspace_id) ?? state.workspace;
    const panes = snapshot?.panes.filter((pane) => pane.workspace_id === workspace.workspace_id) ?? [];
    const paneCount = Math.max(1, panes.length);
    // a worktree workspace: its checkout can be deleted; the repository's workspace: herdr closes
    // every workspace of the repository with it (any other one on the main checkout too, whatever
    // group it shows under here), and refuses without close_group
    const linked = workspace.worktree?.is_linked_worktree === true;
    const repoKey = workspace.worktree?.repo_key;
    const sameRepo = linked || repoKey === undefined ? [] : (snapshot?.workspaces.filter((candidate) => candidate.workspace_id !== workspace.workspace_id && candidate.worktree?.repo_key === repoKey) ?? []);
    const worktrees = sameRepo.filter((candidate) => candidate.worktree?.is_linked_worktree);
    const otherHeads = sameRepo.length > worktrees.length;
    // making or opening a worktree is a drive feature, and the dialog's checkout list is refused to a watching device
    const worktreeItems: RowMenuItem[] = (workspace.worktree || repositoryWorkspaces.has(workspace.workspace_id)) && !linked && !watching && worktreesOffered ? [
      { id: "new-worktree", label: t("New worktree"), icon: GitBranch, run: () => setWorktreeDialog({ mode: "create", workspace }) },
      { id: "open-worktree", label: t("Open worktree…"), icon: FolderOpen, run: () => setWorktreeDialog({ mode: "open", workspace }) },
    ] : [];
    const closes = [workspace.workspace_id, ...sameRepo.map((candidate) => candidate.workspace_id)];
    const scope = (group: boolean): CloseScope | undefined => closeScope(snapshot, workspace.workspace_id, group) ?? undefined;
    // a snapshot's row, which a herdr-core server draws with its checkout's git identity
    const drawnCheckout: HerdrWorkspaceWorktree | null | undefined = workspace.worktree;
    const confirmedCheckout = drawnCheckout
      ? { expected_checkout: drawnCheckout.checkout_path, ...(drawnCheckout.git_id ? { expected_git_id: drawnCheckout.git_id } : {}) } : {};
    const deleteItems: RowMenuItem[] = linked && worktreesOffered && !holdsLock([workspace.workspace_id]) ? [{
      id: "delete-worktree", label: t("Delete worktree checkout…"), icon: Trash2, danger: true,
      run: () => setConfirm({
        closes: scope(false),
        title: t("Delete the checkout of {name}?", { name: workspace.label }),
        body: t("The folder at {path} is deleted and the workspace closes. The branch stays.", { path: workspace.worktree?.checkout_path ?? "" }),
        action: t("Delete"),
        // the folder this question shows goes with the delete: a server whose workspace names another by now refuses it
        run: () => leave([workspace.workspace_id], repoKey, async () => { await removeWorktree({ workspace_id: workspace.workspace_id, ...confirmedCheckout }); }),
        // git refuses a checkout with unsaved changes: the refusal shows, and the action becomes a forced one
        escalation: { label: t("Delete anyway"), code: "dirty_worktree_requires_force", run: () => leave([workspace.workspace_id], repoKey, async () => { await removeWorktree({ workspace_id: workspace.workspace_id, force: true, ...confirmedCheckout }); }) },
      }),
    }] : [];
    const closeItem: RowMenuItem = { id: "close", label: t("Close workspace"), icon: X, danger: true, divider: true, run: () => setConfirm({
      closes: scope(sameRepo.length > 0),
      title: t("Close workspace {name}?", { name: workspace.label }),
      body: (worktrees.length > 0
        ? t(paneCount === 1
          ? (worktrees.length === 1 ? "{n} pane and {m} worktree workspace close with it; the agents in them stop, and the checkout stays." : "{n} pane and {m} worktree workspaces close with it; the agents in them stop, and the checkouts stay.")
          : (worktrees.length === 1 ? "{n} panes and {m} worktree workspace close with it; the agents in them stop, and the checkout stays." : "{n} panes and {m} worktree workspaces close with it; the agents in them stop, and the checkouts stay."), { n: paneCount, m: worktrees.length })
        : t(paneCount === 1 ? "{n} pane closes with it, and the agent in it stops." : "{n} panes close with it, and the agents in them stop.", { n: paneCount }))
        + (otherHeads ? ` ${t("The other workspaces open on this repository's main checkout close too.")}` : ""),
      run: () => leaveOptimistic(closes, repoKey, () => closeWorkspace(workspace.workspace_id, sameRepo.length > 0)),
    }) };
    // the fold the row's click works: its worktrees' while it draws them, else its agents' (a group pinned apart, or
    // one the filter keeps without its worktrees, draws none)
    const rowWorktrees = [...visibleGroups.pinned, ...visibleGroups.rest].find((group) => group.workspace.workspace_id === workspace.workspace_id)?.children ?? [];
    const repoFold = repoKey !== undefined && rowWorktrees.length > 0;
    const folded = repoFold && worktreesFolded(repoKey, rowWorktrees);
    const ownWorkers = workspaceWorkers(workspace, panesByWorkspace.get(workspace.workspace_id) ?? EMPTY_PANES);
    const agentsAway = ownWorkers.length > 0 && agentsFolded(workspace.workspace_id, ownWorkers);
    const pinned = pinnedIds.includes(workspace.workspace_id);
    const newTab = (called: boolean): void => {
      if (agentTree) {
        if (repoFold) { if (folded || collapsedWorktrees.has(repoKey)) unfoldForNewAgent(workspace.workspace_id, repoKey); }
        else if (agentsAway || foldedAgents.has(workspace.workspace_id)) unfoldForNewAgent(workspace.workspace_id, undefined);
      }
      tally(() => usageCounters.paneUse("new_tab_by_menu", machineId));
      actions.openNewTab({ machineId, workspaceId: workspace.workspace_id, ...(called ? { collie: true } : {}) });
    };
    const offer = online && !watching ? collieOffer({ collie }, workspace, snapshot) : undefined;
    return [
      pinned
        ? { id: "unpin-workspace", label: t("Unpin workspace"), icon: PinOff, run: () => togglePin(state) }
        : { id: "pin-workspace", label: t("Pin workspace"), icon: Pin, run: () => togglePin(state) },
      // a tab is a drive action, so a watching device is not offered it
      ...(online && !watching ? [{ id: "new-tab", label: t("New tab with agent…"), icon: Bot, run: () => newTab(false) }] : []),
      ...(offer === undefined ? [] : [{ id: "collie", label: t(offer === null ? "Call the Collie…" : "Call the Collie"), icon: Bot, glyph: <CollieFace decorative />,
        run: () => { if (offer === null) newTab(true); else actions.selectPane(offer); } }]),
      ...(!renameOffered || !renamesWorkspace(workspace.workspace_id) ? [] : [{ id: "rename-workspace", label: t("Rename workspace"), icon: Pencil, run: () => beginWorkspaceRename(workspace) }]),
      ...(historyOffered && !watching ? [{ id: "session-history", label: t("Earlier sessions…"), icon: History, run: () => actions.openSessionHistory({ machineId, workspaceId: workspace.workspace_id, agent: (panes.length > 0 ? currentPane(workspace, panes) : null)?.agent ?? null }) }] : []),
      ...(holdsLock(closes) ? [] : [{ ...closeItem, label: t(sameRepo.length > 0 ? "Close group" : "Close workspace"), divider: false }]),
      ...worktreeItems, ...deleteItems,
      ...(repoFold ? [{ id: "fold", label: t(folded ? "Expand" : "Collapse"), icon: folded ? ChevronRight : ChevronDown, run: () => toggleWorktrees(repoKey, folded) }] : []),
      ...(!repoFold && ownWorkers.length > 0 ? [{ id: "fold", label: t(agentsAway ? "Expand" : "Collapse"), icon: agentsAway ? ChevronRight : ChevronDown, run: () => toggleAgents(workspace.workspace_id, agentsAway) }] : []),
    ];
  };

  useEffect(() => {
    if (!menu) return;
    const alive = snapshot?.workspaces.some((workspace) => workspace.workspace_id === menu.workspace.workspace_id);
    if (alive && menu.anchor.isConnected) return;
    setMenu(null);
    focusWorkspaceListToggle();
  }, [menu, snapshot]);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const editingRef = useRef({ workspace: editingWorkspaceId });
  editingRef.current = { workspace: editingWorkspaceId };
  const editorOpen = (): boolean => editingRef.current.workspace !== null;

  const beginWorkspaceRename = (workspace: WorkspaceInfo): void => {
    setEditingWorkspaceId(workspace.workspace_id);
    setWorkspaceLabel(workspace.label);
  };

  const saveWorkspaceRename = (workspaceId: string): void => {
    const typed = workspaceLabel;
    const label = typed.trim();
    // herdr would keep an empty name, and the row would show none: the editor stays open
    if (label === "") { noteError(t("A workspace needs a name."), workspaceId); return; }
    setEditingWorkspaceId(null);
    // a name herdr set longer than the field allows is not sent back to be refused
    if (label === snapshotRef.current?.workspaces.find((candidate) => candidate.workspace_id === workspaceId)?.label) return;
    void renameWorkspace(workspaceId, label).catch((reason: unknown) => {
      if (!editorOpen() && snapshotRef.current?.workspaces.some((candidate) => candidate.workspace_id === workspaceId)) {
        setEditingWorkspaceId(workspaceId);
        setWorkspaceLabel(typed);
      }
      const failure = userErrorMessage(reason);
      noteError(t("Rename failed: {reason}", { reason: failure.message }), workspaceId, failure.detail);
    });
  };

  const reorderWorkspaces = (next: string[]): void => {
    if (workspaceMoves(workspaceOrder, next).length === 0) return;
    reorder.reorder(machineId, workspaceOrder, next, (move) => moveWorkspace(move.workspaceId, move.insertIndex)).catch((reason: unknown) => {
      const failure = userErrorMessage(reason);
      noteError(t("Reorder failed: {reason}", { reason: failure.message }), undefined, failure.detail);
    });
  };

  const onDragStart = (event: DragEvent<HTMLElement>, workspaceId: string, paneId: string): void => {
    setDragWorkspaceId(workspaceId);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-herdr-workspace", JSON.stringify({ machine_id: machineId, workspace_id: workspaceId }));
    event.dataTransfer.setData(PANE_DRAG_TYPE, paneDragData({ machineId, paneId }));
  };

  const onDrop = (event: DragEvent<HTMLElement>, targetWorkspaceId: string): void => {
    // a move waits until the filter is cleared, also one dragged in from another window; the Herdr app's order is its own
    if (filtered !== null || !arrange) return;
    event.preventDefault();
    let payload: { machine_id?: string; workspace_id?: string };
    try { payload = JSON.parse(event.dataTransfer.getData("application/x-herdr-workspace")); } catch { return; }
    if (payload.machine_id !== machineId || typeof payload.workspace_id !== "string") return;
    const sourceId = dragWorkspaceId ?? payload.workspace_id;
    setDragWorkspaceId(null);
    dropVisible(sourceId, targetWorkspaceId);
  };

  // herdr moves only the workspace it is told to, so a group's worktrees
  // (a pinned one too) are moved with it (lib/workspaceOrder.ts).
  const groupIds = (group: (typeof worktreeGroups)[number]): string[] => {
    const whole = worktreeGroups.find((candidate) => candidate.workspace.workspace_id === group.workspace.workspace_id) ?? group;
    return [whole.workspace, ...whole.children].map((workspace) => workspace.workspace_id);
  };
  const moveOrder = (workspaceId: string, direction: -1 | 1): string[] | null => {
    const side = direction === 1 ? "after" : "before";
    const groupIndex = movableGroups.findIndex((group) => group.workspace.workspace_id === workspaceId);
    if (groupIndex >= 0) {
      const target = movableGroups[groupIndex + direction];
      return target && partOf(target) === partOf(movableGroups[groupIndex]!) ? placeBlock(workspaceOrder, groupIds(movableGroups[groupIndex]!), groupIds(target), side) : null;
    }
    const parent = movableGroups.find((group) => group.children.some((child) => child.workspace_id === workspaceId));
    if (!parent) return null;
    const sibling = parent.children[parent.children.findIndex((child) => child.workspace_id === workspaceId) + direction];
    return sibling ? placeBlock(workspaceOrder, [workspaceId], [sibling.workspace_id], side) : null;
  };
  const moveVisible = (workspaceId: string, direction: -1 | 1): void => {
    const pinnedIndex = shownGroups.pinned.findIndex((group) => group.workspace.workspace_id === workspaceId);
    if (pinnedIndex >= 0) {
      const target = shownGroups.pinned[pinnedIndex + direction];
      if (target) setSidebarPins(reorderWorkspacePins(currentSidebarPins(), machineId, workspaceId, target.workspace.workspace_id));
      return;
    }
    const next = moveOrder(workspaceId, direction);
    if (next !== null) reorderWorkspaces(next);
  };

  const pinnedDropTarget = (sourceId: string, targetId: string): WorkspaceGroup<WorkspaceInfo> | undefined =>
    pinnedIds.includes(sourceId) && sourceId !== targetId
      ? shownGroups.pinned.find((group) => group.workspace.workspace_id !== sourceId && (group.workspace.workspace_id === targetId || group.children.some((child) => child.workspace_id === targetId)))
      : undefined;
  const dropVisible = (sourceId: string, targetId: string): void => {
    const target = pinnedDropTarget(sourceId, targetId);
    if (target) {
      setSidebarPins(reorderWorkspacePins(currentSidebarPins(), machineId, sourceId, target.workspace.workspace_id));
      return;
    }
    const next = dropOrder(sourceId, targetId);
    if (next !== null) reorderWorkspaces(next);
  };

  const dropOrder = (sourceId: string, targetId: string): string[] | null => {
    const sourceGroup = movableGroups.find((group) => group.workspace.workspace_id === sourceId);
    if (sourceGroup) {
      const targetGroup = movableGroups.find((group) => group.workspace.workspace_id === targetId || group.children.some((child) => child.workspace_id === targetId));
      if (!targetGroup || targetGroup === sourceGroup || partOf(targetGroup) !== partOf(sourceGroup)) return null;
      const movingDown = workspaceOrder.indexOf(sourceId) < workspaceOrder.indexOf(targetGroup.workspace.workspace_id);
      return placeBlock(workspaceOrder, groupIds(sourceGroup), groupIds(targetGroup), movingDown ? "after" : "before");
    }
    const parent = movableGroups.find((group) => group.children.some((child) => child.workspace_id === sourceId));
    if (!parent || sourceId === targetId || !parent.children.some((child) => child.workspace_id === targetId)) return null;
    const movingDown = workspaceOrder.indexOf(sourceId) < workspaceOrder.indexOf(targetId);
    return placeBlock(workspaceOrder, [sourceId], [targetId], movingDown ? "after" : "before");
  };

  const touchHandlers = useRef<Parameters<typeof watchTouchReorder>[1] | null>(null);
  touchHandlers.current = {
    canLift: (id) => editingWorkspaceId !== id && !fixedIds.has(id) && !stillIds.has(id) && filtered === null && arrange,
    onLift: (id) => { setMenu(null); setTouchDrag({ source: id, over: id }); },
    onOver: (id) => setTouchDrag((current) => current && { ...current, over: id }),
    onDrop: (id, target) => {
      setTouchDrag(null);
      if (target !== null && target !== id) dropVisible(id, target);
    },
    onCancel: () => setTouchDrag(null),
  };
  useEffect(() => {
    const root = workspaceRoot.current;
    if (!root) return;
    return watchTouchReorder(root, {
      canLift: (id) => touchHandlers.current?.canLift(id) ?? false,
      onLift: (id) => touchHandlers.current?.onLift(id),
      onOver: (id) => touchHandlers.current?.onOver(id),
      onDrop: (id, target) => touchHandlers.current?.onDrop(id, target),
      onCancel: () => touchHandlers.current?.onCancel(),
    });
  }, []);

  const dropMark = ((): { id: string; side: "before" | "after"; children: boolean } | null => {
    if (!touchDrag?.over || touchDrag.over === touchDrag.source) return null;
    const pinnedTarget = pinnedDropTarget(touchDrag.source, touchDrag.over);
    if (pinnedTarget) {
      const down = pinnedIds.indexOf(touchDrag.source) < pinnedIds.indexOf(pinnedTarget.workspace.workspace_id);
      return { id: pinnedTarget.workspace.workspace_id, side: down ? "after" : "before", children: down && pinnedTarget.children.length > 0 };
    }
    if (dropOrder(touchDrag.source, touchDrag.over) === null) return null;
    const down = workspaceOrder.indexOf(touchDrag.source) < workspaceOrder.indexOf(touchDrag.over);
    const sourceGroup = movableGroups.some((group) => group.workspace.workspace_id === touchDrag.source);
    const targetGroup = sourceGroup ? movableGroups.find((group) => group.workspace.workspace_id === touchDrag.over || group.children.some((child) => child.workspace_id === touchDrag.over)) : undefined;
    if (targetGroup) {
      const groupDown = workspaceOrder.indexOf(touchDrag.source) < workspaceOrder.indexOf(targetGroup.workspace.workspace_id);
      return { id: targetGroup.workspace.workspace_id, side: groupDown ? "after" : "before", children: groupDown && targetGroup.children.length > 0 };
    }
    return { id: touchDrag.over, side: down ? "after" : "before", children: false };
  })();

  const onRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, workspaceId: string): void => {
    if (filtered !== null || !arrange || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    moveVisible(workspaceId, event.key === "ArrowUp" ? -1 : 1);
  };

  const renderAgentRow = (entry: SidebarAgent) => <RosterPane key={entry.pane.pane_id} machineId={machineId} pane={entry.pane}>{(pane) => {
    const agent = entry.agent && store.agent(machineId, entry.agent);
    const isAgent = agentByPane.has(pane.pane_id);
    const selected = pane.pane_id === selectedPaneId;
    const workspaceTabs = tabsByWorkspace.get(pane.workspace_id) ?? EMPTY_TABS;
    const tabPlace = entry.tab ? workspaceTabs.findIndex((candidate) => candidate.tab_id === entry.tab!.tab_id) + 1 || entry.tab.number : undefined;
    const customTab = entry.tab ? customTabLabel(entry.tab, tabPlace) : null;
    const distinctCustomTab = customTab !== null && customTab !== entry.workspace.label ? customTab : null;
    const singlePaneTab = (paneCountByTab.get(pane.tab_id) ?? 1) === 1;
    const ownTitle = pane.label?.trim() || agent?.title?.trim() || pane.title?.trim() || displayPaneTitle(pane);
    const hasLabel = Boolean(pane.label?.trim());
    const learnedTitle = isAgent && !hasLabel && autoTabNames ? learnedAgentTitle(pane, ownTitle, machineId, firstLines, entry.canonicalAgent) : null;
    const hasOwnTitle = hasLabel || (isAgent && hasAgentConversationTitle(pane, ownTitle, machineId, entry.canonicalAgent));
    const tabDrivenTitle = isAgent && !hasLabel && distinctCustomTab !== null && (singlePaneTab || (!hasOwnTitle && learnedTitle === null)) ? distinctCustomTab : null;
    const title = tabDrivenTitle ?? learnedTitle ?? ownTitle;
    const tabName = agentTabName(entry.tab, workspaceTabs, t);
    const name = agent?.name?.trim() || null;
    const place = [...new Set([name, tabName])].filter((part): part is string => part !== null && part !== title).join(" · ") || null;
    const kind = isAgent ? (entry.agentLabel ?? entry.canonicalAgent) : t("Shell");
    const mark = paneMark(agentByPane.get(pane.pane_id));
    const context = filtered !== null && !filtered.matchedPanes.has(pane.pane_id);
    const agentMenuOpen = agentMenu?.paneId === pane.pane_id;
    const toggleAgentMenu = (anchor: HTMLElement, point?: { x: number; y: number }, previousFocus?: HTMLElement | null): void =>
      setAgentMenu(agentMenuOpen ? null : { anchor, point, previousFocus, paneId: pane.pane_id, title, place });
    return <li className={cn("workspace-agent group/wa relative flex items-center rounded-md transition-[background-color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none", selected ? "is-selected bg-[var(--side-selected)]" : online && "hover:bg-[var(--side-hover)]", context && "is-filter-context")} data-agent-pane={pane.pane_id}
      onMouseDownCapture={(event) => { if (online && (event.button === 2 || (event.button === 0 && event.ctrlKey))) event.preventDefault(); }}
      onContextMenu={online ? (event) => onRowContextMenu(event, toggleAgentMenu) : undefined}>
      <button type="button" className="workspace-agent-select relative flex flex-auto items-center gap-[var(--space-2)] w-full min-w-0 min-h-[var(--side-row)] py-0 pr-[var(--space-6)] pl-[var(--agent-indent)] border-0 rounded-md bg-transparent text-text text-left cursor-pointer [&>.sidebar-mark]:me-[calc(-1*var(--space-2))] focus-visible:outline-offset-[var(--ring-offset)] focus-visible:scroll-my-[calc(var(--ring-offset)+var(--space-1))] disabled:cursor-default" disabled={!online} aria-current={selected ? "true" : undefined}
        title={[...new Set([title, title !== ownTitle ? ownTitle : null, kind, name, tabName, pane.cwd].filter(Boolean))].join(" — ")}
        draggable={online && !coarsePointer}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData(PANE_DRAG_TYPE, paneDragData({ machineId, paneId: pane.pane_id }));
        }}
        onPointerEnter={() => { if (online && !selected && pane.agent != null) scheduleHoverPrefetch(`sidebar-agent:${machineId}:${pane.pane_id}`, () => warmPaneSwitch(pressPane, machineId, pane.pane_id)); }}
        onPointerLeave={() => cancelHoverPrefetch()}
        onFocus={() => { if (online && !selected && pane.agent != null) scheduleHoverPrefetch(`sidebar-agent:${machineId}:${pane.pane_id}`, () => warmPaneSwitch(pressPane, machineId, pane.pane_id)); }}
        onBlur={() => cancelHoverPrefetch()}
        onPointerDown={(event) => { if (event.button === 0 && !event.ctrlKey && !selected && pane.agent != null) immediatePanePrefetch(pressPane, machineId, pane.pane_id); }}
        onClick={() => actions.selectPane(pane.pane_id)}
      >
        <span className={cn("sidebar-mark", selected && "text-text", context && FILTER_DIM_MARK)} aria-hidden="true">{mark !== null ? <AgentMark agent={mark} size={18} /> : <Terminal />}</span>
        {kind && kind !== title && <span className="visually-hidden">{kind}: </span>}
        <span className={cn("workspace-agent-title flex-[0_1_auto] min-w-[calc(4*var(--space-4))] overflow-hidden leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap text-md", selected ? "text-text-strong font-[var(--fw-selected)]" : "text-text-dim", context && FILTER_DIM_TEXT)}>{title}</span>
        {collies.includes(pane.pane_id) && <CollieFace />}
        {place && <span className="workspace-agent-place flex-[0_1000_auto] min-w-0 overflow-hidden leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap text-text-dim text-xs">{place}</span>}
        {context && selected && <span className={FILTER_NOTE_CLASS}>{t("Selected")}</span>}
        {/* the counts give way before the title in a narrow sidebar: cut at the row's trailing cell, never over it */}
        <span className="workspace-agent-badges inline-flex flex-[0_1000_auto] items-center min-w-0 overflow-hidden">
          <BackgroundBadge count={online ? pane.background_tasks : 0} />
          <PlanBadge plan={online ? pane.plan : undefined} />
          <ContextBadge context={online && sidebarContext ? pane.context : undefined} />
        </span>
        <span className={PANE_META_CLASS}>{online && pane.restore_error ? <RestoreErrorBadge reason={pane.restore_error} /> : isAgent ? <StatusBadge compact status={online ? sidebarStatus(machineId, pane) : undefined} /> : null}</span>
      </button>
      {online && <div className={cn("workspace-agent-actions flex items-center flex-none", agentMenuOpen ? "w-auto overflow-visible opacity-100 visible" : "w-0 overflow-hidden opacity-0 invisible group-focus-within/wa:w-auto group-focus-within/wa:overflow-visible group-focus-within/wa:opacity-100 group-focus-within/wa:visible group-hover/wa:w-auto group-hover/wa:overflow-visible group-hover/wa:opacity-100 group-hover/wa:visible [@media(pointer:coarse)]:w-auto [@media(pointer:coarse)]:overflow-visible [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:visible")}>
        <button type="button" className="sidebar-row-action row-menu-toggle" aria-label={t("More for {title}", { title })} aria-haspopup={sheet ? "dialog" : "menu"} aria-expanded={agentMenuOpen} onClick={(event) => toggleAgentMenu(event.currentTarget)}>
          <Ellipsis aria-hidden="true" />
        </button>
      </div>}
    </li>;
  }}</RosterPane>;

  const renderWorkspaceRow = (workspace: WorkspaceInfo, children: WorkspaceInfo[] = [], nested = false, drop?: "before" | "after") => {
    const panes = panesByWorkspace.get(workspace.workspace_id) ?? EMPTY_PANES;
    if (panes.length === 0) return null;
    const initialPane = currentPane(workspace, panes);
    const allWorkers = workspaceWorkers(workspace, panes);
    const selected = panes.some((candidate) => candidate.pane_id === selectedPaneId);
    const repoKey = workspace.worktree?.repo_key;
    const linked = workspace.worktree?.is_linked_worktree === true;
    const branch = branches.get(workspace.workspace_id);
    const branchTitle = branch?.branch ?? (branch?.isDetached ? t("Detached HEAD") : null);
    // the row says the workspace's name, the one its owner gave it or herdr made from the branch
    const rowTitle = workspace.label;
    const secondaryBranch = linked && branchTitle && workspace.label !== branchTitle && workspace.label !== worktreeLabel(branchTitle) ? branchTitle : null;
    // the compact rows (the default), as herdr-app's Spaces list: one line, the name without herdr's worktree prefix and
    // hash, and a branch other than the default one dim at its end, unless it only repeats the name
    const compact = !twoLine;
    // only a worktree herdr opened has a name it made: a name the user chose is drawn whole
    const shownTitle = compact && linked ? compactWorktreeName(rowTitle) : rowTitle;
    const tailBranch = compact ? compactBranch(branchTitle) : null;
    const branchTail = tailBranch !== null && branchTitle !== null && !sameName(branchTitle, rowTitle) && tailBranch !== worktreeLabel(shownTitle) ? tailBranch : null;
    const branchNote = branchTitle && branchTitle !== workspace.label ? branchTitle : null;
    const paths = [...new Set([workspace.worktree?.checkout_path, initialPane.cwd].filter((path): path is string => Boolean(path)))];
    const context = filtered !== null && !filtered.matchedWorkspaces.has(workspace.workspace_id);
    const collapsed = children.length > 0 && repoKey !== undefined && worktreesFolded(repoKey, children);
    const repoFold = children.length > 0 && repoKey !== undefined;
    const foldable = allWorkers.length > 0;
    const agentsAway = foldable && (repoFold
      ? collapsed && (filtered === null || filterFolds.has(repoKey) || !allWorkers.some((entry) => filtered.matchedPanes.has(entry.pane.pane_id)))
      : agentsFolded(workspace.workspace_id, allWorkers));
    const workers = agentsAway ? [] : allWorkers;
    // only drop the workspace header's selection fill when the selected child row is actually drawn under it (#3884)
    const workerSelected = workers.some((entry) => entry.pane.pane_id === selectedPaneId);
    const hasShellWorkers = workers.some((entry) => !agentByPane.has(entry.pane.pane_id));
    const toggleFold = (): void => { if (repoFold) toggleWorktrees(repoKey, collapsed); else toggleAgents(workspace.workspace_id, agentsAway); };
    // a folded group's parent stands for its worktrees too, as herdr's collapsed parent does:
    // a checkout that waits or has finished must not hide behind the fold
    const statusPanes = collapsed ? [...panes, ...children.flatMap((child) => panesByWorkspace.get(child.workspace_id) ?? EMPTY_PANES)] : panes;
    const foldedCount = (collapsed ? children.filter((child) => child.workspace_id !== viewedWorkspaceId).length : 0)
      + (agentsAway ? allWorkers.length : 0);
    const editingWorkspace = editingWorkspaceId === workspace.workspace_id;
    // a row that cannot move still drags its pane into half of the pane area; on herdr-core only the move is off
    const placed = fixedIds.has(workspace.workspace_id) || stillIds.has(workspace.workspace_id) || filtered !== null;
    const fixed = placed || !arrange;
    const filterNote = context && selected ? <span className={FILTER_NOTE_CLASS}>{t("Selected")}</span> : null;
    const menuOpen = menu?.workspace.workspace_id === workspace.workspace_id;
    const contentsId = `${rosterId}-worktrees-${encodeURIComponent(workspace.workspace_id)}`;
    const unfolded = children.length > 0 && repoKey !== undefined && !collapsed;
    const face = <WorkspaceFavicon root={workspace.worktree?.checkout_path ?? initialPane.cwd ?? null} fallback={<span className="sidebar-mark workspace-folder" aria-hidden="true">{unfolded ? <FolderOpen /> : <Folder />}</span>} />;
    const toggleMenu = (anchor: HTMLElement, point?: { x: number; y: number }, previousFocus?: HTMLElement | null): void => setMenu(menuOpen ? null : { anchor, point, previousFocus, workspace, title: rowTitle, place: [branchNote, ...paths].filter(Boolean).join(" · ") || workspace.label });
    const tabDrop = online && !watching && tabDropWorkspaceId === workspace.workspace_id;
    const draggingRow = dragWorkspaceId === workspace.workspace_id;
    const liftedRow = touchDrag?.source === workspace.workspace_id;
    const workspacePrs = prByWorkspace.get(workspace.workspace_id) ?? [];
    const hasPrBadge = workspacePrs.length > 0 && !editingWorkspace && Boolean(prContext);
    return <li
      className={cn(
        "workspace workspace-group pane-item relative flex flex-col rounded-md transition-opacity duration-[var(--dur-fast)] ease-out motion-reduce:transition-none",
        selected && "is-selected",
        workerSelected && "has-selected-agent",
        collapsed && "is-collapsed",
        context && "is-filter-context",
        draggingRow && "is-dragging opacity-55",
        liftedRow && "is-lifted z-[2] bg-elevated shadow-card",
        tabDrop && "is-tab-drop",
        drop === "before" && DROP_BEFORE_CLASS,
        drop === "after" && DROP_AFTER_CLASS,
      )}
      key={workspace.workspace_id}
      data-workspace={workspace.workspace_id}
      data-branch={branchTitle ?? undefined}
      data-drop={drop}
      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; }}
      onDrop={(event) => onDrop(event, workspace.workspace_id)}
    >
      <div className={cn(
        "workspace-header group/wh relative flex items-center min-w-0 pr-[var(--space-6)] rounded-md transition-[background-color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none",
        twoLine ? "min-h-[var(--side-row-2)]" : "min-h-[var(--side-row)]",
        nested && "pl-[var(--side-box)]",
        selected && "[&_.sidebar-mark]:text-text",
        context && "[.machine-group:not(.is-offline)_&_.sidebar-mark]:text-text-dim [.machine-group:not(.is-offline)_&_.sidebar-mark_.agent-mark]:text-text-dim",
        tabDrop && "bg-accent-tint [box-shadow:inset_0_0_0_calc(2*var(--hairline))_var(--accent)] forced-colors:[outline:calc(2*var(--hairline))_solid_Highlight] forced-colors:outline-offset-[calc(-2*var(--hairline))]",
      )}
        onMouseDownCapture={(event) => { if ((event.button === 2 || (event.button === 0 && event.ctrlKey)) && !(event.target as HTMLElement).closest("input")) event.preventDefault(); }}
        onContextMenu={(event) => onRowContextMenu(event, toggleMenu)}>
        {/* a workspace leads with its own face, the project's icon or else a folder; when linked
            worktrees sit under it, that face is also the fold, and turns to an open or closed folder under a pointer */}
        {nested ? null : children.length > 0 && repoKey !== undefined ? <button
          type="button"
          className="sidebar-row-action workspace-toggle group/wt relative flex-[0_0_var(--side-box)] w-[var(--side-box)] self-stretch h-auto rounded-md text-text hover:text-text-strong [&_.sidebar-mark]:basis-auto [&_.sidebar-mark]:w-auto [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] group-hover/wh:[&_.sidebar-mark]:invisible focus-visible:[&_.sidebar-mark]:invisible [@media(hover:none)]:[&_.sidebar-mark]:invisible [@media(pointer:coarse)]:z-[1] [@media(pointer:coarse)]:basis-[var(--touch-target)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:ms-[calc(var(--side-box)-var(--touch-target))] [@media(pointer:coarse)]:me-0 [@media(pointer:coarse)]:ps-[calc(var(--touch-target)-var(--side-box))]"
          aria-label={collapsed ? t("Expand worktrees of {name}", { name: workspace.label }) : t("Collapse worktrees of {name}", { name: workspace.label })}
          title={collapsed ? t("Expand worktrees of {name}", { name: workspace.label }) : t("Collapse worktrees of {name}", { name: workspace.label })}
          aria-expanded={!collapsed}
          aria-controls={contentsId}
          onClick={() => toggleWorktrees(repoKey, collapsed)}
        >{face}<span className="workspace-toggle-fold absolute inset-0 hidden items-center justify-center group-hover/wh:flex group-focus-visible/wt:flex [@media(hover:none)]:flex [@media(pointer:coarse)]:start-[calc(var(--touch-target)-var(--side-box))]" aria-hidden="true">{collapsed ? <Folder /> : <FolderOpen />}</span></button> : face}
        <RosterPanes machineId={machineId} panes={statusPanes}>{(live) => {
          const pane = store.pane(machineId, initialPane);
          // the row says what it says without one; a press shows the project's Collie, which can stand in one of its
          // worktrees: from there the next press leads to this workspace's own pane
          const away = linked ? undefined : collieOffer({ collie }, workspace, snapshot);
          const opens = panes.find((candidate) => collies.includes(candidate.pane_id))
            ?? (away === selectedPaneId ? undefined : snapshot?.panes.find((candidate) => candidate.pane_id === away)) ?? pane;
          const groupStatus = online ? rollupStatus(live.map((candidate) => sidebarStatus(machineId, candidate))) : undefined;
          const foldedChildDone = collapsed && live.some((candidate) => candidate.workspace_id !== workspace.workspace_id && sidebarStatus(machineId, candidate) === "done");
          // A sibling's unread completion must not mask work in the pane named on this row.
          // Keep blocked, failed, and folded child worktree finishes, as well as normal rollups for other rows.
          const rowStatus = groupStatus === "done" && !foldedChildDone && sidebarStatus(machineId, pane) === "working"
            ? "working" : groupStatus;
          // Two lines lead with the workspace's name, as herdr's sidebar does, and say under it what the pane it opens is on;
          // a shell's "~" (its home folder) names nothing, nor does the pane id a pane without a title falls back to
          const rawPaneTitle = displayPaneTitle(pane);
          const paneEntry = agentByPane.get(pane.pane_id);
          const activeTab = tabById.get(pane.tab_id);
          const workspaceTabs = tabsByWorkspace.get(workspace.workspace_id) ?? EMPTY_TABS;
          const activeTabPlace = activeTab ? workspaceTabs.findIndex((candidate) => candidate.tab_id === activeTab.tab_id) + 1 || activeTab.number : undefined;
          const activeCustomTab = activeTab ? customTabLabel(activeTab, activeTabPlace) : null;
          const activeSinglePaneTab = (paneCountByTab.get(pane.tab_id) ?? 1) === 1;
          const tabPaneOverride = paneEntry && !pane.label?.trim() && activeSinglePaneTab && activeCustomTab !== null && activeCustomTab !== workspace.label ? activeCustomTab : null;
          const learnedPaneTitle = paneEntry && autoTabNames
            ? learnedAgentTitle(pane, pane.title?.trim() || paneTitle(pane), machineId, firstLines, paneEntry.canonicalAgent)
            : null;
          const syncedPaneTitle = tabPaneOverride ?? learnedPaneTitle;
          const shownPaneTitle = syncedPaneTitle ?? rawPaneTitle;
          const saysPane = syncedPaneTitle !== null || (shownPaneTitle !== pane.pane_id && (Boolean(pane.label?.trim()) || !isHomeTitle(shownPaneTitle)));
          const place = twoLine ? unsaidLine(rowTitle, [saysPane ? shownPaneTitle : null, secondaryBranch, pane.cwd ? folderName(pane.cwd) : null]) : null;
          return <div
          className="pane-select workspace-select flex flex-auto items-center self-stretch min-w-0 p-0 bg-transparent border-0 rounded-md text-text text-left cursor-pointer focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] focus-visible:scroll-my-[calc(var(--ring-offset)+var(--space-1))] [@media(hover:none)_and_(pointer:coarse)]:active:opacity-100"
          role="button"
          tabIndex={0}
          draggable={!coarsePointer && !editingWorkspace && !placed}
          onDragStart={(event) => { if (!editingWorkspace) onDragStart(event, workspace.workspace_id, pane.pane_id); }}
          onDragEnd={() => setDragWorkspaceId(null)}
          aria-keyshortcuts={fixed ? undefined : "Alt+ArrowUp Alt+ArrowDown"}
          aria-description={fixed ? undefined : `${t("Reorder workspace {name}", { name: workspace.label })} · ${t("Drag to reorder · Alt+↑/↓")}`}
          data-pane={pane.pane_id}
          aria-current={selected ? "true" : undefined}
          aria-expanded={foldable ? !agentsAway : undefined}
          title={[`${pane.pane_id} — ${rowTitle}`, branchNote, ...paths, paneTitle(pane), agentsTitle(workspace)].filter(Boolean).join(" — ")}
          onPointerEnter={() => { if (online && !selected && opens.agent != null) scheduleHoverPrefetch(`sidebar-ws:${machineId}:${opens.pane_id}`, () => warmPaneSwitch(pressPane, machineId, opens.pane_id)); }}
          onPointerLeave={() => cancelHoverPrefetch()}
          onFocus={() => { if (online && !selected && opens.agent != null) scheduleHoverPrefetch(`sidebar-ws:${machineId}:${opens.pane_id}`, () => warmPaneSwitch(pressPane, machineId, opens.pane_id)); }}
          onBlur={() => cancelHoverPrefetch()}
          onPointerDown={(event) => { if (event.button === 0 && !event.ctrlKey && !selected && opens.agent != null) immediatePanePrefetch(pressPane, machineId, opens.pane_id); }}
          onClick={() => { if (foldable) toggleFold(); else actions.selectPane(opens.pane_id); }}
          onKeyDown={(event) => {
            onRowKeyDown(event, workspace.workspace_id);
            if (event.defaultPrevented) return;
            if (foldable && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
              event.preventDefault();
              // judged by what the row says (its agents shown or not): under a filter a folded repository can show its
              // agents, and then ArrowLeft folds them away again rather than opening the worktrees
              if ((event.key === "ArrowLeft") === agentsAway) return;
              if (repoFold) toggleWorktrees(repoKey, event.key === "ArrowRight");
              else toggleFold();
              return;
            }
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            if (foldable) toggleFold(); else actions.selectPane(opens.pane_id);
          }}
        >
          {/* a compact top-level row keeps its face alone; a worktree, which has none, keeps its mark */}
          {(!compact || nested) && rowMark(pane, workspace.worktree?.is_linked_worktree === true)}
          {editingWorkspace ? <input
            className="input workspace-rename-input flex-auto min-w-0 h-[calc(var(--control-h)-var(--space-2))] ml-[calc(-1*var(--space-1))] py-0 pr-[var(--space-2)] pl-[calc(var(--space-1)-var(--hairline))] focus-visible:outline-offset-[var(--ring-inset-offset)]"
            aria-label={t("Workspace name")}
            autoFocus
            maxLength={MAX_LABEL_CHARS}
            value={workspaceLabel}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setWorkspaceLabel(event.target.value)}
            onBlur={() => setEditingWorkspaceId(null)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "Enter") saveWorkspaceRename(workspace.workspace_id);
              if (event.key === "Escape") setEditingWorkspaceId(null);
            }}
          /> : place !== null ? <span className="workspace-copy is-two-line flex flex-col items-stretch justify-center flex-auto gap-[var(--space-1)] min-w-0">
            <span className="workspace-line flex items-baseline gap-[var(--space-2)] min-w-0">
              <span className={cn("workspace-name flex-[0_1_auto] min-w-0 overflow-hidden text-md leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap", selected ? "text-text-strong font-[var(--fw-selected)]" : "text-text-dim font-[var(--fw-regular)]", context && FILTER_DIM_TEXT)}>{rowTitle}</span>
              {foldedCount > 0 && <span className="workspace-fold-count flex-none text-text-dim text-xs tabular-nums leading-[var(--lh-tight)]" aria-hidden="true">+{foldedCount}</span>}
              {filterNote}
            </span>
            {place && <span className="workspace-place min-w-0 overflow-hidden text-text-dim text-xs leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap">{place}</span>}
          </span> : <span className="workspace-copy flex items-baseline flex-auto gap-[var(--space-2)] min-w-0">
            <span className={cn("workspace-name flex-[0_1_auto] min-w-0 overflow-hidden text-md leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap", selected ? "text-text-strong font-[var(--fw-selected)]" : "text-text-dim font-[var(--fw-regular)]", context && FILTER_DIM_TEXT)}>{shownTitle}</span>
            {!compact && secondaryBranch && <span className={cn("worktree-workspace-label flex-1 min-w-0 overflow-hidden text-text-dim text-xs leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap", context && selected && "hidden")}>{secondaryBranch}</span>}
            {branchTail && <span className={cn("workspace-branch-tail flex-[0_99999_auto] min-w-0 overflow-hidden text-text-dim text-sm leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap", !menuOpen && "[@media(hover:hover)_and_(pointer:fine)]:invisible [@media(hover:hover)_and_(pointer:fine)]:group-hover/wh:visible [@media(hover:hover)_and_(pointer:fine)]:group-focus-within/wh:visible")}>{branchTail}</span>}
            {foldedCount > 0 && <span className="workspace-fold-count flex-none text-text-dim text-xs tabular-nums leading-[var(--lh-tight)]" aria-hidden="true">+{foldedCount}</span>}
            {filterNote}
          </span>}
          <span className={PANE_META_CLASS}>
            <span className="visually-hidden">{markName(pane)}</span>
            {online && pane.restore_error ? <RestoreErrorBadge reason={pane.restore_error} /> : <StatusBadge compact status={rowStatus} />}
          </span>
        </div>;
        }}</RosterPanes>
        <div className={cn(
          "workspace-actions items-center flex-none",
          editingWorkspace ? "hidden" : "flex",
          !editingWorkspace && !twoLine && (hasPrBadge
            ? "[@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:relative [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:z-[1] [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:self-stretch [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:w-[var(--space-6)] [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:-ml-[var(--space-6)] [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:[&_.sidebar-row-action]:w-full"
            : "[@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:absolute [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:inset-y-0 [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:right-[var(--space-6)] [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:w-[var(--space-6)] [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:[&_.sidebar-row-action]:w-full"),
          !editingWorkspace && (menuOpen
            ? cn("overflow-visible opacity-100 visible", twoLine ? "w-auto" : "w-auto [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:w-[var(--space-6)]")
            : cn(
                "w-0 overflow-hidden opacity-0 invisible group-focus-within/wh:w-auto group-focus-within/wh:overflow-visible group-focus-within/wh:opacity-100 group-focus-within/wh:visible group-hover/wh:w-auto group-hover/wh:overflow-visible group-hover/wh:opacity-100 group-hover/wh:visible [@media(pointer:coarse)]:w-auto [@media(pointer:coarse)]:overflow-visible [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:visible",
                !twoLine && "group-focus-within/wh:[@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:w-[var(--space-6)] group-hover/wh:[@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:w-[var(--space-6)]",
                !twoLine && hasPrBadge && "[@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:pointer-events-none group-focus-within/wh:[@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:pointer-events-auto group-hover/wh:[@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:pointer-events-auto",
                selected && "[@media(max-width:768px)]:w-auto [@media(max-width:768px)]:overflow-visible [@media(max-width:768px)]:opacity-100 [@media(max-width:768px)]:visible",
              )),
        )}>
          <button type="button" className="sidebar-row-action row-menu-toggle" aria-label={t("More for {title}", { title: rowTitle })} aria-haspopup={sheet ? "dialog" : "menu"} aria-expanded={menuOpen}
            onPointerEnter={() => {
              if (!online || watching) return;
              prefetchAgentKinds(machineId, fetchAgentKinds);
              if (worktreesOffered && !linked && (workspace.worktree || repositoryWorkspaces.has(workspace.workspace_id))) {
                prefetchWorktreeListing(machineId, workspace.workspace_id, listWorktrees, { repoKey, lifetime: snapshot?.herdr_lifetime });
              }
            }}
            onFocus={() => {
              if (!online || watching) return;
              prefetchAgentKinds(machineId, fetchAgentKinds);
              if (worktreesOffered && !linked && (workspace.worktree || repositoryWorkspaces.has(workspace.workspace_id))) {
                prefetchWorktreeListing(machineId, workspace.workspace_id, listWorktrees, { repoKey, lifetime: snapshot?.herdr_lifetime });
              }
            }}
            onClick={(event) => toggleMenu(event.currentTarget)}>
            <Ellipsis aria-hidden="true" />
          </button>
        </div>
        {hasPrBadge && prContext && (
          <WorkspacePrBadge
            prs={workspacePrs}
            onOpenPanel={(pr) => prContext.onOpenWorkspacePr({
              machineId,
              paneId: initialPane.pane_id,
              workspaceTitle: rowTitle,
              branch: workspacePrs[0]?.head_ref,
              checkoutPath: workspace.worktree?.checkout_path ?? initialPane.cwd ?? "",
              prs: workspacePrs,
              initialPr: pr,
            })}
          />
        )}
      </div>
      {inlineError?.workspaceId === workspace.workspace_id && <p className={INLINE_ERROR_CLASS} role="alert">{inlineError.message}{inlineError.detail !== null && <><br /><code>{inlineError.detail}</code></>}</p>}
      {/* the worktrees drawn under it go on from the same branch: the last agent is a tee, not an elbow */}
      {workers.length > 0 && <ul className={cn("workspace-agents m-0 p-0 list-none", nested ? "[--agent-indent:calc(2*var(--side-box))]" : "[--agent-indent:var(--side-box)]")} aria-label={hasShellWorkers ? t("Panes in {name}", { name: rowTitle }) : t("Agents in {name}", { name: rowTitle })} data-more={children.some((child) => !collapsed || child.workspace_id === viewedWorkspaceId) ? "" : undefined}>{workers.map(renderAgentRow)}</ul>}
    </li>;
  };

  const renderGroup = ({ workspace, children }: WorkspaceGroup<WorkspaceInfo>) => {
    const folded = worktreesFolded(workspace.worktree?.repo_key ?? "", children);
    const shownChildren = children.filter((child) => !folded || child.workspace_id === viewedWorkspaceId);
    const childrenHidden = shownChildren.length === 0;
    const afterChildren = dropMark?.id === workspace.workspace_id && dropMark.children;
    return <Fragment key={workspace.workspace_id}>
      {renderWorkspaceRow(workspace, children, false, dropMark?.id === workspace.workspace_id && (!dropMark.children || childrenHidden) ? dropMark.side : undefined)}
      {children.length > 0 && <li
        className={cn("worktree-children", afterChildren && !childrenHidden && DROP_AFTER_CLASS)}
        id={`${rosterId}-worktrees-${encodeURIComponent(workspace.workspace_id)}`}
        hidden={childrenHidden}
        data-drop={afterChildren && !childrenHidden ? "after" : undefined}
      ><ul className={WORKSPACE_LIST_CLASS}>
        {shownChildren.map((child) => renderWorkspaceRow(child, [], true, dropMark?.id === child.workspace_id ? dropMark.side : undefined))}
      </ul></li>}
    </Fragment>;
  };

  return (
    <div className={cn("machine-workspaces", twoLine ? "is-two-line" : "[@media(pointer:fine)]:[--side-row:calc(var(--control-h)-var(--space-1)-var(--hairline)*2)]")} data-machine={online && !watching ? machineId : undefined} ref={workspaceRoot}>
      <nav className="sidebar-list py-0 px-[var(--side-gutter)]" aria-label={t("Herdr workspaces")}>
        <>
          <p className={loadingWords === null ? "visually-hidden" : "tree-state"} role="status">{loadingWords}</p>
          {snapshot && snapshot.workspaces.length === 0 && (
            <div className="tree-state-empty flex flex-col items-center gap-[var(--space-3)] my-[var(--space-2)] mx-0 p-[var(--space-4)] [border:var(--hairline)_dashed_var(--border)] rounded-md text-center">
              <p className="tree-state p-0" role="status">{t("No workspaces yet")}</p>
              <button type="button" className="btn"
                onPointerEnter={() => { if (online && !watching) prefetchAgentKinds(machineId, fetchAgentKinds); }}
                onFocus={() => { if (online && !watching) prefetchAgentKinds(machineId, fetchAgentKinds); }}
                onClick={() => { tally(() => actions.counted?.("new_workspace", "button")); actions.openNewSession(); }}><Plus aria-hidden="true" />{t("New workspace")}</button>
            </div>
          )}
          {visibleGroups.pinned.some(({ workspace }) => (panesByWorkspace.get(workspace.workspace_id)?.length ?? 0) > 0) && <>
            <p className={PINNED_LABEL_CLASS} aria-hidden="true"><span className={PINNED_LABEL_SPAN_CLASS}><Pin />{t("Pinned")}</span></p>
            <ul className={cn(WORKSPACE_LIST_CLASS, "workspace-list-pinned", PINNED_LIST_CLASS)} aria-label={t("Pinned")}>{visibleGroups.pinned.map(renderGroup)}</ul>
          </>}
          <ul className={WORKSPACE_LIST_CLASS}>{visibleParts.people.map(renderGroup)}</ul>
          {visibleParts.background.length > 0 && <>
            <button type="button" className="workspace-background-toggle flex items-center w-full min-h-[var(--side-row)] mt-[var(--space-2)] mx-0 mb-0 p-0 border-0 rounded-md bg-transparent text-text-dim text-meta font-[var(--fw-semibold)] leading-[var(--lh-tight)] cursor-pointer hover-fine:hover:text-text" aria-expanded={!backgroundFolded} aria-controls={`${rosterId}-background`} onClick={toggleBackground}>
              {backgroundFolded ? <ChevronRight className="workspace-background-caret flex-none w-[var(--space-4)] h-[var(--space-4)] mx-[calc((var(--side-box)-var(--space-4))/2)]" aria-hidden="true" /> : <ChevronDown className="workspace-background-caret flex-none w-[var(--space-4)] h-[var(--space-4)] mx-[calc((var(--side-box)-var(--space-4))/2)]" aria-hidden="true" />}
              <span>{t("Background workspaces")}</span><span className="workspace-background-count w-[var(--side-box)] ml-auto font-normal text-text-dim tabular-nums text-center">{visibleParts.background.length}</span>
            </button>
            <ul className={cn(WORKSPACE_LIST_CLASS, "workspace-list-background")} id={`${rosterId}-background`} aria-label={t("Background workspaces")}>{visibleParts.shown.map(renderGroup)}</ul>
          </>}
          {inlineError && inlineError.workspaceId === undefined && (
            <p className={INLINE_ERROR_CLASS} role="alert">{inlineError.message}{inlineError.detail !== null && <><br /><code>{inlineError.detail}</code></>}</p>
          )}
        </>
      </nav>
      {/* the menu names the workspace it is for above its items (G-022): the popover covers the row */}
      {menu && <RowMenu anchor={menu.anchor} point={menu.point} restoreFocusTo={menu.previousFocus} title={menu.title} subtitle={menu.place} items={menuItems(menu)} onClose={closeMenu}
        header={<span className="row-menu-target"><span className="row-menu-target-name" title={menu.title}>{menu.title}</span>{menu.place && <span className={`row-menu-target-place${menu.place === menu.workspace.label ? "" : " is-literal"}`} title={menu.place}>{menu.place}</span>}</span>} />}
      {agentMenu?.workspaces && <RowMenu key="workspaces" anchor={agentMenu.anchor} point={agentMenu.point} restoreFocusTo={agentMenu.previousFocus} title={t("Move {tab} to", { tab: agentMenu.title })} onClose={closeAgentMenu}
        header={<span className="row-menu-target"><span className="row-menu-target-name">{t("Move {tab} to", { tab: agentMenu.title })}</span></span>}
        items={agentMenuMoves(agentMenu)} />}
      {agentMenu && !agentMenu.workspaces && <RowMenu key="agent" anchor={agentMenu.anchor} point={agentMenu.point} restoreFocusTo={agentMenu.previousFocus} title={agentMenu.title} subtitle={agentMenu.place ?? undefined} items={agentMenuItems(agentMenu)} onClose={closeAgentMenu}
        header={<span className="row-menu-target"><span className="row-menu-target-name" title={agentMenu.title}>{agentMenu.title}</span>{agentMenu.place && <span className="row-menu-target-place" title={agentMenu.place}>{agentMenu.place}</span>}</span>} />}
      {confirm && <ConfirmDialog title={confirm.title} body={confirm.body} confirmLabel={confirm.action ?? t("Close")} onConfirm={confirm.run} escalation={confirm.escalation} onClose={() => setConfirm(null)} />}
      {worktreeDialog && <WorktreeDialog mode={worktreeDialog.mode} workspace={worktreeDialog.workspace} onClose={() => setWorktreeDialog(null)} onOpenPane={(paneId) => { setWorktreeDialog(null); actions.selectPane(paneId); }} onOpened={(opened) => {
        const repoKey = worktreeDialog.workspace.worktree?.repo_key;
        rememberOpened(opened, repoKey);
        revealOpenedWorkspace.current = opened.workspace_id;
        if (repoKey) toggleWorktrees(repoKey, true);
        setWorktreeDialog(null);
        if (opened.agent_started === true) actions.agentStarted(machineId, opened.pane_id);
        actions.selectPane(opened.pane_id);
      }} />}
    </div>
  );
});
