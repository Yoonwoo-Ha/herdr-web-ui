/** What the sidebar's rows share with the other surfaces that list panes: pane titles, the status badges, the folds it keeps, and short names. */
import type { MouseEvent } from "react";
import { Layers, ListChecks, TriangleAlert } from "lucide-react";
import type { AgentStatus, PaneContext, PaneInfo, PlanSummary } from "../../../../packages/protocol/protocol.ts";
import { paneTitle } from "../../../../packages/protocol/notify-policy.ts";
import { knownStatus, STATUS_WORD, type KnownStatus } from "../lib/status.ts";
import { StatusMark } from "./StatusMark.tsx";
import { shortPathTitle, stripPaneChrome, tabTitle } from "../lib/paneName.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { contextLeftPercent, formatTokens } from "../lib/compose.ts";
import { useSettingsSelector } from "../lib/settingsSelectors.ts";
import { cn } from "./ui/cn.ts";

const ROW_BADGE_CLASS = "inline-flex items-center flex-none gap-[var(--space-1)] ml-[var(--space-2)] font-mono text-meta tabular-nums [&_svg]:w-[var(--space-3)] [&_svg]:h-[var(--space-3)]";

export const worktreeCollapsedKey = (machineId: string, repoKey: string) => `ovis:worktree-group-collapsed:${machineId}:${repoKey}`;

export function storedWorktreeCollapsed(machineId: string, repoKeys: string[]): Set<string> {
  const collapsed = new Set<string>();
  try {
    for (const key of repoKeys) if (localStorage.getItem(worktreeCollapsedKey(machineId, key)) === "1") collapsed.add(key);
  } catch { /* storage denied: nothing is folded */ }
  return collapsed;
}

export const agentsFoldKey = (machineId: string) => `ovis:workspace-agents-folded:${machineId}`;

export function storedAgentsFolded(machineId: string): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(agentsFoldKey(machineId)) ?? "[]");
    return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : []);
  } catch { return new Set(); }
}

export const backgroundFoldKey = (machineId: string) => `ovis:workspaces-background-collapsed:${machineId}`;

export function storedBackgroundFolded(machineId: string): boolean {
  try {
    return localStorage.getItem(backgroundFoldKey(machineId)) !== "0";
  } catch {
    return true;
  }
}

export function displayPaneTitle(pane: PaneInfo): string {
  return pane.label?.trim() || shortPathTitle(stripPaneChrome(paneTitle(pane), pane.agent)) || pane.pane_id;
}

export function tabPaneTitle(pane: PaneInfo): string {
  return pane.label?.trim() || tabTitle(paneTitle(pane), pane.agent) || pane.pane_id;
}

/** The title an alert names a pane by: as a row's, with the folder Codex adds after its thread kept. */
export function alertPaneTitle(pane: PaneInfo): string {
  return pane.label?.trim() || shortPathTitle(stripPaneChrome(paneTitle(pane), pane.agent, true)) || pane.pane_id;
}

const BADGE_COMPACT_COLOR: Record<KnownStatus, string> = {
  idle: "text-text-dim",
  working: "text-status-working",
  blocked: "text-status-blocked",
  failed: "text-status-blocked",
  done: "text-status-done",
  waiting: "text-status-working",
  unknown: "text-text-dim",
};

const BADGE_PILL_BASE =
  "inline-flex items-center gap-[var(--space-1)] h-[var(--chip-h)] px-[var(--space-2)] border [border-width:var(--hairline)] rounded-sm text-meta font-semibold [font-variant-numeric:var(--font-numeric)] tracking-[var(--tracking-caps)] uppercase whitespace-nowrap";

const BADGE_PILL_TONE: Record<KnownStatus, string> = {
  idle: "border-transparent text-text-dim bg-elevated",
  working:
    "border-transparent text-status-working bg-status-working-tint before:content-[''] before:w-[5px] before:h-[5px] before:rounded-pill before:bg-current before:[animation:badge-breathe_var(--dur-breathe)_steps(6)_infinite] motion-reduce:before:animate-none",
  blocked: "border-transparent text-status-blocked bg-status-blocked-tint",
  failed: "border-transparent text-status-blocked bg-status-blocked-tint",
  done: "border-transparent text-status-done bg-status-done-tint",
  waiting: "border-transparent text-status-working bg-status-working-tint",
  unknown: "text-text-dim border-border border-dashed",
};

/** herdr could not bring this pane back after a restart (0.9.3+ `restore_error`): a warning in the status cell, its reason on hover. */
export function RestoreErrorBadge({ reason }: { reason: string }) {
  const t = useT();
  const label = t("NOT RESTORED");
  return (
    <span className="badge badge-restore-error sidebar-status inline-flex items-center" data-status="restore-error" role="img" aria-label={label} title={`${label} — ${reason}`}>
      <TriangleAlert aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

export function statusDescription(status: AgentStatus | undefined, t: Translate): string {
  const value = knownStatus(status);
  const label = t(STATUS_WORD[value]);
  return value === "waiting" ? t("Agent waiting on background work") : value === "unknown" ? t("Agent state unknown") : t("Agent {status}", { status: label });
}

export function StatusBadge({ status, compact = false, detail = null, label: said }: { status?: AgentStatus | undefined; compact?: boolean; detail?: string | null; label?: string }) {
  const t = useT();
  const statusIndicators = useSettingsSelector((settings) => settings.statusIndicators);
  const value = knownStatus(status);
  const label = t(STATUS_WORD[value]);
  const stateWords = statusDescription(value, t);
  const description = said ?? (detail ? `${stateWords} — ${detail}` : stateWords);
  return (
    <span
      className={`badge badge-${value}${compact ? ` sidebar-status inline-flex items-center ${BADGE_COMPACT_COLOR[value]}` : ` ${BADGE_PILL_BASE} ${BADGE_PILL_TONE[value]}`}`}
      data-status={value}
      role={compact ? "img" : undefined}
      aria-label={compact ? description : undefined}
      title={description}
    >
      {compact && <StatusMark status={value} indicators={statusIndicators} />}
      <span className={compact ? "visually-hidden" : undefined}>{said ?? label}</span>
    </span>
  );
}

/**
 * Background tasks an agent started that still run (OmO's `task` children): the main turn can be
 * done while they work, and they wake the session by themselves.
 */
export function BackgroundBadge({ count }: { count?: number | undefined }) {
  const t = useT();
  if (!count || count <= 0) return null;
  const label = t("Background tasks running: {count}", { count });
  return (
    <span className={cn("background-count text-text-dim", ROW_BADGE_CLASS)} title={label} aria-label={label} data-testid="background-tasks">
      <Layers aria-hidden="true" />{count}
    </span>
  );
}

export function PlanBadge({ plan }: { plan?: PlanSummary | undefined }) {
  const t = useT();
  if (!plan || plan.total <= 0) return null;
  const label = t("Plan: {done} of {total} done", { done: plan.done, total: plan.total });
  const done = plan.done === plan.total;
  return (
    <span className={cn("plan-count text-text-dim", ROW_BADGE_CLASS, done ? "is-done [&_svg]:text-status-done" : "[&_svg]:text-status-working")} title={plan.current ? `${label} · ${plan.current}` : label} aria-label={label} data-testid="plan-progress">
      <ListChecks aria-hidden="true" />{plan.done}/{plan.total}
    </span>
  );
}

export function ContextBadge({ context }: { context?: PaneContext | undefined }) {
  const t = useT();
  const left = context ? contextLeftPercent(context) : null;
  if (!context || left === null || context.window === null) return null;
  const label = `${t("Context {percent}% left", { percent: left })} · ${t("{used} of {window} tokens", { used: formatTokens(context.used), window: formatTokens(context.window) })}`;
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  return (
    <span className={cn("context-count", ROW_BADGE_CLASS, left <= 20 ? "is-low text-status-blocked" : "text-text-dim")} title={label} aria-label={label} data-testid="context-left">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle className="context-count-track fill-none [stroke-width:2.5] stroke-[var(--border-strong)]" cx="8" cy="8" r={radius} />
        <circle className="context-count-used fill-none [stroke-width:2.5] stroke-current [stroke-linecap:round]" cx="8" cy="8" r={radius}
          strokeDasharray={`${circumference * (100 - left) / 100} ${circumference}`} transform="rotate(-90 8 8)" />
      </svg>{left}%
    </span>
  );
}

/**
 * A worktree workspace's name without what herdr adds to it: the `worktree-` prefix and the four-digit hash after
 * it, only when both are there (`worktree-brave-valley-7fc6`); any other name is kept whole.
 */
export function compactWorktreeName(label: string): string {
  const generated = /^worktree-(.+)-[0-9a-f]{4}$/.exec(label);
  return generated ? generated[1]! : label;
}

/**
 * Whether a branch only repeats a workspace's name: the same text, or for a worktree herdr named
 * (`worktree-brave-valley-7fc6`) its branch `worktree/brave-valley-7fc6` or `brave-valley`, herdr's prefix and hash aside.
 */
export function sameName(branch: string, name: string): boolean {
  if (branch === name) return true;
  const short = compactWorktreeName(name);
  return short !== name && branch.replace(/^worktree[-/]/, "").replace(/-[0-9a-f]{4}$/, "") === short;
}

const BRANCH_KIND = /^(?:feat|feature|fix|bugfix|hotfix|chore|docs|refactor|perf|test|tests|ci|build|style|release)\//;

export function compactBranch(branch: string | null): string | null {
  if (branch === null || branch === "main" || branch === "master") return null;
  return branch.replace(BRANCH_KIND, "") || branch;
}

export function onRowContextMenu(event: MouseEvent<HTMLElement>, toggle: (anchor: HTMLElement, point?: { x: number; y: number }, previousFocus?: HTMLElement | null) => void): void {
  if ((event.target as HTMLElement).closest("input")) return;
  // Chrome and Safari say what pressed; Firefox does not, so there the device's main pointer decides
  const pointer = (event.nativeEvent as PointerEvent).pointerType;
  if (pointer ? pointer === "touch" : window.matchMedia("(pointer: coarse)").matches) return;
  const toggleButton = event.currentTarget.querySelector<HTMLElement>(".row-menu-toggle");
  if (!toggleButton) return;
  const anchor = toggleButton.getClientRects().length > 0 ? toggleButton : event.currentTarget;
  event.preventDefault();
  const box = anchor.getBoundingClientRect();
  toggle(anchor, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left, y: box.bottom }, document.activeElement instanceof HTMLElement ? document.activeElement : null);
}
