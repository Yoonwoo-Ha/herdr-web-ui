/** The desktop adapter: sign only for this window's current key and keep each tunnel on its server. */
import { useEffect, useRef, useState } from "react";
import { isWindowPc, pcServerId, type Machine } from "../../../shared/machines.ts";
import { sign } from "../../../shared/relay-device.ts";
import { fromBase64Url } from "../../../shared/relay-pair-sas.ts";
import { accountPcSigns, answerAccountPcSign, ApiError, closeAccountPc, openAccountPc } from "../api.ts";
import { ACCOUNT_READ_WAIT_MS, pcOpenSlots, pcRetryDelay, windowCanOffer, type WindowOffer } from "../relay/pcHub.ts";
import type { AccountTarget } from "../relay/pcPick.ts";
import { pcRow } from "../relay/pcRow.ts";
import type { PcStatus } from "../relay/pcStatus.ts";
import type { RelayFailure } from "../relay/shellState.ts";
import { usePageVisible } from "../visibility.ts";
import { backoffDelay } from "../ws.ts";
import { accountDevice } from "./accountDevice.ts";
import type { AccountStore } from "./store.ts";

const REQUEST_MS = 10_000;
/**
 * How long a hidden window keeps its PCs open: a Mac window under another app reads hidden, and the server drops the
 * PCs 15 s after their signs stream ends, so a quick trip to another app would come back to PCs that were dropped and
 * reopened. Past this the PCs go, as when the window is closed to the tray, and the data they use stops.
 */
export const AWAY_KEEP_MS = 10 * 60_000;

/** An open's last outcome in one signs stream: a failed one waits for a newer answered check, a refused one for a roster change. */
type OpenAttempt = Exclude<WindowOffer, { state: "pending" }> | { readonly state: "pending"; readonly abort: AbortController };

interface WindowSignIn {
  readonly enabled: boolean;
  readonly publicKey: string | undefined;
  readonly store: AccountStore | undefined;
  readonly reread: () => Promise<readonly AccountTarget[]>;
}
interface WindowList {
  readonly targets: readonly AccountTarget[];
  readonly status: ReadonlyMap<string, PcStatus>;
  readonly listed: readonly Pick<Machine, "id" | "relay" | "server_id" | "pairing_refused">[];
}
interface WindowChecks {
  readonly answered: ReadonlyMap<string, number>;
  readonly due: Set<string>;
  readonly retry: (pc: AccountTarget) => void;
}

export function useWindowPcTunnels({ enabled, publicKey, store, reread }: WindowSignIn, { targets, status, listed }: WindowList, checks: WindowChecks): ReadonlyMap<string, RelayFailure> {
  const [failureReasons, setFailureReasons] = useState<ReadonlyMap<string, RelayFailure>>(new Map());
  // Electron hides the window on Close (to the tray), and another app over it reads hidden too: the server drops its
  // PCs once the page has been hidden for AWAY_KEEP_MS
  const pageShown = usePageVisible(AWAY_KEEP_MS);
  const roster = listed.map((machine) => `${machine.id}:${pcServerId(machine) ?? ""}:${machine.pairing_refused === true}`).sort().join(" ");

  const findings = useRef({ targets, status, roster, listed });
  const offerAnswered = useRef<(() => void) | null>(null);
  useEffect(() => {
    findings.current = { targets, status, roster, listed };
    offerAnswered.current?.();
  }, [targets, status, roster]);
  useEffect(() => {
    if (!enabled || !pageShown || publicKey === undefined || store === undefined) return;
    const lifetime = new AbortController();
    const previouslyOffered = new Set<string>();
    const triedPairings = new Map<string, string>();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    const connect = async () => {
      const connection = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, connection.signal]);
      const attempts = new Map<string, OpenAttempt>();
      const closed = new Set<string>();
      // A post-refusal read can be newer than the displayed directory. Keep its target for signing
      // only until the next directory replaces it (including removal).
      const freshTargets = new Map<string, { pc: AccountTarget; directory: readonly AccountTarget[] }>();
      const requestSignal = (extra?: AbortSignal) => AbortSignal.any(extra ? [signal, AbortSignal.timeout(REQUEST_MS), extra] : [signal, AbortSignal.timeout(REQUEST_MS)]);
      // A sign-in may end, or another begin, before its directory refresh lands. Never sign or answer with its old key then.
      const keyNow = async () => {
        const [current, session] = await Promise.all([store.get("signin_key"), store.get("session")]);
        return signal.aborted || current?.no == null || current.key.public_spki !== publicKey
          || session?.account !== current.account || session.sign_in_id !== current.sign_in_id ? null : current;
      };
      const failures = new Map<string, number>();
      const reasonFor = (id: string, reason?: RelayFailure): void => setFailureReasons((current) => {
        if (current.get(id) === reason) return current;
        const next = new Map(current);
        if (reason === undefined) next.delete(id); else next.set(id, reason);
        return next;
      });
      const openRetries = new Map<string, ReturnType<typeof setTimeout>>();
      const retried = (serverId: string): void => {
        reasonFor(serverId);
        failures.delete(serverId);
        clearTimeout(openRetries.get(serverId));
        openRetries.delete(serverId);
        checks.due.delete(serverId);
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
          checks.retry(pc);
          retryLater(serverId);
        })(), pcRetryDelay("desktop", failed - 1)));
      };
      try {
        for await (const line of accountPcSigns(publicKey, signal)) {
          if (signal.aborted) return;
          if ("ready" in line) {
            // Send opens independently: a server can ask for a signature while answering an open.
            offerAnswered.current = () => {
              const { targets: pcs, status: found, roster: listedNow, listed: machinesNow } = findings.current;
              const listedIds = new Set(pcs.map((pc) => pc.server_id));
              for (const [id, fresh] of freshTargets) {
                if (fresh.directory === pcs) listedIds.add(id);
                else freshTargets.delete(id);
              }
              const saved = new Map(machinesNow.flatMap(row => row.relay && !isWindowPc(row.id) ? [[row.relay.server_id, row] as const] : []));
              const listedWindowIds = new Set(machinesNow.flatMap((machine) => {
                if (!isWindowPc(machine.id)) return [];
                const serverId = pcServerId(machine);
                return serverId === undefined ? [] : [serverId];
              }));
              for (const [serverId, id] of triedPairings) {
                const row = saved.get(serverId);
                if (row?.id === id && row.pairing_refused || !row && listedWindowIds.has(serverId)) continue;
                triedPairings.delete(serverId);
              }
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
              for (const pc of pcs) closed.delete(pc.server_id);
              // Saved pairings connect on the server, independently of the directory and the probe.
              // Only a typed refusal asks for a new account read, once for that registration.
              for (const [serverId, row] of saved) {
                if (!row.pairing_refused || triedPairings.has(serverId)) continue;
                triedPairings.set(serverId, row.id);
                void (async () => {
                  let timer: ReturnType<typeof setTimeout> | undefined;
                  try {
                    const late = new Promise<readonly AccountTarget[]>(resolve => { timer = setTimeout(() => resolve([]), ACCOUNT_READ_WAIT_MS); });
                    const fresh = (await Promise.race([reread(), late])).find(pc => pc.server_id === serverId);
                    if (!fresh || await keyNow() === null || signal.aborted) return;
                    const now = findings.current;
                    if (!now.listed.some(pc => pc.id === row.id && pc.pairing_refused) ||
                      now.targets !== pcs && !now.targets.some(pc => pc.server_id === serverId)) return;
                    const abort = new AbortController();
                    const attempt: OpenAttempt = { state: "pending", abort };
                    closed.delete(serverId);
                    attempts.set(serverId, attempt);
                    freshTargets.set(serverId, { pc: fresh, directory: now.targets });
                    try {
                      await openAccountPc(fresh, publicKey, requestSignal(abort.signal), row.id);
                      if (attempts.get(serverId) === attempt) {
                        attempts.set(serverId, { state: "opened" });
                        previouslyOffered.add(serverId);
                        retried(serverId);
                      }
                    } finally {
                      if (attempts.get(serverId) === attempt) {
                        attempts.delete(serverId);
                        freshTargets.delete(serverId);
                      }
                    }
                  } catch {
                    // The saved row keeps the pairing's refusal, including when a PC lacks account-opens-all.
                  } finally { clearTimeout(timer); }
                })();
              }
              const wanted = pcOpenSlots({ adapter: "desktop", directory: pcs }, (pc) => !saved.has(pc.server_id) && windowCanOffer(attempts.get(pc.server_id), {
                reached: previouslyOffered.has(pc.server_id) || pcRow({ probe: found.get(pc.server_id) }).answer !== undefined,
                answered: checks.answered.get(pc.server_id) ?? 0, roster: listedNow,
              }));
              for (const pc of wanted) {
                const answered = checks.answered.get(pc.server_id) ?? 0;
                const openAbort = new AbortController();
                const attempt: OpenAttempt = { state: "pending", abort: openAbort };
                attempts.set(pc.server_id, attempt);
                previouslyOffered.add(pc.server_id);
                // The roster alone replaces a link: a refusal or failed request leaves the link in place until a retry opens it.
                void openAccountPc(pc, publicKey, requestSignal(openAbort.signal)).then(
                  () => {
                    if (signal.aborted) return;
                    if (attempts.get(pc.server_id) !== attempt) {
                      if (!findings.current.targets.some((target) => target.server_id === pc.server_id)) {
                        void closeAccountPc(pc.server_id, requestSignal()).catch(() => {});
                      }
                      return;
                    }
                    attempts.set(pc.server_id, { state: "opened" });
                    retried(pc.server_id);
                  },
                  (error: unknown) => {
                    if (signal.aborted || attempts.get(pc.server_id) !== attempt) return;
                    const listedThere = error instanceof ApiError && error.code === "already_listed";
                    if (listedThere) {
                      attempts.set(pc.server_id, { state: "refused", roster: listedNow });
                      retried(pc.server_id);
                    } else {
                      // Only the request deadline is known. Old servers collapse all tunnel errors to machine_unavailable.
                      const reason = error instanceof DOMException && error.name === "TimeoutError" ? "pc-unresponsive" : undefined;
                      attempts.set(pc.server_id, { state: "failed", answered, reason });
                      reasonFor(pc.server_id, reason);
                      if (!openRetries.has(pc.server_id)) retryLater(pc.server_id);
                    }
                    offerAnswered.current?.();
                  },
                );
              }
            };
            offerAnswered.current();
            continue;
          }
          const pc = freshTargets.get(line.server_id)?.pc ?? findings.current.targets.find((target) => target.server_id === line.server_id);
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
        if (!lifetime.signal.aborted) setFailureReasons(new Map());
        // a retry the stream's end cut short is checked when the list is read again (a sign-in, the window shown again)
        for (const [serverId, timer] of openRetries) { clearTimeout(timer); checks.due.add(serverId); }
        if (!lifetime.signal.aborted) offerAnswered.current = null;
      }
      if (!lifetime.signal.aborted) retry = setTimeout(() => { void connect(); }, backoffDelay(retries++));
    };
    void connect();
    return () => {
      lifetime.abort();
      setFailureReasons(new Map());
      clearTimeout(retry);
      offerAnswered.current = null;
    };
  }, [enabled, pageShown, publicKey, store]);

  return failureReasons;
}
