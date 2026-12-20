import { machineOnline } from "../lib/relay/pcSession.ts";
import { tally } from "../lib/usageCounters.ts";
import type { TelemetryAction } from "../../../../packages/protocol/telemetry.ts";
import { moveDestinations } from "../lib/layoutTargets.ts";
import { useAppLayout, MachineContext, useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type MutableRefObject, type ReactNode } from "react";
import { ArrowDownAZ, ArrowRightToLine, Bell, Columns2, CopyX, CornerLeftUp, Folder, FolderInput, FolderOpen, FolderSearch, GitBranch, Globe, History, ListFilter, LoaderCircle, Maximize2, MessageSquarePlus, Minimize2, Monitor, PanelLeft, Pencil, Pin, Plus, Puzzle, RefreshCw, RotateCcw, Rows2, Search, Settings, SunMoon, SwitchCamera, TextSearch, X } from "lucide-react";

import "./CommandPalette.css";
import { MENU_HEADING_CLS, menuItemClasses } from "./ui/menuClasses.ts";

import type { DirectoryListing, HerdrPane, PluginActions, SessionSnapshot, TabInfo } from "../../../../packages/protocol/protocol.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { ApiError } from "@ovis/sdk/host";
import { knownStatus, STATUS_WORD } from "../lib/status.ts";
import { useRosterMachines } from "../lib/rosterStore.ts";
import { useSidebarActivity } from "../lib/sidebarActivity.tsx";
import { zoomMode } from "../lib/layoutMap.ts";
import type { AppActions, PaneView } from "../lib/actions.ts";
import { FILTER_KEYS, filterKeyOf, offeredPluginActions, parseQuery, STATUS_FILTERS, statusCounts, type OfferedPluginAction, type PaletteStatusFilter } from "../lib/paletteSearch.ts";
import { actionAliases, rankByTitle, requestSettingsPage, settingsPageEntries } from "../lib/paletteSettings.ts";
import { Ownership, runPluginActionToEnd } from "../lib/pluginRun.ts";
import { modalOpenBesides, shortcutDisplayKeys, formatKeys, type ShortcutId } from "../lib/shortcuts.ts";
import { useSettings } from "../lib/settings.ts";
import { usePaneLocked } from "../lib/paneLocks.ts";
import { tabsToBulkClose, type TabCloseScope } from "../lib/tabBulkClose.ts";
import { AgentMark } from "./AgentMark.tsx";
import { displayPaneTitle, StatusBadge } from "./SidebarParts.tsx";
import { useSettingsPages } from "../lib/settingsPages.ts";
import { folderName, taskTitle, unsaidLine } from "../lib/paneName.ts";
import { agentTabName } from "../lib/sidebarAgents.ts";
import { autoTabLabel, customTabLabel, tabLabel } from "../lib/tabName.ts";
import { shownTabLabels, subscribeTabLabels } from "../lib/tabLabels.ts";
import { useT } from "../lib/i18n.ts";
import { useEdgeFades } from "../lib/useEdgeFades.ts";
import { focusInOtherModal, nativeModalOver } from "../lib/useFocusTrap.ts";
import { localPageAddress, panelUrl } from "../lib/webPanel.ts";
import { paneCovered } from "../lib/panePresentation.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { Button } from "./ui/Button.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialog } from "./ui/Dialog.tsx";
import { kbdClasses, UiKbd } from "./ui/Kbd.tsx";
import { useSessionHistoryOffered } from "../lib/useSessionHistoryOffered.ts";
import { useRepositoryWorkspaces } from "../lib/repositoryWorkspaces.ts";
import { useWorktreeBranches } from "../lib/useWorktreeBranches.ts";
import { worktreeLabel } from "../lib/worktreeName.ts";
import { browseEntries, folderQuery, folderQueryFor, homeRelative, matchFolders, pinnedFolders, requestFilesFolder } from "../lib/paletteFolders.ts";
import { currentSidebarPins, subscribeSidebarPins } from "../lib/sidebarPins.ts";
import { recentDirectories } from "../lib/recent-directories.ts";

import { availableTarget, groupMachinePanes, loadRecentTargets, rankMachinePanes, recentTargets, rememberTarget, targetKey, RECENT_KEY, RECENT_SHOWN, type MachineBranches, type MachinePane, type RecentPane } from "../lib/machinePalette.ts";
import { worktreeWorkspaceSignature, type WorkspaceBranch } from "../lib/worktreeBranches.ts";
const FOLDERS_SHOWN = 5;

interface CommandPaletteProps {
  open: boolean;
  initialQuery?: string;
  onClose: () => void;
  machines: readonly Machine[];
  onSelect(machineId: string, paneId: string): void;
  snapshot: SessionSnapshot | null;
  online: boolean;
  selectedPaneId: string | null;
  view: PaneView;
  actions: AppActions;
  /** this device may only watch: the PCs refuse it their checkouts, so no branch is read (#2250) */
  watching?: boolean;
  /** False when an eager host (AppDialogs) already owns phone Back history synchronously on open. */
  manageBack?: boolean;
  /** Updated with whether the palette allows Back dismissal (false while a plugin action runs). */
  canCloseRef?: MutableRefObject<() => boolean>;
}

interface PaletteAction {
  id: string;
  label: string;
  icon: ComponentType;
  shortcut?: ShortcutId;
  detail?: string | undefined;
  keepOpen?: boolean;
  run: () => void;
}

interface PaneRow extends MachinePane { kind: "pane" }
interface ActionRow { kind: "action"; action: PaletteAction }
interface PluginRow { kind: "plugin"; offered: OfferedPluginAction }
interface FolderRow { kind: "folder"; id: string; label: string; path: string; detail: string | null; icon: ComponentType }
type PaletteRow = PaneRow | ActionRow | PluginRow | FolderRow;

type BrowseError = "invalid" | "failed";
interface FolderBrowse { directory: string; listing: DirectoryListing | null; error: BrowseError | null }

interface PaletteSectionView {
  id: string;
  heading: string;
  machineName?: string | undefined;
  workspaceId?: string;
  machineId?: string;
  branch: string | null;
  placeNamesWorkspace: boolean;
  rows: PaletteRow[];
}

interface PaletteSelection {
  key: string | null;
  index: number;
}

const NO_SELECTION: PaletteSelection = { key: null, index: 0 };

function pluginActionKey({ plugin, action }: OfferedPluginAction): string {
  return `${plugin.plugin_id}.${action.action_id}`;
}

function rowKey(sectionId: string, row: PaletteRow): string {
  return `${sectionId}:${row.kind === "pane" ? targetKey(row) : row.kind === "action" ? row.action.id : row.kind === "folder" ? row.id : pluginActionKey(row.offered)}`;
}

function lastSegment(path: string): string {
  return path.replace(/[\\/]+$/u, "").split(/[\\/]/u).pop() || path;
}

function childPath(parent: string, name: string): string {
  return parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
}

function storeRecent(recent: RecentPane[]): RecentPane[] {
  try { window.localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch { /* private mode: keep this page's history */ }
  return recent;
}

interface BranchInventory { signature: string; branches: ReadonlyMap<string, WorkspaceBranch> }
function PaletteBranchReader({ machine, onChange }: { machine: Machine; onChange(machineId: string, inventory: BranchInventory): void }) {
  const { branches } = useWorktreeBranches(machine.snapshot, machineOnline(machine));
  const signature = worktreeWorkspaceSignature(machine.snapshot?.workspaces ?? []);
  useEffect(() => { onChange(machine.id, { signature, branches }); }, [machine.id, signature, branches, onChange]);
  return null;
}

function panePath(pane: HerdrPane): string {
  return pane.foreground_cwd ?? pane.cwd ?? "";
}

function branchBeside(label: string, branch: string | null | undefined): string | null {
  if (!branch || branch === label || worktreeLabel(branch) === label) return null;
  return branch;
}

// the status chips stay one row that scrolls sideways and fades the edge chips lie past; its own component so the
// fades follow each mount of the row (`>` drops it)
function PaletteFilters({ label, onKeyDown, children }: { label: string; onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  useEdgeFades(row, "inline");
  return (
    <div
      ref={row}
      className="palette-filters flex flex-none gap-1.5 px-3 py-2 overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden bg-transparent border-b border-border-hairline"
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

const KBD_CLS = kbdClasses("kbd min-w-[var(--kbd-h)]");

function ShortcutHint({ shortcutId }: { shortcutId?: ShortcutId | undefined }) {
  const { settings } = useSettings();
  if (!shortcutId) return null;
  const keys = formatKeys(shortcutDisplayKeys(shortcutId, settings.shortcutOverrides));
  if (keys.length === 0) return null;
  return <span className="palette-shortcut [@media(min-width:481px)]:inline-flex [@media(max-width:480px)]:hidden flex-none gap-1 ml-auto" aria-label={keys.join(" + ")}>{keys.map((key) => <UiKbd className={KBD_CLS} key={key}>{key}</UiKbd>)}</span>;
}

const PALETTE_SCRIM_CLASS =
  "palette-scrim [@media(min-width:641px)]:[&.palette-scrim]:items-start [@media(min-width:641px)]:pt-[var(--palette-top)] [@media(max-width:640px)]:[&.palette-scrim]:items-end [@media(max-width:640px)]:pt-0";
const PALETTE_DIALOG_CLASS =
  "menu command-palette [&.command-palette]:bg-surface-overlay [&.command-palette]:border-border-hairline-active [&.command-palette]:shadow-dialog [@media(min-width:641px)]:[&.command-palette]:rounded-xl [@media(max-width:640px)]:[&.command-palette]:rounded-t-xl [@media(max-width:640px)]:[&.command-palette]:rounded-b-none px-0 pt-0 [@media(min-width:641px)]:w-[min(100%,var(--palette-w))] [@media(min-width:641px)]:max-h-[calc(100%-var(--palette-top)-var(--space-4))] [@media(min-width:641px)]:pb-0 [@media(max-width:640px)]:w-full [@media(max-width:640px)]:h-[calc(100%-max(var(--space-8),calc(env(safe-area-inset-top,0px)+var(--space-2))))] [@media(max-width:640px)]:max-h-[calc(100%-max(var(--space-8),calc(env(safe-area-inset-top,0px)+var(--space-2))))] [@media(max-width:640px)]:pb-[env(safe-area-inset-bottom,0px)] [@media(max-width:640px)]:[[data-keyboard]_&]:pb-0";
const PALETTE_FILTER_CHECKED_DEFAULT = "aria-checked:bg-hover aria-checked:text-text-strong";
const PALETTE_FILTER_CHECKED: Partial<Record<PaletteStatusFilter, string>> = {
  blocked: "aria-checked:bg-status-blocked-tint aria-checked:border-transparent aria-checked:text-status-blocked forced-colors:aria-checked:border-current",
  working: "aria-checked:bg-status-working-tint aria-checked:border-transparent aria-checked:text-status-working forced-colors:aria-checked:border-current",
  done: "aria-checked:bg-status-done-tint aria-checked:border-transparent aria-checked:text-status-done forced-colors:aria-checked:border-current",
};

const PALETTE_ACTIONS: Partial<Record<string, TelemetryAction>> = {
  new: "new_workspace", "new-tab": "new_tab", "split-right": "split", "split-down": "split", "split-right-open": "split", "split-down-open": "split",
  sidebar: "sidebar", settings: "settings", files: "files",
};

export function countPaletteRow(actions: Pick<AppActions, "counted">, id: string): void {
  const counted = paletteUse(id);
  if (counted) tally(() => actions.counted?.(counted, "palette"));
}

export function paletteUse(id: string): TelemetryAction | undefined {
  return PALETTE_ACTIONS[id];
}

export function CommandPalette({ open, initialQuery = "", onClose, machines: listed, onSelect, snapshot, online, selectedPaneId, view, actions, watching = false, manageBack = true, canCloseRef }: CommandPaletteProps) {
  const machines = useRosterMachines(listed, open);
  const t = useT();
  const { settings } = useSettings();
  const firstLines = useSyncExternalStore(subscribeTabLabels, shownTabLabels, shownTabLabels);
  const machineId = useMachineId();
  const paneLocked = usePaneLocked(machineId);
  const api = useMachineApi();
  const touch = useMediaQuery("(pointer: coarse)");
  const settingsPages = useSettingsPages();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PaletteStatusFilter>("all");
  const [selection, setSelection] = useState<PaletteSelection>(NO_SELECTION);
  const [plugins, setPlugins] = useState<PluginActions[]>([]);
  const [running, setRunning] = useState<string | null>(null);
  const [pluginError, setPluginError] = useState<string | null>(null);
  const owner = useRef<Ownership | null>(null);
  owner.current ??= new Ownership();
  const loadRecent = () => loadRecentTargets((key) => window.localStorage.getItem(key), [machineId, ...machines.map((machine) => machine.id).filter((id) => id !== machineId)]);
  const [recentPaneIds, setRecentPaneIds] = useState<RecentPane[]>(loadRecent);
  const [browse, setBrowse] = useState<FolderBrowse>({ directory: "", listing: null, error: null });
  const [home, setHome] = useState<string | null>(null);
  const [recentFolders, setRecentFolders] = useState<string[]>([]);
  const pins = useSyncExternalStore(subscribeSidebarPins, currentSidebarPins);
  const inputRef = useRef<HTMLInputElement>(null);
  // a pane picked here is where the keyboard goes: giving it back to the opener (a sibling pane
  // still mounted in the split) would select that pane again (PaneCanvas onFocusCapture)
  const navigated = useRef(false);
  useLayoutEffect(() => { if (open) navigated.current = false; }, [open]);
  const surface = useRef<HTMLDivElement>(null);
  const [overDialog, setOverDialog] = useState(false);
  useLayoutEffect(() => { if (open) setOverDialog(modalOpenBesides(surface.current)); }, [open]);
  useEffect(() => {
    if (!canCloseRef) return;
    canCloseRef.current = () => running === null;
    return () => { canCloseRef.current = () => true; };
  }, [canCloseRef, running]);
  usePhoneSheetBack(() => { if (running !== null) return false; onClose(); }, open && manageBack);
  const resultsRef = useRef<HTMLDivElement>(null);
  const [rowFocusRequest, setRowFocusRequest] = useState(0);
  const focusedRow = useRef<HTMLElement | null>(null);
  const previousRowKeys = useRef<readonly string[]>([]);
  const [inventories, setInventories] = useState<ReadonlyMap<string, BranchInventory>>(new Map());
  const onInventory = useCallback((id: string, inventory: BranchInventory): void => {
    setInventories((previous) => {
      const before = previous.get(id);
      if (before?.signature === inventory.signature && JSON.stringify([...before.branches]) === JSON.stringify([...inventory.branches])) return previous;
      return new Map(previous).set(id, inventory);
    });
  }, []);
  // the palette stays mounted while closed: what it read while driving is dropped when the device turns to watching
  useEffect(() => { if (watching) setInventories((previous) => previous.size === 0 ? previous : new Map()); }, [watching]);
  const branches = useMemo<MachineBranches>(() => watching ? new Map() : new Map(machines.flatMap((machine) => {
    const inventory = inventories.get(machine.id);
    return inventory?.signature === worktreeWorkspaceSignature(machine.snapshot?.workspaces ?? []) ? [[machine.id, inventory.branches] as const] : [];
  })), [inventories, machines, watching]);

  // Terminal attachment can move focus after the palette opens. Escape belongs to
  // this modal even then, and must not leak through to the underlying terminal.
  useLayoutEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (nativeModalOver(surface.current) || focusInOtherModal(surface.current)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", dismiss, true);
    return () => window.removeEventListener("keydown", dismiss, true);
  }, [open, onClose]);

  // In the opening commit: a passive effect leaves a render of the last search's results until a later
  // task, where a quick Tab focuses a row at an index the full list then gives to another row (#608).
  useLayoutEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setFilter("all");
    setSelection(NO_SELECTION);
    focusedRow.current = null;
    requestSettingsPage(null);
    setRecentPaneIds(loadRecent());
    setRecentFolders(recentDirectories.read(machineId));
  }, [open]);

  const folder = open ? folderQuery(query) : null;
  const folderDirectory = folder?.directory ?? null;
  const folderHidden = folder?.filter.startsWith(".") ?? false;
  const [browseAttempt, setBrowseAttempt] = useState(0);
  useEffect(() => {
    if (folderDirectory === null || !online) return;
    let alive = true;
    setBrowse((current) => current.directory === folderDirectory ? { ...current, error: null } : { directory: folderDirectory, listing: null, error: null });
    api.fetchDirectories(folderDirectory, folderHidden).then(
      (listing) => {
        if (!alive) return;
        setHome(listing.home);
        setBrowse({ directory: folderDirectory, listing, error: null });
      },
      (reason: unknown) => {
        if (alive) setBrowse({ directory: folderDirectory, listing: null, error: reason instanceof ApiError && reason.code === "invalid_cwd" ? "invalid" : "failed" });
      },
    );
    return () => { alive = false; };
  }, [folderDirectory, folderHidden, online, api, browseAttempt]);
  const browseTo = useCallback((path: string): void => {
    setQuery(folderQueryFor(path, home));
    setSelection(NO_SELECTION);
    inputRef.current?.focus();
  }, [home]);

  // A layout effect: the rows of the last opening are drawn again at once, and a tap on one must find
  // this opening's state, not a run left over from the last one nor a claim this effect is about to end.
  useLayoutEffect(() => {
    const claims = owner.current!;
    claims.end();
    setRunning(null);
    setPluginError(null);
    if (!open || !online) { setPlugins([]); return; }
    const alive = claims.claim();
    void api.fetchPluginActions().then(
      (list) => { if (alive()) setPlugins(list); },
      () => { if (alive()) setPlugins([]); },
    );
    // also on unmount: App keys the palette by PC, and the answer of the PC left behind must
    // not select its pane ID on the PC now shown, nor close that PC's palette
    return () => claims.end();
  }, [open, online, api]);

  const recentMachineIds = JSON.stringify(machines.map((machine) => machine.id));
  const selectedAvailable = selectedPaneId !== null && availableTarget(machines, { machineId, paneId: selectedPaneId }) !== null;
  useEffect(() => {
    if (selectedPaneId === null || !selectedAvailable) return;
    // The first render may precede the roster. Load legacy histories once their PC IDs are known,
    // before creating a global record that would otherwise mask their migration.
    setRecentPaneIds(storeRecent(rememberTarget({ machineId, paneId: selectedPaneId }, loadRecent())));
  }, [selectedPaneId, machineId, recentMachineIds, selectedAvailable]);

  const selectedTab = snapshot?.panes.find((pane) => pane.pane_id === selectedPaneId)?.tab_id ?? null;
  const tabPanes = selectedTab === null ? 0 : (snapshot?.panes.filter((pane) => pane.tab_id === selectedTab).length ?? 0);
  const tabLayout = selectedTab === null ? undefined : snapshot?.layouts?.find((layout) => layout.tab_id === selectedTab);
  // the mode the zoom item names, never a toggle (lib/layoutMap.ts): herdr focuses the pane and
  // then sets the tab's flag, so a toggle on a pane other than the one shown alone would unzoom the tab
  const zoom = tabLayout !== undefined && selectedPaneId !== null ? zoomMode(tabLayout, selectedPaneId) : null;
  const { rename: renameOffered, move: moveOffered, arrange: arrangeOffered, worktrees: worktreesOffered } = useAppLayout();
  const historyOffered = useSessionHistoryOffered(online);
  const splitPane = actions.splitPane;
  const zoomPane = actions.zoomPane;
  const selectedPane = snapshot?.panes.find((pane) => pane.pane_id === selectedPaneId);
  const browseStart = selectedPane && panePath(selectedPane) ? panePath(selectedPane) : null;
  const tabShown = selectedPane !== undefined;
  // the open tab's bulk closes, only where its row's menu would close a tab too (lib/tabBulkClose.ts), and never on a PC this device only watches
  const bulkCloses = (scope: TabCloseScope): boolean => !watching && !!snapshot && selectedTab !== null && tabsToBulkClose(snapshot, machineId, selectedTab, scope, settings.pinnedTabs, paneLocked).length > 0;
  const closesOthers = bulkCloses("others");
  const closesRight = bulkCloses("right");
  const { repositoryWorkspaces } = useRepositoryWorkspaces({ machineId, snapshot, online, watching, offered: worktreesOffered, listWorktrees: api.listWorktrees, readWorktreeInventory: api.readWorktreeInventory });
  const selectedWorkspaceInfo = snapshot?.workspaces.find((workspace) => workspace.workspace_id === selectedPane?.workspace_id);
  const startsWorktrees = selectedWorkspaceInfo !== undefined && (selectedWorkspaceInfo.worktree ? !selectedWorkspaceInfo.worktree.is_linked_worktree : repositoryWorkspaces.has(selectedWorkspaceInfo.workspace_id));
  const worktreeHere = online && actions.openWorktree !== undefined && worktreesOffered && !watching && startsWorktrees;
  const historyHere = online && selectedPaneId !== null && historyOffered && !watching;
  // herdr's workspace order by name (App.tsx), on the open PC where Ovis arranges its workspaces and this device drives
  const sortWorkspaces = online && !watching && arrangeOffered && (snapshot?.workspaces.length ?? 0) > 1 ? actions.sortWorkspacesByName : null;

  const paletteActions = useMemo<PaletteAction[]>(() => [
    { id: "new", label: t("New workspace"), icon: MessageSquarePlus, shortcut: "new-session", run: actions.openNewSession },
    ...(selectedPaneId !== null ? [{ id: "new-tab", label: t("New tab"), icon: Plus, shortcut: "new-tab", run: () => actions.openNewTab() }] satisfies PaletteAction[] : []),
    ...(worktreeHere ? [
      { id: "new-worktree", label: t("New worktree"), icon: GitBranch, run: () => actions.openWorktree?.("create") },
      { id: "open-worktree", label: t("Open worktree…"), icon: FolderOpen, run: () => actions.openWorktree?.("open") },
    ] satisfies PaletteAction[] : []),
    ...(historyHere ? [{ id: "session-history", label: t("Earlier sessions…"), icon: History, run: () => actions.openSessionHistory() }] satisfies PaletteAction[] : []),
    ...(selectedPaneId !== null && tabShown && renameOffered ? [{ id: "rename-tab", label: t("Rename tab"), icon: Pencil, shortcut: "rename-tab", run: actions.renameTab }] satisfies PaletteAction[] : []),
    // herdr's prefix+v and prefix+-: the new pane is opened here only when asked, as herdr's --focus
    ...(splitPane ? [
      { id: "split-right", label: t("Split pane right"), icon: Columns2, shortcut: "split-right", run: () => splitPane("right") },
      { id: "split-down", label: t("Split pane down"), icon: Rows2, shortcut: "split-down", run: () => splitPane("down") },
      { id: "split-right-open", label: t("Split pane right and open it"), icon: Columns2, run: () => splitPane("right", true) },
      { id: "split-down-open", label: t("Split pane down and open it"), icon: Rows2, run: () => splitPane("down", true) },
    ] satisfies PaletteAction[] : []),
    ...(zoomPane && zoom && tabPanes > 1 ? [{ id: "zoom", label: t(zoom === "off" ? "Unzoom pane" : "Zoom pane"), icon: zoom === "off" ? Minimize2 : Maximize2, shortcut: "zoom-pane" as const, run: () => zoomPane(zoom) }] : []),
    ...(actions.closePane && !overDialog ? [{ id: "close-pane", label: t("Close pane"), icon: X, shortcut: "close-pane" as const, run: () => { if (!modalOpenBesides(surface.current)) { tally(() => actions.counted?.("close_pane", "palette")); actions.closePane?.(); } } }] : []),
    ...(actions.closeTab && !overDialog ? [{ id: "close-tab", label: t("Close tab"), icon: X, shortcut: "close-tab" as const, run: () => { if (!modalOpenBesides(surface.current)) actions.closeTab?.(); } }] : []),
    ...(actions.closeOtherTabs && !overDialog && closesOthers ? [{ id: "close-other-tabs", label: t("Close other tabs"), icon: CopyX, run: () => { if (!modalOpenBesides(surface.current)) actions.closeOtherTabs?.(); } }] : []),
    ...(actions.closeTabsToRight && !overDialog && closesRight ? [{ id: "close-tabs-right", label: t("Close tabs to the right"), icon: ArrowRightToLine, run: () => { if (!modalOpenBesides(surface.current)) actions.closeTabsToRight?.(); } }] : []),
    { id: "view", label: t(view === "chat" ? "Switch to terminal" : "Switch to chat"), icon: SwitchCamera, shortcut: "toggle-view", run: () => actions.toggleView("palette") },
    ...(actions.searchConversation ? [{ id: "search-conversation", label: t("Search conversation"), icon: TextSearch, run: actions.searchConversation }] : []),
    { id: "sidebar", label: t("Toggle sidebar"), icon: PanelLeft, shortcut: "toggle-sidebar", run: actions.toggleSidebar },
    { id: "filter-sidebar", label: t("Filter workspaces and agents"), icon: ListFilter, run: actions.openSidebarFilter },
    ...(sortWorkspaces !== null ? [{ id: "sort-workspaces", label: t("Sort workspaces by name"), icon: ArrowDownAZ, run: () => sortWorkspaces(machineId) }] satisfies PaletteAction[] : []),
    { id: "theme", label: t("Toggle theme"), icon: SunMoon, run: actions.toggleTheme },
    { id: "settings", label: t("Settings"), icon: Settings, shortcut: "settings", run: actions.openSettings },
    { id: "add-pc", label: t("Add PC"), icon: Monitor, run: () => actions.openAddPc() },
    ...(actions.enableNotifications ? [{ id: "notifications", label: t("Enable notifications"), icon: Bell, run: actions.enableNotifications }] : []),
    ...(actions.openFiles ? [{ id: "files", label: t("Browse files"), icon: FolderOpen, run: actions.openFiles }] : []),
    ...(actions.reopenPanel ? [{ id: "reopen-panel", label: t("Reopen closed panel"), icon: RotateCcw, shortcut: "reopen-panel" as const, run: actions.reopenPanel }] : []),
    ...(online ? [{ id: "browse-folders", label: t("Browse folders"), icon: FolderSearch, keepOpen: true, run: () => browseTo(browseStart ?? home ?? "~") }] : []),
    ...(actions.openLocalPage ? [{ id: "local-page", label: t("Open a page on this PC…"), icon: Globe, keepOpen: true, run: () => { setQuery("localhost:"); setFilter("all"); setSelection(NO_SELECTION); inputRef.current?.focus(); } }] : []),
    { id: "refresh", label: t("Refresh"), icon: RefreshCw, run: actions.refresh },
  ], [actions, overDialog, surface, splitPane, zoomPane, tabPanes, zoom, view, t, selectedPaneId, tabShown, renameOffered, closesOthers, closesRight, worktreeHere, historyHere, sortWorkspaces, machineId, online, browseTo, browseStart, home]);

  const settingsActions = useMemo(() => {
    const icons = new Map(settingsPages.map(({ id, icon }) => [id, icon]));
    const entries = settingsPageEntries(t).filter(({ id }) => icons.has(id));
    const pageLabel = new Map(entries.filter((entry) => entry.section === undefined).map((entry) => [entry.id, entry.label]));
    return entries.map(({ id, section, label, aliases }) => ({ action: {
      id: section === undefined ? `settings-${id}` : `settings-${id}-${section}`,
      label,
      detail: section === undefined ? undefined : pageLabel.get(id),
      icon: icons.get(id) ?? Settings,
      run: () => { requestSettingsPage({ page: id, section }); actions.openSettings(); },
    } satisfies PaletteAction, aliases }));
  }, [actions, settingsPages, t]);
  const aliasesByAction = useMemo(() => actionAliases(t), [t]);
  const selectedWorkspace = selectedPane?.workspace_id ?? null;
  const moveActions = useMemo<PaletteAction[]>(() => selectedTab === null || selectedWorkspace === null || tabPanes !== 1 || !moveOffered ? [] : moveDestinations(snapshot?.workspaces ?? [], selectedPane, selectedWorkspace)
    .map((entry) => ({ id: `move-tab-${entry.workspace_id}`, label: t("Move tab to {workspace}", { workspace: entry.label }), icon: FolderInput,
      run: () => { void actions.moveTabToWorkspace({ machineId, tabId: selectedTab, workspaceId: entry.workspace_id, notice: true }).catch(() => undefined); } })),
  [actions, moveOffered, machineId, selectedTab, selectedWorkspace, selectedPane, snapshot?.workspaces, t, tabPanes]);

  const multiMachine = machines.length > 1;
  const selectedMachineName = machines.find((machine) => machine.id === machineId)?.name;
  const activity = useSidebarActivity();
  const statusOf = useCallback((id: string, pane: HerdrPane) => knownStatus(activity.status(id, pane)), [activity]);
  const counts = useMemo(() => {
    const total = statusCounts([]);
    for (const machine of machines) {
      if (!machineOnline(machine)) continue;
      const part = statusCounts(machine.snapshot?.panes ?? [], (pane) => statusOf(machine.id, pane));
      for (const status of STATUS_FILTERS) total[status] += part[status];
    }
    return total;
  }, [machines, statusOf]);
  const { actionsOnly, text } = parseQuery(query);

  // herdr's Goto picker: a row per pane under its workspace; `>` keeps the actions alone (T3 Code's
  // palette); a status filter is about panes, so it leaves the actions out, the plugins' with them;
  // the panes went to last lead an unsearched, unfiltered list
  const sections = useMemo<PaletteSectionView[]>(() => {
    const list: PaletteSectionView[] = [];
    if (folder !== null) {
      const listing = browse.directory === folder.directory ? browse.listing : null;
      const machineName = multiMachine ? selectedMachineName : undefined;
      const jump = (path: string, prefix: string, icon: ComponentType): FolderRow => ({ kind: "folder", id: `${prefix}:${path}`, label: lastSegment(path), path, detail: home === null ? path : homeRelative(path, home), icon });
      if (listing && folder.filter === "") {
        const { openFiles } = actions;
        const here: PaletteRow[] = [
          ...(openFiles ? [{ kind: "action" as const, action: { id: "open-folder", label: t("Open in Files"), icon: FolderOpen, run: () => { requestFilesFolder(listing.path, machineId); openFiles(); } } }] : []),
          ...(listing.parent !== null ? [{ kind: "folder" as const, id: "up", label: "..", path: listing.parent, detail: null, icon: CornerLeftUp }] : []),
        ];
        if (here.length > 0) list.push({ id: "folder-here", heading: folderQueryFor(listing.path, listing.home), machineName, branch: null, placeNamesWorkspace: false, rows: here });
      }
      const pinned = pinnedFolders(pins, machineId, snapshot?.panes ?? []);
      const pinnedRows = matchFolders(pinned, query, home, FOLDERS_SHOWN).map((path) => jump(path, "pin", Pin));
      if (pinnedRows.length > 0) list.push({ id: "pinned-folders", heading: t("Pinned folders"), machineName, branch: null, placeNamesWorkspace: false, rows: pinnedRows });
      const recentRows = matchFolders(recentFolders.filter((path) => !pinned.includes(path)), query, home, FOLDERS_SHOWN).map((path) => jump(path, "recent", History));
      if (recentRows.length > 0) list.push({ id: "recent-folders", heading: t("Recent folders"), machineName, branch: null, placeNamesWorkspace: false, rows: recentRows });
      const names = listing ? browseEntries(listing.directories, folder.filter) : [];
      if (listing && names.length > 0) list.push({ id: "folder-list", heading: t("Folders"), machineName, branch: null, placeNamesWorkspace: false, rows: names.map((name) => ({ kind: "folder", id: `dir:${name}`, label: name, path: childPath(listing.path, name), detail: null, icon: Folder })) });
      return list;
    }
    const { openLocalPage } = actions;
    const page = openLocalPage === null || (!actionsOnly && filter !== "all") || paneCovered(".command-palette, .web-panel-popup") ? null : localPageAddress(text, window.location);
    if (openLocalPage !== null && page !== null && panelUrl(page, window.location) !== null) {
      const { host, pathname, search, hash } = new URL(page);
      const rest = `${pathname}${search}${hash}`;
      list.push({ id: "local-page", heading: t("Page on this PC"), branch: null, placeNamesWorkspace: false, rows: [{ kind: "action", action: { id: "open-local-page", label: t("Open {address}", { address: `${host}${rest === "/" ? "" : rest}` }), icon: Globe, run: () => openLocalPage(page) } }] });
    }
    if (!actionsOnly) {
      const panes = rankMachinePanes(text, machines, filter, branches, t, statusOf);
      if (text === "" && filter === "all") {
        const recent = recentTargets(panes, recentPaneIds, selectedPaneId === null ? null : { machineId, paneId: selectedPaneId }, RECENT_SHOWN);
        if (recent.length > 0) list.push({ id: "recent", heading: t("Recent"), branch: null, placeNamesWorkspace: true, rows: recent.map((entry) => ({ kind: "pane", ...entry })) });
      }
      for (const group of groupMachinePanes(panes, machines, text !== "")) {
        const heading = group.workspace?.label ?? t("Unknown workspace");
        list.push({ id: group.id, workspaceId: group.workspaceId, machineId: group.machine.id, machineName: multiMachine ? group.machine.name : undefined, heading, branch: branchBeside(heading, branches.get(group.machine.id)?.get(group.workspaceId)?.branch), placeNamesWorkspace: false, rows: group.panes.map((entry) => ({ kind: "pane", ...entry })) });
      }
    }
    if (actionsOnly || filter === "all") {
      const visible = rankByTitle(text, [...paletteActions, ...(text === "" ? [] : moveActions)].map((action) => ({ item: action, title: action.label, aliases: aliasesByAction[action.id] })));
      if (visible.length > 0) list.push({ id: "actions", heading: t("Actions"), machineName: multiMachine ? selectedMachineName : undefined, branch: null, placeNamesWorkspace: false, rows: visible.map((action) => ({ kind: "action", action })) });
      const pages = text === "" ? [] : rankByTitle(text, settingsActions.map(({ action, aliases }) => ({ item: action, title: action.label, aliases })));
      if (pages.length > 0) list.push({ id: "settings-pages", heading: t("Settings"), machineName: multiMachine ? selectedMachineName : undefined, branch: null, placeNamesWorkspace: false, rows: pages.map((action) => ({ kind: "action", action })) });
      const offered = offeredPluginActions(plugins, selectedPaneId !== null, text);
      if (offered.length > 0) list.push({ id: "plugins", heading: t("Plugin actions"), machineName: multiMachine ? selectedMachineName : undefined, branch: null, placeNamesWorkspace: false, rows: offered.map((item) => ({ kind: "plugin", offered: item })) });
    }
    return list;
  }, [actionsOnly, text, filter, statusOf, machines, multiMachine, selectedMachineName, machineId, branches, recentPaneIds, selectedPaneId, paletteActions, moveActions, aliasesByAction, settingsActions, plugins, t, folder?.directory, folder?.filter, query, browse, home, pins, recentFolders, snapshot, actions]);

  const rows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);
  const rowKeys = useMemo(() => sections.flatMap((section) => section.rows.map((row) => rowKey(section.id, row))), [sections]);
  const sectionStarts = useMemo(() => {
    const starts: number[] = [];
    let index = 0;
    for (const section of sections) { starts.push(index); index += section.rows.length; }
    return starts;
  }, [sections]);
  const itemCount = rows.length;
  const pickedAt = selection.key === null ? -1 : rowKeys.indexOf(selection.key);
  const activeIndex = pickedAt >= 0 ? pickedAt : Math.min(selection.index, Math.max(0, itemCount - 1));

  // Arrow navigation keeps focus in the search field: aria-activedescendant alone does not
  // scroll its option into view, including when an arrow wraps to the other end of the list.
  // Rows take hover from mousemove, not mouseenter: a scroll under a resting pointer sends the
  // row now under it a mouseenter, which would replace the option the arrow picked.
  useLayoutEffect(() => {
    if (!open) return;
    resultsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, query, itemCount]);

  // The first row's focus event tells the pick only when the focus moves: a letter pressed on the
  // first row itself fires none, and a pick left on no row would go by its place to a pane that
  // enters before that row while the keyboard stays on it. So the pick is told here.
  useLayoutEffect(() => {
    if (!open || rowFocusRequest === 0) return;
    const first = document.getElementById("palette-item-0");
    if (!first) {
      inputRef.current?.focus();
      return;
    }
    const key = rowKeys[0] ?? null;
    setSelection((current) => (current.key === key && current.index === 0 ? current : { key, index: 0 }));
    first.focus();
  }, [rowFocusRequest]);

  // A picked row that stayed tells its place again; one that left hands the pick to the row now at its
  // place, counted over the rows before it that stayed (its old place would be one row too low once a
  // row before it had left earlier, or left with it).
  // A row that leaves the list while the focus is on it (its pane's status changed under a
  // filter) would leave the focus on the page body, where no palette key reaches: the row at the
  // pick's place takes it, the search when none is left. A row that stays keeps its element, and
  // with it the focus, by its key.
  useLayoutEffect(() => {
    const before = previousRowKeys.current;
    previousRowKeys.current = rowKeys;
    if (!open) return;
    let index = activeIndex;
    if (selection.key !== null) {
      const wasAt = pickedAt < 0 ? before.indexOf(selection.key) : -1;
      if (wasAt >= 0) {
        const stayed = new Set(rowKeys);
        index = Math.min(before.slice(0, wasAt).filter((key) => stayed.has(key)).length, Math.max(0, itemCount - 1));
      }
      const key = rowKeys[index] ?? null;
      if (key !== selection.key || index !== selection.index) setSelection({ key, index });
    }
    const row = focusedRow.current;
    if (!row || row.isConnected) return;
    focusedRow.current = null;
    (document.getElementById(`palette-item-${index}`) ?? inputRef.current)?.focus();
  }, [rowKeys]);

  if (!open) {
    return (
      <UiDialog open={false} onClose={onClose} manageBack={false} zIndex="var(--z-palette)" finalFocus={() => !navigated.current}>
        {null}
      </UiDialog>
    );
  }

  const select = (index: number): void => {
    const key = rowKeys[index] ?? null;
    setSelection((current) => (current.key === key && current.index === index ? current : { key, index }));
  };
  const runPane = (target: MachinePane): void => {
    if (!availableTarget(machines, target)) return;
    setRecentPaneIds((current) => storeRecent(rememberTarget({ machineId: target.machineId, paneId: target.paneId }, current)));
    navigated.current = true;
    onSelect(target.machineId, target.paneId);
    onClose();
  };
  const runAction = (action: PaletteAction): void => {
    countPaletteRow(actions, action.id);
    action.run();
    if (!action.keepOpen) onClose();
  };
  const runPluginAction = async ({ plugin, action }: OfferedPluginAction): Promise<void> => {
    if (running !== null) return;
    const alive = owner.current!.claim();
    setRunning(pluginActionKey({ plugin, action }));
    setPluginError(null);
    try {
      const result = await runPluginActionToEnd(api, { plugin_id: plugin.plugin_id, action_id: action.action_id, ...(selectedPaneId === null ? {} : { pane_id: selectedPaneId }) }, alive);
      if (result === null) return;
      if (result.status === "failed") {
        setPluginError(result.output !== null
          ? t("{action} failed: {detail}", { action: action.title, detail: result.output })
          : t("{action} failed (exit code {code})", { action: action.title, code: result.exit_code ?? "?" }));
        return;
      }
      if (result.opened_pane_id !== null) {
        actions.refresh();
        navigated.current = true;
        actions.selectPane(result.opened_pane_id);
      }
      onClose();
    } catch (error) {
      if (!alive()) return;
      setPluginError(t("{action} failed: {detail}", { action: action.title, detail: error instanceof ApiError ? error.detail : error instanceof Error ? error.message : String(error) }));
    } finally {
      if (alive()) setRunning(null);
    }
  };
  const activate = (index: number): void => {
    const row = rows[index];
    if (!row) return;
    if (row.kind === "pane") runPane(row);
    else if (row.kind === "action") runAction(row.action);
    else if (row.kind === "folder") browseTo(row.path);
    else void runPluginAction(row.offered);
  };
  const adjacentSectionStart = (index: number, direction: -1 | 1): number => {
    let current = 0;
    for (let section = 0; section < sectionStarts.length; section += 1) if (sectionStarts[section]! <= index) current = section;
    return sectionStarts[(current + direction + sectionStarts.length) % sectionStarts.length] ?? 0;
  };
  const applyFilter = (next: PaletteStatusFilter): void => {
    setFilter(next);
    setSelection(NO_SELECTION);
  };
  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    // Candidate navigation and the committing Enter belong to the IME. WebKit can report
    // the latter after compositionend with isComposing false and key code 229.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "ArrowDown" && itemCount > 0) {
      event.preventDefault();
      select((activeIndex + 1) % itemCount);
    } else if (event.key === "ArrowUp" && itemCount > 0) {
      event.preventDefault();
      select((activeIndex - 1 + itemCount) % itemCount);
    } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && sectionStarts.length > 1) {
      const input = event.currentTarget;
      const collapsed = input.selectionStart === input.selectionEnd;
      const atEdge = event.key === "ArrowLeft" ? input.selectionStart === 0 : input.selectionEnd === input.value.length;
      if (!collapsed || !atEdge) return;
      event.preventDefault();
      select(adjacentSectionStart(activeIndex, event.key === "ArrowLeft" ? -1 : 1));
    } else if (event.key === "Enter" && itemCount > 0) {
      event.preventDefault();
      activate(activeIndex);
    }
  };
  // herdr's picker keys, over the list and the chips but never in the search field: b, w, i, d and a
  // set the filter, `/` goes back to the search; arrows walk the rows and the sections by focus
  const onSurfaceKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || target === inputRef.current || event.ctrlKey || event.metaKey || event.altKey) return;
    const filterKey = FILTER_KEYS[event.key];
    if (filterKey) {
      event.preventDefault();
      applyFilter(filterKey);
      setRowFocusRequest((count) => count + 1);
      return;
    }
    if (event.key === "/") {
      event.preventDefault();
      inputRef.current?.focus();
      return;
    }
    const row = target.closest<HTMLElement>("[role=\"option\"]");
    if (!row || itemCount === 0) return;
    const index = Number(row.id.slice("palette-item-".length));
    const next = event.key === "ArrowDown" ? (index + 1) % itemCount
      : event.key === "ArrowUp" ? (index - 1 + itemCount) % itemCount
      : event.key === "ArrowRight" ? adjacentSectionStart(index, 1)
      : event.key === "ArrowLeft" ? adjacentSectionStart(index, -1)
      : null;
    if (next === null) return;
    event.preventDefault();
    document.getElementById(`palette-item-${next}`)?.focus();
  };
  const onChipsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const at = STATUS_FILTERS.indexOf(filter);
    const next = STATUS_FILTERS[(at + (event.key === "ArrowRight" ? 1 : -1) + STATUS_FILTERS.length) % STATUS_FILTERS.length]!;
    applyFilter(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-status="${next}"]`)?.focus();
  };
  const onChipClick = (event: ReactMouseEvent<HTMLButtonElement>, next: PaletteStatusFilter): void => {
    applyFilter(next);
    // a mouse goes back to typing; a finger would open the keyboard
    if (event.detail > 0 && !touch) inputRef.current?.focus();
  };

  const tabOf = ({ pane, machine }: MachinePane): { tab: TabInfo | undefined; place: number; all: TabInfo[] } => {
    const all = (machine.snapshot?.tabs ?? []).filter((tab) => tab.workspace_id === pane.workspace_id);
    const tab = all.find((item) => item.tab_id === pane.tab_id);
    return { tab, place: tab ? all.indexOf(tab) + 1 : 0, all };
  };
  const tabName = (row: MachinePane): string | null => {
    const { tab, all } = tabOf(row);
    return agentTabName(tab, all, t);
  };
  const placeTabName = ({ machine }: MachinePane, tab: TabInfo, place: number): string => (settings.autoTabNames
    ? autoTabLabel(tab, machine.snapshot?.panes.filter((pane) => pane.tab_id === tab.tab_id) ?? [], machine.id, firstLines, place) : null)
    ?? tabLabel(tab, t, place);
  const givenTabName = (row: MachinePane): string | null => {
    const { tab, place } = tabOf(row);
    if (!tab) return null;
    return customTabLabel(tab, place) ?? (settings.autoTabNames ? autoTabLabel(tab, row.machine.snapshot?.panes.filter((pane) => pane.tab_id === tab.tab_id) ?? [], row.machine.id, firstLines, place) : null);
  };
  const activeRow = rows[activeIndex];
  const activeWorkspace = activeRow?.kind === "pane" ? activeRow.machine.snapshot?.workspaces.find((workspace) => workspace.workspace_id === activeRow.pane.workspace_id) : undefined;
  const activeTab = activeRow?.kind === "pane" ? tabOf(activeRow) : undefined;
  const footerPlace = activeRow?.kind === "pane"
    ? [multiMachine ? activeRow.machine.name : null, activeWorkspace?.label ?? t("Unknown workspace"), activeTab?.tab ? placeTabName(activeRow, activeTab.tab, activeTab.place) : null].filter(Boolean).join(" › ")
    : activeRow?.kind === "action" ? activeRow.action.label
    : activeRow?.kind === "folder" ? activeRow.label
    : activeRow?.offered.action.title ?? "";
  const footerPath = activeRow?.kind === "pane" ? panePath(activeRow.pane) : activeRow?.kind === "folder" ? activeRow.path : "";
  const browseListing = folder !== null && browse.directory === folder.directory ? browse : null;
  const listingFailed = online && browseListing?.error === "failed";
  const emptyText = folder === null ? t("No matching panes or actions")
    : browseListing?.error === "invalid" ? t("This folder cannot be opened.")
    : browseListing?.error === "failed" || !online ? t("Folders could not be loaded.")
    : browseListing?.listing ? t("No matching folders") : t("Loading…");

  const onSurfaceFocus = (event: ReactFocusEvent<HTMLElement>): void => {
    focusedRow.current = (event.target as HTMLElement).closest<HTMLElement>("[role=\"option\"]");
  };

  let rowIndex = 0;
  return (
    <UiDialog
      open={open}
      onClose={onClose}
      manageBack={false}
      zIndex="var(--z-palette)"
      surfaceRef={surface}
      initialFocus={inputRef}
      finalFocus={() => !navigated.current}
      render={<section />}
      aria-label={t("Command palette")}
      onKeyDown={onSurfaceKeyDown}
      onFocus={onSurfaceFocus}
      scrimClassName={PALETTE_SCRIM_CLASS}
      className={PALETTE_DIALOG_CLASS}
    >
      <div className="contents" data-sheet-stroke={running !== null ? "own" : undefined}>
      {!watching && machines.filter((machine) => machineOnline(machine)).map((machine) => <MachineContext.Provider key={machine.id} value={machine.id}><PaletteBranchReader machine={machine} onChange={onInventory} /></MachineContext.Provider>)}
      <div className="palette-search flex flex-none items-center gap-2.5 px-3.5 py-2.5 bg-transparent border-b border-border-hairline focus-within:border-b-accent [@media(max-width:640px)]:sticky [@media(max-width:640px)]:top-0 [@media(max-width:640px)]:z-[var(--z-popover)] [@media(max-width:640px)]:bg-surface-overlay [@media(max-width:640px)]:pt-4">
        <Search className="flex-none w-[var(--icon-size-md)] h-[var(--icon-size-md)] text-text-dim pointer-events-none" aria-hidden="true" />
        <input ref={inputRef} className="input flex-auto min-w-0 bg-transparent border-0 shadow-none px-0 rounded-sm focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] [@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]" type="search" value={query} placeholder={t("Search panes and actions…")} aria-label={t("Search panes and actions")} aria-controls="palette-results" aria-activedescendant={itemCount ? `palette-item-${activeIndex}` : undefined} onKeyDown={onInputKeyDown} onChange={(event) => { setQuery(event.target.value); setSelection(NO_SELECTION); }} />
        <Button variant="icon" className="[&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" aria-label={t("Close command palette")} title={t("Close command palette")} onClick={onClose}><X /></Button>
      </div>
      {!actionsOnly && folder === null && (
        <PaletteFilters label={t("Filter panes by status")} onKeyDown={onChipsKeyDown}>
          {STATUS_FILTERS.map((status) => {
            const word = status === "all" ? t("All") : t(STATUS_WORD[status]);
            const key = filterKeyOf(status);
            const hint = key === null ? word : `${word} · ${key}`;
            return (
              <button
                key={status}
                type="button"
                role="radio"
                className={badgeClasses(
                  cn(
                    "palette-filter h-[calc(var(--control-h)-var(--space-2))] tracking-[var(--tracking-caps)] uppercase transition-[background-color,border-color,color] duration-[var(--dur-fast)] ease-out data-[empty]:border-dashed data-[empty]:border-border data-[empty]:bg-transparent active:bg-hover hover-fine:hover:bg-hover hover-fine:hover:text-text-strong aria-checked:font-[var(--fw-selected)] [@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]",
                    PALETTE_FILTER_CHECKED[status] ?? PALETTE_FILTER_CHECKED_DEFAULT,
                  ),
                  { tone: "neutral", interactive: true },
                )}
                data-status={status}
                aria-checked={filter === status}
                aria-keyshortcuts={key ?? undefined}
                title={hint}
                tabIndex={filter === status ? 0 : -1}
                data-empty={counts[status] === 0 || undefined}
                onClick={(event) => onChipClick(event, status)}
              >
                <span className="palette-filter-word">{word}</span>
                <span className="palette-filter-count font-mono font-normal tabular-nums tracking-normal">{counts[status]}</span>
              </button>
            );
          })}
        </PaletteFilters>
      )}
      {pluginError !== null && <p className="palette-error flex-none max-h-[calc(var(--app-height,100dvh)*0.25)] m-0 overflow-y-auto overscroll-contain px-3 py-2 [overflow-wrap:anywhere] text-danger-text text-sm whitespace-pre-wrap bg-danger-tint border-b border-border" role="alert">{pluginError}</p>}
      <div ref={resultsRef} className="palette-results flex-auto min-h-0 overflow-y-auto overscroll-contain p-1.5 [&_.menu-item]:w-full [@media(pointer:coarse)]:[&_.menu-item]:min-h-[var(--touch-target)]" id="palette-results" role="listbox">
        {sections.map((section) => {
          const headingId = `palette-heading-${section.id}`;
          const fullHeading = [section.machineName, section.heading, section.branch].filter(Boolean).join(" › ");
          return (
            <div key={section.id} className="palette-section" role="group" aria-labelledby={headingId} data-section={section.workspaceId ?? section.id} data-machine={section.machineId}>
              <div id={headingId} className={`${MENU_HEADING_CLS} palette-section-heading flex items-baseline gap-2`} title={fullHeading}>
                {section.machineName && <span className="palette-section-machine flex-[0_1_auto] min-w-0 truncate text-text normal-case tracking-normal after:content-['›'] after:ml-2 after:text-text-dim">{section.machineName}</span>}
                <span className="palette-section-name flex-[0_1_auto] min-w-0 truncate">{section.heading}</span>
                {section.branch && <span className="palette-section-branch flex-auto min-w-0 truncate font-mono font-normal tabular-nums tracking-normal normal-case">{section.branch}</span>}
                <span className="palette-section-count flex-none ml-auto font-mono font-normal tabular-nums tracking-normal normal-case">{section.rows.length}</span>
              </div>
              {section.rows.map((row) => {
                const index = rowIndex;
                rowIndex += 1;
                if (row.kind === "plugin") {
                  const { offered } = row;
                  const key = pluginActionKey(offered);
                  const busy = running === key;
                  return (
                    <button key={key} id={`palette-item-${index}`} type="button" role="option" className={menuItemClasses(cn("palette-plugin-action", busy && "is-running [&_svg]:animate-[palette-spin_var(--dur-spin)_steps(8)_infinite] motion-reduce:[&_svg]:animate-none", running !== null && !busy ? "text-text-dim" : "text-text"), { color: "custom" })} title={offered.action.description ?? undefined} aria-selected={activeIndex === index} aria-busy={busy} aria-disabled={running !== null} onFocus={() => select(index)} onMouseMove={() => select(index)} onClick={() => void runPluginAction(offered)}>
                      {busy ? <LoaderCircle aria-hidden="true" /> : <Puzzle aria-hidden="true" />}
                      <span className="menu-item-main"><span className="palette-row-title flex items-center gap-2 min-w-0 truncate text-text-strong font-medium">{offered.action.title}</span><span className="palette-row-subtitle flex items-center min-w-0 truncate mt-1 text-text-dim text-meta">{busy ? t("Running…") : offered.plugin.name}</span></span>
                    </button>
                  );
                }
                if (row.kind === "folder") {
                  const Icon = row.icon;
                  return (
                    <button key={row.id} id={`palette-item-${index}`} type="button" role="option" className={menuItemClasses("palette-folder [&>svg]:flex-none [&>svg]:text-text-dim")} title={row.path} aria-selected={activeIndex === index} onFocus={() => select(index)} onMouseMove={() => select(index)} onClick={() => browseTo(row.path)}>
                      <Icon aria-hidden="true" />
                      <span className="menu-item-main"><span className="palette-row-title flex items-center gap-2 min-w-0 truncate text-text-strong font-medium">{row.label}</span>{row.detail !== null && <span className="palette-row-subtitle flex items-center min-w-0 truncate mt-1 text-text-dim text-meta">{row.detail}</span>}</span>
                    </button>
                  );
                }
                if (row.kind === "action") {
                  const Icon = row.action.icon;
                  return <button key={row.action.id} id={`palette-item-${index}`} type="button" role="option" className={menuItemClasses()} aria-selected={activeIndex === index} onFocus={() => select(index)} onMouseMove={() => select(index)} onClick={() => runAction(row.action)}><Icon />{row.action.detail === undefined ? <span className="menu-item-main">{row.action.label}</span> : <span className="menu-item-main"><span className="palette-row-title flex items-center gap-2 min-w-0 truncate text-text-strong font-medium">{row.action.label}</span><span className="palette-row-subtitle flex items-center min-w-0 truncate mt-1 text-text-dim text-meta">{row.action.detail}</span></span>}<ShortcutHint shortcutId={row.action.shortcut} /></button>;
                }
                const { pane } = row;
                const workspace = row.machine.snapshot?.workspaces.find((item) => item.workspace_id === pane.workspace_id);
                const folder = folderName(panePath(pane));
                const workspaceLabel = workspace?.label ?? t("Unknown workspace");
                const paneTitle = displayPaneTitle(pane);
                const named = givenTabName(row);
                const branch = branches.get(row.machineId)?.get(pane.workspace_id)?.branch ?? null;
                const title = named !== null && named !== paneTitle ? named
                  : taskTitle({ paneTitle, labelled: Boolean(pane.label?.trim()), folder, workspace: workspaceLabel });
                const under = unsaidLine(title, [title !== paneTitle && paneTitle !== folder ? paneTitle : null, ...(section.placeNamesWorkspace
                  ? [workspaceLabel, branch, folder]
                  : [named !== null ? "" : tabName(row) ?? "", folder])]);
                const place = multiMachine && section.placeNamesWorkspace ? `${row.machine.name} › ${under}` : under;
                const selected = row.machineId === machineId && pane.pane_id === selectedPaneId;
                return (
                  <button key={targetKey(row)} data-machine={row.machineId} data-pane={pane.pane_id} id={`palette-item-${index}`} type="button" role="option" className={menuItemClasses("palette-pane min-h-[var(--row-h)]", { minHeight: "custom" })} aria-selected={activeIndex === index} aria-current={selected ? "true" : undefined} title={title} onFocus={() => select(index)} onMouseMove={() => select(index)} onClick={() => runPane(row)}>
                    <span className="palette-mark inline-flex flex-none items-center justify-center w-[var(--avatar-size)] h-[var(--avatar-size)] text-text-dim bg-transparent rounded-md"><AgentMark agent={pane.agent ?? "shell"} /></span>
                    <span className="menu-item-main"><span className="palette-row-title flex items-center gap-2 min-w-0 truncate text-text-strong font-medium"><span className="palette-row-name flex-[0_1_auto] min-w-0 truncate">{title}</span>{selected && <span className="palette-selected flex-none text-accent text-meta font-semibold tracking-[var(--tracking-caps)] uppercase">{t("Selected")}</span>}</span><span className="palette-row-subtitle flex items-center min-w-0 truncate mt-1 text-text-dim text-meta">{place}</span></span>
                    <StatusBadge status={statusOf(row.machineId, pane)} />
                  </button>
                );
              })}
            </div>
          );
        })}
        {(itemCount === 0 || listingFailed) && (
          <div className="py-8 px-3 flex flex-col items-center gap-1.5 text-center">
            <p className="palette-empty m-0 text-text-dim text-sm" role="status">{emptyText}</p>
            {/* the empty list says what to do next (G-118): a query or a filter narrowed it, and both are a key away */}
            {itemCount === 0 && folder === null && (text !== "" || filter !== "all") && (
              <p className="palette-empty palette-empty-hint m-0 text-text-dim text-meta">{t(filter !== "all" ? "Try fewer words, or pick All above to search every pane." : "Try fewer words, or clear the search.")}</p>
            )}
            {listingFailed && (
              <p className="palette-empty m-0 mt-1 text-text-dim text-sm">
                <Button className="[@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]" onClick={(event) => {
                  setBrowseAttempt((attempt) => attempt + 1);
                  // the button goes while the listing is asked again: a key or a mouse goes back to the search, a finger keeps its keyboard down
                  if (event.detail === 0 || !touch) inputRef.current?.focus();
                }}>{t("Try again")}</Button>
              </p>
            )}
          </div>
        )}
      </div>
      <footer className="palette-footer flex flex-none items-center gap-3 min-h-[var(--control-h)] px-3.5 py-2 bg-surface-well border-t border-border-hairline text-text-dim text-meta">
        <div className="palette-footer-where flex flex-auto flex-col min-w-0" aria-live="polite">
          {footerPlace && <span className="palette-footer-place truncate text-text font-medium" title={footerPlace}>{footerPlace}</span>}
          <span className="palette-footer-path truncate min-h-[calc(1em*var(--lh-base))] font-mono text-meta" title={footerPath || undefined}>{footerPath}</span>
        </div>
        <div className="palette-footer-keys [@media(min-width:641px)]:flex [@media(max-width:640px)]:hidden flex-none gap-3" aria-hidden="true">
          <span className="palette-footer-key inline-flex items-center gap-1"><UiKbd className={KBD_CLS}>←</UiKbd><UiKbd className={KBD_CLS}>→</UiKbd>{t("Workspace")}</span>
          <span className="palette-footer-key inline-flex items-center gap-1"><UiKbd className={KBD_CLS}>&gt;</UiKbd>{t("Actions")}</span>
          <span className="palette-footer-key inline-flex items-center gap-1"><UiKbd className={KBD_CLS}>a</UiKbd><UiKbd className={KBD_CLS}>b</UiKbd><UiKbd className={KBD_CLS}>w</UiKbd><UiKbd className={KBD_CLS}>i</UiKbd><UiKbd className={KBD_CLS}>d</UiKbd>{t("Status filter")}</span>
          <span className="palette-footer-key inline-flex items-center gap-1"><UiKbd className={KBD_CLS}>/</UiKbd>{t("Search")}</span>
        </div>
      </footer>
      </div>
    </UiDialog>
  );
}
