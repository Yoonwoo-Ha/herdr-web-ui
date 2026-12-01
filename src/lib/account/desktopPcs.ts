/**
 * The desktop app's own way to the account's other PCs (docs/account.md, "The desktop app"): its window signs in to
 * each with the key its own sign-in registered (signInKey.ts), on that PC's page of the app's server (shellMode.ts
 * desktopShellPage), as app.ovis.sh does, so no PC has to add it for the window (useAccountPcs.ts). The rows are the
 * account's PCs this key may open by itself (pcPick.ts accountOpenablePcs), each checked through the relay as the hosted
 * app checks its PCs, when the list is read: as the sidebar mounts, on a sign-in, and when the window comes back, a PC
 * at most once a minute unless the person asks again. A sign-in with no key of its own (made before the app registered
 * keys: the service takes one only within ten minutes of a sign-in) is told once to sign in again (`signInAgain`).
 */
import { useEffect, useMemo, useRef, useState } from "react";

import type { PcStatus, ProbeTarget } from "../relay/pcStatus.ts";
import type { RelayDevice } from "../relay/device.ts";
import { thisDeviceLabel } from "../phone.ts";
import { myPcs } from "./myPcs.ts";
import { AccountServiceError, indexedAccountService, SIGN_IN_AGAIN_CODES, type AccountService } from "./service.ts";
import { signInKey } from "./signInKey.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, type AccountSession, type AccountStore } from "./store.ts";

/** A PC is checked again at most this often by a read; Check again asks at once. */
const RECHECK_MS = 60_000;

export interface KeyPcsDeps {
  readonly service: AccountService;
  readonly store: AccountStore;
  readonly devices: () => Promise<readonly RelayDevice[]>;
  readonly openable: typeof import("../relay/pcPick.ts").accountOpenablePcs;
  readonly check: (pc: ProbeTarget) => Promise<Exclude<PcStatus, { kind: "checking" }>>;
}

export type KeyPcsRead =
  | { readonly kind: "signed-out" }
  /** the sign-in has no key of its own, and the service would not take one now */
  | { readonly kind: "no-key"; readonly session: AccountSession }
  | { readonly kind: "listed"; readonly pcs: readonly ProbeTarget[] };

/** The sign-ins whose key the service refused in this page: refused once, not asked on every read. */
const refused = new Set<string>();

export async function readKeyPcs(deps: Omit<KeyPcsDeps, "check">, label: string): Promise<KeyPcsRead> {
  const session = await deps.service.session();
  if (session === undefined || session.sign_in_id === undefined) return { kind: "signed-out" };
  const kept = await deps.store.get("signin_key");
  const registered = kept !== undefined && kept.account === session.account && kept.sign_in_id === session.sign_in_id && kept.no !== null;
  if (!registered) {
    const signIn = `${session.account} ${session.sign_in_id}`;
    if (refused.has(signIn)) return { kind: "no-key", session };
    // only a refusal a sign-in again answers ends here; any other failure (a service that could not be reached or
    // answered 5xx or 429, a sign-in that ended meanwhile) throws, and the next read asks again
    try {
      // a service without device keys yet (G5): nothing to open by key, and signing in again would not change that
      if (await signInKey(deps.store, deps.service, session, label) === null) return { kind: "listed", pcs: [] };
    } catch (error) {
      if (!(error instanceof AccountServiceError && SIGN_IN_AGAIN_CODES.includes(error.code))) throw error;
      refused.add(signIn);
      return { kind: "no-key", session };
    }
  }
  const [listed, devices] = await Promise.all([deps.service.forSignIn(session).listPcs(), deps.devices()]);
  const now = Date.now();
  return { kind: "listed", pcs: deps.openable(myPcs(listed, devices, { now, account: session.account, registered: true }), { account: session.account, devices, now }) };
}

const loadDeps = async (): Promise<KeyPcsDeps> => {
  const [{ indexedDeviceStore }, { accountOpenablePcs }, { checkPc }] = await Promise.all([import("../relay/device.ts"), import("../relay/pcPick.ts"), import("../relay/pcStatus.ts")]);
  return {
    service: indexedAccountService, store: indexedAccountStore, devices: () => indexedDeviceStore.list(), openable: accountOpenablePcs,
    check: (pc) => checkPc(pc, { relay: (url) => new WebSocket(url) }),
  };
};

export interface DesktopKeyPcs {
  readonly pcs: readonly { readonly server_id: string; readonly name: string | null }[];
  readonly status: ReadonlyMap<string, PcStatus>;
  readonly recheck: (serverId: string) => void;
  /** the sign-in to sign in again for, so its key can be registered; null when there is none to ask about */
  readonly signInAgain: AccountSession | null;
}

/** `on`: the desktop app's window, driving; `shown`: the list is in sight, so its checks may run. */
export function useDesktopKeyPcs(on: boolean, shown: boolean, load: () => Promise<KeyPcsDeps> = loadDeps): DesktopKeyPcs {
  const [targets, setTargets] = useState<readonly ProbeTarget[]>([]);
  const [signInAgain, setSignInAgain] = useState<AccountSession | null>(null);
  const [status, setStatus] = useState<ReadonlyMap<string, PcStatus>>(new Map());
  const [reads, setReads] = useState(0);
  const deps = useRef<KeyPcsDeps | null>(null);
  const checkedAt = useRef(new Map<string, number>());
  // each PC's latest check: an earlier one that ends later says nothing over it
  const latest = useRef(new Map<string, number>());
  const visible = useRef(shown);
  visible.current = shown;

  const check = (pc: ProbeTarget, force: boolean): void => {
    const now = Date.now();
    if (deps.current === null || (!force && now - (checkedAt.current.get(pc.server_id) ?? -Infinity) < RECHECK_MS)) return;
    checkedAt.current.set(pc.server_id, now);
    const asked = (latest.current.get(pc.server_id) ?? 0) + 1;
    latest.current.set(pc.server_id, asked);
    setStatus((current) => {
      const before = current.get(pc.server_id);
      const previous = before?.kind === "checking" ? before.previous : before;
      return new Map(current).set(pc.server_id, previous === undefined ? { kind: "checking" } : { kind: "checking", previous });
    });
    void deps.current.check(pc).catch((): PcStatus => ({ kind: "offline", reason: "relay", at: Date.now() }))
      .then((found) => { if (latest.current.get(pc.server_id) === asked) setStatus((current) => new Map(current).set(pc.server_id, found)); });
  };

  useEffect(() => {
    if (!on) return;
    const again = (): void => setReads((count) => count + 1);
    let away = false;
    const left = (): void => { away = true; };
    const back = (): void => {
      if (document.hidden) { away = true; return; }
      if (away) { away = false; again(); }
    };
    window.addEventListener(ACCOUNT_SESSION_EVENT, again);
    window.addEventListener("blur", left);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener(ACCOUNT_SESSION_EVENT, again);
      window.removeEventListener("blur", left);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [on]);

  useEffect(() => {
    if (!on) return;
    let live = true;
    void load().then(async (loaded) => {
      deps.current = loaded;
      const read = await readKeyPcs(loaded, thisDeviceLabel());
      if (!live) return;
      setSignInAgain(read.kind === "no-key" ? read.session : null);
      setTargets(read.kind === "listed" ? read.pcs : []);
    }).catch((error: unknown) => {
      // a read that failed says nothing new: the rows it would have changed stay as they were
      console.warn("Ovis: the account's PCs for this app could not be read", error instanceof Error ? error.name : error);
    });
    return () => { live = false; };
  }, [on, reads, load]);

  useEffect(() => {
    if (shown) for (const pc of targets) check(pc, false);
  }, [targets, shown]);

  const pcs = useMemo(() => targets.map((pc) => ({ server_id: pc.server_id, name: pc.name ?? null })), [targets]);
  return {
    pcs,
    status,
    recheck: (serverId) => { const pc = targets.find((target) => target.server_id === serverId); if (pc !== undefined && visible.current) check(pc, true); },
    signInAgain,
  };
}
