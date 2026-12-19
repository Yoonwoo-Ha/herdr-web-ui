import { useEffect, useLayoutEffect, useRef } from "react";
import { ACCOUNT_SIGN_OUT_EVENT } from "../../../../../packages/account/service.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, watchAccountWrites, type AccountStore } from "../../../../../packages/account/store.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { pcServerId, type Machine } from "../../../../../packages/protocol/machines.ts";
import { thisDeviceLabel } from "../phone.ts";
import { usePageVisible } from "../visibility.ts";
import { OtherPcs, otherPcServer, type OtherPcCandidate, type OtherPcsDeps } from "../relay/otherPcs.ts";
import { pagePcDeps } from "../relay/pagePcDeps.ts";
import { pcOpenability } from "../relay/pcOpenability.ts";
import { PC_RECHECK_MS } from "../relay/pcHub.ts";
import { pcRemoval, type PcRemoval } from "../relay/removedPcs.ts";
import type { openRelayTransport } from "../relay/transport.ts";
import { failureOf, forgetsDevice } from "../relay/shellState.ts";
import { browserPairTarget, forgetBrowserPair, type BrowserApproval } from "./browserPairing.ts";
import { useBrowserPairing } from "./useBrowserPairing.ts";
import { accountDevice, withAccountDevice } from "./accountDevice.ts";
import type { ListedAccountPc, usePageAccountCheck } from "./useAccountPcs.ts";

/** The browser signs for itself. No pairing, admission or signing request goes through the page's host. */
export function browserPcOpen(store: AccountStore = indexedAccountStore, open?: typeof openRelayTransport): OtherPcsDeps["open"] {
  return async (serverId, signal, fatal, pc) => {
    const bound = pc.browser;
    if (!bound || pc.server_id !== serverId) throw new SignedOutError();
    const [{ indexedDeviceStore }, connect] = await Promise.all([
      import("../relay/device.ts"), open ?? import("../relay/transport.ts").then(module => module.openRelayTransport),
    ]);
    const [session, key, pairs] = await Promise.all([store.get("session"),
      bound.pairedAt ? undefined : store.get("signin_key"), bound.pairedAt ? store.get("browser_pairs") : undefined]);
    signal.throwIfAborted();
    if (session?.account !== bound.account || session.sign_in_id !== bound.signInId) throw new SignedOutError();
    const offer = { v: 1 as const, server_id: serverId, relay: pc.relay, server_public_key: bound.serverPublicKey, ...(pc.name ? { name: pc.name } : {}) };
    if (bound.pairedAt) {
      const pair = pairs?.devices[serverId];
      if (!pair || pairs?.account !== bound.account || pairs.sign_in_id !== bound.signInId ||
        pair.server_public_key !== bound.serverPublicKey || pair.added_at !== bound.pairedAt || pair.device_id !== bound.deviceId) throw new SignedOutError();
      const device = { ...accountDevice(offer, pair.key), device_id: pair.device_id };
      const revoked = async (error: unknown) => {
        if (!forgetsDevice(failureOf(error, { code: false, paired: true }))) return;
        await forgetBrowserPair(store, { account: bound.account, sign_in_id: bound.signInId }, serverId, pair)
          .catch(() => console.warn("Ovis: could not forget a revoked browser pairing"));
      };
      try {
        return await connect(offer, { store: withAccountDevice(indexedDeviceStore, device), label: thisDeviceLabel(), signal,
          onFatal: error => { void revoked(error); fatal(error); } });
      } catch (error) { await revoked(error); throw error; }
    }
    if (key?.account !== bound.account || key.sign_in_id !== bound.signInId || key.no === null) throw new SignedOutError();
    return connect(offer, { store: withAccountDevice(indexedDeviceStore, accountDevice(offer, key.key)),
      accountOpensAll: true, label: thisDeviceLabel(), signal, onFatal: fatal });
  };
}

export function browserOtherPcs(): OtherPcs {
  return new OtherPcs({ ...pagePcDeps(), open: browserPcOpen() });
}

/** Keep a working server route (SSH, address or paired PC). A shared watch link can coexist with our own device tree. */
export function browserCandidates(directory: readonly ListedAccountPc[], machines: readonly Machine[], ownId: string,
  account: string, signInId: string, removals: readonly PcRemoval[], approved?: ReadonlyMap<string, BrowserApproval>): OtherPcCandidate[] {
  const listed = new Set([ownId]);
  for (const machine of machines) {
    const id = pcServerId(machine);
    if (id && otherPcServer(machine.id) === null && (machine.id === "local" || !machine.view_only)) listed.add(id);
  }
  return directory.flatMap((pc): OtherPcCandidate[] => {
    if (!("joined" in pc) || !pc.joined || listed.has(pc.server_id) || pcRemoval(removals, pc.server_id, account)) return [];
    if (approved) {
      const target = browserPairTarget(pc);
      const pair = approved.get(pc.server_id);
      if (!target || pair?.added_at !== target.addedAt) return [];
      listed.add(pc.server_id);
      return [{ server_id: pc.server_id, name: pc.name, relay: target.offer.relay, browser: {
        account, signInId, serverPublicKey: target.offer.server_public_key, pairedAt: target.addedAt, deviceId: pair.device_id,
      } }];
    }
    const way = pcOpenability(pc, { keyed: true });
    if (!way.open) return [];
    listed.add(pc.server_id);
    return [{ server_id: pc.server_id, name: pc.name, relay: way.target.relay,
      browser: { account, signInId, serverPublicKey: way.target.server_public_key } }];
  });
}

type AccountCheck = ReturnType<typeof usePageAccountCheck>["accountCheck"];

/** Reuse this page's verified directory and presence checks. Opening and closing belong to OtherPcs. */
export function useBrowserTrees(others: OtherPcs | null, check: AccountCheck, machines: readonly Machine[], ownId: string | null,
  removals: readonly PcRemoval[], shown: boolean, refresh: () => void) {
  const account = check?.account;
  const store = check?.source.store ?? indexedAccountStore;
  const signInId = check?.pcs.browserSignInId ?? check?.pcs.pairSignInId;
  const directory = check?.pcs.directory;
  const joined = check?.joined && !check.autoLink;
  useEffect(() => others ? watchAccountWrites() : undefined, [others]);
  const pairing = useBrowserPairing(joined ? others : null, store, account, check?.pcs.pairSignInId, directory, ownId, removals);
  const approved = check?.pcs.pairSignInId ? pairing.approved : undefined;
  // Clearing the rows changes the roster, which itself reruns the effect. An ended listing stays
  // ineligible until the account reader returns a fresh directory for the current sign-in.
  const endedDirectory = useRef<typeof directory>(undefined);
  useLayoutEffect(() => {
    if (others === null) return;
    others.setCandidates(joined && directory && directory !== endedDirectory.current && ownId && account && signInId
      ? browserCandidates(directory, machines, ownId, account, signInId, removals, approved) : []);
  }, [others, joined, directory, machines, ownId, account, signInId, removals, approved]);
  useLayoutEffect(() => {
    if (others === null) return;
    return () => others.setCandidates([]);
  }, [others]);
  useEffect(() => {
    if (!others || !signInId) return;
    let live = true;
    const ended = () => {
      endedDirectory.current = directory;
      pairing.cancel();
      others.setCandidates([]);
    };
    const checkSession = () => {
      void store.get("session").then(session => {
        if (live && (session?.account !== account || session?.sign_in_id !== signInId)) ended();
      }, () => { if (live) ended(); });
    };
    window.addEventListener(ACCOUNT_SIGN_OUT_EVENT, ended);
    window.addEventListener(ACCOUNT_SESSION_EVENT, checkSession);
    window.addEventListener("focus", checkSession);
    return () => {
      live = false;
      window.removeEventListener(ACCOUNT_SIGN_OUT_EVENT, ended);
      window.removeEventListener(ACCOUNT_SESSION_EVENT, checkSession);
      window.removeEventListener("focus", checkSession);
    };
  }, [others, store, account, signInId, directory, pairing.cancel]);
  // usePageAccountCheck refreshes immediately on return. Restart the poll from that read.
  const visible = usePageVisible();
  useEffect(() => {
    if (!others || !shown || !visible || !account) return;
    const timer = setInterval(refresh, PC_RECHECK_MS);
    return () => clearInterval(timer);
  }, [others, shown, visible, account, refresh]);
  return pairing.action;
}
