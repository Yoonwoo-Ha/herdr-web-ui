import { useEffect, useReducer, useRef, useState } from "react";

import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { apiFetch } from "../host.ts";
import { pcAccountStatus } from "./join.ts";
import { accountNow, AccountService } from "../../../../../packages/account/service.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, type AccountStore } from "../../../../../packages/account/store.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, myPcs, type MyPc } from "./myPcs.ts";
import { ApiError, type AccountPcEntry, type AccountPcState } from "@ovis/sdk/host";
import { fetchRelay, checkAccountPcs, pairAccountPc, startAccountPc } from "../api.ts";
import { useT } from "../i18n.ts";
import { relayEndpoint } from "../../../../../packages/mux/relay-offer.ts";
import { useOwnWindowRedirect } from "./ownWindow.ts";
import { pcListKey } from "./signInKey.ts";
import { deviceOs, thisDeviceLabel } from "../phone.ts";
import { clearPcRemoved } from "../relay/removedPcs.ts";

/** One of the account's PCs as the sidebar lists it. */
export type AccountPcRow = AccountPcEntry & Partial<Pick<MyPc, "added_at">>;
export type ListedAccountPc = AccountPcRow | MyPc;
type BrowserMode = "local" | "remote" | false;

interface AccountListing {
  /** The browser sign-in that registered its own key. Null leaves this browser without a key. */
  readonly browserSignInId?: string | null;
  readonly account: string;
  readonly pcs: readonly ListedAccountPc[];
}

/** The account as this list uses it: its PCs that a device can pair with (key and relay from the directory), and the admission that vouches for this PC. */
export interface AccountPcsSource {
  readonly store?: AccountStore;
  /** Pairing targets, or the whole directory including PCs without a verified target. */
  list(view?: "directory", browser?: BrowserMode): Promise<AccountListing | null>;
  /** the account this page is signed in to; null when it is not */
  account(): Promise<string | null>;
  /** says, under the sign-in the list was read with, that this PC's server waits at `serverId` with `key` */
  admit(serverId: string, label: string, key: string): Promise<void>;
}

/** The page's own sign-in (docs/account.md): the directory nobody vouches for, each entry's key checked against its id (myPcs). */
export function signedInAccount(service: Pick<AccountService, "session" | "forSignIn"> = new AccountService({ store: indexedAccountStore })): AccountPcsSource {
  /** the account the list was last read for */
  let listedFor: string | null = null;
  return {
    async account() {
      return (await service.session())?.account ?? null;
    },
    async list(view, browser) {
      const session = await service.session();
      if (session === undefined) return null;
      const bound = service.forSignIn(session);
      listedFor = session.account;
      const [listed, key] = await Promise.all([
        bound.listPcs(),
        browser ? pcListKey(indexedAccountStore, bound, session, thisDeviceLabel(), browser === "local") : undefined,
      ]);
      const pcs = myPcs(listed, [], { now: accountNow(), registered: key != null }).flatMap((pc): ListedAccountPc[] => {
        // A directory entry alone cannot accept another device. Its first Add has a separate request card.
        if (pc.joined !== true || pc.join === undefined) return view === "directory" ? [pc] : [];
        return [{ ...pc, ...pc.join }];
      });
      if (browser) {
        // The directory ranks by live status. Keep one order through checks, wakeups and page reloads.
        pcs.sort((a, b) => a.name.localeCompare(b.name) || a.server_id.localeCompare(b.server_id));
        const current = await service.session();
        if (current?.account !== session.account || current.sign_in_id !== session.sign_in_id) return null;
        return { account: session.account, pcs, browserSignInId: key?.sign_in_id ?? null };
      }
      return { account: session.account, pcs };
    },
    async admit(serverId, label, key) {
      // under the sign-in stored now, while it is of the account the list was read for: one made again since (signed out
      // and in) admits as the one the list was read with would; another account, or none, admits nothing
      const session = await service.session();
      if (listedFor === null || session === undefined || session.account !== listedFor) throw new SignedOutError();
      await service.forSignIn(session).postAdmission(serverId, label.slice(0, 48), key, deviceOs(navigator.userAgent, navigator.maxTouchPoints ?? 0));
    },
  };
}

/** Cooldown between automatic focus retries of offline/unreachable account PCs (stays within the relay's per-address budget). */
export const ACCOUNT_PC_RETRY_GAP_MS = 60_000;
const MAX_RETRIES_PER_ROUND = 8;
const MAX_CHECKS_AT_ONCE = 2;
const ACCOUNT_PC_STATE_EVENT = "ovis:account-pc-state";
const ACCOUNT_PC_STATE_CHANNEL = "ovis-account-pc-state";

interface RetryWindow {
  readonly at: number;
  readonly count: number;
  readonly pcs: Record<string, number>;
}

interface SharedPcStateUpdate {
  readonly scope: string;
  readonly server_id: string;
  readonly server_public_key: string;
  readonly relay: string;
  readonly state: AccountPcState;
  readonly startedAt: number;
  readonly at: number;
}

const VALID_ACCOUNT_PC_STATES = new Set<AccountPcState>(["ready", "outdated", "offline", "unreachable"]);

function targetTuple(pc: Pick<AccountPcEntry, "server_public_key" | "relay">): string {
  return `${pc.server_public_key}\n${pc.relay}`;
}

/** The PC's server needs the verified route, not this device's account directory observations. */
function pairingTarget({ server_id, server_public_key, relay, name }: AccountPcEntry): AccountPcEntry {
  return { server_id, server_public_key, relay, name };
}

function isValidSharedUpdate(value: unknown): value is SharedPcStateUpdate {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.scope === "string"
    && typeof candidate.server_id === "string"
    && typeof candidate.server_public_key === "string"
    && typeof candidate.relay === "string"
    && typeof candidate.startedAt === "number" && Number.isFinite(candidate.startedAt)
    && typeof candidate.at === "number" && Number.isFinite(candidate.at)
    && typeof candidate.state === "string" && VALID_ACCOUNT_PC_STATES.has(candidate.state as AccountPcState);
}

function retryStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {}
  return null;
}

function readRetryWindow(key: string): RetryWindow | null {
  try {
    const raw = retryStorage()?.getItem(key) ?? null;
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { at?: unknown; count?: unknown; pcs?: unknown };
    if (typeof parsed.at !== "number" || !Number.isFinite(parsed.at) || typeof parsed.count !== "number" || !Number.isFinite(parsed.count)) return null;
    const pcs: Record<string, number> = {};
    if (typeof parsed.pcs === "object" && parsed.pcs !== null) {
      for (const [id, until] of Object.entries(parsed.pcs as Record<string, unknown>)) {
        if (typeof until === "number" && Number.isFinite(until)) pcs[id] = until;
      }
    }
    return { at: parsed.at, count: parsed.count, pcs };
  } catch {
    return null;
  }
}

/**
 * Claims automatic focus retries from a per-PC shared window so multiple open tabs viewing the same PC share one
 * `MAX_RETRIES_PER_ROUND` / `ACCOUNT_PC_RETRY_GAP_MS` budget instead of multiplying relay connections.
 */
function claimSharedRetries(own: string | undefined, now: number, candidates: readonly string[]): string[] {
  if (candidates.length === 0) return [];
  const key = `ovis-account-pc-retry:${own ?? "local"}`;
  const prev = readRetryWindow(key);
  const active = prev !== null && now - prev.at < ACCOUNT_PC_RETRY_GAP_MS;
  const used = active ? prev.count : 0;
  const available = Math.max(0, MAX_RETRIES_PER_ROUND - used);
  if (available <= 0) return [];
  const pcs: Record<string, number> = {};
  if (prev !== null) {
    for (const [id, until] of Object.entries(prev.pcs)) if (until > now) pcs[id] = until;
  }
  const picked = candidates.filter((id) => (pcs[id] ?? -Infinity) <= now).slice(0, available);
  if (picked.length === 0) return [];
  for (const id of picked) pcs[id] = now + ACCOUNT_PC_RETRY_GAP_MS;
  try {
    retryStorage()?.setItem(key, JSON.stringify({ at: active ? prev.at : now, count: used + picked.length, pcs }));
  } catch { /* no storage: per-tab retry cap still applies */ }
  return picked;
}

function publishSharedState(update: SharedPcStateUpdate): void {
  try {
    const EventCtor = (window as unknown as { CustomEvent?: typeof CustomEvent }).CustomEvent ?? CustomEvent;
    window.dispatchEvent(new EventCtor<SharedPcStateUpdate>(ACCOUNT_PC_STATE_EVENT, { detail: update }));
  } catch {}
  if (typeof BroadcastChannel === "function") {
    try {
      const channel = new BroadcastChannel(ACCOUNT_PC_STATE_CHANNEL);
      channel.postMessage(update);
      channel.close();
    } catch {}
  }
}

/** one listing of one account on this PC: the PCs asked so far, target freshness guards, invalid PCs, and bounded retry state */
type Round = {
  asked: Set<string>;
  targets: Map<string, { readonly tuple: string; readonly minStartedAt: number; lastAcceptedStartedAt: number }>;
  invalid: Set<string>;
  failed: Set<string>;
  deferred: Set<string>;
  retryAfter: Map<string, number>;
  deferredTimer: ReturnType<typeof setTimeout> | undefined;
  deferredAt: number;
  lastRetryAt: number;
  queue: AccountPcEntry[];
  running: number;
  scope: string | null;
};

const emptyRound = (scope: string | null = null): Round => ({
  asked: new Set(), targets: new Map(), invalid: new Set(), failed: new Set(), deferred: new Set(),
  retryAfter: new Map(), deferredTimer: undefined, deferredAt: Infinity,
  lastRetryAt: -Infinity, queue: [], running: 0, scope,
});

function clearDeferredTimer(round: Round): void {
  if (round.deferredTimer !== undefined) {
    clearTimeout(round.deferredTimer);
    round.deferredTimer = undefined;
    round.deferredAt = Infinity;
  }
}

/** an Add under way: `waiting` once that PC took the request and checks this PC's admission with the account */
export type Pairing = { server_id: string; waiting: boolean; abort: AbortController };

/** A PC's answer and when it arrived (Date.now()): each answer, the same word as before or not, has its own time. */
export interface AccountPcAnswer { readonly state: AccountPcState; readonly at: number }

/** The account's other PCs as the sidebar uses them: which would pair, and Add, which pairs one with nothing to approve. */
export interface AccountPcs {
  /** the account's PCs but this one; null until read, when not signed in, or when this PC will not check them */
  pcs: readonly AccountPcRow[] | null;
  /** what the PC answered when asked whether it would pair; undefined while it is asked */
  stateOf(serverId: string): AccountPcState | undefined;
  pairing: Pairing | null;
  /** `code`: the server's refusal (ApiError.code), absent for one this page decided; `signIn`: nothing was asked, as this page was not signed in to the account */
  failure: AccountPcFailure | null;
  add(pc: AccountPcEntry): Promise<void>;
}

type AccountPcFailure = { server_id: string; message: string; code?: string; signIn?: true };

/** What a row says of an add that failed, in the page's language: the PC's server says it in English only. */
function failureWords(error: unknown, t: ReturnType<typeof useT>): string {
  switch (error instanceof ApiError ? error.code : null) {
    case "account_pc_refused": return t("That PC did not take the request. Check account access and the Ovis version on that PC.");
    case "account_pc_declined": return t("Not approved");
    case "account_pc_unanswered": return t("That PC did not respond in time. Try again.");
    case "account_pc_outdated": return t("Update Ovis on that PC");
    case "account_pc_offline": return t("Can't reach the PC");
    case null:
    default: return t("That PC could not be added. Try again.");
  }
}

/**
 * `enabled` gates the directory read. With `canCheck`, each eligible peer is asked whether it would pair, so a
 * PC slow to answer (offline) holds no other row on Checking…. Add uses the page's sign-in to admit this PC's key,
 * then hands the paired PC to `onAdded`. With `expect`, only that account's PCs are kept, and a press asks nothing once this page
 * is signed in to another account or none. Reading the directory doesn't need this PC's relay; losing permission to
 * check ends a pairing under way without losing the directory.
 */
export function useAccountPcs({ machines, source, enabled = true, canCheck = enabled, expect, refresh = 0, browser = false, onAdded }: { browser?: BrowserMode; machines: readonly Machine[]; source?: AccountPcsSource; enabled?: boolean; canCheck?: boolean; expect?: string; /** bumped to read the list again (a window that came back), with a pairing under way kept */ refresh?: number; onAdded: (machine: Machine) => void }): AccountPcs & { browserSignInId: string | null | undefined; directory: readonly ListedAccountPc[]; answerOf(serverId: string): AccountPcAnswer | undefined } {
  const t = useT();
  const account = useRef<AccountPcsSource | null>(null);
  account.current ??= source ?? signedInAccount();
  const [pcs, setPcs] = useState<readonly AccountPcRow[] | null>(null);
  const [changes, setChanges] = useState(0);
  const [deferredTick, setDeferredTick] = useState(0);
  useEffect(() => {
    const changed = () => setChanges((count) => count + 1);
    window.addEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
    return () => { window.removeEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed); };
  }, []);
  const [states, setStates] = useState<ReadonlyMap<string, AccountPcAnswer>>(new Map());
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [failure, setFailure] = useState<AccountPcFailure | null>(null);
  const own = machines.find((machine) => machine.kind === "local")?.server_id;
  const ownRef = useRef(own);
  ownRef.current = own;
  const listed = useRef<Round>(emptyRound());
  // closing the list cancels a comparison under way: that PC's server ends it, and nothing is kept
  const running = useRef<AbortController | null>(null);
  // monotonic ask token so a late answer for a removed or replaced entry can never collide with a newer check
  const askSeq = useRef(0);
  const asks = useRef(new Map<string, number>());
  const nextAsk = (serverId: string): number => {
    const ask = ++askSeq.current;
    asks.current.set(serverId, ask);
    return ask;
  };
  const rearmDeferred = (round: Round, now: number): void => {
    if (listed.current !== round) return;
    if (round.deferred.size === 0) {
      clearDeferredTimer(round);
      return;
    }
    let earliest = Infinity;
    for (const id of round.deferred) {
      const at = round.retryAfter.get(id) ?? now + ACCOUNT_PC_RETRY_GAP_MS;
      earliest = Math.min(earliest, at > now ? at : now + ACCOUNT_PC_RETRY_GAP_MS);
    }
    if (Number.isFinite(earliest)) scheduleDeferred(round, earliest);
  };
  const claimDeferredNow = (round: Round, now: number): void => {
    const readyDeferred = [...round.deferred].filter((id) => (round.retryAfter.get(id) ?? -Infinity) <= now);
    if (readyDeferred.length > 0) {
      const due = claimSharedRetries(ownRef.current, now, readyDeferred);
      if (due.length > 0) {
        round.lastRetryAt = now;
        for (const id of due) {
          round.deferred.delete(id);
          round.asked.delete(id);
          round.failed.delete(id);
          round.retryAfter.delete(id);
        }
        setDeferredTick((count) => count + 1);
      }
    }
    rearmDeferred(round, now);
  };
  const scheduleDeferred = (round: Round, runAt: number): void => {
    if (listed.current !== round) return;
    if (round.deferredTimer !== undefined && round.deferredAt <= runAt) return;
    clearDeferredTimer(round);
    const delay = Math.max(1, Math.min(ACCOUNT_PC_RETRY_GAP_MS, runAt - Date.now()));
    round.deferredAt = Date.now() + delay;
    round.deferredTimer = setTimeout(() => {
      round.deferredTimer = undefined;
      round.deferredAt = Infinity;
      if (listed.current !== round) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      claimDeferredNow(round, Date.now());
    }, delay);
  };
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisible = (): void => {
      if (document.visibilityState === "hidden") return;
      const round = listed.current;
      if (round.deferred.size === 0 || round.deferredTimer !== undefined) return;
      const now = Date.now();
      if (now - round.lastRetryAt >= ACCOUNT_PC_RETRY_GAP_MS) claimDeferredNow(round, now);
      else rearmDeferred(round, now);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  useEffect(() => {
    const applyShared = (raw: unknown): void => {
      if (!isValidSharedUpdate(raw)) return;
      const update = raw;
      const round = listed.current;
      if (round.scope !== update.scope || !round.asked.has(update.server_id)) return;
      const target = round.targets.get(update.server_id);
      if (target === undefined || target.tuple !== targetTuple(update)) return;
      // Reject delayed shared results started at or before this tab listed/re-added the target or accepted a newer check.
      if (update.startedAt <= target.minStartedAt || update.startedAt <= target.lastAcceptedStartedAt) return;
      target.lastAcceptedStartedAt = update.startedAt;
      round.deferred.delete(update.server_id);
      if (round.deferred.size === 0) clearDeferredTimer(round);
      if (update.state !== "ready") {
        // Re-insert at the end so non-ready PCs (offline, unreachable, outdated) rotate evenly across tabs.
        round.failed.delete(update.server_id);
        round.failed.add(update.server_id);
        round.retryAfter.set(update.server_id, update.at + ACCOUNT_PC_RETRY_GAP_MS);
      } else {
        round.failed.delete(update.server_id);
        round.retryAfter.delete(update.server_id);
      }
      setStates((current) => new Map(current).set(update.server_id, { state: update.state, at: update.at }));
    };
    const onWindow = (event: Event): void => applyShared((event as CustomEvent<unknown>).detail);
    window.addEventListener(ACCOUNT_PC_STATE_EVENT, onWindow);
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel === "function") {
      try {
        channel = new BroadcastChannel(ACCOUNT_PC_STATE_CHANNEL);
        channel.onmessage = (event: MessageEvent<unknown>) => applyShared(event.data);
      } catch { channel = null; }
    }
    return () => {
      window.removeEventListener(ACCOUNT_PC_STATE_EVENT, onWindow);
      channel?.close();
    };
  }, []);
  const [listing, setListing] = useState<AccountListing | null>(null);
  useEffect(() => {
    if (!enabled) { setListing(null); return; }
    let live = true;
    account.current!.list("directory", browser).then(read => { if (live) setListing(read); }, (error: unknown) => {
      console.warn("Ovis: the account's PCs could not be read", error instanceof Error ? error.name : error);
      // A failed refresh says nothing about a live device session. A sign-out or a different
      // account still clears it, as does a successful directory read without the PC.
      if (live) setListing(previous => browser && previous?.account === expect && !(error instanceof SignedOutError) ? previous : null);
    });
    return () => { live = false; };
  }, [enabled, expect, refresh, changes, browser]);
  const read = enabled && (expect === undefined || listing?.account === expect) ? listing : null;
  useEffect(() => {
    if (!canCheck || (expect !== undefined && own === undefined)) {
      running.current?.abort();
      setFailure(null);
      setPairing(null);
      setPcs(null);
      asks.current.clear();
      clearDeferredTimer(listed.current);
      listed.current = emptyRound();
    } else if (read === null) {
      // A directory read that failed doesn't cancel a pairing already under way.
      setPcs(null);
    } else {
      // a refresh of the same account keeps what each PC said and asks only the ones newly listed; another account,
      // or the list coming back after it was off, starts over
      const scope = `${own}\n${read.account}`;
      const now = Date.now();
      const visible = read.pcs.filter((pc): pc is AccountPcRow => pc.server_id !== own && "server_public_key" in pc);
      if (listed.current.scope !== scope) {
        asks.current.clear();
        clearDeferredTimer(listed.current);
        const fresh = emptyRound(scope);
        for (const pc of visible) fresh.targets.set(pc.server_id, { tuple: targetTuple(pc), minStartedAt: now, lastAcceptedStartedAt: -Infinity });
        listed.current = fresh;
        setStates(new Map());
      } else {
        const round = listed.current;
        const present = new Set(visible.map((pc) => pc.server_id));
        const resetIds = new Set<string>();
        // Reconcile all per-PC state against the current listing so removed PCs drop out of the queue, discard late
        // answers, and get a fresh check if re-added later.
        round.queue = round.queue.filter((pc) => present.has(pc.server_id));
        for (const id of [...round.asked]) if (!present.has(id)) round.asked.delete(id);
        for (const id of [...round.targets.keys()]) if (!present.has(id)) round.targets.delete(id);
        for (const id of [...round.invalid]) if (!present.has(id)) round.invalid.delete(id);
        for (const id of [...round.deferred]) if (!present.has(id)) round.deferred.delete(id);
        for (const id of [...round.failed]) if (!present.has(id)) { round.failed.delete(id); round.retryAfter.delete(id); }
        for (const id of [...asks.current.keys()]) if (!present.has(id)) asks.current.delete(id);
        for (const pc of visible) {
          const tuple = targetTuple(pc);
          const existing = round.targets.get(pc.server_id);
          if (existing === undefined || existing.tuple !== tuple) {
            if (existing !== undefined) {
              round.queue = round.queue.filter((entry) => entry.server_id !== pc.server_id);
              round.asked.delete(pc.server_id);
              round.invalid.delete(pc.server_id);
              round.deferred.delete(pc.server_id);
              round.failed.delete(pc.server_id);
              round.retryAfter.delete(pc.server_id);
              asks.current.delete(pc.server_id);
              resetIds.add(pc.server_id);
            }
            round.targets.set(pc.server_id, { tuple, minStartedAt: now, lastAcceptedStartedAt: -Infinity });
          }
        }
        if (round.deferred.size === 0) clearDeferredTimer(round);
        setStates((current) => {
          let pruned = false;
          for (const id of current.keys()) if (!present.has(id) || resetIds.has(id)) { pruned = true; break; }
          if (!pruned) return current;
          const next = new Map(current);
          for (const id of next.keys()) if (!present.has(id) || resetIds.has(id)) next.delete(id);
          return next;
        });
        // Bounded focus retry: prioritize never-probed deferred PCs before already-probed non-ready PCs, sharing the minute budget across tabs.
        if (now - round.lastRetryAt >= ACCOUNT_PC_RETRY_GAP_MS) {
          const candidates = [
            ...[...round.deferred].filter((id) => (round.retryAfter.get(id) ?? -Infinity) <= now),
            ...[...round.failed].filter((id) => !round.deferred.has(id) && (round.retryAfter.get(id) ?? -Infinity) <= now),
          ];
          const due = claimSharedRetries(own, now, candidates);
          if (due.length > 0) {
            round.lastRetryAt = now;
            for (const id of due) {
              round.deferred.delete(id);
              round.asked.delete(id);
              round.failed.delete(id);
              round.retryAfter.delete(id);
            }
          }
        }
        // Re-arm the deferred timer for any remaining deferred PCs (e.g. a timer fired while hidden, more deferred PCs
        // remain than one retry batch, or another tab spent the shared retry budget).
        if (typeof document === "undefined" || document.visibilityState !== "hidden") {
          rearmDeferred(round, now);
        }
      }
      const round = listed.current;
      setPcs(visible.filter((pc) => !round.invalid.has(pc.server_id)));
    }
  }, [own, canCheck, read, expect]);
  const drainChecks = (round: Round): void => {
    while (listed.current === round && round.running < MAX_CHECKS_AT_ONCE && round.queue.length > 0) {
      const pc = round.queue.shift()!;
      if (!round.asked.has(pc.server_id)) continue;
      const tuple = targetTuple(pc);
      const startedAt = Date.now();
      round.running += 1;
      const ask = nextAsk(pc.server_id);
      checkAccountPcs([pairingTarget(pc)]).then(({ pcs: [checked] }) => {
        if (listed.current !== round || asks.current.get(pc.server_id) !== ask || checked === undefined) return;
        const target = round.targets.get(pc.server_id);
        if (target === undefined || target.tuple !== tuple || startedAt < target.lastAcceptedStartedAt) return;
        const at = Date.now();
        if (typeof checked.retry_after_ms === "number" && Number.isFinite(checked.retry_after_ms) && checked.retry_after_ms > 0) {
          // Server deferred this check because its per-minute relay budget is full: schedule automatic retry once
          // a slot reopens instead of falsely stranding an online PC on unreachable.
          const retryAt = at + Math.min(ACCOUNT_PC_RETRY_GAP_MS, Math.max(1, checked.retry_after_ms));
          round.deferred.add(pc.server_id);
          round.failed.delete(pc.server_id);
          round.failed.add(pc.server_id);
          round.retryAfter.set(pc.server_id, retryAt);
          scheduleDeferred(round, retryAt);
          return;
        }
        round.deferred.delete(pc.server_id);
        target.lastAcceptedStartedAt = startedAt;
        if (checked.state !== "ready") {
          round.failed.delete(pc.server_id);
          round.failed.add(pc.server_id);
          round.retryAfter.set(pc.server_id, at + ACCOUNT_PC_RETRY_GAP_MS);
        } else {
          round.failed.delete(pc.server_id);
          round.retryAfter.delete(pc.server_id);
        }
        setStates((current) => new Map(current).set(checked.server_id, { state: checked.state, at }));
        if (round.scope !== null) publishSharedState({ scope: round.scope, server_id: checked.server_id, server_public_key: pc.server_public_key, relay: pc.relay, state: checked.state, startedAt, at });
      }, (error: unknown) => {
        // a newer ask of this PC (a later look) has the say: an older one failing changes nothing
        if (listed.current !== round || asks.current.get(pc.server_id) !== ask) return;
        const target = round.targets.get(pc.server_id);
        if (target === undefined || target.tuple !== tuple || startedAt < target.lastAcceptedStartedAt) return;
        // an entry this PC cannot use (its relay not a wss: origin, its ID not its key's) stays out of this round's list, also after a refresh reads it again
        if (error instanceof ApiError && error.code === "account_pc_invalid") {
          round.invalid.add(pc.server_id);
          setPcs((current) => current?.filter((entry) => entry.server_id !== pc.server_id) ?? null);
          return;
        }
        console.warn("Ovis: the account's PCs could not be checked", error instanceof Error ? error.name : error);
        // a window this PC will not answer (owner_only, read_only) gets no list rather than rows that say Checking… for good
        if (error instanceof ApiError && (error.code === "owner_only" || error.code === "read_only")) {
          asks.current.clear();
          clearDeferredTimer(listed.current);
          listed.current = emptyRound();
          setPcs(null);
          return;
        }
        // anything else kept that PC's answer away (nothing says it is off): its row says so, and the others stay. It is
        // asked again on a later cooled-down refresh, never because the roster changed
        const at = Date.now();
        round.deferred.delete(pc.server_id);
        target.lastAcceptedStartedAt = startedAt;
        round.failed.delete(pc.server_id);
        round.failed.add(pc.server_id);
        round.retryAfter.set(pc.server_id, at + ACCOUNT_PC_RETRY_GAP_MS);
        setStates((current) => new Map(current).set(pc.server_id, { state: "unreachable", at }));
        if (round.scope !== null) publishSharedState({ scope: round.scope, server_id: pc.server_id, server_public_key: pc.server_public_key, relay: pc.relay, state: "unreachable", startedAt, at });
      }).finally(() => {
        round.running -= 1;
        drainChecks(round);
      });
    }
  };
  const check = (pc: AccountPcEntry, round: Round): void => {
    round.asked.add(pc.server_id);
    round.queue.push(pc);
    drainChecks(round);
  };
  useEffect(() => {
    if (!canCheck || pcs === null) return;
    const round = listed.current;
    // Presence is checked even for a PC already registered here. Only the Add action depends on the roster.
    for (const pc of pcs) if (round.targets.get(pc.server_id)?.tuple === targetTuple(pc) && !round.asked.has(pc.server_id)) check(pc, round);
  }, [canCheck, pcs, deferredTick]);
  useEffect(() => () => { clearDeferredTimer(listed.current); listed.current = emptyRound(); }, []);
  useEffect(() => () => running.current?.abort(), []);
  /** this page is still signed in to the account the list was read for */
  const stillOurs = async (): Promise<boolean> => expect === undefined || await account.current!.account() === expect;

  const add = async (pc: AccountPcEntry): Promise<void> => {
    if (!canCheck) return;
    const startedRound = listed.current;
    const startedTuple = targetTuple(pc);
    const startedTarget = startedRound.targets.get(pc.server_id);
    const addStartedAt = Date.now();
    const abort = new AbortController();
    running.current = abort;
    setFailure(null);
    setPairing({ server_id: pc.server_id, waiting: false, abort });
    try {
      // signed out, or into another account, since the list was read: nothing is asked of that PC
      if (!await stillOurs()) {
        if (!abort.signal.aborted) { setPairing(null); setFailure({ server_id: pc.server_id, message: t("Sign in again"), signIn: true }); }
        return;
      }
      abort.signal.throwIfAborted();
      const { ticket, key, label } = await startAccountPc(pairingTarget(pc));
      abort.signal.throwIfAborted();
      await account.current!.admit(pc.server_id, label, key);
      const machine = await pairAccountPc(ticket, () => setPairing((current) => current?.abort === abort ? { ...current, waiting: true } : current), abort.signal);
      if (running.current === abort) running.current = null;
      setPairing(null);
      // added again: a removal of it on this device ends (removedPcs)
      clearPcRemoved(pc.server_id);
      onAdded(machine);
    } catch (error) {
      if (running.current === abort) running.current = null;
      if (abort.signal.aborted) return;
      setPairing(null);
      // another window's sidebar is adding that PC now: nothing failed here, and the
      // roster shows it added once that one ends
      if (error instanceof ApiError && error.code === "account_pc_busy") return;
      // Require the exact target object captured at Add start so a late error after the row was removed and re-added
      // (even with the same tuple) or changed relays never corrupts the new row's status or failure message.
      const currentTarget = listed.current === startedRound ? startedRound.targets.get(pc.server_id) : undefined;
      const sameTarget = startedTarget !== undefined && currentTarget === startedTarget && currentTarget.tuple === startedTuple;
      if (error instanceof ApiError && error.code === "account_pc_throttled") {
        if (sameTarget) {
          const now = Date.now();
          const waitMs = error.retryAfterMs !== null && Number.isFinite(error.retryAfterMs) && error.retryAfterMs > 0
            ? error.retryAfterMs
            : ACCOUNT_PC_RETRY_GAP_MS;
          const retryAt = now + Math.min(ACCOUNT_PC_RETRY_GAP_MS, Math.max(1, waitMs));
          currentTarget.lastAcceptedStartedAt = Math.max(currentTarget.lastAcceptedStartedAt, addStartedAt, now);
          nextAsk(pc.server_id);
          startedRound.asked.add(pc.server_id);
          startedRound.deferred.add(pc.server_id);
          startedRound.failed.delete(pc.server_id);
          startedRound.failed.add(pc.server_id);
          startedRound.retryAfter.set(pc.server_id, retryAt);
          setStates((current) => {
            if (!current.has(pc.server_id)) return current;
            const next = new Map(current);
            next.delete(pc.server_id);
            return next;
          });
          scheduleDeferred(startedRound, retryAt);
        }
        return;
      }
      if (!sameTarget && startedTarget !== undefined) return;
      if (error instanceof ApiError && error.code === "account_pc_outdated") {
        if (sameTarget) {
          const now = Date.now();
          currentTarget.lastAcceptedStartedAt = Math.max(currentTarget.lastAcceptedStartedAt, addStartedAt, now);
          nextAsk(pc.server_id);
          startedRound.deferred.delete(pc.server_id);
          startedRound.failed.delete(pc.server_id);
          startedRound.failed.add(pc.server_id);
          startedRound.retryAfter.set(pc.server_id, now + ACCOUNT_PC_RETRY_GAP_MS);
          setStates((current) => new Map(current).set(pc.server_id, { state: "outdated", at: now }));
        }
      }
      // the page's sign-in went (or is another account's) on the way: the row asks to sign in again, and is tried once it is
      if (error instanceof SignedOutError) { setFailure({ server_id: pc.server_id, message: t("Sign in again"), signIn: true }); return; }
      setFailure({ server_id: pc.server_id, message: failureWords(error, t), ...(error instanceof ApiError && error.code !== null ? { code: error.code } : {}) });
    }
  };
  const answerOf = (serverId: string) => canCheck ? states.get(serverId) : undefined;
  return { browserSignInId: read?.browserSignInId, directory: read?.pcs ?? [], pcs, stateOf: (serverId) => answerOf(serverId)?.state, answerOf, pairing, failure, add };
}

/** The page's one account-PC read. No PC is asked until this page is signed in and its own relay belongs to that account. */
export function usePageAccountCheck(machines: readonly Machine[], onAdded: (machine: Machine) => void, watching: boolean, supplied?: AccountPcsSource, browser = false) {
  const [source] = useState(() => supplied ?? signedInAccount());
  const asking = machines.find(machine => machine.kind === "local")?.server_id;
  const mayAsk = !watching && asking !== undefined;
  const [mine, setMine] = useState<string | null>(null);
  // the sign-in this page keeps, read again when the window comes back (a sign-in finishes on the account's page in
  // another tab)
  const [reads, refreshAccount] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    // a tab switch fires focus and visibilitychange together: one return is one read
    let away = false;
    const left = () => { away = true; };
    const again = () => {
      if (document.hidden) { away = true; return; }
      if (!away) return;
      away = false;
      refreshAccount();
    };
    window.addEventListener("blur", left);
    window.addEventListener("focus", again);
    window.addEventListener(ACCOUNT_SESSION_EVENT, refreshAccount);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("blur", left);
      window.removeEventListener("focus", again);
      window.removeEventListener(ACCOUNT_SESSION_EVENT, refreshAccount);
      document.removeEventListener("visibilitychange", again);
    };
  }, []);
  useEffect(() => {
    let live = true;
    source.account().then((read) => { if (live) setMine(read); }, () => { if (live) setMine(null); });
    return () => { live = false; };
  }, [reads, source]);
  const [joinedAccount, setJoined] = useState<string | null>(null);
  const [autoLink, setAutoLink] = useState(false);
  const [appOrigin, setAppOrigin] = useState<string | null>(null);
  const redirect = useOwnWindowRedirect(browser && mayAsk && !autoLink);
  useEffect(() => {
    if (mine === null || !mayAsk) { setJoined(null); return; }
    let live = true;
    Promise.all([fetchRelay(), pcAccountStatus(apiFetch)]).then(([relay, pc]) => {
      if (!live) return;
      setAutoLink(relay.sidebar_auto_link_account_pcs === true);
      try { setAppOrigin(relayEndpoint(relay.app, "https:")); } catch { setAppOrigin(null); }
      // the relay off or blocked, or this PC in another account, ends checking (and a pairing under way); a relay still
      // reconnecting (a PC waking up) leaves it as it was
      if (relay.blocked !== null || relay.phase === "off" || pc.account !== mine) setJoined(null);
      else if (relay.phase === "online") setJoined(mine);
    // a read that failed says nothing of the relay or the account: what was known stays, and a pairing under way with it
    }, () => undefined);
    return () => { live = false; };
  }, [mine, mayAsk, reads]);
  const joined = mayAsk && mine !== null && mine === joinedAccount;
  const mode = browser && mayAsk && !autoLink ? (redirect ? "local" : "remote") : false;
  const pcs = useAccountPcs({ machines, source, enabled: mine !== null && (!mode || redirect !== undefined), canCheck: joined, browser: mode, ...(mine === null ? {} : { expect: mine }), refresh: reads, onAdded });
  const hostedApp = joined && mode && pcs.browserSignInId === null ? appOrigin : null;
  const accountCheck = mine === null ? null : { account: mine, joined, reads, autoLink, pcs, source, asking: asking ?? "", hostedApp };
  return { accountCheck, refreshAccount };
}
