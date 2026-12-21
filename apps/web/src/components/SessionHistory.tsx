/**
 * A row whose resume syntax is not verified is listed with no button. A Claude row is the session in the
 * store of the pane the list was asked for from (`sourcePaneId`): its Resume goes to POST
 * /api/sessions/resume, which starts it in that store or names the pane already showing it there;
 * a store that changed since the list is read again with its rows held in place and the focus kept
 * on the row that asked, and a bridge that gives no source (an older one, or a store it cannot
 * choose again) offers no Resume rather than one in another store.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { X } from "lucide-react";
import { AgentPicker } from "./AgentPicker.tsx";
import type { AgentKind, HerdrPane, SessionHistoryAgent, SessionHistoryResponse, SessionHistoryRow, TabCreated, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { ApiError, routeMissing } from "@ovis/sdk/host";
import { useLocale, useT } from "../lib/i18n.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { claudeResumeRequest, inFlightGuard, paneShowingRow, recentlyResumedPane, resumeTabRequest, rowKey, rowStore, sessionHistoryAgent, sessionHistorySourcePane, sessionRowTime, standingResume, type RecentResume } from "../lib/sessionHistory.ts";
import { readSessionHistory } from "../lib/sessionHistoryRetry.ts";
import { focusInOtherModal, nativeModalOver } from "../lib/useFocusTrap.ts";
import { Button } from "./ui/Button.tsx";
import { UiBadge } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

export interface SessionHistoryProps {
  paused?: boolean;
  workspace: WorkspaceInfo;
  machineName?: string | undefined;
  panes: readonly HerdrPane[];
  agent: SessionHistoryAgent;
  sourcePaneId?: string | null;
  askingPaneId?: string | null;
  selectedPaneId?: string | null;
  recent?: readonly RecentResume[];
  onClose: () => void;
  /** browser selection only: herdr's focus stays where it is */
  onSelectPane: (paneId: string, view?: "terminal") => void;
  onResumed: (opened: TabCreated, session: { agent: SessionHistoryAgent; id: string; store: string }) => void;
}

const said = (reason: unknown): string => reason instanceof ApiError ? reason.detail : reason instanceof Error ? reason.message : String(reason);

const NO_RECENT: readonly RecentResume[] = [];

interface ResumeCheck {
  scope: string;
  agent: SessionHistoryAgent;
  row: SessionHistoryRow;
  pane: string;
  terminal?: string;
  closed?: boolean;
  detail?: string | undefined;
}

export function SessionHistory({ paused = false, workspace, machineName, panes, agent: firstAgent, sourcePaneId: firstSourcePaneId = null, askingPaneId = firstSourcePaneId, selectedPaneId = null, recent = NO_RECENT, onClose, onSelectPane, onResumed }: SessionHistoryProps) {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const machineId = useMachineId();
  const { createTab, fetchAgentKinds, fetchSessionHistory, resumeSession } = useMachineApi();
  const [agent, setAgent] = useState<SessionHistoryAgent>(firstAgent);
  const sourcePaneId = sessionHistorySourcePane(agent, panes, { workspaceId: workspace.workspace_id, askingPaneId, selectedPaneId });
  const [kinds, setKinds] = useState<AgentKind[]>([]);
  const [answer, setAnswer] = useState<SessionHistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scope = JSON.stringify([machineId, workspace.workspace_id]);
  const [checks, setChecks] = useState<ResumeCheck[]>([]);
  // A newly created pane may lag the receipt. Only a previously observed terminal can
  // disappear from the roster. A reused pane ID never carries the old shortcut.
  useLayoutEffect(() => {
    if (!checks.length) return;
    const next = checks.flatMap((check): ResumeCheck[] => {
      if (check.scope !== scope) return [check];
      if (paneShowingRow(panes, workspace.workspace_id, check.agent, check.row)) return [];
      if (check.closed) return [check];
      const pane = panes.find(candidate => candidate.pane_id === check.pane && candidate.workspace_id === workspace.workspace_id);
      if (check.terminal !== undefined && pane?.terminal_id !== check.terminal) return [{ ...check, closed: true }];
      if (pane && check.terminal === undefined) return [{ ...check, terminal: pane.terminal_id }];
      return [check];
    });
    if (next.length !== checks.length || next.some((item, index) => item !== checks[index])) setChecks(next);
  }, [checks, panes, scope, workspace.workspace_id]);
  const [busyRetry, setBusyRetry] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [relisted, setRelisted] = useState(false);
  const [relisting, setRelisting] = useState(false);
  const keepRows = useRef(false);
  const refocus = useRef<string | null>(null);
  const guard = useRef(inFlightGuard());
  const refusal = useCallback((reason: unknown): string => {
    if (routeMissing(reason)) return t("This PC's bridge does not offer this yet");
    if (reason instanceof ApiError && reason.code === "claude_store_unknown") return t("Which Claude store this pane uses can't be told, so its sessions aren't listed. Check that one Claude runs in this pane and its store folder exists, then open the list again.");
    if (reason instanceof ApiError && reason.code === "launch_unsupported") return t("This PC can't start this session in the store it was listed from");
    if (reason instanceof ApiError && reason.code === "stale_source") return t("The source pane or its Claude store changed. Open the list again.");
    if (reason instanceof ApiError && reason.code === "launch_store_changed") return t("A shell startup file set another Claude store, so the new tab was closed.");
    if (reason instanceof ApiError && reason.code === "launch_store_unknown") return t("The new tab's Claude store couldn't be confirmed, so the tab was closed.");
    if (reason instanceof ApiError && reason.code === "resume_timed_out") return t("Resuming took too long, so it was stopped. A tab it started will be closed. Try again.");
    if (reason instanceof ApiError && reason.code === "resume_in_progress") return t("This session is still being resumed. Try again in a moment.");
    return said(reason);
  }, [t]);
  const surface = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const placed = useRef<HTMLElement | null>(null);
  const setPicker = useCallback((node: HTMLButtonElement | null) => {
    picker.current = node;
    if (node !== null && placed.current === null) placed.current = node;
  }, []);
  useLayoutEffect(() => {
    if (paused) return;
    const frame = window.requestAnimationFrame(() => {
      if (nativeModalOver(surface.current) || focusInOtherModal(surface.current)) return;
      const again = refocus.current;
      refocus.current = null;
      const row = again === null ? null : list.current?.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(again)}"] button:not(:disabled)`);
      if (row) { row.focus(); placed.current = row; return; }
      const active = document.activeElement;
      if (surface.current?.contains(active) && active !== placed.current) return;
      if (picker.current?.getAttribute("aria-expanded") === "true") return;
      const target = list.current?.querySelector<HTMLElement>("button:not(:disabled)") ?? picker.current;
      target?.focus();
      placed.current = target ?? null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [answer, paused]);
  useEffect(() => {
    let cancelled = false;
    fetchAgentKinds().then((next) => { if (!cancelled) setKinds(next); }, () => { /* the first agent alone is offered */ });
    return () => { cancelled = true; };
  }, [fetchAgentKinds]);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    if (!keepRows.current) setAnswer(null);
    keepRows.current = false;
    setError(null);
    setBusyRetry(false);
    readSessionHistory(() => fetchSessionHistory(workspace.workspace_id, agent, sourcePaneId), agent, { signal: controller.signal }).then(
      (listing) => { if (!cancelled) { setAnswer(listing); setRelisting(false); } },
      (reason: unknown) => { if (!cancelled) {
        setAnswer(null);
        setError(refusal(reason));
        setBusyRetry(agent === "pi" && reason instanceof ApiError && reason.status === 503 && reason.code === "session_history_busy");
        setRelisting(false);
      } },
    );
    return () => { cancelled = true; controller.abort(); };
  }, [agent, fetchSessionHistory, reload, sourcePaneId, refusal, workspace.workspace_id]);
  useEffect(() => { setRelisted(false); }, [agent]);
  const options = useMemo(() => {
    const listed = kinds.flatMap((kind) => { const named = sessionHistoryAgent(kind.kind); return named === null ? [] : [{ kind: named, label: kind.label }]; });
    return listed.some((option) => option.kind === firstAgent) ? listed : [{ kind: firstAgent, label: firstAgent }, ...listed];
  }, [firstAgent, kinds]);
  const agentLabel = options.find((option) => option.kind === agent)?.label ?? agent;
  const now = useMemo(() => Date.now(), [answer]);
  const failed = (row: SessionHistoryRow, reason: unknown): void => {
    setPending(null);
    // the pane's Claude is on another store now, or gone: its rows are read again, never resumed elsewhere
    if (reason instanceof ApiError && reason.status === 409 && reason.code === "stale_source") {
      keepRows.current = true;
      refocus.current = row.id;
      setRelisting(true);
      setRelisted(true);
      setReload((count) => count + 1);
      return;
    }
    setError(refusal(reason));
  };
  const resume = (row: SessionHistoryRow): void => {
    const store = rowStore(row);
    let started: Promise<TabCreated | { opened: string }> | null;
    if (agent === "claude") {
      const request = claudeResumeRequest(row, workspace.workspace_id);
      if (request === null) return;
      started = guard.current.run(() => resumeSession(request).then((answer) => answer.action === "opened" ? { opened: answer.pane_id } : { workspace_id: answer.workspace_id, pane_id: answer.pane_id, agent_started: answer.agent_started, ...(answer.error ? { error: answer.error } : {}) }));
    } else {
      const request = resumeTabRequest(row, workspace.workspace_id, answer?.cwd ?? null);
      if (request === null) return;
      started = guard.current.run(() => createTab(request));
    }
    if (started === null) return;
    setChecks(current => current.filter(check => check.scope !== scope || check.agent !== agent || rowKey(check.row) !== rowKey(row)));
    setPending(rowKey(row));
    setError(null);
    setRelisted(false);
    started.then(
      (opened) => {
        if ("opened" in opened) { setPending(null); onSelectPane(opened.opened); return; }
        if (opened.agent_started !== true) {
          setPending(null);
          setChecks(current => [...current, { scope, agent, row, pane: opened.pane_id, detail: opened.error?.message }]);
          return;
        }
        onResumed(opened, { agent, id: row.id, store });
      },
      (reason: unknown) => failed(row, reason),
    );
  };
  const moveAlongRows = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || !list.current) return;
    const buttons = [...list.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    if (buttons.length === 0) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : event.key === "ArrowDown" ? Math.min(buttons.length - 1, index + 1) : Math.max(0, index - 1);
    event.preventDefault();
    buttons[next]?.focus();
  };
  const rows = answer?.sessions ?? null;
  const momentAgo = Date.now();
  const dialogTitle = t("Earlier sessions · {name}", { name: `${workspace.label} · ${machineName ?? machineId}` });
  return (
    <UiDialog
      open
      onClose={onClose}
      busy={pending !== null}
      surfaceRef={surface}
      initialFocus={paused ? false : picker}
      className="session-modal w-[min(100%,var(--dialog-w))] max-[640px]:w-full [&_:is(.input,.select):focus-visible]:[outline:var(--ring)] [&_:is(.input,.select):focus-visible]:outline-offset-[var(--ring-offset)] [@media(pointer:coarse),(max-width:640px)]:[&_:is(.input,.select,.btn,.icon-button)]:min-h-[var(--touch-target)] [@media(pointer:coarse),(max-width:640px)]:[&_:is(.input,.select,.btn,.icon-button)]:h-[var(--touch-target)] [@media(pointer:coarse),(max-width:640px)]:[&_.icon-button]:min-w-[var(--touch-target)]"
    >
      <UiDialogHeader>
        <UiDialogTitle id={`${id}-title`} title={dialogTitle}>{dialogTitle}</UiDialogTitle>
        <Button variant="icon" aria-label={t("Close session list")} title={t("Close session list")} disabled={pending !== null} onClick={onClose}>
          <X aria-hidden="true" />
        </Button>
      </UiDialogHeader>
      <UiDialogBody>
        <div className="field session-agent mb-4">
          <span className="field-label" id={`${id}-agent`}>{t("Agent")}</span>
          <AgentPicker ref={setPicker} agents={options} value={agent} shell={false} disabled={pending !== null || relisting} labelledBy={`${id}-agent`} onChange={(kind) => setAgent(kind as SessionHistoryAgent)} />
          {answer && <span className="field-hint session-folder">{t("Sessions started in {folder}", { folder: "\u0000" }).split("\u0000").map((part, index) => index === 0 ? <span key="before">{part}</span> : <span key="after"><code className="font-mono [overflow-wrap:anywhere]">{answer.cwd}</code>{part}</span>)}</span>}
        </div>
        {rows === null && !error ? (
          <p className="field-hint" role="status">{t("Reading sessions…")}</p>
        ) : rows && rows.length === 0 ? (
          <p className="field-hint session-empty m-0">{t("No earlier {agent} sessions in this folder. Choose another agent.", { agent: agentLabel })}</p>
        ) : rows && (
          <UiFrame>
            <UiFramePanel className="overflow-hidden">
              <ul ref={list} className="session-list m-0 flex list-none flex-col divide-y divide-border-hairline p-0" aria-label={t("Earlier sessions")} onKeyDown={moveAlongRows}>
                {rows.map((row) => {
                  const key = rowKey(row);
                  const check = checks.find(item => item.scope === scope && item.agent === agent && rowKey(item.row) === key);
                  const title = row.title ?? row.firstMessage ?? row.id;
                  const detail = row.title !== null ? row.firstMessage : null;
                  const when = sessionRowTime(row, now, locale, t);
                  const resumed = standingResume(recent, panes, machineId, workspace.workspace_id, agent, row.id, momentAgo, rowStore(row));
                  const shown = paneShowingRow(panes, workspace.workspace_id, agent, row) ?? recentlyResumedPane(recent, panes, machineId, workspace.workspace_id, agent, row.id, momentAgo, rowStore(row));
                  const withheld = resumed !== undefined && shown === undefined;
                  const resumable = row.resume !== null && row.resume.argv.length > 0;
                  // a Claude row its bridge bound to no store: no Resume that could start it in another
                  const unbound = resumable && agent === "claude" && claudeResumeRequest(row, workspace.workspace_id) === null;
                  return (
                    <li key={key} data-session-id={row.id} className={cn("session-row flex min-h-[var(--row-h)] items-center gap-3 px-3 py-2.5 text-text", pending === key && "is-pending bg-hover")} aria-label={when ? `${title} · ${when.label}` : title}>
                      <span className="session-copy flex min-w-0 flex-auto flex-col gap-1">
                        <span className={cn("session-title line-clamp-2 leading-[var(--lh-base)] text-text-strong [overflow-wrap:anywhere]", row.title === null && row.firstMessage === null ? "session-id font-mono text-meta font-normal" : "text-sm font-medium")}>{title}</span>
                        {check && <span className="session-error text-status-blocked text-xs" role="alert">{check.closed
                          ? t("The terminal opened for this session has closed.")
                          : [t("Ovis couldn't confirm the resume. Check the new terminal before trying again."), check.detail].filter(Boolean).join(" ")}</span>}
                        {detail !== null && <span className="session-detail line-clamp-2 text-meta leading-[var(--lh-base)] text-text-dim [overflow-wrap:anywhere]">{detail}</span>}
                      </span>
                      <span className="session-meta flex flex-none flex-col items-end gap-1">
                        {when && <time className="session-time whitespace-nowrap text-meta tabular-nums text-text-dim" dateTime={row.updatedAt} title={when.title}>{when.label}</time>}
                        {check && !check.closed ? (
                          <Button className="session-action" disabled={pending !== null || relisting} onClick={() => onSelectPane(check.pane, "terminal")}>{t("Open Terminal")}</Button>
                        ) : shown || withheld ? (
                          <span className="session-actions flex items-center gap-2 max-[640px]:flex-col max-[640px]:items-end max-[640px]:gap-1">
                            <UiBadge tone="neutral" className="pill">{t("Already open")}</UiBadge>
                            <Button className="session-action" disabled={pending !== null || relisting || shown === undefined} aria-label={t("Open the pane showing {title}", { title })} onClick={() => { if (shown) onSelectPane(shown.pane_id); }}>{t("Open")}</Button>
                          </span>
                        ) : unbound ? (
                          <UiBadge tone="neutral" className="pill" title={t("This PC can't start this session in the store it was listed from")}>{t("Resume unavailable")}</UiBadge>
                        ) : resumable && (
                          <Button className="session-action" disabled={pending !== null || relisting} aria-label={t("Resume {title}", { title })} onClick={() => resume(row)}>{t("Resume")}</Button>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </UiFramePanel>
          </UiFrame>
        )}
        {/* one line kept under the rows, so none of them moves when it speaks: Resuming, Reading again, why it was read again */}
        {rows && rows.length > 0 && <p className="field-hint session-status min-h-[calc(var(--fs-xs)*var(--lh-base))]" role="status">{pending !== null ? t("Resuming…") : relisting ? t("Reading sessions…") : relisted ? t("Claude's store changed; the list was read again.") : null}</p>}
        {error && <p className="field-hint session-error text-status-blocked [overflow-wrap:anywhere]" role={busyRetry ? "status" : "alert"}>{error}</p>}
      </UiDialogBody>
      <UiDialogFooter>
        {busyRetry && <Button onClick={() => setReload((count) => count + 1)}>{t("Retry")}</Button>}
        <Button variant="ghost" disabled={pending !== null} onClick={onClose}>{t("Cancel")}</Button>
      </UiDialogFooter>
    </UiDialog>
  );
}
