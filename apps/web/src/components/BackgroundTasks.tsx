import { Fragment, useCallback, useContext, useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Circle, CircleAlert, CircleCheck, CircleDot, CircleMinus, CircleSlash, CircleX, Layers, ListChecks, Workflow, type LucideProps } from "lucide-react";

import "./BackgroundTasks.css";

import { BackgroundAgentDetail } from "./BackgroundAgentDetail.tsx";
import { badgeClasses, type BadgeTone } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { MENU_HEADING_CLS } from "./ui/menuClasses.ts";
import { UiMeterBar } from "./ui/Meter.tsx";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { clockOffsetMs, endedSummary, formatElapsed, runGoing, spanMs } from "../lib/omoTasks.ts";
import { formatTokens } from "../lib/compose.ts";
import { planWaves } from "../lib/plan.ts";
import { useT } from "../lib/i18n.ts";
import { modelText } from "../lib/modelName.ts";
import { useLiveElapsedRef } from "../lib/liveClock.ts";
import { useVisibleAnimation } from "../lib/visibleAnimation.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import type { AgentStatus, OmoRun, OmoRunNode, OmoTask, PlanStep, PlanSummary } from "../../../../packages/protocol/protocol.ts";

const POLL_MS = 3000;

function LiveTaskElapsed({ startMs }: { startMs: number }) {
  const ref = useLiveElapsedRef(startMs, formatElapsed);
  return <span ref={ref} />;
}

function elapsedMeta(startedAt: string | null, endedAt: string | null, running: boolean, offset: number): ReactNode {
  if (running) {
    const start = startedAt === null ? NaN : Date.parse(startedAt) - offset;
    return Number.isFinite(start) ? <LiveTaskElapsed startMs={start} /> : null;
  }
  const elapsed = spanMs(startedAt, endedAt, false, 0);
  return elapsed === null ? null : formatElapsed(elapsed);
}

function joinMeta(items: readonly ReactNode[]): ReactNode[] {
  return items.filter((item) => item !== null).map((item, index) => <Fragment key={index}>{index > 0 && " · "}{item}</Fragment>);
}

const ICONS: Record<OmoTask["status"], ComponentType<LucideProps>> = {
  running: CircleDot, completed: CircleCheck, failed: CircleX, cancelled: CircleSlash, lost: CircleAlert, ended: CircleMinus,
};
const STEP_ICONS: Record<PlanStep["status"], ComponentType<LucideProps>> = { pending: Circle, in_progress: CircleDot, completed: CircleCheck };
const NODE_ICONS: Record<OmoRunNode["state"], ComponentType<LucideProps>> = {
  pending: Circle, scheduled: Circle, running: CircleDot, blocked: CircleAlert, completed: CircleCheck, failed: CircleX, skipped: CircleSlash, cancelled: CircleSlash,
};

/**
 * The status line's one chip for what the agent works through besides its answer: the plan it
 * keeps (Claude Code's task list, Codex's checklist: `plan`, read again while open) and its
 * background tasks. A Claude Code, OpenCode, pi or agy pane's tasks are its subagents or background tasks (`subagents`).
 */
export function BackgroundTasks({ paneId, count, omo, subagents = false, plan = null, agentStatus, backgroundWait = false }: { paneId: string; count: number; omo: boolean; subagents?: boolean; plan?: PlanSummary | null; agentStatus?: AgentStatus | undefined; backgroundWait?: boolean }) {
  const t = useT();
  const { fetchPaneOmoActivity, fetchPanePlan } = useMachineApi();
  const machineId = useMachineId();
  const [open, setOpen] = useState(false);
  const paneShown = useContext(PaneShownContext);
  const [detail, setDetail] = useState<{ task: OmoTask; key: string } | null>(null);
  const detailUp = useRef(false);
  detailUp.current = detail !== null;
  const closeDetail = useCallback(() => setDetail(null), []);
  usePhoneSheetBack(() => setOpen(false), open && paneShown && detail === null);
  useEffect(() => { if (!paneShown) setOpen(false); }, [paneShown]);
  useEffect(() => { if (!open) setDetail(null); }, [open]);
  useEffect(() => { setDetail(null); }, [paneId, machineId]);
  const [seen, setSeen] = useState(count > 0 || backgroundWait);
  useEffect(() => { if (count > 0 || backgroundWait) setSeen(true); }, [count, backgroundWait]);
  useEffect(() => {
    if (!subagents || count > 0) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The server answers within a second with what it knows, so a pane whose session it is still
    // looking for reads as having none: an empty answer is asked again a few times. Agents that
    // ended before that are told by nothing else, as the count changes only for running ones.
    const ask = (left: number): void => {
      const again = (): void => { if (alive && left > 0) timer = setTimeout(() => ask(left - 1), POLL_MS); };
      fetchPaneOmoActivity(paneId).then((found) => { if (!alive) return; if (found.tasks.length > 0) setSeen(true); else again(); }, again);
    };
    ask(3);
    return () => { alive = false; clearTimeout(timer); };
  }, [subagents, paneId, count]);
  const [tasks, setTasks] = useState<OmoTask[] | null>(null);
  const [runs, setRuns] = useState<OmoRun[]>([]);
  const [moreRunning, setMoreRunning] = useState(0);
  const [failed, setFailed] = useState(false);
  const [offset, setOffset] = useState(0);
  const [showEnded, setShowEnded] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const endedId = useId();
  useEffect(() => { if (!open) setShowEnded(false); }, [open]);

  const tasksShown = count > 0 || backgroundWait || seen || omo;
  useEffect(() => {
    if (!open || !tasksShown) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (): Promise<void> => {
      try {
        const next = await fetchPaneOmoActivity(paneId);
        if (!alive) return;
        const received = Date.now();
        setTasks(next.tasks); setRuns(next.runs); setMoreRunning(next.moreRunning); setFailed(false); setOffset(clockOffsetMs(next.serverTime, received));
      } catch {
        if (alive) setFailed(true);
      }
      if (!alive) return;
      timer = setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => { alive = false; clearTimeout(timer); };
  }, [open, tasksShown, paneId, fetchPaneOmoActivity]);

  const [steps, setSteps] = useState<PlanStep[] | null | undefined>(undefined);
  const [planFailed, setPlanFailed] = useState(false);
  const planShown = plan !== null;
  useEffect(() => {
    if (!open || !planShown) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setSteps(undefined);
    const load = async (): Promise<void> => {
      try {
        const next = await fetchPanePlan(paneId);
        if (!alive) return;
        const received = Date.now();
        setSteps(next.steps); setPlanFailed(false); setOffset(clockOffsetMs(next.serverTime, received));
      } catch {
        if (alive) setPlanFailed(true);
      }
      if (alive) timer = setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => { alive = false; clearTimeout(timer); };
  }, [open, planShown, paneId, fetchPanePlan]);

  const running = tasks?.filter((task) => task.status === "running") ?? [];
  const ended = tasks?.filter((task) => task.status !== "running") ?? [];
  const words: Record<OmoTask["status"], string> = {
    running: t("running"), completed: t("done"), failed: t("failed"), cancelled: t("cancelled"), lost: t("lost"), ended: t("ended"),
  };

  const PULSE_ANIM = "animate-[pulse_var(--dur-pulse)_var(--ease-pulse)_infinite] [animation-play-state:var(--visible-animation-state,running)] motion-reduce:animate-none [[hidden]_&]:[animation-play-state:paused] [.pane-frame.is-hidden_&]:[animation-play-state:paused]";

  const taskIconClass = (status: OmoTask["status"]): string => cn(
    "bg-task-icon",
    status === "running" && `text-status-working ${PULSE_ANIM}`,
    status === "completed" && "text-status-done",
    (status === "failed" || status === "lost") && "text-status-blocked",
  );

  const row = (task: OmoTask, key: string) => {
    const Icon = ICONS[task.status];
    const meta = joinMeta([
      task.status !== "running" && task.status !== "completed" ? words[task.status] : null,
      task.category, modelText(task.model), elapsedMeta(task.started_at, task.ended_at, task.status === "running", offset),
      task.turns === null ? null : t(task.turns === 1 ? "{n} turn" : "{n} turns", { n: task.turns }),
      task.tool_calls === null ? null : t(task.tool_calls === 1 ? "{n} tool call" : "{n} tool calls", { n: task.tool_calls }),
      task.tokens === null ? null : t("{n} tokens", { n: formatTokens(task.tokens) }),
    ]);
    const main = <span className="bg-task-main">
      <span className="bg-task-title">{task.title}<span className="sr-only"> ({words[task.status]})</span></span>
      {meta.length > 0 && <span title={task.model ?? undefined} className="bg-task-meta">{meta}</span>}
    </span>;
    if (task.status === "running") {
      return <li key={key} className={`bg-task is-${task.status} is-openable`}>
        <button type="button" className="bg-task-open" aria-haspopup="dialog" aria-expanded={detail?.key === key} onClick={(event) => { event.currentTarget.focus(); setDetail({ task, key }); }}>
          <Icon className={taskIconClass(task.status)} aria-hidden="true" />
          {main}
          <ChevronRight className="bg-task-caret w-[var(--icon-size-sm)] h-[var(--icon-size-sm)] flex-none self-center text-text-dim" aria-hidden="true" />
        </button>
      </li>;
    }
    return <li key={key} className={`bg-task is-${task.status}`}>
      <Icon className={taskIconClass(task.status)} aria-hidden="true" />
      {main}
    </li>;
  };
  // OmO can reuse an id (bash_N) and two cell notices can share a millisecond timestamp: disambiguate duplicate keys.
  const rows = (list: readonly OmoTask[]) => {
    const seenKeys = new Map<string, number>();
    return list.map((task) => {
      const base = `${task.id}\0${task.started_at ?? ""}`;
      const countForBase = seenKeys.get(base) ?? 0;
      seenKeys.set(base, countForBase + 1);
      return row(task, countForBase === 0 ? base : `${base}\0${countForBase}`);
    });
  };

  const nodeWords: Record<OmoRunNode["state"], string> = {
    pending: t("waiting"), scheduled: t("waiting"), running: t("running"), blocked: t("blocked"), completed: t("done"), failed: t("failed"), skipped: t("skipped"), cancelled: t("cancelled"),
  };

  const runView = (run: OmoRun) => {
    const nodes = run.waves.flat();
    const done = nodes.filter((node) => node.state === "completed").length;
    const runningNow = nodes.filter((node) => node.state === "running").length;
    const failedNodes = nodes.filter((node) => node.state === "failed");
    const meta = joinMeta([
      t("{done} of {total} done", { done, total: nodes.length }),
      runningNow > 0 ? t("{n} running", { n: runningNow }) : null,
      failedNodes.length > 0 ? t("{n} failed", { n: failedNodes.length }) : null,
      run.status === "cancelled" ? t("cancelled") : run.status === "paused" ? t("paused") : run.status === "pending" ? t("waiting") : null,
      elapsedMeta(run.started_at, run.ended_at, runGoing(run), offset),
    ]);
    const runIconClass = cn(
      "bg-task-icon",
      run.status === "running" && "text-status-working",
      run.status === "completed" && "text-status-done",
      run.status === "failed" && "text-status-blocked",
    );
    return <li key={run.id} className={`bg-run is-${run.status} px-2 pt-1 pb-2`}>
      <div className="bg-run-head flex items-start gap-2"><Workflow className={runIconClass} aria-hidden="true" /><span className="bg-task-main"><span className="bg-task-title">{run.name}</span><span className="bg-task-meta">{meta}</span></span></div>
      <ol className="bg-run-waves flex flex-col gap-1 mt-1 mb-0 p-0 pl-[calc(var(--icon-size-sm)+var(--space-2))] list-none">{run.waves.map((wave, index) => <li key={index} className="bg-run-wave flex flex-wrap gap-1">
        {wave.map((node) => {
          const Icon = NODE_ICONS[node.state];
          const nodeTone: BadgeTone =
            node.state === "running"
              ? "info"
              : node.state === "failed" || node.state === "blocked"
                ? "danger"
                : node.state === "completed"
                  ? "success"
                  : "neutral";
          return <span key={node.id} className={badgeClasses(`bg-node is-${node.state} max-w-full [&.bg-node]:whitespace-normal [overflow-wrap:anywhere]`, { tone: nodeTone })} title={node.error ?? undefined}><Icon aria-hidden="true" />{node.label}<span className="sr-only"> ({nodeWords[node.state]})</span></span>;
        })}
      </li>)}</ol>
      {failedNodes.filter((node) => node.error !== null).map((node) => <p key={node.id} className="bg-run-error mt-1 mb-0 pl-[calc(var(--icon-size-sm)+var(--space-2))] text-status-blocked text-xs [overflow-wrap:anywhere]">{node.label}: {node.error}</p>)}
    </li>;
  };

  const goingRuns = runs.filter(runGoing);
  const endedRuns = runs.filter((run) => !runGoing(run));
  const summary = endedSummary(tasks ?? [], runs);

  const hasRunningBackground = count > 0 || backgroundWait;
  const hasIncompletePlan = plan !== null && plan.done < plan.total;
  const busy = hasRunningBackground || hasIncompletePlan;
  // Color-code the pill by foreground input availability: blocked (needs approval), working (session busy),
  // background (session idle & ready to type while background tasks run quietly), or idle. A chip with nothing
  // running and no plan step left is idle whatever the agent does: an agent that asks colors no empty chip.
  const pillState = !busy ? "idle"
    : agentStatus === "blocked" ? "blocked"
      : agentStatus === "working" || !hasRunningBackground ? "working"
        : "background";
  const dotRef = useVisibleAnimation((planShown || tasksShown) && pillState === "working" && count > 0);

  useEffect(() => { if (open && !planShown && !tasksShown) setOpen(false); }, [open, planShown, tasksShown]);
  if (!planShown && !tasksShown) return null;
  const tasksLabel = count === 0 ? t("Background tasks") : t(count === 1 ? "{n} background task" : "{n} background tasks", { n: count });
  const planLabel = plan ? t("Plan: {done} of {total} done", { done: plan.done, total: plan.total }) : null;
  const current = plan?.current ? plan.current : null;
  const name = [planLabel, current, tasksShown ? tasksLabel : null].filter((part) => part !== null).join(" · ");
  const stepWords: Record<PlanStep["status"], string> = { pending: t("waiting"), in_progress: t("running"), completed: t("done") };
  const stepRow = (step: PlanStep) => {
    const Icon = STEP_ICONS[step.status];
    const meta = joinMeta([stepWords[step.status], elapsedMeta(step.started_at, step.ended_at, step.status === "in_progress", offset), step.owner]);
    return <li key={step.id} className={`bg-task bg-step is-${step.status}`}>
      <Icon className={cn("bg-task-icon", step.status === "in_progress" && `text-status-working ${PULSE_ANIM}`, step.status === "completed" && "text-status-done")} aria-hidden="true" />
      <span className="bg-task-main">
        <span className={cn("bg-task-title", step.status === "pending" && "text-text-dim")}>{step.label}</span>
        {step.status === "in_progress" && step.active && step.active !== step.label && <span className="bg-step-active text-text text-xs [overflow-wrap:anywhere]">{step.active}</span>}
        <span className="bg-task-meta">{meta}</span>
      </span>
    </li>;
  };
  const surfaceAnchor = open && paneShown ? root.current?.closest<HTMLElement>(".composer-surface") ?? null : null;
  const hasActiveList = goingRuns.length > 0 || running.length > 0;
  return <span className="bg-tasks" ref={root}>
    <UiPopover
      open={open && paneShown}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen && (detailUp.current || document.querySelector('[aria-modal="true"], dialog:modal') !== null)) {
          details.allowPropagation();
          details.cancel();
          return;
        }
        setOpen(nextOpen);
      }}
      onClose={() => setOpen(false)}
    >
      <UiPopoverTrigger
        ref={toggle}
        className={cn(
          "bg-tasks-toggle aria-expanded:text-text-strong",
          !busy && "is-idle",
          pillState === "background" && "bg-hover text-text-dim",
          pillState === "blocked" && "bg-status-blocked-tint text-status-blocked",
        )}
        data-state={pillState}
        aria-label={name}
        title={name}
      >
        {plan && <><ListChecks aria-hidden="true" /><span className="bg-tasks-label">{t("Plan")}</span><span className="bg-tasks-plan tabular-nums" aria-hidden="true">{plan.done}/{plan.total}</span>{current && <span className="bg-tasks-current" aria-hidden="true">{current}</span>}</>}
        {plan && tasksShown && hasRunningBackground && <span className="bg-tasks-sep flex-none self-stretch w-[var(--hairline)] m-1 bg-current opacity-40" aria-hidden="true" />}
        {(!plan || hasRunningBackground) && tasksShown && <>{count > 0 && <span ref={pillState === "working" ? dotRef : undefined} className={cn("bg-tasks-dot flex-none w-[var(--dot-size-sm)] h-[var(--dot-size-sm)] rounded-pill bg-current", pillState === "working" && PULSE_ANIM, pillState === "background" && "opacity-65")} aria-hidden="true" />}<Layers aria-hidden="true" /><span className={`bg-tasks-label${plan ? " is-secondary" : ""}`}>{tasksLabel}</span>{count > 0 && <span className="bg-tasks-count" aria-hidden="true">{count}</span>}</>}
      </UiPopoverTrigger>
      <UiPopoverContent
        id={id}
        anchor={surfaceAnchor ?? undefined}
        side="top"
        align="start"
        sideOffset={8}
        role="dialog"
        aria-live="off"
        aria-label={planShown && tasksShown ? t("Plan and background tasks") : planShown ? t("Plan") : t("Background tasks")}
        className={cn(
          "menu bg-tasks-menu flex flex-col [&.bg-tasks-menu]:shadow-menu static inset-auto p-1 whitespace-normal overflow-y-auto max-h-[max(var(--row-h),min(calc(var(--row-h)*9),var(--available-height,100dvh)))]",
          surfaceAnchor !== null ? "w-[var(--anchor-width)]" : "min-w-[var(--menu-w)]",
        )}
      >
        {planShown && <>
          <div className={MENU_HEADING_CLS}>{t("Plan")}{plan && <span className="bg-plan-progress ml-2 font-normal tracking-normal normal-case tabular-nums">{t("{done} of {total} done", { done: plan.done, total: plan.total })}</span>}</div>
          {plan && plan.total > 0 && (
            <div className="px-2 pb-1.5">
              <UiMeterBar
                value={plan.done}
                min={0}
                max={plan.total}
                size="xs"
                tone={plan.done >= plan.total ? "ok" : "working"}
              />
            </div>
          )}
          {steps === undefined && !planFailed && <p className="bg-tasks-note">{t("Reading the plan…")}</p>}
          {steps === null && <p className="bg-tasks-note">{t("This session keeps no plan right now")}</p>}
          {planFailed && <p className="bg-tasks-note" role="status">{t("Couldn't read the plan. Trying again…")}</p>}
          {steps && steps.length > 0 && <ol className="bg-task-list">{planWaves(steps).flat().map(stepRow)}</ol>}
        </>}
        {planShown && tasksShown && <div className={`${MENU_HEADING_CLS} bg-tasks-heading mt-1 border-t border-border-hairline`}>{t("Background tasks")}</div>}
        {tasksShown && <>
        {tasks === null && !failed && <p className="bg-tasks-note">{t("Loading…")}</p>}
        {failed && tasks === null && <p className="bg-tasks-note">{t("Couldn't load the background tasks")}</p>}
        {failed && tasks !== null && <p className="bg-tasks-note" role="status">{t("Couldn't refresh: this is the list as it last read")}</p>}
        {tasks !== null && tasks.length === 0 && runs.length === 0 && <p className="bg-tasks-note">{t("No background tasks to show yet")}</p>}
        {tasks !== null && !failed && count === 0 && running.length === 0 && goingRuns.length === 0 && summary.ended > 0 && <p className="bg-tasks-note">{t("Nothing running right now")}</p>}
        {goingRuns.length > 0 && <><div className={MENU_HEADING_CLS}>{t("Workflows")}</div><ul className="bg-task-list">{goingRuns.map(runView)}</ul></>}
        {running.length > 0 && <><div className={MENU_HEADING_CLS}>{t("Running")}</div><ul className="bg-task-list">{rows(running)}</ul></>}
        {running.length > 0 && moreRunning > 0 && <p className="bg-tasks-note">{t("{n} more running", { n: moreRunning })}</p>}
        {summary.ended > 0 && <>
          <button
            type="button"
            className={cn(
              "bg-ended-toggle flex items-center gap-1 w-full min-h-[var(--control-h)] pointer-coarse:min-h-[var(--touch-target)] px-2 py-1 bg-transparent border-0 text-text-dim text-meta tabular-nums text-left cursor-pointer hover-fine:hover:text-text aria-expanded:text-text [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] [&_svg]:flex-none",
              hasActiveList && "mt-1 border-t border-border-hairline",
            )}
            aria-expanded={showEnded}
            aria-controls={endedId}
            onClick={() => setShowEnded(!showEnded)}
          >
            {showEnded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
            <span>{t("{n} recently ended", { n: summary.ended })}</span>
            {summary.failed > 0 && <span className="bg-ended-failed text-status-blocked before:content-['·'] before:mr-1 before:text-text-dim">{t("{n} failed", { n: summary.failed })}</span>}
          </button>
          <ul id={endedId} className="bg-task-list" hidden={!showEnded}>{endedRuns.map(runView)}{rows(ended)}</ul>
        </>}
        </>}
      </UiPopoverContent>
    </UiPopover>
    {detail !== null && <BackgroundAgentDetail key={`${machineId}\0${paneId}\0${detail.key}`} paneId={paneId} task={detail.task} onClose={closeDetail} />}
  </span>;
}
