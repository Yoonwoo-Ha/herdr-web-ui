import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ProviderUsage, StatuslineState, UsageCredits, UsageProviderId, UsageRecorded, UsageRecorder, UsageReport, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { isSharedUsageKey, RECORDED_STALE_AFTER_MS } from "../../../../packages/protocol/usage.ts";
import {
  isBetterUsageReading,
  isHubUsageKey,
  mergeUsageWindows,
  readAtOnDeviceMs,
  usageHasNumbers,
  usageIsCurrent,
  type MergedUsage,
} from "../../../../packages/protocol/usage-merge.ts";
import { ApiError } from "@ovis/sdk/host";
import { fetchStatusline, setStatusline } from "./api.ts";
import type { UsageCount, UsageGlance, UsageSort } from "./settings-model.ts";
import { currentLocale, t } from "./i18n.ts";
import { lastSeen } from "./lastSeen.ts";
import { PROVIDER_NAME } from "./usage-provider-names.ts";
import {
  canReadUsageFromMachine,
  canonicalUsageSourceValue,
  eligibleUsageRemotes,
  getDisabledUsageSnapshot,
  getUsageMachines,
  getUsagePc,
  getUsageSlotSnapshot,
  goneBy,
  heldReport,
  matchesUsageSource,
  normalizeUsageSourceId,
  refreshUsageStore,
  registerLocalPersistHook,
  resolveUsageSource,
  setUsageMachines,
  setUsagePc,
  subscribeUsageMachines,
  subscribeUsagePc,
  subscribeUsageSlot,
  usageMachineServerId,
  type DeviceTime,
  type HeldReport,
  type ResolvedUsageSource,
  type UsageFallbackReason,
  type UsageMachine,
  type UsagePc,
  type UsageSkippedPc,
  type UsageSourceStatus,
} from "./usageStore.ts";

export { PROVIDER_NAME } from "./usage-provider-names.ts";
export { ALL_USAGE_MACHINES } from "../../../../packages/protocol/usage-merge.ts";
export {
  canReadUsageFromMachine,
  canonicalUsageSourceValue,
  eligibleUsageRemotes,
  goneBy,
  heldReport,
  matchesUsageSource,
  normalizeUsageSourceId,
  refreshUsageStore,
  resolveUsageSource,
  setUsageMachines,
  setUsagePc,
  usageMachineServerId,
  type DeviceTime,
  type HeldReport,
  type ResolvedUsageSource,
  type UsageFallbackReason,
  type UsageMachine,
  type UsagePc,
  type UsageSkippedPc,
  type UsageSourceStatus,
};

export const WARN_PERCENT = 65;
export const HIGH_PERCENT = 80;

export const PROVIDER_MARK: Readonly<Record<UsageProviderId, string>> = {
  claude: "claude", codex: "codex", cursor: "cursor", copilot: "copilot", grok: "grok", antigravity: "agy", opencode: "opencode", devin: "devin", kimi: "kimi",
};

export const WINDOW_LABEL: Readonly<Record<UsageWindow["kind"], string>> = {
  session: "Session",
  day: "Daily",
  week: "Weekly",
  month: "Monthly",
};

export const RECORDER_NAME: Readonly<Record<UsageRecorder, string>> = { omp: "Oh My Pi", gjc: "Gajae Code" };

function recorderName(by: string): string {
  return (RECORDER_NAME as Readonly<Record<string, string | undefined>>)[by] ?? by;
}

export function providerForAgent(agent: string | null | undefined): UsageProviderId | null {
  return (Object.keys(PROVIDER_MARK) as UsageProviderId[]).find((id) => PROVIDER_MARK[id] === agent) ?? null;
}

/**
 * The providers a pi-family harness (gjc, omp, omo, pi) names that only a subscription signs in to:
 * `openai-codex` is ChatGPT's sign-in, `anthropic-subscription` OmO's Claude one (it runs Claude
 * Code). A plain `anthropic` is recorded the same for a Claude sign-in and an API key, so it, like
 * any other provider, is no plan.
 */
const PLAN_PROVIDER: Readonly<Record<string, UsageProviderId>> = { "anthropic-subscription": "claude", "openai-codex": "codex" };

export function planForPane(agent: string | null | undefined, provider: string | null | undefined): UsageProviderId | null {
  return providerForAgent(agent) ?? (provider && Object.hasOwn(PLAN_PROVIDER, provider) ? PLAN_PROVIDER[provider]! : null);
}

/** The plans whose panes the server names the account of (ConversationMetadata.usage_key). */
const PANE_NAMES_ACCOUNT: Readonly<Partial<Record<UsageProviderId, true>>> = { claude: true };

export function composerUsage(
  providers: readonly ProviderUsage[],
  agent: string | null,
  order: readonly string[],
  hidden: readonly string[],
  provider?: string | null,
  sort: UsageSort = "manual",
  glance: UsageGlance = "session",
  now: number = Date.now(),
  usageKey?: string | null,
): ShownUsage | undefined {
  const providerId = planForPane(agent, provider);
  if (providerId === null) return undefined;
  const accounts = visibleUsageAccounts(providers, order, hidden, sort, glance, now).accounts.filter((usage) => usage.id === providerId);
  if (usageKey) {
    // the account the pane signs in as, also as a merged entry that took another source's key
    const own = providers.find((usage) => usage.key === usageKey);
    const named = accounts.find((usage) => usage.key === usageKey || usage.sourceKeys?.includes(usageKey) || (own?.same_account !== undefined && usage.same_account === own.same_account));
    if (named !== undefined) return named;
  }
  // with several signed in (a hidden one too) and none of them named, none is guessed
  return PANE_NAMES_ACCOUNT[providerId] && mergeDuplicateUsage(providers).filter((usage) => usage.id === providerId).length > 1 ? undefined : accounts[0];
}

export function statusWindows(usage: ProviderUsage): UsageWindow[] {
  return (usage.id === "devin" ? ["session", "day", "week"] as const : ["session", "week"] as const)
    .map((kind) => usage.windows.find((window) => window.kind === kind && window.scope === null))
    .filter((window): window is UsageWindow => window !== undefined);
}

export function tightestWindow(usage: ProviderUsage): UsageWindow | null {
  return usage.windows.reduce<UsageWindow | null>((tightest, window) => tightest === null || window.used_percent > tightest.used_percent ? window : tightest, null);
}

export function glanceWindow(usage: ProviderUsage, glance: UsageGlance): UsageWindow | null {
  return usage.windows.find((window) => window.kind === glance && window.scope === null) ?? tightestWindow(usage);
}

export function windowLabel(window: UsageWindow): string {
  const kind = t(WINDOW_LABEL[window.kind]);
  if (window.scope === null) return kind;
  const scope = window.scope === "Other models" ? t("Other models") : window.scope === "Cursor models" ? t("Cursor models") : window.scope;
  return `${kind} · ${scope}`;
}

export function usageName(usage: ProviderUsage): string {
  return usage.account ? `${PROVIDER_NAME[usage.id]} · ${usage.account}` : PROVIDER_NAME[usage.id];
}

/** An account read through the hub: its sign-in lives in the hub, not on this PC. */
export const isHubAccount = isHubUsageKey;

export function recordedBy(usage: ProviderUsage): string | null {
  return usage.recorded ? t("Recorded by {tool}", { tool: recorderName(usage.recorded.by) }) : null;
}

const LONGEST_STALE_AFTER_MS = Math.max(...Object.values(RECORDED_STALE_AFTER_MS));

function ageWhenHeard(held: HeldReport, checkedAt: string | null, limit: number): number {
  if (checkedAt === null) return 0;
  if (held.serverTime !== undefined) {
    const seen = Date.parse(held.serverTime) - Date.parse(checkedAt);
    return Number.isFinite(seen) ? Math.max(0, seen) : 0;
  }
  const guessed = held.heardAt.wall - Date.parse(checkedAt);
  return guessed >= 0 && guessed <= limit ? guessed : 0;
}

export function agedReport(held: HeldReport, since: number): UsageReport {
  const aged = (usage: ProviderUsage): ProviderUsage => {
    if (!usage.recorded || usage.recorded.stale) return usage;
    const limit = (RECORDED_STALE_AFTER_MS as Readonly<Record<string, number | undefined>>)[usage.recorded.by] ?? LONGEST_STALE_AFTER_MS;
    return ageWhenHeard(held, usage.checked_at, limit) + since > limit ? { ...usage, recorded: { ...usage.recorded, stale: true } } : usage;
  };
  const providers = held.report.providers.map(aged);
  return providers.some((usage, index) => usage !== held.report.providers[index]) ? { ...held.report, providers } : held.report;
}

export function recordedNote(usage: ShownUsage, now: number): readonly string[] | null {
  const readOn = usage.readOn === undefined ? [] : [t("Read on {pc}, {when}", { pc: usage.readOn.pc, when: lastSeen(new Date(usage.readOn.at).toISOString(), now) })];
  if (!usage.recorded) return readOn.length > 0 ? readOn : null;
  const recordedAt = usage.checkedAtOnDevice !== undefined ? new Date(usage.checkedAtOnDevice).toISOString() : usage.checked_at;
  const by = t("Recorded by {tool}, {when}", { tool: recorderName(usage.recorded.by), when: lastSeen(recordedAt, now) });
  return [...readOn, by, ...(usage.recorded.stale ? [t("It may have changed since.")] : [])];
}

/**
 * Whether the server's PC holds a sign-in of this account. Not so for one known only from another tool's record of
 * it: that is the tool's sign-in, and the agent itself is still to be signed in.
 */
export function isSignIn(usage: ProviderUsage): boolean {
  return usage.recorded?.signed_in !== false;
}

export const isCurrent = usageIsCurrent;

/**
 * An expired sign-in this PC's own CLI can renew in a terminal tab, in the account's own home:
 * Claude's and Codex's, whose CLIs sign in to the home they are given. The other CLIs may keep a
 * sign-in apart from the one read here (Cursor's app, Copilot's editor), and a hub's account signs
 * in in the hub.
 */
export function canSignInAgain(usage: ShownUsage): boolean {
  if (usage.problemFromHub || usage.originPc !== undefined) return false;
  return usage.problem === "expired" && (usage.id === "claude" || usage.id === "codex") && !isHubAccount(usage);
}

export function meterPercent(window: UsageWindow, count: UsageCount): number {
  return count === "left" ? Math.round((100 - window.used_percent) * 10) / 10 : window.used_percent;
}

export function meterText(window: UsageWindow, count: UsageCount): string {
  const value = formatPercent(meterPercent(window, count));
  return count === "left" ? t("{percent} left", { percent: value }) : value;
}

/**
 * A window whose reset time has passed: it has started over since it was read (a reading kept through a failed or
 * expired sign-in, another PC's), so the number read no longer describes it.
 */
export function startedOver(window: UsageWindow, now: number): boolean {
  return window.resets_at !== null && Date.parse(window.resets_at) <= now;
}

export type WindowSeverity = "over" | "high" | "warn" | "ok";

export function windowSeverity(window: UsageWindow, now: number): WindowSeverity {
  if (startedOver(window, now)) return "over";
  if (window.used_percent >= HIGH_PERCENT) return "high";
  if (window.used_percent >= WARN_PERCENT) return "warn";
  return "ok";
}

const ALWAYS_PRIMARY_SCOPE = /^fable(?:\b|\s|$)/i;

/**
 * Splits an account's windows into primary (plan-wide, Fable, or already high) vs foldable secondary
 * model-scoped limits. Accounts that only report scoped windows keep all of them primary.
 */
export function splitUsageWindows(
  windows: readonly UsageWindow[],
  now: number,
): { readonly primary: readonly UsageWindow[]; readonly secondary: readonly UsageWindow[] } {
  if (!windows.some((window) => window.scope === null)) return { primary: windows, secondary: [] };
  const primary: UsageWindow[] = [];
  const secondary: UsageWindow[] = [];
  for (const window of windows) {
    if (
      window.scope === null
      || ALWAYS_PRIMARY_SCOPE.test(window.scope.trim())
      || (!startedOver(window, now) && window.used_percent >= HIGH_PERCENT)
    ) {
      primary.push(window);
    } else {
      secondary.push(window);
    }
  }
  return { primary, secondary };
}

/** Label for a window whose reset time passed since it was read (keeps the translation key in the usage dictionary part). */
export function resetSinceReadText(): string {
  return t("Reset since last read");
}

/** the reset as a date and time on this device's clock and in its language */
export function formatResetAt(resetsAt: string | null): string | null {
  const at = resetsAt === null ? NaN : Date.parse(resetsAt);
  return Number.isFinite(at) ? new Intl.DateTimeFormat(currentLocale(), { dateStyle: "medium", timeStyle: "short" }).format(at) : null;
}

export function formatResetIn(resetsAt: string | null, now: number): string | null {
  if (resetsAt === null) return null;
  const minutes = Math.ceil((Date.parse(resetsAt) - now) / 60_000);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  if (minutes < 60) return t("{m}m", { m: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("{h}h {m}m", { h: hours, m: minutes % 60 });
  return t("{d}d {h}h", { d: Math.floor(hours / 24), h: hours % 24 });
}

export function creditsText(credits: UsageCredits): string {
  const locale = currentLocale();
  const money = (amount: number, currency: string): string => {
    try { return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount); } catch { return `${amount} ${currency}`; }
  };
  if (credits.kind === "balance") {
    if (credits.unlimited) return t("Unlimited");
    if (credits.balance === null) return t("Available");
    return credits.currency === undefined
      ? t("{n} credits", { n: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(credits.balance) })
      : money(credits.balance, credits.currency);
  }
  if (credits.limit !== null) return `${credits.used === null ? "—" : money(credits.used, credits.currency)} / ${money(credits.limit, credits.currency)}`;
  return credits.used === null ? t("Unlimited") : t("{amount} spent", { amount: money(credits.used, credits.currency) });
}

export function formatPercent(value: number): string {
  return value > 0 && value < 1 ? `${value.toFixed(1)}%` : `${Math.round(value)}%`;
}

export function orderProviders<T extends ProviderUsage>(providers: readonly T[], order: readonly string[] = []): T[] {
  const rank = new Map(order.map((key, index) => [key, index]));
  return [...providers].sort((a, b) => {
    const ranked = [rank.get(a.key), rank.get(b.key)];
    if (ranked[0] !== undefined && ranked[1] !== undefined) return ranked[0] - ranked[1];
    if (ranked[0] !== undefined || ranked[1] !== undefined) return ranked[0] !== undefined ? -1 : 1;
    return 0;
  });
}

export function moveInOrder(shown: readonly string[], saved: readonly string[], key: string, by: -1 | 1): string[] {
  const next = [...shown];
  const from = next.indexOf(key);
  const to = from + by;
  if (from < 0 || to < 0 || to >= next.length) return [...shown, ...saved.filter((known) => !shown.includes(known))];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return [...next, ...saved.filter((known) => !shown.includes(known))];
}

export type ShownUsage = MergedUsage;

/**
 * Collapses visible usage entries that share a host-verified `same_account` tag (for example, a
 * local CLI sign-in and a connected hub credential for the same Codex workspace or Claude email)
 * into one display entry while preserving order and picking the healthiest, freshest reading.
 * Settings → Agents intentionally keeps the unmerged list so each source can be managed on its own.
 */
export function mergeDuplicateUsage(providers: readonly ShownUsage[]): ShownUsage[] {
  const groups = new Map<string, ShownUsage[]>();
  const slots: Array<ShownUsage | { readonly groupKey: string }> = [];
  for (const usage of providers) {
    if (!usage.same_account) {
      slots.push(usage);
      continue;
    }
    const groupKey = `${usage.id}:${usage.same_account}`;
    const existing = groups.get(groupKey);
    if (existing) {
      existing.push(usage);
    } else {
      groups.set(groupKey, [usage]);
      slots.push({ groupKey });
    }
  }
  return slots.map((slot): ShownUsage => {
    if (!("groupKey" in slot)) return slot;
    const entries = groups.get(slot.groupKey)!;
    if (entries.length === 1) return entries[0]!;
    const localEntries = entries.filter((entry) => !isHubAccount(entry));
    const hubEntries = entries.filter((entry) => isHubAccount(entry));
    const hasBoth = localEntries.length > 0 && hubEntries.length > 0;
    let winner = entries[0]!;
    for (let i = 1; i < entries.length; i++) {
      const candidate = entries[i]!;
      if (isBetterUsageReading(candidate, winner)) winner = candidate;
    }
    const stableKey = localEntries[0]?.key ?? entries[0]!.key;
    const localExpired = localEntries.some((entry) => entry.problem === "expired");
    const localExpiredFallback = hasBoth && localExpired && isHubAccount(winner) && winner.problem === null && usageHasNumbers(winner);
    const problemFromHub = hasBoth && isHubAccount(winner) && winner.problem !== null && !localExpired;
    const plan = winner.plan ?? entries.find((entry) => entry.plan !== null)?.plan ?? null;
    const account = winner.account ?? entries.find((entry) => entry.account !== null)?.account ?? null;
    const resets = winner.resets ?? entries.find((entry) => entry.resets !== undefined)?.resets;
    const credits = winner.credits ?? entries.find((entry) => entry.credits !== undefined)?.credits;
    return {
      ...winner,
      key: stableKey,
      plan,
      account,
      ...(resets !== undefined ? { resets } : {}),
      ...(credits !== undefined ? { credits } : {}),
      ...(hasBoth ? { mergedSources: "local+hub" as const } : {}),
      ...(localExpiredFallback ? { localExpiredFallback: true as const } : {}),
      ...(problemFromHub ? { problemFromHub: true as const } : {}),
    };
  });
}

export interface UsageProviderGroup {
  readonly id: UsageProviderId;
  readonly accounts: readonly ShownUsage[];
}

function effectiveUsedPercent(window: UsageWindow, now: number): number {
  return startedOver(window, now) ? 0 : window.used_percent;
}

function usageSortMetric(usage: ShownUsage, glance: UsageGlance, now: number): { readonly primary: number; readonly secondary: number } | null {
  if (!isCurrent(usage)) return null;
  const selected = usage.windows.find((window) => window.kind === glance && window.scope === null);
  if (selected === undefined && usage.windows.length === 0) return null;
  const primary = selected === undefined
    ? Math.max(...usage.windows.map((window) => effectiveUsedPercent(window, now)))
    : effectiveUsedPercent(selected, now);
  const secondary = usage.windows.reduce((max, window) => Math.max(max, effectiveUsedPercent(window, now)), primary);
  return { primary, secondary };
}

/**
 * Groups accounts by provider (preserving provider order by first appearance) and sorts each
 * provider's accounts according to `sort`. Under `remaining` or `used`, accounts with current
 * limits sort ahead of unreadable or expired accounts, using the chosen `glance` window first
 * and the tightest window as tie-breaker.
 */
export function groupUsageByProvider(
  providers: readonly ShownUsage[],
  sort: UsageSort,
  glance: UsageGlance,
  now: number,
): UsageProviderGroup[] {
  const groups = new Map<UsageProviderId, ShownUsage[]>();
  for (const usage of providers) {
    const existing = groups.get(usage.id);
    if (existing) existing.push(usage);
    else groups.set(usage.id, [usage]);
  }
  return [...groups.entries()].map(([id, list]): UsageProviderGroup => {
    if (sort === "manual" || list.length < 2) return { id, accounts: list };
    const decorated = list.map((usage, index) => ({ usage, index, metric: usageSortMetric(usage, glance, now) }));
    decorated.sort((a, b) => {
      if (a.metric !== null && b.metric === null) return -1;
      if (a.metric === null && b.metric !== null) return 1;
      if (a.metric !== null && b.metric !== null) {
        const primaryDiff = sort === "remaining" ? a.metric.primary - b.metric.primary : b.metric.primary - a.metric.primary;
        if (primaryDiff !== 0) return primaryDiff;
        const secondaryDiff = sort === "remaining" ? a.metric.secondary - b.metric.secondary : b.metric.secondary - a.metric.secondary;
        if (secondaryDiff !== 0) return secondaryDiff;
      }
      return a.index - b.index;
    });
    return { id, accounts: decorated.map((entry) => entry.usage) };
  });
}

/** Shared display pipeline for the usage popover, chip strip, and Settings → Usage. */
export function visibleUsageAccounts(
  providers: readonly ShownUsage[],
  order: readonly string[],
  hidden: readonly string[],
  sort: UsageSort,
  glance: UsageGlance,
  now: number,
): { readonly groups: readonly UsageProviderGroup[]; readonly accounts: readonly ShownUsage[] } {
  const ordered = orderProviders(providers, order).filter((usage) => usage.remoteOnly === true || !hidden.includes(usage.key));
  const merged = mergeDuplicateUsage(ordered);
  const groups = groupUsageByProvider(merged, sort, glance, now);
  return { groups, accounts: groups.flatMap((group) => group.accounts) };
}

export function useUsagePc(): UsagePc | null {
  return useSyncExternalStore(subscribeUsagePc, getUsagePc);
}

export function useUsageMachines(): readonly UsageMachine[] {
  return useSyncExternalStore(subscribeUsageMachines, getUsageMachines);
}

export function usageSourceNote(status: UsageSourceStatus): string | null {
  if (status.kind === "local") return null;
  if (status.kind === "all") {
    if (status.skipped.length === 0) return null;
    return t("Offline or unavailable: {pcs}", { pcs: status.skipped.map((entry) => entry.name).join(", ") });
  }
  if (status.kind === "remote") return t("Reading from {pc}", { pc: status.name });
  switch (status.reason) {
    case "offline": return t("{pc} is offline. Showing this PC.", { pc: status.name });
    case "disabled": return t("Plan limits are off on {pc}. Showing this PC.", { pc: status.name });
    case "unsupported": return t("Update Ovis on {pc} to read its usage. Showing this PC.", { pc: status.name });
    case "unreachable": return t("Could not read usage from {pc}. Showing this PC.", { pc: status.name });
  }
}

// ---- Local-mode browser storage cache (used only when viewing This PC directly) ----

type KeptUsage = Pick<ProviderUsage, "id" | "plan" | "windows" | "resets" | "credits" | "recorded">;
interface KeptReading { readonly pc: string; readonly name: string; readonly at: number; readonly usage: KeptUsage }

const READINGS_KEY = "ovis.usage.readings";
const KEPT_READINGS = 50;
const KEPT_FOR_MS = 7 * 24 * 60 * 60_000;

function readStored<T>(key: string): Record<string, T> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, T> : {};
  } catch { return {}; }
}

function writeStored(key: string, value: Record<string, unknown>): void {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* a page without storage shows each PC's own numbers */ }
}

const sharedKey = isSharedUsageKey;

function readAtOnDevice(held: HeldReport, checkedAt: string): number {
  return readAtOnDeviceMs(checkedAt, held.serverTime, held.heardAt.wall) ?? Date.parse(checkedAt);
}

function normalizeStoredWindows(held: HeldReport, windows: readonly UsageWindow[]): UsageWindow[] {
  return windows.map((window) => {
    if (window.checked_at === undefined) return window;
    const at = readAtOnDevice(held, window.checked_at);
    return Number.isFinite(at) ? { ...window, checked_at: new Date(at).toISOString() } : window;
  });
}

/** Keeps this PC's own native readings of shared accounts that are newer than the ones the device holds. */
export function rememberReadings(held: HeldReport, pc: UsagePc, now = Date.now()): void {
  const kept = readStored<KeptReading>(READINGS_KEY);
  for (const usage of held.report.providers) {
    // Never store peer-borrowed server readings (`read_on`) or peer-derived individual windows in browser storage,
    // so revoking or disabling a peer on the server cannot be undone by a cached copy in localStorage.
    if (!sharedKey(usage) || usage.checked_at === null || usage.read_on !== undefined) continue;
    const nativeWindows = usage.windows.filter((window) => window.read_on === undefined);
    if (!usageHasNumbers({ ...usage, windows: nativeWindows })) continue;
    const at = readAtOnDevice(held, usage.checked_at);
    if (!Number.isFinite(at)) continue;
    const normalizedWindows = normalizeStoredWindows(held, nativeWindows);
    const before = kept[usage.key];
    // Never overwrite a newer reading with an older one, even from the same PC (e.g. after a restart or fallback).
    if (before === undefined || before.at <= at) {
      const mergedWindows = before !== undefined
        ? mergeUsageWindows(normalizedWindows, at, before.usage.windows, before.at, now, (ms) => new Date(ms).toISOString()).windows
        : normalizedWindows;
      kept[usage.key] = {
        pc: pc.id,
        name: pc.name,
        at,
        usage: {
          id: usage.id, plan: usage.plan, windows: mergedWindows,
          ...(usage.resets ? { resets: usage.resets } : {}),
          ...(usage.credits ? { credits: usage.credits } : {}),
          ...(usage.recorded ? { recorded: usage.recorded } : {}),
        },
      };
    } else if (before.at > at) {
      const merged = mergeUsageWindows(before.usage.windows, before.at, normalizedWindows, at, now, (ms) => new Date(ms).toISOString());
      if (merged.changed) {
        kept[usage.key] = { ...before, usage: { ...before.usage, windows: merged.windows } };
      }
    }
  }
  const recent = Object.entries(kept).filter(([, reading]) => now - reading.at <= KEPT_FOR_MS).sort(([, a], [, b]) => b.at - a.at).slice(0, KEPT_READINGS);
  writeStored(READINGS_KEY, Object.fromEntries(recent));
}

registerLocalPersistHook((held, pc) => rememberReadings(held, pc));

function borrowedRecord(own: ProviderUsage, other: KeptUsage): { recorded: UsageRecorded } | null {
  const signedIn = own.recorded?.signed_in ?? true;
  if (other.recorded) return { recorded: { ...other.recorded, signed_in: signedIn } };
  return own.recorded?.signed_in === false ? { recorded: { ...own.recorded, stale: false } } : null;
}

/**
 * The report with each shared account's numbers swapped for a newer reading another PC made of the same account, so
 * every PC's page shows the account's latest numbers (from peer-PC server sync via `read_on`, or from this device's
 * browser storage when `pc` is known). This PC's own problem with its sign-in stays its own.
 */
export function sharedReport(report: UsageReport, held: HeldReport, pc: UsagePc | null): UsageReport {
  const kept = pc === null ? {} : readStored<KeptReading>(READINGS_KEY);
  const toPcClockIso = (deviceAt: number): string => {
    const pcMs = held.serverTime === undefined ? deviceAt : Date.parse(held.serverTime) - (held.heardAt.wall - deviceAt);
    return new Date(pcMs).toISOString();
  };
  const providers = report.providers.map((usage): ShownUsage => {
    const ownAt = usage.checked_at === null ? null : readAtOnDevice(held, usage.checked_at);
    const stored = pc !== null && sharedKey(usage) ? kept[usage.key] : undefined;
    const eligibleStored = stored !== undefined && stored.usage.id === usage.id && usageHasNumbers(stored.usage) ? stored : undefined;
    const samePc = eligibleStored !== undefined && eligibleStored.pc === pc!.id;
    if (eligibleStored !== undefined && (ownAt === null || ownAt < eligibleStored.at)) {
      const mergedWindows = ownAt !== null && Number.isFinite(ownAt) && usage.windows.length > 0
        ? mergeUsageWindows(
          eligibleStored.usage.windows,
          eligibleStored.at,
          usage.windows,
          ownAt,
          held.heardAt.wall,
          toPcClockIso,
          undefined,
          (iso) => readAtOnDevice(held, iso),
        ).windows
        : eligibleStored.usage.windows.map(({ checked_at, ...w }) =>
          checked_at !== undefined && Date.parse(checked_at) < eligibleStored.at
            ? { ...w, checked_at: toPcClockIso(Date.parse(checked_at)) }
            : w,
        );
      const { resets: _resets, credits: _credits, recorded: _recorded, read_on: _readOn, ...own } = usage;
      return {
        ...own, plan: eligibleStored.usage.plan ?? usage.plan, windows: mergedWindows, checked_at: toPcClockIso(eligibleStored.at),
        ...(eligibleStored.usage.resets ? { resets: eligibleStored.usage.resets } : {}), ...(eligibleStored.usage.credits ? { credits: eligibleStored.usage.credits } : {}),
        ...(borrowedRecord(usage, eligibleStored.usage) ?? {}),
        ...(samePc ? {} : { readOn: { pc: eligibleStored.name, at: eligibleStored.at } }),
        checkedAtOnDevice: eligibleStored.at,
      };
    }
    let nextWindows = usage.windows;
    if (eligibleStored !== undefined && ownAt !== null && Number.isFinite(ownAt) && usage.windows.length > 0) {
      const merged = mergeUsageWindows(
        usage.windows,
        ownAt,
        eligibleStored.usage.windows,
        eligibleStored.at,
        held.heardAt.wall,
        toPcClockIso,
        (iso) => readAtOnDevice(held, iso),
      );
      if (merged.changed) nextWindows = merged.windows;
    }
    const serverReadOn = usage.read_on !== undefined && ownAt !== null && Number.isFinite(ownAt) ? { pc: usage.read_on, at: ownAt } : undefined;
    const deviceAt = ownAt !== null && Number.isFinite(ownAt) && held.serverTime !== undefined ? ownAt : undefined;
    if (nextWindows === usage.windows && serverReadOn === undefined && deviceAt === undefined) return usage;
    return {
      ...usage,
      ...(nextWindows !== usage.windows ? { windows: nextWindows } : {}),
      ...(serverReadOn !== undefined ? { readOn: serverReadOn } : {}),
      ...(deviceAt !== undefined ? { checkedAtOnDevice: deviceAt } : {}),
    };
  });
  return providers.some((usage, index) => usage !== report.providers[index]) ? { ...report, providers } : report;
}

const sameShownReport = (a: UsageReport, b: UsageReport): boolean => {
  if (a === b) return true;
  if (a.providers.length !== b.providers.length || JSON.stringify(a.removed) !== JSON.stringify(b.removed) || JSON.stringify(a.missing_commands) !== JSON.stringify(b.missing_commands)) return false;
  return a.providers.every((left, index) => {
    const right = b.providers[index] as ShownUsage;
    const prev = left as ShownUsage;
    if (prev.readOn?.pc !== right.readOn?.pc) return false;
    if ((prev.readOn === undefined) !== (right.readOn === undefined)) return false;
    if (prev.readOn && right.readOn && Math.abs(prev.readOn.at - right.readOn.at) >= 1_000) return false;
    if ((prev.checkedAtOnDevice === undefined) !== (right.checkedAtOnDevice === undefined)) return false;
    if (prev.checkedAtOnDevice !== undefined && right.checkedAtOnDevice !== undefined && Math.abs(prev.checkedAtOnDevice - right.checkedAtOnDevice) >= 1_000) return false;
    const { readOn: _lr, checkedAtOnDevice: _lc, ...l } = prev;
    const { readOn: _rr, checkedAtOnDevice: _rc, ...r } = right;
    return JSON.stringify(l) === JSON.stringify(r);
  });
};

const LOCAL_STATUS: UsageSourceStatus = { kind: "local" };

export function useUsage(enabled: boolean, source = "") {
  const pc = useUsagePc();
  const machines = useUsageMachines();
  const resolved = useMemo(() => resolveUsageSource(source, pc, machines), [source, pc, machines]);
  const slotKey = resolved.slotKey;

  const subscribe = useCallback(
    (listener: () => void) => (enabled ? subscribeUsageSlot(slotKey, listener) : () => {}),
    [enabled, slotKey],
  );
  const getSnapshot = useCallback(
    () => (enabled ? getUsageSlotSnapshot(slotKey) : getDisabledUsageSnapshot()),
    [enabled, slotKey],
  );
  const snap = useSyncExternalStore(subscribe, getSnapshot);
  const lastReport = useRef<UsageReport | null>(null);

  const report = useMemo(() => {
    if (!enabled || snap.held === null) { lastReport.current = null; return null; }
    // All-PCs reports are already clock-normalized & merged across PCs; remote reports normalize server read_on without localStorage.
    const normalized = snap.status.kind === "all"
      ? snap.held.report
      : sharedReport(snap.held.report, snap.held, snap.status.kind === "remote" ? null : pc);
    const next = agedReport({ ...snap.held, report: normalized }, snap.silence.since);
    if (lastReport.current !== null && sameShownReport(lastReport.current, next)) return lastReport.current;
    lastReport.current = next;
    return next;
  }, [enabled, snap.held, snap.status.kind, snap.silence.since, snap.storageVersion, pc]);

  const refresh = useCallback(() => { if (enabled) refreshUsageStore(slotKey); }, [enabled, slotKey]);
  return { report, loading: enabled ? snap.loading : false, refresh, sourceStatus: enabled ? snap.status : LOCAL_STATUS };
}

const STATUSLINE_CHANGED = "herdr-statusline-changed";

export function useStatuslineSwitch(watch: boolean) {
  const [state, setState] = useState<StatuslineState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!watch) return;
    let live = true;
    const read = () => void fetchStatusline().then((next) => { if (live) setState(next); }, () => {});
    read();
    window.addEventListener(STATUSLINE_CHANGED, read);
    return () => { live = false; window.removeEventListener(STATUSLINE_CHANGED, read); };
  }, [watch]);
  const set = useCallback(async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setState(await setStatusline(enabled));
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.detail : t("Could not change Claude's status line"));
    } finally {
      setBusy(false);
      window.dispatchEvent(new Event(STATUSLINE_CHANGED));
      window.dispatchEvent(new Event("herdr-usage-changed"));
    }
  }, []);
  return { state, busy, error, set };
}
