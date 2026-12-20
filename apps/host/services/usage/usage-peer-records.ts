import { createHash } from "node:crypto";
import type { PeerUsageMatch, PeerUsageObservation, PeerUsageOffer, PeerUsageSyncRequest, PeerUsageSyncResponse, PeerUsageWindow, ProviderUsage, UsageCredits, UsageProviderId, UsageRecorded, UsageRecorder, UsageReport, UsageResets, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { RECORDED_STALE_AFTER_MS, USAGE_PROVIDER_IDS } from "../../../../packages/protocol/usage.ts";
import { isJsonObject } from "../../platform/http.ts";

export const PEER_POLL_MS = 60_000;
// Tolerate a missed poll, not indefinite redistribution after the origin goes silent.
export const RELAY_CONFIRMATION_MS = 2 * PEER_POLL_MS;
export const PEER_WARMING_RETRY_MS = 15_000;
export const PEER_TIMEOUT_RETRY_MS = 30_000;
export const PEER_FAIL_BACKOFF_MS = 5 * 60_000;
export const PEER_SERVER_WAIT_MS = 2_000;
export const PEER_TIMEOUT_MS = 3_000;
export const PEER_SYNC_MAX_BYTES = 64 * 1024;
export const MAX_PEER_ACCOUNTS = 32;
export const MAX_RECEIVED_KEYS = 50;
export const MAX_RECEIVED_SOURCES_PER_KEY = 8;
export const MAX_SENDER_BOOTS = 256;
export const MAX_SEEN_OBS = 500;
export const MAX_PEER_AGE_MS = 7 * 24 * 60 * 60_000;
const MAX_WINDOWS = 16;
export const MAX_LABEL_LEN = 64;
const MAX_CURRENCY_LEN = 16;
const KEY_HASH_RE = /^[0-9a-f]{64}$/;
const OBS_ID_RE = /^[A-Za-z0-9_:-]{8,64}$/;
export const BOOT_ID_RE = /^[A-Za-z0-9_:-]{8,64}$/;

const PROVIDER_SET = new Set<string>(USAGE_PROVIDER_IDS);
const WINDOW_KINDS = new Set<UsageWindow["kind"]>(["session", "day", "week", "month"]);
const RECORDERS = new Set<string>(Object.keys(RECORDED_STALE_AFTER_MS));

/** Domain-separated opaque hash of a shareable `<provider>:<accountId>` key for peer intersection. */
export function usageAccountHash(key: string): string {
  return createHash("sha256").update(`ovis-usage-peer/1:${key}`).digest("hex");
}

export function localObsId(bootId: string, keyHash: string, own: ProviderUsage): string {
  const payload = JSON.stringify({
    checked_at: own.checked_at,
    plan: own.plan,
    windows: own.windows,
    resets: own.resets ?? null,
    credits: own.credits ?? null,
    recorded: own.recorded ? { by: own.recorded.by, stale: own.recorded.stale } : null,
  });
  return createHash("sha256").update(`obs:${bootId}:${keyHash}:${payload}`).digest("hex").slice(0, 24);
}

export interface UsagePeer {
  readonly id: string;
  readonly name: string;
  readonly endpoint: { readonly url: string; readonly token: string };
}

export interface PeerUsageSyncOptions {
  readonly peers: () => readonly UsagePeer[];
  /** All configured remote machine IDs so removed peers are evicted from memory immediately. */
  readonly knownPeerIds?: () => ReadonlySet<string>;
  readonly localName: () => string;
  /** Persistent opaque client ID sent with bridge requests so a one-way receiver retires only this client's old boot. */
  readonly clientId?: () => string | null;
  readonly bootId?: string;
  readonly now?: () => number;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
  readonly serverWaitMs?: number;
}

export interface PeerMergeOptions {
  readonly refresh?: boolean;
  /** Live opt-in check re-evaluated before every outbound phase (Phase 1 and Phase 2) and before merge. */
  readonly isEnabled?: (() => boolean) | undefined;
  /** Live exclusion check (removed + hidden keys) re-evaluated before every outbound phase; `null` aborts the phase. */
  readonly excludedKeys?: (() => ReadonlySet<string> | null) | undefined;
}

export interface PeerSyncReportResult {
  readonly report: UsageReport;
  /** False when removal-list eligibility could not be established; defer peer exchange without exposing accounts. */
  readonly peerEligible?: boolean;
}

export interface PeerSyncHandlerContext {
  /** Authenticated peer principal ID (e.g. `"bridge"` or `"device:<id>"`); never self-declared from body. */
  readonly senderId: string;
  /** True only for verified server-to-server credentials (bridge tokens or vouched peer PCs); false allows read-only opaque pulls only. */
  readonly canPublish?: boolean;
  /** Must check the receiving PC's Plan limits (`showUsage`) preference before reading credentials and after collection. */
  readonly isEnabled: () => boolean;
  /** Live exclusion check re-evaluated after async report collection; `null` defers exchange. */
  readonly excludedKeys?: () => ReadonlySet<string> | null;
  readonly report: (refresh: boolean) => Promise<UsageReport | PeerSyncReportResult>;
  readonly cachedReport: () => UsageReport | PeerSyncReportResult;
}

export interface PeerSnapshot {
  readonly obsId: string;
  readonly id: UsageProviderId;
  readonly keyHash: string;
  readonly pc: string;
  readonly readAt: number;
  readonly confirmedAfterMs: number;
  readonly plan: string | null;
  readonly windows: readonly UsageWindow[];
  readonly resets?: UsageResets;
  readonly credits?: UsageCredits;
  readonly recorded?: Pick<UsageRecorded, "by" | "stale">;
  readonly sourcePeerId: string | null;
  readonly receivedFrom: string | null;
  readonly originBootId: string | null;
}

export interface PeerState {
  endpointUrl: string;
  endpointToken: string;
  bootId: string | null;
  canPublish: boolean;
  batchCursor: number;
  fetchedAt: number;
  nextAt: number;
  readings: Map<string, PeerSnapshot>;
  /** Shared account hashes last confirmed by this peer on its current `bootId`. */
  matched: Set<string>;
  /** Observations confirmed retained/superseded by this peer for a specific `bootId`. */
  acked: Map<string, { readonly bootId: string; readonly obsId: string }>;
}

export interface SeenObservation {
  readonly readAt: number;
  seenAt: number;
}

export const hasNumbers = (entry: { readonly windows: readonly { readonly used_percent: number }[]; readonly resets?: UsageResets | undefined; readonly credits?: UsageCredits | undefined }): boolean =>
  entry.windows.length > 0 || entry.resets !== undefined || entry.credits !== undefined;

export function unwrapReport(value: UsageReport | PeerSyncReportResult): { readonly report: UsageReport; readonly peerEligible: boolean } {
  return "report" in value
    ? { report: value.report, peerEligible: value.peerEligible !== false }
    : { report: value, peerEligible: true };
}

export function shortText(value: unknown, maxLen = MAX_LABEL_LEN): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLen ? trimmed : null;
}

function validIsoOrNull(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > 64) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function validPeerWindow(raw: unknown, obsAgeMs: number): PeerUsageWindow | null {
  if (!isJsonObject(raw)) return null;
  const kind = raw["kind"];
  if (typeof kind !== "string" || !WINDOW_KINDS.has(kind as UsageWindow["kind"])) return null;
  const scopeRaw = raw["scope"];
  const scope = scopeRaw === null ? null : shortText(scopeRaw, MAX_LABEL_LEN);
  if (scopeRaw !== null && scope === null) return null;
  const used = raw["used_percent"];
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) return null;
  const resetsAt = validIsoOrNull(raw["resets_at"]);
  const startsAt = validIsoOrNull(raw["starts_at"]);
  if (resetsAt === undefined || startsAt === undefined) return null;
  let ageMs: number | undefined;
  if (raw["age_ms"] !== undefined) {
    const rawAge = raw["age_ms"];
    if (typeof rawAge !== "number" || !Number.isFinite(rawAge) || rawAge < obsAgeMs || rawAge > MAX_PEER_AGE_MS) return null;
    ageMs = rawAge;
  }
  return {
    kind: kind as UsageWindow["kind"],
    scope,
    used_percent: used,
    resets_at: resetsAt,
    starts_at: startsAt,
    ...(ageMs !== undefined ? { age_ms: ageMs } : {}),
  };
}

function validResets(raw: unknown): UsageResets | undefined | null {
  if (raw === undefined) return undefined;
  if (!isJsonObject(raw)) return null;
  const available = raw["available"];
  if (typeof available !== "number" || !Number.isSafeInteger(available) || available <= 0) return null;
  const expiresAt = validIsoOrNull(raw["expires_at"]);
  if (expiresAt === undefined) return null;
  return { available, expires_at: expiresAt };
}

function validCredits(raw: unknown): UsageCredits | undefined | null {
  if (raw === undefined) return undefined;
  if (!isJsonObject(raw)) return null;
  if (raw["kind"] === "spend") {
    const currency = shortText(raw["currency"], MAX_CURRENCY_LEN);
    const used = raw["used"];
    const limit = raw["limit"];
    const usedPercent = raw["used_percent"];
    if (currency === null) return null;
    if (used !== null && (typeof used !== "number" || !Number.isFinite(used))) return null;
    if (limit !== null && (typeof limit !== "number" || !Number.isFinite(limit))) return null;
    if (usedPercent !== null && (typeof usedPercent !== "number" || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100)) return null;
    return { kind: "spend", currency, used, limit, used_percent: usedPercent };
  }
  if (raw["kind"] === "balance") {
    const balance = raw["balance"];
    const unlimited = raw["unlimited"];
    const currency = raw["currency"] === undefined ? undefined : shortText(raw["currency"], MAX_CURRENCY_LEN);
    if (balance !== null && (typeof balance !== "number" || !Number.isFinite(balance))) return null;
    if (typeof unlimited !== "boolean") return null;
    if (raw["currency"] !== undefined && currency === null) return null;
    return { kind: "balance", balance, unlimited, ...(currency ? { currency } : {}) };
  }
  return null;
}

function validRecorded(raw: unknown): Pick<UsageRecorded, "by" | "stale"> | undefined | null {
  if (raw === undefined) return undefined;
  if (!isJsonObject(raw)) return null;
  const by = raw["by"];
  const stale = raw["stale"];
  if (typeof by !== "string" || !RECORDERS.has(by) || typeof stale !== "boolean") return null;
  return { by: by as UsageRecorder, stale };
}

function validPeerWindows(raw: unknown, obsAgeMs: number): PeerUsageWindow[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_WINDOWS) return null;
  const windows: PeerUsageWindow[] = [];
  for (const item of raw) {
    const parsed = validPeerWindow(item, obsAgeMs);
    if (parsed === null) return null;
    windows.push(parsed);
  }
  return windows;
}

function validHashList(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_PEER_ACCOUNTS) return null;
  const hashes: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || !KEY_HASH_RE.test(item) || seen.has(item)) return null;
    seen.add(item);
    hashes.push(item);
  }
  return hashes;
}

function validConfirmation(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function parseObservation(raw: unknown): PeerUsageObservation | null {
  if (!isJsonObject(raw)) return null;
  const obsId = raw["obs_id"];
  const originPc = shortText(raw["origin_pc"], MAX_LABEL_LEN);
  const ageMs = raw["age_ms"];
  if (typeof obsId !== "string" || !OBS_ID_RE.test(obsId)) return null;
  if (originPc === null) return null;
  if (typeof ageMs !== "number" || !Number.isFinite(ageMs) || ageMs < 0 || ageMs > MAX_PEER_AGE_MS) return null;
  const confirmed = raw["confirmed_after_ms"];
  if (confirmed !== undefined && !validConfirmation(confirmed, ageMs)) return null;
  const planRaw = raw["plan"];
  const plan = planRaw === null ? null : shortText(planRaw, MAX_LABEL_LEN);
  if (planRaw !== null && plan === null) return null;
  const windows = validPeerWindows(raw["windows"], ageMs);
  const resets = validResets(raw["resets"]);
  const credits = validCredits(raw["credits"]);
  const recorded = validRecorded(raw["recorded"]);
  if (windows === null || resets === null || credits === null || recorded === null) return null;
  if (!hasNumbers({ windows, resets, credits })) return null;
  return {
    obs_id: obsId,
    origin_pc: originPc,
    age_ms: ageMs,
    ...(confirmed !== undefined ? { confirmed_after_ms: confirmed } : {}),
    plan,
    windows,
    ...(resets !== undefined ? { resets } : {}),
    ...(credits !== undefined ? { credits } : {}),
    ...(recorded !== undefined ? { recorded } : {}),
  };
}

export function parseSyncRequest(raw: unknown): PeerUsageSyncRequest | null {
  if (!isJsonObject(raw)) return null;
  const pc = shortText(raw["pc"], MAX_LABEL_LEN);
  const clientIdRaw = raw["client_id"];
  const bootIdRaw = raw["boot_id"];
  const accountsRaw = raw["accounts"];
  const refresh = raw["refresh"];
  if (pc === null || !Array.isArray(accountsRaw) || accountsRaw.length > MAX_PEER_ACCOUNTS) return null;
  if (clientIdRaw !== undefined && (typeof clientIdRaw !== "string" || !BOOT_ID_RE.test(clientIdRaw))) return null;
  if (bootIdRaw !== undefined && (typeof bootIdRaw !== "string" || !BOOT_ID_RE.test(bootIdRaw))) return null;
  if (refresh !== undefined && typeof refresh !== "boolean") return null;
  const accounts: PeerUsageOffer[] = [];
  const seenHashes = new Set<string>();
  for (const item of accountsRaw) {
    if (!isJsonObject(item)) return null;
    const id = item["id"];
    const keyHash = item["key_hash"];
    if (typeof id !== "string" || !PROVIDER_SET.has(id)) return null;
    if (typeof keyHash !== "string" || !KEY_HASH_RE.test(keyHash) || seenHashes.has(keyHash)) return null;
    seenHashes.add(keyHash);
    let haveObsId: string | undefined;
    if (item["have_obs_id"] !== undefined) {
      if (typeof item["have_obs_id"] !== "string" || !OBS_ID_RE.test(item["have_obs_id"])) return null;
      haveObsId = item["have_obs_id"];
    }
    const confirmed = item["confirmed_after_ms"];
    if (confirmed !== undefined && (haveObsId === undefined || !validConfirmation(confirmed, MAX_PEER_AGE_MS))) return null;
    let reading: PeerUsageObservation | undefined;
    if (item["reading"] !== undefined) {
      const parsed = parseObservation(item["reading"]);
      if (parsed === null) return null;
      reading = parsed;
    }
    accounts.push({
      id: id as UsageProviderId,
      key_hash: keyHash,
      ...(haveObsId !== undefined ? { have_obs_id: haveObsId } : {}),
      ...(confirmed !== undefined ? { confirmed_after_ms: confirmed } : {}),
      ...(reading !== undefined ? { reading } : {}),
    });
  }
  return {
    pc,
    ...(clientIdRaw !== undefined ? { client_id: clientIdRaw } : {}),
    ...(bootIdRaw !== undefined ? { boot_id: bootIdRaw } : {}),
    accounts,
    ...(refresh === true ? { refresh: true } : {}),
  };
}

export function parseSyncResponse(raw: unknown): PeerUsageSyncResponse | null {
  if (!isJsonObject(raw)) return null;
  const bootId = raw["boot_id"];
  const enabled = raw["enabled"];
  const canPublish = raw["can_publish"];
  const warming = raw["warming"];
  const matched = validHashList(raw["matched"]);
  const accepted = validHashList(raw["accepted"]);
  const readingsRaw = raw["readings"];
  if (typeof bootId !== "string" || !BOOT_ID_RE.test(bootId)) return null;
  if (typeof enabled !== "boolean") return null;
  if (canPublish !== undefined && typeof canPublish !== "boolean") return null;
  if (warming !== undefined && typeof warming !== "boolean") return null;
  if (matched === null || accepted === null) return null;
  if (!Array.isArray(readingsRaw) || readingsRaw.length > MAX_PEER_ACCOUNTS) return null;
  const readings: PeerUsageMatch[] = [];
  for (const item of readingsRaw) {
    if (!isJsonObject(item)) return null;
    const id = item["id"];
    const keyHash = item["key_hash"];
    if (typeof id !== "string" || !PROVIDER_SET.has(id)) return null;
    if (typeof keyHash !== "string" || !KEY_HASH_RE.test(keyHash)) return null;
    const reading = parseObservation(item["reading"]);
    if (reading === null) return null;
    readings.push({ id: id as UsageProviderId, key_hash: keyHash, reading });
  }
  return {
    boot_id: bootId,
    enabled,
    ...(canPublish !== undefined ? { can_publish: canPublish } : {}),
    ...(warming === true ? { warming: true } : {}),
    matched,
    accepted,
    readings,
  };
}

export function borrowedRecord(own: ProviderUsage, candidate: PeerSnapshot, now: number): { recorded: UsageRecorded } | null {
  const signedIn = own.recorded?.signed_in ?? true;
  if (candidate.recorded) {
    const limit = RECORDED_STALE_AFTER_MS[candidate.recorded.by];
    return { recorded: { by: candidate.recorded.by, stale: candidate.recorded.stale || now - candidate.readAt > limit, signed_in: signedIn } };
  }
  return own.recorded?.signed_in === false ? { recorded: { ...own.recorded, stale: false } } : null;
}

function windowObservedAt(window: UsageWindow, parentAt: number): number {
  const own = window.checked_at ? Date.parse(window.checked_at) : NaN;
  return Number.isFinite(own) ? (Number.isFinite(parentAt) ? Math.min(own, parentAt) : own) : parentAt;
}

const windowKey = (window: UsageWindow): string => `${window.kind}|${window.scope ?? ""}`;

export function hasFresherWindowThan(candidate: PeerSnapshot, reference: PeerSnapshot, now: number): boolean {
  const refAtByKey = new Map<string, number>();
  for (const w of reference.windows) {
    refAtByKey.set(windowKey(w), windowObservedAt(w, reference.readAt));
  }
  for (const w of candidate.windows) {
    const candAt = windowObservedAt(w, candidate.readAt);
    const refAt = refAtByKey.get(windowKey(w));
    if (refAt === undefined) {
      if (w.resets_at === null || Date.parse(w.resets_at) > now) return true;
      continue;
    }
    if (candAt > refAt) return true;
  }
  return false;
}

export function retainedObservation(candidate: PeerSnapshot, previous: PeerSnapshot | undefined, now: number): PeerSnapshot {
  if (!previous) return candidate;
  if (candidate.obsId === previous.obsId) {
    return candidate.confirmedAfterMs > previous.confirmedAfterMs && candidate.receivedFrom === previous.receivedFrom
      ? { ...previous, confirmedAfterMs: candidate.confirmedAfterMs } : previous;
  }
  return candidate.readAt > previous.readAt || hasFresherWindowThan(candidate, previous, now) ? candidate : previous;
}

/**
 * Merges windows across a primary source (`primaryWindows` at `primaryAt`) and all eligible alternative sources
 * by `(kind, scope)` and effective observation time, ensuring a newer parent timestamp never overrides a fresher
 * individual window in either direction (peer parent newer OR local parent newer).
 */
export function mergeWindowsAcrossSources(
  primaryWindows: readonly UsageWindow[],
  primaryAt: number,
  alternatives: readonly { readonly windows: readonly UsageWindow[]; readonly readAt: number; readonly pc: string; readonly isLocal?: boolean }[],
  now: number,
  markPeerWindowOrigin = false,
): { readonly windows: readonly UsageWindow[]; readonly changed: boolean } {
  const bestByKey = new Map<string, { readonly window: UsageWindow; readonly at: number; readonly fromAlternative: boolean; readonly peerPc: string | null }>();
  const order: string[] = [];

  for (const w of primaryWindows) {
    const k = windowKey(w);
    const at = Number.isFinite(primaryAt) ? windowObservedAt(w, primaryAt) : -Infinity;
    bestByKey.set(k, { window: w, at, fromAlternative: false, peerPc: null });
    order.push(k);
  }
  for (const source of alternatives) {
    for (const w of source.windows) {
      const k = windowKey(w);
      const at = windowObservedAt(w, source.readAt);
      const current = bestByKey.get(k);
      const peerPc = source.isLocal ? null : source.pc;
      if (current === undefined) {
        if (w.resets_at !== null && Date.parse(w.resets_at) <= now) continue;
        bestByKey.set(k, { window: w, at, fromAlternative: true, peerPc });
        order.push(k);
      } else if (at > current.at) {
        bestByKey.set(k, { window: w, at, fromAlternative: true, peerPc });
      }
    }
  }
  let changed = false;
  const merged = order.map((k): UsageWindow => {
    const entry = bestByKey.get(k)!;
    if (entry.fromAlternative) changed = true;
    const { checked_at: _old, read_on: _oldReadOn, ...plain } = entry.window;
    const withChecked = Number.isFinite(primaryAt) && Number.isFinite(entry.at) && entry.at < primaryAt
      ? { ...plain, checked_at: new Date(entry.at).toISOString() }
      : plain;
    return markPeerWindowOrigin && entry.peerPc !== null
      ? { ...withChecked, read_on: entry.peerPc }
      : withChecked;
  });
  return { windows: merged, changed };
}

/**
 * Serializes a snapshot to a wire observation and validates it against the exact inbound wire schema/limits
 * so one unrepresentable row (e.g. >16 windows) is isolated rather than causing HTTP 400 for the whole batch.
 */
export function toObservation(snapshot: PeerSnapshot, now: number): PeerUsageObservation | null {
  const obsAge = Math.max(0, Math.round(now - snapshot.readAt));
  if (obsAge > MAX_PEER_AGE_MS || snapshot.windows.length > MAX_WINDOWS) return null;
  const windows: PeerUsageWindow[] = [];
  for (const { checked_at, read_on: _readOn, ...window } of snapshot.windows) {
    if (checked_at === undefined) {
      windows.push(window);
      continue;
    }
    const windowAt = Date.parse(checked_at);
    if (!Number.isFinite(windowAt) || windowAt >= snapshot.readAt) {
      windows.push(window);
      continue;
    }
    const windowAge = Math.max(obsAge, Math.round(now - windowAt));
    if (windowAge > MAX_PEER_AGE_MS) continue;
    windows.push({ ...window, age_ms: windowAge });
  }
  return parseObservation({
    obs_id: snapshot.obsId,
    origin_pc: snapshot.pc,
    age_ms: obsAge,
    confirmed_after_ms: Math.min(obsAge, snapshot.confirmedAfterMs),
    plan: snapshot.plan,
    windows,
    ...(snapshot.resets ? { resets: snapshot.resets } : {}),
    ...(snapshot.credits ? { credits: snapshot.credits } : {}),
    ...(snapshot.recorded ? { recorded: { by: snapshot.recorded.by, stale: snapshot.recorded.stale } } : {}),
  });
}

export function isTimeoutError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
}

export function emptySyncResponse(bootId: string, enabled: boolean, canPublish: boolean, warming = false): PeerUsageSyncResponse {
  return {
    boot_id: bootId,
    enabled,
    ...(canPublish ? {} : { can_publish: false }),
    ...(warming ? { warming: true } : {}),
    matched: [],
    accepted: [],
    readings: [],
  };
}
