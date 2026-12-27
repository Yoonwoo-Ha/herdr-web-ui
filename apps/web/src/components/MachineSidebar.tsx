import { OnScreenContext, tally, usageCounters, useShownCount } from "../lib/usageCounters.ts";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDownAZ, ChevronDown, ChevronRight, EyeOff, Pencil, Plug, Plus, RefreshCw, Search, Settings, Trash2, Unplug, X } from "lucide-react";
import { LOCAL_MACHINE, type Machine, type MachineUpdate } from "../../../../packages/protocol/machines.ts";
import { AppLayoutContext, FULL_LAYOUT, MachineContext, type LayoutOffer } from "../lib/machineContext.tsx";
import { machineRequest } from "../lib/api.ts";
import type { AppActions } from "../lib/actions.ts";
import { Sidebar } from "./Sidebar.tsx";
import { MachineHeader, useMachineFold } from "./MachineHeader.tsx";
import { logoutWarningText, machineLogoutWarning } from "./MachineLogoutMark.tsx";
import { AgentSidebar } from "./AgentSidebar.tsx";
import { useAgentOwnMenu } from "./agentOwnMenu.ts";
import { SidebarSplit } from "./SidebarSplit.tsx";
import { storedSidebarSplit, storeSidebarSplit, type SplitFold, type SplitOrder } from "../lib/sidebarSplit.ts";
import { useRosterMachines } from "../lib/rosterStore.ts";
import { SidebarActivityProvider, type SidebarActivity } from "../lib/sidebarActivity.tsx";
import { filterSuggestions, machineFilter, sidebarFilter, type SidebarBranchLabels } from "../lib/sidebarFilter.ts";
import { SidebarFilterProvider, useSidebarFilter } from "../lib/sidebarFilterContext.ts";
import { shownTabLabels, subscribeTabLabels } from "../lib/tabLabels.ts";
import { UsageMeters } from "./UsageMeters.tsx";
import { SidebarAccountPcs } from "./SidebarAccountPcs.tsx";
import { rowReach, ShellPcs, unlistedShellPcs } from "./ShellPcs.tsx";
import { otherPcId, otherPcServer } from "../lib/relay/otherPcs.ts";
import { ROSTER_POLL_MS } from "../lib/rosterFeed.ts";
import { SignInAgainNotice } from "./SignInAgainNotice.tsx";
import { askAddConnection } from "../lib/addConnectionRequest.ts";
import { requestSettingsPage } from "../lib/paletteSettings.ts";
import { useLinkPcs, useMachineRow, usePagePcs } from "./PagePcs.tsx";
import { relayFailureText } from "./relayFailureText.ts";
import { nameTails, tailedName } from "../../../../next/bridge/lib/pcNames.ts";
import { RowMenu, rowMenuAnchor, type RowMenuItem } from "./RowMenu.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { sidebarAgents } from "../lib/sidebarAgents.ts";
import { useEdgeFades } from "../lib/useEdgeFades.ts";
import "./Machines.css";
import type { StatusDotState } from "./StatusDot.tsx";
import "./SidebarSections.css";
import { t, useT } from "../lib/i18n.ts";
import { shownSidebarLists, showsWorkspaceTree } from "../lib/settings.ts";
import { shallowEqual, useSettingsSelector, useSettingsStore } from "../lib/settingsSelectors.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { machineErrorText, saysHerdrAway } from "../lib/userError.ts";
import { NewScreensRow } from "./NewScreensRow.tsx";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { usePressMenu } from "../lib/usePressMenu.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { leavePageFromSheet } from "../lib/sheetHistory.ts";
import { chooseAnotherPc, inNativeApp } from "../../../../next/bridge/lib/nativeApp.ts";
import { serverIdOfPath, shellMode } from "../../../../next/bridge/lib/shellMode.ts";
import { canHideMachine, HIDDEN_MACHINES_MAX, setHiddenMachines, useHiddenMachines, withMachineHidden } from "../lib/hiddenMachines.ts";
import { machineOrderDropped, machineOrderMoved, setMachineOrder, useMachineOrder } from "../lib/machineOrder.ts";
import { MachineOffLine, retryDeadline, SpokenBreak, useRecheck } from "./MachineOffLine.tsx";
import { machineOnline, machineSessionEnded, pcSession } from "../lib/relay/pcSession.ts";
import { machineStatusDot } from "./machineStatusDot.ts";
import { carrierLostWords, outOfReachReason, pcRemovalReason, pcRouteText, pcWordText } from "./relayPcState.tsx";
import { pcWay } from "../lib/pcWay.ts";
import { useUnreached } from "../lib/headerConnection.ts";
import { SidebarPullRequestsContext, type WorkspacePrSelection } from "../lib/useSidebarPullRequests.ts";

export const DRAWER_QUERY = "(max-width: 768px)";
const EMPTY_TAB_LABELS: Readonly<Record<string, string>> = {};

export function pcListExit(page: { nativeApp: boolean; relayShell: boolean; pathname: string }): "app" | "shell" | null {
  if (page.nativeApp) return "app";
  if (page.relayShell && serverIdOfPath(page.pathname) !== null) return "shell";
  return null;
}

/**
 * Where a phone's More → Connect a PC leads (relay step 1): a PC page of the hosted app, in a browser or inside the phone
 * app (which opens it there), goes to the hosted app's Add PC ("shell"); a PC the phone app opened by its address
 * goes back to the app's own screens ("app"); anywhere else there is none. Unlike pcListExit, the phone app does not
 * come first: a hosted PC page inside it adds a PC on the hosted side, where its pairings are.
 */
export function addPcExit(page: { nativeApp: boolean; relayShell: boolean; pathname: string }): "app" | "shell" | null {
  return pcListExit({ ...page, nativeApp: false }) ?? (page.nativeApp ? "app" : null);
}

/** The hosted app's Add PC, opened from a PC's page: its Back comes back here (RelayShell's `addEntry`). */
export const ADD_PC_FROM_KEY = "ovis-add-pc-from";

/**
 * A phone's More item to another PC or way (relay step 1), named as its screen is, Connect a PC: a phone connects to
 * PCs. None on a desktop, which adds a PC from Settings → Devices and PCs.
 */
export function addPcMoreItem(exit: "app" | "shell" | null, sheetWidth: boolean): RowMenuItem | null {
  return exit !== null && sheetWidth ? { id: "add-pc", label: t("Connect a PC"), icon: Plus, run: () => void openAddPc(exit) } : null;
}

/**
 * Opens Connect a PC where `exit` (addPcExit) leads: the phone app's connect tabs keep this PC open until another is picked;
 * the hosted app's loads once More's step off its entry has landed, which would otherwise cancel it or bring this page back.
 */
export async function openAddPc(exit: "app" | "shell"): Promise<void> {
  if (exit === "app") { await chooseAnotherPc(); return; }
  try { sessionStorage.setItem(ADD_PC_FROM_KEY, window.location.pathname); } catch { /* no storage: Back drops #add and stays */ }
  leavePageFromSheet("/#add");
}

interface Props { machines: Machine[]; footerStart?: ReactNode; allMachines?: Machine[]; selectedMachineId: string; selectedPaneId: string | null; activity?: SidebarActivity; actions: AppActions; watching?: boolean | undefined; appLayout?: (machineId: string) => LayoutOffer; drawerOpen?: boolean; /** folded away or behind the phone's closed drawer it is still in the document */ onScreen?: boolean; filterRequest?: number; onSelect(machineId: string, paneId: string | null, focusInput?: boolean): void; onNew(machineId: string): void; onUsageLogin(paneId: string): void;
  /** the roster's reads failed on a relay carrier that stayed down (useRosterError): told beside this PC's own row */
  carrierLost?: { at: number; retry(): void } | null;
  /** closes the phone's drawer, whose step off the history a page left from it waits for (sheetHistory.ts leavePageFromSheet) */
  closeDrawer?: () => void;
  onOpenWorkspacePr?: ((selection: WorkspacePrSelection) => void) | undefined;
}
function FilterSuggestions({ id, machines, branches, unnamed, agentTree, autoLabels }: {
  id: string; machines: Machine[]; branches: SidebarBranchLabels; unnamed: ReadonlySet<string>; agentTree: boolean; autoLabels: Readonly<Record<string, string>>;
}) {
  const live = useRosterMachines(machines);
  const labels = useMemo(() => filterSuggestions(live, branches, unnamed, agentTree, autoLabels), [live, branches, unnamed, agentTree, autoLabels]);
  return <datalist id={id}>{labels.map((label) => <option key={label} value={label} />)}</datalist>;
}

export function MachineSidebar(props: Props) {
  const t = useT();
  const activity = props.activity;
  // the filter's query lives here and nowhere else: not in storage, not in the address, not past this
  // mount (lib/sidebarFilter.ts).
  const [query, setQuery] = useState("");
  const filterId = useId();
  const suggestionsId = useId();
  const filterInput = useRef<HTMLInputElement>(null);
  const [branchLabels, setBranchLabels] = useState<SidebarBranchLabels>(() => new Map());
  const reportBranches = useCallback((machineId: string, branches: ReadonlyMap<string, string>) => setBranchLabels((current) => {
    const before = current.get(machineId);
    if (before !== undefined && before.size === branches.size && [...branches].every(([id, branch]) => before.get(id) === branch)) return current;
    if (before === undefined && branches.size === 0) return current;
    const next = new Map(current);
    if (branches.size === 0) next.delete(machineId); else next.set(machineId, branches);
    return next;
  }), []);
  const loneHost = props.machines.length === 1 && props.machines[0]!.kind === "local" ? props.machines[0]!.id : null;

  const [addExit] = useState(() => addPcExit({ nativeApp: inNativeApp(), relayShell: shellMode() === "relay", pathname: window.location.pathname }));
  const page = usePagePcs();
  const { relayPage, account: accountPcs, others, hosted: pagePcs, failures, reasons: accountReasons } = page;
  const machineRow = useMachineRow();
  const listedPcs = props.allMachines ?? props.machines;
  // the PCs this page's PC lists itself, without the other PCs this page opens on their own sessions
  const ownListed = useMemo(() => listedPcs.filter((machine) => otherPcServer(machine.id) === null), [listedPcs]);
  const accountLinks = new Set(accountPcs.flatMap((pc) => pc.open ? [] : [pc.server_id]));
  // every render: the front page's sweep changes its findings in place. The list does nothing for an unchanged set
  // a tree open now stays one when its check finds the PC off: it reads Off with Check again, and its session takes the
  // PC back by itself when it returns (a restart); one that is not open goes to its link row
  const openTrees = new Set(listedPcs.flatMap((machine) => {
    const serverId = otherPcServer(machine.id);
    return serverId === null || pcSession(machine).resting ? [] : [serverId];
  }));
  useEffect(() => {
    if (!relayPage) return;
    others?.setCandidates(unlistedShellPcs(pagePcs.pcs, ownListed).flatMap((pc) => {
      const { check, off } = rowReach({ status: pagePcs.found, accountOff: pagePcs.accountOff }, pc);
      return pc.relay === undefined || (off && !openTrees.has(pc.server_id)) || accountLinks.has(pc.server_id) ? [] : [{ server_id: pc.server_id, name: pc.name, relay: pc.relay, check }];
    }));
  });
  const { rowOf: linkRow, ...shellPcs } = useLinkPcs(listedPcs);
  // A browser tree or its saved watch row stays where the user left it through a failed check.
  const [offMachines, otherMachines] = splitPcRows(props.machines, machine => {
    if (page.others && !relayPage && (otherPcServer(machine.id) !== null || (machine.view_only && machine.relay))) return false;
    return machineRow(machine).word === "off";
  });
  const [offLinks, otherLinks] = splitPcRows(shellPcs.pcs, pc => linkRow(pc.server_id).word === "off");
  const offCount = offMachines.length + offLinks.length;
  const [offOpen, setOffOpen] = useState(false);
  // two PCs of one name, among the PCs this list draws, are told apart by the start of their relay IDs
  const tails = useMemo(() => nameTails([
    ...props.machines.map((machine) => ({ key: machine.id, name: machine.name, serverId: machine.relay?.server_id ?? machine.server_id })),
    ...shellPcs.pcs.map((pc) => ({ key: `pc:${pc.server_id}`, name: pc.name ?? "", serverId: pc.server_id })),
    ...page.accountPcs.map(({ pc }) => ({ key: `pc:${pc.server_id}`, name: pc.name, serverId: pc.server_id })),
  ]), [props.machines, shellPcs.pcs, page.accountPcs]);
  // the lone host goes unnamed only while it is drawn without its header: beside other PCs its name is shown, and found
  // a lost carrier is told on the PC's row, so the lone PC keeps it while it lasts
  const headerless = loneHost !== null && shellPcs.pcs.length === 0 && page.accountPcs.length === 0 && !props.carrierLost;
  const unnamed = useMemo(() => new Set(headerless ? [loneHost] : []), [headerless, loneHost]);
  const { update: updateSettings } = useSettingsStore();
  const settings = useSettingsSelector(
    (s) => ({
      sidebarListSwitch: s.sidebarListSwitch,
      sidebarLists: s.sidebarLists,
      sidebarAgentTree: s.sidebarAgentTree,
      sidebarHideAgentsList: s.sidebarHideAgentsList,
      autoTabNames: s.autoTabNames,
      sidebarFilter: s.sidebarFilter,
      agentGroups: s.agentGroups,
      sidebarRows: s.sidebarRows,
    }),
    shallowEqual,
  );
  const agentTree = showsWorkspaceTree(settings);
  const firstLines = useSyncExternalStore(subscribeTabLabels, shownTabLabels, shownTabLabels);
  const autoLabels = settings.autoTabNames ? firstLines : EMPTY_TAB_LABELS;
  const searched = useRosterMachines(props.machines, query !== "");
  const filter = useMemo(() => sidebarFilter(query, searched, { machineId: props.selectedMachineId, paneId: props.selectedPaneId }, t, branchLabels, unnamed, agentTree, autoLabels), [query, searched, props.selectedMachineId, props.selectedPaneId, t, branchLabels, unnamed, agentTree, autoLabels]);
  const filterView = useMemo(() => ({ filter, reportBranches }), [filter, reportBranches]);
  const shell = useRef<HTMLDivElement>(null);
  const [filterAsked, setFilterAsked] = useState(false);
  const closable = !settings.sidebarFilter && filterAsked;
  const filterShown = settings.sidebarFilter || filterAsked || query !== "";
  const filterRequest = props.filterRequest ?? 0;
  const lastFilterRequest = useRef(filterRequest);
  const focusFilter = useRef(false);
  useEffect(() => { setFilterAsked(query !== ""); }, [settings.sidebarFilter]);
  useEffect(() => {
    if (filterRequest === lastFilterRequest.current) return;
    lastFilterRequest.current = filterRequest;
    focusFilter.current = true;
    setFilterAsked(true);
  }, [filterRequest]);
  useEffect(() => {
    if (!focusFilter.current || !filterShown) return;
    focusFilter.current = false;
    filterInput.current?.focus();
  });
  const closeFilter = () => { setQuery(""); setFilterAsked(false); };
  const clearFilter = () => { setQuery(""); filterInput.current?.focus(); };
  useLayoutEffect(() => {
    if (!closable) return;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const sidebar = shell.current;
    return () => {
      const active = document.activeElement;
      if (active !== null && active !== document.body) return;
      const rows = sidebar?.querySelectorAll<HTMLElement>('.machine-list :is(button:not([disabled]), [role="button"][tabindex="0"])') ?? [];
      const gear = sidebar?.querySelector<HTMLElement>(".sidebar-footer-settings") ?? null;
      for (const back of [opener, ...rows, gear]) {
        if (back === null || !back.isConnected || back.closest(".sidebar-filter, [inert]") !== null || back.getClientRects().length === 0) continue;
        back.focus({ preventScroll: true });
        if (document.activeElement === back) return;
      }
    };
  }, [closable]);
  const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (query === "" && !closable) return;
    event.preventDefault();
    event.stopPropagation();
    if (query === "") closeFilter(); else setQuery("");
  };
  const pressedInside = useRef(false);
  const emptyField = useRef(true);
  emptyField.current = query === "";
  const insideSidebar = (node: EventTarget | null): boolean => {
    if (!(node instanceof Node)) return false;
    if (shell.current?.contains(node) === true) return true;
    const element = node instanceof Element ? node : node.parentElement;
    const anchor = element === null ? null : rowMenuAnchor(element);
    return anchor !== null && shell.current?.contains(anchor) === true;
  };
  const settleFrame = useRef(0);
  useEffect(() => {
    if (!closable) return;
    pressedInside.current = false;
    const onPointerDown = (event: PointerEvent): void => {
      pressedInside.current = insideSidebar(event.target);
      if (!pressedInside.current && emptyField.current) closeFilter();
    };
    const onKeyDown = (): void => { pressedInside.current = false; };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      cancelAnimationFrame(settleFrame.current);
    };
  }, [closable]);
  const onSidebarBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!closable || query !== "" || pressedInside.current) return;
    const next = event.relatedTarget;
    if (insideSidebar(next)) return;
    if (next !== null) { closeFilter(); return; }
    cancelAnimationFrame(settleFrame.current);
    settleFrame.current = requestAnimationFrame(() => { if (emptyField.current && !insideSidebar(document.activeElement)) closeFilter(); });
  };
  const drawerOpen = props.drawerOpen === true;
  const stepRows = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target as HTMLElement;
    // the agents under a workspace too (Agents under workspaces, and the switch's Workspaces), between the rows they hang from
    if (!target.matches(".workspace-select, .workspace-agent-select, .agent-select")) return;
    const rows = [...(shell.current?.querySelectorAll<HTMLElement>(".workspace-select, .workspace-agent-select:not([disabled]), .agent-select:not([disabled])") ?? [])].filter((row) => row.getClientRects().length > 0);
    const next = rows[rows.indexOf(target) + (event.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  const hiddenIds = useHiddenMachines();
  const roster = props.allMachines ?? props.machines;
  // an agent row's own items under its workspace, from the state the Agents list changes (agentOwnMenu.ts)
  const ownMenu = useAgentOwnMenu(props.machines, props.watching === true);
  const hideAgentsList = settings.sidebarAgentTree && settings.sidebarHideAgentsList;
  const listId = useId();
  const machineList = useRef<HTMLDivElement>(null);
  useEdgeFades(machineList);
  const order: SplitOrder = settings.agentGroups ? "agents" : "pcs";
  const [splits, setSplits] = useState(() => ({ pcs: storedSidebarSplit("pcs"), agents: storedSidebarSplit("agents") }));
  const [agentsFold, setAgentsFold] = useState<{ folded: boolean; seq: number } | null>(null);
  const agentsListId = useId();
  const changeSplit = useCallback((height: number | null) => { setSplits((last) => ({ ...last, [order]: height })); storeSidebarSplit(order, height); }, [order]);
  const foldSections = (sections: readonly SplitFold[]) => {
    setAgentsFold((last) => ({ folded: sections.includes("agents"), seq: (last?.seq ?? 0) + 1 }));
  };
  const focusListAfterHide = useRef(false);
  useEffect(() => {
    if (!focusListAfterHide.current) return;
    focusListAfterHide.current = false;
    const rows = machineList.current?.querySelectorAll<HTMLElement>(':is(button:not([disabled]), [role="button"][tabindex="0"])') ?? [];
    const gear = shell.current?.querySelector<HTMLElement>(".sidebar-footer-settings") ?? null;
    for (const target of [...rows, gear]) {
      if (target === null || target.closest("[inert], [hidden]") !== null || target.getClientRects().length === 0) continue;
      target.focus({ preventScroll: true });
      if (document.activeElement === target) return;
    }
  });
  // PCs can move within their own section only: an offline PC must stay below the offline fold.
  const machineOrder = useMachineOrder();
  const [pcDrag, setPcDrag] = useState<{ source: string; over: string | null; side: "before" | "after" } | null>(null);
  const pcArrange = (id: string, neighbours: readonly Machine[]): PcArrange | null => filter.active || neighbours.length < 2 ? null : {
    drop: pcDrag !== null && pcDrag.over === id && pcDrag.source !== id ? pcDrag.side : undefined,
    dragging: pcDrag?.source === id,
    onMove: (direction) => {
      const next = machineOrderMoved(roster, machineOrder, neighbours, id, direction);
      if (next !== null) setMachineOrder(next);
    },
    onDragStart: (event) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(PC_DRAG_TYPE, id);
      setPcDrag({ source: id, over: null, side: "before" });
    },
    onDragEnd: () => setPcDrag(null),
    onDragOver: (event) => {
      if (pcDrag === null || !event.dataTransfer.types.includes(PC_DRAG_TYPE) || !neighbours.some((machine) => machine.id === pcDrag.source)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const side = pcDropSide(event);
      // no line where the drop would change nothing (the PC itself, or the edge it already sits at)
      const over = machineOrderDropped(roster, machineOrder, pcDrag.source, id, side) === null ? null : id;
      if (pcDrag.over !== over || pcDrag.side !== side) setPcDrag({ ...pcDrag, over, side });
    },
    onDragLeave: (event) => {
      // the line goes when the pointer leaves the group for somewhere that is not inside it
      if (pcDrag?.over !== id || event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setPcDrag({ ...pcDrag, over: null });
    },
    onDrop: (event) => {
      const source = event.dataTransfer.getData(PC_DRAG_TYPE);
      if (source !== pcDrag?.source || !neighbours.some((machine) => machine.id === source)) return;
      event.preventDefault();
      // from the pointer, not the line: a drop where no line shows must still change nothing
      const side = pcDropSide(event);
      setPcDrag(null);
      const next = machineOrderDropped(roster, machineOrder, source, id, side);
      if (next !== null) setMachineOrder(next);
    },
  };
  const hideMachine = (id: string) => {
    const next = withMachineHidden(roster, hiddenIds, id, true);
    focusListAfterHide.current = next.indexOf(id) < HIDDEN_MACHINES_MAX;
    setHiddenMachines(next);
  };
  useEffect(() => { if (!drawerOpen) { setQuery(""); setFilterAsked(false); } }, [drawerOpen]);
  const loadingWords = useAnnouncedText(props.machines.length === 0 ? t("Loading PCs…") : null);
  const unanswered = props.machines.some((machine) => machine.snapshot === null);
  // the switch atop the sidebar, when Settings → Appearance turns it on: both lists as before, or one of them
  // alone at full height; null while it is off
  const lists = shownSidebarLists(settings);
  const onScreen = props.onScreen !== false;
  useShownCount("sidebar_filter", onScreen && filterShown, LOCAL_MACHINE);
  useShownCount("sidebar_list_switch", onScreen && lists !== null, LOCAL_MACHINE);
  const agentsOnly = lists === "agents";
  const workspacesOnly = lists === "workspaces";
  // the + opens the new-tab dialog for the open agent's workspace, the same target as that workspace row's New tab with agent… (explicit,
  // so it also works while the inbox is shown): none while nothing on a connected PC is open, or the device only watches
  const openMachine = props.machines.find((machine) => machine.id === props.selectedMachineId);
  const openPane = (openMachine?.snapshot?.panes ?? []).find((pane) => pane.pane_id === props.selectedPaneId);
  const newAgentBlocked = props.watching === true || openPane === undefined || openMachine === undefined || !machineOnline(openMachine) || openMachine.view_only === true;
  // Agents alone keeps nothing when no agent matched, even if a workspace with no agent did (the open one stays shown)
  const keptNothing = agentsOnly ? props.machines.every((machine) => sidebarAgents(machine.snapshot).every((entry) => machineFilter(filter, machine.id)?.matchedPanes.has(entry.pane.pane_id) !== true)) : filter.matches === 0;
  const noMatchWords = useAnnouncedText(filter.active && keptNothing && props.machines.length > 0 ? `${t(agentsOnly ? (unanswered ? "No agents match on the PCs that answered" : "No agents match") : unanswered ? "No workspaces or agents match on the PCs that answered" : "No workspaces or agents match")}\n${t("Try other words, or clear the filter.")}` : null);
  const agentCount = props.machines.reduce((count, machine) => count + sidebarAgents(machine.snapshot).length, 0);
  // a filter reaches into the fold: a PC that is off and matches shows, and the filter hides the rest as anywhere else
  const offShown = offOpen || filter.active;
  // another PC the page opens itself is driven or watched as that PC admitted this device, whatever the page's PC did
  const group = (machine: Machine, neighbours: readonly Machine[], offlineFolded = false) => <MachineGroup key={machine.id} {...props} agentOwnItems={(paneId) => { const row = ownMenu.rowOf(machine.id, paneId); return row === undefined ? [] : ownMenu.items(row, { listed: !hideAgentsList }); }} watching={otherPcServer(machine.id) === null ? props.watching || machine.view_only === true : machine.view_only === true} machine={machine} headerless={headerless && machine.id === loneHost} offlineFolded={offlineFolded} canHide={canHideMachine(roster, hiddenIds, machine.id)} onHide={() => hideMachine(machine.id)} tail={tails.get(machine.id)} arrange={offlineFolded ? null : pcArrange(machine.id, neighbours)} />;
  // One keyed row list: a recovering PC moves up without remounting, so Check again can return focus to its header.
  const signInNotice = page.removedSignIn !== undefined
    // a signed-out page signs in on Add a connection's relay tab (AccountSection signInElsewhere), not in an account group
    ? <SignInAgainNotice key={page.removedSignIn.sign_in_id} removed={page.removedSignIn} onSignIn={() => {
        requestSettingsPage({ page: "environments" });
        askAddConnection("relay");
        props.actions.openSettings();
      }} />
    : page.signInAgain && <SignInAgainNotice key={page.signInAgain.sign_in_id} session={page.signInAgain} />;
  const pcRows = [
    ...otherMachines.map((machine) => group(machine, otherMachines)),
    <Fragment key="other-pcs">
      <SidebarAccountPcs compact={settings.sidebarRows === "one"} hidden={filter.active} tails={tails} />
      <p className={loadingWords === null ? "visually-hidden" : "tree-state"} role="status">{loadingWords}</p>
      <ShellPcs {...shellPcs} pcs={otherLinks} tails={tails} failures={failures} reasons={accountReasons} />
      {!agentsOnly && signInNotice}
    </Fragment>,
    offCount > 0 && <div key="offline-pcs" className="machine-header is-compact relative flex items-center px-[var(--side-gutter)] select-none [-webkit-touch-callout:none]">
      <button type="button" className="machine-title machine-offline-toggle m-0 flex min-h-[var(--side-row)] min-w-0 flex-auto cursor-pointer items-center rounded-sm border-0 bg-transparent p-0 text-left font-[inherit] text-meta leading-[var(--lh-tight)] font-[var(--fw-semibold)] tabular-nums text-text-dim hover-fine:hover:bg-[var(--side-hover)] hover-fine:hover:text-text focus-visible:outline-offset-[calc(var(--ring-offset)*-1)]" aria-expanded={offShown} onClick={() => setOffOpen(!offShown)}>
        <span className="sidebar-mark" aria-hidden="true">{offShown ? <ChevronDown /> : <ChevronRight />}</span>
        {offCount === 1 ? t("1 PC off") : t("{count} PCs off", { count: offCount })}
      </button>
    </div>,
    ...offMachines.map((machine) => group(machine, offMachines, !offShown)),
    <div key="offline-links" hidden={!offShown}>{offLinks.length > 0 && <ShellPcs {...shellPcs} pcs={offLinks} tails={tails} failures={failures} reasons={accountReasons} />}</div>,
    // the hosted app's PC page lists every PC here, so adding one is here too, not on a list of PCs to pick from
    addExit === "shell" && !filter.active && <button key="add-pc" type="button" className="machine-new-row machine-add-pc mx-[var(--side-gutter)] my-0 flex min-h-[var(--side-row)] w-[calc(100%-var(--side-gutter)*2)] cursor-pointer items-center rounded-md border-0 bg-transparent p-0 text-left font-[inherit] text-md leading-[var(--lh-tight)] text-text-dim transition-[background-color] duration-[var(--dur-fast)] ease-out hover:bg-[var(--side-hover)] hover:text-text focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] [@media(max-width:768px)]:disabled:cursor-default [@media(max-width:768px)]:disabled:[&>.sidebar-mark]:opacity-75 [@media(pointer:coarse)]:min-h-[var(--touch-target)]" onClick={() => { props.closeDrawer?.(); void openAddPc("shell"); }}>
      <span className="sidebar-mark" aria-hidden="true"><Plus /></span><span className="machine-new-row-label min-w-0 truncate">{t("Add PC")}</span>
    </button>,
  ];
  const listChoices = [["all", t("All")], ["workspaces", t("Workspaces|sidebar lists")], ["agents", t("Agents")]] as const;
  const pullRequestsContext = useMemo(
    () => (props.onOpenWorkspacePr ? { onOpenWorkspacePr: props.onOpenWorkspacePr } : null),
    [props.onOpenWorkspacePr],
  );
  const agentList = <AgentSidebar key="agents" foldRequest={agentsFold} listId={agentsListId} machines={props.machines} selectedMachineId={props.selectedMachineId} selectedPaneId={props.selectedPaneId} stateWord={(machine) => pcWordText(machineRow(machine).word, t)} watching={props.watching} onSelect={props.onSelect} tabActions={props.actions} appLayout={props.appLayout} alone={agentsOnly} />;
  return <OnScreenContext.Provider value={onScreen}><SidebarPullRequestsContext.Provider value={pullRequestsContext}><SidebarActivityProvider value={activity}><SidebarFilterProvider value={filterView}><div ref={shell} className={`sidebar-shell${agentsOnly ? " is-agents-only" : workspacesOnly ? " is-workspaces-only" : order === "agents" ? " is-agents-first" : ""}${hideAgentsList ? " is-agents-list-hidden" : ""}`} onBlur={onSidebarBlur} onKeyDown={stepRows}>
    {lists !== null && <div className="sidebar-lists">
      <div className="sidebar-lists-options" role="group" aria-label={t("Sidebar lists")}>
        {listChoices.map(([value, label]) => <button key={value} type="button" className="sidebar-lists-option" title={label} aria-pressed={lists === value} onClick={() => { tally(() => usageCounters.count("sidebar_list_switch")); setAgentsFold(null); updateSettings({ sidebarLists: value }); }}>
          <span>{label}</span>
          {value === "agents" && agentCount > 0 && <span className="sidebar-lists-count">{agentCount}</span>}
        </button>)}
      </div>
      {/* New tab with agent… for the open agent's workspace, kept in reach when the workspaces are out of sight */}
      <button type="button" className="sidebar-row-action sidebar-lists-new" disabled={newAgentBlocked} aria-label={t("New tab with agent…")} title={t("New tab with agent…")}
        onClick={() => { tally(() => props.actions.counted?.("new_tab", "button")); if (openPane) props.actions.openNewTab({ machineId: props.selectedMachineId, workspaceId: openPane.workspace_id }); }}><Plus aria-hidden="true" /></button>
    </div>}
    {filterShown && <div className="sidebar-filter" role="search" aria-label={t("Filter workspaces and agents")}>
      <Search className="sidebar-filter-glass" aria-hidden="true" />
      <input ref={filterInput} id={filterId} className="input sidebar-filter-input" type="search" value={query} aria-label={t("Filter workspaces and agents")} placeholder={t("Filter workspaces and agents")} list={suggestionsId} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} enterKeyHint="search" onChange={(event) => { if (query === "" && event.target.value !== "") tally(() => usageCounters.count("sidebar_filter")); setQuery(event.target.value); }} onKeyDown={onFilterKeyDown} />
      <FilterSuggestions id={suggestionsId} machines={props.machines} branches={branchLabels} unnamed={unnamed} agentTree={agentTree} autoLabels={autoLabels} />
      {query !== "" ? <button type="button" className="sidebar-filter-clear" aria-label={t("Clear filter")} title={t("Clear filter")} onClick={clearFilter}><X aria-hidden="true" /></button>
        : closable && <button type="button" className="sidebar-filter-clear" aria-label={t("Close filter")} title={t("Close filter")} onClick={closeFilter}><X aria-hidden="true" /></button>}
    </div>}
    {/* Agents alone: the PCs list below stays mounted out of sight (its branch labels feed the filter, its edge fades
        keep their list), so the note when the filter keeps no agent and Sign in again stand here */}
    {agentsOnly && <p className={noMatchWords === null ? "visually-hidden" : "tree-state sidebar-filter-empty"} role="status">{noMatchWords}</p>}
    {agentsOnly && signInNotice}
    {!hideAgentsList && (settings.agentGroups || agentsOnly) && !workspacesOnly && agentList}
    {!hideAgentsList && settings.agentGroups && !workspacesOnly && !agentsOnly && <SidebarSplit shell={shell} order={order} split={splits[order]} controls={agentsListId} onSplit={changeSplit} onFold={foldSections} />}
    <section className="pcs-sidebar" aria-label={t("PCs")}>
      <div ref={machineList} className="machine-list relative min-h-0 scroll-pb-4 overflow-y-auto overscroll-contain" id={listId} aria-label={t("PCs and workspaces")}>
        <p className={noMatchWords === null ? "visually-hidden" : "tree-state sidebar-filter-empty"} role="status">{noMatchWords}</p>
        {pcRows}
      </div>
    </section>
    {!hideAgentsList && !settings.agentGroups && !workspacesOnly && !agentsOnly && <SidebarSplit shell={shell} order={order} split={splits[order]} controls={listId} onSplit={changeSplit} onFold={foldSections} />}
    {!hideAgentsList && !settings.agentGroups && !workspacesOnly && !agentsOnly && agentList}
    <footer className="sidebar-footer">
      <NewScreensRow closeDrawer={drawerOpen ? props.closeDrawer : undefined} />
      {props.footerStart}
      {/* no Install app here: a page knows it is installed only in the app's own window, so a row kept
          showing in every tab. */}
      <div className="sidebar-footer-row">
        <button className="btn btn-ghost sidebar-footer-action sidebar-footer-settings" aria-label={t("Settings")} title={t("Settings (⌘⇧,)")} onClick={() => { tally(() => props.actions.counted?.("settings", "button")); props.actions.openSettings(); }}><Settings aria-hidden="true" /></button>
        <UsageMeters watching={props.watching} onLocalLogin={props.watching ? undefined : props.onUsageLogin} />
      </div>
    </footer>
  </div></SidebarFilterProvider></SidebarActivityProvider></SidebarPullRequestsContext.Provider></OnScreenContext.Provider>;
}

function splitPcRows<T>(rows: readonly T[], off: (row: T) => boolean): [off: T[], other: T[]] {
  const away: T[] = [], other: T[] = [];
  for (const row of rows) (off(row) ? away : other).push(row);
  return [away, other];
}

/** The legacy header styles have separate animation classes for a first connection and a reconnect. */
function machineDotState(dot: StatusDotState, word: string): string {
  switch (dot) {
    case "ready": return "connected";
    case "checking": return word === "reconnecting" ? "reconnecting" : "connecting";
    case "needs-you": return "setup";
    case "failed": return "error";
    case "offline": case "updating":
    default: return "disconnected";
  }
}

export type ManageAction = "rename" | "toggle" | "hide" | "remove";

export function manageActions(machine: Pick<Machine, "kind">, { busy, canHide }: { busy: boolean; canHide: boolean }): { id: ManageAction; disabled: boolean }[] {
  const own = machine.kind !== "hc";
  const actions: { id: ManageAction; disabled: boolean }[] = [];
  if (own) actions.push({ id: "rename", disabled: busy }, { id: "toggle", disabled: busy });
  if (canHide) actions.push({ id: "hide", disabled: busy });
  if (own) actions.push({ id: "remove", disabled: busy });
  return actions;
}

/** the drag type of a PC's header: only another PC's group takes it */
const PC_DRAG_TYPE = "application/x-ovis-pc";

/** The upper half of a PC's group puts the dragged PC before it, the lower half after it. */
function pcDropSide(event: DragEvent<HTMLElement>): "before" | "after" {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientY < box.top + box.height / 2 ? "before" : "after";
}

interface PcArrange {
  drop: "before" | "after" | undefined;
  dragging: boolean;
  onMove(direction: -1 | 1): void;
  onDragStart(event: DragEvent<HTMLElement>): void;
  onDragEnd(): void;
  onDragOver(event: DragEvent<HTMLElement>): void;
  onDragLeave(event: DragEvent<HTMLElement>): void;
  onDrop(event: DragEvent<HTMLElement>): void;
}

function MachineGroup({ machine, headerless = false, offlineFolded = false, canHide, onHide, tail, agentOwnItems, arrange, ...props }: Props & { machine: Machine; headerless?: boolean; offlineFolded?: boolean; canHide: boolean; onHide(): void; tail?: string | undefined; agentOwnItems(paneId: string): RowMenuItem[]; arrange: PcArrange | null }) {
  const t = useT();
  const compact = useSettingsSelector((settings) => settings.sidebarRows === "one");
  const drawer = useMediaQuery(DRAWER_QUERY);
  const sheet = useMediaQuery(SHEET_QUERY);
  const page = usePagePcs();
  const browserPeer = page.others && !page.relayPage && (machine.view_only || otherPcServer(machine.id) !== null)
    ? machine.relay?.server_id : undefined;
  // The server and the browser use different transport IDs for the same PC. Share only its fold.
  const [collapsed, toggleCollapsed] = useMachineFold(machine.id, browserPeer ? otherPcId(browserPeer) : undefined);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; point: { x: number; y: number } | undefined } | null>(null);
  const pressMenu = usePressMenu((anchor, point) => setMenu({ anchor, point }));
  const found = useUnreached();
  const lost = machine.id === "local" ? props.carrierLost ?? null : null;
  const [lostMenu, setLostMenu] = useState<HTMLElement | null>(null);
  const closeLostMenu = useCallback(() => setLostMenu(null), []);
  const titleButton = useRef<HTMLButtonElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(machine.name);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = machineOnline(machine);
  const session = pcSession(machine);
  // another PC the hosted app opens on its own session (relay/otherPcs.ts): folded, it has none, and that is no fault
  const otherPc = otherPcServer(machine.id) !== null;
  const resting = session.resting;
  const noticed = Boolean(machine.updating);
  const machineRow = useMachineRow();
  const row = machineRow(machine, props.watching ? { canRecheck: false } : {});
  const dot = machineStatusDot(machine, row, page.directoryRows);
  const carrierWords = lost === null ? null : carrierLostWords(found, lost.at, t);
  // A relay we did not reach still needs the carrier's explanation menu. A confirmed absent PC can say Off inline.
  const lostWords = found === "pc" && row.retryOpen !== undefined ? null : carrierWords;
  useEffect(() => { if (lostWords === null) closeLostMenu(); }, [lostWords === null, closeLostMenu]);
  const words = pcWordText(row.word, t);
  const stateWord = useAnnouncedText(noticed ? null : words);
  const awayReason = pcRemovalReason(row, t) ?? (row.failure ? relayFailureText(t, row.failure, machine.name).copy : null);
  const nextStep = !noticed && machine.kind === "local" && machine.error !== null && saysHerdrAway(machine.error) ? t("Start herdr on this PC, or check HERDR_SOCKET.") : null;
  // one request at a time: a double-clicked Disconnect/Connect can otherwise race and leave this
  // UI's idea of the state opposite the server's until the next refetch
  const [busy, setBusy] = useState(false);
  // the state disables the items; the ref refuses a second request that lands before that render
  const inFlight = useRef(false);
  /** whether the request was made and answered: one already under way sends none */
  const mutate = async (method: string, body?: unknown, inDialog = false): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    // The selected PC moves to this one before it is removed: the server tells every tab the
    // roster without it before it answers, and a selection on a PC the roster has dropped reads
    // as one removed elsewhere ("That link's PC is not set up here").
    const leaving = method === "DELETE" && props.selectedMachineId === machine.id ? { pane: props.selectedPaneId } : null;
    if (leaving) props.onSelect("local", null);
    try { await machineRequest(`/${machine.id}`, method, body); setError(null); return true; }
    catch (e) {
      if (leaving) props.onSelect(machine.id, leaving.pane);
      if (inDialog) throw e;
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
    finally { inFlight.current = false; setBusy(false); }
  };
  const recheck = useRecheck(machine.id, () => row.retryOpen?.());
  // A relay tree normally uses its dot alone. A failed row says why, with Check again when it can retry.
  const quiet = machine.kind === "relay" && !noticed;
  const failed = row.dot === "failed";
  // why, when the session does not say: what this page's check found (an off PC), or the PC's own word on its herdr
  const failedWords = carrierWords?.reason ?? awayReason ?? (row.word === "off" ? outOfReachReason(row, null, t) : failed && machine.error !== null ? machineErrorText(machine.error, t) : null);
  // an account PC this host's route to fails: the PC's word, and the route's failure as a detail of that route
  const routeWords = pcRouteText(row.route, row.routeWay ?? pcWay(machine), t);
  const reason = routeWords === null ? failedWords : [routeWords, failedWords].filter(Boolean).join(" · ");
  // a removed PC's tree says so with its one way back, Add back, where another would offer Check again
  const showRecheckLine = (!browserPeer || !collapsed) &&
    ((quiet && (row.word === "off" || failed)) || row.retryOpen !== undefined || row.addBack !== undefined);
  const quietWords = reason ? `${words} · ${reason}` : words;
  const closeMenu = useCallback(() => setMenu(null), []);
  const endRename = (save: boolean) => {
    setRenaming(false);
    const typed = name.trim();
    if (save && typed !== "" && typed !== machine.name) void mutate("PATCH", { name: typed });
  };
  const wayLine = machine.kind === "relay" ? machine.route !== "direct" ? t("through the relay") : machine.direct_via === "tailscale" ? t("Tailscale, direct") : machine.direct_via === "lan" ? t("Same Wi-Fi, direct") : t("Direct connection") : t("by its address");
  const stateLine = machine.kind === "hc" || machine.kind === "local" ? words : `${words} · ${wayLine}`;
  const manageNote = machine.kind === "hc" ? t("A machine of herdr-core. Add, rename or remove it with hc machine or in the Herdr app.") : null;
  const manageItems = (): RowMenuItem[] => manageActions(machine, { busy, canHide }).map(({ id, disabled }): RowMenuItem => {
    switch (id) {
      case "rename": return { id, disabled, label: t("Rename…"), icon: Pencil, run: () => { setName(machine.name); setRenaming(true); } };
      case "toggle": return { id, disabled, label: t(machine.enabled ? "Disconnect" : "Connect"), icon: machine.enabled ? Unplug : Plug, run: () => void mutate("PATCH", { enabled: !machine.enabled }) };
      case "hide": return { id, disabled, label: t("Hide on this device"), icon: EyeOff, run: onHide };
      case "remove": return { id, disabled, label: t("Remove PC…"), icon: Trash2, danger: true, divider: true, run: () => setConfirmRemove(true) };
    }
  });
  // the header is the same element after the move: its title keeps the keyboard's focus, as a moved workspace row does
  const movePc = (direction: -1 | 1): void => {
    arrange?.onMove(direction);
    window.requestAnimationFrame(() => titleButton.current?.focus({ preventScroll: true }));
  };
  // herdr's workspace order rewritten by name once (App.tsx), where Ovis arranges this PC's workspaces and the device drives
  const sortByName = props.actions.sortWorkspacesByName;
  const menuItems = (): RowMenuItem[] => [
    { id: "new", disabled: !canCreate, label: createTitle, icon: Plus, run: () => props.onNew(machine.id) },
    ...(browserPeer && !otherPc && !page.watching && page.failures.has(browserPeer)
      ? [{ id: "retry-browser", label: t("Check again"), icon: RefreshCw, run: () => page.recheck(browserPeer) }] : []),
    ...(sortByName !== null && canCreate && (props.appLayout?.(machine.id) ?? FULL_LAYOUT).arrange && (machine.snapshot?.workspaces.length ?? 0) > 1
      ? [{ id: "sort-workspaces", label: t("Sort workspaces by name"), icon: ArrowDownAZ, run: () => sortByName(machine.id) }] : []),
    // another PC's own row is that PC's: only this device's view of it (hide) is changed here
    ...(machine.kind === "local" ? [] : manageItems().filter((item) => !otherPc || item.id === "hide").map((item, index) => index === 0 ? { ...item, divider: true } : item)),
  ];
  const actions: AppActions = { ...props.actions, selectPane: (id, focusInput) => props.onSelect(machine.id, id, focusInput), openNewSession: () => props.onNew(machine.id) };
  const { filter } = useSidebarFilter();
  const filtered = machineFilter(filter, machine.id);
  const [filterFold, setFilterFold] = useState<boolean | null>(null);
  useEffect(() => { if (!filter.active) setFilterFold(null); }, [filter.active]);
  const hidden = filtered !== null && !filtered.shown;
  const matched = filtered !== null && (filtered.matched || filtered.matchedWorkspaces.size > 0 || filtered.matchedPanes.size > 0);
  const kept = filtered !== null && (matched || filtered.workspaces.size > 0 || filtered.panes.size > 0);
  const folded = headerless ? false : filtered === null ? collapsed : filterFold ?? (collapsed && !kept);
  const context = filtered !== null && !matched;
  const toggle = () => {
    if (filtered !== null) { setFilterFold(!folded); return; }
    if (collapsed && browserPeer && row.retryOpen && otherPc) { row.retryOpen(); return; }
    toggleCollapsed();
  };
  const current = props.selectedMachineId === machine.id;
  // a watching device is refused a new workspace (G-040): its menu item stays, disabled, and says why
  // A roster kept through carrier loss still says connected; this device cannot create there until the carrier returns.
  const canCreate = online && lost === null && !props.watching;
  // the + of another PC not connected yet unfolds it, which connects it, and opens New workspace once it is
  const [newOnceOnline, setNewOnceOnline] = useState(false);
  const onNew = props.onNew;
  useEffect(() => { if (collapsed) setNewOnceOnline(false); }, [collapsed]);
  useEffect(() => {
    if (!newOnceOnline || !online) return;
    setNewOnceOnline(false);
    if (canCreate) onNew(machine.id);
  }, [newOnceOnline, online, canCreate, onNew, machine.id]);
  const newHere = canCreate ? () => props.onNew(machine.id)
    // the PC's own fold, not a filter's view of it: that is what connects it
    : otherPc && !props.watching && !row.failure ? () => { if (collapsed) toggleCollapsed(); setNewOnceOnline(true); } : undefined;
  const createTitle = props.watching ? `${t("New workspace")} · ${t("View only")}` : t("New workspace");
  const renameField = renaming ? <input
          className="input machine-rename-input -ml-1 h-[calc(var(--control-h)-var(--space-2))] min-w-0 flex-auto py-0 pr-2 pl-[calc(var(--space-1)-var(--hairline))] font-semibold focus-visible:outline-offset-[var(--ring-inset-offset)]"
          aria-label={t("PC name")}
          data-own-escape=""
          autoFocus
          maxLength={100}
          value={name}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => setRenaming(false)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            endRename(event.key === "Enter");
            window.requestAnimationFrame(() => titleButton.current?.focus({ preventScroll: true }));
          }}
    /> : undefined;
  return <section className={`machine-group${current ? " is-current" : ""}${online || resting ? "" : " is-offline"}${context ? " is-filter-context" : ""}${headerless ? " is-headerless" : ""}${folded ? " is-folded" : ""}${compact ? "" : " is-two-line"}${arrange?.dragging ? " is-dragging [&>.machine-header]:opacity-50" : ""}${!folded ? " [&:not([hidden])]:pb-2" : ""} data-[drop=after]:shadow-[inset_0_calc(-2*var(--hairline))_0_var(--accent)] data-[drop=before]:shadow-[inset_0_calc(2*var(--hairline))_0_var(--accent)]`} hidden={offlineFolded || (hidden && lostWords === null)} aria-label={t("PC {name}", { name: machine.name })}
    data-drop={arrange?.drop} onDragOver={arrange?.onDragOver} onDragLeave={arrange?.onDragLeave} onDrop={arrange?.onDrop}>
    {!headerless && <MachineHeader machine={machine}
      accountStatus={browserPeer && !machine.polling ? { dot: dot ?? undefined, title: quietWords } : undefined} folded={folded} onToggle={toggle} compact={compact} current={current} name={renameField} tail={tail} titleRef={titleButton}
      // connected with its roster read every few seconds (relay/otherPcs.ts polling): a ring, not the live stream's nothing
      dot={online && !row.retryOpen && machine.polling ? { state: "polling", title: t("{state} · updated every {seconds} s", { state: words, seconds: ROSTER_POLL_MS / 1000 }) } : browserPeer || ((online || resting) && !row.retryOpen) || lostWords !== null || dot === null ? null : { state: machineDotState(dot, row.word), title: quiet ? quietWords : words }}
      actions={lostWords !== null ? <button type="button" className="sidebar-row-action machine-lost w-[var(--side-action)]" aria-label={lostWords.word} title={lostWords.word} aria-haspopup={sheet ? "dialog" : "menu"} aria-expanded={lostMenu !== null} onClick={(event) => setLostMenu(lostMenu === null ? event.currentTarget : null)}><span className="machine-dot is-error ml-0 size-[var(--dot-size)] flex-none rounded-pill bg-status-blocked" aria-hidden="true" /></button> : null}
      menu={{ handlers: pressMenu, open: menu !== null, sheet, onOpen: (anchor) => setMenu({ anchor, point: undefined }) }}
      arrange={arrange === null ? undefined : { onDragStart: arrange.onDragStart, onDragEnd: arrange.onDragEnd, onMove: movePc }}
      onNew={renameField === undefined ? newHere : undefined} />}
    {machine.updating && <MachineUpdateNotice machine={machine} updating={machine.updating} />}
    {lostWords !== null ? <p className="machine-state visually-hidden p-0" role="status">{lostWords.word}</p>
    : showRecheckLine ? <MachineOffLine word={words} reason={reason} nextStep={machine.kind === "local" && lost === null ? nextStep : null} title={reason ?? words} retryAt={retryDeadline(machine, Date.now())} checking={recheck.checking} onCheck={row.actions.recheck ? recheck.check : undefined} onAddBack={row.addBack} returnFocus={() => titleButton.current} />
    : quiet ? <p className="machine-state visually-hidden p-0" role="status">{quietWords}</p>
    : <p className={`machine-state is-${row.word === "failed" ? "error" : row.word}${(online && routeWords === null) || stateWord === null ? " visually-hidden p-0" : " m-0 flex flex-col gap-[calc(var(--hairline)*2)] pt-0 pr-[var(--side-gutter)] pb-2 pl-[var(--machine-indent)] text-xs leading-[var(--lh-tight)]"}`} role={session.errorState ? "alert" : "status"} title={noticed || machine.error === null ? undefined : machineErrorText(machine.error, t)}>
      <span className={`machine-state-word font-medium ${row.word === "failed" ? "text-status-blocked" : row.word === "connecting" || row.word === "reconnecting" ? "text-status-working" : "text-text-dim"}`}>{stateWord}</span>
      {routeWords !== null && <span className="machine-state-detail line-clamp-2 leading-[var(--lh-base)] wrap-anywhere text-text-dim select-text [-webkit-touch-callout:default]">{stateWord !== null && <SpokenBreak />}{routeWords}</span>}
      {!noticed && machine.error && <span className="machine-state-detail line-clamp-2 leading-[var(--lh-base)] wrap-anywhere text-text-dim select-text [-webkit-touch-callout:default]"><SpokenBreak />{machineErrorText(machine.error, t)}</span>}
      {nextStep !== null && <span className="machine-state-next text-text"><SpokenBreak />{nextStep}</span>}
    </p>}
    {menu && <RowMenu anchor={menu.anchor} point={menu.point} restoreFocusTo={titleButton.current} title={machine.name} items={menuItems()} onClose={closeMenu} header={<span className="machine-menu-head flex min-w-0 flex-col gap-[var(--space-half)] leading-[var(--lh-tight)]">
      <span className="machine-menu-name truncate text-sm font-semibold text-text-strong [.row-sheet-head_&]:text-md">{machine.name}</span>
      <span className="machine-menu-state text-xs text-text-dim">{[stateLine, logoutWarningText(machineLogoutWarning(machine), t)].filter(Boolean).join(" · ")}</span>
      {machine.runtime && <span className="machine-menu-note mt-1 text-xs wrap-anywhere text-text-dim">{t("Runtime: {runtime}", { runtime: machine.runtime })}</span>}
      {manageNote !== null && <span className="machine-menu-note mt-1 text-xs wrap-anywhere text-text-dim">{manageNote}</span>}
    </span>} />}
    {lostMenu && lost !== null && lostWords !== null && <RowMenu anchor={lostMenu} title={machine.name} onClose={closeLostMenu} items={[{ id: "retry", label: t("Retry"), icon: RefreshCw, run: row.retryOpen ?? lost.retry }]} header={<span className="machine-menu-head flex min-w-0 flex-col gap-[var(--space-half)] leading-[var(--lh-tight)]">
      <span className="machine-menu-name truncate text-sm font-semibold text-text-strong [.row-sheet-head_&]:text-md">{machine.name}</span>
      <span className="machine-menu-state text-xs text-text-dim">{lostWords.word}</span>
      {lostWords.reason !== null && <span className="machine-menu-note mt-1 text-xs wrap-anywhere text-text-dim">{lostWords.reason}</span>}
    </span>} />}
    {confirmRemove && <ConfirmDialog title={t("Remove PC {name}?", { name: tailedName(machine.name, tail) })} body={t("Removes this PC here. To end its access too, revoke it under Settings → PCs & devices on that PC.")} confirmLabel={t("Remove PC")}
      onConfirm={async () => {
        await mutate("DELETE", undefined, true);
        setConfirmRemove(false);
      }} onClose={() => setConfirmRemove(false)} />}
    {error && <p className="machine-error m-0 pt-0 pr-3 pb-2 pl-[var(--machine-indent)] text-xs wrap-anywhere text-status-blocked" role="alert">{error}</p>}
    {!quiet && !folded && !online && !machine.snapshot && machineSessionEnded(machine) && <p className="tree-state machine-empty pt-0 pr-[var(--side-gutter)] pb-2 pl-[var(--machine-indent)]" role="status">{t("No saved sessions")}</p>}
    {(!folded || filtered !== null) && (machine.snapshot !== null || online) && <div className={online ? "" : "machine-offline opacity-50"} inert={!online} hidden={folded}>
      <MachineContext.Provider value={machine.id}><AppLayoutContext.Provider value={props.appLayout?.(machine.id) ?? FULL_LAYOUT}><Sidebar snapshot={machine.snapshot} online={online} selectedPaneId={props.selectedMachineId === machine.id ? props.selectedPaneId : null} actions={actions} watching={props.watching} agentOwnItems={agentOwnItems} /></AppLayoutContext.Provider></MachineContext.Provider>
    </div>}
    {headerless && (!compact || drawer) && online && machine.snapshot?.workspaces.length !== 0 && !filter.active && <button type="button" className="machine-new-row mx-[var(--side-gutter)] my-0 flex min-h-[var(--side-row)] w-[calc(100%-var(--side-gutter)*2)] cursor-pointer items-center rounded-md border-0 bg-transparent p-0 text-left font-[inherit] text-md leading-[var(--lh-tight)] text-text-dim transition-[background-color] duration-[var(--dur-fast)] ease-out hover:bg-[var(--side-hover)] hover:text-text focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] [@media(max-width:768px)]:disabled:cursor-default [@media(max-width:768px)]:disabled:[&>.sidebar-mark]:opacity-75 [@media(pointer:coarse)]:min-h-[var(--touch-target)]" disabled={!canCreate} title={props.watching ? createTitle : undefined} onClick={() => props.onNew(machine.id)}><span className="sidebar-mark" aria-hidden="true"><Plus /></span><span className="machine-new-row-label min-w-0 truncate">{t("New workspace")}</span></button>}
  </section>;
}

/** A PC's Ovis updating itself, on its sidebar row: its step, and Cancel. */
function MachineUpdateNotice({ machine, updating }: { machine: Machine; updating: MachineUpdate }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cancel = async () => {
    setBusy(true); setError(null);
    try { await machineRequest(`/${encodeURIComponent(machine.id)}/update`, "DELETE"); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return <div className="machine-action is-updating mt-0 mr-3 mb-2 ml-[var(--machine-indent)] flex w-[calc(100%-var(--space-3)-var(--machine-indent))] flex-col items-start gap-2 rounded-md border [border-width:var(--hairline)] border-border-hairline bg-elevated px-3 py-2 text-xs leading-[var(--lh-tight)]" role="status">
    <p className="machine-action-text m-0 flex flex-col gap-[2px] text-text-dim [&_strong]:font-medium [&_strong]:text-status-working"><strong>{t("Updating this PC's Ovis")}</strong><span>{t("You can keep using the app; this PC reconnects when it is done.")}</span></p>
    <p className="m-0 text-text-strong">{updating.step}</p>
    <button type="button" className="btn" disabled={busy} onClick={() => void cancel()}>{t("Cancel update")}</button>
    {error && <p className="machine-error m-0 text-xs wrap-anywhere text-status-blocked" role="alert">{error}</p>}
  </div>;
}

/** The PC whose Ovis is updating itself now, said over the pane. */
export function PcUpdateBanner({ machines }: { machines: readonly Machine[] }) {
  const t = useT();
  const running = machines.find((machine) => machine.updating);
  return running === undefined ? null : <div className="update-notice" role="status"><span>{t("Updating {name}'s own Ovis", { name: running.name })}…</span></div>;
}
