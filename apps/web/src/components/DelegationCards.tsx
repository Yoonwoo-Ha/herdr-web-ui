import { useCallback, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, Forward } from "lucide-react";

import { DELEGATION_ENDED, type Delegation } from "../../../../packages/protocol/delegation.ts";
import { LOCAL_MACHINE, machinePath } from "../../../../packages/protocol/machines.ts";
import { getJson, postJson } from "../lib/api.ts";
import { TASK_PATH, type NativeTask, type TaskReport } from "../../../../packages/protocol/native-task.ts";
import { agentDisplayLabel } from "../lib/compose.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { useMachineSessions } from "../lib/machineSessionContext.tsx";
import { PaneOpenContext } from "../lib/paneSubmitContext.ts";
import { CHAT_OUTCOME_ACTION_CLS } from "./chatClasses.ts";
import { UiBadge, type BadgeTone } from "./ui/Badge.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

const NONE: readonly Delegation[] = [];

/** The tasks of this PC that `paneId` delegated or runs, as the PC last told them: none, and nothing is asked of it. */
export function useDelegations(paneId: string): readonly Delegation[] {
  const machineId = useMachineId();
  const sessions = useMachineSessions();
  const session = machineId && sessions ? sessions.peek(machineId) ?? null : null;
  const subscribe = useCallback((changed: () => void) => session
    ? session.on((message) => { if (message.type === "delegations" || message.type === "features") changed(); })
    : () => {}, [session]);
  const all = useSyncExternalStore(subscribe, () => session?.delegations ?? NONE);
  return useMemo(() => all.filter((task) => (task.from === paneId || task.to === paneId) && !task.taken_back), [all, paneId]);
}

function stateLabel(task: Delegation, t: Translate): string {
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
  }
}

function stateTone(task: Delegation): BadgeTone {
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
      return "neutral";
  }
}

/** Read on demand, only for a driver. A worker's text and paths are untrusted display data. */
function WorkerReport({ id, delegation }: { id: string; delegation: string }) {
  const t = useT();
  const [report, setReport] = useState<TaskReport | "loading" | "missing" | "error" | null>(null);
  const load = async () => {
    setReport("loading");
    try {
      const result = await getJson<NativeTask>(`${TASK_PATH}?id=${encodeURIComponent(id)}`);
      if (result.id !== id || result.delegationId !== delegation) return setReport("error");
      setReport(result.report ?? "missing");
    } catch { setReport("error"); }
  };
  const visible = report !== null && typeof report === "object";
  return <div className="basis-full min-w-0 text-sm">
    <button type="button" className={CHAT_OUTCOME_ACTION_CLS} disabled={report === "loading"} aria-expanded={visible}
      onClick={() => visible ? setReport(null) : void load()}>
      {visible ? t("Hide worker report") : t("View worker report")}
    </button>
    {report === "missing" && <span role="status" className="ml-2 text-text-dim">{t("No worker report yet")}</span>}
    {report === "error" && <span role="alert" className="ml-2 text-status-blocked">{t("Could not read the worker report")}</span>}
    {visible && <div className="mt-[var(--space-2)] max-h-48 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] bg-surface-well rounded-md p-[var(--space-2)]">
      <strong className="text-text-strong">{report.outcome === "completed" ? t("Reported complete") : report.outcome === "blocked" ? t("Reported blocked") : t("Reported failure")}</strong>
      <p className="my-1">{report.summary}</p>
      {report.artifacts.map((path, index) => <code className="block text-meta text-text-dim" key={index}>{path}</code>)}
    </div>}
  </div>;
}

/**
 * A small card per delegated task, on both of its panes: which agent it went to or came from, how it goes, the other
 * pane, and Cancel while it is not over, in a pane the page drives, on this PC's own tasks (a PC reached through this
 * one refuses a cancel). What the target asks its person stays on the target's own cards.
 */
export function DelegationCards({ paneId, interactive }: { paneId: string; interactive: boolean }) {
  const t = useT();
  const tasks = useDelegations(paneId);
  const machineId = useMachineId();
  const openPane = useContext(PaneOpenContext);
  const [failed, setFailed] = useState<string | null>(null);
  if (tasks.length === 0 || !machineId) return null;
  const cancel = (task: Delegation) => {
    setFailed(null);
    postJson(machinePath(machineId, "delegations/cancel"), { id: task.id }).catch((error: unknown) => {
      setFailed(error instanceof Error && error.message ? error.message : t("Could not cancel the task"));
    });
  };
  return <UiFrame className="chat-delegations w-full my-[var(--space-1)]" aria-label={t("Delegated tasks")}>
    <UiFramePanel className="divide-y divide-border-hairline overflow-hidden">
      {tasks.map((task) => {
        const outgoing = task.from === paneId;
        const other = outgoing ? task.to : task.from;
        const agent = agentDisplayLabel(outgoing ? task.to_agent : task.from_agent);
        const cancellable = interactive && machineId === LOCAL_MACHINE && !DELEGATION_ENDED.has(task.state);
        return <div key={task.id} className="chat-delegation flex flex-wrap items-center gap-[var(--space-2)] min-w-0 px-[var(--space-3)] py-[var(--space-2)] text-sm"
          data-state={task.waiting ? "waiting" : task.state}>
          <Forward aria-hidden="true" className={`shrink-0 size-4 text-text-dim ${outgoing ? "" : "-scale-x-100"}`} />
          <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={task.summary}>
            <span className="font-medium text-text-strong">{outgoing ? t("Delegated to {agent}", { agent }) : t("Task from {agent}", { agent })}</span>
            <span className="text-text-dim"> · {task.summary}</span>
          </span>
          <UiBadge tone={stateTone(task)}>{stateLabel(task, t)}</UiBadge>
          {openPane && <button type="button" className={CHAT_OUTCOME_ACTION_CLS} title={t("Opens the other pane")} onClick={() => openPane(machineId, other)}>
            {t("Open pane")}<ArrowUpRight aria-hidden="true" className="size-3" />
          </button>}
          {cancellable && <button type="button" className={CHAT_OUTCOME_ACTION_CLS} onClick={() => cancel(task)}>{t("Cancel")}</button>}
          {interactive && machineId === LOCAL_MACHINE && task.task_id &&
            <WorkerReport id={task.task_id} delegation={task.id} key={task.task_id} />}
        </div>;
      })}
    </UiFramePanel>
    {failed && <p className="m-0 px-[var(--space-2)] py-[var(--space-1)] text-sm text-status-blocked" role="alert">{failed}</p>}
  </UiFrame>;
}
