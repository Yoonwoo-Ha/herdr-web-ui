/**
 * The desktop app asks its server to open the account's PCs this window's key may open by itself. The server carries
 * those connections, but only the window holds the key and signs their AUTH challenges. PCs the server did not add
 * keep their own-page links.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { isWindowPc, pcServerId, WINDOW_PC_GRACE_MS, type Machine } from "../../../shared/machines.ts";
import type { AccountTarget } from "../relay/pcPick.ts";
import { PC_RECHECK_MS as RECHECK_MS, pcProbeWait, probeInSight } from "../relay/pcHub.ts";
import type { RelayFailure } from "../relay/shellState.ts";
import { targetRouteKey, type PcStatus, type ProbeTarget } from "../relay/pcStatus.ts";
import { displayFinding, forgetOfflineFinding, keepFinding } from "../relay/keptPcFacts.ts";
import { relayAwayOnServer } from "../relay/pcSession.ts";
import type { RelayDevice } from "../relay/device.ts";
import { clearPcRemoved, markPcRemoved, pcRemoval, readRemovals, supersededBy, useRemovals } from "../relay/removedPcs.ts";
import { thisDeviceLabel } from "../phone.ts";
import { useWindowPcTunnels } from "./windowPcTunnels.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, myPcs } from "./myPcs.ts";
import { accountNow, AccountServiceError, indexedAccountService, SIGN_IN_AGAIN_CODES, SignedOutError, type AccountService } from "./service.ts";
import { signInKey } from "./signInKey.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, type AccountSession, type AccountStore, type LinkSignIn, type ListedPcName } from "./store.ts";

/** A PC is checked again at most this often by a read, and the list is read again this often while shown; Check again asks at once. */
export { PC_RECHECK_MS as RECHECK_MS, WINDOW_RETRY_MS as OPEN_RETRY_MS } from "../relay/pcHub.ts";
export { AWAY_KEEP_MS } from "./windowPcTunnels.ts";

export interface KeyPcsDeps {
  readonly service: AccountService;
  readonly store: AccountStore;
  readonly devices: () => Promise<readonly RelayDevice[]>;
  readonly openable: typeof import("../relay/pcPick.ts").accountOpenablePcs;
  readonly check: (pc: ProbeTarget) => Promise<Exclude<PcStatus, { kind: "checking" }>>;
}

export type KeyPcsRead =
  | { readonly kind: "signed-out" }
  /** the service refused this sign-in's own credentials as removed (store `removed_signin`): its PCs' last names */
  | { readonly kind: "removed"; readonly account: string; readonly sign_in_id: string; readonly pcs?: readonly ListedPcName[] }
  /** the sign-in has no key of its own, and the service would not take one now */
  | { readonly kind: "no-key"; readonly session: AccountSession }
  | { readonly kind: "listed"; readonly pcs: readonly AccountTarget[]; readonly publicKey?: string; readonly account?: string };

/** The sign-ins whose key the service refused in this page: refused once, not asked on every read. */
const refused = new Set<string>();

export async function readKeyPcs(deps: Omit<KeyPcsDeps, "check">, label: string, keyReady?: (publicKey: string) => void): Promise<KeyPcsRead> {
  const session = await deps.service.session();
  if (session === undefined || session.sign_in_id === undefined) {
    const removed = await deps.store.get("removed_signin");
    return removed === undefined ? { kind: "signed-out" } : { kind: "removed", account: removed.account, sign_in_id: removed.sign_in_id, ...(removed.pcs === undefined ? {} : { pcs: removed.pcs }) };
  }
  let key = await deps.store.get("signin_key");
  if (key === undefined || key.account !== session.account || key.sign_in_id !== session.sign_in_id || key.no === null) {
    const signIn = `${session.account} ${session.sign_in_id}`;
    if (refused.has(signIn)) return { kind: "no-key", session };
    // only a refusal a sign-in again answers ends here; any other failure (a service that could not be reached or
    // answered 5xx or 429, a sign-in that ended meanwhile) throws, and the next read asks again
    try {
      // a service without device keys yet (G5): nothing to open by key, and signing in again would not change that
      key = (await signInKey(deps.store, deps.service, session, label)) ?? undefined;
      if (key === undefined) return { kind: "listed", pcs: [] };
    } catch (error) {
      if (!(error instanceof AccountServiceError && SIGN_IN_AGAIN_CODES.includes(error.code))) throw error;
      refused.add(signIn);
      return { kind: "no-key", session };
    }
  }
  // Renew this key's signs stream before a slow directory read can cost the server its live tunnels.
  // The stream alone authorizes no opens or signatures.
  keyReady?.(key.key.public_spki);
  const [listed, devices] = await Promise.all([deps.service.forSignIn(session).listPcs(), deps.devices()]);
  // a sign-out (or another sign-in) while the pairings were read: this sign-in's list is no longer the one to show
  const stored = await deps.service.session();
  if (stored === undefined || stored.sign_in_id === undefined) return { kind: "signed-out" };
  if (stored.account !== session.account || stored.sign_in_id !== session.sign_in_id) throw new SignedOutError();
  // The off word uses the service’s clock. A failed read throws before projecting rows.
  const mine = myPcs(listed, devices, { now: accountNow(), account: session.account, registered: true });
  // a PC removed here that the account has admitted again since (added anew, a new PC): the newer fact wins
  const removals = readRemovals();
  for (const pc of mine) {
    const removal = removals.find((entry) => entry.server_id === pc.server_id && entry.why === "here" && entry.account === session.account);
    if (removal !== undefined && supersededBy(removal, pc)) clearPcRemoved(pc.server_id);
  }
  const pcs = deps.openable(mine);
  await keepListedNames(deps.store, { account: session.account, sign_in_id: session.sign_in_id }, pcs);
  return { kind: "listed", publicKey: key.key.public_spki, account: session.account, pcs };
}

/**
 * Keeps the names of the PCs this sign-in lists (store `listed_pcs`), written only while it is still the stored sign-in
 * and only when they changed: a removal of it said later, after a restart too, takes them for its Removed rows.
 */
async function keepListedNames(store: AccountStore, signIn: LinkSignIn, targets: readonly AccountTarget[]): Promise<void> {
  const pcs = targets.map((pc) => ({ server_id: pc.server_id, name: pc.name ?? null }));
  try {
    await store.updateMany(["session", "listed_pcs"], (current) => {
      if (current.session?.account !== signIn.account || current.session.sign_in_id !== signIn.sign_in_id) return current;
      const kept = current.listed_pcs;
      const same = kept?.account === signIn.account && kept.sign_in_id === signIn.sign_in_id && kept.pcs.length === pcs.length
        && kept.pcs.every((pc, i) => pc.server_id === pcs[i]!.server_id && pc.name === pcs[i]!.name);
      return same ? current : { ...current, listed_pcs: { ...signIn, pcs } };
    });
  } catch (error) {
    // the list still shows: only the names a later removal would say Removed with are not kept
    console.warn("Ovis: the account's PC names could not be kept", error);
  }
}

const loadDeps = async (): Promise<KeyPcsDeps> => {
  const [{ indexedDeviceStore }, { accountOpenablePcs }, { checkPc }] = await Promise.all([import("../relay/device.ts"), import("../relay/pcPick.ts"), import("../relay/pcStatus.ts")]);
  return {
    service: indexedAccountService, store: indexedAccountStore, devices: () => indexedDeviceStore.list(), openable: accountOpenablePcs,
    check: (pc) => checkPc(pc, { relay: (url) => new WebSocket(url) }),
  };
};

/** The PCs the window's key opens, as its link rows list them (DesktopKeyPcs `pcs`). */
export function windowLinkPcs(targets: readonly AccountTarget[]): DesktopKeyPcs["pcs"] {
  return targets.map((pc) => ({ server_id: pc.server_id, name: pc.name ?? null, ...(pc.lastSeenAt === undefined ? {} : { lastSeenAt: pc.lastSeenAt }) }));
}

export interface DesktopKeyPcs {
  /** `lastSeenAt`: a joined PC's last check-in (AccountTarget), for its link row's word before a check */
  readonly pcs: readonly { readonly server_id: string; readonly name: string | null; readonly lastSeenAt?: string | null }[];
  readonly status: ReadonlyMap<string, PcStatus>;
  readonly failures: ReadonlyMap<string, RelayFailure>;
  readonly awaitingRegistration?: ReadonlySet<string>;
  readonly fallbackFor: (machineId: string) => boolean;
  /** the PCs the account has not heard from lately (AccountTarget `off`): off until a check finds them (pcReachability) */
  readonly accountOff: ReadonlySet<string>;
  readonly recheck: (serverId: string) => void;
  /** the sign-in to sign in again for, so its key can be registered; null when there is none to ask about */
  readonly signInAgain: AccountSession | null;
  /** the account the window's key opens PCs of, once read */
  readonly account: string | undefined;
  /** this window's own sign-in, which the account service said was removed (not a refusal from one of its PCs) */
  readonly removedSignIn?: LinkSignIn | undefined;
  /** "Remove PC…" on a PC the window opened, done: kept as removed here (removedPcs), so the window no longer opens it, after a restart or an update either */
  readonly remove: (serverId: string) => void;
  /** the person connects a PC removed here again: the removal ends, and the window checks and opens it as any other */
  readonly restore: (serverId: string) => void;
}

/**
 * `links`: a fallback page can list other PCs but cannot open them on its server. `shown` only gates probes.
 * `listed`: the window's roster; a PC refused as already listed there is offered again once it changes.
 */
export function useDesktopKeyPcs(on: boolean | "links", shown: boolean, load: () => Promise<KeyPcsDeps> = loadDeps, listed: readonly (Pick<Machine, "id" | "relay" | "server_id" | "state" | "pairing_refused"> & Partial<Pick<Machine, "error">>)[] = []): DesktopKeyPcs {
  const [{ targets: listedTargets, readFor, account }, setDirectory] = useState<{ targets: readonly AccountTarget[]; readFor?: string | undefined; account?: string | undefined }>({ targets: [] });
  const removals = useRemovals();
  // a PC removed here is still listed (its rows say Removed), but the window neither checks nor opens it
  const targets = useMemo(() => listedTargets.filter((pc) => pcRemoval(removals, pc.server_id, account) === undefined), [listedTargets, removals, account]);
  const [publicKey, setPublicKey] = useState<string | undefined>(undefined);
  const [expiredKey, setExpiredKey] = useState<string>();
  const [signInAgain, setSignInAgain] = useState<AccountSession | null>(null);
  const [removed, setRemoved] = useState<LinkSignIn & { readonly pcs: readonly ListedPcName[] }>();
  const [status, setStatus] = useState<ReadonlyMap<string, PcStatus>>(new Map());
  const [reads, setReads] = useState(0);
  const deps = useRef<KeyPcsDeps | null>(null);
  const checkedAt = useRef(new Map<string, number>());
  // the route each PC was listed on: one listed on another since (moved relays) is a new target, its old checks void
  const routes = useRef(new Map<string, string>());
  // each PC's latest check: an earlier one that ends later says nothing over it
  const latest = useRef(new Map<string, symbol>());
  // how many checks of each PC answered: a failed open is tried again once per newer one
  const answeredChecks = useRef(new Map<string, number>());
  // PCs whose open retry came due while the list was hidden: checked once it is shown, past RECHECK_MS
  const dueRetries = useRef(new Set<string>());
  // the minute's read is under way: the targets it lists are checked whatever the gate says
  const minuteRead = useRef(false);
  const visible = useRef(shown);
  visible.current = shown;
  const check = (pc: AccountTarget, force: boolean): void => {
    const now = Date.now();
    if (deps.current === null || !probeInSight(visible.current, document.hidden)) return;
    if (!force && pcProbeWait(now, checkedAt.current.get(pc.server_id) ?? -Infinity) > 0) return;
    checkedAt.current.set(pc.server_id, now);
    const asked = Symbol();
    latest.current.set(pc.server_id, asked);
    setStatus((current) => {
      const before = current.get(pc.server_id);
      const previous = before?.kind === "checking" ? before.previous : before;
      return new Map(current).set(pc.server_id, previous === undefined ? { kind: "checking" } : { kind: "checking", previous });
    });
    void deps.current.check(pc).catch(() => ({ kind: "offline", reason: "relay", at: Date.now() } as const))
      .then((found) => {
        if (latest.current.get(pc.server_id) !== asked) return;
        if (found.kind === "answered") answeredChecks.current.set(pc.server_id, (answeredChecks.current.get(pc.server_id) ?? 0) + 1);
        keepFinding(pc.server_id, found, pc);
        const result = displayFinding(pc.server_id, pc, found);
        setStatus((current) => new Map(current).set(pc.server_id, result));
      });
  };

  // The server can see the PC go away between two window probes. Keep that observation for
  // the next page too, without renewing its timestamp on unrelated roster updates.
  const lastSessions = useRef(new Map<string, string>());
  useEffect(() => {
    const next = new Map<string, string>();
    for (const machine of listed) {
      if (!isWindowPc(machine.id)) continue;
      const pc = targets.find(target => target.server_id === pcServerId(machine));
      if (!pc) continue;
      const state = relayAwayOnServer(machine) ?? machine.state;
      const key = targetRouteKey(pc);
      next.set(key, state);
      if (lastSessions.current.get(key) === state) continue;
      if (state === "off" || state === "unreachable") {
        const found: PcStatus = { kind: "offline", reason: state === "off" ? "pc" : "relay", at: Date.now() };
        keepFinding(pc.server_id, found, pc);
        setStatus(current => new Map(current).set(pc.server_id, found));
      } else if (state === "connected") {
        forgetOfflineFinding(pc.server_id);
        setStatus(current => {
          const before = current.get(pc.server_id);
          if (before?.kind !== "offline") return current;
          const result = new Map(current);
          result.delete(pc.server_id);
          return result;
        });
      }
    }
    lastSessions.current = next;
  }, [listed, targets]);

  useEffect(() => {
    if (!on) return;
    const again = (): void => setReads((count) => count + 1);
    let away = document.hidden;
    const left = (): void => { away = true; };
    const back = (): void => {
      if (document.hidden) { away = true; return; }
      if (away) { away = false; again(); }
    };
    window.addEventListener(ACCOUNT_SESSION_EVENT, again);
    window.addEventListener(ACCOUNT_PCS_CHANGED_EVENT, again);
    window.addEventListener("blur", left);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener(ACCOUNT_SESSION_EVENT, again);
      window.removeEventListener(ACCOUNT_PCS_CHANGED_EVENT, again);
      window.removeEventListener("blur", left);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [on]);

  useEffect(() => {
    if (!on) return;
    let live = true;
    void load().then(async (loaded) => {
      const read = await readKeyPcs(loaded, thisDeviceLabel(), (key) => {
        if (!live) return;
        deps.current = loaded;
        setPublicKey(key);
      });
      if (!live) return;
      deps.current = loaded;
      const next = read.kind === "listed" ? read.publicKey : undefined;
      setPublicKey(next);
      setRemoved(read.kind === "removed" ? { account: read.account, sign_in_id: read.sign_in_id, pcs: read.pcs ?? [] } : undefined);
      const nextTargets = read.kind === "listed" ? read.pcs : [];
      const routeWas = routes.current;
      routes.current = new Map(nextTargets.map((pc) => [pc.server_id, targetRouteKey(pc)]));
      if (readFor !== next) {
        latest.current.clear();
        checkedAt.current.clear();
        answeredChecks.current.clear();
        setStatus(new Map());
      } else {
        const listedIds = new Set(nextTargets.map((pc) => pc.server_id));
        // a PC listed on the route it was keeps its checks; one that moved loses them as an unlisted one does (a check of
        // its old route ending now is dropped, and its new route is checked past the gate), but its count of answered
        // checks, which only grows (windowPcTunnels compares it), stays
        const sameRoute = new Set(nextTargets.flatMap((pc) => routeWas.get(pc.server_id) === routes.current.get(pc.server_id) ? [pc.server_id] : []));
        for (const serverId of [...latest.current.keys()]) if (!sameRoute.has(serverId)) latest.current.delete(serverId);
        for (const serverId of [...checkedAt.current.keys()]) if (!sameRoute.has(serverId)) checkedAt.current.delete(serverId);
        for (const serverId of [...answeredChecks.current.keys()]) if (!listedIds.has(serverId)) answeredChecks.current.delete(serverId);
        setStatus((current) => {
          let changed = false;
          for (const serverId of current.keys()) if (!sameRoute.has(serverId)) { changed = true; break; }
          if (!changed) return current;
          const kept = new Map(current);
          for (const serverId of kept.keys()) if (!sameRoute.has(serverId)) kept.delete(serverId);
          return kept;
        });
      }
      setSignInAgain(read.kind === "no-key" ? read.session : null);
      setDirectory({ targets: nextTargets, readFor: next, account: read.kind === "listed" ? read.account : undefined });
    }).catch((error: unknown) => {
      // a read that failed says nothing new: the rows it would have changed stay as they were
      console.warn("Ovis: the account's PCs for this app could not be read", error instanceof Error ? error.name : error);
    });
    return () => { live = false; };
  }, [on, reads, load]);

  useEffect(() => {
    if (!on || !shown) return;
    // a list left open reads the account's PCs again each minute in a shown window, and the read checks each PC again
    // past the RECHECK_MS gate, which a read faster than the one before would otherwise fall short of: one that went off
    // or came back is told within about a minute, as the phone's list is
    const timer = setInterval(() => {
      if (document.hidden) return;
      minuteRead.current = true;
      setReads((count) => count + 1);
    }, RECHECK_MS);
    return () => clearInterval(timer);
  }, [on, shown]);

  useEffect(() => {
    // a due retry waits for a shown window: the read its return starts lists the PCs to check
    if (!on || !shown) return;
    const minute = minuteRead.current;
    minuteRead.current = false;
    for (const pc of targets) check(pc, (!document.hidden && dueRetries.current.delete(pc.server_id)) || minute);
  }, [on, targets, shown]);

  const directoryReady = publicKey !== undefined && readFor === publicKey;
  const earlyKey = directoryReady ? undefined : publicKey;
  // One grace per unconfirmed key, not per stream or read attempt. After it, leave the signer disconnected
  // so even a server without retained IDs expires its tunnels. Only an answered directory can resume it.
  useEffect(() => {
    if (earlyKey === undefined) return;
    const timer = setTimeout(() => setExpiredKey(earlyKey), WINDOW_PC_GRACE_MS);
    return () => clearTimeout(timer);
  }, [earlyKey]);
  const tunnels = useWindowPcTunnels({ enabled: on === true && (directoryReady || publicKey !== expiredKey), publicKey, store: deps.current?.store, reread: async () => {
    if (!deps.current) return [];
    const read = await readKeyPcs(deps.current, thisDeviceLabel());
    return read.kind === "listed" && read.publicKey === publicKey ? read.pcs : [];
  } }, { targets, status, listed, directoryReady }, {
    answered: answeredChecks.current, due: dueRetries.current,
    retry: (pc) => {
      if (probeInSight(visible.current, document.hidden)) check(pc, true);
      else dueRetries.current.add(pc.server_id);
    },
  });

  const pcs = useMemo(() => removed?.pcs ?? windowLinkPcs(listedTargets), [listedTargets, removed]);
  const accountOff = useMemo(() => new Set(targets.flatMap((pc) => pc.off === true ? [pc.server_id] : [])), [targets]);
  return {
    pcs,
    status,
    failures: tunnels.failures,
    awaitingRegistration: tunnels.awaitingRegistration,
    fallbackFor: tunnels.fallbackFor,
    accountOff,
    recheck: (serverId) => {
      // a PC whose roster did not come answers its checks all the same: the press offers it again, beside a new check
      tunnels.retry(serverId);
      const pc = targets.find((target) => target.server_id === serverId);
      if (pc !== undefined && visible.current) check(pc, true);
    },
    signInAgain,
    removedSignIn: removed === undefined ? undefined : { account: removed.account, sign_in_id: removed.sign_in_id },
    account,
    remove: (serverId) => {
      if (account !== undefined) markPcRemoved({ server_id: serverId, account, why: "here", at: accountNow() });
    },
    restore: (serverId) => clearPcRemoved(serverId),
  };
}
