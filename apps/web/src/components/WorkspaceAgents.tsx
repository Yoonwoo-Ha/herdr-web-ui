import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, CornerDownRight, Send } from "lucide-react";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import { nestHelpers, sidebarAgents } from "../../../../packages/protocol/agent-roster.ts";
import { TASK_PATH, TASK_AGENTS, type TaskAgent } from "../../../../packages/protocol/native-task.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { createWebOvisClient, type LiveSession, type OvisClient } from "../lib/fap/link.ts";
import { useT } from "../lib/i18n.ts";
import { useRosterSnapshot } from "../lib/rosterStore.ts";
import type { Transport } from "../lib/transport.ts";
import { badgeClasses, type BadgeTone } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

interface Props {
  snapshot: SessionSnapshot;
  workspace: string;
  from: string;
  owner: boolean;
  transport?: Transport | undefined;
  onOpen: (id: string) => boolean;
  onAssigned: () => void;
}

const action = "btn shrink-0 gap-1 px-2 text-xs";
const ready = (status: string) => status === "idle" || status === "done";
const supported = (name: string | null): name is TaskAgent => TASK_AGENTS.some(agent => agent === name);
function agentStatusTone(status: string | undefined): BadgeTone {
  if (status === "working" || status === "waiting") return "info";
  if (status === "done") return "success";
  if (status === "blocked" || status === "failed") return "danger";
  return "neutral";
}

/** Opening the directory uses only the live roster. Resolve the conversation when a person selects a worker. */
export function WorkspaceAgents({ snapshot, workspace, from, owner, transport, onOpen, onAssigned }: Props) {
  const t = useT();
  const [choosing, setChoosing] = useState<string>();
  const [selected, setSelected] = useState<LiveSession>();
  const [draft, setDraft] = useState("");
  const [track, setTrack] = useState(false);
  const [supportedHere, setSupportedHere] = useState(false);
  const [alert, setAlert] = useState<string>();
  const [busy, setBusy] = useState(false);
  const request = useRef<{ client: OvisClient; stop: AbortController; key?: string } | null>(null);
  const live = useRosterSnapshot("local", snapshot, true);
  const rows = nestHelpers(sidebarAgents(live).filter(row => row.workspace.workspace_id === workspace));
  const clear = () => {
    const previous = request.current;
    request.current = null;
    previous?.stop.abort();
    void previous?.client.close();
  };
  useEffect(() => clear, []);
  const select = async (id: string, terminal: string) => {
    if (!owner || busy) return;
    clear();
    setChoosing(id); setDraft(""); setTrack(false); setAlert(undefined); setSelected(undefined);
    const client = createWebOvisClient(transport);
    const stop = new AbortController();
    const { signal } = stop;
    request.current = { client, stop };
    try {
      const [sessions, canBorrow] = await Promise.all([
        client.sessions.list({ signal }),
        client.transport.fetch(TASK_PATH + "?borrow=1", { signal, cache: "no-store" })
          .then(async response => response.ok && (await response.json() as { available?: boolean }).available === true)
          .catch(() => false),
      ]);
      if (signal.aborted) return;
      const worker = sessions.find(row => row.paneId === id && row.terminalId === terminal && row.workspaceId === workspace);
      if (!worker?.target || !supported(worker.agent) || !ready(worker.status)) {
        setAlert(t("Check the selected conversation in Terminal.")); return;
      }
      setSupportedHere(canBorrow && worker.agent !== "pi");
      setSelected(worker);
    } catch {
      if (!signal.aborted) setAlert(t("Refresh and try again."));
    }
  };
  const assign = async () => {
    const current = request.current;
    if (!owner || busy || !current || !selected?.target || !supported(selected.agent) || !draft.trim()) return;
    const worker = rows.find(row => row.pane.pane_id === selected.paneId);
    if (worker?.pane.terminal_id !== selected.terminalId || !ready(worker.pane.agent_status)) {
      setAlert(t("Check the selected conversation in Terminal.")); return;
    }
    setBusy(true);
    setAlert(undefined);
    current.key ??= crypto.randomUUID();
    try {
      await current.client.tasks.assign({
        from, agent: selected.agent, prompt: draft.trim(), key: current.key, to: selected.paneId, target: selected.target,
        ...(track && supportedHere && { borrow: "full-access" as const }), signal: current.stop.signal,
      });
      if (!current.stop.signal.aborted) onAssigned();
    } catch {
      if (!current.stop.signal.aborted) setAlert(t("The change was not confirmed. Refresh to check this task."));
    } finally {
      if (!current.stop.signal.aborted) setBusy(false);
    }
  };
  if (!rows.length) return null;
  return (
    <section className="flex flex-col max-w-[760px] w-full" data-testid="workspace-agents">
      <UiFrame>
        <div className="flex items-center justify-between gap-2 px-[var(--space-2)] py-[var(--space-1)]">
          <h2 className="m-0 text-meta font-semibold text-text-dim">{t("Agents in this workspace")}</h2>
          <span className={badgeClasses("font-mono tabular-nums", { tone: "neutral" })}>{rows.length}</span>
        </div>
        <UiFramePanel className="overflow-hidden divide-y divide-border-hairline">
          {rows.map(({ pane, agentLabel, canonicalAgent: kind }) => {
            const id = pane.pane_id;
            const terminal = pane.terminal_id;
            const name = agentDisplayName(kind ?? "");
            const child = rows.some(row => row.pane.pane_id === pane.parent_pane_id);
            return <div className={cn("flex flex-wrap items-center gap-2 px-3 py-2", child && "pl-7")} key={id}>
              {child && <CornerDownRight size={14} className="text-text-dim" aria-hidden="true" />}
              <button type="button" className="flex min-w-0 flex-1 items-center gap-1 border-0 bg-transparent p-0 text-text-strong text-left hover-fine:hover:underline cursor-pointer"
                onClick={() => onOpen(id)} disabled={busy}>
                <span className="truncate">{agentLabel && agentLabel !== name ? name + " · " + agentLabel : name}</span>
                <ArrowUpRight size={14} className="shrink-0 text-text-dim" aria-hidden="true" />
              </button>
              <span className={badgeClasses(undefined, { tone: id === from ? "accent" : agentStatusTone(pane.agent_status) })}>
                {id === from ? t("Current tab") : pane.agent_status}
              </span>
              {owner && supported(kind) && from !== id && terminal && <button className={action} type="button" disabled={busy || !ready(pane.agent_status)}
                onClick={() => void select(id, terminal)}>{t("Assign task")}</button>}
              {choosing === id && <div className="flex flex-col gap-2 basis-full min-w-0 pt-1">
                {selected && <>
                  <textarea rows={2} aria-label={t("Task instructions")} placeholder={t("Task instructions")} maxLength={19000}
                    className="input h-auto min-h-[4rem] w-full py-2 text-sm resize-y"
                    value={draft} disabled={busy || !!request.current?.key} onChange={event => setDraft(event.target.value)} />
                  {supportedHere && <label className="flex items-start gap-2 text-meta text-text-dim">
                    <input type="checkbox" checked={track} disabled={busy || !!request.current?.key} onChange={event => setTrack(event.target.checked)} />
                    {t("Track this task with FAP. Allow the full access ceiling and keep this tab’s permissions.")}
                  </label>}
                </>}
                {alert ? <span role="alert" className="text-danger-text text-meta">{alert}</span> : !selected && <span role="status" className="text-meta text-text-dim">{t("Loading…")}</span>}
                <div className="flex justify-end gap-2">
                  <button className={action} type="button" disabled={busy} onClick={() => { clear(); setChoosing(undefined); }}>{t("Cancel")}</button>
                  {selected && <button type="button" className={cn(action, "btn-primary")} disabled={busy || !draft.trim()} onClick={() => void assign()}>
                    <Send size={13} aria-hidden="true" />{busy ? t("Sending…") : t("Send task")}
                  </button>}
                </div>
              </div>}
            </div>;
          })}
        </UiFramePanel>
      </UiFrame>
    </section>
  );
}
