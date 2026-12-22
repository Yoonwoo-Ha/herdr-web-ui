import { Fragment, useCallback, useContext, useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown, Ellipsis, FileText, Forward, X } from "lucide-react";

import { DELEGATION_ENDED, type Delegation } from "../../../../packages/protocol/delegation.ts";
import { sessionBinding } from "../../../../packages/protocol/live-session.ts";
import { LOCAL_MACHINE, machinePath } from "../../../../packages/protocol/machines.ts";
import { withWindowName } from "../../../../packages/protocol/notify-policy.ts";
import type { ConversationTurn, HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { getJson, postJson } from "../lib/api.ts";
import { TASK_PATH, type NativeTask, type TaskReport } from "../../../../packages/protocol/native-task.ts";
import { agentDisplayLabel } from "../lib/compose.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import type { MachineSession } from "../lib/machineSession.ts";
import { useMachineSessions } from "../lib/machineSessionContext.tsx";
import { paneTabPanelLabel } from "../lib/paneRegion.ts";
import { PaneOpenContext } from "../lib/paneSubmitContext.ts";
import { useRosterStore, type RosterStore } from "../lib/rosterStore.ts";
import { paneStatus } from "../lib/status.ts";
import { agentPaneName } from "../lib/tabName.ts";
import { AgentMark } from "./AgentMark.tsx";
import { CHAT_OUTCOME_ACTION_CLS } from "./chatClasses.ts";
import { UiBadge, type BadgeTone } from "./ui/Badge.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";
import { UiMenu, UiMenuContent, UiMenuItem, UiMenuTrigger } from "./ui/Menu.tsx";

const NONE: readonly Delegation[] = [];
const NOOP_SUBSCRIBE = () => () => {};
const ZERO = () => 0;

/** A pane's conversation, the same after a move gave the pane a new ID; null when the roster cannot prove one. */
function conversationIn(roster: SessionSnapshot | undefined, pane: HerdrPane | undefined): string | null {
  return roster && pane ? sessionBinding({ ...pane, pane_id: "" }, roster.herdr_lifetime) : null;
}

/** The conversation each task was sent to, by PC and task: the wire names none (`noteSentTo`). */
const sentTo = new WeakMap<RosterStore, Map<string, ReadonlyMap<string, string>>>();

/**
 * Notes the conversation a task's pane holds while the task is `sent`: only then does the PC hold the target pinned.
 * A task this page met later has none noted, and neither has one whose pane showed none.
 */
function noteSentTo(store: RosterStore, machineId: string, tasks: readonly Delegation[]): void {
  const machines = sentTo.get(store) ?? new Map<string, ReadonlyMap<string, string>>();
  sentTo.set(store, machines);
  // only a task on its way needs the roster
  const roster = tasks.some(({ state }) => state === "sent") ? store.snapshot(machineId) : undefined;
  const noted = new Map<string, string>();
  for (const { id, to, state } of tasks) {
    const conversation = machines.get(machineId)?.get(id) ?? (state === "sent" ? conversationIn(roster, roster?.panes.find((pane) => pane.pane_id === to)) : null);
    if (conversation) noted.set(id, conversation);
  }
  machines.set(machineId, noted);
}

/** Notes where the tasks the PC tells are sent, and says when they changed. */
function useFollowTasks(machineId: string | null): { session: MachineSession | null; subscribe: (changed: () => void) => () => void } {
  const sessions = useMachineSessions();
  const store = useRosterStore();
  const session = machineId && sessions ? sessions.peek(machineId) ?? null : null;
  const subscribe = useCallback((changed: () => void) => {
    if (!session || !machineId) return () => {};
    if (session.delegations.length > 0) noteSentTo(store, machineId, session.delegations);
    return session.on((message) => {
      if (message.type === "delegations") noteSentTo(store, machineId, message.delegations);
      // a new connection's first frame empties the list until the PC tells it again
      if (message.type === "delegations" || message.type === "features") changed();
    });
  }, [session, store, machineId]);
  return { session, subscribe };
}

/**
 * Stands in for DelegationCards while the person keeps the list off (Settings → Chat). It draws nothing and asks nothing,
 * and only notes the conversation of a task on its way: the list, switched on later, could not learn it any more.
 */
export function DelegationNotes(): null {
  const { subscribe } = useFollowTasks(useMachineId());
  useEffect(() => subscribe(() => {}), [subscribe]);
  return null;
}

/** Every task the PC last told: none, and nothing is asked of it. */
function useDelegations(machineId: string | null): readonly Delegation[] {
  const { session, subscribe } = useFollowTasks(machineId);
  return useSyncExternalStore(subscribe, () => session?.delegations ?? NONE);
}

/** The PC's roster as it is now, followed only while `wanted`. A terminal title alone draws nothing here anew. */
function useRoster(machineId: string | null, wanted: boolean): SessionSnapshot | undefined {
  const store = useRosterStore();
  const version = wanted ? store.attentionVersion : ZERO;
  useSyncExternalStore(wanted ? store.subscribeAttention : NOOP_SUBSCRIBE, version, version);
  return wanted && machineId ? store.snapshot(machineId) : undefined;
}

/**
 * Whether a user row stands inside a turn and starts none: a notice (a stop ends the turn), or a background result that
 * came while the agent worked, which the transcript puts before the reply it came into.
 */
function insideTurn(turn: ConversationTurn, reply: ConversationTurn | null): boolean {
  return turn.parts.length > 0 && turn.parts.every((part) => part.kind === "compact" || part.kind === "goal_wait" || (part.kind === "notice" && part.source !== "stopped")
    || (part.kind === "task_result" && !!turn.ts && !!reply?.ts && Date.parse(turn.ts) > Date.parse(reply.ts)));
}

/**
 * When the last turn of a conversation that is over began, on its PC's clock: a task that ended before it was there to
 * be read in it. Null when no turn is over, or none says when it began. A message the agent never answered is no turn.
 */
export function lastEndedTurn(turns: readonly ConversationTurn[], resting: boolean): number | null {
  let over = resting;
  let reply: ConversationTurn | null = null;
  for (let at = turns.length - 1; at >= 0; at -= 1) {
    const turn = turns[at]!;
    if (turn.role === "assistant") { reply = turn; continue; }
    if (insideTurn(turn, reply)) continue;
    const began = over && reply && turn.ts !== null ? Date.parse(turn.ts) : NaN;
    if (!Number.isNaN(began)) return began;
    // whatever came before this message is over
    over = true;
    reply = null;
  }
  return null;
}

/** `unconfirmed`: its pane is busy, and nothing here tells whether with this task. */
interface Standing {
  readonly state: Delegation["state"] | "unconfirmed";
  readonly waiting?: true;
}

/** A task as it stands now. */
interface Shown {
  readonly task: Delegation;
  /** its state for the person: the task's own, or its worker's (`standing`) */
  readonly now: Standing;
  readonly rank: Rank;
  /** what the person calls the other pane */
  readonly name: string;
}

/** The order of the rows: what needs the person, what works, what nothing confirms, what failed, what finished. */
type Rank = 0 | 1 | 2 | 3 | 4;
const [NEEDS, WORKS, UNCONFIRMED, FAILED, FINISHED] = [0, 1, 2, 3, 4] as const;

function rankOf({ state, waiting }: Standing): Rank {
  if (waiting) return NEEDS;
  if (state === "unconfirmed") return UNCONFIRMED;
  if (state === "failed") return FAILED;
  return DELEGATION_ENDED.has(state) ? FINISHED : WORKS;
}

/** Whether `pane` still holds the conversation a task was sent to; null when this page cannot tell. */
function holdsStill(roster: SessionSnapshot | undefined, pane: HerdrPane | undefined, conversation: string | undefined): boolean | null {
  if (!roster || !conversation) return null;
  if (!pane) return false;
  const now = conversationIn(roster, pane);
  return now === null ? null : now === conversation;
}

/**
 * The PC ends a task `unknown` when it could not follow it, and never takes that back. What the worker's own pane does
 * is known all the same, when the pane speaks for this task (`speaks`, null when that is not known). A pane that rests,
 * or is gone, runs no task, whoever holds it.
 */
function standing(task: Delegation, roster: SessionSnapshot | undefined, pane: HerdrPane | undefined, speaks: boolean | null): Standing {
  if (task.state !== "unknown" || speaks === false) return task;
  const status = pane && paneStatus(pane);
  if (speaks === null) return roster && (!pane || status === "idle" || status === "done" || status === "failed") ? task : { state: "unconfirmed" };
  if (status === "blocked") return { state: "working", waiting: true };
  return status === "working" || status === "waiting" ? { state: "working" } : task;
}

/** A pane by its workspace, with its tab when that has several; beside the pane that asks (`from`), by its own tab. */
function paneName(roster: SessionSnapshot | undefined, paneId: string, from: string, t: Translate): string | null {
  const pane = roster?.panes.find((row) => row.pane_id === paneId);
  if (!roster || !pane) return null;
  const asks = roster.panes.find((row) => row.pane_id === from);
  if (asks?.tab_id === pane.tab_id) return agentPaneName(pane);
  const tab = paneTabPanelLabel(roster, pane, t);
  const workspace = roster.workspaces.find((row) => row.workspace_id === pane.workspace_id)?.label.trim();
  if (!workspace || asks?.workspace_id === pane.workspace_id) return tab;
  return withWindowName(workspace, roster.tabs.filter((row) => row.workspace_id === pane.workspace_id).length > 1 ? tab : null);
}

function stateLabel(task: Standing, t: Translate): string {
  if (task.waiting) return t("Waiting for approval");
  switch (task.state) {
    case "sent": return t("Sending");
    case "accepted": return t("Accepted");
    case "working": return t("Working");
    case "done": return t("Done");
    case "failed": return t("Failed");
    case "cancelled": return t("Cancelled");
    case "released": return t("Released · no longer waiting");
    case "unknown": return t("Ended · check its reply");
    case "unconfirmed": return t("Not confirmed · check its pane");
  }
}

function stateTone(task: Standing): BadgeTone {
  if (task.waiting) return "warning";
  switch (task.state) {
    case "sent":
    case "accepted":
    case "working":
      return "info";
    case "done":
      return "success";
    case "failed":
      return "danger";
    case "cancelled":
    case "released":
    case "unknown":
    case "unconfirmed":
      return "neutral";
  }
}

type Report = TaskReport | "loading" | "missing" | "error";
const isRead = (report: Report | undefined): report is TaskReport => typeof report === "object";

/**
 * The workers' reports by task, read on demand, only for a driver. Kept above the rows: one stays open as the only task
 * becomes one of several. A worker's text and paths are untrusted display data.
 */
function useWorkerReports() {
  const [reports, setReports] = useState<ReadonlyMap<string, Report>>(new Map());
  const set = (id: string, report: Report | null) => setReports((before) => {
    const next = new Map(before);
    if (report === null) next.delete(id); else next.set(id, report);
    return next;
  });
  const load = async (task: Delegation) => {
    set(task.id, "loading");
    try {
      const result = await getJson<NativeTask>(`${TASK_PATH}?id=${encodeURIComponent(task.task_id!)}`);
      if (result.id !== task.task_id || result.delegationId !== task.id) return set(task.id, "error");
      set(task.id, result.report ?? "missing");
    } catch { set(task.id, "error"); }
  };
  return { reports, toggle: (task: Delegation) => isRead(reports.get(task.id)) ? set(task.id, null) : void load(task) };
}

function ReportText({ report }: { report: Report | undefined }) {
  const t = useT();
  if (report === "missing") return <span role="status" className="ml-2 text-text-dim">{t("No worker report yet")}</span>;
  if (report === "error") return <span role="alert" className="ml-2 text-status-blocked">{t("Could not read the worker report")}</span>;
  if (report === undefined || report === "loading") return null;
  return <div className="mt-[var(--space-2)] max-h-48 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] bg-surface-well rounded-md p-[var(--space-2)]">
    <strong className="text-text-strong">{report.outcome === "completed" ? t("Reported complete") : report.outcome === "blocked" ? t("Reported blocked") : t("Reported failure")}</strong>
    <p className="my-1">{report.summary}</p>
    {report.artifacts.map((path, index) => <code className="block text-meta text-text-dim" key={index}>{path}</code>)}
  </div>;
}

interface TaskProps {
  readonly shown: Shown;
  /** whether this pane handed the task over, or was given it */
  readonly outgoing: boolean;
  readonly report: Report | undefined;
  /** shows the worker's report, or hides it; absent where none can be read */
  readonly onReport: (() => void) | undefined;
  /** opens the other pane; absent where nothing can */
  readonly onOpen: (() => void) | undefined;
  /** absent when the PC would cancel nothing */
  readonly onCancel: (() => void) | undefined;
}

/** The only task: one line with everything on it. */
function LoneTask({ shown: { task, now }, outgoing, report, onReport, onOpen, onCancel }: TaskProps) {
  const t = useT();
  const agent = agentDisplayLabel(outgoing ? task.to_agent : task.from_agent);
  return <div className="chat-delegation flex flex-wrap items-center gap-[var(--space-2)] min-w-0 px-[var(--space-3)] py-[var(--space-2)] text-sm"
    data-state={now.waiting ? "waiting" : now.state}>
    <Forward aria-hidden="true" className={`shrink-0 size-4 text-text-dim ${outgoing ? "" : "-scale-x-100"}`} />
    <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={task.summary}>
      <span className="font-medium text-text-strong">{outgoing ? t("Delegated to {agent}", { agent }) : t("Task from {agent}", { agent })}</span>
      <span className="text-text-dim"> · {task.summary}</span>
    </span>
    <UiBadge tone={stateTone(now)}>{stateLabel(now, t)}</UiBadge>
    {onOpen && <button type="button" className={LONE_ACTION_CLS} title={t("Opens the other pane")} onClick={onOpen}>
      {t("Open pane")}<ArrowUpRight aria-hidden="true" className="size-3" />
    </button>}
    {onCancel && <button type="button" className={LONE_ACTION_CLS} onClick={onCancel}>{t("Cancel")}</button>}
    {onReport && <div className="basis-full min-w-0 text-sm">
      <button type="button" className={CHAT_OUTCOME_ACTION_CLS} disabled={report === "loading"} aria-expanded={isRead(report)} onClick={onReport}>
        {isRead(report) ? t("Hide worker report") : t("View worker report")}
      </button>
      <ReportText report={report} />
    </div>}
  </div>;
}

const LONE_ACTION_CLS = `${CHAT_OUTCOME_ACTION_CLS} [@media(pointer:coarse)]:min-w-[var(--touch-target)]`;
const ROW_FOCUS_CLS = "focus-visible:outline-offset-[var(--ring-inset-offset)]";
const MENU_ITEM_CLS = "[@media(pointer:coarse)]:min-h-[var(--touch-target)]";

/** One of several: the row opens its pane, and what else can be done is in its menu. On a narrow pane it takes two lines. */
function TaskRow({ shown: { task, now, rank, name }, outgoing, report, onReport, onOpen, onCancel }: TaskProps) {
  const t = useT();
  const [menu, setMenu] = useState(false);
  const agent = outgoing ? task.to_agent : task.from_agent;
  const state = stateLabel(now, t);
  return <li className="chat-delegation min-w-0 text-sm" data-state={now.waiting ? "waiting" : now.state}>
    <div className="flex items-center min-w-0 hover-fine:hover:bg-hover">
      <button type="button" disabled={!onOpen} title={task.summary} onClick={onOpen}
        className={`chat-delegation-open flex flex-1 min-w-0 items-center gap-x-[var(--space-2)] min-h-[var(--control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] pl-[var(--space-3)] pr-[var(--space-1)] py-[var(--space-1)] border-0 bg-transparent text-left text-text-dim cursor-pointer disabled:cursor-default [@container_(max-width:32rem)]:flex-wrap ${ROW_FOCUS_CLS}`}>
        <span className="flex items-center gap-[var(--space-1-5)] min-w-0 max-w-[60%] [@container_(max-width:32rem)]:max-w-none [@container_(max-width:32rem)]:basis-full">
          <span className="chat-delegation-name truncate font-medium text-text-strong">{name}</span>
          <AgentMark agent={agent ?? "agent"} size={14} className="flex-none" />
        </span>
        <span className="flex flex-none items-center order-last [@container_(max-width:32rem)]:order-none">
          {rank === NEEDS || rank === FAILED ? <UiBadge tone={stateTone(now)}>{state}</UiBadge>
            : <span className={`text-meta ${rank === WORKS ? "text-status-working" : ""}`}>{state}</span>}
        </span>
        <span className="chat-delegation-summary flex-1 min-w-0 truncate text-meta">{task.summary}</span>
      </button>
      <UiMenu open={menu} onOpenChange={setMenu}>
        <UiMenuTrigger aria-label={t("Actions for {name}", { name })} title={t("Actions for {name}", { name })}
          className={`icon-button flex-none text-text-dim [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] ${ROW_FOCUS_CLS}`}>
          <Ellipsis aria-hidden="true" />
        </UiMenuTrigger>
        <UiMenuContent aria-label={t("Actions for {name}", { name })} onBack={() => setMenu(false)}>
          <UiMenuItem className={MENU_ITEM_CLS} disabled={!onOpen} onClick={onOpen}><ArrowUpRight aria-hidden="true" />{t("Open pane")}</UiMenuItem>
          {onReport && <UiMenuItem className={MENU_ITEM_CLS} disabled={report === "loading"} onClick={onReport}>
            <FileText aria-hidden="true" />{isRead(report) ? t("Hide worker report") : t("View worker report")}
          </UiMenuItem>}
          {onCancel && <UiMenuItem className={MENU_ITEM_CLS} onClick={onCancel}><X aria-hidden="true" />{t("Cancel task")}</UiMenuItem>}
        </UiMenuContent>
      </UiMenu>
    </div>
    {report !== undefined && report !== "loading" && <div className="px-[var(--space-3)] pb-[var(--space-2)]"><ReportText report={report} /></div>}
  </li>;
}

/**
 * Two tasks or more: one line that counts them and names who needs the person, and the rows once it is opened. It
 * comes opened when a report is being read in it (`reading`).
 */
function TaskList({ tasks, outgoing, reading, children }: { tasks: readonly Shown[]; outgoing: boolean; reading: boolean; children: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(reading);
  const listId = useId();
  const count = (rank: Rank): number => tasks.filter((shown) => shown.rank === rank).length;
  const needing = tasks.filter((shown) => shown.rank === NEEDS);
  const names = [...needing.slice(0, 2).map(({ name }) => name), ...(needing.length > 2 ? ["…"] : [])].join(", ");
  const counts = [
    count(WORKS) > 0 && t("{n} working", { n: count(WORKS) }),
    count(UNCONFIRMED) > 0 && t("{n} not confirmed", { n: count(UNCONFIRMED) }),
    count(FAILED) > 0 && t("{n} failed", { n: count(FAILED) }),
    count(FINISHED) > 0 && t("{n} finished", { n: count(FINISHED) }),
  ].filter((text) => text !== false);
  return <>
    <button type="button" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)}
      className={`chat-delegations-line flex w-full min-w-0 items-center gap-[var(--space-2)] min-h-[var(--control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] px-[var(--space-3)] py-[var(--space-1)] border-0 bg-transparent text-left text-sm text-text-dim cursor-pointer hover-fine:hover:bg-hover ${ROW_FOCUS_CLS}`}>
      <Forward aria-hidden="true" className={`flex-none size-4 ${outgoing ? "" : "-scale-x-100"}`} />
      <span className="flex flex-1 min-w-0 flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-half)]">
        <span className="font-medium text-text-strong [@container_(max-width:32rem)]:sr-only">{outgoing ? t("Delegated tasks") : t("Received tasks")}</span>
        {needing.length > 0 && <UiBadge tone="warning" className="chat-delegations-needs [&.chat-delegations-needs]:shrink min-w-0 max-w-full">
          {/* a task this pane was given waits here, on this pane's own card */}
          <span className="truncate leading-[var(--lh-tight)]">{!outgoing ? t("Needs you") : needing.length === 1 ? t("Needs you: {names}", { names }) : t("{n} need you: {names}", { n: needing.length, names })}</span>
        </UiBadge>}
        {counts.length > 0 && <span className="min-w-0">
          {counts.map((text, index) => <Fragment key={text}>{index > 0 && " · "}<span className="whitespace-nowrap">{text}</span></Fragment>)}
        </span>}
      </span>
      <ChevronDown aria-hidden="true" className={`flex-none size-4 ${open ? "rotate-180" : ""}`} />
    </button>
    {/* its height cuts a row through, so a longer list is seen to go on */}
    {open && <ul id={listId} className="chat-delegations-list m-0 p-0 list-none max-h-[min(40dvh,calc(var(--row-h)*5.3))] overflow-x-hidden overflow-y-auto divide-y divide-border-hairline border-t [border-top-width:var(--hairline)] border-border-hairline">{children}</ul>}
  </>;
}

/**
 * The tasks between this pane and others, those it handed over apart from those it was given: which pane, how it goes,
 * and Cancel while it is not over, in a pane the page drives, on this PC's own tasks (a PC reached through this one
 * refuses a cancel). What the target asks its person stays on the target's own cards. A task that is over leaves once
 * the pane had its next turn (`endedTurn`, lastEndedTurn) to read it in; the PC forgets it by itself after a while.
 */
export function DelegationCards({ paneId, interactive, endedTurn = null }: { paneId: string; interactive: boolean; endedTurn?: number | null }) {
  const t = useT();
  const machineId = useMachineId();
  const all = useDelegations(machineId);
  const own = useMemo(() => all.filter((task) => (task.from === paneId || task.to === paneId) && !task.taken_back), [all, paneId]);
  const store = useRosterStore();
  const roster = useRoster(machineId, own.length > 0);
  const openPane = useContext(PaneOpenContext);
  const [failed, setFailed] = useState<string | null>(null);
  const { reports, toggle } = useWorkerReports();
  if (own.length === 0 || !machineId) return null;
  const cancel = (task: Delegation) => {
    setFailed(null);
    postJson(machinePath(machineId, "delegations/cancel"), { id: task.id }).catch((error: unknown) => {
      setFailed(error instanceof Error && error.message ? error.message : t("Could not cancel the task"));
    });
  };
  const show = (task: Delegation): Shown[] => {
    const other = task.from === paneId ? task.to : task.from;
    // the pane speaks for the last task it was given alone (a refused one never got there), and only while it holds the
    // conversation that task was sent to
    const last = !all.some((later) => later.to === task.to && later.created_at > task.created_at && !later.refused);
    const pane = roster?.panes.find((row) => row.pane_id === task.to);
    const speaks = holdsStill(roster, pane, sentTo.get(store)?.get(machineId)?.get(task.id)) && last;
    const now = standing(task, roster, pane, speaks);
    const rank = rankOf(now);
    // a worker the PC lost sight of ended when its pane came to rest; where nothing tells that, its row stays until the
    // PC forgets the task
    const ended = task.state !== "unknown" || speaks === false ? task.updated_at : speaks && pane?.changed_at !== undefined ? Math.max(task.updated_at, pane.changed_at) : Infinity;
    if (rank >= FAILED && endedTurn !== null && ended < endedTurn) return [];
    const name = paneName(roster, other, paneId, t) ?? agentDisplayLabel(task.from === paneId ? task.to_agent : task.from_agent);
    return [{ task, now, rank, name }];
  };
  const shown = own.flatMap(show).sort((a, b) => a.rank - b.rank);
  const local = interactive && machineId === LOCAL_MACHINE;
  const groups = [true, false].map((outgoing) => ({ outgoing, tasks: shown.filter(({ task }) => (task.from === paneId) === outgoing) })).filter(({ tasks }) => tasks.length > 0);
  if (groups.length === 0) return null;
  return <UiFrame className="chat-delegations @container w-full my-[var(--space-1)]" role="group" aria-label={t("Delegated tasks")}>
    {groups.map(({ outgoing, tasks }) => {
      const Task = tasks.length === 1 ? LoneTask : TaskRow;
      const items = tasks.map((one) => <Task key={one.task.id} shown={one} outgoing={outgoing} report={reports.get(one.task.id)}
        onReport={local && one.task.task_id ? () => toggle(one.task) : undefined}
        onOpen={openPane ? () => openPane(machineId, outgoing ? one.task.to : one.task.from) : undefined}
        onCancel={local && !DELEGATION_ENDED.has(one.task.state) ? () => cancel(one.task) : undefined} />);
      return <UiFramePanel key={outgoing ? "handed" : "given"} className="overflow-hidden">
        {tasks.length === 1 ? items : <TaskList tasks={tasks} outgoing={outgoing} reading={tasks.some(({ task }) => isRead(reports.get(task.id)))}>{items}</TaskList>}
      </UiFramePanel>;
    })}
    {failed && <p className="m-0 px-[var(--space-2)] py-[var(--space-1)] text-sm text-status-blocked" role="alert">{failed}</p>}
  </UiFrame>;
}
