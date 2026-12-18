import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { RefreshCw } from "lucide-react";

import type { ProviderUsage, UsageCredits, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useSettings } from "../lib/settings.ts";
import type { UsageCount, UsageGlance, UsageSort } from "../lib/settings-model.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { canSignInAgain, creditsText, formatPercent, formatResetAt, formatResetIn, glanceWindow, HIGH_PERCENT, isHubAccount, meterPercent, meterText, PROVIDER_MARK, PROVIDER_NAME, recordedNote, startedOver, usageName, usageSourceNote, useStatuslineSwitch, useUsage, visibleUsageAccounts, windowLabel, type ShownUsage } from "../lib/usage.ts";
import { AgentMark } from "./AgentMark.tsx";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";
import { UsageSignInAgain } from "./UsageLocalLogin.tsx";
import { UsageSignInDialog } from "./UsageSignInDialog.tsx";
import type { UsageLoginRequest } from "../../../../packages/protocol/usage-login.ts";

const FALLBACK_CHIPS = 4;

function level(window: UsageWindow | null, now: number): string {
  if (window === null) return "";
  return startedOver(window, now) ? " is-over" : window.used_percent >= HIGH_PERCENT ? " is-high" : "";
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
    return <p className="usage-note text-text-dim m-0 text-sm">{t("This PC's sign-in expired. Showing limits from the hub.")}</p>;
  }
  const problem = problemText(t, usage, offered);
  return problem && <p className={`usage-note${isError(usage) ? " is-problem text-status-blocked" : " text-text-dim"} m-0 text-sm`}>{problem}</p>;
}

function otherHigh(usage: ProviderUsage, shown: UsageWindow | null, now: number): UsageWindow | null {
  return usage.windows.find((window) => window !== shown && level(window, now) === " is-high") ?? null;
}

function Chip({ usage, count, glance, now }: { usage: ShownUsage; count: UsageCount; glance: UsageGlance; now: number }) {
  const window = glanceWindow(usage, glance);
  const value = shownPercent(window, count, now);
  const lv = level(window, now);
  const high = lv === " is-high";
  const over = lv === " is-over";
  const problem = Boolean(usage.problem && !usage.recorded && !usage.readOn);
  const recorded = Boolean(usage.recorded);
  const stale = Boolean(usage.recorded?.stale);
  const valueColor = stale || over ? "text-text-dim" : high ? "text-status-blocked" : "text-text";
  const barFill = high && !stale
    ? "[background:linear-gradient(to_right,var(--status-blocked)_var(--fill),var(--border-strong)_var(--fill))]"
    : "[background:linear-gradient(to_right,var(--text-dim)_var(--fill),var(--border-strong)_var(--fill))]";
  return (
    <span className={`usage-chip${lv}${problem ? " has-problem opacity-55" : ""}${recorded ? " is-recorded" : ""}${stale ? " is-stale [&_.agent-mark]:opacity-55" : ""} relative inline-flex flex-none items-center gap-[3px] h-[var(--chip-h)] px-[2px] pb-[2px]`}>
      <AgentMark agent={PROVIDER_MARK[usage.id]} size={14} />
      <span className={`usage-chip-value font-mono text-2xs tabular-nums leading-none whitespace-nowrap ${valueColor}`}>{window && !startedOver(window, now) ? formatPercent(value) : "—"}</span>
      <span className={`usage-chip-bar absolute right-[2px] bottom-0 left-[2px] h-[2px] rounded-pill ${barFill}${recorded ? " [-webkit-mask-image:repeating-linear-gradient(to_right,var(--text)_0_2px,transparent_2px_4px)] [mask-image:repeating-linear-gradient(to_right,var(--text)_0_2px,transparent_2px_4px)]" : ""}${stale ? " opacity-55" : ""}`} style={{ "--fill": `${value}%` } as CSSProperties} />
    </span>
  );
}

function rowClasses(compact: boolean, stale: boolean, high: boolean, over: boolean) {
  const row = compact
    ? "grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1 text-xs"
    : "grid grid-cols-[minmax(0,1fr)_auto_auto] [@media(max-width:480px)]:grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1 text-xs";
  const label = compact
    ? `col-start-1 row-start-1 min-w-0 [overflow-wrap:break-word] ${stale ? "text-text-dim" : "text-text"}`
    : `min-w-0 [overflow-wrap:break-word] [@media(max-width:480px)]:col-start-1 [@media(max-width:480px)]:row-start-1 ${stale ? "text-text-dim" : "text-text"}`;
  const reset = compact
    ? "col-span-full order-2 justify-self-start text-text-dim text-2xs leading-[var(--lh-tight)] whitespace-normal [overflow-wrap:break-word]"
    : "text-text-dim whitespace-nowrap [@media(max-width:480px)]:col-span-full [@media(max-width:480px)]:order-2 [@media(max-width:480px)]:justify-self-start [@media(max-width:480px)]:text-2xs [@media(max-width:480px)]:leading-[var(--lh-tight)] [@media(max-width:480px)]:whitespace-normal [@media(max-width:480px)]:[overflow-wrap:break-word]";
  const valueColor = stale || over ? "text-text-dim" : high ? "text-status-blocked" : "text-text-strong";
  const value = compact
    ? `col-start-2 row-start-1 min-w-0 justify-self-end text-right font-ui tabular-nums whitespace-nowrap ${valueColor}`
    : `col-start-3 min-w-[var(--usage-value-min)] text-right font-ui tabular-nums whitespace-nowrap [@media(max-width:480px)]:col-start-2 [@media(max-width:480px)]:row-start-1 [@media(max-width:480px)]:min-w-0 [@media(max-width:480px)]:justify-self-end ${valueColor}`;
  const bar = compact
    ? `relative col-span-full order-1 h-1 overflow-hidden rounded-pill bg-border-strong${stale ? " opacity-55" : ""}`
    : `relative col-span-full h-1 overflow-hidden rounded-pill bg-border-strong [@media(max-width:480px)]:order-1${stale ? " opacity-55" : ""}`;
  const fill = `block h-full rounded-[inherit] ${stale ? "bg-text-dim" : high ? "bg-status-blocked" : "bg-text-dim"}`;
  return { row, label, reset, value, bar, fill };
}

function CreditsRow({ credits, count, compact, stale }: { credits: UsageCredits; count: UsageCount; compact: boolean; stale: boolean }) {
  const t = useT();
  const label = credits.kind === "spend" ? t("Usage credits") : t("Credits");
  const text = creditsText(credits);
  const used = credits.kind === "spend" ? credits.used_percent : null;
  const value = used === null ? null : count === "left" ? Math.round((100 - used) * 10) / 10 : used;
  const high = used !== null && used >= HIGH_PERCENT;
  const cls = rowClasses(compact, stale, high, false);
  return (
    <div className={`usage-row${high ? " is-high" : ""} ${cls.row}`}>
      <span className={`usage-row-label ${cls.label}`}>{label}</span>
      <span className={`usage-row-value ${cls.value}`}>{text}</span>
      {value !== null && <span className={`usage-bar ${cls.bar}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={text}>
        <span className={cls.fill} style={{ width: value > 0 ? `max(4px, ${value}%)` : 0 }} />
      </span>}
    </div>
  );
}

/** an account's limits, one row each with its bar (the popover and Settings → Usage) */
export function UsageWindowRows({ usage, now, count, compact = false }: { usage: ProviderUsage; now: number; count: UsageCount; compact?: boolean }) {
  const t = useT();
  if (usage.windows.length === 0 && !usage.credits && !usage.resets) return null;
  const stale = Boolean(usage.recorded?.stale);
  const resetsCls = rowClasses(compact, stale, false, false);
  return (
    <div
      className={`usage-rows flex flex-col [--usage-value-min:5.5em] data-[usage-count=left]:[--usage-value-min:7em] ${compact ? "gap-[var(--space-2-5)]" : "gap-[var(--space-1-5)] [@media(max-width:480px)]:gap-[var(--space-2-5)]"}`}
      data-usage-count={count}
    >
      {usage.windows.map((window, index) => {
        const over = startedOver(window, now);
        const reset = formatResetIn(window.resets_at, now);
        const value = shownPercent(window, count, now);
        const text = shownText(window, count, now);
        const lv = level(window, now);
        const cls = rowClasses(compact, stale, lv === " is-high", over);
        return (
          <div key={index} className={`usage-row${lv} ${cls.row}`}>
            <span className={`usage-row-label ${cls.label}`}>{windowLabel(window)}</span>
            {over ? <span className={`usage-row-reset ${cls.reset}`}>{t("Reset since last read")}</span>
              : reset && <span className={`usage-row-reset ${cls.reset}`} title={formatResetAt(window.resets_at) ?? undefined}>{t("Resets in {time}", { time: reset })}</span>}
            <span className={`usage-row-value ${cls.value}`}>{text}</span>
            <span className={`usage-bar ${cls.bar}`} role="meter" aria-label={windowLabel(window)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={text}>
              <span className={cls.fill} style={{ width: value > 0 ? `max(4px, ${value}%)` : 0 }} />
            </span>
          </div>
        );
      })}
      {usage.credits && <CreditsRow credits={usage.credits} count={count} compact={compact} stale={stale} />}
      {usage.resets && (() => {
        const expires = formatResetIn(usage.resets.expires_at, now);
        return (
          <div className={`usage-row ${resetsCls.row}`}>
            <span className={`usage-row-label ${resetsCls.label}`}>{t("Limit resets")}</span>
            {expires && <span className={`usage-row-reset ${resetsCls.reset}`}>{t("Expires in {time}", { time: expires })}</span>}
            <span className={`usage-row-value ${resetsCls.value}`}>{t("{n} left", { n: usage.resets.available })}</span>
          </div>
        );
      })()}
    </div>
  );
}

function Provider({ usage, now, count, onLocalLogin, onFollow, watching, remoteOriginName }: { usage: ShownUsage; now: number; count: UsageCount; onLocalLogin: ((paneId: string) => void) | undefined; onFollow: (request: Extract<UsageLoginRequest, { provider: "claude" | "codex" }>) => void; watching: boolean; remoteOriginName?: string | undefined }) {
  const t = useT();
  const statusline = useStatuslineSwitch(false);
  const name = PROVIDER_NAME[usage.id];
  const offered = onLocalLogin !== undefined && canSignInAgain(usage);
  const problem = problemText(t, usage, offered);
  const recorded = recordedNote(usage, now);
  const sourceLabel = usage.mergedSources === "local+hub"
    ? `${remoteOriginName ?? t("This PC")} · ${t("Hub")}`
    : isHubAccount(usage) ? t("Hub") : null;
  return (
    <section className={`usage-provider${usage.recorded?.stale ? " is-stale" : ""} flex flex-col gap-2 pt-2 border-t border-border`} aria-label={usageName(usage)}>
      <header className="usage-provider-head flex items-center gap-2 min-w-0">
        <AgentMark agent={PROVIDER_MARK[usage.id]} size={16} />
        <span className="usage-provider-name text-text-strong text-sm font-semibold">{name}</span>
        {usage.plan && <span className="usage-plan inline-flex items-center h-[var(--chip-h)] px-2 border border-border rounded-pill text-text-dim font-mono text-2xs capitalize">{usage.plan}</span>}
        {sourceLabel && <span className="usage-source inline-flex items-center h-[var(--chip-h)] px-2 border border-border rounded-pill text-text-dim font-mono text-2xs whitespace-nowrap">{sourceLabel}</span>}
        {usage.account && <span className="usage-account flex-auto min-w-0 overflow-hidden text-text-dim text-2xs text-right text-ellipsis whitespace-nowrap" title={usage.account}>{usage.account}</span>}
      </header>
      {recorded && <p className="usage-note usage-recorded m-0 text-text-dim text-xs [&>span]:block">{recorded.map((line) => <span key={line}>{line}</span>)}</p>}
      <UsageProblemNote usage={usage} offered={offered} />
      {offered && <UsageSignInAgain usage={usage} onStarted={onLocalLogin} onFollow={onFollow} />}
      {/* Claude's endpoint refused (a 403 to a token that has not expired), limited or failed: the status line can stand in */}
      {usage.statusline_offer && !watching && <button type="button" className="btn btn-ghost usage-offer justify-self-start text-sm" disabled={statusline.busy} onClick={() => void statusline.set(true)}>
        {t("Read from Claude's status line instead")}
      </button>}
      {statusline.error && <p className="usage-note is-problem m-0 text-status-blocked text-sm" role="alert">{statusline.error}</p>}
      {/* turned on here, the numbers come once Claude next draws its line: say so instead of leaving "expired" alone */}
      {statusline.state?.installed && usage.problem !== null && !usage.statusline_offer && <p className="usage-note m-0 text-text-dim text-sm" role="status">{t("On. Claude's limits show once Claude Code next draws its status line.")}</p>}
      <UsageWindowRows usage={usage} now={now} count={count} compact />
      {usage.windows.length === 0 && !usage.credits && !usage.resets && !problem && <p className="usage-note m-0 text-text-dim text-sm">{t("No limits reported")}</p>}
    </section>
  );
}

/** `watching`: a watching device is not offered what it cannot turn on or sign in to */
export function UsageMeters({ onLocalLogin, watching = false }: { /** opens a sign-in tab; a watching device has none */ readonly onLocalLogin?: ((paneId: string) => void) | undefined; readonly watching?: boolean | undefined }) {
  const t = useT();
  const { settings, update } = useSettings();
  const { report, loading, refresh, sourceStatus } = useUsage(settings.showUsage, settings.usageSource);
  const remoteSource = sourceStatus?.kind === "remote";
  const sourceNote = sourceStatus ? usageSourceNote(sourceStatus) : null;
  const [open, setOpen] = useState(false);
  const [following, setFollowing] = useState<Extract<UsageLoginRequest, { provider: "claude" | "codex" }> | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const { groups, accounts: shown } = report
    ? visibleUsageAccounts(report.providers, remoteSource ? [] : settings.usageOrder, remoteSource ? [] : settings.usageHidden, settings.usageSort, settings.usageGlance, now)
    : { groups: [], accounts: [] };
  const showGroups = groups.some((group) => group.accounts.length > 1);
  const drawn = settings.showUsage && shown.length > 0;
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
  });

  const count = settings.usageCount;
  if (!drawn) return null;
  const fits = room ?? { all: FALLBACK_CHIPS, folding: FALLBACK_CHIPS - 1 };
  const chips = shown.length > fits.all ? shown.slice(0, fits.folding) : shown;
  const folded = shown.length - chips.length;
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
          aria-label={`${t("Subscription usage")}: ${summary}`}
          title={summary}
        >
          {chips.map((usage) => <Chip key={usage.key} usage={usage} count={count} glance={settings.usageGlance} now={now} />)}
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
          className="usage-popover flex flex-col gap-2 w-[min(calc(var(--sidebar-w)-var(--space-6)),calc(100vw-var(--space-6)))] max-h-[min(calc(var(--app-height,100dvh)-160px),var(--available-height))] overflow-y-auto overscroll-contain pt-2 px-3 pb-3 [background:var(--bg-panel)]"
        >
          <header className="usage-popover-head flex items-center justify-between text-text-dim text-2xs font-semibold tracking-[var(--tracking-caps)] uppercase">
            <span>{t("Subscription usage")}</span>
            {/* busy, not disabled: a disabled button drops focus, and Escape with it */}
            <button type="button" className="icon-button" aria-label={t("Refresh")} title={t("Refresh")} aria-busy={loading} onClick={() => { if (!loading) refresh(); }}>
              <RefreshCw aria-hidden="true" className={loading ? "is-spinning animate-[boot-spin_0.8s_steps(8)_infinite] motion-reduce:animate-none" : undefined} />
            </button>
          </header>
          {sourceNote && <p className="usage-note usage-source-note m-0 text-text-dim text-xs" role="status">{sourceNote}</p>}
          {showGroups && (
            <div className="usage-sort-bar grid grid-cols-3 gap-[2px] p-[2px] rounded-md border border-border bg-bg" role="group" aria-label={t("Sort accounts")}>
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
                    className={`usage-sort-option px-1.5 py-1 border-0 rounded-sm font-ui text-2xs font-medium cursor-pointer truncate ${active ? "bg-elevated text-text-strong shadow-[inset_0_0_0_1px_var(--border-strong)]" : "bg-transparent text-text-dim hover:text-text"}`}
                    onClick={() => update({ usageSort: option.value })}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          )}
          {groups.map((group) => (
            <Fragment key={group.id}>
              {showGroups && (
                <div className="usage-group-head flex items-center justify-between pt-1 text-text-dim text-2xs font-semibold tracking-[var(--tracking-caps)] uppercase">
                  <span>{PROVIDER_NAME[group.id]}</span>
                  <span className="font-mono font-normal tabular-nums">{group.accounts.length}</span>
                </div>
              )}
              {group.accounts.map((usage) => <Provider key={usage.key} usage={usage} now={now} count={count} watching={watching || remoteSource} remoteOriginName={sourceStatus?.kind === "remote" ? sourceStatus.name : undefined} onLocalLogin={remoteSource ? undefined : onLocalLogin && ((paneId) => { setOpen(false); onLocalLogin(paneId); })}
                onFollow={(request) => { setOpen(false); setFollowing(request); }} />)}
            </Fragment>
          ))}
        </UiPopoverContent>
      </UiPopover>
      {following && onLocalLogin && <UsageSignInDialog request={following} onOpenTerminal={(paneId) => { setFollowing(null); onLocalLogin(paneId); }}
        onSignedIn={refresh} onClose={() => { setFollowing(null); stripRef.current?.focus(); }} />}
    </div>
  );
}
