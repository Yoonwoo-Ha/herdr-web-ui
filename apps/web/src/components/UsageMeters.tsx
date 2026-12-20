import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronDown, ChevronRight, Clock, Layers, Monitor, RefreshCw, RotateCw, Server } from "lucide-react";

import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { ProviderUsage, UsageCredits, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import type { UsageLoginRequest } from "../../../../packages/protocol/usage-login.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { lastSeen } from "../lib/lastSeen.ts";
import { useSettings } from "../lib/settings.ts";
import type { UsageCount, UsageGlance, UsageSort } from "../lib/settings-model.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { usePageVisible } from "../lib/visibility.ts";
import {
  ALL_USAGE_MACHINES,
  canonicalUsageSourceValue,
  canSignInAgain,
  creditsText,
  eligibleUsageRemotes,
  formatPercent,
  formatResetAt,
  formatResetIn,
  glanceWindow,
  HIGH_PERCENT,
  isHubAccount,
  meterPercent,
  meterText,
  PROVIDER_MARK,
  PROVIDER_NAME,
  recordedNote,
  resolveUsageSource,
  splitUsageWindows,
  startedOver,
  usageName,
  usageSourceNote,
  useStatuslineSwitch,
  useUsage,
  useUsageMachines,
  useUsagePc,
  visibleUsageAccounts,
  windowLabel,
  windowSeverity,
  WARN_PERCENT,
  type ShownUsage,
  type WindowSeverity,
} from "../lib/usage.ts";
import { AgentMark } from "./AgentMark.tsx";
import { Skeleton } from "./Skeleton.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";
import { framePanelClasses } from "./ui/Frame.tsx";
import { UiMenu, UiMenuContent, UiMenuRadioGroup, UiMenuRadioItem, UiMenuTrigger } from "./ui/Menu.tsx";
import { UiMeterBar, type MeterTone } from "./ui/Meter.tsx";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";
import { segmentedClasses } from "./ui/segmented.ts";
import { UsageSignInAgain } from "./UsageLocalLogin.tsx";
import { UsageSignInDialog } from "./UsageSignInDialog.tsx";

const FALLBACK_CHIPS = 4;
const COARSE_HIT_EXPANDER =
  "pointer-coarse:after:content-[''] pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:min-w-[var(--touch-target)] pointer-coarse:after:min-h-[var(--touch-target)] pointer-coarse:after:w-full pointer-coarse:after:h-full";

/** Preserves the `@domain` suffix of long email addresses by truncating the local part first. */
export function AccountLabel({ value, className }: { readonly value: string; readonly className?: string | undefined }) {
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) {
    return <span className={cn("usage-account min-w-0 truncate", className)} title={value}>{value}</span>;
  }
  return (
    <span className={cn("usage-account inline-flex min-w-0 items-baseline", className)} title={value}>
      <span className="min-w-0 truncate">{value.slice(0, at)}</span>
      <span className="shrink-0 max-w-[65%] truncate">{value.slice(at)}</span>
    </span>
  );
}

function level(window: UsageWindow | null, now: number): string {
  if (window === null) return "";
  const severity = windowSeverity(window, now);
  return severity === "over" ? " is-over" : severity === "high" ? " is-high" : severity === "warn" ? " is-warn" : "";
}

/** a window's number as the count setting says it, or a dash once the window has started over since it was read */
function shownText(window: UsageWindow | null, count: UsageCount, now: number): string {
  return window === null || startedOver(window, now) ? "—" : meterText(window, count);
}

function shownPercent(window: UsageWindow | null, count: UsageCount, now: number): number {
  return window === null || startedOver(window, now) ? 0 : meterPercent(window, count);
}

function problemText(t: Translate, usage: ProviderUsage, offered: boolean): string | null {
  const name = PROVIDER_NAME[usage.id];
  if (usage.recorded && (usage.problem === "failed" || usage.problem === "rate_limited")) return null;
  return usage.problem === "expired" ? offered ? t("Sign-in expired.") : t("Sign-in expired. Open {name} to renew it.", { name })
    : usage.problem === "rate_limited" ? t("{name} asked to slow down. These are the last numbers.", { name })
    : usage.problem === "failed" ? failureText(t, usage, name)
    : usage.problem === "locked" ? t("The server cannot open the keychain holding this sign-in.")
    : null;
}

function failureText(t: Translate, usage: ProviderUsage, name: string): string {
  switch (usage.failure) {
    case "upstream": return t("{name} is busy or down. Try again later.", { name });
    case "timeout": return t("{name} took too long to answer.", { name });
    case "bad_response": return t("{name} sent an answer Ovis cannot read.", { name });
    case "network": return t("This PC could not connect to {name}.", { name });
    case "hub": return t("Hub could not read this account.");
    case undefined: return t("Could not read {name}'s usage.", { name });
  }
}

function isError(usage: ProviderUsage): boolean {
  return usage.problem === "expired" || usage.problem === "failed";
}

/** what is wrong with an account's numbers, said where they are shown: the popover and Settings → Usage */
export function UsageProblemNote({ usage, offered = false }: { usage: ShownUsage; offered?: boolean }) {
  const t = useT();
  if (usage.localExpiredFallback) {
    return <p className="usage-note text-text-dim m-0 text-xs">{t("This PC's sign-in expired. Showing limits from the hub.")}</p>;
  }
  const problem = problemText(t, usage, offered);
  return problem && <p className={`usage-note${isError(usage) ? " is-problem text-status-blocked" : " text-text-dim"} m-0 text-xs`}>{problem}</p>;
}

function otherHigh(usage: ProviderUsage, shown: UsageWindow | null, now: number): UsageWindow | null {
  return usage.windows.find((window) => window !== shown && level(window, now) === " is-high") ?? null;
}

function Chip({ usage, count, glance, now, accountCount }: { usage: ShownUsage; count: UsageCount; glance: UsageGlance; now: number; accountCount: number }) {
  const window = glanceWindow(usage, glance);
  const value = shownPercent(window, count, now);
  const lv = level(window, now);
  const severity = window ? windowSeverity(window, now) : "ok";
  const high = severity === "high";
  const warn = severity === "warn";
  const over = severity === "over";
  const problem = Boolean(usage.problem && !usage.recorded && !usage.readOn);
  const recorded = Boolean(usage.recorded);
  const stale = Boolean(usage.recorded?.stale);
  const valueColor = stale || over ? "text-text-dim" : high ? "text-status-blocked" : warn ? "text-notice" : "text-text";
  const barFill = high && !stale
    ? "[background:linear-gradient(to_right,var(--status-blocked)_var(--fill),var(--border-strong)_var(--fill))]"
    : warn && !stale
      ? "[background:linear-gradient(to_right,var(--notice)_var(--fill),var(--border-strong)_var(--fill))]"
      : "[background:linear-gradient(to_right,var(--text-dim)_var(--fill),var(--border-strong)_var(--fill))]";
  return (
    <span className={`usage-chip${lv}${problem ? " has-problem opacity-55" : ""}${recorded ? " is-recorded" : ""}${stale ? " is-stale [&_.agent-mark]:opacity-55" : ""} relative inline-flex flex-none items-center ${accountCount > 1 ? "gap-[4px]" : "gap-[3px]"} h-[var(--chip-h)] px-[3px] pb-[2px]`}>
      <span className="relative inline-flex shrink-0 items-center justify-center">
        <AgentMark agent={PROVIDER_MARK[usage.id]} size={14} />
        {accountCount > 1 && <span className="usage-chip-count pointer-events-none absolute -top-[4px] -right-[5px] inline-flex items-center justify-center min-w-[13px] h-[13px] px-[2px] rounded-pill bg-panel border border-border-strong font-mono text-2xs font-semibold tabular-nums leading-none text-text-strong">{accountCount}</span>}
      </span>
      <span className={`usage-chip-value font-mono text-2xs tabular-nums leading-none whitespace-nowrap ${valueColor}`}>{window && !startedOver(window, now) ? formatPercent(value) : "—"}</span>
      <span className={`usage-chip-bar absolute right-[3px] bottom-0 left-[3px] h-[2px] rounded-pill ${barFill}${recorded ? " [-webkit-mask-image:repeating-linear-gradient(to_right,var(--text)_0_2px,transparent_2px_4px)] [mask-image:repeating-linear-gradient(to_right,var(--text)_0_2px,transparent_2px_4px)]" : ""}${stale ? " opacity-55" : ""}`} style={{ "--fill": `${value}%` } as CSSProperties} />
    </span>
  );
}

function rowClasses(compact: boolean, stale: boolean, severity: WindowSeverity) {
  const high = severity === "high";
  const warn = severity === "warn";
  const over = severity === "over";
  const row = compact
    ? "grid grid-cols-[minmax(0,1fr)_auto_auto] [@media(max-width:340px)]:grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1.5 text-meta leading-[var(--lh-tight)]"
    : "grid grid-cols-[minmax(0,1fr)_auto_auto] [@media(max-width:480px)]:grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1.5 text-xs";
  const label = compact
    ? `col-start-1 row-start-1 min-w-0 truncate text-xs font-medium ${stale ? "text-text-dim" : "text-text"}`
    : `min-w-0 font-medium [overflow-wrap:break-word] [@media(max-width:480px)]:col-start-1 [@media(max-width:480px)]:row-start-1 ${stale ? "text-text-dim" : "text-text"}`;
  const reset = compact
    ? "col-start-2 row-start-1 min-w-0 mr-0.5 text-right text-text-dim/85 text-2xs tabular-nums leading-none whitespace-nowrap [@media(max-width:340px)]:col-span-full [@media(max-width:340px)]:row-start-auto [@media(max-width:340px)]:order-2 [@media(max-width:340px)]:mr-0 [@media(max-width:340px)]:justify-self-start [@media(max-width:340px)]:text-left [@media(max-width:340px)]:whitespace-normal"
    : "text-text-dim whitespace-nowrap [@media(max-width:480px)]:col-span-full [@media(max-width:480px)]:order-2 [@media(max-width:480px)]:justify-self-start [@media(max-width:480px)]:text-2xs [@media(max-width:480px)]:leading-[var(--lh-tight)] [@media(max-width:480px)]:whitespace-normal [@media(max-width:480px)]:[overflow-wrap:break-word]";
  const valueColor = stale || over ? "text-text-dim" : high ? "text-status-blocked" : warn ? "text-notice" : "text-text-strong";
  const value = compact
    ? `col-start-3 row-start-1 min-w-[var(--usage-compact-value-min)] justify-self-end text-right font-ui text-xs font-semibold tracking-[var(--tracking-tight)] tabular-nums whitespace-nowrap [@media(max-width:340px)]:col-start-2 [@media(max-width:340px)]:min-w-0 ${valueColor}`
    : `col-start-3 min-w-[var(--usage-value-min)] text-right font-ui font-semibold tabular-nums whitespace-nowrap [@media(max-width:480px)]:col-start-2 [@media(max-width:480px)]:row-start-1 [@media(max-width:480px)]:min-w-0 [@media(max-width:480px)]:justify-self-end ${valueColor}`;
  const tone: MeterTone = stale ? "stale" : high ? "danger" : warn ? "warn" : "ok";
  return { row, label, reset, value, tone };
}

function MeterBar({
  label,
  value,
  text,
  compact,
  stale,
  tone,
}: {
  readonly label: string;
  readonly value: number;
  readonly text: string;
  readonly compact: boolean;
  readonly stale: boolean;
  readonly tone: MeterTone;
}) {
  return (
    <UiMeterBar
      value={value}
      size={compact ? "xs" : "sm"}
      tone={tone}
      label={label}
      valueText={text}
      className={cn("usage-bar col-span-full", compact ? "order-1" : "[@media(max-width:480px)]:order-1", stale && "opacity-55")}
      indicatorClassName="usage-bar-fill"
    />
  );
}

function WindowRow({
  window,
  now,
  count,
  compact,
  stale,
  shortLabel,
}: {
  readonly window: UsageWindow;
  readonly now: number;
  readonly count: UsageCount;
  readonly compact: boolean;
  readonly stale: boolean;
  readonly shortLabel?: string | undefined;
}) {
  const t = useT();
  const over = startedOver(window, now);
  const reset = formatResetIn(window.resets_at, now);
  const resetAt = formatResetAt(window.resets_at);
  const value = shownPercent(window, count, now);
  const text = shownText(window, count, now);
  const severity = windowSeverity(window, now);
  const lv = level(window, now);
  const cls = rowClasses(compact, stale, severity);
  const fullLabel = windowLabel(window);
  const shownLabel = shortLabel ?? fullLabel;
  const resetTooltip = reset
    ? `${t("Resets in {time}", { time: reset })}${resetAt ? ` · ${resetAt}` : ""}`
    : resetAt ?? undefined;
  return (
    <div className={`usage-row${lv} ${cls.row}`}>
      <span className={`usage-row-label ${cls.label}`} title={shownLabel !== fullLabel ? fullLabel : undefined}>{shownLabel}</span>
      {over ? <span className={`usage-row-reset ${cls.reset}`}>{t("Reset since last read")}</span>
        : reset && (compact
          ? <span className={`usage-row-reset ${cls.reset} inline-flex items-center justify-end gap-[2.5px]`} title={resetTooltip} aria-label={t("Resets in {time}", { time: reset })}>
            <RotateCw size={9} aria-hidden="true" className="opacity-65 shrink-0" />
            <span>{reset}</span>
          </span>
          : <span className={`usage-row-reset ${cls.reset}`} title={resetAt ?? undefined}>{t("Resets in {time}", { time: reset })}</span>)}
      <span className={`usage-row-value ${cls.value}`}>{text}</span>
      <MeterBar label={fullLabel} value={value} text={text} compact={compact} stale={stale} tone={cls.tone} />
    </div>
  );
}

function CreditsRow({ credits, count, compact, stale, divided = false }: { credits: UsageCredits; count: UsageCount; compact: boolean; stale: boolean; divided?: boolean }) {
  const t = useT();
  const label = credits.kind === "spend" ? t("Usage credits") : t("Credits");
  const text = creditsText(credits);
  const used = credits.kind === "spend" ? credits.used_percent : null;
  const value = used === null ? null : count === "left" ? Math.round((100 - used) * 10) / 10 : used;
  const severity: WindowSeverity = used !== null && used >= HIGH_PERCENT ? "high" : used !== null && used >= WARN_PERCENT ? "warn" : "ok";
  const cls = rowClasses(compact, stale, severity);
  return (
    <div className={`usage-row${severity === "high" ? " is-high" : severity === "warn" ? " is-warn" : ""} ${cls.row}${divided ? " pt-2 border-t border-border-hairline" : ""}`}>
      <span className={`usage-row-label ${cls.label}`}>{label}</span>
      <span className={`usage-row-value ${cls.value}`}>{text}</span>
      {value !== null && <MeterBar label={label} value={value} text={text} compact={compact} stale={stale} tone={cls.tone} />}
    </div>
  );
}

function secondaryScopeName(window: UsageWindow, t: Translate): string {
  if (window.scope === null) return windowLabel(window);
  return window.scope === "Other models" ? t("Other models") : window.scope === "Cursor models" ? t("Cursor models") : window.scope;
}

/** an account's limits, one row each with its bar (the popover and Settings → Usage) */
export function UsageWindowRows({ usage, now, count, compact = false }: { usage: ProviderUsage; now: number; count: UsageCount; compact?: boolean }) {
  const t = useT();
  const [showSecondary, setShowSecondary] = useState(false);
  if (usage.windows.length === 0 && !usage.credits && !usage.resets) return null;
  const stale = Boolean(usage.recorded?.stale);
  const resetsCls = rowClasses(compact, stale, "ok");
  const { primary, secondary } = compact ? splitUsageWindows(usage.windows, now) : { primary: usage.windows, secondary: [] };
  const secondarySummary = secondary
    .map((window) => `${secondaryScopeName(window, t)} ${startedOver(window, now) ? "—" : formatPercent(shownPercent(window, count, now))}`)
    .join(" · ");
  const hasWindows = primary.length > 0 || secondary.length > 0;
  return (
    <div
      className={`usage-rows flex flex-col [--usage-compact-value-min:3.4em] data-[usage-count=left]:[--usage-compact-value-min:5.2em] [--usage-value-min:5.5em] data-[usage-count=left]:[--usage-value-min:7em] ${compact ? "gap-2.5" : "gap-[var(--space-2)] [@media(max-width:480px)]:gap-[var(--space-2-5)]"}`}
      data-usage-count={count}
    >
      {primary.map((window, index) => (
        <WindowRow key={`p-${index}`} window={window} now={now} count={count} compact={compact} stale={stale} />
      ))}
      {secondary.length > 0 && (
        <div className="usage-secondary flex flex-col gap-1.5 pt-1.5 border-t border-border-hairline">
          <button
            type="button"
            aria-expanded={showSecondary}
            aria-label={t("Model limits")}
            onClick={() => setShowSecondary((open) => !open)}
            className={cn(
              "usage-secondary-toggle relative flex items-center gap-1 min-w-0 min-h-[var(--pointer-target)] -mx-1 px-1 py-0.5 rounded-sm border-0 bg-transparent text-left text-xs leading-tight text-text-dim hover-fine:hover:text-text hover-fine:hover:bg-hover/60 transition-colors cursor-pointer focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]",
              COARSE_HIT_EXPANDER,
            )}
          >
            {showSecondary ? <ChevronDown size={12} aria-hidden="true" className="shrink-0 opacity-75" /> : <ChevronRight size={12} aria-hidden="true" className="shrink-0 opacity-75" />}
            <span className="truncate">{showSecondary ? t("Model limits") : secondarySummary}</span>
          </button>
          {showSecondary && (
            <div className="usage-secondary-rows flex flex-col gap-2 pl-2.5 ml-0.5 border-l-2 border-border-hairline">
              {secondary.map((window, index) => (
                <WindowRow key={`s-${index}`} window={window} now={now} count={count} compact={compact} stale={stale} shortLabel={secondaryScopeName(window, t)} />
              ))}
            </div>
          )}
        </div>
      )}
      {usage.credits && <CreditsRow credits={usage.credits} count={count} compact={compact} stale={stale} divided={compact && hasWindows} />}
      {usage.resets && (() => {
        const expires = formatResetIn(usage.resets.expires_at, now);
        const divided = compact && hasWindows && !usage.credits;
        return (
          <div className={`usage-row ${resetsCls.row}${divided ? " pt-2 border-t border-border-hairline" : ""}`}>
            <span className={`usage-row-label ${resetsCls.label}`}>{t("Limit resets")}</span>
            {expires && (compact
              ? <span className={`usage-row-reset ${resetsCls.reset} inline-flex items-center justify-end gap-[3px]`} title={t("Expires in {time}", { time: expires })}>
                <RotateCw size={9} aria-hidden="true" className="opacity-65 shrink-0" />
                <span>{expires}</span>
              </span>
              : <span className={`usage-row-reset ${resetsCls.reset}`}>{t("Expires in {time}", { time: expires })}</span>)}
            <span className={`usage-row-value ${resetsCls.value}`}>{t("{n} left", { n: usage.resets.available })}</span>
          </div>
        );
      })()}
    </div>
  );
}

function Provider({
  usage,
  now,
  count,
  onLocalLogin,
  onFollow,
  watching,
  remoteOriginName,
}: {
  usage: ShownUsage;
  now: number;
  count: UsageCount;
  onLocalLogin: ((paneId: string) => void) | undefined;
  onFollow: (request: Extract<UsageLoginRequest, { provider: "claude" | "codex" }>) => void;
  watching: boolean;
  remoteOriginName?: string | undefined;
}) {
  const t = useT();
  const statusline = useStatuslineSwitch(false);
  const offered = onLocalLogin !== undefined && canSignInAgain(usage);
  const problem = problemText(t, usage, offered);
  const recorded = recordedNote(usage, now);
  const sourceLabel = usage.originPc !== undefined
    ? (isHubAccount(usage) ? `${usage.originPc} · ${t("Hub")}` : usage.originPc)
    : usage.mergedSources === "local+hub"
      ? `${remoteOriginName ?? t("This PC")} · ${t("Hub")}`
      : isHubAccount(usage) ? t("Hub") : null;
  const hasHeader = usage.account !== null || usage.plan !== null || sourceLabel !== null;
  return (
    <section
      className={framePanelClasses(cn("usage-provider flex flex-col gap-2.5 px-3 py-2.5", usage.recorded?.stale && "is-stale"))}
      aria-label={usageName(usage)}
    >
      {hasHeader && (
        <header className="usage-provider-head flex items-center gap-1.5 min-w-0">
          {usage.account !== null && (
            <AccountLabel value={usage.account} className="flex-1 text-text-strong text-meta font-medium tracking-[var(--tracking-tight)] leading-snug" />
          )}
          {usage.plan && <span className={badgeClasses("usage-plan capitalize [&.usage-plan]:text-text", { tone: "neutral", size: "compact", radius: "sm" })}>{usage.plan}</span>}
          {sourceLabel && <span className={badgeClasses("usage-source", { tone: "neutral", size: "compact", radius: "sm" })}>{sourceLabel}</span>}
        </header>
      )}
      {recorded && <p className="usage-note usage-recorded m-0 text-text-dim text-xs leading-snug [&>span]:block">{recorded.map((line) => <span key={line}>{line}</span>)}</p>}
      <UsageProblemNote usage={usage} offered={offered} />
      {offered && <UsageSignInAgain usage={usage} compact onStarted={onLocalLogin} onFollow={onFollow} />}
      {/* Claude's endpoint refused (a 403 to a token that has not expired), limited or failed: the status line can stand in */}
      {usage.statusline_offer && !watching && <Button variant="ghost" size="bar" className="usage-offer justify-self-start" disabled={statusline.busy} onClick={() => void statusline.set(true)}>
        {t("Read from Claude's status line instead")}
      </Button>}
      {statusline.error && <p className="usage-note is-problem m-0 text-status-blocked text-xs" role="alert">{statusline.error}</p>}
      {/* turned on here, the numbers come once Claude next draws its line: say so instead of leaving "expired" alone */}
      {statusline.state?.installed && usage.problem !== null && !usage.statusline_offer && <p className="usage-note m-0 text-text-dim text-xs" role="status">{t("On. Claude's limits show once Claude Code next draws its status line.")}</p>}
      <UsageWindowRows usage={usage} now={now} count={count} compact />
      {usage.windows.length === 0 && !usage.credits && !usage.resets && !problem && <p className="usage-note m-0 text-text-dim text-xs">{t("No limits reported")}</p>}
    </section>
  );
}

function LoadingSkeleton() {
  return (
    <div className="usage-loading flex flex-col gap-3" role="status" aria-busy="true">
      <div className="flex items-center gap-1.5 px-0.5">
        <Skeleton className="w-[var(--icon-size-sm)] h-[var(--icon-size-sm)] rounded-sm" />
        <Skeleton className="h-3 w-16 rounded-sm" />
      </div>
      {[0, 1].map((row) => (
        <div key={row} className={framePanelClasses("flex flex-col gap-2.5 px-3 py-2.5")}>
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-3 w-28 rounded-sm" />
            <Skeleton className="h-3 w-10 rounded-sm" />
          </div>
          <Skeleton className="h-[4px] w-full rounded-pill" />
          <Skeleton className="h-[4px] w-4/5 rounded-pill" />
        </div>
      ))}
    </div>
  );
}

/** `watching`: a watching device is not offered what it cannot turn on or sign in to */
export function UsageMeters({ onLocalLogin, watching = false }: { /** opens a sign-in tab; a watching device has none */ readonly onLocalLogin?: ((paneId: string) => void) | undefined; readonly watching?: boolean | undefined }) {
  const t = useT();
  const { settings, update } = useSettings();
  const pc = useUsagePc();
  const machines = useUsageMachines();
  const { report, loading, refresh, sourceStatus } = useUsage(settings.showUsage, settings.usageSource);
  const remoteSource = sourceStatus.kind === "remote";
  const resolvedSource = resolveUsageSource(settings.usageSource, pc, machines);
  const selectedSourceValue = resolvedSource.mode === "all"
    ? ALL_USAGE_MACHINES
    : resolvedSource.mode === "local"
      ? ""
      : resolvedSource.canonicalId;
  const sourceNote = sourceStatus.kind === "fallback" || (sourceStatus.kind === "all" && sourceStatus.skipped.length > 0)
    ? usageSourceNote(sourceStatus)
    : null;
  const [open, setOpen] = useState(false);
  const [following, setFollowing] = useState<Extract<UsageLoginRequest, { provider: "claude" | "codex" }> | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const { groups, accounts: shown } = report
    ? visibleUsageAccounts(report.providers, remoteSource ? [] : settings.usageOrder, remoteSource ? [] : settings.usageHidden, settings.usageSort, settings.usageGlance, now)
    : { groups: [], accounts: [] };
  const showGroups = groups.some((group) => group.accounts.length > 1);
  const remotes = eligibleUsageRemotes(machines, pc);
  const localName = machines.find((machine) => machine.id === LOCAL_MACHINE)?.name || pc?.name || t("This PC");
  const selectable = remotes.length > 0 || (selectedSourceValue !== "" && selectedSourceValue !== ALL_USAGE_MACHINES);
  const sources = [
    ...(remotes.length > 0 ? [{ id: ALL_USAGE_MACHINES, label: t("All PCs"), kind: "all" as const }] : []),
    { id: "", label: localName, kind: "local" as const },
    ...remotes.map((machine) => ({
      id: canonicalUsageSourceValue(machine),
      label: machine.name + (machine.state === "connected" ? "" : ` · ${t("Offline")}`),
      kind: "remote" as const,
    })),
  ];
  const selected = sources.find((source) => source.id === selectedSourceValue);
  const sourceName = selected?.label ?? `${selectedSourceValue} · ${t("Offline")}`;
  if (!selected && selectedSourceValue !== ALL_USAGE_MACHINES) {
    sources.push({ id: selectedSourceValue, label: sourceName, kind: "remote" });
  }
  const SourceIcon = selectedSourceValue === ALL_USAGE_MACHINES ? Layers : selectedSourceValue ? Server : Monitor;
  const drawn = settings.showUsage && (shown.length > 0 || selectable);
  usePhoneSheetBack(() => setOpen(false), open && drawn);
  const rootRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLButtonElement>(null);
  const [room, setRoom] = useState<{ all: number; folding: number } | null>(null);

  const pageVisible = usePageVisible();
  useEffect(() => { if (!drawn) setOpen(false); }, [drawn]);
  useEffect(() => {
    if (!settings.showUsage || !pageVisible) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, [settings.showUsage, open, pageVisible]);

  // One representative chip per provider group keeps the sidebar footer scannable even with multi-account setups.
  const chipEntries = groups.map((group) => ({ usage: group.accounts[0]!, accountCount: group.accounts.length }));
  const chipSignature = chipEntries.map(({ usage, accountCount }) => `${usage.key}:${accountCount}`).join("|");

  // as many chips as the row has room for, judged by the widest chip drawn so far: it only grows,
  // so the count only shrinks and settles, where an average of whichever chips show would swing
  const widestChip = useRef(0);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const measure = (): void => {
      const strip = stripRef.current;
      if (!strip) return;
      for (const chip of strip.querySelectorAll<HTMLElement>(".usage-chip")) widestChip.current = Math.max(widestChip.current, chip.offsetWidth);
      if (widestChip.current === 0) return;
      const style = getComputedStyle(strip);
      const gap = parseFloat(style.columnGap) || 0;
      const chip = widestChip.current + gap;
      const available = root.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0) + gap;
      const more = 3 * parseFloat(getComputedStyle(root).fontSize) * 0.45 + gap;
      const all = Math.floor(available / chip), folding = Math.max(1, Math.floor((available - more) / chip));
      setRoom((last) => last?.all === all && last.folding === folding ? last : { all, folding });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [chipSignature, drawn]);

  const count = settings.usageCount;
  if (!drawn) return null;
  const fits = room ?? { all: FALLBACK_CHIPS, folding: FALLBACK_CHIPS - 1 };
  const chips = chipEntries.length > fits.all ? chipEntries.slice(0, fits.folding) : chipEntries;
  const folded = chipEntries.length - chips.length;
  const latestCheckedAt = shown.reduce<number | null>((latest, item) => {
    const at = item.checkedAtOnDevice ?? (item.checked_at !== null ? Date.parse(item.checked_at) : NaN);
    if (!Number.isFinite(at)) return latest;
    return latest === null || at > latest ? at : latest;
  }, null);
  const summary = shown.map((usage) => {
    const window = glanceWindow(usage, settings.usageGlance);
    const high = otherHigh(usage, window, now);
    const recorded = recordedNote(usage, now);
    return `${usageName(usage)} ${shownText(window, count, now)}${high ? ` (${windowLabel(high)} ${meterText(high, count)})` : ""}${recorded ? ` (${recorded.join(" · ")})` : ""}`;
  }).join(", ");

  return (
    <div className="usage flex flex-auto justify-end min-w-0" ref={rootRef}>
      <UiPopover
        open={open}
        onOpenChange={(nextOpen) => setOpen(nextOpen)}
        onClose={() => setOpen(false)}
      >
        <UiPopoverTrigger
          ref={stripRef}
          type="button"
          className="usage-strip flex items-center gap-1 h-[var(--control-h)] pointer-coarse:h-[var(--touch-target)] max-w-full px-1 overflow-hidden border-0 rounded-md bg-transparent text-text-dim cursor-pointer aria-expanded:bg-hover not-aria-expanded:hover:bg-[var(--side-hover)]"
          aria-label={summary ? `${t("Subscription usage")}: ${summary}` : t("Subscription usage")}
          title={summary || t("Subscription usage")}
        >
          {chipEntries.length === 0 && <span className="text-xs px-1 truncate">{loading ? t("Loading…") : t("Subscription usage")}</span>}
          {chips.map(({ usage, accountCount }) => (
            <Chip key={usage.key} usage={usage} count={count} glance={settings.usageGlance} now={now} accountCount={accountCount} />
          ))}
          {folded > 0 && <span className="usage-more mb-[var(--space-half)] font-mono text-2xs tabular-nums leading-none text-text-dim whitespace-nowrap">+{folded}</span>}
        </UiPopoverTrigger>
        <UiPopoverContent
          side="top"
          align="end"
          sideOffset={6}
          role="dialog"
          aria-label={t("Subscription usage")}
          initialFocus={false}
          finalFocus={stripRef}
          className="usage-popover flex flex-col overflow-hidden p-0 w-[min(380px,calc(100vw-24px))] max-h-[min(calc(var(--app-height,100dvh)-160px),var(--available-height))] bg-panel"
        >
          <div className="usage-popover-chrome shrink-0 flex flex-col gap-2 px-3 pt-2.5 pb-2.5 border-b border-border-hairline bg-panel">
            <header className="usage-popover-head flex items-center gap-1.5 min-w-0">
              <span className="shrink-0 text-text-strong text-sm font-semibold tracking-[var(--tracking-tight)] leading-none">{t("Subscription usage")}</span>
              <div className="ml-auto flex items-center gap-1 pointer-coarse:gap-2 min-w-0">
                {selectable && (
                  <UiMenu>
                    <UiMenuTrigger
                      disabled={watching}
                      aria-label={`${t("Read usage from")} · ${sourceName}`}
                      title={sourceName}
                      className={cn(
                        "usage-source-trigger relative inline-flex items-center gap-1 min-w-0 max-w-[136px] h-[var(--pointer-target)] px-2 rounded-sm border [border-width:var(--hairline)] border-border-hairline bg-control-bg shadow-highlight text-xs font-medium text-text cursor-pointer hover-fine:hover:bg-hover data-[popup-open]:bg-hover transition-colors focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] disabled:opacity-60",
                        COARSE_HIT_EXPANDER,
                      )}
                    >
                      <SourceIcon size={11} aria-hidden="true" className="shrink-0 text-text-dim" />
                      <span className="truncate flex-1 text-left">{sourceName}</span>
                      <ChevronDown size={10} aria-hidden="true" className="shrink-0 text-text-dim" />
                    </UiMenuTrigger>
                    <UiMenuContent overModal side="bottom" align="end" sideOffset={4} aria-label={t("Read usage from")}
                      className="w-[max(180px,var(--anchor-width))] max-w-[calc(100vw-24px)] [scrollbar-width:thin]">
                      <UiMenuRadioGroup value={selectedSourceValue} onValueChange={(id) => update({ usageSource: id })}>
                        {sources.map(({ id, label, kind }) => (
                          <UiMenuRadioItem closeOnClick key={id || "__local__"} value={id} className="w-full aria-checked:bg-hover [@media(pointer:coarse)]:min-h-11">
                            {kind === "all" ? <Layers aria-hidden="true" /> : kind === "remote" ? <Server aria-hidden="true" /> : <Monitor aria-hidden="true" />}
                            <span className="flex-1 truncate" title={label}>{label}</span>
                            {selectedSourceValue === id && <Check aria-hidden="true" />}
                          </UiMenuRadioItem>
                        ))}
                      </UiMenuRadioGroup>
                    </UiMenuContent>
                  </UiMenu>
                )}
                <button
                  type="button"
                  className={cn(
                    "usage-count-toggle relative shrink-0 inline-flex items-center h-[var(--pointer-target)] px-2 rounded-sm border [border-width:var(--hairline)] border-border-hairline bg-transparent text-xs font-medium text-text-dim hover-fine:hover:text-text hover-fine:hover:bg-hover transition-colors cursor-pointer whitespace-nowrap focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]",
                    COARSE_HIT_EXPANDER,
                  )}
                  onClick={() => update({ usageCount: count === "left" ? "used" : "left" })}
                >
                  {count === "left" ? t("Remaining") : t("Used")}
                </button>
                {/* busy, not disabled: a disabled button drops focus, and Escape with it */}
                <button
                  type="button"
                  className={cn(
                    "icon-button relative shrink-0 w-[var(--pointer-target)] h-[var(--pointer-target)] rounded-sm border-transparent [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] hover-fine:active:bg-hover hover-fine:active:border-transparent pointer-coarse:w-[var(--pointer-target)] pointer-coarse:h-[var(--pointer-target)]",
                    COARSE_HIT_EXPANDER,
                  )}
                  aria-label={t("Refresh")}
                  title={t("Refresh")}
                  aria-busy={loading}
                  onClick={() => { if (!loading) refresh(); }}
                >
                  <span
                    className={cn(
                      "inline-flex items-center justify-center",
                      loading && "is-spinning [animation:boot-spin_var(--dur-spin)_steps(8)_infinite] motion-reduce:animate-none",
                    )}
                    aria-hidden="true"
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                  </span>
                </button>
              </div>
            </header>
            {sourceNote && (
              <p
                className={cn(
                  "usage-note usage-source-note m-0 flex items-center gap-1.5 px-2 py-1 rounded-sm text-xs leading-snug",
                  sourceStatus.kind === "fallback" ? "bg-notice-tint text-notice" : "bg-surface-well text-text-dim",
                )}
                role="status"
              >
                <span aria-hidden="true" className={cn("w-[var(--dot-size-sm)] h-[var(--dot-size-sm)] rounded-pill shrink-0", sourceStatus.kind === "fallback" ? "bg-notice" : "bg-text-dim/70")} />
                <span className="min-w-0 truncate" title={sourceNote}>{sourceNote}</span>
              </p>
            )}
            {showGroups && (
              <div
                className={segmentedClasses("usage-sort-bar w-full [&>button]:flex-1 [&>button]:min-w-0 [&>button]:truncate", {
                  display: "flex",
                  surface: "input",
                  padding: "px",
                  shadow: "thumb",
                  size: "toolbar",
                })}
                role="group"
                aria-label={t("Sort accounts")}
              >
                {([
                  { value: "manual", label: t("Saved order") },
                  { value: "remaining", label: t("Most left") },
                  { value: "used", label: t("Most used") },
                ] as const satisfies readonly { readonly value: UsageSort; readonly label: string }[]).map((option) => {
                  const active = settings.usageSort === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      className="usage-sort-option"
                      onClick={() => update({ usageSort: option.value })}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="usage-popover-body flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 bg-surface-well [scrollbar-width:thin] [&::-webkit-scrollbar]:w-[5px] [&::-webkit-scrollbar-thumb]:rounded-pill [&::-webkit-scrollbar-thumb]:bg-border-strong">
            {report === null && loading ? (
              <LoadingSkeleton />
            ) : groups.length === 0 ? (
              <p className="usage-note m-0 py-4 text-center text-text-dim text-xs" role="status">{t("No accounts yet.")}</p>
            ) : (
              <div className="usage-list flex flex-col gap-4">
                {groups.map((group) => (
                  <div key={group.id} className="usage-group flex flex-col gap-2">
                    <div className="usage-group-head flex items-center gap-1.5 px-0.5 text-text-strong text-meta font-semibold tracking-[var(--tracking-tight)] leading-none">
                      <AgentMark agent={PROVIDER_MARK[group.id]} size={15} />
                      <span>{PROVIDER_NAME[group.id]}</span>
                    </div>
                    <div className="flex flex-col gap-2.5">
                      {group.accounts.map((usage) => (
                        <Provider
                          key={usage.key}
                          usage={usage}
                          now={now}
                          count={count}
                          watching={watching || remoteSource}
                          remoteOriginName={sourceStatus?.kind === "remote" ? sourceStatus.name : undefined}
                          onLocalLogin={remoteSource ? undefined : onLocalLogin && ((paneId) => { setOpen(false); onLocalLogin(paneId); })}
                          onFollow={(request) => { setOpen(false); setFollowing(request); }}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          {latestCheckedAt !== null && groups.length > 0 && (
            <footer className="usage-popover-foot shrink-0 flex items-center justify-between gap-2 px-3 py-1.5 border-t border-border-hairline bg-panel text-2xs text-text-dim tabular-nums">
              <span className="inline-flex items-center gap-1 min-w-0 truncate">
                <Clock size={11} aria-hidden="true" className="shrink-0 opacity-75" />
                <span className="truncate">{lastSeen(new Date(latestCheckedAt).toISOString(), now)}</span>
              </span>
            </footer>
          )}
        </UiPopoverContent>
      </UiPopover>
      {following && onLocalLogin && <UsageSignInDialog request={following} onOpenTerminal={(paneId) => { setFollowing(null); onLocalLogin(paneId); }}
        onSignedIn={refresh} onClose={() => { setFollowing(null); stripRef.current?.focus(); }} />}
    </div>
  );
}
