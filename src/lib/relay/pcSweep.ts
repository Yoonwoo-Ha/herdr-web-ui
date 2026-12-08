/** Probe results never imply account or version state. A sweep a minute while the list is shown, at most CHECK_PCS PCs each. */
import { hintedRelays, relayCandidates } from "../../../shared/relay-regions.ts";
import { checkPc, sweepOf, targetRouteKey } from "./pcStatus.ts";
import type { PcFinding, PcStatus, ProbeTarget } from "./pcStatus.ts";
import type { RelayDevice } from "../../../shared/relay-device.ts";
import type { RelayDeviceStore } from "./device.ts";
import type { RelaySocket } from "./channel.ts";
import { OFFLINE_AFTER_MS } from "../account/myPcs.ts";
import { keyIdOf } from "./shellState.ts";
import { PC_RECHECK_MS as CHECK_GAP_MS, pcProbeWait, probeInSight } from "./pcHub.ts";
import { keepFinding, keptFinding, onKeptPcFacts } from "./keptPcFacts.ts";
export { PC_RECHECK_MS as CHECK_GAP_MS } from "./pcHub.ts";

const CHECK_PCS = 8;
const CHECK_AT_ONCE = 2;
const CHECK_KEY = "ovis-pc-check-at";
const CHECK_CURSOR_KEY = "ovis-pc-check-cursor";
/** "<stamp> <the stamp before it>": a stamp its sweep handed back, read as the one before it while no tab stamped since */
const CHECK_RETURNED_KEY = "ovis-pc-check-returned";

function localStorageGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function localStorageSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch {}
}
/** when the last sweep of any tab began, a stamp handed back read as the one before it */
function stampedAt(): number {
  const stamp = localStorageGet(CHECK_KEY);
  const [returned, before] = localStorageGet(CHECK_RETURNED_KEY)?.split(" ") ?? [];
  const at = Number((stamp !== null && returned === stamp ? before : stamp) || NaN);
  return Number.isFinite(at) ? at : -Infinity;
}

/**
 * A sweep's place in the minute, stamped before its work starts (the relay's limit counts each connection as it opens).
 * One that opened none when its view stopped or its page went is handed back, so the next page sweeps at once: the
 * stamp is never taken off (another tab may have stamped since), it is marked handed back. The cursor moves on when
 * the sweep's first check starts.
 */
interface Ticket { readonly at: number; readonly before: number; cursor: number | null; opened: boolean; handedBack: boolean }

/** Ownership metadata for a directory-derived check passed to `checkOne`. */
export interface CheckOneExtra {
  readonly owner: string | null;
  readonly stillListed?: () => boolean;
  /** Current eligible replacement target for the same PC & owner if its directory relay/key changed mid-flight. */
  readonly replacement?: () => ProbeTarget | undefined;
}

const MAX_DIR_REPLACEMENTS = 2;

interface ExtraOwnership {
  readonly owner: string | null;
  readonly checkTargets: boolean;
  readonly stillListed?: () => boolean;
  readonly replacement?: () => ProbeTarget | undefined;
  readonly replacementsLeft?: number;
}

const sameDirectoryTarget = (a: ProbeTarget, b: ProbeTarget): boolean =>
  a.server_id === b.server_id && a.server_public_key === b.server_public_key && a.relay === b.relay;

type StatusOrigin =
  | { readonly kind: "saved"; readonly baseDevice: ProbeTarget; readonly routeKey: string; readonly probedRelays: readonly string[] }
  | { readonly kind: "directory"; readonly owner: string | null; readonly routeKey: string; readonly device: ProbeTarget; readonly checkTargets: boolean; readonly stillListed?: () => boolean };

/**
 * Eligible Ovis directory relay hint for a saved pairing that has no authenticated AUTH_OK relay list yet.
 * Returns undefined when `savedRelays` is already present, when either relay is self-hosted, or when the hint
 * is already covered by `relayCandidates([savedRelay], undefined)`.
 */
export function directoryRelayHint(savedRelay: string, savedRelays: readonly string[] | undefined, directoryRelay: string | undefined): string | undefined {
  if (directoryRelay === undefined || (savedRelays !== undefined && savedRelays.length > 0)) return undefined;
  if (hintedRelays(savedRelay, [directoryRelay]) === undefined) return undefined;
  return relayCandidates([savedRelay], undefined).includes(directoryRelay) ? undefined : directoryRelay;
}

interface QueuedCheck {
  readonly device: ProbeTarget;
  readonly baseDevice?: ProbeTarget;
  readonly before: PcFinding | undefined;
  readonly settled: ReturnType<typeof Promise.withResolvers<void>>;
  /** Resolves only after this probe and any chained directory or saved-hint replacement probes finish (awaited by checkOne). */
  readonly finalSettled: ReturnType<typeof Promise.withResolvers<void>>;
  readonly ticket?: Ticket;
  readonly extra?: ExtraOwnership;
  /** Remaining replacement probes for a saved pairing when the directory supplies a new relay hint mid-flight. */
  readonly savedReplacementsLeft?: number;
}

function rotateTargets<T>(targets: readonly T[], cursor: number, max: number): T[] {
  if (max <= 0 || targets.length === 0) return [];
  const start = targets.length > max && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor % targets.length : 0;
  return [...targets.slice(start), ...targets.slice(0, start)].slice(0, max);
}

/**
 * `pauseOutOfSight`: a view that is out of sight starts no queued check (the sidebar's list, ShellPcs.tsx) and goes on
 * from its queue on its next check; the front page's list keeps draining its queue while another screen is up, as before.
 * `extraTargets`: verified account PCs not paired on this device (and directory relay hints for saved Ovis-relay pairings).
 * `extraOwner`: the account currently supplying `extraTargets` (null when signed out), so queued directory probes never outlive their account.
 */
export function createPcSweep(store: RelayDeviceStore, view: { readonly active: () => boolean; readonly redraw: () => void }, options: { readonly probe?: typeof checkPc; readonly directSocket?: (url: string) => RelaySocket; readonly pauseOutOfSight?: boolean; readonly extraTargets?: () => readonly ProbeTarget[]; readonly extraOwner?: () => string | null; readonly deferOnVisible?: () => boolean } = {}) {
  const pcStatus = new Map<string, PcStatus>();
  const probe = options.probe ?? checkPc;
  const directSocket = options.directSocket;
  const sockets = { relay: (url: string) => new WebSocket(url), ...(directSocket ? { direct: directSocket } : {}) };
  let lastCheck = -Infinity;
  /** the last sweep's ticket while none of its checks has started, heard of by `pagehide` meanwhile */
  let unused: Ticket | null = null;
  let deferred: ReturnType<typeof setTimeout> | undefined;
  let sweeping: Promise<void> | undefined;
  const queue: QueuedCheck[] = [];
  /** each PC's latest check queued or under way, until it settles: a matching check asked for meanwhile waits for that one */
  const running = new Map<string, QueuedCheck>();
  /** the newest enqueued entry per server_id so a superseded stale probe never overwrites or clears a replacement */
  const latest = new Map<string, QueuedCheck>();
  /**
   * Asks so far (a check asked for, or a store read begun for one), and each PC's newest ask with the check it queued:
   * a store read answers only for PCs no later ask queued a check of while it read (a Check again on the PC's new route
   * meanwhile), and a caller it gives way to follows that check (and what replaces it) instead. A check counts as the
   * ask it came from, not as the moment it was queued: a store read's own as the read's, a follow-up of an older check
   * (a relay hint, a directory replacement, both on the pairing that check read) as that check's. So neither a read
   * begun earlier that lands first nor a follow-up of one makes a later ask's read look stale.
   */
  let asks = 0;
  const askOf = new Map<string, { readonly ask: number; readonly entry: QueuedCheck }>();
  const askedSince = (serverId: string, ask: number): boolean => (askOf.get(serverId)?.ask ?? 0) > ask;
  const queuedFor = (entry: QueuedCheck, ask: number): QueuedCheck => {
    askOf.set(entry.device.server_id, { ask, entry });
    return entry;
  };
  /** A follow-up of the PC's newest check: queued as that check's ask. */
  const followUp = (serverId: string, queue: () => QueuedCheck): QueuedCheck => {
    const ask = askOf.get(serverId)?.ask ?? 0;
    return queuedFor(queue(), ask);
  };
  /** entries whose finalSettled has been chained to a same-owner replacement probe */
  const chainedFinal = new WeakSet<QueuedCheck>();
  /** all entries whose finalSettled has not yet resolved (ensures stop() always releases chained waiters) */
  const pendingEntries = new Set<QueuedCheck>();
  /** origin of each completed status / refusal entry so a changed route, directory relay/key, or owner never inherits old answers */
  const statusOrigin = new Map<string, StatusOrigin>();
  let workers = 0;
  /** PCs whose last check the relay turned away (a 429, a dropped socket): the next sweep checks them first */
  const refused = new Set<string>();
  /** answers past OFFLINE_AFTER_MS, which a refused check must not put back */
  const lapsed = new WeakSet<PcStatus>();
  const redraw = (): void => { if (view.active()) view.redraw(); };
  const cursorNow = (): number => Number(localStorageGet(CHECK_CURSOR_KEY) ?? "0");
  const settleEntry = (entry: QueuedCheck, respectChain = false): void => {
    entry.settled.resolve();
    if (!respectChain || !chainedFinal.has(entry)) entry.finalSettled.resolve();
  };
  const sameWaiterOwner = (prev: QueuedCheck, next: QueuedCheck): boolean => {
    if (prev.extra === undefined && next.extra === undefined) return true;
    return prev.extra !== undefined && next.extra !== undefined && prev.extra.owner === next.extra.owner;
  };
  const chainFinal = (prev: QueuedCheck, next: QueuedCheck): void => {
    if (prev === next || chainedFinal.has(prev) || !pendingEntries.has(prev) || !sameWaiterOwner(prev, next)) return;
    chainedFinal.add(prev);
    void next.finalSettled.promise.then(() => prev.finalSettled.resolve());
  };
  const sameStatusOrigin = (serverId: string, device: ProbeTarget, extra: ExtraOwnership | undefined): boolean => {
    const prev = statusOrigin.get(serverId);
    if (prev === undefined) return false;
    const routeKey = targetRouteKey(device);
    if (extra === undefined) return prev.kind === "saved" && prev.routeKey === routeKey;
    return prev.kind === "directory" && prev.owner === extra.owner && prev.routeKey === routeKey && sameDirectoryTarget(prev.device, device);
  };
  const originStillLive = (
    serverId: string,
    origin: StatusOrigin,
    owner: string | null | undefined,
    targetsFor: (id: string) => readonly ProbeTarget[] | undefined,
  ): boolean => {
    if (origin.kind === "directory") {
      if (options.extraOwner !== undefined) {
        if (owner === null || owner !== origin.owner) return false;
      }
      if (origin.checkTargets) {
        return (targetsFor(serverId) ?? []).some((target) => sameDirectoryTarget(target, origin.device));
      }
      return origin.stillListed ? origin.stillListed() : true;
    }
    if (options.extraTargets === undefined) return true;
    const hint = targetsFor(serverId)?.[0];
    const effective = withDirectoryRelay(origin.baseDevice, hint);
    if (targetRouteKey(effective) === origin.routeKey) return true;
    const nextRelays = relayCandidates([effective.relay], effective.relays);
    const shown = pcStatus.get(serverId);
    const finding = shown?.kind === "checking" ? shown.previous : shown;
    if (finding === undefined) return false;
    // A positive `answered` result remains valid when the route that answered (direct, or a relay still in the new
    // candidate set) is still valid for the pairing.
    if (finding.kind === "answered") {
      if (finding.route !== "relay" || finding.relay === undefined) return true;
      return nextRelays.includes(finding.relay);
    }
    // A conclusive `offline` ("pc") result remains valid when the new route set is a subset of the relays already
    // probed (e.g. a regional hint was withdrawn after every relay, including global, returned silent).
    if (finding.kind === "offline" && finding.reason === "pc") {
      return nextRelays.every((relay) => origin.probedRelays.includes(relay));
    }
    return false;
  };
  /** Reconciles completed statuses and refusals against the current owner, directory targets, and relay hints. */
  const pruneStale = (): void => {
    if (statusOrigin.size === 0) return;
    const owner = options.extraOwner !== undefined ? options.extraOwner() : undefined;
    let targetsById: Map<string, ProbeTarget[]> | undefined;
    const targetsFor = (serverId: string): readonly ProbeTarget[] | undefined => {
      if (options.extraTargets === undefined) return undefined;
      if (options.extraOwner !== undefined && owner === null) return undefined;
      if (targetsById === undefined) {
        targetsById = new Map();
        for (const target of options.extraTargets()) {
          const list = targetsById.get(target.server_id);
          if (list === undefined) targetsById.set(target.server_id, [target]);
          else list.push(target);
        }
      }
      return targetsById.get(serverId);
    };
    for (const [serverId, origin] of [...statusOrigin]) {
      if (originStillLive(serverId, origin, owner, targetsFor)) continue;
      statusOrigin.delete(serverId);
      refused.delete(serverId);
      const shown = pcStatus.get(serverId);
      if (shown === undefined) continue;
      if (shown.kind === "checking") {
        const active = running.get(serverId);
        if (active !== undefined && extraStillLive(active)) {
          if (shown.previous !== undefined) pcStatus.set(serverId, { kind: "checking" });
        } else {
          pcStatus.delete(serverId);
        }
      } else {
        pcStatus.delete(serverId);
      }
    }
  };

  const enqueue = (device: ProbeTarget, where: "front" | "back", ticket?: Ticket, extra?: ExtraOwnership, resetBefore = false, baseDevice?: ProbeTarget, savedReplacementsLeft?: number): QueuedCheck => {
    pruneStale();
    const prevLatest = latest.get(device.server_id);
    const preserve = !resetBefore && sameStatusOrigin(device.server_id, device, extra);
    if (!preserve) {
      refused.delete(device.server_id);
      statusOrigin.delete(device.server_id);
    }
    const shown = preserve ? pcStatus.get(device.server_id) : undefined;
    const before = shown?.kind === "checking" ? shown.previous : shown;
    const entry: QueuedCheck = {
      device,
      ...(baseDevice !== undefined ? { baseDevice } : {}),
      before,
      settled: Promise.withResolvers<void>(),
      finalSettled: Promise.withResolvers<void>(),
      ...(ticket ? { ticket } : {}),
      ...(extra ? { extra } : {}),
      ...(savedReplacementsLeft !== undefined ? { savedReplacementsLeft } : {}),
    };
    askOf.set(device.server_id, { ask: ++asks, entry });
    pendingEntries.add(entry);
    void entry.finalSettled.promise.then(() => { pendingEntries.delete(entry); });
    if (prevLatest !== undefined) chainFinal(prevLatest, entry);
    latest.set(device.server_id, entry);
    // a re-check keeps what the last one found on screen until it finishes: an off PC must not read Ready meanwhile
    pcStatus.set(device.server_id, before === undefined ? { kind: "checking" } : { kind: "checking", previous: before });
    if (where === "front") queue.unshift(entry); else queue.push(entry);
    running.set(device.server_id, entry);
    void entry.settled.promise.then(() => { if (running.get(device.server_id) === entry) running.delete(device.server_id); });
    return entry;
  };
  let stopped = false;
  /** this device's pairings by route, as last read (at the first `display`, then by each sweep): what kept findings are read for */
  let savedRoutes: ReadonlyMap<string, ProbeTarget> | null = null;
  const noteSaved = (devices: readonly RelayDevice[]): void => {
    savedRoutes = new Map(sweepOf(devices, 0, devices.length).map((device) => [device.server_id, device]));
  };
  const routes = (): Map<string, ProbeTarget> => {
    if (savedRoutes === null) {
      savedRoutes = new Map();
      void store.list().then((devices) => { if (stopped) return; noteSaved(devices); redraw(); }, () => undefined);
    }
    const all = new Map(savedRoutes);
    const signedOut = options.extraOwner !== undefined && options.extraOwner() === null;
    if (!signedOut) for (const target of options.extraTargets?.() ?? []) if (!all.has(target.server_id)) all.set(target.server_id, target);
    return all;
  };
  const stopKept = onKeptPcFacts(() => { if (!stopped) redraw(); });
  const startsNow = (): boolean => !stopped && (options.pauseOutOfSight !== true || view.active());
  /** Whether a queued directory-derived check still belongs to the signed-in account and current target tuple (id, key, relay). */
  const extraStillLive = (entry: QueuedCheck): boolean => {
    const extra = entry.extra;
    if (extra === undefined) return true;
    if (options.extraOwner !== undefined) {
      const current = options.extraOwner();
      if (current === null || current !== extra.owner) return false;
    }
    if (extra.checkTargets) {
      return (options.extraTargets?.() ?? []).some((target) => sameDirectoryTarget(target, entry.device));
    }
    return extra.stillListed ? extra.stillListed() : true;
  };
  const dropStaleExtra = (entry: QueuedCheck): void => {
    const serverId = entry.device.server_id;
    const owned = latest.get(serverId) === entry;
    if (owned) {
      latest.delete(serverId);
      refused.delete(serverId);
      statusOrigin.delete(serverId);
      pcStatus.delete(serverId);
    }
    const left = entry.extra?.replacementsLeft ?? MAX_DIR_REPLACEMENTS;
    if (owned && !stopped && entry.extra !== undefined && left > 0
      && (options.extraOwner === undefined || (options.extraOwner() !== null && options.extraOwner() === entry.extra.owner))) {
      // Directory updated this PC's relay/key while the old probe ran: schedule a check for the replacement target instead.
      const replacement = entry.extra.checkTargets
        ? (options.extraTargets?.() ?? []).find(
          (target) => target.server_id === serverId && keyIdOf(target.server_public_key) === target.server_id && !sameDirectoryTarget(target, entry.device),
        )
        : entry.extra.replacement?.();
      if (replacement !== undefined && replacement.server_id === serverId && keyIdOf(replacement.server_public_key) === replacement.server_id && !sameDirectoryTarget(replacement, entry.device)) {
        const nextExtra: ExtraOwnership = entry.extra.checkTargets
          ? { owner: entry.extra.owner, checkTargets: true, replacementsLeft: left - 1 }
          : {
            owner: entry.extra.owner,
            checkTargets: false,
            replacementsLeft: left - 1,
            ...(entry.extra.replacement ? { replacement: entry.extra.replacement } : {}),
            stillListed: () => {
              const current = entry.extra!.replacement?.();
              return current !== undefined && sameDirectoryTarget(current, replacement);
            },
          };
        const where = entry.extra.checkTargets ? "back" : "front";
        const nextEntry = followUp(serverId, () => enqueue(replacement, where, undefined, nextExtra, true));
        redraw();
        drain();
        // Always chain finalSettled so checkOne callers (including those sharing a background probe) wait for the
        // replacement relay probe to finish; background sweep tickets settle immediately.
        chainFinal(entry, nextEntry);
        if (entry.extra.checkTargets) entry.settled.resolve();
        else void nextEntry.finalSettled.promise.then(() => entry.settled.resolve());
        return;
      }
    }
    if (owned) redraw();
    settleEntry(entry, true);
  };
  /** Returns an updated saved-pairing target if the directory supplied a newly eligible relay not covered by `entry`. */
  const savedRelayReplacement = (entry: QueuedCheck): ProbeTarget | undefined => {
    if (entry.extra !== undefined || entry.baseDevice === undefined || options.extraTargets === undefined) return undefined;
    const owner = options.extraOwner?.() ?? null;
    const hint = options.extraOwner !== undefined && owner === null
      ? undefined
      : options.extraTargets().find((target) => target.server_id === entry.device.server_id);
    const updated = withDirectoryRelay(entry.baseDevice, hint);
    const prevRelays = new Set(relayCandidates([entry.device.relay], entry.device.relays));
    const nextRelays = relayCandidates([updated.relay], updated.relays);
    return nextRelays.some((relay) => !prevRelays.has(relay)) ? updated : undefined;
  };
  const replaceSavedProbe = (entry: QueuedCheck, updated: ProbeTarget): boolean => {
    const left = entry.savedReplacementsLeft ?? MAX_DIR_REPLACEMENTS;
    if (stopped || left <= 0 || latest.get(entry.device.server_id) !== entry) return false;
    const nextEntry = followUp(entry.device.server_id, () => enqueue(updated, entry.ticket ? "back" : "front", undefined, undefined, true, entry.baseDevice, left - 1));
    redraw();
    drain();
    chainFinal(entry, nextEntry);
    if (entry.ticket !== undefined) entry.settled.resolve();
    else void nextEntry.finalSettled.promise.then(() => entry.settled.resolve());
    return true;
  };
  /** the timers that let an answer lapse, let go with the sweep */
  const expiries = new Set<ReturnType<typeof setTimeout>>();
  const probeNext = async (): Promise<void> => {
    // a view out of sight starts no new check: what is queued waits for the next time it is shown
    for (let next = startsNow() ? queue.shift() : undefined; next; next = startsNow() ? queue.shift() : undefined) {
      if (latest.get(next.device.server_id) !== next) { settleEntry(next, true); continue; }
      if (!extraStillLive(next)) { dropStaleExtra(next); continue; }
      const preUpdated = savedRelayReplacement(next);
      if (preUpdated !== undefined) {
        if (next.ticket) spend(next.ticket);
        if (replaceSavedProbe(next, preUpdated)) continue;
      }
      if (next.ticket) spend(next.ticket);
      const found = await probe(next.device, sockets).catch((): PcStatus => ({ kind: "offline", reason: "relay", at: Date.now() }));
      // stopped while this check ran, superseded by a newer check, or its account changed / updated this directory PC: discard
      if (stopped) { settleEntry(next); return; }
      if (latest.get(next.device.server_id) !== next) { settleEntry(next, true); continue; }
      if (!extraStillLive(next)) { dropStaleExtra(next); continue; }
      // If a saved pairing gained a newly listed Ovis relay hint while a negative probe ran, probe the updated route
      // instead of settling with an obsolete failure that pruning immediately discards.
      if (found.kind !== "answered") {
        const postUpdated = savedRelayReplacement(next);
        if (postUpdated !== undefined && replaceSavedProbe(next, postUpdated)) continue;
      }
      const serverId = next.device.server_id;
      const origin: StatusOrigin = next.extra !== undefined
        ? {
          kind: "directory",
          owner: next.extra.owner,
          routeKey: targetRouteKey(next.device),
          device: next.device,
          checkTargets: next.extra.checkTargets,
          ...(next.extra.stillListed ? { stillListed: next.extra.stillListed } : {}),
        }
        : {
          kind: "saved",
          baseDevice: next.baseDevice ?? next.device,
          routeKey: targetRouteKey(next.device),
          probedRelays: relayCandidates([next.device.relay], next.device.relays),
        };
      // a relay that turned this device away, or that it could not reach, said nothing of the PC: the row keeps what it said
      // until a second such check in a row
      if (found.kind === "offline" && found.reason !== "pc" && !refused.has(serverId)) {
        refused.add(serverId);
        // Record origin alongside the refusal even when no previous status is shown so the next check of the SAME
        // target preserves refusal history, while a moved directory target or changed saved route still clears it.
        statusOrigin.set(serverId, origin);
        if (next.before === undefined || lapsed.has(next.before)) pcStatus.delete(serverId);
        else pcStatus.set(serverId, next.before);
      } else {
        refused.delete(serverId);
        pcStatus.set(serverId, found);
        statusOrigin.set(serverId, origin);
        if (found.kind !== "checking") keepFinding(serverId, found, next.device);
      }
      if (found.kind === "answered" && !stopped) {
        const expiry = setTimeout(() => {
        expiries.delete(expiry);
        lapsed.add(found);
        const shown = pcStatus.get(serverId);
        if (shown === found) { pcStatus.delete(serverId); statusOrigin.delete(serverId); }
        else if (shown?.kind === "checking" && shown.previous === found) pcStatus.set(serverId, { kind: "checking" });
        else return;
        redraw();
      }, OFFLINE_AFTER_MS);
        expiries.add(expiry);
      }
      redraw();
      settleEntry(next);
    }
  };
  // only a view in sight starts checks; what waited for it starts here once it is shown again
  const drain = (): void => {
    if (!startsNow()) return;
    for (let spare = Math.min(CHECK_AT_ONCE - workers, queue.length); spare > 0; spare -= 1) {
      workers += 1;
      void probeNext().finally(() => { workers -= 1; });
    }
  };

  const later = (wait: number): void => {
    if (stopped) return;
    deferred ??= setTimeout(() => {
      deferred = undefined;
      if (probeInSight(view.active(), globalThis.document?.visibilityState === "hidden")) void checkPcs(); else later(CHECK_GAP_MS);
    }, wait);
  };
  const checkPcs = async (quiet = false): Promise<void> => {
    if (stopped) return;
    // a sweep that paused while its view was out of sight goes on from its queue, before any wait on it
    drain();
    if (sweeping) { void sweeping.then(() => checkPcs(quiet)); return; }
    const stored = stampedAt();
    const wait = pcProbeWait(Date.now(), Math.max(lastCheck, stored));
    if (wait > 0) {
      later(wait);
      if (!quiet) redraw();
      return;
    }
    // the work starts here, so the page is asked here: a timer or a sweep waited on may come due after it was hidden
    // An explicit sweep can reserve its place while its list is folded; drain gates the actual socket starts.
    if (!probeInSight(true, globalThis.document?.visibilityState === "hidden")) { later(CHECK_GAP_MS); return; }
    const ticket: Ticket = { at: Date.now(), before: stored, cursor: null, opened: false, handedBack: false };
    lastCheck = ticket.at;
    localStorageSet(CHECK_KEY, String(lastCheck));
    if (unused === null) globalThis.addEventListener?.("pagehide", handBack);
    unused = ticket;
    clearTimeout(deferred);
    deferred = undefined;
    later(CHECK_GAP_MS);
    sweeping = sweepPcs(ticket).finally(() => { sweeping = undefined; });
    await sweeping;
  };
  const withDirectoryRelay = (target: ProbeTarget, extra: ProbeTarget | undefined): ProbeTarget => {
    const hint = directoryRelayHint(target.relay, target.relays, extra?.relay);
    if (hint === undefined) return target;
    return { ...target, relays: [...relayCandidates([target.relay], undefined), hint] };
  };
  const sweepPcs = async (ticket: Ticket): Promise<void> => {
    const ask = ++asks;
    const devices = await store.list();
    if (stopped || ticket.handedBack) return;
    noteSaved(devices);
    pruneStale();
    const owner = options.extraOwner?.() ?? null;
    const extras = options.extraOwner !== undefined && owner === null ? [] : (options.extraTargets?.() ?? []);
    const extraById = new Map(extras.map((target) => [target.server_id, target]));
    const paired = sweepOf(devices, 0, devices.length).map((device) => ({ target: withDirectoryRelay(device, extraById.get(device.server_id)), baseDevice: device, isExtra: false }));
    const savedById = new Map(devices.map((device) => [device.server_id, device]));
    const seenExtra = new Set<string>();
    const unpaired = extras.flatMap((target) => {
      const local = savedById.get(target.server_id);
      // Allow a verified joined directory PC when a local record is unfinished (device_id: null) and its pinned key agrees;
      // continue excluding finished pairings (already in `paired`) and any identity mismatch.
      if ((local !== undefined && (local.device_id !== null || local.server_public_key !== target.server_public_key))
        || seenExtra.has(target.server_id) || keyIdOf(target.server_public_key) !== target.server_id) return [];
      seenExtra.add(target.server_id);
      return [{ target, baseDevice: undefined, isExtra: true }];
    });
    const pool = [...paired, ...unpaired];
    const cursor = cursorNow();
    const again = pool.filter((item) => refused.has(item.target.server_id)).slice(0, CHECK_PCS);
    const turn = CHECK_PCS - again.length;
    const picked = [...again, ...rotateTargets(pool, cursor, turn).filter((item) => !again.includes(item))]
      .filter((item) => {
        if (askedSince(item.target.server_id, ask)) return false;
        if (pcStatus.get(item.target.server_id)?.kind !== "checking") return true;
        const active = running.get(item.target.server_id);
        return active !== undefined && (!extraStillLive(active) || targetRouteKey(active.device) !== targetRouteKey(item.target));
      });
    if (picked.length === 0) {
      if (unused === ticket) handBack();
      return;
    }
    ticket.cursor = cursor + turn;
    const settled = picked.map((item) => {
      const active = running.get(item.target.server_id);
      const replaced = active !== undefined && targetRouteKey(active.device) !== targetRouteKey(item.target);
      return queuedFor(enqueue(item.target, "back", ticket, item.isExtra ? { owner, checkTargets: true } : undefined, replaced, item.baseDevice), ask).settled.promise;
    });
    redraw();
    drain();
    await Promise.all(settled);
  };
  /**
   * `where`: ahead of the queue (a person's Check again), or after what is queued (a launch's checks, in its order).
   * `known`: a PC target already read by the caller (saved device or account directory row).
   * `extra`: ownership for a directory-derived `known` target; revalidated before starting the probe and before caching.
   */
  const checkOne = async (serverId: string, where: "front" | "back" = "front", known?: ProbeTarget, extra?: CheckOneExtra): Promise<void> => {
    if (stopped) return;
    pruneStale();
    if (extra !== undefined) {
      if (options.extraOwner !== undefined && (extra.owner === null || options.extraOwner() !== extra.owner)) return;
      if (extra.stillListed !== undefined && !extra.stillListed()) return;
    }
    let resolvedKnown: ProbeTarget | undefined;
    let resolvedBase: ProbeTarget | undefined;
    if (known !== undefined) {
      if (extra !== undefined) {
        resolvedKnown = known;
      } else {
        const owner = options.extraOwner?.() ?? null;
        const hint = options.extraOwner !== undefined && owner === null
          ? undefined
          : options.extraTargets?.().find((target) => target.server_id === serverId);
        resolvedBase = known;
        resolvedKnown = withDirectoryRelay(known, hint);
      }
    }
    const entryLive = (entry: QueuedCheck): boolean => {
      if (entry.extra !== undefined) return extraStillLive(entry);
      if (entry.baseDevice === undefined || options.extraTargets === undefined) return true;
      const owner = options.extraOwner?.() ?? null;
      const hint = options.extraOwner !== undefined && owner === null
        ? undefined
        : options.extraTargets().find((target) => target.server_id === entry.device.server_id);
      return targetRouteKey(withDirectoryRelay(entry.baseDevice, hint)) === targetRouteKey(entry.device);
    };
    const matchesEntry = (entry: QueuedCheck): boolean =>
      entryLive(entry) && (resolvedKnown === undefined || targetRouteKey(entry.device) === targetRouteKey(resolvedKnown));
    let supersededQueued: QueuedCheck | undefined;
    const waiting = queue.findIndex((entry) => entry.device.server_id === serverId);
    if (waiting >= 0) {
      const [entry] = queue.splice(waiting, 1);
      if (entry) {
        if (!matchesEntry(entry)) {
          if (latest.get(serverId) === entry) { latest.delete(serverId); refused.delete(serverId); statusOrigin.delete(serverId); pcStatus.delete(serverId); }
          // Free any background sweep ticket immediately; defer resolving finalSettled until we know whether a
          // same-owner replacement entry is enqueued below so existing checkOne waiters follow the replacement.
          entry.settled.resolve();
          supersededQueued = entry;
        } else {
          // a launch's check keeps a queued one where it waits; a person's moves it to the front
          queue.splice(where === "front" ? 0 : waiting, 0, entry);
          drain();
          return entry.finalSettled.promise;
        }
      }
    }
    const under = running.get(serverId);
    if (under !== undefined && matchesEntry(under)) {
      if (supersededQueued !== undefined) {
        chainFinal(supersededQueued, under);
        if (!chainedFinal.has(supersededQueued)) supersededQueued.finalSettled.resolve();
      }
      return under.finalSettled.promise;
    }
    /** the PC's newest check: the one queued last, else the newest ask's, though a later Check again took it off the queue */
    const newestCheck = (): QueuedCheck | undefined => latest.get(serverId) ?? askOf.get(serverId)?.entry;
    // whatever ends this check, a check it took off the queue (a launch's) goes on waiting for the PC's newest check of the
    // same owner (chainFinal), which hands its waiters on to its own replacement; only with none is it let go
    const releaseSuperseded = (): void => {
      if (supersededQueued === undefined) return;
      const newest = newestCheck();
      if (newest !== undefined) chainFinal(supersededQueued, newest);
      if (!chainedFinal.has(supersededQueued)) supersededQueued.finalSettled.resolve();
    };
    let device: ProbeTarget | undefined;
    let baseDevice: ProbeTarget | undefined;
    let entryExtra: ExtraOwnership | undefined;
    /** the ask of the pairing read below, when this check reads one */
    let ask: number | undefined;
    if (resolvedKnown !== undefined) {
      if (extra !== undefined) {
        if (keyIdOf(resolvedKnown.server_public_key) !== resolvedKnown.server_id) { releaseSuperseded(); return; }
        device = resolvedKnown;
        entryExtra = {
          owner: extra.owner,
          checkTargets: false,
          ...(extra.stillListed ? { stillListed: extra.stillListed } : {}),
          ...(extra.replacement ? { replacement: extra.replacement } : {}),
        };
      } else {
        device = resolvedKnown;
        baseDevice = resolvedBase;
      }
    } else {
      const owner = options.extraOwner?.() ?? null;
      const foundExtra = options.extraOwner !== undefined && owner === null ? undefined : options.extraTargets?.().find((target) => target.server_id === serverId);
      ask = ++asks;
      const saved = await store.get(serverId);
      if (stopped) { releaseSuperseded(); return; }
      // a later ask queued a check of this PC while the pairing was read: that check is the one to wait for, for this
      // caller and for one whose queued check this replaced (a launch's), not this read's
      if (askedSince(serverId, ask)) {
        releaseSuperseded();
        return newestCheck()?.finalSettled.promise;
      }
      if (saved !== undefined && saved.device_id !== null) {
        baseDevice = saved;
        device = withDirectoryRelay(saved, foundExtra);
      } else if (foundExtra !== undefined && keyIdOf(foundExtra.server_public_key) === foundExtra.server_id
        && (saved === undefined || saved.server_public_key === foundExtra.server_public_key)) {
        device = foundExtra;
        entryExtra = { owner, checkTargets: true };
      } else if (saved !== undefined) {
        baseDevice = saved;
        device = saved;
      }
    }
    if (device === undefined || stopped) { releaseSuperseded(); return; }
    if (entryExtra !== undefined) {
      if (options.extraOwner !== undefined && (entryExtra.owner === null || options.extraOwner() !== entryExtra.owner)) { releaseSuperseded(); return; }
      if (entryExtra.checkTargets && !(options.extraTargets?.() ?? []).some((target) => sameDirectoryTarget(target, device))) { releaseSuperseded(); return; }
      if (entryExtra.stillListed !== undefined && !entryExtra.stillListed()) { releaseSuperseded(); return; }
    }
    const superseded = under !== undefined && targetRouteKey(under.device) !== targetRouteKey(device);
    const entry = enqueue(device, where, undefined, entryExtra, superseded, baseDevice);
    if (ask !== undefined) queuedFor(entry, ask);
    if (supersededQueued !== undefined) {
      chainFinal(supersededQueued, entry);
      if (!chainedFinal.has(supersededQueued)) supersededQueued.finalSettled.resolve();
    }
    redraw();
    drain();
    await entry.finalSettled.promise;
  };

  const visibilityDoc = globalThis.document;
  const onVisibility = (): void => {
    if (stopped || globalThis.document?.visibilityState === "hidden" || !view.active() || options.deferOnVisible?.()) return;
    if (deferred !== undefined || queue.length > 0) void checkPcs(true);
  };
  visibilityDoc?.addEventListener?.("visibilitychange", onVisibility);

  const letGo = (): void => {
    unused = null;
    globalThis.removeEventListener?.("pagehide", handBack);
  };
  /** the sweep's first check starts: its minute is spent, and the rotation moves past what it took */
  function spend(ticket: Ticket): void {
    if (ticket.opened) return;
    ticket.opened = true;
    if (unused === ticket) letGo();
    if (ticket.cursor !== null) localStorageSet(CHECK_CURSOR_KEY, String(ticket.cursor));
  }
  /** a sweep none of whose checks started gives its minute back, and what it queued goes with it */
  function handBack(): void {
    const ticket = unused;
    if (ticket === null) return;
    letGo();
    ticket.handedBack = true;
    localStorageSet(CHECK_RETURNED_KEY, `${ticket.at} ${Number.isFinite(ticket.before) ? ticket.before : ""}`);
    if (lastCheck === ticket.at) lastCheck = -Infinity;
    for (const entry of queue.filter((queued) => queued.ticket === ticket)) {
      queue.splice(queue.indexOf(entry), 1);
      if (latest.get(entry.device.server_id) === entry) {
        latest.delete(entry.device.server_id);
        // the row says again what it said, unless that answer lapsed meanwhile
        if (entry.before === undefined || lapsed.has(entry.before)) { pcStatus.delete(entry.device.server_id); statusOrigin.delete(entry.device.server_id); }
        else pcStatus.set(entry.device.server_id, entry.before);
      }
      settleEntry(entry, true);
    }
    redraw();
  }

  /** The view that used this sweep is gone: nothing more is scheduled or started, and what waited is let go. */
  const stop = (): void => {
    handBack();
    stopped = true;
    stopKept();
    visibilityDoc?.removeEventListener?.("visibilitychange", onVisibility);
    clearTimeout(deferred);
    deferred = undefined;
    for (const expiry of expiries) clearTimeout(expiry);
    expiries.clear();
    latest.clear();
    statusOrigin.clear();
    for (const entry of queue.splice(0)) settleEntry(entry);
    for (const entry of [...pendingEntries]) settleEntry(entry);
  };

  /** Invalidates completed, queued, and in-flight saved-pairing statuses for `serverId` (e.g. after Forget). */
  const forget = (serverId: string): void => {
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const queued = queue[index]!;
      if (queued.device.server_id === serverId && queued.extra === undefined) {
        queue.splice(index, 1);
        settleEntry(queued);
      }
    }
    const active = latest.get(serverId);
    if (active !== undefined && active.extra === undefined) {
      latest.delete(serverId);
      if (running.get(serverId) === active) running.delete(serverId);
      settleEntry(active);
      pcStatus.delete(serverId);
    }
    const origin = statusOrigin.get(serverId);
    if (origin?.kind === "saved") {
      statusOrigin.delete(serverId);
      refused.delete(serverId);
      if (latest.get(serverId) === undefined) pcStatus.delete(serverId);
    }
  };

  const arm = (): void => {
    if (!stopped) later(CHECK_GAP_MS);
  };

  return {
    get status(): ReadonlyMap<string, PcStatus> { pruneStale(); return pcStatus; },
    /**
     * What the lists SAY: this view's own checks, and, for a PC none of them has found anything of yet, what another page or
     * tab of this browser last found on the same route (keptPcFacts). Never what decides an open (`status` does).
     */
    get display(): ReadonlyMap<string, PcStatus> {
      pruneStale();
      const shown = new Map(pcStatus);
      for (const [serverId, route] of routes()) {
        const own = pcStatus.get(serverId);
        if (own !== undefined && (own.kind !== "checking" || own.previous !== undefined)) continue;
        const kept = keptFinding(serverId, route);
        if (kept !== undefined) shown.set(serverId, own === undefined ? kept : { kind: "checking", previous: kept });
      }
      return shown;
    },
    check: () => checkPcs(false),
    checkIfDue: () => checkPcs(true),
    arm,
    checkOne,
    forget,
    stop,
  };
}
