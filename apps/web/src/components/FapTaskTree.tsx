import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { FAP_WHOLE_THREAD } from "../../../../packages/protocol/fap-terminal.ts";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import type { NativeTask } from "../../../../packages/protocol/native-task.ts";
import { createWebOvisClient, type OvisClient } from "../lib/fap/link.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { getTransport, type Transport } from "../lib/transport.ts";
import { badgeClasses, type BadgeTone } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

export interface FapTaskTreeProps {
  readonly workspaceId: string;
  readonly bootId: string;
  readonly transport?: Transport | undefined;
  readonly readOnly: boolean;
  readonly owner?: boolean | undefined;
  readonly onThreadChange: (id: string, harness?: string, title?: string) => void;
  readonly onOpenPane: (paneId: string) => boolean;
}

interface Branch {
  readonly task: NativeTask;
  readonly children: Branch[];
}

/** Only an explicit parent in this workspace establishes a relationship. Dates, paths and pane IDs can repeat. */
function branches(tasks: readonly NativeTask[]): Branch[] {
  const byId = new Map<string, Branch>();
  for (const task of tasks) byId.set(task.id, { task, children: [] });
  const roots: Branch[] = [];
  for (const row of byId.values()) {
    const parent = row.task.parentId && byId.get(row.task.parentId);
    // Keep malformed loops and very deep trees usable on phone screens.
    let ancestor = parent;
    let levels = 0;
    while (ancestor && ancestor !== row && levels < 6) {
      levels++;
      ancestor = ancestor.task.parentId && byId.get(ancestor.task.parentId);
    }
    if (!parent || ancestor) roots.push(row);
    else parent.children.push(row);
  }
  return roots;
}

function taskStatus(task: NativeTask, t: Translate) {
  if (task.waiting) return t("Waiting for your answer");
  if (task.report?.outcome === "blocked") return t("Reported blocked");
  if (task.report?.outcome === "failed") return t("Reported failure");
  if (task.report?.outcome === "completed") return t("Reported complete");
  switch (task.state) {
    case "opening": return t("Opening…");
    case "sent": return t("Sending");
    case "accepted": return t("Accepted");
    case "working": return t("Working");
    case "done": return t("Done");
    case "failed": return t("Failed");
    case "cancelled": return t("Cancelled");
    case "released": return t("Released · no longer waiting");
    case "needs_terminal": return task.reason === "task_folder_trust" ? t("Needs permission") : t("Open Terminal to confirm");
    case "unknown": return task.backend === "fap" ? t("No result seen") : t("Not confirmed. Check the terminal before sending again.");
  }
}

const control = "btn gap-1 px-2 text-xs";

function canStop(task: NativeTask): boolean {
  if (task.report) return false;
  if (task.surface === "terminal-borrowed" && task.backend !== "fap") {
    if (!task.from || !task.to || task.to === task.from) return false;
    if (task.state === "opening") return !task.delegationId && !task.threadId;
    return ["sent", "accepted", "working"].includes(task.state) && !!task.delegationId && !!task.threadId && FAP_WHOLE_THREAD.test(task.threadId);
  }
  if (task.state !== "accepted" && task.state !== "working") return false;
  if (task.backend === "fap") return !!task.hostId && !!task.threadId && FAP_WHOLE_THREAD.test(task.threadId) && !!task.turnId;
  return !!task.delegationId && !!task.to;
}

function sameTask(task: NativeTask, next: NativeTask): boolean {
  return task.id === next.id && task.workspaceId === next.workspaceId && task.backend === next.backend && task.surface === next.surface
    && task.from === next.from && task.to === next.to && task.delegationId === next.delegationId
    && task.hostId === next.hostId && task.threadId === next.threadId && task.turnId === next.turnId;
}

interface Actions {
  readonly opening: string | null;
  readonly busy: boolean;
  readonly confirming: string | null;
  readonly failed: ReadonlySet<string>;
  readonly request: (task: string | null) => void;
  readonly open: (task: NativeTask) => void;
  readonly stop: ((task: NativeTask) => void) | undefined;
}

function TaskBranch({ node, actions }: { node: Branch; actions: Actions }) {
  const t = useT();
  const { task, children } = node;
  const { report } = task;
  const fap = task.backend === "fap";
  const target = fap ? task.threadId : task.to;
  const stopping = actions.confirming === task.id;
  const borrowed = task.surface === "terminal-borrowed";
  const stopLabel = borrowed ? t("Take back control") : fap ? t("Stop turn") : t("Stop waiting");
  const attention = task.waiting || task.state === "needs_terminal" || task.state === "failed" ||
    report?.outcome === "blocked" || report?.outcome === "failed";
  const complete = report?.outcome === "completed" || task.state === "done";
  const statusTone: BadgeTone = attention ? "danger" : complete ? "success" : task.state === "working" ? "info" : "neutral";
  return (
    <li className="min-w-0" data-task-id={task.id}>
      <div className="flex flex-col gap-1 px-3 py-2.5">
        <div className="flex min-w-0 items-center flex-wrap gap-2">
          <strong className="text-text-strong [overflow-wrap:anywhere]">{agentDisplayName(task.agent)}</strong>
          <span className="text-text-dim text-meta">{borrowed ? t("Shared with FAP") : fap ? t("Background") : t("Terminal")}</span>
          <span className={badgeClasses("fap-task-status max-w-full [&.fap-task-status]:whitespace-normal [&.fap-task-status]:shrink [overflow-wrap:anywhere]", { tone: statusTone })}>
            {taskStatus(task, t)}
          </span>
          <div className="flex flex-wrap gap-2 ml-auto">
            {actions.stop && canStop(task) && !actions.failed.has(task.id) && !stopping && (
              <button type="button" className={control} onClick={() => actions.request(task.id)} disabled={actions.busy}>
                {stopLabel}
              </button>
            )}
            {target && (
              <button type="button" className={control} onClick={() => actions.open(task)} disabled={actions.busy} title={target}>
                {actions.opening === task.id ? t("Opening…") : fap ? t("Open agent") : t("Open pane")}
                <ArrowUpRight aria-hidden="true" size={14} />
              </button>
            )}
          </div>
        </div>
        <div className="text-text-dim font-mono text-meta truncate" title={task.id}>
          {task.from} {target && <>→ {target}</>} · {task.id}
        </div>
        {fap && task.surface && <div className="text-meta text-text-dim [overflow-wrap:anywhere]">{task.surface}{task.permission && <> · {task.permission}</>}</div>}
        {actions.failed.has(task.id) && <p role="alert" className="m-0 text-meta text-status-blocked">{t("The change was not confirmed. Refresh to check this task.")}</p>}
        {stopping && actions.stop && (
          <div className="flex flex-wrap items-center gap-2 mt-1 text-meta">
            <span className="flex-auto">{borrowed ? t("Return control to the terminal? Work already sent may continue.") : !fap ? t("Stop waiting for this task? The agent and its tab will stay open.")
              : t("Remove this request from the queue or interrupt it if running? The conversation will stay open.")}</span>
            <button type="button" className={control} disabled={actions.busy} onClick={() => actions.request(null)}>{t("Cancel")}</button>
            <button type="button" className={cn(control, "btn-danger")} disabled={actions.busy} onClick={() => actions.stop?.(task)}>{stopLabel}</button>
          </div>
        )}
        {report && (
          <details className="min-w-0 text-sm">
            <summary className="text-accent cursor-pointer text-meta py-1">{t("View worker report")}</summary>
            <div className="max-h-56 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-sm bg-surface-well p-2">
              <p className="my-1">{report.summary}</p>
              {report.artifacts.map((path, index) => <code className="block text-text-dim" key={index}>{path}</code>)}
            </div>
          </details>
        )}
      </div>
      {children.length > 0 && (
        <ul className="flex flex-col divide-y divide-border-hairline list-none m-0 mb-2 ml-3 pl-2 border-l border-border-hairline-active">
          {children.map(child => <TaskBranch key={child.task.id} node={child} actions={actions} />)}
        </ul>
      )}
    </li>
  );
}

/** A list is a journal snapshot. Reading a live background job refreshes that one result on the host. */
async function currentTasks(client: OvisClient, workspaceId: string, signal: AbortSignal) {
  const tasks = (await client.tasks.list({ signal })).filter(task => task.workspaceId === workspaceId);
  const active = tasks.filter(task => task.backend === "fap" && task.threadId && !task.report
    && ["opening", "accepted", "working", "sent", "unknown"].includes(task.state));
  const updates = new Map<string, NativeTask>();
  // Bound outstanding reads, even after the host recovers a full journal.
  for (let at = 0; at < active.length && !signal.aborted; at += 4) {
    await Promise.all(active.slice(at, at + 4).map(async task => {
      const next = await client.tasks.read(task.id, { signal });
      if (!sameTask(task, next)) throw new Error("Task changed");
      updates.set(task.id, next);
    }));
  }
  return tasks.map(task => updates.get(task.id) ?? task);
}

/** The caller supplies only a selected local workspace. A watch-only viewer never reads the private task journal. */
export function FapTaskTree(props: FapTaskTreeProps) {
  const t = useT();
  if (props.readOnly || !props.workspaceId || !props.bootId) {
    return <p className="p-3 text-text-dim text-sm" role="status">{t("No permission on the PC")}</p>;
  }
  return <WorkspaceTasks key={JSON.stringify([props.bootId, props.workspaceId, props.owner])} {...props} />;
}

function WorkspaceTasks({ workspaceId, transport = getTransport(), owner, onThreadChange, onOpenPane }: FapTaskTreeProps) {
  const t = useT();
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<{ transport: Transport; tasks: NativeTask[] }>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<"open" | "pane" | "list" | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<string>>(new Set());
  const active = useRef<{ client: OvisClient; signal: AbortSignal; posting: boolean } | null>(null);

  useEffect(() => {
    const client = createWebOvisClient(transport);
    const controller = new AbortController();
    const signal = controller.signal;
    active.current = { client, signal, posting: false };
    setLoading(true);
    setFailed(null);
    setOpening(null);
    setConfirming(null);
    setStopping(false);
    setUnconfirmed(new Set());
    void currentTasks(client, workspaceId, signal).then(tasks => {
      if (signal.aborted) return;
      setData({ transport, tasks });
      setLoading(false);
    }, () => {
      if (signal.aborted) return;
      setData(undefined);
      setFailed("list");
      setLoading(false);
    });
    return () => {
      active.current = null;
      controller.abort();
      void client.close();
    };
  }, [workspaceId, transport, attempt]);

  const stop = async (task: NativeTask) => {
    const current = active.current;
    if (!current || current.posting || !owner || !canStop(task) || task.id !== confirming || task.workspaceId !== workspaceId
        || loading || opening !== null || unconfirmed.has(task.id)) return;
    current.posting = true;
    setStopping(true);
    const { client, signal } = current;
    try {
      const now = await client.tasks.read(task.id, { signal });
      if (signal.aborted) return;
      if (!sameTask(task, now) || now.state !== task.state || !canStop(now)) {
        setAttempt(value => value + 1);
        return;
      }
      // The host checks the original worker and turn again. Never replay an uncertain write.
      const next = await client.tasks.cancel(task.id, { by: task.from, backend: task.backend ?? "native", signal });
      if (signal.aborted) return;
      if (!sameTask(task, next)) throw new Error("Task changed");
      setData(prev => prev && { ...prev, tasks: prev.tasks.map(row => row.id === task.id ? next : row) });
      if (next.state === "unknown" || canStop(next)) setUnconfirmed(prev => new Set(prev).add(task.id));
    } catch {
      if (!signal.aborted) setUnconfirmed(prev => new Set(prev).add(task.id));
    } finally {
      current.posting = false;
      if (!signal.aborted) {
        setConfirming(null);
        setStopping(false);
      }
    }
  };

  const open = async (task: NativeTask) => {
    const current = active.current;
    if (!current || loading || opening !== null || current.posting) return;
    if (task.backend !== "fap") {
      setFailed(task.to && onOpenPane(task.to) ? null : "pane");
      return;
    }
    if (!task.threadId || !task.hostId || !FAP_WHOLE_THREAD.test(task.threadId)) {
      setFailed("open");
      return;
    }
    setOpening(task.id);
    setFailed(null);
    try {
      // A thread ID only names a conversation on the host that issued it.
      const link = current.client.fapLink(undefined, "read");
      const greeting = await link.hello(current.signal).finally(() => { void link.close(); });
      if (current.signal.aborted) return;
      if (task.hostId !== greeting.host_id || !greeting.ops.includes("thread_read")) {
        setFailed("open");
        return;
      }
      onThreadChange(task.threadId, task.agent, agentDisplayName(task.agent));
    } catch {
      if (!current.signal.aborted) setFailed("open");
    } finally {
      if (!current.signal.aborted) setOpening(null);
    }
  };

  const tasks = data?.transport === transport ? data.tasks : [];
  const actions: Actions = {
    busy: loading || opening !== null || stopping, opening, confirming, failed: unconfirmed, request: setConfirming,
    open: task => { void open(task); }, stop: owner ? task => { void stop(task); } : undefined,
  };
  return (
    <section aria-label={t("Delegated tasks")} className="flex flex-col min-h-0 h-full min-w-0 text-sm text-text bg-bg">
      <header className="flex items-center justify-between gap-2 bg-panel px-3 py-2 border-b border-border-hairline">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-text-strong m-0">
          <span>{t("Delegated tasks")}</span>
          {!loading && tasks.length > 0 && <span className={badgeClasses("font-mono tabular-nums", { tone: "neutral" })}>{tasks.length}</span>}
        </h2>
        <button type="button" className={control} disabled={actions.busy} onClick={() => setAttempt(value => value + 1)}>
          <RefreshCw aria-hidden="true" size={14} />{t("Refresh")}
        </button>
      </header>
      <div className="min-h-0 overflow-y-auto p-3">
        {failed && <p role="alert" className="rounded-md border border-[color-mix(in_srgb,var(--status-blocked)_28%,transparent)] bg-danger-tint p-2.5 text-danger-text">
          {failed === "pane" ? t("Worker terminal unavailable") :
            failed === "open" ? t("This agent is unavailable on the current host.") : t("Refresh and try again.")}
        </p>}
        {loading && <p role="status" className="text-text-dim">{t("Loading…")}</p>}
        {!loading && !failed && !tasks.length && <p role="status" className="text-text-dim">{t("No delegated tasks in this workspace.")}</p>}
        {!!tasks.length && (
          <UiFrame className="max-w-[760px]">
            <UiFramePanel className="overflow-hidden">
              <ul aria-busy={loading} className="flex flex-col divide-y divide-border-hairline list-none m-0 p-0">
                {branches(tasks).map(node => <TaskBranch key={node.task.id} node={node} actions={actions} />)}
              </ul>
            </UiFramePanel>
          </UiFrame>
        )}
      </div>
    </section>
  );
}
