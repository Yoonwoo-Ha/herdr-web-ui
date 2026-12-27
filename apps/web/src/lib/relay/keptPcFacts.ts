/**
 * What this browser last found of each PC, kept across its pages and tabs for the lists to SAY, never to decide: a page
 * that loads within a check's minute (a reload, another PC's page, the front page) shows what the last check of any tab
 * found, while its own check shares the browser's rolling relay budget. Nothing here picks a PC
 * to open, a relay to try, or whether a tree opens: those read this page's own checks and opens only (docs/account.md,
 * "What decides how a PC opens"). A kept failed open only holds a PC back from a move nobody pressed for (a launch, a PC
 * page leaving its own PC that went away).
 *
 * Two facts, one key per PC each (two tabs writing different PCs never overwrite each other):
 * - a check's finding, for the route it checked (the PC's key and relay: a PC that moved says nothing by its old one);
 * - an open that failed on a page (a tree whose PC answered and did not finish connecting), until an open succeeds.
 * Both lapse as a check does (OFFLINE_AFTER_MS), and both go when the account's PCs are dropped (a sign-out).
 * A live session also marks its tab so the next list there checks other PCs first, for one check interval only.
 */
import { OFFLINE_AFTER_MS } from "../../../../../next/bridge/lib/account/myPcs.ts";
import type { PcFinding, PcStatus, ProbeTarget } from "../../../../../next/bridge/lib/relay/pcStatus.ts";
import type { RelayFailure } from "../../../../../next/bridge/lib/relay/shellState.ts";
import { PC_LINKS_PREFIX } from "./pcLinksCache.ts";

const FOUND = "ovis-pc-found:";
const FAILED = "ovis-pc-open-failed:";
const SESSION_TAB = "ovis-pc-session-tab";
const SERVER_ID = /^[0-9a-f]{32}$/;
/** told to this document's own readers: a `storage` event comes only to the other documents */
const CHANGED = "ovis:kept-pc-facts";

type Route = Pick<ProbeTarget, "server_public_key" | "relay">;
/** the PC's key and home relay: what a check of a pairing and of the account's row of the same PC share */
function routeOf(route: Route): string {
  return `${route.server_public_key}\0${route.relay}`;
}

/** this page's storage: the window's, as the app's other kept state reads it */
function storage(): Storage | undefined {
  return globalThis.window?.localStorage ?? globalThis.localStorage;
}
function read(key: string): unknown {
  try { return JSON.parse(storage()?.getItem(key) ?? "null"); } catch { return null; }
}
function write(key: string, value: unknown): void {
  try {
    const kept = storage();
    if (kept === undefined) return;
    if (value === null) kept.removeItem(key); else kept.setItem(key, JSON.stringify(value));
  } catch { return; /* a page without storage keeps its own checks only */ }
  globalThis.dispatchEvent?.(new Event(CHANGED));
}
const fresh = (at: unknown, now: number): at is number => typeof at === "number" && now - at < OFFLINE_AFTER_MS && at <= now + 60_000;

/** A pacing marker only. A session answer survives this tab moving from the PC's page to the list. */
function sessionTab(create: boolean): string | null {
  try {
    const tab = sessionStorage.getItem(SESSION_TAB);
    if (tab !== null || !create) return tab;
    const id = crypto.randomUUID();
    sessionStorage.setItem(SESSION_TAB, id);
    return id;
  } catch { return null; }
}

/** A check's finding. `route`: the target it checked, or none for what a live session showed (any route reached it). */
export function keepFinding(serverId: string, finding: PcFinding, route: Route | null, now = Date.now()): void {
  if (!SERVER_ID.test(serverId)) return;
  // No new observation of the PC: neither replace the absence nor renew its timestamp.
  if (route && finding.kind === "offline" && finding.relayAnswered && keptAbsence(serverId, route, now)) return;
  // the relay a check answered on is the page's own business (the pairing's hint): only what the row says is kept
  const said: PcFinding = finding.kind === "answered" ? { kind: "answered", route: finding.route, rttMs: finding.rttMs } : finding;
  const tab = route === null && finding.kind === "answered" ? sessionTab(true) : null;
  write(FOUND + serverId, { finding: said, at: now, ...(route === null ? {} : { route: routeOf(route) }), ...(tab === null ? {} : { tab }) });
}

/** Only paces automatic probes: not another tab's finding, a directory heartbeat, or an answer since lost. */
export function sessionAnsweredSince(serverId: string, since: number): boolean {
  const kept = read(FOUND + serverId);
  return typeof kept === "object" && kept !== null && "tab" in kept && typeof kept.tab === "string" && kept.tab === sessionTab(false)
    && !("route" in kept) && "finding" in kept && (kept.finding as PcFinding | null)?.kind === "answered"
    && "at" in kept && typeof kept.at === "number" && kept.at > since && kept.at <= Date.now()
    && keptOpenFailure(serverId) === undefined;
}

/** The last finding any page of this browser kept for the PC on `route`, while it is fresh. */
export function keptFinding(serverId: string, route: Route | null, now = Date.now()): PcFinding | undefined {
  const kept = read(FOUND + serverId);
  if (typeof kept !== "object" || kept === null || !("at" in kept) || !fresh(kept.at, now) || !("finding" in kept)) return undefined;
  if ("route" in kept && (route === null || kept.route !== routeOf(route))) return undefined;
  const finding = kept.finding as PcFinding | null;
  if (finding?.kind === "answered" && typeof finding.route === "string") return finding;
  if (finding?.kind === "offline" && (finding.reason === "pc" || finding.reason === "relay" || finding.reason === "refused")) return finding;
  return undefined;
}

/** A recent absence on this route, unless a later answer or a current outage replaced it. */
export function keptAbsence(serverId: string, route: Route, now = Date.now()) {
  const last = keptFinding(serverId, route, now);
  return last?.kind === "offline" && last.reason === "pc" ? last : undefined;
}

/** Admission/connection proves every negative reach finding for this PC obsolete. */
export function forgetOfflineFinding(serverId: string): void {
  const kept = read(FOUND + serverId);
  if (SERVER_ID.test(serverId) && typeof kept === "object" && kept !== null && "finding" in kept && (kept.finding as { kind?: unknown } | null)?.kind === "offline") write(FOUND + serverId, null);
}

/** The sweep's display: a newer session absence supersedes its last probe, not a current relay outage.
 * Completed checks publish before display. Consumers of this already-resolved map must not merge it a second time. */
export function displayFinding(id: string, route: Route | null, own: PcStatus): PcStatus;
export function displayFinding(id: string, route: Route | null, own: PcStatus | undefined): PcStatus | undefined;
export function displayFinding(id: string, route: Route | null, own: PcStatus | undefined): PcStatus | undefined {
  const kept = keptFinding(id, route);
  if (own?.kind === "offline" && own.reason === "relay" && !own.relayAnswered) return own;
  // A live session can learn the PC is absent after this page's last probe answered.
  // A later answer replaces that fact in keepFinding; starting a probe does not.
  if (kept?.kind === "offline" && kept.reason === "pc") return own?.kind === "checking" ? { ...own, previous: kept } : kept;
  if (own && (own.kind !== "checking" || own.previous)) return own;
  return own && kept ? { ...own, previous: kept } : own ?? kept;
}

/** What a page kept of the PC answering is no longer known (its own connection to it was lost); an Off kept stays. */
export function forgetAnswer(serverId: string): void {
  const kept = read(FOUND + serverId);
  if (SERVER_ID.test(serverId) && typeof kept === "object" && kept !== null && "finding" in kept && (kept.finding as { kind?: unknown } | null)?.kind === "answered") write(FOUND + serverId, null);
}

/** An open of the PC on some page failed, and why: what its row says on a page with no session of its own to it. */
export function keepOpenFailure(serverId: string, reason: RelayFailure, now = Date.now()): void {
  if (SERVER_ID.test(serverId)) write(FAILED + serverId, { reason, at: now });
}

/** An open of the PC succeeded (or a person asked to open it again): no failed open is said of it any more. */
export function forgetOpenFailure(serverId: string): void {
  if (SERVER_ID.test(serverId) && localStorageHas(FAILED + serverId)) write(FAILED + serverId, null);
}
function localStorageHas(key: string): boolean {
  try { return storage()?.getItem(key) != null; } catch { return false; }
}

export function keptOpenFailure(serverId: string, now = Date.now()): RelayFailure | undefined {
  const kept = read(FAILED + serverId);
  // only a PC that answered and did not finish connecting is kept (OtherPcs): anything else stored here is not read
  return typeof kept === "object" && kept !== null && "at" in kept && fresh(kept.at, now) && "reason" in kept && kept.reason === "pc-unresponsive" ? "pc-unresponsive" : undefined;
}

/** Signed out, or the account changed: nothing kept of any PC stays. */
export function dropKeptPcFacts(): void {
  try {
    const kept = storage();
    if (kept === undefined) return;
    const keys: string[] = [];
    for (let index = 0; index < kept.length; index++) {
      const key = kept.key(index);
      if (key !== null && (key.startsWith(FOUND) || key.startsWith(FAILED) || key.startsWith(PC_LINKS_PREFIX))) keys.push(key);
    }
    for (const key of keys) kept.removeItem(key);
  } catch { return; }
  globalThis.dispatchEvent?.(new Event(CHANGED));
}

/** Calls `listener` when any page of this browser keeps or drops a fact. */
export function onKeptPcFacts(listener: () => void): () => void {
  const storage = (event: StorageEvent): void => { if (event.key === null || event.key.startsWith(FOUND) || event.key.startsWith(FAILED)) listener(); };
  globalThis.addEventListener?.("storage", storage);
  globalThis.addEventListener?.(CHANGED, listener);
  return () => {
    globalThis.removeEventListener?.("storage", storage);
    globalThis.removeEventListener?.(CHANGED, listener);
  };
}
