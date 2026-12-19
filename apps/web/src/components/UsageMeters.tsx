import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronDown, ChevronRight, Layers, Monitor, RefreshCw, RotateCw, Server } from "lucide-react";

import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { ProviderUsage, UsageCredits, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import type { UsageLoginRequest } from "../../../../packages/protocol/usage-login.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useSettings } from "../lib/settings.ts";
import type { UsageCount, UsageGlance, UsageSort } from "../lib/settings-model.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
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
  windowPacePercent,
  windowSeverity,
  WARN_PERCENT,
  type ShownUsage,
  type WindowSeverity,
} from "../lib/usage.ts";
import { AgentMark } from "./AgentMark.tsx";
import { UiMenu, UiMenuContent, UiMenuRadioGroup, UiMenuRadioItem, UiMenuTrigger } from "./ui/Menu.tsx";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";
import { UsageSignInAgain } from "./UsageLocalLogin.tsx";
import { UsageSignInDialog } from "./UsageSignInDialog.tsx";

const FALLBACK_CHIPS = 4;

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
    case undefined: return t("{name} could not be reached.", { name });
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
        {accountCount > 1 && <span className="usage-chip-count pointer-events-none absolute -top-[4px] -right-[5px] inline-flex items-center justify-center min-w-[11px] h-[11px] px-[2px] rounded-full bg-bg-panel border border-border-strong font-mono text-[8px] font-semibold tabular-nums leading-none text-text-strong">{accountCount}</span>}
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
    ? "grid grid-cols-[minmax(0,1fr)_auto_auto] [@media(max-width:340px)]:grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1 text-xs"
    : "grid grid-cols-[minmax(0,1fr)_auto_auto] [@media(max-width:480px)]:grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1 text-xs";
  const label = compact
    ? `col-start-1 row-start-1 min-w-0 truncate ${stale ? "text-text-dim" : "text-text"}`
    : `min-w-0 [overflow-wrap:break-word] [@media(max-width:480px)]:col-start-1 [@media(max-width:480px)]:row-start-1 ${stale ? "text-text-dim" : "text-text"}`;
  const reset = compact
    ? "col-start-2 row-start-1 min-w-0 text-right text-text-dim text-2xs leading-[var(--lh-tight)] whitespace-nowrap [@media(max-width:340px)]:col-span-full [@media(max-width:340px)]:row-start-auto [@media(max-width:340px)]:order-2 [@media(max-width:340px)]:justify-self-start [@media(max-width:340px)]:text-left [@media(max-width:340px)]:whitespace-normal"
    : "text-text-dim whitespace-nowrap [@media(max-width:480px)]:col-span-full [@media(max-width:480px)]:order-2 [@media(max-width:480px)]:justify-self-start [@media(max-width:480px)]:text-2xs [@media(max-width:480px)]:leading-[var(--lh-tight)] [@media(max-width:480px)]:whitespace-normal [@media(max-width:480px)]:[overflow-wrap:break-word]";
  const valueColor = stale || over ? "text-text-dim" : high ? "text-status-blocked" : warn ? "text-notice" : "text-text-strong";
  const value = compact
    ? `col-start-3 row-start-1 min-w-0 justify-self-end text-right font-ui font-medium tabular-nums whitespace-nowrap [@media(max-width:340px)]:col-start-2 ${valueColor}`
    : `col-start-3 min-w-[var(--usage-value-min)] text-right font-ui font-medium tabular-nums whitespace-nowrap [@media(max-width:480px)]:col-start-2 [@media(max-width:480px)]:row-start-1 [@media(max-width:480px)]:min-w-0 [@media(max-width:480px)]:justify-self-end ${valueColor}`;
  const bar = compact
    ? `relative col-span-full order-1 h-[5px] rounded-pill bg-border-strong/80${stale ? " opacity-55" : ""}`
    : `relative col-span-full h-[5px] rounded-pill bg-border-strong/80 [@media(max-width:480px)]:order-1${stale ? " opacity-55" : ""}`;
  const fill = `block h-full rounded-[inherit] transition-[width] duration-200 ${stale ? "bg-text-dim" : high ? "bg-status-blocked" : warn ? "bg-notice" : "bg-text/55"}`;
  return { row, label, reset, value, bar, fill };
}

function MeterBar({
  label,
  value,
  text,
  pace,
  elapsed,
  barClass,
  fillClass,
}: {
  readonly label: string;
  readonly value: number;
  readonly text: string;
  readonly pace: number | null;
  readonly elapsed: number | null;
  readonly barClass: string;
  readonly fillClass: string;
}) {
  const t = useT();
  const paceTitle = elapsed === null ? undefined : t("Elapsed time: {percent}", { percent: formatPercent(elapsed) });
  return (
    <span className={`usage-bar ${barClass}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={text} title={paceTitle}>
      <span className="block relative w-full h-full overflow-hidden rounded-[inherit]">
        <span className={`usage-bar-fill ${fillClass}`} style={{ width: value > 0 ? `max(4px, ${value}%)` : 0 }} />
      </span>
      {pace !== null && (
        <span
          aria-hidden="true"
          className="usage-bar-pace pointer-events-none absolute top-[-1.5px] bottom-[-1.5px] w-[1.5px] -translate-x-1/2 rounded-pill bg-text-strong/80 shadow-[0_0_0_1px_var(--bg-panel)]"
          style={{ left: `${pace}%` }}
        />
      )}
    </span>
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
  const pace = over || stale ? null : windowPacePercent(window, count, now);
  const elapsed = over || stale ? null : windowPacePercent(window, "used", now);
  const resetTooltip = reset
    ? `${t("Resets in {time}", { time: reset })}${resetAt ? ` · ${resetAt}` : ""}`
    : resetAt ?? undefined;
  return (
    <div className={`usage-row${lv} ${cls.row}`}>
      <span className={`usage-row-label ${cls.label}`} title={shownLabel !== fullLabel ? fullLabel : undefined}>{shownLabel}</span>
      {over ? <span className={`usage-row-reset ${cls.reset}`}>{t("Reset since last read")}</span>
        : reset && (compact
          ? <span className={`usage-row-reset ${cls.reset} inline-flex items-center justify-end gap-[3px]`} title={resetTooltip} aria-label={t("Resets in {time}", { time: reset })}>
            <RotateCw size={10} aria-hidden="true" className="opacity-65 shrink-0" />
            <span>{reset}</span>
          </span>
          : <span className={`usage-row-reset ${cls.reset}`} title={resetAt ?? undefined}>{t("Resets in {time}", { time: reset })}</span>)}
      <span className={`usage-row-value ${cls.value}`}>{text}</span>
      <MeterBar label={fullLabel} value={value} text={text} pace={pace} elapsed={elapsed} barClass={cls.bar} fillClass={cls.fill} />
    </div>
  );
}

function CreditsRow({ credits, count, compact, stale }: { credits: UsageCredits; count: UsageCount; compact: boolean; stale: boolean }) {
  const t = useT();
  const label = credits.kind === "spend" ? t("Usage credits") : t("Credits");
  const text = creditsText(credits);
  const used = credits.kind === "spend" ? credits.used_percent : null;
  const value = used === null ? null : count === "left" ? Math.round((100 - used) * 10) / 10 : used;
  const severity: WindowSeverity = used !== null && used >= HIGH_PERCENT ? "high" : used !== null && used >= WARN_PERCENT ? "warn" : "ok";
  const cls = rowClasses(compact, stale, severity);
  return (
    <div className={`usage-row${severity === "high" ? " is-high" : severity === "warn" ? " is-warn" : ""} ${cls.row}`}>
      <span className={`usage-row-label ${cls.label}`}>{label}</span>
      <span className={`usage-row-value ${cls.value}`}>{text}</span>
      {value !== null && <MeterBar label={label} value={value} text={text} pace={null} elapsed={null} barClass={cls.bar} fillClass={cls.fill} />}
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
  return (
    <div
      className={`usage-rows flex flex-col [--usage-value-min:5.5em] data-[usage-count=left]:[--usage-value-min:7em] ${compact ? "gap-[var(--space-2)]" : "gap-[var(--space-1-5)] [@media(max-width:480px)]:gap-[var(--space-2-5)]"}`}
      data-usage-count={count}
    >
      {primary.map((window, index) => (
        <WindowRow key={`p-${index}`} window={window} now={now} count={count} compact={compact} stale={stale} />
      ))}
      {secondary.length > 0 && (
        <div className="usage-secondary flex flex-col gap-1.5">
          <button
            type="button"
            aria-expanded={showSecondary}
            aria-label={t("Model limits")}
            onClick={() => setShowSecondary((open) => !open)}
            className="usage-secondary-toggle flex items-center gap-1 min-w-0 w-full px-0 py-0.5 border-0 bg-transparent text-left text-2xs text-text-dim hover:text-text cursor-pointer"
          >
            {showSecondary ? <ChevronDown size={12} aria-hidden="true" className="shrink-0 opacity-75" /> : <ChevronRight size={12} aria-hidden="true" className="shrink-0 opacity-75" />}
            <span className="truncate">{showSecondary ? t("Model limits") : secondarySummary}</span>
          </button>
          {showSecondary && (
            <div className="usage-secondary-rows flex flex-col gap-[var(--space-2)] pl-2.5 border-l border-border/80">
              {secondary.map((window, index) => (
                <WindowRow key={`s-${index}`} window={window} now={now} count={count} compact={compact} stale={stale} shortLabel={secondaryScopeName(window, t)} />
              ))}
            </div>
          )}
        </div>
      )}
      {usage.credits && <CreditsRow credits={usage.credits} count={count} compact={compact} stale={stale} />}
      {usage.resets && (() => {
        const expires = formatResetIn(usage.resets.expires_at, now);
        return (
          <div className={`usage-row ${resetsCls.row}`}>
            <span className={`usage-row-label ${resetsCls.label}`}>{t("Limit resets")}</span>
            {expires && (compact
              ? <span className={`usage-row-reset ${resetsCls.reset} inline-flex items-center justify-end gap-[3px]`} title={t("Expires in {time}", { time: expires })}>
                <RotateCw size={10} aria-hidden="true" className="opacity-65 shrink-0" />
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
  grouped,
  onLocalLogin,
  onFollow,
  watching,
  remoteOriginName,
}: {
  usage: ShownUsage;
  now: number;
  count: UsageCount;
  grouped: boolean;
  onLocalLogin: ((paneId: string) => void) | undefined;
  onFollow: (request: Extract<UsageLoginRequest, { provider: "claude" | "codex" }>) => void;
  watching: boolean;
  remoteOriginName?: string | undefined;
}) {
  const t = useT();
  const statusline = useStatuslineSwitch(false);
  const name = PROVIDER_NAME[usage.id];
  const offered = onLocalLogin !== undefined && canSignInAgain(usage);
  const problem = problemText(t, usage, offered);
  const recorded = recordedNote(usage, now);
  const sourceLabel = usage.originPc !== undefined
    ? (isHubAccount(usage) ? `${usage.originPc} · ${t("Hub")}` : usage.originPc)
    : usage.mergedSources === "local+hub"
      ? `${remoteOriginName ?? t("This PC")} · ${t("Hub")}`
      : isHubAccount(usage) ? t("Hub") : null;
  return (
    <section
      className={`usage-provider${usage.recorded?.stale ? " is-stale" : ""} flex flex-col gap-1.5 ${
        grouped
          ? "rounded-lg border border-border/70 bg-bg/55 px-2.5 py-2"
          : "pt-2.5 first:pt-0 border-t first:border-t-0 border-border/70"
      }`}
      aria-label={usageName(usage)}
    >
      <header className="usage-provider-head flex items-center gap-1.5 min-w-0">
        {grouped ? (
          <>
            <span className="usage-account min-w-0 flex-1 overflow-hidden text-text-strong text-xs font-medium text-ellipsis whitespace-nowrap" title={usage.account ?? undefined}>{usage.account ?? name}</span>
            {usage.plan && <span className="usage-plan inline-flex items-center h-[18px] px-1.5 border border-border rounded-pill text-text-dim font-mono text-[10px] capitalize shrink-0">{usage.plan}</span>}
            {sourceLabel && <span className="usage-source inline-flex items-center h-[18px] px-1.5 border border-border rounded-pill text-text-dim font-mono text-[10px] whitespace-nowrap shrink-0">{sourceLabel}</span>}
          </>
        ) : (
          <>
            <AgentMark agent={PROVIDER_MARK[usage.id]} size={15} />
            <span className="usage-provider-name text-text-strong text-xs font-semibold shrink-0">{name}</span>
            {usage.plan && <span className="usage-plan inline-flex items-center h-[18px] px-1.5 border border-border rounded-pill text-text-dim font-mono text-[10px] capitalize shrink-0">{usage.plan}</span>}
            {sourceLabel && <span className="usage-source inline-flex items-center h-[18px] px-1.5 border border-border rounded-pill text-text-dim font-mono text-[10px] whitespace-nowrap shrink-0">{sourceLabel}</span>}
            {usage.account && <span className="usage-account flex-auto min-w-0 overflow-hidden text-text-dim text-2xs text-right text-ellipsis whitespace-nowrap" title={usage.account}>{usage.account}</span>}
          </>
        )}
      </header>
      {recorded && <p className="usage-note usage-recorded m-0 text-text-dim text-2xs [&>span]:block">{recorded.map((line) => <span key={line}>{line}</span>)}</p>}
      <UsageProblemNote usage={usage} offered={offered} />
      {offered && <UsageSignInAgain usage={usage} onStarted={onLocalLogin} onFollow={onFollow} />}
      {/* Claude's endpoint refused (a 403 to a token that has not expired), limited or failed: the status line can stand in */}
      {usage.statusline_offer && !watching && <button type="button" className="btn btn-ghost usage-offer justify-self-start text-xs" disabled={statusline.busy} onClick={() => void statusline.set(true)}>
        {t("Read from Claude's status line instead")}
      </button>}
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
    <div className="usage-loading flex flex-col gap-3 py-1" role="status" aria-busy="true">
      {[0, 1].map((row) => (
        <div key={row} className="flex flex-col gap-1.5 pt-2 first:pt-0 border-t first:border-t-0 border-border/60 animate-pulse motion-reduce:animate-none">
          <div className="flex items-center justify-between gap-2">
            <span className="h-3 w-24 rounded-sm bg-border/80" />
            <span className="h-3 w-16 rounded-sm bg-border/60" />
          </div>
          <span className="h-[5px] w-full rounded-pill bg-border/70" />
          <span className="h-[5px] w-4/5 rounded-pill bg-border/50" />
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

  useEffect(() => { if (!drawn) setOpen(false); }, [drawn]);
  useEffect(() => {
    if (!settings.showUsage) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, [settings.showUsage, open]);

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
          sideOffset={4}
          role="dialog"
          aria-label={t("Subscription usage")}
          initialFocus={false}
          finalFocus={stripRef}
          className="usage-popover flex flex-col gap-2 w-[min(416px,calc(100vw-24px))] [scrollbar-width:thin] [&::-webkit-scrollbar]:w-[5px] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border-strong max-h-[min(calc(var(--app-height,100dvh)-160px),var(--available-height))] overflow-y-auto overscroll-contain pt-2.5 px-3 pb-3 [background:var(--bg-panel)]"
        >
          <header className="usage-popover-head flex items-center gap-1.5 min-w-0">
            <span className="shrink-0 text-text-strong text-xs font-semibold">{t("Subscription usage")}</span>
            {selectable && (
              <UiMenu>
                <UiMenuTrigger
                  disabled={watching}
                  aria-label={`${t("Read usage from")} · ${sourceName}`}
                  title={sourceName}
                  className="usage-source-trigger inline-flex items-center gap-1 min-w-0 max-w-[168px] h-6 px-2 rounded-md border border-border bg-bg/80 text-2xs font-medium text-text cursor-pointer hover:bg-hover data-[popup-open]:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-60 [@media(pointer:coarse)]:min-h-8"
                >
                  <SourceIcon size={12} aria-hidden="true" className="shrink-0 text-text-dim" />
                  <span className="truncate flex-1 text-left">{sourceName}</span>
                  <ChevronDown size={11} aria-hidden="true" className="shrink-0 text-text-dim" />
                </UiMenuTrigger>
                <UiMenuContent overModal side="bottom" align="start" sideOffset={4} aria-label={t("Read usage from")}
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
            <div className="ml-auto flex items-center gap-1 shrink-0">
              <button
                type="button"
                className="usage-count-toggle inline-flex items-center h-6 px-1.5 rounded-md border border-border/80 bg-transparent text-2xs font-medium text-text-dim hover:text-text hover:bg-hover cursor-pointer whitespace-nowrap"
                onClick={() => update({ usageCount: count === "left" ? "used" : "left" })}
              >
                {count === "left" ? t("Remaining") : t("Used")}
              </button>
              {/* busy, not disabled: a disabled button drops focus, and Escape with it */}
              <button type="button" className="icon-button w-6 h-6" aria-label={t("Refresh")} title={t("Refresh")} aria-busy={loading} onClick={() => { if (!loading) refresh(); }}>
                <RefreshCw size={13} aria-hidden="true" className={loading ? "is-spinning animate-[boot-spin_0.8s_steps(8)_infinite] motion-reduce:animate-none" : undefined} />
              </button>
            </div>
          </header>
          {sourceNote && <p className="usage-note usage-source-note m-0 px-2 py-1 rounded-md border border-border/70 bg-bg/60 text-text-dim text-2xs" role="status">{sourceNote}</p>}
          {showGroups && (
            <div className="usage-sort-bar grid grid-cols-3 gap-[2px] p-[2px] rounded-md border border-border/80 bg-bg/70" role="group" aria-label={t("Sort accounts")}>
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
                    className={`usage-sort-option px-1.5 py-[3px] border-0 rounded-sm font-ui text-2xs font-medium cursor-pointer truncate ${active ? "bg-elevated text-text-strong shadow-[inset_0_0_0_1px_var(--border-strong)]" : "bg-transparent text-text-dim hover:text-text"}`}
                    onClick={() => update({ usageSort: option.value })}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          )}
          {report === null && loading ? (
            <LoadingSkeleton />
          ) : groups.length === 0 ? (
            <p className="usage-note m-0 py-3 text-center text-text-dim text-xs" role="status">{t("No accounts yet.")}</p>
          ) : (
            <div className="usage-list flex flex-col gap-2.5">
              {groups.map((group) => group.accounts.length > 1 ? (
                <div key={group.id} className="usage-group flex flex-col gap-1.5 pt-2.5 first:pt-0 border-t first:border-t-0 border-border/70">
                  <div className="usage-group-head flex items-center gap-1.5 text-text-strong text-xs font-semibold">
                    <AgentMark agent={PROVIDER_MARK[group.id]} size={15} />
                    <span>{PROVIDER_NAME[group.id]}</span>
                    <span className="ml-auto font-mono text-2xs font-normal text-text-dim tabular-nums">{group.accounts.length}</span>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {group.accounts.map((usage) => (
                      <Provider
                        key={usage.key}
                        usage={usage}
                        now={now}
                        count={count}
                        grouped
                        watching={watching || remoteSource}
                        remoteOriginName={sourceStatus?.kind === "remote" ? sourceStatus.name : undefined}
                        onLocalLogin={remoteSource ? undefined : onLocalLogin && ((paneId) => { setOpen(false); onLocalLogin(paneId); })}
                        onFollow={(request) => { setOpen(false); setFollowing(request); }}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <Provider
                  key={group.accounts[0]!.key}
                  usage={group.accounts[0]!}
                  now={now}
                  count={count}
                  grouped={false}
                  watching={watching || remoteSource}
                  remoteOriginName={sourceStatus?.kind === "remote" ? sourceStatus.name : undefined}
                  onLocalLogin={remoteSource ? undefined : onLocalLogin && ((paneId) => { setOpen(false); onLocalLogin(paneId); })}
                  onFollow={(request) => { setOpen(false); setFollowing(request); }}
                />
              ))}
            </div>
          )}
        </UiPopoverContent>
      </UiPopover>
      {following && onLocalLogin && <UsageSignInDialog request={following} onOpenTerminal={(paneId) => { setFollowing(null); onLocalLogin(paneId); }}
        onSignedIn={refresh} onClose={() => { setFollowing(null); stripRef.current?.focus(); }} />}
    </div>
  );
}
