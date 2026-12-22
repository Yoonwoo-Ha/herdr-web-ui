import type { ProviderUsage, UsageReport, UsageWindow } from "./usage.ts";
import { isSharedUsageKey } from "./usage.ts";

/** Reserved `usageSource` value that merges this PC with every connected eligible PC. */
export const ALL_USAGE_MACHINES = "*";

/**
 * Display-enriched account usage produced by merging across local, hub, peer, or multi-PC sources.
 */
export type MergedUsage = ProviderUsage & {
  readonly readOn?: { readonly pc: string; readonly at: number };
  readonly checkedAtOnDevice?: number;
  /** Set when both a local sign-in and a hub row for the same account were merged into one display entry. */
  readonly mergedSources?: "local+hub";
  /** True when this PC's own sign-in expired while the merged hub row still supplied current limits. */
  readonly localExpiredFallback?: true;
  /** True when a merged row carries a hub credential's problem while its stable key is the local sign-in's. */
  readonly problemFromHub?: true;
  /** Remote PC name when this entry came from a connected PC in `All PCs` unified mode. */
  readonly originPc?: string;
  /** True when the account exists only on remote PC(s) and has no local PC membership. */
  readonly remoteOnly?: true;
  /** The keys of the rows this entry stands for, set where one of them is not its own `key`. */
  readonly sourceKeys?: readonly string[];
};

export interface UsageSourceSnapshot {
  /** `""` for the local PC; otherwise the remote machine's roster ID. */
  readonly machineId: string;
  readonly machineName: string;
  readonly isLocal: boolean;
  readonly report: UsageReport;
  readonly serverTime?: string | undefined;
  readonly heardAtMs: number;
}

export function isHubUsageKey(usage: Pick<ProviderUsage, "id" | "key">): boolean {
  return usage.key.startsWith(`${usage.id}:cliproxy:`);
}

export function usageHasNumbers(usage: Pick<ProviderUsage, "windows" | "resets" | "credits">): boolean {
  return usage.windows.length > 0 || usage.resets !== undefined || usage.credits !== undefined;
}

export function usageIsCurrent(usage: Pick<MergedUsage, "recorded" | "problem" | "readOn">): boolean {
  return usage.recorded ? !usage.recorded.stale : usage.problem === null || usage.readOn !== undefined;
}

/** Translates a server ISO timestamp onto the caller's device clock without cross-PC clock skew. */
export function readAtOnDeviceMs(
  checkedAt: string | null,
  serverTime: string | undefined,
  heardAtMs: number,
): number | null {
  if (checkedAt === null) return null;
  const read = Date.parse(checkedAt);
  if (!Number.isFinite(read)) return null;
  if (serverTime === undefined) return read;
  const serverMs = Date.parse(serverTime);
  if (!Number.isFinite(serverMs)) return read;
  const age = serverMs - read;
  return Number.isFinite(age) ? heardAtMs - Math.max(0, age) : read;
}

function windowObservedAt(
  window: UsageWindow,
  parentDeviceAt: number,
  translate?: (iso: string) => number,
): number {
  if (window.checked_at === undefined) return parentDeviceAt;
  const parsed = translate ? translate(window.checked_at) : Date.parse(window.checked_at);
  return Number.isFinite(parsed)
    ? (Number.isFinite(parentDeviceAt) ? Math.min(parsed, parentDeviceAt) : parsed)
    : parentDeviceAt;
}

/**
 * Merges individual usage windows by `(kind, scope)` keeping the fresher observation for each slot
 * and preserving non-expired windows missing from the primary reading.
 */
export function mergeUsageWindows(
  primary: readonly UsageWindow[],
  primaryAt: number,
  secondary: readonly UsageWindow[],
  secondaryAt: number,
  now: number,
  formatAt: (deviceAt: number) => string,
  primaryTranslate?: (iso: string) => number,
  secondaryTranslate?: (iso: string) => number,
): { readonly windows: readonly UsageWindow[]; readonly changed: boolean } {
  const winKey = (window: UsageWindow) => `${window.kind}|${window.scope ?? ""}`;
  const bestByKey = new Map<string, { readonly window: UsageWindow; readonly at: number; readonly fromSecondary: boolean }>();
  const order: string[] = [];
  for (const window of primary) {
    const key = winKey(window);
    bestByKey.set(key, { window, at: windowObservedAt(window, primaryAt, primaryTranslate), fromSecondary: false });
    order.push(key);
  }
  for (const window of secondary) {
    const key = winKey(window);
    const at = windowObservedAt(window, secondaryAt, secondaryTranslate);
    const current = bestByKey.get(key);
    if (current === undefined) {
      if (window.resets_at !== null && Date.parse(window.resets_at) <= now) continue;
      bestByKey.set(key, { window, at, fromSecondary: true });
      order.push(key);
    } else if (at > current.at) {
      bestByKey.set(key, { window, at, fromSecondary: true });
    }
  }
  let changed = false;
  const windows = order.map((key): UsageWindow => {
    const entry = bestByKey.get(key)!;
    if (entry.fromSecondary) changed = true;
    const { checked_at: _old, ...plain } = entry.window;
    return Number.isFinite(primaryAt) && Number.isFinite(entry.at) && entry.at < primaryAt
      ? { ...plain, checked_at: formatAt(entry.at) }
      : plain;
  });
  return { windows, changed };
}

export function usageHealthTier(usage: MergedUsage): number {
  const numbers = usageHasNumbers(usage);
  if (usage.problem === null && numbers) return 4;
  if (usageIsCurrent(usage) && numbers) return 3;
  if (usage.problem === null) return 2;
  return numbers ? 1 : 0;
}

export function usageCheckedAtMs(usage: MergedUsage): number {
  if (usage.checkedAtOnDevice !== undefined && Number.isFinite(usage.checkedAtOnDevice)) return usage.checkedAtOnDevice;
  if (usage.checked_at === null) return -Infinity;
  const parsed = Date.parse(usage.checked_at);
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

export function isBetterUsageReading(
  candidate: MergedUsage,
  current: MergedUsage,
  candidateIsLocalPc = true,
  currentIsLocalPc = true,
): boolean {
  const tierDiff = usageHealthTier(candidate) - usageHealthTier(current);
  if (tierDiff !== 0) return tierDiff > 0;
  const candidateAt = usageCheckedAtMs(candidate);
  const currentAt = usageCheckedAtMs(current);
  if (candidateAt !== currentAt) return candidateAt > currentAt;
  const candidateHub = isHubUsageKey(candidate);
  const currentHub = isHubUsageKey(current);
  if (candidateHub !== currentHub) return !candidateHub;
  if (candidateIsLocalPc !== currentIsLocalPc) return candidateIsLocalPc;
  return false;
}

/**
 * Identity tokens that prove two rows from different sources/PCs meter the same subscription pool.
 * Codex intentionally excludes bare email matching because one email can belong to multiple
 * distinct ChatGPT workspaces (`same_account` and `codex:<user>__<workspace>` carry workspace identity).
 */
function crossPcIdentityTokens(usage: ProviderUsage): string[] {
  const tokens: string[] = [];
  if (usage.same_account) tokens.push(`same:${usage.id}:${usage.same_account}`);
  if (isSharedUsageKey(usage)) tokens.push(`key:${usage.key}`);
  if (usage.id !== "codex" && usage.account) {
    const normalized = usage.account.trim().toLowerCase();
    if (normalized.includes("@")) tokens.push(`email:${usage.id}:${normalized}`);
  }
  return tokens;
}

interface TaggedRow {
  readonly usage: MergedUsage;
  readonly isLocalPc: boolean;
  readonly machineId: string;
  readonly machineName: string;
  readonly deviceAt: number | null;
}

/**
 * Combines usage reports from this PC and any connected remote PCs into one deduplicated,
 * clock-skew-normalized `UsageReport`. Matching accounts (by host `same_account`, shared key,
 * or non-Codex email) collapse to the healthiest, freshest reading while preserving distinct
 * accounts that live on only one PC.
 */
export function mergeUsageReports(
  snapshots: readonly UsageSourceSnapshot[],
  now: number,
  options: { readonly localHidden?: ReadonlySet<string> | undefined } = {},
): UsageReport {
  const rows: TaggedRow[] = [];
  for (const snapshot of snapshots) {
    for (const raw of snapshot.report.providers) {
      if (snapshot.isLocal && options.localHidden?.has(raw.key)) continue;
      const deviceAt = readAtOnDeviceMs(raw.checked_at, snapshot.serverTime, snapshot.heardAtMs);
      const serverReadOn = raw.read_on !== undefined && deviceAt !== null ? { pc: raw.read_on, at: deviceAt } : undefined;
      const normalizedWindows = raw.windows.map((window) => {
        if (window.checked_at === undefined) return window;
        const winAt = readAtOnDeviceMs(window.checked_at, snapshot.serverTime, snapshot.heardAtMs);
        return winAt !== null ? { ...window, checked_at: new Date(winAt).toISOString() } : window;
      });
      const usage: MergedUsage = {
        ...raw,
        windows: normalizedWindows,
        ...(deviceAt !== null ? { checked_at: new Date(deviceAt).toISOString(), checkedAtOnDevice: deviceAt } : {}),
        ...(serverReadOn !== undefined ? { readOn: serverReadOn } : {}),
      };
      rows.push({
        usage,
        isLocalPc: snapshot.isLocal,
        machineId: snapshot.machineId,
        machineName: snapshot.machineName,
        deviceAt,
      });
    }
  }

  if (rows.length === 0) {
    return { server_time: new Date(now).toISOString(), providers: [] };
  }

  // Union-Find over identity tokens so transitive matches (e.g. local UUID + email <-> remote Hub email) collapse cleanly.
  const parent = rows.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let node = index;
    while (parent[node] !== root) {
      const next = parent[node]!;
      parent[node] = root;
      node = next;
    }
    return root;
  };
  const unite = (a: number, b: number): void => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return;
    if (rootA < rootB) parent[rootB] = rootA;
    else parent[rootA] = rootB;
  };

  const tokenOwner = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    for (const token of crossPcIdentityTokens(rows[i]!.usage)) {
      const first = tokenOwner.get(token);
      if (first === undefined) tokenOwner.set(token, i);
      else unite(first, i);
    }
  }

  const groups = new Map<number, TaggedRow[]>();
  const groupOrder: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const root = find(i);
    const existing = groups.get(root);
    if (existing) existing.push(rows[i]!);
    else {
      groups.set(root, [rows[i]!]);
      groupOrder.push(root);
    }
  }

  const usedKeys = new Set<string>();
  const allocateKey = (preferred: string, machineId: string): string => {
    if (!usedKeys.has(preferred)) { usedKeys.add(preferred); return preferred; }
    const scoped = `${machineId || "local"}:${preferred}`;
    if (!usedKeys.has(scoped)) { usedKeys.add(scoped); return scoped; }
    let suffix = 2;
    while (usedKeys.has(`${scoped}#${suffix}`)) suffix++;
    const unique = `${scoped}#${suffix}`;
    usedKeys.add(unique);
    return unique;
  };

  const providers: MergedUsage[] = groupOrder.map((root) => {
    const group = groups.get(root)!;
    let winner = group[0]!;
    for (let i = 1; i < group.length; i++) {
      const candidate = group[i]!;
      if (isBetterUsageReading(candidate.usage, winner.usage, candidate.isLocalPc, winner.isLocalPc)) {
        winner = candidate;
      }
    }

    // Merge any strictly fresher individual windows across all sibling readings of the same account,
    // retaining each window's effective timestamp across every comparison before serializing checked_at.
    const winnerAt = winner.deviceAt ?? -Infinity;
    const winKey = (window: UsageWindow) => `${window.kind}|${window.scope ?? ""}`;
    const bestWindows = new Map<string, { readonly window: UsageWindow; readonly at: number }>();
    const windowOrder: string[] = [];
    for (const window of winner.usage.windows) {
      const key = winKey(window);
      bestWindows.set(key, { window, at: windowObservedAt(window, winnerAt) });
      windowOrder.push(key);
    }
    for (const sibling of group) {
      if (sibling === winner || sibling.usage.windows.length === 0) continue;
      const siblingAt = sibling.deviceAt ?? -Infinity;
      if (!Number.isFinite(siblingAt) && !Number.isFinite(winnerAt)) continue;
      for (const window of sibling.usage.windows) {
        const key = winKey(window);
        const at = windowObservedAt(window, siblingAt);
        const current = bestWindows.get(key);
        if (current === undefined) {
          if (window.resets_at !== null && Date.parse(window.resets_at) <= now) continue;
          bestWindows.set(key, { window, at });
          windowOrder.push(key);
        } else if (at > current.at) {
          bestWindows.set(key, { window, at });
        }
      }
    }
    const windows = windowOrder.map((key): UsageWindow => {
      const entry = bestWindows.get(key)!;
      const { checked_at: _old, ...plain } = entry.window;
      return Number.isFinite(winnerAt) && Number.isFinite(entry.at) && entry.at < winnerAt
        ? { ...plain, checked_at: new Date(entry.at).toISOString() }
        : plain;
    });

    const localPcRows = group.filter((entry) => entry.isLocalPc);
    const localCliRows = localPcRows.filter((entry) => !isHubUsageKey(entry.usage));
    const localHubRows = localPcRows.filter((entry) => isHubUsageKey(entry.usage));
    const hasLocalAndHub = localCliRows.length > 0 && localHubRows.length > 0;
    const localExpired = localCliRows.some((entry) => entry.usage.problem === "expired");
    const localExpiredFallback = hasLocalAndHub && localExpired && isHubUsageKey(winner.usage) && winner.usage.problem === null && usageHasNumbers(winner.usage);
    const problemFromHub = hasLocalAndHub && isHubUsageKey(winner.usage) && winner.usage.problem !== null && !localExpired;

    const preferredKey = localCliRows[0]?.usage.key
      ?? localPcRows[0]?.usage.key
      ?? group.find((entry) => isSharedUsageKey(entry.usage))?.usage.key
      ?? winner.usage.key;
    const stableKey = allocateKey(preferredKey, winner.machineId);

    const plan = winner.usage.plan ?? group.find((entry) => entry.usage.plan !== null)?.usage.plan ?? null;
    const account = winner.usage.account ?? group.find((entry) => entry.usage.account !== null)?.usage.account ?? null;
    const resets = winner.usage.resets ?? group.find((entry) => entry.usage.resets !== undefined)?.usage.resets;
    const credits = winner.usage.credits ?? group.find((entry) => entry.usage.credits !== undefined)?.usage.credits;
    // the keys this entry stands for, so a pane naming its account by one of them still finds it
    const sourceKeys = [...new Set(group.map((entry) => entry.usage.key))];
    const originPc = !winner.isLocalPc ? winner.machineName : undefined;
    const remoteOnly = localPcRows.length === 0 ? true as const : undefined;

    return {
      ...winner.usage,
      key: stableKey,
      ...(sourceKeys.some((key) => key !== stableKey) ? { sourceKeys } : {}),
      plan,
      account,
      windows,
      ...(resets !== undefined ? { resets } : {}),
      ...(credits !== undefined ? { credits } : {}),
      ...(hasLocalAndHub ? { mergedSources: "local+hub" as const } : {}),
      ...(localExpiredFallback ? { localExpiredFallback: true as const } : {}),
      ...(problemFromHub ? { problemFromHub: true as const } : {}),
      ...(originPc !== undefined ? { originPc } : {}),
      ...(remoteOnly !== undefined ? { remoteOnly } : {}),
    };
  });

  return {
    server_time: new Date(now).toISOString(),
    providers,
  };
}
