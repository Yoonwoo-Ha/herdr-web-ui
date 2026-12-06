/**
 * The desktop app asks its server to open the account's PCs this window's key may open by itself. The server carries
 * those connections, but only the window holds the key and signs their AUTH challenges. PCs the server did not add
 * keep their own-page links.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { isWindowPc, pcServerId, type Machine } from "../../../shared/machines.ts";
import { sign } from "../../../shared/relay-device.ts";
import { fromBase64Url } from "../../../shared/relay-pair-sas.ts";
import { accountPcSigns, answerAccountPcSign, ApiError, closeAccountPc, openAccountPc } from "../api.ts";
import type { AccountTarget } from "../relay/pcPick.ts";
import type { PcFinding, PcStatus, ProbeTarget } from "../relay/pcStatus.ts";
import type { RelayDevice } from "../relay/device.ts";
import { thisDeviceLabel } from "../phone.ts";
import { usePageVisible } from "../visibility.ts";
import { backoffDelay } from "../ws.ts";
import { accountDevice } from "./accountDevice.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, myPcs } from "./myPcs.ts";
import { AccountServiceError, indexedAccountService, SIGN_IN_AGAIN_CODES, type AccountService } from "./service.ts";
import { signInKey } from "./signInKey.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, type AccountSession, type AccountStore } from "./store.ts";

/** A PC is checked again at most this often by a read, and the list is read again this often while shown; Check again asks at once. */
export const RECHECK_MS = 60_000;
const REQUEST_MS = 10_000;
/**
 * A failed open is checked and tried again after this, then twice as long each time up to RECHECK_MS, until it opens or
 * is refused as already listed: a PC holds a key signed in after it joined the account for ten seconds (its join hold),
 * and the window gets no event of its own when that ends.
 */
export const OPEN_RETRY_MS = 10_000;
/**
 * How long a hidden window keeps its PCs open: a Mac window under another app reads hidden, and the server drops the
 * PCs 15 s after their signs stream ends, so a quick trip to another app would come back to PCs that were dropped and
 * reopened. Past this the PCs go, as when the window is closed to the tray, and the data they use stops.
 */
export const AWAY_KEEP_MS = 10 * 60_000;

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
  | { readonly kind: "listed"; readonly pcs: readonly AccountTarget[]; readonly publicKey?: string };

/** what an account PC the account has not heard from lately reads as: the relay had nobody for it, as a check would say */
export const ACCOUNT_OFF: PcFinding = { kind: "offline", reason: "pc" };

/**
 * The account's word on each PC no check has found anything of yet (a check under way included, and one that reached no
 * one who could say: the relay unreachable or turning this device away): off where it has not heard from the PC lately,
 * nothing where it has. A check's own finding of the PC is never replaced.
 */
function accountWord(current: ReadonlyMap<string, PcStatus>, targets: readonly AccountTarget[]): ReadonlyMap<string, PcStatus> {
  let next: Map<string, PcStatus> | null = null;
  for (const pc of targets) {
    const now = current.get(pc.server_id);
    const checking = now?.kind === "checking";
    const found = checking ? now.previous : now;
    const word = pc.off === true ? ACCOUNT_OFF : undefined;
    const unsaid = found?.kind === "offline" && found.reason !== "pc";
    if ((found !== undefined && found !== ACCOUNT_OFF && !unsaid) || found === word || (word === undefined && unsaid)) continue;
    next ??= new Map(current);
    if (checking) next.set(pc.server_id, word === undefined ? { kind: "checking" } : { kind: "checking", previous: word });
    else if (word === undefined) next.delete(pc.server_id);
    else next.set(pc.server_id, word);
  }
  return next ?? current;
}

/** The sign-ins whose key the service refused in this page: refused once, not asked on every read. */
const refused = new Set<string>();

export async function readKeyPcs(deps: Omit<KeyPcsDeps, "check">, label: string): Promise<KeyPcsRead> {
  const session = await deps.service.session();
  if (session === undefined || session.sign_in_id === undefined) return { kind: "signed-out" };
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
  const [listed, devices] = await Promise.all([deps.service.forSignIn(session).listPcs(), deps.devices()]);
  const now = Date.now();
  return { kind: "listed", publicKey: key.key.public_spki, pcs: deps.openable(myPcs(listed, devices, { now, account: session.account, registered: true }), { account: session.account, devices, now }) };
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

/** An open's last outcome in one signs stream: a failed one waits for a newer answered check, a refused one for a roster change. */
type OpenAttempt =
  | { readonly state: "pending"; readonly abort: AbortController }
  | { readonly state: "opened" }
  | { readonly state: "failed"; readonly answered: number }
  | { readonly state: "refused"; readonly roster: string };

/**
 * `links`: a fallback page can list other PCs but cannot open them on its server. `shown` only gates probes.
 * `listed`: the window's roster; a PC refused as already listed there is offered again once it changes.
 */
export function useDesktopKeyPcs(on: boolean | "links", shown: boolean, load: () => Promise<KeyPcsDeps> = loadDeps, listed: readonly Pick<Machine, "id" | "relay" | "server_id">[] = []): DesktopKeyPcs {
  const [targets, setTargets] = useState<readonly AccountTarget[]>([]);
  const [publicKey, setPublicKey] = useState<string | undefined>(undefined);
  const [signInAgain, setSignInAgain] = useState<AccountSession | null>(null);
  const [status, setStatus] = useState<ReadonlyMap<string, PcStatus>>(new Map());
  const [reads, setReads] = useState(0);
  const deps = useRef<KeyPcsDeps | null>(null);
  const readKey = useRef<string | undefined>(undefined);
  const checkedAt = useRef(new Map<string, number>());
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
  // Electron hides the window on Close (to the tray), and another app over it reads hidden too: the server drops its
  // PCs once the page has been hidden for AWAY_KEEP_MS
  const pageShown = usePageVisible(AWAY_KEEP_MS);
  const roster = listed.map((machine) => `${machine.id}:${machine.relay?.server_id ?? machine.server_id ?? ""}`).sort().join(" ");

  const check = (pc: AccountTarget, force: boolean): void => {
    const now = Date.now();
    if (deps.current === null || (!force && now - (checkedAt.current.get(pc.server_id) ?? -Infinity) < RECHECK_MS)) return;
    checkedAt.current.set(pc.server_id, now);
    const asked = Symbol();
    latest.current.set(pc.server_id, asked);
    setStatus((current) => {
      const before = current.get(pc.server_id);
      const previous = before?.kind === "checking" ? before.previous : before;
      return new Map(current).set(pc.server_id, previous === undefined ? { kind: "checking" } : { kind: "checking", previous });
    });
    void deps.current.check(pc).catch((): PcStatus => ({ kind: "offline", reason: "relay", at: Date.now() }))
      .then((found) => {
        if (latest.current.get(pc.server_id) !== asked) return;
        if (found.kind === "answered") answeredChecks.current.set(pc.server_id, (answeredChecks.current.get(pc.server_id) ?? 0) + 1);
        // a check that reached no one who could say (the relay unreachable, or turning this device away) leaves a PC the
        // account calls off where it was
        const off = (findings.current.targets.find((target) => target.server_id === pc.server_id) ?? pc).off === true;
        setStatus((current) => new Map(current).set(pc.server_id, off && found.kind === "offline" && found.reason !== "pc" ? ACCOUNT_OFF : found));
      });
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
      const read = await readKeyPcs(loaded, thisDeviceLabel());
      if (!live) return;
      deps.current = loaded;
      const next = read.kind === "listed" ? read.publicKey : undefined;
      const nextTargets = read.kind === "listed" ? read.pcs : [];
      if (readKey.current !== next) {
        readKey.current = next;
        latest.current.clear();
        checkedAt.current.clear();
        answeredChecks.current.clear();
        setStatus(new Map());
        setPublicKey(next);
      } else {
        const listedIds = new Set(nextTargets.map((pc) => pc.server_id));
        for (const serverId of [...latest.current.keys()]) if (!listedIds.has(serverId)) latest.current.delete(serverId);
        for (const serverId of [...checkedAt.current.keys()]) if (!listedIds.has(serverId)) checkedAt.current.delete(serverId);
        for (const serverId of [...answeredChecks.current.keys()]) if (!listedIds.has(serverId)) answeredChecks.current.delete(serverId);
        setStatus((current) => {
          let changed = false;
          for (const serverId of current.keys()) if (!listedIds.has(serverId)) { changed = true; break; }
          if (!changed) return current;
          const kept = new Map(current);
          for (const serverId of kept.keys()) if (!listedIds.has(serverId)) kept.delete(serverId);
          return kept;
        });
      }
      // a PC the account has not heard from lately waits in the off fold while it is checked, never as a spinner among
      // the PCs that are on; a check that answers moves it up
      setStatus((current) => accountWord(current, nextTargets));
      setSignInAgain(read.kind === "no-key" ? read.session : null);
      setTargets(nextTargets);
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

  const findings = useRef({ targets, status, roster, listed });
  const offerAnswered = useRef<(() => void) | null>(null);
  useEffect(() => {
    findings.current = { targets, status, roster, listed };
    offerAnswered.current?.();
  }, [targets, status, roster]);
  useEffect(() => {
    const store = deps.current?.store;
    if (on !== true || !pageShown || publicKey === undefined || store === undefined) return;
    const lifetime = new AbortController();
    const previouslyOffered = new Set<string>();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    const connect = async () => {
      const connection = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, connection.signal]);
      const attempts = new Map<string, OpenAttempt>();
      const closed = new Set<string>();
      const requestSignal = (extra?: AbortSignal) => AbortSignal.any(extra ? [signal, AbortSignal.timeout(REQUEST_MS), extra] : [signal, AbortSignal.timeout(REQUEST_MS)]);
      // A sign-in may end, or another begin, before its directory refresh lands. Never sign or answer with its old key then.
      const keyNow = async () => {
        const [current, session] = await Promise.all([store.get("signin_key"), store.get("session")]);
        return signal.aborted || current?.no == null || current.key.public_spki !== publicKey
          || session?.account !== current.account || session.sign_in_id !== current.sign_in_id ? null : current;
      };
      const failures = new Map<string, number>();
      const openRetries = new Map<string, ReturnType<typeof setTimeout>>();
      const retried = (serverId: string): void => {
        failures.delete(serverId);
        clearTimeout(openRetries.get(serverId));
        openRetries.delete(serverId);
        dueRetries.current.delete(serverId);
      };
      const retryLater = (serverId: string): void => {
        const failed = (failures.get(serverId) ?? 0) + 1;
        failures.set(serverId, failed);
        clearTimeout(openRetries.get(serverId));
        openRetries.set(serverId, setTimeout(() => void (async () => {
          openRetries.delete(serverId);
          // another sign-in, or a PC the account no longer lists (looked up once the key is read), ends its retries
          // a store that could not be read says nothing: the next retry reads it again
          const key = await keyNow().catch(() => undefined);
          if (key === undefined) { if (!signal.aborted) retryLater(serverId); return; }
          if (signal.aborted) return;
          const state = attempts.get(serverId)?.state;
          const pc = findings.current.targets.find((target) => target.server_id === serverId);
          if (key === null || state === "opened" || state === "refused" || pc === undefined) {
            if (!signal.aborted) retried(serverId);
            return;
          }
          // its answer offers the PC again (offerAnswered); a check that finds it off leaves the next retry to try again.
          // A hidden list or window checks nothing: the PC is checked once the list is read again.
          if (visible.current && !document.hidden) check(pc, true); else dueRetries.current.add(serverId);
          retryLater(serverId);
        })(), Math.min(RECHECK_MS, OPEN_RETRY_MS * 2 ** (failed - 1))));
      };
      try {
        for await (const line of accountPcSigns(publicKey, signal)) {
          if (signal.aborted) return;
          if ("ready" in line) {
            // Send opens independently: a server can ask for a signature while answering an open.
            offerAnswered.current = () => {
              const { targets: pcs, status: found, roster: listedNow, listed: machinesNow } = findings.current;
              const listedIds = new Set(pcs.map((pc) => pc.server_id));
              const listedWindowIds = new Set(machinesNow.flatMap((machine) => {
                if (!isWindowPc(machine.id)) return [];
                const serverId = pcServerId(machine);
                return serverId === undefined ? [] : [serverId];
              }));
              for (const serverId of new Set([...attempts.keys(), ...previouslyOffered, ...listedWindowIds])) {
                if (listedIds.has(serverId)) continue;
                const last = attempts.get(serverId);
                if (last?.state === "pending") last.abort.abort();
                attempts.delete(serverId);
                previouslyOffered.delete(serverId);
                retried(serverId);
                if ((last?.state !== "refused" || listedWindowIds.has(serverId)) && !closed.has(serverId)) {
                  closed.add(serverId);
                  void closeAccountPc(serverId, requestSignal()).catch(() => {
                    // Best-effort cleanup: an older server without /close drops the PC when the stream ends.
                  });
                }
              }
              for (const pc of pcs) {
                closed.delete(pc.server_id);
                const now = found.get(pc.server_id);
                const shownNow = now?.kind === "checking" ? now.previous : now;
                if (shownNow?.kind !== "answered" && !previouslyOffered.has(pc.server_id)) continue;
                const answered = answeredChecks.current.get(pc.server_id) ?? 0;
                const last = attempts.get(pc.server_id);
                if (last?.state === "pending" || last?.state === "opened" || (last?.state === "failed" && last.answered >= answered)
                  || (last?.state === "refused" && last.roster === listedNow)) continue;
                const openAbort = new AbortController();
                const attempt: OpenAttempt = { state: "pending", abort: openAbort };
                attempts.set(pc.server_id, attempt);
                previouslyOffered.add(pc.server_id);
                // The roster alone replaces a link: a refusal or failed request leaves the link in place until a retry opens it.
                void openAccountPc(pc, publicKey, requestSignal(openAbort.signal)).then(
                  () => {
                    if (attempts.get(pc.server_id) !== attempt) {
                      if (!signal.aborted && !findings.current.targets.some((target) => target.server_id === pc.server_id)) {
                        void closeAccountPc(pc.server_id, requestSignal()).catch(() => {});
                      }
                      return;
                    }
                    attempts.set(pc.server_id, { state: "opened" });
                    retried(pc.server_id);
                  },
                  (error: unknown) => {
                    if (attempts.get(pc.server_id) !== attempt) return;
                    const listedThere = error instanceof ApiError && error.code === "already_listed";
                    attempts.set(pc.server_id, listedThere ? { state: "refused", roster: listedNow } : { state: "failed", answered });
                    if (listedThere) retried(pc.server_id);
                    else if (!signal.aborted && !openRetries.has(pc.server_id)) retryLater(pc.server_id);
                    if (!signal.aborted) offerAnswered.current?.();
                  },
                );
              }
            };
            offerAnswered.current();
            continue;
          }
          const pc = findings.current.targets.find((target) => target.server_id === line.server_id);
          if (pc === undefined || !attempts.has(line.server_id)) continue;
          void (async () => {
            const current = await keyNow();
            if (current === null) return;
            const signature = await sign(accountDevice({ v: 1, ...pc }, current.key), fromBase64Url(line.nonce), line.server_id);
            // signing takes a while: the sign-in may have changed meanwhile
            if (await keyNow() !== null) await answerAccountPcSign(line.id, signature, requestSignal());
          })().catch(() => {
            // An expired or unsignable challenge fails its admission, not the whole stream.
          });
        }
      } catch (error) {
        // An older host or a window this host refuses still has the own-page links.
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return;
      } finally {
        connection.abort();
        // a retry the stream's end cut short is checked when the list is read again (a sign-in, the window shown again)
        for (const [serverId, timer] of openRetries) { clearTimeout(timer); dueRetries.current.add(serverId); }
        if (!lifetime.signal.aborted) offerAnswered.current = null;
      }
      if (!lifetime.signal.aborted) retry = setTimeout(() => { void connect(); }, backoffDelay(retries++));
    };
    void connect();
    return () => {
      lifetime.abort();
      clearTimeout(retry);
      offerAnswered.current = null;
    };
  }, [on, pageShown, publicKey]);

  const pcs = useMemo(() => targets.map((pc) => ({ server_id: pc.server_id, name: pc.name ?? null })), [targets]);
  return {
    pcs,
    status,
    recheck: (serverId) => { const pc = targets.find((target) => target.server_id === serverId); if (pc !== undefined && visible.current) check(pc, true); },
    signInAgain,
  };
}
