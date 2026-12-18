import { useCallback, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, Forward } from "lucide-react";

import { DELEGATION_ENDED, type Delegation } from "../../../../packages/protocol/delegation.ts";
import { LOCAL_MACHINE, machinePath } from "../../../../packages/protocol/machines.ts";
import { postJson } from "../lib/api.ts";
import { agentDisplayLabel } from "../lib/compose.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { useMachineSessions } from "../lib/machineSessionContext.tsx";
import { PaneOpenContext } from "../lib/paneSubmitContext.ts";
import { CHAT_OUTCOME_ACTION_CLS } from "./chatClasses.ts";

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
  return <div className="chat-delegations flex flex-col gap-[var(--space-1)] w-full my-[var(--space-1)]" aria-label={t("Delegated tasks")}>
    {tasks.map((task) => {
      const outgoing = task.from === paneId;
      const other = outgoing ? task.to : task.from;
      const agent = agentDisplayLabel(outgoing ? task.to_agent : task.from_agent);
      const cancellable = interactive && machineId === LOCAL_MACHINE && !DELEGATION_ENDED.has(task.state);
      return <div key={task.id} className="chat-delegation flex items-center gap-[var(--space-2)] min-w-0 px-[var(--space-2)] py-[var(--space-1)] rounded-md border border-border text-sm"
        data-state={task.waiting ? "waiting" : task.state}>
        <Forward aria-hidden="true" className={`shrink-0 size-4 ${outgoing ? "" : "-scale-x-100"}`} />
        <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={task.summary}>
          <span className="font-medium">{outgoing ? t("Delegated to {agent}", { agent }) : t("Task from {agent}", { agent })}</span>
          <span className="text-text-muted"> · {stateLabel(task, t)} · {task.summary}</span>
        </span>
        {openPane && <button type="button" className={CHAT_OUTCOME_ACTION_CLS} title={t("Opens the other pane")} onClick={() => openPane(machineId, other)}>
          {t("Open pane")}<ArrowUpRight aria-hidden="true" className="size-3" />
        </button>}
        {cancellable && <button type="button" className={CHAT_OUTCOME_ACTION_CLS} onClick={() => cancel(task)}>{t("Cancel")}</button>}
      </div>;
    })}
    {failed && <p className="m-0 text-sm text-danger" role="alert">{failed}</p>}
  </div>;
}
