/** Probe results never imply account or version state. A sweep a minute while the list is shown, at most CHECK_PCS PCs each. */
import { hintedRelays, relayCandidates } from "../../../shared/relay-regions.ts";
import { checkDirectPc, checkPc, sweepOf, targetRouteKey } from "./pcStatus.ts";
import type { PcFinding, PcStatus, ProbeTarget } from "./pcStatus.ts";
import type { RelayDevice } from "../../../shared/relay-device.ts";
import type { RelayDeviceStore } from "./device.ts";
import type { RelaySocket } from "./channel.ts";
import { OFFLINE_AFTER_MS } from "../account/myPcs.ts";
import { keyIdOf } from "./shellState.ts";
import { PC_RECHECK_MS as CHECK_GAP_MS, probeInSight } from "./pcHub.ts";
import { budgetedProbe, CHECK_AT_ONCE, CHECK_PCS, inCheckSlot, recentStarts, sweepCursor } from "./pcSweepBudget.ts";
import { keepFinding, keptAbsence, displayFinding, onKeptPcFacts, sessionAnsweredSince } from "./keptPcFacts.ts";
export { PC_RECHECK_MS as CHECK_GAP_MS } from "./pcHub.ts";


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
  /** This check takes the next free seat for a person's press, outside the automatic budget. */
  pressed?: true;
  readonly device: ProbeTarget;
  readonly baseDevice?: ProbeTarget;
  readonly before: PcFinding | undefined;
  readonly settled: ReturnType<typeof Promise.withResolvers<void>>;
  /** Resolves only after this probe and any chained directory or saved-hint replacement probes finish (awaited by checkOne). */
  readonly finalSettled: ReturnType<typeof Promise.withResolvers<PcFinding | void>>;
  readonly ticket?: AbortController;
  readonly extra?: ExtraOwnership;
  /** Remaining replacement probes for a saved pairing when the directory supplies a new relay hint mid-flight. */
  readonly savedReplacementsLeft?: number;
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
  let generation = new AbortController();
  let deferred: ReturnType<typeof setTimeout> | undefined;
  let sweeping: Promise<void> | undefined;
  const queue: QueuedCheck[] = [];
  /** each PC's latest check queued or under way, until it settles: a matching check asked for meanwhile waits for that one */
  const running = new Map<string, QueuedCheck>();
  const singleChecks = new WeakSet<QueuedCheck>();
  // Accounting may still be releasing its lock after the wire already answered. A later ask
  // shares an in-flight check, never one that has already returned its result.
  const received = new WeakSet<QueuedCheck>();
  const launchChecks = new WeakSet<QueuedCheck>();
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
  const directAnswers = new Map<string, number>();
  /** answers past OFFLINE_AFTER_MS, which a refused check must not put back */
  const lapsed = new WeakSet<PcStatus>();
  const redraw = (): void => { if (view.active()) view.redraw(); };
  const settleEntry = (entry: QueuedCheck, respectChain = false, finding?: PcFinding): void => {
    entry.settled.resolve();
    if (!respectChain || !chainedFinal.has(entry)) entry.finalSettled.resolve(finding);
  };
  const sameWaiterOwner = (prev: QueuedCheck, next: QueuedCheck): boolean => {
    if (prev.extra === undefined && next.extra === undefined) return true;
    return prev.extra !== undefined && next.extra !== undefined && prev.extra.owner === next.extra.owner;
  };
  const chainFinal = (prev: QueuedCheck, next: QueuedCheck): void => {
    if (prev === next || chainedFinal.has(prev) || !pendingEntries.has(prev) || !sameWaiterOwner(prev, next)) return;
    chainedFinal.add(prev);
    void next.finalSettled.promise.then(prev.finalSettled.resolve);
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
    const owner = options.extraOwner?.();
    // A first directory probe has no completed origin yet. Its pending state belongs to its owner too.
    if (owner !== undefined) for (const [id, entry] of running) {
      if (entry.extra && (owner === null || owner !== entry.extra.owner) && latest.get(id) === entry) {
        latest.delete(id);
        pcStatus.delete(id);
        refused.delete(id);
        statusOrigin.delete(id);
      }
    }
    if (statusOrigin.size === 0) return;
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

  const enqueue = (device: ProbeTarget, where: "front" | "back", ticket?: AbortController, extra?: ExtraOwnership, resetBefore = false, baseDevice?: ProbeTarget, savedReplacementsLeft?: number): QueuedCheck => {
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
      finalSettled: Promise.withResolvers<PcFinding | void>(),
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
        const nextEntry = followUp(serverId, () => enqueue(replacement, where, entry.ticket, nextExtra, true));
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
    const nextEntry = followUp(entry.device.server_id, () => enqueue(updated, entry.ticket ? "back" : "front", entry.ticket, undefined, true, entry.baseDevice, left - 1));
    redraw();
    drain();
    chainFinal(entry, nextEntry);
    if (entry.ticket !== undefined) entry.settled.resolve();
    else void nextEntry.finalSettled.promise.then(() => entry.settled.resolve());
    return true;
  };
  /** the timers that let an answer lapse, let go with the sweep */
  const expiries = new Set<ReturnType<typeof setTimeout>>();
  const probeEntry = async (entry: QueuedCheck, shared: boolean) => {
    if (latest.get(entry.device.server_id) !== entry) { settleEntry(entry, true); return; }
    if (!extraStillLive(entry)) { dropStaleExtra(entry); return; }
    const preUpdated = savedRelayReplacement(entry);
    if (preUpdated !== undefined && replaceSavedProbe(entry, preUpdated)) return;
    const ticket = entry.ticket;
    const receive = (result: PcFinding): PcFinding => { received.add(entry); return result; };
    const check = (via: Parameters<typeof checkPc>[1]) => probe(entry.device, via).then(receive,
      () => receive({ kind: "offline", reason: "relay", at: Date.now() }));
    const live = () => startsNow() && latest.get(entry.device.server_id) === entry && extraStillLive(entry);
    let found = ticket === undefined ? await check(sockets) : entry.pressed || !shared ? undefined : await budgetedProbe({
      id: entry.device.server_id, rotate: !refused.has(entry.device.server_id), signal: ticket.signal,
      allowRecent: launchChecks.has(entry) || entry.savedReplacementsLeft !== undefined || entry.extra?.replacementsLeft !== undefined,
      live: () => !entry.pressed && live() && (launchChecks.has(entry) || !sessionAnsweredSince(entry.device.server_id, Date.now() - CHECK_GAP_MS)),
      ...(directSocket && entry.device.direct?.length ? { direct: () => checkDirectPc(entry.device, { ...sockets, signal: ticket.signal }).then(result => result && receive(result)) } : {}),
      relay: dial => options.probe
        ? dial(() => check({ relay: sockets.relay, signal: ticket.signal }))
        : check({ relay: url => dial(() => sockets.relay(url)), signal: ticket.signal }),
    }).catch(() => undefined);
    if (found && "retry" in found) return found;
    // A checkOne may have joined while this sweep waited for its slot. A full budget skips the automatic
    // check, not the explicit one that is waiting for a result on this still-current route.
    if (found === undefined && singleChecks.has(entry) && !ticket?.signal.aborted && live()) found = await check(sockets);
    if (found === undefined) {
      if (!stopped && !ticket?.signal.aborted && !extraStillLive(entry)) dropStaleExtra(entry);
      else discard(entry);
      redraw();
      return;
    }
    // stopped while this check ran, superseded by a newer check, or its account changed / updated this directory PC: discard
    if (stopped) { settleEntry(entry); return; }
    if (latest.get(entry.device.server_id) !== entry) { settleEntry(entry, true); return; }
    if (!extraStillLive(entry)) { dropStaleExtra(entry); return; }
    // If a saved pairing gained a newly listed Ovis relay hint while a negative probe ran, probe the updated route
    // instead of settling with an obsolete failure that pruning immediately discards.
    if (found.kind !== "answered") {
      const postUpdated = savedRelayReplacement(entry);
      if (postUpdated !== undefined && replaceSavedProbe(entry, postUpdated)) return;
    }
    const serverId = entry.device.server_id;
    if (found.kind === "answered" && found.route !== "relay") directAnswers.set(serverId, Date.now());
    const origin: StatusOrigin = entry.extra !== undefined
      ? {
        kind: "directory",
        owner: entry.extra.owner,
        routeKey: targetRouteKey(entry.device),
        device: entry.device,
        checkTargets: entry.extra.checkTargets,
        ...(entry.extra.stillListed ? { stillListed: entry.extra.stillListed } : {}),
      }
      : {
        kind: "saved",
        baseDevice: entry.baseDevice ?? entry.device,
        routeKey: targetRouteKey(entry.device),
        probedRelays: relayCandidates([entry.device.relay], entry.device.relays),
      };
    // a relay that turned this device away, or that it could not reach, said nothing of the PC: the row keeps what it said
    // until a second such check in a row
    const lostRelay = found.kind === "offline" && found.reason === "relay" && !found.relayAnswered && keptAbsence(serverId, entry.device) !== undefined;
    if (found.kind === "offline" && found.reason !== "pc" && !refused.has(serverId) && !lostRelay) {
      refused.add(serverId);
      // Record origin alongside the refusal even when no previous status is shown so the entry check of the SAME
      // target preserves refusal history, while a moved directory target or changed saved route still clears it.
      statusOrigin.set(serverId, origin);
      if (entry.before === undefined || lapsed.has(entry.before)) pcStatus.delete(serverId);
      else pcStatus.set(serverId, entry.before);
    } else {
      refused.delete(serverId);
      pcStatus.set(serverId, found);
      statusOrigin.set(serverId, origin);
      keepFinding(serverId, found, entry.device);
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
    settleEntry(entry, false, found);
  };
  // Keep entries in the queue until a seat is actually granted. A local worker waiting on another tab
  // does not own a PC (or prevent this tab reserving the next seat for a press).
  let waiting = 0, pressWaiting = false;
  const drain = (): void => {
    if (!startsNow() || !queue.length) return;
    const worker = (press: boolean): void => {
      const signal = generation.signal;
      workers++; waiting++;
      if (press) pressWaiting = true;
      let pending = true;
      const granted = (): void => {
        if (!pending) return;
        pending = false; waiting--;
        if (press) pressWaiting = false;
      };
      let retry: Promise<void> | undefined;
      void inCheckSlot(press, signal, async shared => {
        granted();
        if (!startsNow() || (press && !queue[0]?.pressed)) return;
        const next = queue.shift();
        if (!next) return;
        const blocked = await probeEntry(next, shared);
        if (blocked) {
          retry = blocked.retry; // wait outside the seat, with the PC still available to a press
          if (signal.aborted) { discard(next); return; }
          const firstAuto = queue.findIndex(pc => !pc.pressed);
          queue.splice(next.pressed ? 0 : firstAuto < 0 ? queue.length : firstAuto, 0, next);
          if (next.pressed) drain();
        }
      }).then(() => retry).finally(() => { granted(); workers--; drain(); });
    };
    if (queue[0]?.pressed && !pressWaiting && (workers < CHECK_AT_ONCE || globalThis.navigator?.locks)) worker(true);
    for (let spare = Math.min(CHECK_AT_ONCE - workers, queue.length - waiting); spare > 0; spare--) worker(false);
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
    const ticket = generation;
    if (sweeping) { void sweeping.then(() => { if (!ticket.signal.aborted && startsNow()) void checkPcs(quiet); }); return; }
    // the work starts here, so the page is asked here: a timer or a sweep waited on may come due after it was hidden
    if (!probeInSight(true, globalThis.document?.visibilityState === "hidden")) { later(CHECK_GAP_MS); return; }
    later(CHECK_GAP_MS);
    sweeping = sweepPcs(ticket, quiet).finally(() => { sweeping = undefined; });
    await sweeping;
  };
  const withDirectoryRelay = (target: ProbeTarget, extra: ProbeTarget | undefined): ProbeTarget => {
    const hint = directoryRelayHint(target.relay, target.relays, extra?.relay);
    if (hint === undefined) return target;
    return { ...target, relays: [...relayCandidates([target.relay], undefined), hint] };
  };
  const sweepPcs = async (ticket: AbortController, quiet: boolean): Promise<void> => {
    const ask = ++asks;
    const devices = await store.list();
    if (stopped || ticket.signal.aborted) return;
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
    let starts: ReturnType<typeof recentStarts>, cursor: number;
    try { starts = recentStarts(); cursor = sweepCursor(); } catch { return; }
    clearTimeout(deferred);
    deferred = undefined;
    later(starts.length ? Math.max(1, Math.min(...starts.map(([, at]) => at)) + CHECK_GAP_MS - Date.now()) : CHECK_GAP_MS);
    const pool = [...paired, ...unpaired];
    const remaining = Math.max(0, CHECK_PCS - starts.length);
    const recent = new Set(starts.map(([id]) => id));
    const since = Date.now() - CHECK_GAP_MS;
    for (const { target } of pool) if (sessionAnsweredSince(target.server_id, since)) recent.add(target.server_id);
    for (const [id, at] of directAnswers) { if (at > Date.now() - CHECK_GAP_MS) recent.add(id); else directAnswers.delete(id); }
    const available = pool.filter(item => !recent.has(item.target.server_id));
    const again = available.filter((item) => refused.has(item.target.server_id)).slice(0, remaining);
    const turn = remaining - again.length;
    const ordered = pool.length > turn && turn > 0 ? [...pool.slice(cursor % pool.length), ...pool.slice(0, cursor % pool.length)] : pool;
    const picked = [...again, ...ordered.filter(item => !recent.has(item.target.server_id) && !again.includes(item)).slice(0, turn)]
      .filter((item) => {
        if (askedSince(item.target.server_id, ask)) return false;
        if (pcStatus.get(item.target.server_id)?.kind !== "checking") return true;
        const active = running.get(item.target.server_id);
        return active !== undefined && (!extraStillLive(active) || targetRouteKey(active.device) !== targetRouteKey(item.target));
      });
    if (picked.length === 0) {
      if (!quiet) redraw();
      return;
    }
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
   * `source`: a known target, or the pairings the row was drawn from (so a press needs no asynchronous pairing read).
   * `extra`: ownership for a directory-derived target; revalidated before starting the probe and before caching.
   */
  const checkOne = async (serverId: string, where: "front" | "back" | "launch" = "front", source?: ProbeTarget | { readonly devices: readonly RelayDevice[] }, extra?: CheckOneExtra): Promise<PcFinding | void> => {
    if (stopped) return;
    pruneStale();
    if (extra !== undefined) {
      if (options.extraOwner !== undefined && (extra.owner === null || options.extraOwner() !== extra.owner)) return;
      if (extra.stillListed !== undefined && !extra.stillListed()) return;
    }
    let resolvedKnown: ProbeTarget | undefined;
    let resolvedBase: ProbeTarget | undefined;
    const known = source && !("devices" in source) ? source : undefined;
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
          if (where === "launch") launchChecks.add(entry); else singleChecks.add(entry);
          if (where === "front") entry.pressed = true;
          queue.splice(where === "front" ? 0 : waiting, 0, entry);
          drain();
          return entry.finalSettled.promise;
        }
      }
    }
    const under = running.get(serverId);
    if (under !== undefined && !received.has(under) && matchesEntry(under)) {
      if (where === "launch") launchChecks.add(under); else singleChecks.add(under);
      if (where === "front") under.pressed = true;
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
      const saved = source && "devices" in source ? source.devices.find(pc => pc.server_id === serverId) : await store.get(serverId);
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
    const entry = enqueue(device, where === "launch" ? "back" : where, where === "launch" ? generation : undefined, entryExtra, superseded, baseDevice);
    if (where === "launch") launchChecks.add(entry);
    if (where === "front") entry.pressed = true;
    if (ask !== undefined) queuedFor(entry, ask);
    if (supersededQueued !== undefined) {
      chainFinal(supersededQueued, entry);
      if (!chainedFinal.has(supersededQueued)) supersededQueued.finalSettled.resolve();
    }
    redraw();
    drain();
    return entry.finalSettled.promise;
  };

  const visibilityDoc = globalThis.document;
  const onVisibility = (): void => {
    if (stopped || globalThis.document?.visibilityState === "hidden" || !view.active() || options.deferOnVisible?.()) return;
    if (deferred !== undefined || queue.length > 0) void checkPcs(true);
  };
  visibilityDoc?.addEventListener?.("visibilitychange", onVisibility);

  function discard(entry: QueuedCheck): void {
    if (latest.get(entry.device.server_id) === entry) {
      latest.delete(entry.device.server_id);
      if (entry.before === undefined || lapsed.has(entry.before)) { pcStatus.delete(entry.device.server_id); statusOrigin.delete(entry.device.server_id); }
      else pcStatus.set(entry.device.server_id, entry.before);
    }
    settleEntry(entry, true);
  }
  globalThis.addEventListener?.("pagehide", cancelSweep);
  function cancelSweep(): void {
    const ticket = generation;
    generation = new AbortController();
    ticket.abort();
    for (const entry of queue.filter((queued) => queued.ticket === ticket)) {
      queue.splice(queue.indexOf(entry), 1);
      discard(entry);
    }
    redraw();
  }

  /** The view that used this sweep is gone: nothing more is scheduled or started, and what waited is let go. */
  const stop = (): void => {
    stopped = true;
    globalThis.removeEventListener?.("pagehide", cancelSweep);
    cancelSweep();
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
        const finding = displayFinding(serverId, route, pcStatus.get(serverId));
        if (finding !== undefined) shown.set(serverId, finding);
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
