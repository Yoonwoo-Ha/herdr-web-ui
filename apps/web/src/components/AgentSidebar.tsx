import { hasOngoingWork, isAgentBusy } from "../../../../packages/protocol/agent-status.ts";
import { machineOnline, machineSessionEnded } from "../lib/relay/pcSession.ts";
import { memo, type ReactNode, type RefObject, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDownAZ, ArrowDownUp, ArrowDownZA, BellOff, ChevronDown, ChevronRight, Clock, ClockArrowDown, ClockArrowUp, Ellipsis, Hourglass, Layers, Lock, Pin, Rows3, Terminal, X } from "lucide-react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { paneTokenValues } from "../../../../packages/protocol/pane-tokens.ts";
import type { AgentStatus, HerdrPane, HerdrWorkspace, PaneContext, PlanSummary, TabInfo } from "../../../../packages/protocol/protocol.ts";
import { currentAgentRowTokens, subscribeAgentRowTokens } from "../lib/agentRowTokens.ts";
import { useT } from "../lib/i18n.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { useEdgeFades } from "../lib/useEdgeFades.ts";
import { AGENT_GROUPS, agentFamilies, agentGroup, agentRoster, groupAgentRows, nameOrder, splitBackgroundRows, type AgentGroup, type AgentRow } from "../lib/agentRoster.ts";
import { reportedSince, stampState, stateSince } from "../lib/agentStateSince.ts";
import { useRosterMachines, useRosterPane } from "../lib/rosterStore.ts";
import { useAgentStateStamps } from "../lib/useAgentStateSince.ts";
import { knownStatus } from "../lib/status.ts";
import { loadFoldedAgentGroups, saveFoldedAgentGroups, splitNamedGroups } from "../lib/namedAgentGroups.ts";
import { paneMuteKey } from "../lib/paneMutes.ts";
import { agentContext, agentTabName, paneMark, titleOnlyNamesAgent } from "../lib/sidebarAgents.ts";
import { agentName } from "../lib/runtimeMove.ts";
import { shownTabLabels, subscribeTabLabels } from "../lib/tabLabels.ts";
import { customTabLabel, hasAgentConversationTitle, learnedAgentTitle } from "../lib/tabName.ts";
import { shallowEqual, useSettingsSelector, useSettingsStore } from "../lib/settingsSelectors.ts";
import { usePageVisible } from "../lib/visibility.ts";
import type { Settings } from "../lib/settings-model.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { useSidebarActivity } from "../lib/sidebarActivity.tsx";
import { machineFilter } from "../lib/sidebarFilter.ts";
import { useSidebarFilter } from "../lib/sidebarFilterContext.ts";
import { useHiddenMachines } from "../lib/hiddenMachines.ts";
import { pruneSidebarPins, sidebarPinKey } from "../lib/sidebarPins.ts";
import { PANE_DRAG_TYPE, paneDragData } from "../lib/split.ts";
import { PanePressContext } from "../lib/paneSubmitContext.ts";
import { registerPickedClose } from "../lib/agentPicks.ts";
import { clearAgentStep, publishAgentRows, type AgentTarget } from "../lib/adjacentTarget.ts";
import { closePane } from "../lib/api.ts";
import { isMacPlatform } from "../lib/shortcutBindings.ts";
import { modalOpenBesides } from "../lib/shortcuts.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { AgentMark, hasAgentMark } from "./AgentMark.tsx";
import { CollieFace } from "./CollieFace.tsx";
import { useIsCollie } from "../lib/collie.ts";
import type { AppActions } from "../lib/actions.ts";
import type { LayoutOffer } from "../lib/machineContext.tsx";
import { useAgentOwnMenu } from "./agentOwnMenu.ts";
import { agentTabMenuItems, agentTabMoveItems } from "./agentTabMenu.ts";
import { moveDestinations } from "../lib/layoutTargets.ts";
import { RowMenu, type RowMenuItem } from "./RowMenu.tsx";
import { BackgroundBadge, compactWorktreeName, ContextBadge, displayPaneTitle, onRowContextMenu, PlanBadge, StatusBadge } from "./SidebarParts.tsx";
import { optimisticRoster, useOptimisticMachines } from "../lib/optimisticRoster.ts";
import { cancelHoverPrefetch, immediatePanePrefetch, scheduleHoverPrefetch, warmPaneSwitch } from "../lib/hoverPrefetch.ts";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import "./AgentSidebar.css";

const SECTION_CARET_CLASS = "agent-section-caret flex-none w-[var(--space-4)] h-[var(--space-4)] mx-[calc((var(--side-box)-var(--space-4))/2)]";
const SECTION_COUNT_CLASS = "agent-section-count w-[var(--side-box)] ml-auto font-normal text-text-dim tabular-nums text-center";
const GROUP_TOGGLE_BASE = "group flex items-center w-full mt-[var(--space-2)] mx-0 mb-0 p-0 border-0 rounded-md bg-transparent text-text-dim text-meta font-[var(--fw-semibold)] leading-[var(--lh-tight)] cursor-pointer";
const AGENT_LIST_CLASS = "agent-list m-0 p-0 list-none";
const FILTER_NOTE_CLASS = badgeClasses("sidebar-filter-note flex-none ml-[var(--space-2)]", { tone: "neutral", radius: "sm" });
const PINNED_LABEL_CLASS = "sidebar-pinned-label flex items-center mt-[var(--space-1)] mx-0 mb-[var(--space-1)] px-[var(--space-2)] text-text-dim text-meta font-[var(--fw-semibold)] tracking-[var(--tracking-caps)] leading-[var(--lh-tight)] uppercase pointer-events-none";
const PINNED_LABEL_SPAN_CLASS = "inline-flex items-center gap-[var(--space-1)] [&_svg]:flex-none [&_svg]:w-[1em] [&_svg]:h-[1em]";
const PINNED_LIST_CLASS = "sidebar-pinned p-[var(--space-1)] rounded-lg bg-surface-well contrast-more:border contrast-more:border-border-contrast [&+ul]:mt-[var(--space-2)]";
const GROUP_INK_CLASS: Record<AgentGroup, string> = {
  blocked: "text-status-blocked",
  working: "text-status-working",
  done: "text-status-done",
  idle: "text-inherit",
  unknown: "text-text-dim",
};

interface AgentRowBodyProps {
  mark: string | null;
  markKind: string | null;
  title: string;
  /** stands beside the title and keeps its room when the title is cut */
  face?: ReactNode;
  name: string | null;
  context: string;
  /** what herdr plugins report on the pane (`$name` tokens), in the order herdr's rows draw them */
  tokens: readonly string[];
  backgroundTasks?: number | undefined;
  plan?: PlanSummary | undefined;
  paneContext?: PaneContext | undefined;
  status?: AgentStatus | undefined;
  note?: string | null;
  muted: boolean;
  locked?: boolean;
  /** why a blocked agent waits, in the agent's own report (herdr-core's OSC 7501 kind and message) */
  blockedNote?: string | null;
  blockedLabel?: string | null;
  /** how far the agent says it is, 0 to 100 (herdr-core's OSC 7501 progress) */
  progress?: number | undefined;
  helper?: boolean | undefined;
  since?: string | null;
  oneLine: boolean;
  twoLineGrid: boolean;
  online: boolean;
  selected: boolean;
  picked: boolean;
  filterContext: boolean;
  stateSaid: boolean;
  stateOwn: boolean;
}

/** How long a row has been in its state, as herdr-app's agent rows say it: under a minute, minutes, hours, days. */
export function stateAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function blockedNote(pane: Pick<HerdrPane, "agent_kind" | "agent_message">, t: (key: string) => string): string | null {
  const kind = pane.agent_kind === "permission" ? t("Needs permission")
    : pane.agent_kind === "question" ? t("Has a question")
    : pane.agent_kind === "auth" ? t("Needs sign-in")
    : pane.agent_kind || null;
  const message = pane.agent_message?.trim() || null;
  return kind && message ? `${kind}: ${message}` : kind ?? message;
}

export function blockedLabel(pane: Pick<HerdrPane, "agent_kind" | "agent_message">, t: (key: string) => string): string | null {
  if (pane.agent_kind) return blockedNote({ agent_kind: pane.agent_kind }, t);
  return pane.agent_message?.trim() || null;
}

function AgentRowBody({ mark, markKind, title, face = null, name, context, tokens, backgroundTasks, plan, paneContext, status, note = null, muted, locked = false, blockedNote: blocked = null, blockedLabel: blockedShort = null, progress, helper = false, since = null, oneLine, twoLineGrid, online, selected, picked, filterContext, stateSaid, stateOwn }: AgentRowBodyProps) {
  const t = useT();
  const showProgress = progress !== undefined && isAgentBusy(status);
  const mutedContext = online && filterContext;
  const hideOneLineSelectedContext = oneLine && filterContext && selected;
  const mutedIconClass = cn("agent-muted inline-flex items-center flex-none ms-[var(--space-2)] me-[var(--space-1)] [&_svg]:w-[var(--space-3)] [&_svg]:h-[var(--space-3)]", online ? "text-text-dim" : "text-text");
  const titleText = <span className={cn("agent-title max-w-full overflow-hidden leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap text-md", selected ? "font-[var(--fw-selected)]" : "font-[var(--fw-regular)]", mutedContext ? "text-text-dim" : selected || picked ? "text-text-strong" : "text-text-dim")}>{title}</span>;
  return <>
    <span className={cn("sidebar-mark", mutedContext && "text-text-dim [&_.agent-mark]:text-text-dim")} aria-hidden="true">{mark !== null ? <AgentMark agent={mark} size={18} /> : <Terminal />}</span>
    <span className={cn("agent-copy", twoLineGrid ? "contents" : "flex flex-auto flex-col gap-[var(--space-1)] min-w-0")}>
      {markKind && <span className="visually-hidden">{markKind}: </span>}
      <span className={cn("agent-main", oneLine ? "flex flex-wrap items-baseline gap-[var(--space-2)] min-w-0 h-[calc(var(--fs-md)*var(--lh-tight))] overflow-hidden" : "contents")}>
        <span className={cn("agent-title-line flex flex-wrap items-center gap-[var(--space-1)] min-w-0 h-[calc(var(--fs-md)*var(--lh-tight))] overflow-hidden", oneLine && "flex-[0_1_auto] max-w-full")}>
          {face === null ? titleText : <span className="inline-flex max-w-full min-w-0 items-center gap-[var(--space-1)]">{titleText}{face}</span>}
          {status === "blocked" && blockedShort && <span className="agent-blocked flex-none overflow-hidden text-status-blocked text-xs leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap" aria-hidden={blocked !== null && blocked !== blockedShort ? "true" : undefined}>{blockedShort}</span>}
          {status === "blocked" && blocked !== null && blocked !== blockedShort && <span className="visually-hidden">{blocked}</span>}
          {/* how far the agent says it is, while it works or waits: its percent after the title, and in words for a
              screen reader (a role inside the row's button would not be read) */}
          {showProgress && <>
            <span className="agent-progress flex-none text-text-dim text-xs tabular-nums leading-[var(--lh-tight)]" aria-hidden="true">{progress}%</span>
            <span className="visually-hidden">{t("Progress {percent}%", { percent: progress })}</span>
          </>}
        </span>
        {!helper && (name || context) && <span className={cn(
          "agent-context overflow-hidden leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap text-text-dim text-xs",
          hideOneLineSelectedContext ? "hidden" : oneLine && "flex-[1_1_4.5em] min-w-[4.5em] [@media(pointer:coarse)]:absolute [@media(pointer:coarse)]:w-[var(--hairline)] [@media(pointer:coarse)]:min-w-0 [@media(pointer:coarse)]:h-[var(--hairline)] [@media(pointer:coarse)]:overflow-hidden [@media(pointer:coarse)]:[clip-path:inset(50%)] [@media(pointer:coarse)]:whitespace-nowrap",
        )}>
          {name && <span className="agent-name text-text font-mono">{name}</span>}
          {name && context && " · "}
          {context}
        </span>}
      </span>
      {/* text as the plugin wrote it, never markup; its own line in either row height, cut where it is too long */}
      {!helper && tokens.length > 0 && <span className="agent-tokens overflow-hidden leading-[var(--lh-tight)] text-ellipsis whitespace-nowrap text-text-dim text-xs tabular-nums">{tokens.join(" · ")}</span>}
    </span>
    <span className="agent-row-status inline-flex flex-none items-center">
      {note !== null && <span className={FILTER_NOTE_CLASS}>{note}</span>}<BackgroundBadge count={backgroundTasks} /><PlanBadge plan={plan} /><ContextBadge context={paneContext} />
      {locked && <span className={mutedIconClass} title={t("Locked")} data-testid="agent-locked"><Lock aria-hidden="true" /><span className="visually-hidden">{t("Locked")}</span></span>}
      {muted && <span className={mutedIconClass} title={t("Alerts muted")} data-testid="alerts-muted"><BellOff aria-hidden="true" /><span className="visually-hidden">{t("Alerts muted")}</span></span>}
    </span>
    {since !== null && <span className={cn("agent-since flex-none min-w-[var(--agent-since-w)] px-[var(--space-1)] text-text-dim text-meta tabular-nums leading-[var(--lh-tight)] text-end whitespace-nowrap", stateOwn && "order-2", hideOneLineSelectedContext && "hidden")}>{since}</span>}
    <span className={cn(
      "agent-row-state inline-flex items-center justify-center [&>.sidebar-status]:basis-full [&>.sidebar-status]:w-full",
      stateSaid
        ? "absolute inset-y-0 right-0 w-[var(--hairline)] h-[var(--hairline)] overflow-hidden [clip-path:inset(50%)]"
        : stateOwn
          ? "static flex-none order-1 w-[var(--space-6)]"
          : "absolute inset-y-0 right-0 w-[var(--space-6)]",
    )}><StatusBadge status={status} compact detail={status === "blocked" ? blocked : null} /></span>
  </>;
}

export interface AgentSidebarProps {
  machines: Machine[];
  selectedMachineId: string;
  selectedPaneId: string | null;
  stateWord(machine: Machine): string;
  /** this device only watches: it sees the shared mutes and cannot change them */
  watching?: boolean | undefined;
  foldRequest?: { folded: boolean; seq: number } | null;
  listId?: string;
  onSelect(machineId: string, paneId: string): void;
  /** the row menu's tab items (agentTabMenu.ts); without them the menu holds the agent's own items only */
  tabActions?: Pick<AppActions, "openNewTab" | "renameTabOf" | "closeTabOf" | "moveTabToWorkspace">;
  /** a PC's layout offer: Rename tab only where its tab row renames (lib/machineContext.tsx) */
  appLayout?: ((machineId: string) => LayoutOffer) | undefined;
  /** the sidebar's only list (the switch's Agents): no heading, never folded, its agents in state groups */
  alone?: boolean;
}

function rowTitle({ pane, agent }: AgentRow["entry"]): string {
  return pane.label?.trim() || agent?.title?.trim() || pane.title?.trim() || displayPaneTitle(pane);
}

function markNames(entry: AgentRow["entry"]): string[] {
  const mark = paneMark(entry);
  return mark && hasAgentMark(mark) && entry.canonicalAgent ? [entry.canonicalAgent, agentName(entry.canonicalAgent)] : [];
}

function workspaceTabs({ machine, entry }: AgentRow): TabInfo[] {
  return machine.snapshot?.tabs.filter((candidate) => candidate.workspace_id === entry.workspace.workspace_id) ?? [];
}

const EMPTY_TAB_LABELS: Readonly<Record<string, string>> = {};

export function agentRowTitle(row: AgentRow, oneLine: boolean, labels: Readonly<Record<string, string>> = EMPTY_TAB_LABELS): { own: string; title: string; replaced: boolean; drawn: string } {
  const { pane, workspace, tab } = row.entry;
  const own = rowTitle(row.entry);
  const label = pane.label?.trim() || null;
  const place = workspaceTabs(row).findIndex((candidate) => candidate.tab_id === tab?.tab_id) + 1 || tab?.number;
  const customTab = tab ? customTabLabel(tab, place) : null;
  const distinctCustomTab = customTab !== null && customTab !== workspace.label ? customTab : null;
  const singlePaneTab = (row.machine.snapshot?.panes.filter((candidate) => candidate.tab_id === pane.tab_id).length ?? 1) === 1;
  const hasOwnTitle = label !== null || hasAgentConversationTitle(pane, own, row.machine.id, row.entry.canonicalAgent);
  const learned = label === null ? learnedAgentTitle(pane, own, row.machine.id, labels, row.entry.canonicalAgent) : null;
  const fallback = (!hasOwnTitle && singlePaneTab ? distinctCustomTab : null) ?? learned ?? (!hasOwnTitle ? distinctCustomTab : null);
  const worktree = workspace.worktree?.is_linked_worktree === true;
  const replaced = label === null && fallback === null && titleOnlyNamesAgent(own, markNames(row.entry));
  const title = fallback ?? (replaced ? worktree ? compactWorktreeName(workspace.label) : workspace.label : own);
  if (!oneLine) return { own, title, replaced, drawn: title };
  // a tab herdr only numbers ("Tab 2") never stands in for what the agent is on: only one the user named does
  const named = label || customTab || title;
  return { own, title, replaced, drawn: worktree && named === workspace.label ? compactWorktreeName(named) : named };
}

function groupLabel(group: AgentGroup, t: (key: string) => string): string {
  switch (group) {
    case "blocked": return t("Needs you");
    case "working": return t("Working");
    case "done": return t("Done");
    case "idle": return t("Ready");
    case "unknown": return t("Status unknown");
  }
}

const DRAWER_QUERY = "(max-width: 768px)";
const FOLD_KEY = "ovis:agents-collapsed";

const RESTING_OPEN_KEY = "ovis:agents-resting-open";

const BACKGROUND_FOLD_KEY = "ovis:agents-background-collapsed";

const HELPERS_OPEN_KEY = "ovis:agents-helpers-open";

function foldControlAbove(item: Element): HTMLButtonElement | null {
  for (let above = item.previousElementSibling; above; above = above.previousElementSibling) {
    if (above.hasAttribute("hidden")) continue;
    if (!above.matches(".agent-helpers, .agent-named-group-label, .agent-group-label, .agent-background-label")) continue;
    const button = above.querySelector("button");
    if (button?.getAttribute("aria-expanded") !== "true") return button;
  }
  return null;
}

/** rows in their held places (AgentSidebar's hold), the list itself when that is their order already */
function inPlaces(list: readonly AgentRow[], places: ReadonlyMap<AgentRow, number>): readonly AgentRow[] {
  const sorted = [...list].sort((a, b) => (places.get(a) ?? Number.MAX_SAFE_INTEGER) - (places.get(b) ?? Number.MAX_SAFE_INTEGER));
  // the same order is the same list: the tree lines and folds are not drawn again for a hold alone
  return sorted.every((row, index) => row === list[index]) ? list : sorted;
}

const STATE_FOLDS_KEY = "ovis:agent-state-folds";
const FOLDED_AT_FIRST: readonly AgentGroup[] = ["idle"];

function keptStateFolds(): AgentGroup[] | null {
  try {
    const kept = window.localStorage.getItem(STATE_FOLDS_KEY);
    const stored: unknown = kept === null ? null : JSON.parse(kept);
    return Array.isArray(stored) ? AGENT_GROUPS.filter((group) => stored.includes(group)) : null;
  } catch {
    return null;
  }
}

function loadStateFolds(): AgentGroup[] {
  return keptStateFolds() ?? [...FOLDED_AT_FIRST];
}

function loadOpenHelpers(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(HELPERS_OPEN_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function initialBackgroundFold(): boolean {
  try {
    return window.localStorage.getItem(BACKGROUND_FOLD_KEY) !== "0";
  } catch {
    return true;
  }
}

function initialFold(): boolean {
  try {
    const stored = window.localStorage.getItem(FOLD_KEY);
    if (stored === "1" || stored === "0") return stored === "1";
  } catch {}
  return window.matchMedia?.(DRAWER_QUERY).matches === true;
}
/**
 * The Agents list head's sort menu: Settings → Agents order's choices (its shared order, or this device's By state
 * with Within a state), Name, and which way Name or Activity runs. Checked items say what is chosen now.
 */
export function agentSortItems(settings: Pick<Settings, "agentGroups" | "agentSort" | "agentOrder" | "agentGroupSort">, update: (patch: Partial<Settings>) => void, t: (key: string) => string): RowMenuItem[] {
  const byName = !settings.agentGroups && settings.agentSort.by === "name";
  const current = settings.agentGroups ? "state" : byName ? "name" : settings.agentOrder;
  const keepWay = settings.agentSort.reverse;
  const order = (agentOrder: Settings["agentOrder"]) => () => update({ agentOrder, agentGroups: false, agentSort: { by: "order", reverse: keepWay } });
  const items: RowMenuItem[] = [
    { id: "order-waiting", label: t("Waiting first"), icon: Hourglass, checked: current === "waiting", run: order("waiting") },
    { id: "order-workspace", label: t("Workspaces"), icon: Layers, checked: current === "workspace", run: order("workspace") },
    { id: "order-activity", label: t("Activity"), icon: Clock, checked: current === "activity", run: order("activity") },
    { id: "order-name", label: t("Name"), icon: ArrowDownAZ, checked: current === "name", run: () => update({ agentGroups: false, agentSort: { by: "name", reverse: keepWay } }) },
    { id: "order-state", label: t("By state"), icon: Rows3, checked: current === "state", run: () => update({ agentGroups: true }) },
  ];
  if (current === "state") {
    const within = (agentGroupSort: Settings["agentGroupSort"], label: string, icon: RowMenuItem["icon"], divider = false): RowMenuItem =>
      ({ id: `within-${agentGroupSort}`, label, hint: t("Within a state"), icon, divider, checked: settings.agentGroupSort === agentGroupSort, run: () => update({ agentGroupSort }) });
    items.push(within("wait", t("Longest wait"), Hourglass, true), within("recent", t("Recent"), Clock), within("name", t("Name"), ArrowDownAZ));
  }
  const way = (reverse: boolean) => () => update({ agentSort: { ...settings.agentSort, reverse } });
  if (current === "name") items.push(
    { id: "way-forward", label: t("A to Z"), icon: ArrowDownAZ, divider: true, checked: !keepWay, run: way(false) },
    { id: "way-reverse", label: t("Z to A"), icon: ArrowDownZA, checked: keepWay, run: way(true) },
  );
  if (current === "activity") items.push(
    { id: "way-forward", label: t("Newest first"), icon: ClockArrowDown, divider: true, checked: !keepWay, run: way(false) },
    { id: "way-reverse", label: t("Oldest first"), icon: ClockArrowUp, checked: keepWay, run: way(true) },
  );
  return items;
}

/** `workspaces`: Move to workspace… turned the menu into its second level, the workspaces the tab can go to */
interface PinMenu { key: string; anchor: HTMLElement; point?: { x: number; y: number } | undefined; previousFocus?: HTMLElement | null | undefined; workspaces?: boolean }

function describeAgent(row: AgentRow, compact: boolean, count: number, rowTokens: ReturnType<typeof currentAgentRowTokens>, t: ReturnType<typeof useT>, autoLabels: Readonly<Record<string, string>>) {
  const { machine, entry } = row;
  // herdr names a PC only beside another: the rows' line does the same
  const machineName = count > 1 && !(compact && machine.kind === "local") ? machine.name : null;
  const wholePlace = (parts: readonly (string | null)[]): string => [...new Set([count > 1 ? machine.name : null, ...parts])].filter((part): part is string => part !== null && part !== "").join(" · ");
  const { pane, workspace, tab, agent, agentLabel } = entry;
  const online = machineOnline(machine);
  const name = agent?.name?.trim() || null;
  const kindLabel = name !== null && agentLabel === name ? entry.canonicalAgent ?? agent?.title?.trim() ?? null : agentLabel;
  const tabs = workspaceTabs(row);
  const mark = paneMark(entry);
  const markAgent = mark && hasAgentMark(mark) ? mark : null;
  const { own: said, title, replaced, drawn } = agentRowTitle(row, compact, autoLabels);
  const ownTitle = replaced || title !== said ? said : null;
  const parts = { agentLabel: kindLabel !== null && titleOnlyNamesAgent(kindLabel, markNames(entry)) ? null : kindLabel, title, markAgent, machineName, workspaceLabel: workspace.label, tabName: agentTabName(tab, tabs, t) };
  const contextParts = agentContext(parts).filter((part) => part !== title && !(replaced && part === workspace.label));
  const context = contextParts.join(" · ");
  const kind = kindLabel?.trim() || null;
  const markKind = kind && kind !== title.trim() && !contextParts.includes(kind) ? kind : null;
  const tokens = online ? paneTokenValues(rowTokens, entry.canonicalAgent, pane.tokens ?? agent?.tokens) : [];
  if (compact) {
    const lead = drawn;
    const own = title !== lead && title !== workspace.label ? title : null;
    const leadParts = [...new Set([own, ...agentContext({ ...parts, title: lead, tabName: parts.tabName === lead ? null : parts.tabName, workspaceLabel: workspace.worktree?.is_linked_worktree ? compactWorktreeName(workspace.label) : workspace.label })])].filter((part): part is string => part !== null && part !== lead);
    return { online, title: lead, ownTitle, name, mark, context: leadParts.join(" · "), place: wholePlace(leadParts), markKind: kind && kind !== lead && !leadParts.includes(kind) ? kind : null, tokens };
  }
  return { online, title, ownTitle, name, mark, context, place: wholePlace(contextParts), markKind, tokens };
}

interface AgentItemProps {
  base: AgentRow;
  agent: AgentRow["entry"]["agent"];
  agentLabel: string | null;
  count: number;
  rowTokens: ReturnType<typeof currentAgentRowTokens>;
  autoLabels: Readonly<Record<string, string>>;
  offlineWord: string | null;
  startedBy: string | null;
  status: AgentStatus | undefined;
  group: AgentGroup | undefined;
  since: string | null;
  depth: number;
  more: boolean | undefined;
  through: boolean | undefined;
  selected: boolean;
  picked: boolean;
  hidden: boolean;
  filterContext: boolean;
  muted: boolean;
  locked: boolean;
  watching: boolean;
  actions: RefObject<{ pickRow(row: AgentRow, range: boolean): void; clearPicks(): void; onSelect: AgentSidebarProps["onSelect"] }>;
  menuOpen: boolean;
  setMenu: (menu: PinMenu | null) => void;
  sheet: boolean;
}

const AgentItem = memo(function AgentItem({ base, agent, agentLabel, count, rowTokens, autoLabels, offlineWord, startedBy, status, group, since, depth, more, through,
  selected, picked, hidden, filterContext, muted, locked, watching, actions, menuOpen, setMenu, sheet }: AgentItemProps) {
  const t = useT();
  const { oneLine, sidebarContext } = useSettingsSelector(
    (s) => ({ oneLine: s.sidebarRows === "one", sidebarContext: s.sidebarContext }),
    shallowEqual,
  );
  const pressPane = useContext(PanePressContext);
  const { machine } = base;
  const pane = useRosterPane(machine.id, base.entry.pane);
  const isCollie = useIsCollie(machine.snapshot, pane.pane_id);
  const entry = { ...base.entry, pane, agent, agentLabel };
  const row = { machine, entry };
  const { online, title, ownTitle, name, mark, context, place, markKind, tokens } = describeAgent(row, oneLine, count, rowTokens, t, autoLabels);
  const spoken = [title, markKind, ...(depth > 0 ? [] : [name, ...context.split(" · ")])];
  const missingContext = [entry.canonicalAgent, entry.workspace.label, machine.name].filter((part) => part && !spoken.includes(part)).join(" · ");
  const blocked = online && status === "blocked" ? blockedNote(pane, t) : null;
  const blockedShort = online && status === "blocked" ? blockedLabel(pane, t) : null;
  const progress = online && pane.agent_progress !== undefined && isAgentBusy(status) ? t("Progress {percent}%", { percent: pane.agent_progress }) : null;
  const tooltip = [...new Set([pane.pane_id, title, ownTitle, agent?.title?.trim(), place, count === 1 ? machine.name : null, startedBy, blocked, progress, ...tokens, markKind, name, agent?.display_agent, pane.cwd, offlineWord].filter(Boolean))].join("\n");
  const pinKey = sidebarPinKey(machine.id, pane.pane_id);
  const toggleMenu = (anchor: HTMLElement, point?: { x: number; y: number }, previousFocus?: HTMLElement | null): void =>
    setMenu(menuOpen ? null : { key: pinKey, anchor, point, previousFocus });
  const twoLineGrid = !oneLine && depth === 0;
  const stateSaid = group !== undefined && knownStatus(status) === group;
  const stateOwn = group !== undefined && !stateSaid;
  const hasTime = since !== null && !(oneLine && filterContext && selected);
  return <li
    className={cn(
      "agent-item group/agent relative items-center rounded-md transition-[background-color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none",
      hidden ? "hidden" : "flex",
      stateSaid ? "[--agent-tail:var(--space-2)] pr-[var(--space-2)]" : stateOwn ? "[--agent-tail:calc(var(--space-2)+var(--space-6))] pr-[var(--space-2)]" : "[--agent-tail:var(--space-6)] pr-[var(--space-6)]",
      hasTime ? "[--agent-time:var(--agent-since-w)]" : "[--agent-time:0px]",
      selected && "is-selected",
      picked && "is-picked",
      !online && "is-offline opacity-50",
      filterContext && "is-filter-context",
      picked
        ? "[--row-fill:var(--accent-tint)] bg-accent-tint forced-colors:[outline:var(--hairline)_solid_Highlight] forced-colors:outline-offset-[calc(var(--hairline)*-1)]"
        : selected
          ? "[--row-fill:var(--side-selected)] bg-[var(--side-selected)]"
          : online
            ? "[--row-fill:var(--bg-panel)] hover:[--row-fill:var(--side-hover)] hover:bg-[var(--side-hover)]"
            : "[--row-fill:var(--bg-panel)]",
    )}
    data-machine={machine.id}
    data-pane={pane.pane_id}
    data-pin-key={pinKey}
    data-depth={depth > 0 ? depth : undefined}
    data-more={more ? "" : undefined}
    data-through={through ? "" : undefined}
    hidden={hidden || undefined}
    data-state-said={stateSaid ? "" : undefined}
    data-state-own={stateOwn ? "" : undefined}
    onMouseDownCapture={(event) => { if (event.button === 2 || (event.button === 0 && (event.ctrlKey || event.metaKey || event.shiftKey))) event.preventDefault(); }}
    onContextMenu={(event) => onRowContextMenu(event, toggleMenu)}>
    <button
      type="button"
      className={cn(
        "agent-select agent-row flex-auto items-center min-w-0 p-0 border-0 rounded-md bg-transparent text-text text-left cursor-pointer focus-visible:outline-offset-[var(--ring-offset)] focus-visible:scroll-my-[calc(var(--ring-offset)+var(--space-1))] disabled:cursor-default [@media(hover:none)_and_(pointer:coarse)]:enabled:active:opacity-100",
        twoLineGrid ? "grid content-center gap-y-[var(--space-1)] min-h-[var(--side-row-2)]" : "flex min-h-[var(--side-row)]",
        depth === 1 && "ps-[var(--space-6)]",
        depth === 2 && "ps-[calc(2*var(--space-6))]",
      )}
      disabled={!online}
      aria-current={selected ? "true" : undefined}
      title={tooltip}
      onClick={(event) => {
        // a touch carries no modifier: a tap opens the row as before
        const toggle = isMacPlatform() ? event.metaKey : event.ctrlKey;
        if (!watching && (toggle || event.shiftKey)) { actions.current.pickRow(row, event.shiftKey); return; }
        actions.current.clearPicks();
        actions.current.onSelect(machine.id, pane.pane_id);
      }}
      // the keyboard's pick, as the pointer's: Cmd/Ctrl+Enter toggles the focused row, Shift+Enter picks up to it
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.altKey || event.nativeEvent.isComposing || watching) return;
        if (!(event.shiftKey || (isMacPlatform() ? event.metaKey : event.ctrlKey))) return;
        event.preventDefault();
        actions.current.pickRow(row, event.shiftKey);
      }}
      onPointerEnter={() => { if (online && !selected && pane.agent != null) scheduleHoverPrefetch(`agent-sidebar:${machine.id}:${pane.pane_id}`, () => warmPaneSwitch(pressPane, machine.id, pane.pane_id)); }}
      onPointerLeave={() => cancelHoverPrefetch()}
      onFocus={() => { if (online && !selected && pane.agent != null) scheduleHoverPrefetch(`agent-sidebar:${machine.id}:${pane.pane_id}`, () => warmPaneSwitch(pressPane, machine.id, pane.pane_id)); }}
      onBlur={() => cancelHoverPrefetch()}
      onPointerDown={(event) => { if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && online && !selected && pane.agent != null) immediatePanePrefetch(pressPane, machine.id, pane.pane_id); }}
      draggable={online}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(PANE_DRAG_TYPE, paneDragData({ machineId: machine.id, paneId: pane.pane_id }));
      }}>
      {missingContext && <span className="visually-hidden">{missingContext} · </span>}
      {picked && <span className="visually-hidden">{t("In selection")} · </span>}
      <AgentRowBody mark={mark} markKind={markKind} title={title} face={isCollie ? <CollieFace /> : null} name={name} context={context} tokens={tokens} backgroundTasks={online ? pane.background_tasks : 0} plan={online ? pane.plan : undefined} paneContext={online && sidebarContext ? pane.context : undefined} status={status} note={filterContext && selected ? t("Selected") : null} muted={muted} locked={locked} blockedNote={blocked} blockedLabel={blockedShort} progress={online ? pane.agent_progress : undefined} helper={depth > 0} since={since} oneLine={oneLine} twoLineGrid={twoLineGrid} online={online} selected={selected} picked={picked} filterContext={filterContext} stateSaid={stateSaid} stateOwn={stateOwn} />
    </button>
    <div className={cn(
      "agent-actions flex items-center flex-none",
      menuOpen
        ? "w-auto overflow-visible opacity-100 visible"
        : cn(
            "w-0 overflow-hidden opacity-0 invisible group-focus-within/agent:w-auto group-focus-within/agent:overflow-visible group-focus-within/agent:opacity-100 group-focus-within/agent:visible group-hover/agent:w-auto group-hover/agent:overflow-visible group-hover/agent:opacity-100 group-hover/agent:visible [@media(pointer:coarse)]:w-auto [@media(pointer:coarse)]:overflow-visible [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:visible",
            selected && "[@media(max-width:768px)]:w-auto [@media(max-width:768px)]:overflow-visible [@media(max-width:768px)]:opacity-100 [@media(max-width:768px)]:visible",
          ),
    )}>
      <button type="button" className="sidebar-row-action row-menu-toggle" aria-label={t("More for {title}", { title })} aria-haspopup={sheet ? "dialog" : "menu"} aria-expanded={menuOpen} onClick={(event) => toggleMenu(event.currentTarget)}>
        <Ellipsis aria-hidden="true" />
      </button>
    </div>
  </li>;
});

export const AgentSidebar = memo(function AgentSidebar({ machines: rawStructure, selectedMachineId, selectedPaneId, stateWord, watching = false, foldRequest = null, listId: givenListId, onSelect, tabActions, appLayout, alone = false }: AgentSidebarProps) {
  const t = useT();
  const structure = useOptimisticMachines(rawStructure);
  const [now, setNow] = useState(() => Date.now());
  const ownListId = useId();
  const listId = givenListId ?? ownListId;
  const [collapsed, setCollapsed] = useState(initialFold);
  const [backgroundCollapsed, setBackgroundCollapsed] = useState(initialBackgroundFold);
  const { update: updateSettings } = useSettingsStore();
  const settings = useSettingsSelector(
    (s) => ({
      agentGroups: s.agentGroups,
      agentGroupSort: s.agentGroupSort,
      agentSort: s.agentSort,
      agentOrder: s.agentOrder,
      agentNamedGroups: s.agentNamedGroups,
      agentGroupNames: s.agentGroupNames,
      agentGroupOf: s.agentGroupOf,
      autoTabNames: s.autoTabNames,
      sidebarRows: s.sidebarRows,
      foldHelpers: s.foldHelpers,
    }),
    shallowEqual,
  );
  const pageVisible = usePageVisible();
  // pins, locks, mutes and named groups, shared with the host tree's agent rows (agentOwnMenu.ts)
  const ownMenu = useAgentOwnMenu(structure, watching);
  const structuralRows = useMemo(() => new Map(ownMenu.allRows.map((row) => [sidebarPinKey(row.machine.id, row.entry.pane.pane_id), row])), [ownMenu.allRows]);
  const machines = useOptimisticMachines(useRosterMachines(structure, structuralRows.size > 0));
  const { pinned, muted, locked, togglePin } = ownMenu;
  // which `$name` tokens herdr's own sidebar draws, from this server's herdr config (apps/host/herdr-host/herdr-sidebar.ts)
  const rowTokens = useSyncExternalStore(subscribeAgentRowTokens, currentAgentRowTokens, currentAgentRowTokens);
  const firstLines = useSyncExternalStore(subscribeTabLabels, shownTabLabels, shownTabLabels);
  const autoLabels = settings.autoTabNames ? firstLines : EMPTY_TAB_LABELS;
  const activity = useSidebarActivity();
  // Settings → Agents order: herdr's order, or Activity across PCs using the hub's change times;
  // the pinned rows stand first, in the order they were pinned (lib/agentRoster.ts)
  // Settings → Agents order's By state, or the list alone (the switch's Agents)
  const stateGroups = settings.agentGroups || alone;
  // the header's Name (AgentSort): the rows by the title each draws, in place of Agents order's own
  const byName = settings.agentSort.by === "name" && !stateGroups;
  const byActivity = settings.agentOrder === "activity" && !stateGroups && !byName;
  const waitingFirst = settings.agentOrder === "waiting" && !byName;
  const reverse = settings.agentSort.reverse;
  const oneLineTitles = settings.sidebarRows === "one";
  const roster = useMemo(() => {
    const ordered = agentRoster(machines, { byActivity, reverse: byActivity && reverse, seqs: activity.seqs, changedAt: activity.changedAt, pinned });
    return byName ? { pinned: ordered.pinned, rest: nameOrder(ordered.rest, (row) => agentRowTitle(row, oneLineTitles, autoLabels).drawn, reverse) } : ordered;
  }, [machines, byActivity, byName, reverse, oneLineTitles, autoLabels, activity, pinned]);
  const allRows = useMemo(() => [...roster.pinned, ...roster.rest], [roster]);
  const allRowsByKey = useMemo(() => new Map(allRows.map((row) => [sidebarPinKey(row.machine.id, row.entry.pane.pane_id), row])), [allRows]);
  const { filter } = useSidebarFilter();
  const split = useMemo(() => {
    if (!filter.active) return roster;
    const kept = ({ machine, entry }: AgentRow): boolean => machineFilter(filter, machine.id)?.panes.has(entry.pane.pane_id) === true;
    return { pinned: roster.pinned.filter(kept), rest: roster.rest.filter(kept) };
  }, [roster, filter]);
  const rows = useMemo(() => [...split.pinned, ...split.rest], [split]);
  const parts = useMemo(() => splitBackgroundRows(split.rest, ({ machine, entry }) => machineOnline(machine) ? activity.status(machine.id, entry.pane) : undefined, allRows), [split, activity, allRows]);
  const rowStatus = useCallback(({ machine, entry }: AgentRow) => machineOnline(machine) ? activity.status(machine.id, entry.pane) : undefined, [activity]);
  const byState = useCallback((list: readonly AgentRow[]) => groupAgentRows(list, {
    sort: settings.agentGroupSort,
    status: rowStatus,
    name: (row) => agentRowTitle(row, settings.sidebarRows === "one", autoLabels).drawn,
    seqs: activity.seqs,
  }), [settings.agentGroupSort, settings.sidebarRows, autoLabels, rowStatus, activity]);
  const groupNames = settings.agentNamedGroups ? settings.agentGroupNames : [];
  const named = useMemo(() => {
    if (groupNames.length === 0) return null;
    const split = splitNamedGroups(parts.people, settings.agentGroupOf, groupNames, allRows)
      .map(({ name, rows: groupRows }) => ({ name, rows: stateGroups ? byState(groupRows).flatMap((group) => group.rows) : groupRows }));
    // the list alone (the switch's Agents) with no agent in a named group: its state groups stand, rather than one list with
    // no heading at all; By state keeps that one list as before
    return alone && split.every((group) => group.name === null) ? null : split;
  }, [groupNames, settings.agentGroupOf, stateGroups, alone, parts, allRows, byState]);
  const groups = useMemo(() => !stateGroups || named !== null ? null : byState(parts.people), [stateGroups, named, parts, byState]);
  const compact = settings.sidebarRows === "one";
  const restingFold = compact && waitingFirst;
  const [restingOpen, setRestingOpen] = useState(() => { try { return window.localStorage.getItem(RESTING_OPEN_KEY) === "1"; } catch { return false; } });
  const toggleResting = (): void => {
    setRestingOpen(!restingOpen);
    try { window.localStorage.setItem(RESTING_OPEN_KEY, restingOpen ? "0" : "1"); } catch {}
  };
  const waits = useCallback((row: AgentRow) => rowStatus(row) === "blocked", [rowStatus]);
  const people = useMemo(() => {
    if (!waitingFirst || groups !== null || named !== null) return parts.people;
    const families = agentFamilies(parts.people);
    return [...families.filter((family) => family.some(waits)), ...families.filter((family) => !family.some(waits))].flat();
  }, [waitingFirst, groups, named, parts, waits]);
  const stamps = useAgentStateStamps();
  useEffect(() => { setNow(Date.now()); }, [stamps]);
  const [pointerIn, setPointerIn] = useState(false);
  const [focusIn, setFocusIn] = useState(false);
  const [touchHeld, setTouchHeld] = useState(false);
  const touchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdAfterTouch = (): void => {
    if (touchTimer.current !== null) clearTimeout(touchTimer.current);
    setTouchHeld(true);
    touchTimer.current = setTimeout(() => { touchTimer.current = null; setTouchHeld(false); }, 1000);
  };
  useEffect(() => () => { if (touchTimer.current !== null) clearTimeout(touchTimer.current); }, []);
  const [stateFolds, setStateFolds] = useState(loadStateFolds);
  const toggleStateFold = (group: AgentGroup): void => {
    const others = (keptStateFolds() ?? stateFolds).filter((held) => held !== group);
    const next = stateFolds.includes(group) ? others : AGENT_GROUPS.filter((held) => held === group || others.includes(held));
    setStateFolds(next);
    try { window.localStorage.setItem(STATE_FOLDS_KEY, JSON.stringify(next)); } catch {}
  };
  const [groupFolds, setGroupFolds] = useState(loadFoldedAgentGroups);
  const [filterFold, setFilterFold] = useState<boolean | null>(null);
  const [backgroundFilterFold, setBackgroundFilterFold] = useState<boolean | null>(null);
  // and the one-line list's resting fold: a resting agent the filter matched is seen, not only kept (a filter
  // that hid its own matches would say "no match" with the match a fold away)
  const [restingFilterOpen, setRestingFilterOpen] = useState<boolean | null>(null);
  useEffect(() => {
    if (filter.active) return;
    setFilterFold(null);
    setBackgroundFilterFold(null);
    setRestingFilterOpen(null);
  }, [filter.active]);
  const folded = alone ? false : filter.active ? filterFold ?? (collapsed && rows.length === 0) : collapsed;
  const backgroundFolded = filter.active ? backgroundFilterFold ?? false : backgroundCollapsed;
  const restingShown = filter.active ? restingFilterOpen ?? true : restingOpen;
  // a sort chosen from the list's head lets go of the hold: its pointer and focus are in the list as it is chosen
  const readerKey = [filter.query, restingShown, selectedMachineId, selectedPaneId, settings.agentOrder, settings.agentGroups, settings.agentGroupSort, settings.agentSort.by, settings.agentSort.reverse, ...pinned].join("\n");
  const held = useRef<{ readerKey: string; order: readonly string[]; groups: ReadonlyMap<string, AgentGroup>; states: ReadonlyMap<string, AgentGroup>; active: ReadonlySet<string> } | null>(null);
  // the pointer or a finger on the list holds every row where it stands; the keyboard's focus holds the flat list only,
  // as a focused row that moves to a folded state group hands its focus to that group's heading
  const holding = (pointerIn || touchHeld || (focusIn && groups === null && named === null)) && held.current?.readerKey === readerKey;
  const rowKey = (row: AgentRow) => sidebarPinKey(row.machine.id, row.entry.pane.pane_id);
  // Keep unanswered status reports and unread finishes visible outside the compact Ready fold.
  const aboveReady = (row: AgentRow) => knownStatus(rowStatus(row)) !== "idle";
  useEffect(() => {
    if (holding) return;
    // what stands above the resting line is held by family: a helper leaving or ending keeps its agent in place
    const drawn = named?.flatMap((group) => group.rows) ?? groups?.flatMap((group) => group.rows) ?? people;
    const drawnGroups = new Map(groups?.flatMap(({ group, rows: groupRows }) => groupRows.map((row) => [rowKey(row), group] as const)));
    held.current = { readerKey, order: drawn.map(rowKey), groups: drawnGroups, states: new Map(drawn.map((row) => [rowKey(row), agentGroup(rowStatus(row))])), active: new Set(agentFamilies(people).filter((family) => family.some(aboveReady)).flat().map(rowKey)) };
  }, [holding, named, groups, people, readerKey, rowStatus]);
  const heldOrder = holding ? held.current?.order : undefined;
  // a held row's place in the order drawn when the hold began; a row that came during the hold takes the place of its
  // nearest held ancestor, so a new helper stands with its agent
  const heldPlaces = useMemo(() => {
    if (heldOrder === undefined) return null;
    const byKey = new Map(parts.people.map((row) => [rowKey(row), row]));
    const at = (row: AgentRow): number => {
      const passed = new Set<AgentRow>();
      for (let up: AgentRow | undefined = row; up && !passed.has(up); up = up.entry.pane.parent_pane_id === undefined ? undefined : byKey.get(sidebarPinKey(up.machine.id, up.entry.pane.parent_pane_id))) {
        const index = heldOrder.indexOf(rowKey(up));
        if (index >= 0) return index;
        passed.add(up);
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const places = new Map(parts.people.map((row) => [row, at(row)]));
    // a row that came above held ones (an agent back from Background over its waiting helper) stands just before the
    // first of them, so its helpers stay nested under it
    const under = (row: AgentRow, top: AgentRow): boolean => {
      const passed = new Set<AgentRow>();
      for (let up = row.entry.pane.parent_pane_id === undefined ? undefined : byKey.get(sidebarPinKey(row.machine.id, row.entry.pane.parent_pane_id)); up && !passed.has(up); up = up.entry.pane.parent_pane_id === undefined ? undefined : byKey.get(sidebarPinKey(up.machine.id, up.entry.pane.parent_pane_id))) {
        if (up === top) return true;
        passed.add(up);
      }
      return false;
    };
    for (const row of parts.people) {
      if (places.get(row) !== Number.MAX_SAFE_INTEGER) continue;
      const first = Math.min(...parts.people.filter((other) => under(other, row)).map((other) => places.get(other)!));
      if (first < Number.MAX_SAFE_INTEGER) places.set(row, first - 0.5);
    }
    return places;
  }, [parts, heldOrder]);
  // the order drawn, which the tree lines below are read from too
  const shownPeople = useMemo(() => heldPlaces === null ? people : inPlaces(people, heldPlaces), [people, heldPlaces]);
  const shownNamed = useMemo(() => heldPlaces === null || named === null ? named : named.map((group) => ({ ...group, rows: inPlaces(group.rows, heldPlaces) })), [named, heldPlaces]);
  // a state group's rows stay under the heading they stood under when the hold began, the row's own mark saying its new state
  const shownGroups = useMemo(() => {
    if (heldPlaces === null || groups === null || heldOrder === undefined) return groups;
    const heldGroups = held.current?.groups;
    const placed = groups.flatMap(({ group, rows: groupRows }) => groupRows.map((row) => {
      const place = heldPlaces.get(row) ?? Number.MAX_SAFE_INTEGER;
      const key = heldOrder[place];
      return { row, place, group: (key === undefined ? undefined : heldGroups?.get(key)) ?? group };
    }));
    placed.sort((a, b) => AGENT_GROUPS.indexOf(a.group) - AGENT_GROUPS.indexOf(b.group) || a.place - b.place);
    const shown: { group: AgentGroup; rows: AgentRow[] }[] = [];
    for (const { row, group } of placed) {
      const last = shown.at(-1);
      if (last?.group === group) last.rows.push(row);
      else shown.push({ group, rows: [row] });
    }
    // the same layout is the same list: the tree lines and folds below are not drawn again for a hold alone
    return shown.length === groups.length && shown.every((part, index) => part.group === groups[index]!.group && part.rows.every((row, at) => row === groups[index]!.rows[at])) ? groups : shown;
  }, [groups, heldPlaces, heldOrder]);
  useEffect(() => {
    if (foldRequest === null || foldRequest.folded === folded) return;
    if (filter.active) { setFilterFold(foldRequest.folded); return; }
    setCollapsed(foldRequest.folded);
    try { window.localStorage.setItem(FOLD_KEY, foldRequest.folded ? "1" : "0"); } catch {}
  }, [foldRequest?.seq]);
  // the PCs this device hides are not in `machines`: their pins are kept, not taken for gone panes
  const hidden = useHiddenMachines();
  const sectionRef = useRef<HTMLElement>(null);
  const heldFocus = useRef<Element | null>(null);
  const forgetFocus = (left: Element): void => { queueMicrotask(() => { if (heldFocus.current === left) heldFocus.current = null; }); };
  const listRef = useRef<HTMLDivElement>(null);
  useEdgeFades(listRef);
  const refocusPin = useRef<{ key: string; control: string } | null>(null);
  useLayoutEffect(() => {
    const target = refocusPin.current;
    if (target === null) return;
    refocusPin.current = null;
    const control = sectionRef.current?.querySelector<HTMLButtonElement>(`.agent-item[data-pin-key="${CSS.escape(target.key)}"] .${target.control}`);
    const item = control?.closest("li");
    (item?.hidden ? foldControlAbove(item) : control)?.focus({ preventScroll: true });
  }, [pinned]);
  const [menu, setMenu] = useState<PinMenu | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const menuRow = menu === null ? undefined : rows.find(({ machine, entry }) => !machineSessionEnded(machine) && sidebarPinKey(machine.id, entry.pane.pane_id) === menu.key);
  useEffect(() => {
    if (menu && (menuRow === undefined || !menu.anchor.isConnected)) setMenu(null);
  }, [menu, menuRow]);
  const sheet = useMediaQuery(SHEET_QUERY);
  // Cmd/Ctrl-click and Shift-click pick rows to close together (#5545), as Finder and the Codex app's thread list pick:
  // a plain click opens the row and drops the pick, Escape drops it, and a right-click on a picked row closes them. A row is picked only where its pane can
  // close from here: not on a watching device or a PC this one only views, not offline, not a locked agent
  const [picks, setPicks] = useState<ReadonlySet<string>>(() => new Set());
  const pickAnchor = useRef<string | null>(null);
  // the agents the question names, as they were when it was asked: the list loses each one as herdr closes it
  const [closingPicks, setClosingPicks] = useState<readonly AgentRow[] | null>(null);
  const pickable = (row: AgentRow): boolean => !watching && machineOnline(row.machine) && row.machine.view_only !== true && !locked.has(rowKey(row));
  const pickedRows = rows.filter((row) => picks.has(rowKey(row)) && pickable(row));
  const clearPicks = (): void => {
    pickAnchor.current = null;
    if (picks.size > 0) setPicks(new Set());
  };
  const pickRow = (row: AgentRow, range: boolean): void => {
    const key = rowKey(row);
    const anchor = pickAnchor.current;
    if (range && anchor !== null && anchor !== key) {
      // the rows drawn between the two, in the order drawn; a folded row is passed over, and a pinned one too unless it
      // is the row clicked: a pin keeps an agent out of a sweep, not out of a pick of its own
      const drawn = [...sectionRef.current?.querySelectorAll<HTMLElement>(".agent-item:not([hidden])") ?? []].map((item) => item.dataset.pinKey ?? "");
      const from = drawn.indexOf(anchor);
      const to = drawn.indexOf(key);
      if (from >= 0 && to >= 0) {
        const between = new Set(drawn.slice(Math.min(from, to), Math.max(from, to) + 1));
        const added = rows.filter((candidate) => between.has(rowKey(candidate)) && pickable(candidate) && (rowKey(candidate) === key || !pinned.includes(rowKey(candidate))));
        setPicks(new Set([...picks, ...added.map(rowKey)]));
        return;
      }
    }
    if (!pickable(row)) return;
    pickAnchor.current = key;
    const next = new Set(picks);
    if (next.has(key)) next.delete(key); else next.add(key);
    setPicks(next);
  };
  const rowActions = useRef({ pickRow, clearPicks, onSelect });
  useLayoutEffect(() => { rowActions.current = { pickRow, clearPicks, onSelect }; });
  const closePicked = async (): Promise<void> => {
    const targets = closingPicks ?? [];
    // Tombstone each picked pane immediately and close them all in parallel (1 RTT instead of N sequential awaits).
    const handles = targets.map((row) => optimisticRoster.tombstonePanes(row.machine.id, [row.entry.pane.pane_id]));
    const results = await Promise.allSettled(targets.map((row) => closePane(row.entry.pane.pane_id, row.machine.id)));
    const failed: AgentRow[] = [];
    for (let index = 0; index < targets.length; index++) {
      if (results[index]?.status === "fulfilled") {
        handles[index]!.commit();
      } else {
        handles[index]!.rollback();
        failed.push(targets[index]!);
      }
    }
    setPicks(new Set(failed.map(rowKey)));
    // a second try asks again for those alone
    if (failed.length > 0) setClosingPicks(failed);
    if (failed.length > 0) throw new Error(t("Some agents were not closed. Try again."));
    pickAnchor.current = null;
    setClosingPicks(null);
    window.requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLElement>(".agent-select:enabled, .agent-section-toggle")?.focus({ preventScroll: true }));
  };
  const pickCount = pickedRows.length;
  // what a single Close pane asks about apart, said in the one question: the agents still at work or waiting for you,
  // and the workspaces whose last pane is among them
  const pickedCloseBody = (list: readonly AgentRow[]): string => {
    const busyCount = list.filter(row => hasOngoingWork(rowStatus(row))).length;
    const keys = new Set(list.map(rowKey));
    const emptied = new Set(list.filter(({ machine, entry }) => (machine.snapshot?.panes ?? [])
      .filter((pane) => pane.workspace_id === entry.workspace.workspace_id)
      .every((pane) => keys.has(sidebarPinKey(machine.id, pane.pane_id)))).map(({ machine, entry }) => `${machine.id}:${entry.workspace.workspace_id}`)).size;
    return [
      t("Their panes close and the terminals in them end."),
      busyCount === 0 ? null : t(busyCount === 1 ? "{n} of them is working or waiting for you." : "{n} of them are working or waiting for you.", { n: busyCount }),
      emptied === 0 ? null : t(emptied === 1 ? "{n} workspace closes with them, as its last pane goes." : "{n} workspaces close with them, as their last panes go.", { n: emptied }),
    ].filter((part): part is string => part !== null).join(" ");
  };
  // a pick folded out of sight is not closed by a key: folding the list drops it
  useEffect(() => { if (folded) clearPicks(); }, [folded]);
  const askToClosePicks = useRef<() => boolean>(() => false);
  askToClosePicks.current = () => {
    if (pickCount === 0) return false;
    setClosingPicks(pickedRows);
    return true;
  };
  useEffect(() => pickCount === 0 ? undefined : registerPickedClose(() => askToClosePicks.current()), [pickCount > 0]);
  // Previous/Next agent steps through the rows in sight as drawn: a folded row is passed over, and an offline one
  // (its row opens nothing) too; a folded section returns null so the fallback takes over, while an open section with
  // every group folded returns `{ visible: [], all }` so folded agents stay hidden
  useEffect(() => {
    const unpublish = publishAgentRows(() => {
      const list = listRef.current;
      if (!list || list.hidden) return null;
      const all: AgentTarget[] = [];
      const visible: AgentTarget[] = [];
      for (const item of list.querySelectorAll<HTMLElement>(".agent-item")) {
        if (item.dataset.machine === undefined || item.dataset.pane === undefined) continue;
        if (item.querySelector(".agent-select:not([disabled])") === null) continue;
        const target = { machineId: item.dataset.machine, paneId: item.dataset.pane };
        all.push(target);
        if (item.closest("[hidden]") === null) visible.push(target);
      }
      return { visible, all };
    });
    return () => { unpublish(); clearAgentStep(); };
  }, []);
  useEffect(() => { clearAgentStep(); }, [settings.agentOrder, settings.agentGroups, settings.agentGroupSort, settings.agentNamedGroups, settings.agentGroupNames, settings.agentGroupOf, settings.agentSort.by, settings.agentSort.reverse, filter.query, alone, folded, pinned]);
  useEffect(() => {
    if (pickCount === 0) return;
    // Escape drops the pick from the list or from no focus at all (Safari does not focus a clicked button), never from a
    // terminal or a field elsewhere, which keep their own Escape
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || modalOpenBesides(null)) return;
      const active = document.activeElement;
      if (active !== null && active !== document.body && !sectionRef.current?.contains(active)) return;
      event.preventDefault();
      pickAnchor.current = null;
      setPicks(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pickCount > 0]);

  const describe = (row: AgentRow) => describeAgent(row, compact, machines.length, rowTokens, t, autoLabels);

  const depths = (list: readonly AgentRow[]): Map<AgentRow, number> => {
    const depth = new Map<AgentRow, number>();
    const byKey = new Map<string, AgentRow>();
    for (const row of list) {
      const parent = row.entry.pane.parent_pane_id;
      const above = parent === undefined ? undefined : byKey.get(sidebarPinKey(row.machine.id, parent));
      depth.set(row, above === undefined ? 0 : (depth.get(above) ?? 0) + 1);
      byKey.set(sidebarPinKey(row.machine.id, row.entry.pane.pane_id), row);
    }
    return depth;
  };
  const treeLines = (list: readonly AgentRow[], listDepths: ReadonlyMap<AgentRow, number>): Map<AgentRow, { more: boolean; through: boolean }> => {
    const level = list.map((row) => Math.min(2, listDepths.get(row) ?? 0));
    const more = level.map((depth, index) => {
      if (depth === 0) return false;
      for (let next = index + 1; next < level.length; next++) {
        if (level[next]! < depth) return false;
        if (level[next] === depth) return true;
      }
      return false;
    });
    const lines = new Map<AgentRow, { more: boolean; through: boolean }>();
    let parentMore = false;
    list.forEach((row, index) => {
      if (level[index] === 1) parentMore = more[index]!;
      lines.set(row, { more: more[index]!, through: level[index] === 2 && parentMore });
    });
    return lines;
  };
  const foldHelpers = settings.foldHelpers && !filter.active;
  const [openHelpers, setOpenHelpers] = useState(loadOpenHelpers);
  // Structural tree layout (independent of selectedPaneId/selectedMachineId so clicking an agent does not recompute geometry for all agents).
  const structuralTree = useMemo(() => {
    const restDepths = new Map<AgentRow, number>();
    const baseRestLines = new Map<AgentRow, { more: boolean; through: boolean }>();
    const helpersOf = new Map<AgentRow, AgentRow[]>();
    const baseFoldedHelpers = new Set<AgentRow>();
    const lists = [...shownNamed ? shownNamed.map((group) => group.rows) : shownGroups ? shownGroups.map((group) => group.rows) : [shownPeople], parts.background];
    const listDepthsByList = new Map<readonly AgentRow[], Map<AgentRow, number>>();
    for (const list of lists) {
      const listDepths = depths(list);
      listDepthsByList.set(list, listDepths);
      for (const [row, depth] of listDepths) restDepths.set(row, depth);
      if (foldHelpers) {
        let agent: AgentRow | undefined;
        for (const row of list) {
          if ((listDepths.get(row) ?? 0) === 0) { agent = row; continue; }
          if (agent === undefined) continue;
          helpersOf.set(agent, [...helpersOf.get(agent) ?? [], row]);
          const open = openHelpers.includes(sidebarPinKey(agent.machine.id, agent.entry.pane.pane_id));
          if (!open && agentGroup(rowStatus(row)) !== "blocked") baseFoldedHelpers.add(row);
        }
      }
      const shown = list.filter((row) => !baseFoldedHelpers.has(row));
      for (const [row, line] of treeLines(shown, listDepths)) baseRestLines.set(row, line);
    }
    return { restDepths, baseRestLines, helpersOf, baseFoldedHelpers, lists, listDepthsByList };
  }, [parts, shownPeople, shownGroups, shownNamed, foldHelpers, openHelpers, rowStatus]);
  const { restDepths, helpersOf } = structuralTree;
  // Fast-path selection overlay: O(1) identity return whenever the selected row is not a folded helper.
  const { foldedHelpers, restLines } = useMemo(() => {
    const selectedRow = selectedPaneId === null ? undefined : allRowsByKey.get(sidebarPinKey(selectedMachineId, selectedPaneId));
    if (selectedRow === undefined || !structuralTree.baseFoldedHelpers.has(selectedRow)) {
      return { foldedHelpers: structuralTree.baseFoldedHelpers, restLines: structuralTree.baseRestLines };
    }
    const nextFolded = new Set(structuralTree.baseFoldedHelpers);
    nextFolded.delete(selectedRow);
    const nextLines = new Map(structuralTree.baseRestLines);
    for (const list of structuralTree.lists) {
      if (!list.includes(selectedRow)) continue;
      const listDepths = structuralTree.listDepthsByList.get(list)!;
      const shown = list.filter((row) => !nextFolded.has(row));
      for (const [row, line] of treeLines(shown, listDepths)) nextLines.set(row, line);
      break;
    }
    return { foldedHelpers: nextFolded, restLines: nextLines };
  }, [structuralTree, allRowsByKey, selectedMachineId, selectedPaneId]);
  // one line, Waiting first: the families above the resting line and the rows under it. A helper stays with the agent
  // that started it (a family is above the line while any of it is). A row under the line that starts to wait, work or
  // finish while the list is held keeps its place and shows through the closed fold, as the selected row does: the line
  // counts the rows under it that are still ready, and goes when none is left
  const underLine = !restingFold || named !== null || groups !== null ? null : (() => {
    const inActive = (row: AgentRow) => holding ? held.current?.active.has(rowKey(row)) === true : aboveReady(row);
    const above = new Set(agentFamilies(shownPeople).filter((family) => family.some(inActive)).flat());
    const resting = shownPeople.filter((row) => !above.has(row));
    return { active: shownPeople.filter((row) => above.has(row)), resting, count: resting.filter((row) => !aboveReady(row)).length };
  })();
  const restingLine = underLine !== null && underLine.count > 0;
  useLayoutEffect(() => {
    const active = document.activeElement;
    const inList = Boolean(active && sectionRef.current?.contains(active));
    const held = heldFocus.current;
    if (!inList) heldFocus.current = null;
    const focused = inList ? active : !active || active === document.body ? held : null;
    const item = focused?.closest("li") ?? null;
    if (item?.hidden) foldControlAbove(item)?.focus({ preventScroll: true });
    // the resting line went with the focus on it, and nothing blurs for a control that is gone, so the list would stay
    // held: the focus goes to the row that took the line's place, else to the section's head, and leaving ends the hold
    else if (item && !item.isConnected && item.matches(".agent-resting-label")) {
      const next = underLine?.resting[0];
      const row = next && [...sectionRef.current?.querySelectorAll(".agent-item") ?? []].find((li) => li.getAttribute("data-pin-key") === rowKey(next));
      (row?.querySelector<HTMLElement>(".agent-select") ?? sectionRef.current?.querySelector<HTMLElement>(".agent-section-toggle"))?.focus({ preventScroll: true });
    }
  }, [foldedHelpers, shownGroups, stateFolds, restingLine]);
  const toggleHelpers = (key: string): void => {
    const stored = loadOpenHelpers();
    const live = new Set(machines.flatMap((machine) => machine.snapshot?.panes.map((pane) => sidebarPinKey(machine.id, pane.pane_id)) ?? []));
    const kept = pruneSidebarPins(stored.filter((held) => held !== key), live, machines, hidden);
    const next = openHelpers.includes(key) ? kept : [...kept, key];
    setOpenHelpers(next);
    try { window.localStorage.setItem(HELPERS_OPEN_KEY, JSON.stringify(next)); } catch {}
  };
  const helpersLine = (agentRow: AgentRow, helpers: readonly AgentRow[], hidden: boolean) => {
    const key = sidebarPinKey(agentRow.machine.id, agentRow.entry.pane.pane_id);
    const open = openHelpers.includes(key);
    const states = helpers.map((row) => agentGroup(rowStatus(row)));
    const blockedCount = states.filter((state) => state === "blocked").length;
    const workingCount = states.filter((state) => state === "working").length;
    const more = helpers.some((row) => !foldedHelpers.has(row));
    const helpersOfTitle = t("Helpers of {title}", { title: describe(agentRow).title });
    return <li className="agent-helpers relative" key={`helpers:${key}`} data-helpers-of={key} data-more={more ? "" : undefined} hidden={hidden || undefined}>
      <button type="button" className="agent-helpers-toggle flex items-center gap-[var(--space-1)] w-full min-h-[var(--side-row)] py-0 pr-0 pl-[var(--space-6)] border-0 rounded-md bg-transparent text-text-dim text-meta font-[var(--fw-medium)] leading-[var(--lh-tight)] text-left cursor-pointer focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] hover-fine:hover:bg-[var(--side-hover)] hover-fine:hover:text-text" aria-expanded={open} title={helpersOfTitle} onClick={() => toggleHelpers(key)}>
        {open ? <ChevronDown className={cn(SECTION_CARET_CLASS, "me-0")} aria-hidden="true" /> : <ChevronRight className={cn(SECTION_CARET_CLASS, "me-0")} aria-hidden="true" />}
        <span className="agent-helpers-name min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" aria-hidden="true">{t("Helpers")}</span>
        <span className="visually-hidden">{helpersOfTitle}</span>
        {blockedCount > 0 && <span className="agent-named-group-dot flex-none w-[var(--space-2)] h-[var(--space-2)] rounded-pill bg-status-blocked" data-state="blocked" title={t("{count} need you", { count: blockedCount })}><span className="visually-hidden">{t("{count} need you", { count: blockedCount })}</span></span>}
        {workingCount > 0 && <span className="agent-named-group-dot flex-none w-[var(--space-2)] h-[var(--space-2)] rounded-pill bg-status-working" data-state="working" title={t("{count} working", { count: workingCount })}><span className="visually-hidden">{t("{count} working", { count: workingCount })}</span></span>}
        <span className={cn(SECTION_COUNT_CLASS, "text-meta")}>{helpers.length}</span>
      </button>
    </li>;
  };
  const listItems = (list: readonly AgentRow[], hidden = false, group?: AgentGroup) => list.flatMap((row) => {
    const item = agentItem(row, hidden || foldedHelpers.has(row), group);
    const helpers = helpersOf.get(row);
    return helpers === undefined ? [item] : [item, helpersLine(row, helpers, hidden)];
  });

  let hasVisibleAge = false;
  const agentItem = (row: AgentRow, hidden = false, group?: AgentGroup) => {
    const { machine, entry } = row;
    const { pane, agent } = entry;
    const depth = Math.min(2, restDepths.get(row) ?? 0);
    const line = restLines.get(row);
    const parentRow = depth > 0 && pane.parent_pane_id !== undefined ? allRowsByKey.get(sidebarPinKey(machine.id, pane.parent_pane_id)) : undefined;
    const selected = machine.id === selectedMachineId && pane.pane_id === selectedPaneId;
    const picked = picks.has(sidebarPinKey(machine.id, pane.pane_id)) && pickable(row);
    const filterContext = filter.active && machineFilter(filter, machine.id)?.matchedPanes.has(pane.pane_id) !== true;
    const online = machineOnline(machine);
    const startedBy = parentRow ? t("Started by {name}", { name: describe(parentRow).title }) : null;
    const status = online ? activity.status(machine.id, pane) : undefined;
    const stateGroup = agentGroup(status);
    const stateBegan = online && knownStatus(status) !== "unknown" ? reportedSince(pane, stateGroup) ?? stateSince(stamps, machine.id, pane.pane_id, pane.terminal_id, stampState(stateGroup)) : null;
    if (!hidden && stateBegan !== null) hasVisibleAge = true;
    const since = stateBegan === null ? null : stateAge(Math.max(0, now - stateBegan));
    const pinKey = sidebarPinKey(machine.id, pane.pane_id);
    return <AgentItem key={paneStorageId(machine.id, pane.pane_id)} base={structuralRows.get(pinKey) ?? row} agent={agent} agentLabel={entry.agentLabel}
      selected={selected} picked={picked} hidden={hidden} filterContext={filterContext} depth={depth} more={line?.more} through={line?.through}
      count={machines.length} rowTokens={rowTokens} autoLabels={autoLabels} offlineWord={online ? null : stateWord(machine)} startedBy={startedBy}
      status={status} group={group} since={since} muted={muted?.includes(paneMuteKey(machine.id, pane.pane_id)) === true} locked={locked.has(pinKey)}
      watching={watching} actions={rowActions} menuOpen={menu?.key === pinKey} setMenu={setMenu} sheet={sheet} />;
  };

  const loading = machines.length === 0 || machines.some((machine) => machineOnline(machine) && machine.snapshot === null);
  // the empty list's line is a live region that is in the list from its first render, clipped while empty (never
  // display: none), and its words land a frame after it (lib/useAnnouncedText.ts)
  const shownEmpty = useAnnouncedText(rows.length === 0 && !filter.active ? (loading ? t("Loading agents…") : t("No agents running")) : null);
  const menuShown = menuRow === undefined ? null : describe(menuRow);
  // a phone has no tooltip: its sheet says a blocked agent's whole reason, as the row's tooltip does
  const menuBlocked = menuRow !== undefined && menuShown?.online && activity.status(menuRow.machine.id, menuRow.entry.pane) === "blocked" ? blockedNote(menuRow.entry.pane, t) : null;
  const toggleGroupFold = (name: string): void => {
    const next = groupFolds.includes(name) ? groupFolds.filter((held) => held !== name) : [...groupFolds, name];
    setGroupFolds(next);
    saveFoldedAgentGroups(next);
  };
  const namedGroupLabel = (name: string | null, groupRows: readonly AgentRow[]) => {
    const foldKey = name ?? "";
    const groupFolded = !filter.active && groupFolds.includes(foldKey);
    const states = groupRows.map((row) => agentGroup(rowStatus(row)));
    const blockedCount = states.filter((state) => state === "blocked").length;
    const workingCount = states.filter((state) => state === "working").length;
    return <li className="agent-named-group-label group/ng" key={`named:${foldKey}`} data-named-group={foldKey}>
      <button type="button" className={cn("agent-named-group-toggle min-h-[var(--side-row)] gap-[var(--space-1)] group-first/ng:mt-0 disabled:cursor-default hover-fine:hover:enabled:text-text", GROUP_TOGGLE_BASE)} aria-expanded={!groupFolded} disabled={filter.active} onClick={() => toggleGroupFold(foldKey)}>
        {groupFolded ? <ChevronRight className={cn(SECTION_CARET_CLASS, "opacity-100 group-disabled:invisible")} aria-hidden="true" /> : <ChevronDown className={cn(SECTION_CARET_CLASS, "opacity-100 group-disabled:invisible")} aria-hidden="true" />}
        <span className="agent-named-group-name min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{name ?? t("No group")}</span>
        {blockedCount > 0 && <span className="agent-named-group-dot flex-none w-[var(--space-2)] h-[var(--space-2)] rounded-pill bg-status-blocked" data-state="blocked" title={t("{count} need you", { count: blockedCount })}><span className="visually-hidden">{t("{count} need you", { count: blockedCount })}</span></span>}
        {workingCount > 0 && <span className="agent-named-group-dot flex-none w-[var(--space-2)] h-[var(--space-2)] rounded-pill bg-status-working" data-state="working" title={t("{count} working", { count: workingCount })}><span className="visually-hidden">{t("{count} working", { count: workingCount })}</span></span>}
        <span className={cn(SECTION_COUNT_CLASS, "text-[length:inherit]")}>{groupRows.length}</span>
      </button>
    </li>;
  };
  const isSelected = (row: AgentRow) => row.machine.id === selectedMachineId && row.entry.pane.pane_id === selectedPaneId;
  const shownThrough = (row: AgentRow): boolean => {
    if (heldPlaces === null) return false;
    const before = held.current?.states.get(rowKey(row));
    const now = agentGroup(rowStatus(row));
    return before !== undefined && before !== now && !stateFolds.includes(now);
  };
  const peopleItems = shownNamed !== null
    ? shownNamed.length === 1 && shownNamed[0]!.name === null ? listItems(shownNamed[0]!.rows)
      : shownNamed.flatMap(({ name, rows: groupRows }) => {
        const groupFolded = !filter.active && groupFolds.includes(name ?? "");
        return [namedGroupLabel(name, groupRows), ...listItems(groupRows, groupFolded)];
      })
    : shownGroups ? shownGroups.flatMap(({ group, rows: groupRows }) => {
      const groupFolded = !filter.active && stateFolds.includes(group);
      return [
        <li className="agent-group-label" key={`group:${group}`} data-group={group}>
          <button type="button" className={cn("agent-group-toggle min-h-[var(--pointer-target)] text-left disabled:cursor-default focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] hover-fine:hover:enabled:text-text [@media(pointer:coarse)]:min-h-[var(--side-row)] [@media(pointer:coarse)]:mt-0", GROUP_TOGGLE_BASE)} aria-expanded={!groupFolded} disabled={filter.active} onClick={() => toggleStateFold(group)}>
            {groupFolded ? <ChevronRight className={cn(SECTION_CARET_CLASS, "group-disabled:invisible")} aria-hidden="true" /> : <ChevronDown className={cn(SECTION_CARET_CLASS, "group-disabled:invisible")} aria-hidden="true" />}
            <span className={cn("agent-group-name min-w-0 overflow-hidden text-ellipsis whitespace-nowrap", GROUP_INK_CLASS[group])}>{groupLabel(group, t)}</span>
            <span className="agent-group-count flex-none ml-[var(--space-2)] font-normal text-text-dim tabular-nums">{groupRows.length}</span>
          </button>
        </li>,
        // a held row whose state changed during the hold, to a group that is open, shows through the fold it is held
        // under, as the resting line's rows do
        ...groupRows.flatMap((row) => listItems([row], groupFolded && !isSelected(row) && !shownThrough(row), group)),
      ];
    }) : underLine !== null ? [...listItems(underLine.active),
        ...!restingLine ? [] : [<li className="agent-background-label agent-resting-label group/bg" key="resting">
          <button type="button" className={cn("agent-background-toggle min-h-[var(--side-row)] group-first/bg:mt-0 hover-fine:hover:text-text", GROUP_TOGGLE_BASE)} aria-expanded={restingShown} onClick={() => {
            if (filter.active) { setRestingFilterOpen(!restingShown); return; }
            toggleResting();
          }}>
            {restingShown ? <ChevronDown className={SECTION_CARET_CLASS} aria-hidden="true" /> : <ChevronRight className={SECTION_CARET_CLASS} aria-hidden="true" />}
            <span>{t("+{n} ready", { n: underLine.count })}</span>
          </button>
        </li>],
        ...underLine.resting.flatMap((row) => listItems([row], !restingShown && !isSelected(row) && !aboveReady(row)))]
      : listItems(shownPeople);
  const pinnedItems = split.pinned.map((row) => agentItem(row));
  const backgroundItems = listItems(parts.background, backgroundFolded);
  const shouldTick = pageVisible && !folded && (hasVisibleAge || Object.values(stamps).some((pc) => Object.keys(pc.rows).length > 0));
  // An opened list shows the current age before paint, not at the next half-minute tick.
  useLayoutEffect(() => { if (shouldTick) setNow(Date.now()); }, [shouldTick]);
  useEffect(() => {
    if (!shouldTick) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [shouldTick]);
  const runPin = (state: PinMenu): void => {
    const back = state.previousFocus === undefined ? state.anchor : state.previousFocus;
    const control = back?.closest(`.agent-item[data-pin-key="${CSS.escape(state.key)}"]`) ? back.classList.contains("row-menu-toggle") ? "row-menu-toggle" : "agent-select" : null;
    if (control) refocusPin.current = { key: state.key, control };
    togglePin(state.key);
  };
  const oneLine = settings.sidebarRows === "one";
  // the tab the row's agent sits in, as its tab row offers it: a new agent tab in its workspace, Rename tab where the
  // PC's layout renames, and Close tab unless a locked agent is in it
  // where the row's tab can move, as its tab row offers it: a one-pane tab, on a PC whose layout moves tabs
  const moveTargets = ({ machine, entry }: AgentRow): HerdrWorkspace[] => {
    const snapshot = machine.snapshot;
    if (snapshot === null || appLayout?.(machine.id).move === false || snapshot.panes.filter((pane) => pane.tab_id === entry.pane.tab_id).length !== 1) return [];
    return moveDestinations(snapshot.workspaces, entry.pane, entry.workspace.workspace_id);
  };
  // a right-click on a picked row closes the whole pick (#5545), first in the row's own menu and after the same
  // question; a row outside the pick keeps its menu as it was
  const withPickItems = (row: AgentRow | undefined, rest: RowMenuItem[]): RowMenuItem[] => {
    if (row === undefined || !pickedRows.includes(row)) return rest;
    const close: RowMenuItem = { id: "close-picked", label: t(pickCount === 1 ? "Close {n} agent" : "Close {n} agents", { n: pickCount }), icon: X, danger: true, run: () => setClosingPicks(pickedRows) };
    return [close, ...rest.map((item, index) => index === 0 ? { ...item, divider: true } : item)];
  };
  const withTabItems = (row: AgentRow | undefined, own: RowMenuItem[]): RowMenuItem[] => {
    if (row === undefined || tabActions === undefined || !machineOnline(row.machine)) return own;
    const { machine, entry } = row;
    const target = { machineId: machine.id, paneId: entry.pane.pane_id };
    const tabPanes = (machine.snapshot?.panes ?? []).filter((pane) => pane.tab_id === entry.pane.tab_id);
    const tabLocked = tabPanes.some((pane) => locked.has(sidebarPinKey(machine.id, pane.pane_id)));
    const { renameTabOf, closeTabOf } = tabActions;
    return [...own, ...agentTabMenuItems({
      // the menu closes before an item runs: the second level reopens it from the state it had, as the tab row's does
      move: moveTargets(row).length === 0 ? null : () => { if (menu) setMenu({ ...menu, workspaces: true }); },
      newTab: () => tabActions.openNewTab({ machineId: machine.id, workspaceId: entry.workspace.workspace_id }),
      rename: renameTabOf === null || appLayout?.(machine.id).rename === false ? null : () => renameTabOf(target),
      close: closeTabOf === null || tabLocked ? null : () => closeTabOf(target),
      panes: tabPanes.length,
      watching: watching || machine.view_only === true,
      divided: own.length > 0,
      t,
    })];
  };
  const [sortMenu, setSortMenu] = useState<HTMLElement | null>(null);
  const closeSortMenu = useCallback(() => setSortMenu(null), []);
  return <section ref={sectionRef} onPointerEnter={() => setPointerIn(true)} onPointerLeave={() => setPointerIn(false)} onTouchEnd={holdAfterTouch} onTouchCancel={holdAfterTouch} onFocus={(event) => { setFocusIn(true); heldFocus.current = event.target; }} onBlur={(event) => { forgetFocus(event.target); if (!(typeof Node === "function" && event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setFocusIn(false); }} className={cn("agents-sidebar flex flex-col pt-[var(--space-2)] px-[var(--side-gutter)] pb-0 [--agent-since-w:calc(var(--fs-meta)*2.5+2*var(--space-1))]", !alone && "relative", folded && "is-collapsed", rows.length === 0 && "is-empty", oneLine && "is-one-line is-compact [@media(pointer:fine)]:[--side-row:calc(var(--control-h)-var(--space-1)-var(--hairline)*2)]")} aria-label={t("Agents")}>
    {!alone && <button type="button" className="agent-section-toggle sidebar-section-label flex items-center flex-none w-full min-w-0 min-h-[var(--side-row)] m-0 py-0 pl-0 pr-[var(--side-action)] border-0 rounded-md bg-transparent text-text-dim text-meta font-[var(--fw-semibold)] leading-[var(--lh-tight)] text-left cursor-pointer focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] hover-fine:hover:text-text" aria-expanded={!folded} aria-controls={listId} onClick={() => {
      if (filter.active) { setFilterFold(!folded); return; }
      setCollapsed(!collapsed);
      try { window.localStorage.setItem(FOLD_KEY, collapsed ? "0" : "1"); } catch {}
    }}>
      {folded ? <ChevronRight className={SECTION_CARET_CLASS} aria-hidden="true" /> : <ChevronDown className={SECTION_CARET_CLASS} aria-hidden="true" />}
      <span>{t("Agents")}</span>
      {allRows.length > 0 && !compact && <span className={cn(SECTION_COUNT_CLASS, "text-meta")}>{allRows.length}</span>}
    </button>}
    {/* the list's sort, the choices of Settings → Agents order with Name and a direction: at the end of the list's head */}
    {!alone && <button type="button" className="sidebar-row-action agent-sort-toggle absolute top-[var(--space-2)] right-[var(--side-gutter)]" aria-label={t("Sort agents")} title={t("Sort agents")} aria-haspopup={sheet ? "dialog" : "menu"} aria-expanded={sortMenu !== null}
      onClick={(event) => setSortMenu(sortMenu === null ? event.currentTarget : null)}><ArrowDownUp aria-hidden="true" /></button>}
    <div ref={listRef} className={cn("agent-list-contents relative min-h-0 overflow-y-auto overscroll-contain scroll-pb-[var(--space-4)]", rows.length === 0 ? "flex-none" : "flex-auto", folded && "hidden")} id={listId} hidden={folded}>
      <p className={shownEmpty === null ? "visually-hidden" : "agent-empty m-0 py-[var(--space-2)] pr-[var(--space-2)] pl-[var(--side-box)] text-text-dim text-sm"} role="status">{shownEmpty}</p>
      {rows.length > 0 && <>
        {split.pinned.length > 0 && <>
          <p className={PINNED_LABEL_CLASS} aria-hidden="true"><span className={PINNED_LABEL_SPAN_CLASS}><Pin />{t("Pinned")}</span></p>
          <ul className={cn(AGENT_LIST_CLASS, "agent-list-pinned", PINNED_LIST_CLASS)} aria-label={t("Pinned")}>{pinnedItems}</ul>
        </>}
        {(parts.people.length > 0 || parts.background.length > 0) && <ul className={cn(AGENT_LIST_CLASS, (groups || named) && "agent-list-grouped")}>
          {/* one array of children: React moves a keyed row only among the siblings of its own array */}
          {[...peopleItems,
          ...parts.background.length === 0 ? [] : [
            <li className="agent-background-label group/bg" key="background">
              <button type="button" className={cn("agent-background-toggle min-h-[var(--side-row)] group-first/bg:mt-0 hover-fine:hover:text-text", GROUP_TOGGLE_BASE)} aria-expanded={!backgroundFolded} onClick={() => {
                if (filter.active) { setBackgroundFilterFold(!backgroundFolded); return; }
                setBackgroundCollapsed(!backgroundCollapsed);
                try { window.localStorage.setItem(BACKGROUND_FOLD_KEY, backgroundCollapsed ? "0" : "1"); } catch {}
              }}>
                {backgroundFolded ? <ChevronRight className={SECTION_CARET_CLASS} aria-hidden="true" /> : <ChevronDown className={SECTION_CARET_CLASS} aria-hidden="true" />}
                {compact ? <span>{t("+{n} background", { n: parts.background.length })}</span>
                  : <><span>{t("Background agents")}</span><span className={cn(SECTION_COUNT_CLASS, "text-[length:inherit]")}>{parts.background.length}</span></>}
              </button>
            </li>,
            ...backgroundItems,
          ]]}
        </ul>}
      </>}
    </div>
    {/* in the section from its first render, so the count it gets is read out */}
    <p className="visually-hidden" role="status">{pickCount > 0 ? t("{n} selected", { n: pickCount }) : null}</p>
    {closingPicks !== null && <ConfirmDialog title={t(closingPicks.length === 1 ? "Close {n} agent?" : "Close {n} agents?", { n: closingPicks.length })}
      body={pickedCloseBody(closingPicks)}
      confirmLabel={t("Close")} onClose={() => setClosingPicks(null)} onConfirm={closePicked} />}
    {sortMenu && <RowMenu anchor={sortMenu} title={t("Sort agents")} items={agentSortItems(settings, updateSettings, t)} onClose={closeSortMenu} />}
    {menu?.workspaces && menuRow && tabActions && <RowMenu key="workspaces" anchor={menu.anchor} point={menu.point} restoreFocusTo={menu.previousFocus} title={t("Move {tab} to", { tab: describe(menuRow).title })} onClose={closeMenu}
      header={<span className="row-menu-target"><span className="row-menu-target-name">{t("Move {tab} to", { tab: describe(menuRow).title })}</span></span>}
      items={agentTabMoveItems(moveTargets(menuRow), (workspaceId) => { void tabActions.moveTabToWorkspace({ machineId: menuRow.machine.id, tabId: menuRow.entry.pane.tab_id, workspaceId, notice: true }).catch(() => undefined); })} />}
    {menu && !menu.workspaces && menuShown && <RowMenu key="agent" anchor={menu.anchor} point={menu.point} restoreFocusTo={menu.previousFocus} title={menuShown.title} subtitle={menuShown.place} alert={menuBlocked ?? undefined} detail={menuShown.tokens.join(" · ") || undefined} onClose={closeMenu}
      header={<span className="row-menu-target"><span className="row-menu-target-name" title={menuShown.title}>{menuShown.title}</span>{menuShown.place && <span className="row-menu-target-place" title={menuShown.place}>{menuShown.place}</span>}</span>}
      items={withPickItems(menuRow, withTabItems(menuRow, menuRow === undefined ? [] : ownMenu.items(menuRow, {
        pin: () => runPin(menu),
        // a named group folded shut opens when an agent moves into it, so the agent stays in sight
        grouped: (name) => { if (groupFolds.includes(name)) toggleGroupFold(name); },
      })))} />}
  </section>;
});
