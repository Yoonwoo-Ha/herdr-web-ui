/**
 * Cross-PC subscription usage unification over connected peer PCs (`POST /api/usage/peer`).
 *
 * Privacy, opt-in, authorization, and convergence guarantees:
 *   - Two-phase opaque intersection: Phase 1 sends only SHA-256 hashes (`key_hash`) of shared accounts
 *     (`<provider>:<providerAccountId>`, excluding place-keyed `id@hash`, hub `:cliproxy:`, and
 *     workspace-only Codex rows). Observations cross the wire in Phase 2 ONLY for hashes an enabled,
 *     publish-authorized receiver just confirmed in `matched`.
 *   - Tiered authorization: only OS-verified bridge tokens (standalone or managed `bridgeOnly` SSH/hc
 *     bridges) and cryptographically vouched peer PCs may publish observations (`canPublish: true`).
 *     Authenticated driving devices and live account rows may only perform read-only opaque pulls
 *     (`canPublish: false`, HTTP 403 on any push), preventing browsers/phones from poisoning shared state.
 *   - Bilateral opt-in & live race guards: consent (`isEnabled`) and removal-list reliability (`excludedKeys`
 *     / `peerEligible`) are rechecked immediately before each outbound phase and after inbound collection.
 *   - Per-origin provenance & loop-free convergence: inbound readings are tracked per `(keyHash, originBootId)`
 *     so disabling or removing one peer immediately purges its pushed readings without affecting other
 *     bridge clients. Discovery confirms live possession via `have_obs_id` / `accepted` so same-boot
 *     evictions recover automatically, rotates batches past `MAX_PEER_ACCOUNTS`, validates outbound
 *     observations against wire limits, and merges individual windows by effective observation timestamp.
 */

import { createHash, randomBytes } from "node:crypto";
import type { PeerUsageMatch, PeerUsageObservation, PeerUsageOffer, PeerUsageSyncRequest, PeerUsageSyncResponse, PeerUsageWindow, ProviderUsage, UsageCredits, UsageProviderId, UsageRecorded, UsageRecorder, UsageReport, UsageResets, UsageWindow } from "../shared/protocol.ts";
import { isPeerDiscoverableUsageKey, RECORDED_STALE_AFTER_MS, USAGE_PROVIDER_IDS } from "../shared/usage.ts";
import { badRequest, isJsonObject, jsonResponse } from "./http.ts";
import { discard, parseJson, readCapped, readCappedJson, REMOTE_LIMITS, RemoteResponseInvalid, RemoteResponseTooLarge } from "./remote-json.ts";
import { MIN_REFRESH_MS } from "./usage.ts";

export const PEER_POLL_MS = 60_000;
// Tolerate a missed poll, not indefinite redistribution after the origin goes silent.
const RELAY_CONFIRMATION_MS = 2 * PEER_POLL_MS;
export const PEER_WARMING_RETRY_MS = 15_000;
export const PEER_TIMEOUT_RETRY_MS = 30_000;
export const PEER_FAIL_BACKOFF_MS = 5 * 60_000;
export const PEER_SERVER_WAIT_MS = 2_000;
const PEER_TIMEOUT_MS = 3_000;
const PEER_SYNC_MAX_BYTES = 64 * 1024;
export const MAX_PEER_ACCOUNTS = 32;
const MAX_RECEIVED_KEYS = 50;
const MAX_RECEIVED_SOURCES_PER_KEY = 8;
const MAX_SENDER_BOOTS = 256;
const MAX_SEEN_OBS = 500;
const MAX_PEER_AGE_MS = 7 * 24 * 60 * 60_000;
const MAX_WINDOWS = 16;
const MAX_LABEL_LEN = 64;
const MAX_CURRENCY_LEN = 16;
const KEY_HASH_RE = /^[0-9a-f]{64}$/;
const OBS_ID_RE = /^[A-Za-z0-9_:-]{8,64}$/;
const BOOT_ID_RE = /^[A-Za-z0-9_:-]{8,64}$/;

const PROVIDER_SET = new Set<string>(USAGE_PROVIDER_IDS);
const WINDOW_KINDS = new Set<UsageWindow["kind"]>(["session", "day", "week", "month"]);
const RECORDERS = new Set<string>(Object.keys(RECORDED_STALE_AFTER_MS));

/** Domain-separated opaque hash of a shareable `<provider>:<accountId>` key for peer intersection. */
export function usageAccountHash(key: string): string {
  return createHash("sha256").update(`ovis-usage-peer/1:${key}`).digest("hex");
}

function localObsId(bootId: string, keyHash: string, own: ProviderUsage): string {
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
  /** True for account PCs opened privately by the desktop window (`ownWindowDrives`); never exposed without `windowCredential` and never re-offered to any peer. */
  readonly windowOnly: boolean;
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
  readonly includeWindowPcs?: boolean;
  /** Live opt-in check re-evaluated before every outbound phase (Phase 1 and Phase 2) and before merge. */
  readonly isEnabled?: () => boolean;
  /** Live exclusion check (removed + hidden keys) re-evaluated before every outbound phase; `null` aborts the phase. */
  readonly excludedKeys?: () => ReadonlySet<string> | null;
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

interface PeerSnapshot {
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
  readonly fromWindowOnly: boolean;
}

interface PeerState {
  endpointUrl: string;
  endpointToken: string;
  windowOnly: boolean;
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

interface SeenObservation {
  readonly readAt: number;
  seenAt: number;
}

const hasNumbers = (entry: { readonly windows: readonly { readonly used_percent: number }[]; readonly resets?: UsageResets; readonly credits?: UsageCredits }): boolean =>
  entry.windows.length > 0 || entry.resets !== undefined || entry.credits !== undefined;

function unwrapReport(value: UsageReport | PeerSyncReportResult): { readonly report: UsageReport; readonly peerEligible: boolean } {
  return "report" in value
    ? { report: value.report, peerEligible: value.peerEligible !== false }
    : { report: value, peerEligible: true };
}

function shortText(value: unknown, maxLen = MAX_LABEL_LEN): string | null {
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

function parseSyncRequest(raw: unknown): PeerUsageSyncRequest | null {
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

function parseSyncResponse(raw: unknown): PeerUsageSyncResponse | null {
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

function borrowedRecord(own: ProviderUsage, candidate: PeerSnapshot, now: number): { recorded: UsageRecorded } | null {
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

function hasFresherWindowThan(candidate: PeerSnapshot, reference: PeerSnapshot, now: number): boolean {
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

function retainedObservation(candidate: PeerSnapshot, previous: PeerSnapshot | undefined, now: number): PeerSnapshot {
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
function mergeWindowsAcrossSources(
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
function toObservation(snapshot: PeerSnapshot, now: number): PeerUsageObservation | null {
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

function isTimeoutError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
}

function emptySyncResponse(bootId: string, enabled: boolean, canPublish: boolean, warming = false): PeerUsageSyncResponse {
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

export class PeerUsageSync {
  readonly bootId: string;
  private readonly now: () => number;
  private readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  private readonly timeoutMs: number;
  private readonly serverWaitMs: number;
  private readonly peers = new Map<string, PeerState>();
  private readonly inFlight = new Map<string, Promise<void>>();
  /** Inbound observations grouped by `keyHash`, then by source key (`boot:<bootId>` or `sender:<senderId>`). */
  private readonly received = new Map<string, Map<string, PeerSnapshot>>();
  /** Most recent boot_id observed from each authenticated inbound peer identity (for one-way reboot eviction). */
  private readonly senderBoots = new Map<string, string>();
  private readonly seenObsIds = new Map<string, SeenObservation>();

  constructor(private readonly options: PeerUsageSyncOptions) {
    this.bootId = options.bootId ?? randomBytes(16).toString("hex");
    this.now = options.now ?? Date.now;
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? PEER_TIMEOUT_MS;
    this.serverWaitMs = options.serverWaitMs ?? PEER_SERVER_WAIT_MS;
  }

  private currentClientId(): string | undefined {
    const raw = this.options.clientId?.();
    return typeof raw === "string" && BOOT_ID_RE.test(raw) ? raw : undefined;
  }

  private evictOriginBoot(bootId: string | null): void {
    if (bootId === null) return;
    for (const [keyHash, bySource] of this.received) {
      for (const [sourceKey, entry] of bySource) {
        if (entry.originBootId === bootId) bySource.delete(sourceKey);
      }
      if (bySource.size === 0) this.received.delete(keyHash);
    }
    for (const peerState of this.peers.values()) {
      if (peerState.bootId === bootId) {
        peerState.readings.clear();
        peerState.matched.clear();
        peerState.acked.clear();
      } else {
        for (const [keyHash, entry] of peerState.readings) {
          if (entry.originBootId === bootId) peerState.readings.delete(keyHash);
        }
      }
    }
  }

  private evictOriginBootKey(bootId: string | null, keyHash: string): void {
    if (bootId === null) return;
    const bySource = this.received.get(keyHash);
    if (bySource === undefined) return;
    for (const [sourceKey, entry] of bySource) {
      if (entry.originBootId === bootId) bySource.delete(sourceKey);
    }
    if (bySource.size === 0) this.received.delete(keyHash);
  }

  private peerStillActive(peer: UsagePeer): boolean {
    const known = this.options.knownPeerIds?.();
    if (known !== undefined && !known.has(peer.id)) return false;
    const current = this.options.peers().find((candidate) => candidate.id === peer.id);
    return current !== undefined
      && current.endpoint.url === peer.endpoint.url
      && current.endpoint.token === peer.endpoint.token
      && current.windowOnly === peer.windowOnly;
  }

  private prune(now: number): void {
    const known = this.options.knownPeerIds?.();
    const liveById = new Map(this.options.peers().map((peer) => [peer.id, peer]));
    for (const [peerId, state] of this.peers) {
      if (known !== undefined && !known.has(peerId)) {
        this.evictOriginBoot(state.bootId);
        this.peers.delete(peerId);
        continue;
      }
      const live = liveById.get(peerId);
      if (live !== undefined) {
        if (live.endpoint.url !== state.endpointUrl || live.endpoint.token !== state.endpointToken) {
          // Evict retired endpoint state immediately so inbound discovery arriving before the next poll
          // never serves readings from a rotated or replaced peer endpoint.
          this.evictOriginBoot(state.bootId);
          this.peers.delete(peerId);
          continue;
        }
        state.windowOnly = live.windowOnly;
      }
    }
    for (const [keyHash, bySource] of this.received) {
      for (const [sourceKey, entry] of bySource) {
        if (Math.round(now - entry.readAt) > MAX_PEER_AGE_MS) bySource.delete(sourceKey);
      }
      if (bySource.size === 0) this.received.delete(keyHash);
    }
    if (this.seenObsIds.size > MAX_SEEN_OBS) {
      const newest = [...this.seenObsIds.entries()].sort(([, a], [, b]) => b.seenAt - a.seenAt).slice(0, MAX_SEEN_OBS);
      this.seenObsIds.clear();
      for (const [obsId, entry] of newest) this.seenObsIds.set(obsId, entry);
    }
  }

  private localSnapshot(own: ProviderUsage, keyHash: string): PeerSnapshot | null {
    if (own.checked_at === null || !hasNumbers(own)) return null;
    const readAt = Date.parse(own.checked_at);
    if (!Number.isFinite(readAt)) return null;
    const localPc = shortText(this.options.localName(), MAX_LABEL_LEN) ?? "PC";
    return {
      obsId: localObsId(this.bootId, keyHash, own),
      id: own.id,
      keyHash,
      pc: localPc,
      readAt,
      confirmedAfterMs: Math.max(0, this.now() - readAt),
      plan: own.plan,
      windows: own.windows,
      ...(own.resets ? { resets: own.resets } : {}),
      ...(own.credits ? { credits: own.credits } : {}),
      ...(own.recorded ? { recorded: { by: own.recorded.by, stale: own.recorded.stale } } : {}),
      sourcePeerId: null,
      receivedFrom: null,
      originBootId: this.bootId,
      fromWindowOnly: false,
    };
  }

  private eligibleSnapshots(
    keyHash: string,
    id: UsageProviderId,
    now: number,
    options: { readonly includeWindowPcs: boolean; readonly forRelay?: boolean },
  ): PeerSnapshot[] {
    const list: PeerSnapshot[] = [];
    const consider = (candidate: PeerSnapshot | undefined) => {
      if (candidate === undefined || candidate.id !== id) return;
      if (Math.round(now - candidate.readAt) > MAX_PEER_AGE_MS) return;
      if (options.forRelay && now - (candidate.readAt + candidate.confirmedAfterMs) >= RELAY_CONFIRMATION_MS) return;
      if (candidate.fromWindowOnly && !options.includeWindowPcs) return;
      list.push(candidate);
    };
    for (const peerState of this.peers.values()) {
      if (peerState.windowOnly && !options.includeWindowPcs) continue;
      consider(peerState.readings.get(keyHash));
    }
    const inbound = this.received.get(keyHash);
    if (inbound !== undefined) {
      for (const candidate of inbound.values()) consider(candidate);
    }
    return list;
  }

  private bestForHash(
    keyHash: string,
    id: UsageProviderId,
    local: PeerSnapshot | null,
    now: number,
    options: { readonly includeWindowPcs: boolean },
  ): PeerSnapshot | null {
    // Apply the wire age limit to local candidates too so one old (>7d) row never causes a 400 or blocks fresh rows.
    let best: PeerSnapshot | null = local !== null && Math.round(now - local.readAt) <= MAX_PEER_AGE_MS ? local : null;
    for (const candidate of this.eligibleSnapshots(keyHash, id, now, { ...options, forRelay: true })) {
      if (best === null || candidate.readAt > best.readAt) best = candidate;
    }
    return best;
  }

  private bestForPeerPush(
    keyHash: string,
    id: UsageProviderId,
    local: PeerSnapshot | null,
    excludePeerId: string,
    excludeBootId: string,
    peerReading: PeerSnapshot | undefined,
    now: number,
  ): PeerSnapshot | null {
    const candidates: PeerSnapshot[] = [];
    if (local !== null && Math.round(now - local.readAt) <= MAX_PEER_AGE_MS) candidates.push(local);
    for (const candidate of this.eligibleSnapshots(keyHash, id, now, { includeWindowPcs: false, forRelay: true })) {
      if (candidate.sourcePeerId === excludePeerId || candidate.originBootId === excludeBootId) continue;
      candidates.push(candidate);
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.readAt - a.readAt);
    if (peerReading === undefined || candidates[0]!.readAt > peerReading.readAt) return candidates[0]!;
    // Even when the peer holds a newer parent timestamp, push a candidate carrying any strictly fresher individual window.
    for (const candidate of candidates) {
      if (hasFresherWindowThan(candidate, peerReading, now)) return candidate;
    }
    return null;
  }

  private storeReceived(keyHash: string, sourceKey: string, snapshot: PeerSnapshot, now: number): void {
    const bySource = this.received.get(keyHash) ?? new Map<string, PeerSnapshot>();
    this.received.delete(keyHash);
    bySource.set(sourceKey, retainedObservation(snapshot, bySource.get(sourceKey), now));
    if (bySource.size > MAX_RECEIVED_SOURCES_PER_KEY) {
      const newest = [...bySource.entries()].sort(([, a], [, b]) => b.readAt - a.readAt).slice(0, MAX_RECEIVED_SOURCES_PER_KEY);
      bySource.clear();
      for (const [k, entry] of newest) bySource.set(k, entry);
    }
    // Insert at the MRU end of `this.received` and evict LRU keys beyond MAX_RECEIVED_KEYS so
    // re-delivered active readings are never immediately evicted by slightly newer filler keys.
    this.received.set(keyHash, bySource);
    while (this.received.size > MAX_RECEIVED_KEYS) {
      const oldestKey = this.received.keys().next().value;
      if (oldestKey === undefined) break;
      this.received.delete(oldestKey);
    }
  }

  /**
   * Records an incoming observation unless it is our own local reading.
   * For a previously seen `obs_id`, reuses its original reconstructed timestamp so forwarding loops
   * never advance timestamps while re-enabling a peer can cleanly reattach an unchanged reading.
   */
  private buildAcceptedSnapshot(
    keyHash: string,
    id: UsageProviderId,
    obs: PeerUsageObservation,
    senderId: string,
    originBootId: string | null,
    now: number,
    localOwnObsId: string | null,
    sourcePeerId: string | null,
    fromWindowOnly: boolean,
  ): PeerSnapshot | null {
    if (localOwnObsId !== null && obs.obs_id === localOwnObsId) return null;
    const seen = this.seenObsIds.get(obs.obs_id);
    let readAt: number;
    if (seen !== undefined) {
      readAt = seen.readAt;
      seen.seenAt = now;
      if (Math.round(now - readAt) > MAX_PEER_AGE_MS) return null;
    } else {
      readAt = now - obs.age_ms;
      this.seenObsIds.set(obs.obs_id, { readAt, seenAt: now });
    }
    const windows: UsageWindow[] = obs.windows.map(({ age_ms: windowAge, ...window }) =>
      windowAge !== undefined && windowAge > obs.age_ms
        ? { ...window, checked_at: new Date(readAt - (windowAge - obs.age_ms)).toISOString() }
        : window,
    );
    return {
      obsId: obs.obs_id,
      id,
      keyHash,
      pc: obs.origin_pc,
      readAt,
      // An older peer supplies no confirmation offset: the observation itself is the only proof.
      confirmedAfterMs: Math.min(obs.confirmed_after_ms ?? 0, Math.max(0, now - readAt)),
      plan: obs.plan,
      windows,
      ...(obs.resets ? { resets: obs.resets } : {}),
      ...(obs.credits ? { credits: obs.credits } : {}),
      ...(obs.recorded ? { recorded: obs.recorded } : {}),
      sourcePeerId,
      receivedFrom: senderId,
      originBootId,
      fromWindowOnly,
    };
  }

  private acceptIntoPeer(
    keyHash: string,
    id: UsageProviderId,
    obs: PeerUsageObservation,
    peerId: string,
    originBootId: string,
    now: number,
    localOwnObsId: string | null,
    target: Map<string, PeerSnapshot>,
    fromWindowOnly: boolean,
  ): void {
    const snapshot = this.buildAcceptedSnapshot(keyHash, id, obs, peerId, originBootId, now, localOwnObsId, peerId, fromWindowOnly);
    if (snapshot === null) return;
    target.set(keyHash, retainedObservation(snapshot, target.get(keyHash), now));
  }

  private async postSync(peer: UsagePeer, payload: PeerUsageSyncRequest): Promise<{ readonly parsed: PeerUsageSyncResponse; readonly heardAt: number } | { readonly error: "http" | "invalid" }> {
    const response = await this.fetchImpl(`${peer.endpoint.url}/api/usage/peer`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${peer.endpoint.token}`,
        "content-type": "application/json",
        accept: "application/json",
        "x-herdr-machine": "1",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      await discard(response);
      return { error: "http" };
    }
    const heardAt = this.now();
    const raw = await readCappedJson<unknown>(response, REMOTE_LIMITS.usage);
    const parsed = parseSyncResponse(raw);
    if (parsed === null) return { error: "invalid" };
    return { parsed, heardAt };
  }

  private syncPeer(
    peer: UsagePeer,
    localAccounts: readonly { readonly own: ProviderUsage; readonly keyHash: string; readonly local: PeerSnapshot | null }[],
    now: number,
    refresh: boolean,
    guards: Pick<PeerMergeOptions, "isEnabled" | "excludedKeys">,
  ): Promise<void> {
    const cached = this.peers.get(peer.id);
    const endpointChanged = cached !== undefined && (cached.endpointUrl !== peer.endpoint.url || cached.endpointToken !== peer.endpoint.token);
    if (endpointChanged) {
      // Immediately evict the retired endpoint's polled readings and boot-associated pushes before contacting the replacement.
      this.evictOriginBoot(cached.bootId);
      this.peers.delete(peer.id);
    } else if (cached !== undefined) {
      cached.windowOnly = peer.windowOnly;
      const due = now >= cached.nextAt || (refresh && now - cached.fetchedAt >= MIN_REFRESH_MS);
      if (!due) return Promise.resolve();
    }
    const pending = this.inFlight.get(peer.id);
    if (pending !== undefined) return pending;

    const exchange = async (): Promise<void> => {
      // Live consent, peer-generation, and removal-list guards before Phase 1
      if (!this.peerStillActive(peer)) return;
      if (guards.isEnabled && !guards.isEnabled()) return;
      const excluded1 = guards.excludedKeys ? guards.excludedKeys() : null;
      if (guards.excludedKeys !== undefined && excluded1 === null) return;
      const eligible1 = excluded1 ? localAccounts.filter(({ own }) => !excluded1.has(own.key)) : localAccounts;
      if (eligible1.length === 0) return;

      const effectiveState = endpointChanged ? undefined : this.peers.get(peer.id);
      const attemptNow = this.now();
      const localName = shortText(this.options.localName(), MAX_LABEL_LEN) ?? "PC";

      // Rotate discovery across all eligible accounts in bounded batches of MAX_PEER_ACCOUNTS.
      const batchSize = Math.min(MAX_PEER_ACCOUNTS, eligible1.length);
      const start = eligible1.length > MAX_PEER_ACCOUNTS ? (effectiveState?.batchCursor ?? 0) % eligible1.length : 0;
      const batchAccounts: typeof eligible1[number][] = [];
      for (let i = 0; i < batchSize; i++) {
        batchAccounts.push(eligible1[(start + i) % eligible1.length]!);
      }
      const nextCursor = eligible1.length > MAX_PEER_ACCOUNTS ? (start + batchSize) % eligible1.length : 0;
      const localObsByHash = new Map(batchAccounts.map(({ keyHash, local }) => [keyHash, local?.obsId ?? null]));

      // Phase 1: send hashes alone (plus `have_obs_id` only for accounts already confirmed on this boot) so no
      // reading ever crosses the wire before an enabled receiver confirms the account intersection.
      const discoveryOffers: PeerUsageOffer[] = [];
      const offeredByHash = new Map<string, UsageProviderId>();
      const sentHaveObsId = new Set<string>();
      for (const { own, keyHash, local } of batchAccounts) {
        offeredByHash.set(keyHash, own.id);
        const previouslyMatched = effectiveState !== undefined && effectiveState.matched.has(keyHash);
        const bestOverall = previouslyMatched
          ? this.bestForHash(keyHash, own.id, local, attemptNow, { includeWindowPcs: false })
          : null;
        if (bestOverall !== null) sentHaveObsId.add(keyHash);
        discoveryOffers.push({
          id: own.id,
          key_hash: keyHash,
          ...(bestOverall !== null ? { have_obs_id: bestOverall.obsId, confirmed_after_ms: bestOverall.confirmedAfterMs } : {}),
        });
      }

      let phase1Done = false;
      const clientId = this.currentClientId();
      try {
        const phase1 = await this.postSync(peer, {
          pc: localName,
          ...(clientId !== undefined ? { client_id: clientId } : {}),
          boot_id: this.bootId,
          accounts: discoveryOffers,
          ...(refresh ? { refresh: true } : {}),
        });
        if ("error" in phase1) {
          this.recordFailure(peer, this.now(), PEER_FAIL_BACKOFF_MS, endpointChanged);
          return;
        }
        phase1Done = true;
        const { parsed, heardAt } = phase1;
        const previousBootId = effectiveState?.bootId ?? null;
        // Revalidate connection generation after Phase 1 returns: never commit or proceed for a retired peer.
        if (!this.peerStillActive(peer)) {
          this.evictOriginBoot(parsed.boot_id);
          this.evictOriginBoot(previousBootId);
          this.peers.delete(peer.id);
          return;
        }
        const restarted = previousBootId !== null && previousBootId !== parsed.boot_id;
        const canPublish = parsed.can_publish !== false;
        const validMatched = new Set(parsed.matched.filter((keyHash) => offeredByHash.has(keyHash)));
        const validAccepted1 = new Set(parsed.accepted.filter((keyHash) => sentHaveObsId.has(keyHash) && validMatched.has(keyHash)));

        if (!parsed.enabled) {
          // Purge both polled readings and any previously pushed inbound observations from this disabled peer.
          this.evictOriginBoot(parsed.boot_id);
          this.evictOriginBoot(previousBootId);
          this.peers.set(peer.id, {
            endpointUrl: peer.endpoint.url,
            endpointToken: peer.endpoint.token,
            windowOnly: peer.windowOnly,
            bootId: parsed.boot_id,
            canPublish,
            batchCursor: 0,
            fetchedAt: heardAt,
            nextAt: heardAt + PEER_FAIL_BACKOFF_MS,
            readings: new Map(),
            matched: new Set(),
            acked: new Map(),
          });
          return;
        }

        // On an enabled reboot, evict pushed entries from the replaced boot before updating `bootId` so a later
        // opt-out or account removal on the new boot cannot leave stale pre-reboot pushes in `received`.
        if (restarted) this.evictOriginBoot(previousBootId);

        const readings = !restarted ? new Map(effectiveState?.readings ?? []) : new Map<string, PeerSnapshot>();
        const acked = !restarted ? new Map(effectiveState?.acked ?? []) : new Map<string, { readonly bootId: string; readonly obsId: string }>();
        const matched = !restarted ? new Set(effectiveState?.matched ?? []) : new Set<string>();

        // Scope match/receipt updates strictly to the current batch so other batches stay intact.
        for (const keyHash of validMatched) matched.add(keyHash);
        if (!parsed.warming) {
          for (const keyHash of offeredByHash.keys()) {
            if (!validMatched.has(keyHash)) {
              matched.delete(keyHash);
              readings.delete(keyHash);
              acked.delete(keyHash);
              // On a definitive unmatch, also evict this peer boot's pushed reading for the unmatched account.
              this.evictOriginBootKey(parsed.boot_id, keyHash);
              this.evictOriginBootKey(previousBootId, keyHash);
            } else if (sentHaveObsId.has(keyHash) && !validAccepted1.has(keyHash)) {
              // Receiver did not confirm live possession of `have_obs_id` (e.g. evicted from cache): clear stale receipt.
              acked.delete(keyHash);
            }
          }
        }
        for (const match of parsed.readings) {
          if (offeredByHash.get(match.key_hash) !== match.id || !validMatched.has(match.key_hash)) continue;
          this.acceptIntoPeer(
            match.key_hash,
            match.id,
            match.reading,
            peer.id,
            parsed.boot_id,
            heardAt,
            localObsByHash.get(match.key_hash) ?? null,
            readings,
            peer.windowOnly,
          );
        }

        const nextDelay = parsed.warming ? PEER_WARMING_RETRY_MS : PEER_POLL_MS;
        this.peers.set(peer.id, {
          endpointUrl: peer.endpoint.url,
          endpointToken: peer.endpoint.token,
          windowOnly: peer.windowOnly,
          bootId: parsed.boot_id,
          canPublish,
          batchCursor: parsed.warming ? start : nextCursor,
          fetchedAt: heardAt,
          nextAt: heardAt + nextDelay,
          readings,
          matched,
          acked,
        });

        // Phase 2: send observations ONLY if peer is still active, allows publishing, is not warming, and confirmed matches.
        if (!canPublish || parsed.warming || validMatched.size === 0) return;

        // Recheck live peer-generation, consent, and removal/hidden eligibility immediately before sending any numeric payload.
        if (!this.peerStillActive(peer)) return;
        if (guards.isEnabled && !guards.isEnabled()) return;
        const excluded2 = guards.excludedKeys ? guards.excludedKeys() : null;
        if (guards.excludedKeys !== undefined && excluded2 === null) return;

        const pushNow = this.now();
        const pushOffers: PeerUsageOffer[] = [];
        const sent = new Map<string, string>();
        const pushedByHash = new Map<string, UsageProviderId>();
        // Track JSON byte budget so Phase 2 never exceeds PEER_SYNC_MAX_BYTES.
        let payloadBytes = Buffer.byteLength(JSON.stringify({ pc: localName, ...(clientId !== undefined ? { client_id: clientId } : {}), boot_id: this.bootId, accounts: [] }));
        for (const { own, keyHash, local } of batchAccounts) {
          if (!validMatched.has(keyHash)) continue;
          if (excluded2 !== null && excluded2.has(own.key)) continue;
          // Keep window-only readings strictly local; never redistribute them to any peer, including another window-only PC.
          const peerReading = readings.get(keyHash);
          const candidate = this.bestForPeerPush(keyHash, own.id, local, peer.id, parsed.boot_id, peerReading, pushNow);
          if (candidate === null) continue;
          const ack = acked.get(keyHash);
          if (ack !== undefined && ack.bootId === parsed.boot_id && ack.obsId === candidate.obsId) continue;
          const observation = toObservation(candidate, pushNow);
          if (observation === null) continue;
          const offer: PeerUsageOffer = { id: own.id, key_hash: keyHash, reading: observation };
          const offerBytes = Buffer.byteLength(JSON.stringify(offer)) + 1;
          if (payloadBytes + offerBytes > PEER_SYNC_MAX_BYTES) continue;
          payloadBytes += offerBytes;
          pushedByHash.set(keyHash, own.id);
          sent.set(keyHash, candidate.obsId);
          pushOffers.push(offer);
        }
        if (pushOffers.length === 0) return;

        const phase2 = await this.postSync(peer, {
          pc: localName,
          ...(clientId !== undefined ? { client_id: clientId } : {}),
          boot_id: this.bootId,
          accounts: pushOffers,
        });
        if ("error" in phase2) {
          if (!this.peerStillActive(peer)) {
            this.evictOriginBoot(parsed.boot_id);
            this.evictOriginBoot(this.peers.get(peer.id)?.bootId ?? null);
            this.peers.delete(peer.id);
            return;
          }
          const current = this.peers.get(peer.id);
          if (current !== undefined) current.nextAt = this.now() + PEER_FAIL_BACKOFF_MS;
          return;
        }
        const { parsed: parsed2, heardAt: heardAt2 } = phase2;
        if (!this.peerStillActive(peer)) {
          this.evictOriginBoot(parsed2.boot_id);
          this.evictOriginBoot(parsed.boot_id);
          this.peers.delete(peer.id);
          return;
        }
        if (!parsed2.enabled) {
          this.evictOriginBoot(parsed2.boot_id);
          this.evictOriginBoot(parsed.boot_id);
          this.peers.set(peer.id, {
            endpointUrl: peer.endpoint.url,
            endpointToken: peer.endpoint.token,
            windowOnly: peer.windowOnly,
            bootId: parsed2.boot_id,
            canPublish: parsed2.can_publish !== false,
            batchCursor: 0,
            fetchedAt: heardAt2,
            nextAt: heardAt2 + PEER_FAIL_BACKOFF_MS,
            readings: new Map(),
            matched: new Set(),
            acked: new Map(),
          });
          return;
        }
        const rebootedMidSync = parsed2.boot_id !== parsed.boot_id;
        if (rebootedMidSync) this.evictOriginBoot(parsed.boot_id);
        const validMatched2 = new Set(parsed2.matched.filter((keyHash) => pushedByHash.has(keyHash)));
        const validAccepted2 = new Set(parsed2.accepted.filter((keyHash) => sent.has(keyHash) && validMatched2.has(keyHash)));
        const nextReadings = rebootedMidSync ? new Map<string, PeerSnapshot>() : readings;
        const nextAcked = rebootedMidSync ? new Map<string, { readonly bootId: string; readonly obsId: string }>() : acked;
        const nextMatched = rebootedMidSync ? new Set(validMatched2) : new Set(matched);
        if (!parsed2.warming) {
          for (const keyHash of validAccepted2) {
            nextAcked.set(keyHash, { bootId: parsed2.boot_id, obsId: sent.get(keyHash)! });
          }
          for (const keyHash of pushedByHash.keys()) {
            if (!validMatched2.has(keyHash)) {
              nextMatched.delete(keyHash);
              nextReadings.delete(keyHash);
              nextAcked.delete(keyHash);
              this.evictOriginBootKey(parsed2.boot_id, keyHash);
              this.evictOriginBootKey(parsed.boot_id, keyHash);
            }
          }
        }
        for (const match of parsed2.readings) {
          if (pushedByHash.get(match.key_hash) !== match.id || !validMatched2.has(match.key_hash)) continue;
          this.acceptIntoPeer(
            match.key_hash,
            match.id,
            match.reading,
            peer.id,
            parsed2.boot_id,
            heardAt2,
            localObsByHash.get(match.key_hash) ?? null,
            nextReadings,
            peer.windowOnly,
          );
        }
        this.peers.set(peer.id, {
          endpointUrl: peer.endpoint.url,
          endpointToken: peer.endpoint.token,
          windowOnly: peer.windowOnly,
          bootId: parsed2.boot_id,
          canPublish: parsed2.can_publish !== false,
          batchCursor: parsed2.warming ? start : nextCursor,
          fetchedAt: heardAt2,
          nextAt: heardAt2 + (parsed2.warming ? PEER_WARMING_RETRY_MS : PEER_POLL_MS),
          readings: nextReadings,
          matched: nextMatched,
          acked: nextAcked,
        });
      } catch (error) {
        const retryAfter = isTimeoutError(error) ? PEER_TIMEOUT_RETRY_MS : PEER_FAIL_BACKOFF_MS;
        this.recordFailure(peer, this.now(), retryAfter, endpointChanged && !phase1Done);
      }
    };

    const task = exchange().finally(() => {
      if (this.inFlight.get(peer.id) === task) this.inFlight.delete(peer.id);
    });
    this.inFlight.set(peer.id, task);
    return task;
  }

  private recordFailure(peer: UsagePeer, now: number, backoffMs: number, endpointChanged: boolean): void {
    if (!this.peerStillActive(peer)) {
      this.evictOriginBoot(this.peers.get(peer.id)?.bootId ?? null);
      this.peers.delete(peer.id);
      return;
    }
    const previous = endpointChanged ? undefined : this.peers.get(peer.id);
    if (endpointChanged) {
      this.evictOriginBoot(this.peers.get(peer.id)?.bootId ?? null);
    }
    this.peers.set(peer.id, {
      endpointUrl: peer.endpoint.url,
      endpointToken: peer.endpoint.token,
      windowOnly: peer.windowOnly,
      bootId: previous?.bootId ?? null,
      canPublish: previous?.canPublish ?? true,
      batchCursor: previous?.batchCursor ?? 0,
      fetchedAt: now,
      nextAt: now + backoffMs,
      readings: previous?.readings ?? new Map(),
      matched: previous?.matched ?? new Set(),
      acked: previous?.acked ?? new Map(),
    });
  }

  /**
   * Synchronizes shared accounts with connected peers (1 hop, two-phase opaque intersection) and merges
   * strictly newer observations and individual windows across all eligible sources.
   */
  async merge(localReport: UsageReport, options: PeerMergeOptions = {}): Promise<UsageReport> {
    if (options.isEnabled && !options.isEnabled()) return localReport;
    const refresh = options.refresh === true;
    const includeWindowPcs = options.includeWindowPcs === true;
    const now = this.now();
    this.prune(now);

    const excluded = options.excludedKeys ? options.excludedKeys() : null;
    if (options.excludedKeys !== undefined && excluded === null) return localReport;

    const localAccounts = localReport.providers.flatMap((own) => {
      if (!isPeerDiscoverableUsageKey(own) || (excluded !== null && excluded.has(own.key))) return [];
      const keyHash = usageAccountHash(own.key);
      return [{ own, keyHash, local: this.localSnapshot(own, keyHash) }];
    });

    const eligiblePeers = localAccounts.length > 0
      ? this.options.peers().filter((peer) => includeWindowPcs || !peer.windowOnly)
      : [];
    if (eligiblePeers.length > 0) {
      await Promise.all(eligiblePeers.map((peer) => this.syncPeer(peer, localAccounts, now, refresh, {
        isEnabled: options.isEnabled,
        excludedKeys: options.excludedKeys,
      })));
    }

    if (options.isEnabled && !options.isEnabled()) return localReport;
    const excludedAfter = options.excludedKeys ? options.excludedKeys() : null;
    if (options.excludedKeys !== undefined && excludedAfter === null) return localReport;

    const mergeNow = this.now();
    let changed = false;
    const providers = localReport.providers.map((own): ProviderUsage => {
      if (!isPeerDiscoverableUsageKey(own) || (excludedAfter !== null && excludedAfter.has(own.key))) return own;
      const keyHash = usageAccountHash(own.key);
      const local = this.localSnapshot(own, keyHash);
      const peerCandidates = this.eligibleSnapshots(keyHash, own.id, mergeNow, { includeWindowPcs });
      if (peerCandidates.length === 0) return own;
      let best: PeerSnapshot | null = local !== null && Math.round(mergeNow - local.readAt) <= MAX_PEER_AGE_MS ? local : null;
      for (const candidate of peerCandidates) {
        if (best === null || candidate.readAt > best.readAt) best = candidate;
      }
      if (best === null) return own;
      const ownAt = own.checked_at ? Date.parse(own.checked_at) : NaN;
      if (best === local) {
        // Even when the local parent timestamp is newest, check if any eligible peer holds a fresher individual window.
        // Mark any peer-supplied window with `read_on` so browser storage never caches it as a native local reading.
        const merged = mergeWindowsAcrossSources(own.windows, ownAt, peerCandidates, mergeNow, true);
        if (!merged.changed) return own;
        changed = true;
        return { ...own, windows: merged.windows };
      }
      const alternatives = [
        ...(Number.isFinite(ownAt) && Math.round(mergeNow - ownAt) <= MAX_PEER_AGE_MS && own.windows.length > 0 ? [{ windows: own.windows, readAt: ownAt, pc: this.options.localName(), isLocal: true }] : []),
        ...peerCandidates.filter((candidate) => candidate !== best),
      ];
      const merged = mergeWindowsAcrossSources(best.windows, best.readAt, alternatives, mergeNow);
      const { resets: _resets, credits: _credits, recorded: _recorded, read_on: _readOn, ...base } = own;
      changed = true;
      return {
        ...base,
        plan: best.plan ?? own.plan,
        windows: merged.windows,
        ...(best.resets ? { resets: best.resets } : {}),
        ...(best.credits ? { credits: best.credits } : {}),
        ...(borrowedRecord(own, best, mergeNow) ?? {}),
        checked_at: new Date(best.readAt).toISOString(),
        read_on: best.pc,
      };
    });
    return changed ? { ...localReport, providers } : localReport;
  }

  /**
   * POST /api/usage/peer: exchanges opaque hashed shared-account observations with an authenticated caller.
   * Rejects observations from read-only callers (`canPublish: false`), respects Plan limits opt-in before
   * and after report collection, and defers exchange if removal-list eligibility cannot be established.
   */
  async handleSync(request: Request, context: PeerSyncHandlerContext): Promise<Response> {
    if (request.method !== "POST") {
      return jsonResponse({ error: { code: "method_not_allowed", message: "Use POST /api/usage/peer" } }, 405, { allow: "POST" });
    }
    let rawBody: unknown;
    try {
      const bytes = await readCapped(request, PEER_SYNC_MAX_BYTES);
      rawBody = parseJson<unknown>(bytes);
    } catch (error) {
      if (error instanceof RemoteResponseTooLarge) {
        return jsonResponse({ error: { code: "payload_too_large", message: "Peer usage payload is too large" } }, 413);
      }
      if (error instanceof RemoteResponseInvalid) {
        return badRequest("invalid_body", "Expected a peer usage JSON object");
      }
      return badRequest("invalid_body", "Could not read peer usage payload");
    }
    const parsed = parseSyncRequest(rawBody);
    if (parsed === null) return badRequest("invalid_peer_usage", "Expected { pc, accounts } with valid opaque shared-account offers");

    const canPublish = context.canPublish !== false;
    if (!canPublish && parsed.accounts.some((offer) => offer.reading !== undefined)) {
      return jsonResponse({ error: { code: "forbidden", message: "Only a verified peer PC can publish usage readings" } }, 403);
    }

    if (!context.isEnabled()) {
      return jsonResponse(emptySyncResponse(this.bootId, false, canPublish), 200, { "cache-control": "no-store" });
    }
    // Check removal-list reliability before starting peer-triggered credential collection so a corrupt
    // usage-removed.json never causes provider discovery or API reads for locally removed accounts.
    if (context.excludedKeys !== undefined && context.excludedKeys() === null) {
      return jsonResponse(emptySyncResponse(this.bootId, true, canPublish, true), 200, { "cache-control": "no-store" });
    }

    // Race local report collection against serverWaitMs so a cold idle PC replies quickly while warming its cache in the background.
    const reportPromise = context.report(parsed.refresh === true);
    void reportPromise.catch(() => {});
    let warming = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rawResult = await Promise.race([
      reportPromise,
      new Promise<UsageReport | PeerSyncReportResult>((resolve) => {
        timer = setTimeout(() => { warming = true; resolve(context.cachedReport()); }, this.serverWaitMs);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });

    // Recheck consent immediately after async collection in case Plan limits was disabled while the report was pending.
    if (!context.isEnabled()) {
      return jsonResponse(emptySyncResponse(this.bootId, false, canPublish), 200, { "cache-control": "no-store" });
    }
    const { report: localReport, peerEligible } = unwrapReport(rawResult);
    const excluded = context.excludedKeys ? context.excludedKeys() : null;
    if (!peerEligible || (context.excludedKeys !== undefined && excluded === null)) {
      return jsonResponse(emptySyncResponse(this.bootId, true, canPublish, true), 200, { "cache-control": "no-store" });
    }

    const now = this.now();
    this.prune(now);

    // Track the current boot per unique authenticated peer identity so a one-way receiver retires a restarted
    // sender's previous boot before answering discovery (preventing echo-back of stale pre-reboot pushes).
    // Bridge callers without a persistent `client_id` are not conflated into a single identity.
    const originBootId = parsed.boot_id ?? null;
    const trackedSenderIdentity = context.senderId !== "bridge"
      ? context.senderId
      : parsed.client_id !== undefined
        ? `bridge:${parsed.client_id}`
        : null;
    const senderIdentity = trackedSenderIdentity ?? context.senderId;
    if (originBootId !== null && trackedSenderIdentity !== null) {
      const prevBoot = this.senderBoots.get(trackedSenderIdentity);
      if (prevBoot !== undefined && prevBoot !== originBootId) {
        this.evictOriginBoot(prevBoot);
      }
      this.senderBoots.delete(trackedSenderIdentity);
      this.senderBoots.set(trackedSenderIdentity, originBootId);
      while (this.senderBoots.size > MAX_SENDER_BOOTS) {
        const oldest = this.senderBoots.keys().next().value;
        if (oldest === undefined) break;
        this.senderBoots.delete(oldest);
      }
    }

    const localByHash = new Map<string, { own: ProviderUsage; local: PeerSnapshot | null }>();
    for (const own of localReport.providers) {
      if (!isPeerDiscoverableUsageKey(own) || (excluded !== null && excluded.has(own.key))) continue;
      const keyHash = usageAccountHash(own.key);
      localByHash.set(keyHash, { own, local: this.localSnapshot(own, keyHash) });
    }

    const sourceKey = originBootId !== null ? `boot:${originBootId}` : `sender:${senderIdentity}`;
    const matchedHashes: string[] = [];
    const acceptedHashes: string[] = [];
    const matches: PeerUsageMatch[] = [];
    for (const offer of parsed.accounts) {
      const matched = localByHash.get(offer.key_hash);
      if (matched === undefined || matched.own.id !== offer.id) continue;
      matchedHashes.push(offer.key_hash);
      if (canPublish && offer.have_obs_id !== undefined && offer.confirmed_after_ms !== undefined) {
        const sources = this.received.get(offer.key_hash);
        const held = sources?.get(sourceKey);
        if (sources && held && held.receivedFrom === senderIdentity && held.obsId === offer.have_obs_id) {
          const offset = Math.min(offer.confirmed_after_ms, Math.max(0, now - held.readAt));
          if (offset > held.confirmedAfterMs) sources.set(sourceKey, { ...held, confirmedAfterMs: offset });
        }
      }
      if (offer.reading !== undefined && canPublish) {
        const snapshot = this.buildAcceptedSnapshot(
          offer.key_hash,
          offer.id,
          offer.reading,
          senderIdentity,
          originBootId,
          now,
          matched.local?.obsId ?? null,
          null,
          false,
        );
        if (snapshot !== null) this.storeReceived(offer.key_hash, sourceKey, snapshot, now);
      }
      const best = this.bestForHash(offer.key_hash, offer.id, matched.local, now, { includeWindowPcs: false });
      if (offer.reading !== undefined) {
        // Record acceptance when the receiver retained this observation (including fresher-window pushes) or holds a newer one.
        const offerReadAt = now - offer.reading.age_ms;
        const retainedBySource = this.received.get(offer.key_hash)?.get(sourceKey)?.obsId === offer.reading.obs_id;
        if (retainedBySource || (best !== null && (best.obsId === offer.reading.obs_id || best.readAt >= offerReadAt))) {
          acceptedHashes.push(offer.key_hash);
        }
        if (best !== null && best.obsId !== offer.reading.obs_id && best.readAt > offerReadAt) {
          const observation = toObservation(best, now);
          if (observation !== null) matches.push({ id: offer.id, key_hash: offer.key_hash, reading: observation });
        }
      } else {
        if (best !== null && offer.have_obs_id !== undefined && best.obsId === offer.have_obs_id) {
          // Confirm live possession and refresh LRU position so active keys stay retained.
          const retained = this.received.get(offer.key_hash);
          if (retained !== undefined) {
            this.received.delete(offer.key_hash);
            this.received.set(offer.key_hash, retained);
          }
          acceptedHashes.push(offer.key_hash);
          // A puller's receipt proves possession, not renewed consent. Send the origin's newer
          // confirmation for the same observation; a relay echo carries only the old offset.
          if (offer.confirmed_after_ms !== undefined && best.confirmedAfterMs > offer.confirmed_after_ms) {
            const observation = toObservation(best, now);
            if (observation !== null) matches.push({ id: offer.id, key_hash: offer.key_hash, reading: observation });
          }
        } else if (best !== null) {
          const observation = toObservation(best, now);
          if (observation !== null) matches.push({ id: offer.id, key_hash: offer.key_hash, reading: observation });
        }
      }
    }

    return jsonResponse({
      boot_id: this.bootId,
      enabled: true,
      ...(canPublish ? {} : { can_publish: false }),
      ...(warming ? { warming: true } : {}),
      matched: matchedHashes,
      accepted: acceptedHashes,
      readings: matches,
    } satisfies PeerUsageSyncResponse, 200, { "cache-control": "no-store" });
  }
}
