/** The desktop adapter: sign only for this window's current key and keep each tunnel on its server. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { isWindowPc, pcServerId, type Machine } from "../../../../../packages/protocol/machines.ts";
import { sign } from "../../../../../packages/mux/relay-device.ts";
import { fromBase64Url } from "../../../../../packages/crypto/relay-pair-sas.ts";
import { accountPcSigns, answerAccountPcSign, closeAccountPc, openAccountPc } from "../api.ts";
import { ApiError, type AccountPcSignLine } from "@ovis/sdk/host";
import { ACCOUNT_READ_WAIT_MS, NO_ROSTER_MS, pcOpenSlots, pcRetryDelay, rosterUsable, windowCanOffer, type WindowOffer } from "../relay/pcHub.ts";
import type { AccountTarget } from "../relay/pcPick.ts";
import { pcRow } from "../relay/pcRow.ts";
import { herdrAwayOnServer } from "../relay/pcSession.ts";
import type { PcStatus } from "../relay/pcStatus.ts";
import type { RelayFailure } from "../relay/shellState.ts";
import { SecurityOfferChangedError } from "../relay/channel.ts";
import { clearPcRefusal, onPcRefusals, pcRefusal, pcRefusals, refusePc } from "../relay/pcRefusals.ts";
import { usePageVisible } from "../visibility.ts";
import { backoffDelay } from "../ws.ts";
import { accountDevice } from "./accountDevice.ts";
import type { AccountStore } from "../../../../../packages/account/store.ts";

/**
 * Why a window open failed, as the row says it, and whether its checks go on offering it again. A changed security offer
 * (the server's `offer_changed`, DESIGN 2.3) is final, kept for the PC in pcRefusals, which every retry here reads.
 * Only the request deadline is known otherwise: old servers collapse all tunnel errors to machine_unavailable.
 */
export function windowOpenFailed(error: unknown): RelayFailure | undefined {
  if (error instanceof ApiError && error.code === "offer_changed") return "offer-changed";
  return error instanceof DOMException && error.name === "TimeoutError" ? "pc-unresponsive" : undefined;
}

const REQUEST_MS = 10_000;
// The machines/events and signs streams stay open on this origin. Three outstanding
// opens leave a sixth HTTP/1.1 connection for the signature POST their completion needs.
const OPEN_REQUESTS = 3;
/**
 * How long a hidden window keeps its PCs open: a Mac window under another app reads hidden, and the server drops the
 * PCs 15 s after their signs stream ends, so a quick trip to another app would come back to PCs that were dropped and
 * reopened. Past this the PCs go, as when the window is closed to the tray, and the data they use stops.
 */
export const AWAY_KEEP_MS = 10 * 60_000;

/** An open's last outcome in one signs stream: a failed one waits for a newer answered check, a refused one for a roster change. */
type OpenAttempt = Exclude<WindowOffer, { state: "pending" }> | { readonly state: "pending"; readonly abort: AbortController };

interface PairingRead {
  readonly id: string;
  /** A failed read waits for a new directory. Otherwise the read is in flight or has spent the try. */
  failedDirectory?: readonly AccountTarget[];
}

interface WindowSignIn {
  readonly enabled: boolean;
  readonly publicKey: string | undefined;
  readonly store: AccountStore | undefined;
  readonly reread: () => Promise<readonly AccountTarget[]>;
}
interface WindowList {
  readonly directoryReady: boolean;
  readonly targets: readonly AccountTarget[];
  readonly status: ReadonlyMap<string, PcStatus>;
  readonly listed: readonly (Pick<Machine, "id" | "relay" | "server_id" | "state" | "pairing_refused"> & Partial<Pick<Machine, "error">>)[];
}
interface WindowChecks {
  readonly answered: ReadonlyMap<string, number>;
  readonly due: Set<string>;
  readonly retry: (pc: AccountTarget) => void;
}

export interface WindowPcTunnels {
  readonly failures: ReadonlyMap<string, RelayFailure>;
  readonly awaitingRegistration: ReadonlySet<string>;
  readonly fallbackFor: (machineId: string) => boolean;
  /** Check again on a PC whose roster did not come: offered once more, as the page's retry does */
  readonly retry: (serverId: string) => void;
}

/** The window PC the server lists for `serverId`, by the roster the window shows. */
function listedWindowPc(listed: WindowList["listed"], serverId: string): WindowList["listed"][number] | undefined {
  return listed.find((machine) => isWindowPc(machine.id) && pcServerId(machine) === serverId);
}

export function useWindowPcTunnels({ enabled, publicKey, store, reread }: WindowSignIn, { targets, status, listed, directoryReady }: WindowList, checks: WindowChecks): WindowPcTunnels {
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, RelayFailure | "awaiting-registration">>(new Map());
  // each refused saved pairing's account-key try: in flight from its directory read until its window PC is listed, then
  // done (failed, or handed to that window PC). A refused pairing with no entry yet is waiting for its try to start.
  const [fallbackTries, setFallbackTries] = useState<ReadonlyMap<string, { readonly serverId: string; readonly done: boolean }>>(new Map());
  const [readyKey, setReadyKey] = useState<string>();
  // a PC refused for a changed offer stays refused after a new signs stream forgot its outcome, and whoever's open found it:
  // its row says so, and offers Check again, the one way it opens again
  const refused = useSyncExternalStore(onPcRefusals, pcRefusals);
  const view = useMemo(() => {
    const failures = new Map<string, RelayFailure>(), awaitingRegistration = new Set<string>();
    for (const [id, outcome] of outcomes) {
      if (outcome === "awaiting-registration") awaitingRegistration.add(id); else failures.set(id, outcome);
    }
    for (const id of refused.keys()) if (!failures.has(id)) failures.set(id, "offer-changed");
    return { failures, awaitingRegistration };
  }, [outcomes, refused]);
  const pressed = useRef<((serverId: string) => void) | null>(null);
  // Electron hides the window on Close (to the tray), and another app over it reads hidden too: the server drops its
  // PCs once the page has been hidden for AWAY_KEEP_MS
  const pageShown = usePageVisible(AWAY_KEEP_MS);
  const roster = listed.map((machine) => `${machine.id}:${pcServerId(machine) ?? ""}:${machine.pairing_refused === true}`).sort().join(" ");
  // which window PCs bring a good roster: an opened PC that does not within NO_ROSTER_MS has failed
  const usable = listed.flatMap((machine) => isWindowPc(machine.id) && rosterUsable(machine) ? [machine.id] : []).sort().join(" ");
  // which window PCs the server says answered with their herdr away: a resumed one of them waits for its roster (below)
  const away = listed.flatMap((machine) => isWindowPc(machine.id) && herdrAwayOnServer(machine) ? [machine.id] : []).sort().join(" ");

  const findings = useRef({ targets, status, roster, listed, directoryReady });
  const offerAnswered = useRef<(() => void) | null>(null);
  const rosterSeen = useRef<(() => void) | null>(null);
  useEffect(() => {
    findings.current = { targets, status, roster, listed, directoryReady };
    offerAnswered.current?.();
    rosterSeen.current?.();
  }, [targets, status, roster, usable, away, directoryReady]);
  useEffect(() => {
    if (!enabled || !pageShown || publicKey === undefined || store === undefined) return;
    const lifetime = new AbortController();
    const previouslyOffered = new Set<string>();
    const triedPairings = new Map<string, PairingRead>();
    const tryingFallback = (id: string, serverId: string) => setFallbackTries(current => new Map(current).set(id, { serverId, done: false }));
    const endFallbacks = (ended: (id: string, serverId: string) => boolean) => setFallbackTries(current => {
      const settled = [...current].filter(([id, entry]) => !entry.done && ended(id, entry.serverId));
      if (settled.length === 0) return current;
      const next = new Map(current);
      for (const [id, entry] of settled) next.set(id, { ...entry, done: true });
      return next;
    });
    const forgetFallback = (id: string) => setFallbackTries(current => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    const connect = async () => {
      const connection = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, connection.signal]);
      const attempts = new Map<string, OpenAttempt>();
      const pressedRetries = new Set<string>();
      let opening = 0;
      const releaseOpen = () => {
        opening--;
        if (!signal.aborted) offerAnswered.current?.();
      };
      const closed = new Set<string>();
      // A post-refusal read can be newer than the displayed directory. Keep its target for signing
      // only until the next directory replaces it (including removal).
      const freshTargets = new Map<string, { pc: AccountTarget; directory: readonly AccountTarget[] }>();
      const retained = new Set<string>();
      type Challenge = Extract<AccountPcSignLine, { nonce: string }>;
      const waiting = new Map<string, Challenge>();
      const requestSignal = (extra?: AbortSignal) => AbortSignal.any(extra ? [signal, AbortSignal.timeout(REQUEST_MS), extra] : [signal, AbortSignal.timeout(REQUEST_MS)]);
      // A sign-in may end, or another begin, before its directory refresh lands. Never sign or answer with its old key then.
      const keyNow = async () => {
        const [current, session] = await Promise.all([store.get("signin_key"), store.get("session")]);
        return signal.aborted || current?.no == null || current.key.public_spki !== publicKey
          || session?.account !== current.account || session.sign_in_id !== current.sign_in_id ? null : current;
      };
      const signOffered = async (line: Challenge): Promise<void> => {
        const pc = freshTargets.get(line.server_id)?.pc ?? findings.current.targets.find((target) => target.server_id === line.server_id);
        if (pc === undefined || !attempts.has(line.server_id)) return;
        const current = await keyNow();
        if (current === null) return;
        const signature = await sign(accountDevice({ v: 1, ...pc }, current.key), fromBase64Url(line.nonce), line.server_id);
        if (await keyNow() !== null && attempts.has(line.server_id)) await answerAccountPcSign(line.id, signature, requestSignal());
      };
      const answer = (line: Challenge): void => {
        void signOffered(line).catch(() => { /* An expired or unsignable challenge fails its admission, not the whole stream. */ });
      };
      const failures = new Map<string, number>();
      const reasonFor = (id: string, reason?: RelayFailure | "awaiting-registration"): void => setOutcomes((current) => {
        if (current.get(id) === reason) return current;
        const next = new Map(current);
        if (reason === undefined) next.delete(id); else next.set(id, reason);
        return next;
      });
      const openRetries = new Map<string, ReturnType<typeof setTimeout>>();
      // an opened PC's roster deadline: a window PC with no good roster (its herdr away or hung, or none listed) by then
      // fails as `pc-unresponsive`, is closed on the server, and waits for Check again (pcHub windowCanOffer). Only each
      // open's first roster is waited for: after it, the window PC's state is the server's connection to the PC (a
      // laptop waking, the PC restarting Ovis), which the server reconnects on its own (`rostered`)
      const rosterDeadlines = new Map<string, ReturnType<typeof setTimeout>>();
      const rostered = new Set<string>();
      // tunnels this key offered before a window reload, resumed with no open of this window's: the server reconnects
      // them on its own (a laptop waking), so they wait for a roster only while the server says the PC answered with its
      // herdr away (hung, or its socket gone), which a new open's deadline would have said by now
      const resumed = new Set<string>();
      const rosterCame = (serverId: string): boolean => rosterUsable(listedWindowPc(findings.current.listed, serverId));
      const herdrAway = (serverId: string): boolean => herdrAwayOnServer(listedWindowPc(findings.current.listed, serverId));
      const forgetRoster = (serverId: string): void => {
        clearTimeout(rosterDeadlines.get(serverId));
        rosterDeadlines.delete(serverId);
        rostered.delete(serverId);
        resumed.delete(serverId);
      };
      const awaitRoster = (): void => {
        for (const [serverId, last] of attempts) {
          let attempt = last;
          // The server publishes the window row before /open finishes reading the first snapshot.
          // Its adoption, not the HTTP response, starts the roster clock. A pairing fallback must
          // still wait for the server to confirm replacement of the refused registration.
          if ((last.state === "pending" || (last.state === "failed" && !last.roster)) &&
              !freshTargets.has(serverId) && listedWindowPc(findings.current.listed, serverId)) {
            attempt = { state: "opened" };
            attempts.set(serverId, attempt);
            retryStopped(serverId);
          }
          const waiting = rosterDeadlines.get(serverId);
          if (attempt.state === "opened" && !rostered.has(serverId) && rosterCame(serverId)) {
            rostered.add(serverId);
            resumed.delete(serverId);
            reasonFor(serverId);
          }
          if (attempt.state !== "opened" || rostered.has(serverId) || (resumed.has(serverId) && !herdrAway(serverId))) {
            clearTimeout(waiting);
            rosterDeadlines.delete(serverId);
            continue;
          }
          if (waiting !== undefined) continue;
          rosterDeadlines.set(serverId, setTimeout(() => {
            rosterDeadlines.delete(serverId);
            if (signal.aborted || attempts.get(serverId)?.state !== "opened" || rosterCame(serverId) || (resumed.has(serverId) && !herdrAway(serverId))) return;
            attempts.set(serverId, { state: "failed", answered: checks.answered.get(serverId) ?? 0, reason: "pc-unresponsive", roster: true });
            endFallbacks((_, pc) => pc === serverId);
            reasonFor(serverId, "pc-unresponsive");
            void closeAccountPc(serverId, requestSignal()).catch(() => {
              // an older server without /close keeps it listed: its group stays, the link row says why all the same
            });
          }, NO_ROSTER_MS));
        }
      };
      // Check again offers the PC anew; its failure stays said until that open's outcome replaces it (opened, or a new
      // failure), so the row never reads the probe's On for the moment between the press and the open
      const press = (serverId: string): void => {
        // a PC refused for a changed offer is pressed open again even when a new signs stream forgot its failed attempt
        if (attempts.get(serverId)?.state !== "failed" && pcRefusal(serverId) === undefined) return;
        clearPcRefusal(serverId);
        attempts.delete(serverId);
        pressedRetries.add(serverId);
        retryStopped(serverId);
        offerAnswered.current?.();
      };
      const retried = (serverId: string): void => {
        reasonFor(serverId);
        retryStopped(serverId);
      };
      const retryStopped = (serverId: string): void => {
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
          // a PC refused for a changed offer since this retry was armed is retried no more (pcRefusals): asked before the
          // key read, so a store that cannot be read does not arm it again
          if (pcRefusal(serverId) !== undefined) { retryStopped(serverId); return; }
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
        if (await keyNow() === null) return;
        for await (const line of accountPcSigns(publicKey, signal)) {
          if (signal.aborted) return;
          if ("ready" in line) {
            setReadyKey(publicKey);
            for (const id of line.retained) retained.add(id);
            // Send opens independently: a server can ask for a signature while answering an open.
            offerAnswered.current = () => {
              if (!findings.current.directoryReady || signal.aborted) return;
              // Offers this key made before reload: reconcile them with the new directory, never probe or open them again.
              for (const id of retained) {
                attempts.set(id, { state: "opened" });
                previouslyOffered.add(id);
                resumed.add(id); // resuming an existing tunnel: no new open's deadline, unless its herdr is away (awaitRoster)
              }
              retained.clear();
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
              for (const [serverId, { id }] of triedPairings) {
                const row = saved.get(serverId);
                if (row?.id === id && row.pairing_refused || !row && listedWindowIds.has(serverId)) continue;
                triedPairings.delete(serverId);
                forgetFallback(id);
              }
              // a listed window PC is the try's own connection from here on: its state, not this try, says how it goes
              endFallbacks((_, serverId) => listedWindowIds.has(serverId));
              for (const serverId of new Set([...attempts.keys(), ...previouslyOffered, ...listedWindowIds])) {
                if (listedIds.has(serverId)) continue;
                const last = attempts.get(serverId);
                if (last?.state === "pending") last.abort.abort();
                attempts.delete(serverId);
                forgetRoster(serverId);
                previouslyOffered.delete(serverId);
                pressedRetries.delete(serverId);
                endFallbacks((_, pc) => pc === serverId);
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
              // Only a typed refusal asks for a new account read. A successful read spends the try for that registration.
              for (const [serverId, row] of saved) {
                if (opening >= OPEN_REQUESTS) break;
                const last = triedPairings.get(serverId);
                if (!row.pairing_refused || last && (last.failedDirectory === undefined || last.failedDirectory === pcs)) continue;
                const pairing: PairingRead = { id: row.id };
                triedPairings.set(serverId, pairing);
                tryingFallback(row.id, serverId);
                opening++;
                void (async () => {
                  let timer: ReturnType<typeof setTimeout> | undefined;
                  let readSucceeded = false;
                  let opened = false;
                  try {
                    const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ACCOUNT_READ_WAIT_MS); });
                    const directory = await Promise.race([reread(), late]);
                    if (directory === undefined) return;
                    readSucceeded = true;
                    const fresh = directory.find(pc => pc.server_id === serverId);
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
                        opened = true;
                        // the key tunnel this fallback opened waits for its first good roster as any open does
                        forgetRoster(serverId);
                        attempts.set(serverId, { state: "opened" });
                        previouslyOffered.add(serverId);
                        retried(serverId);
                        awaitRoster();
                      }
                    } finally {
                      if (attempts.get(serverId) === attempt) {
                        attempts.delete(serverId);
                        freshTargets.delete(serverId);
                      }
                    }
                  } catch {
                    // The saved row keeps the pairing's refusal, including when a PC lacks account-opens-all.
                  } finally {
                    if (!readSucceeded) pairing.failedDirectory = findings.current.targets;
                    if (!opened && !lifetime.signal.aborted && triedPairings.get(serverId) === pairing) {
                      endFallbacks((machineId) => machineId === row.id);
                    }
                    clearTimeout(timer);
                    releaseOpen();
                  }
                })();
              }
              const wanted = pcOpenSlots({ adapter: "desktop", directory: pcs }, (pc) => !saved.has(pc.server_id) && pcRefusal(pc.server_id) === undefined && windowCanOffer(attempts.get(pc.server_id), {
                reached: previouslyOffered.has(pc.server_id) || pcRow({ probe: found.get(pc.server_id) }).answer !== undefined,
                answered: checks.answered.get(pc.server_id) ?? 0, roster: listedNow,
              }));
              for (const pc of wanted) {
                if (opening >= OPEN_REQUESTS) break;
                opening++;
                const answered = checks.answered.get(pc.server_id) ?? 0;
                const byPress = pressedRetries.delete(pc.server_id);
                const openAbort = new AbortController();
                const attempt: OpenAttempt = { state: "pending", abort: openAbort };
                attempts.set(pc.server_id, attempt);
                forgetRoster(pc.server_id);
                previouslyOffered.add(pc.server_id);
                // The roster alone replaces a link: a refusal or failed request leaves the link in place until a retry opens it.
                // a press asks the server again even after it refused for a changed offer; nothing else does
                void openAccountPc(pc, publicKey, requestSignal(openAbort.signal), undefined, byPress).then(
                  () => {
                    if (signal.aborted) return;
                    if (attempts.get(pc.server_id) !== attempt) {
                      if (!findings.current.targets.some((target) => target.server_id === pc.server_id)) {
                        void closeAccountPc(pc.server_id, requestSignal()).catch(() => {});
                      }
                      return;
                    }
                    attempts.set(pc.server_id, { state: "opened" });
                    if (byPress) retried(pc.server_id); else retryStopped(pc.server_id);
                    awaitRoster();
                  },
                  (error: unknown) => {
                    if (signal.aborted || attempts.get(pc.server_id) !== attempt) return;
                    const listedThere = error instanceof ApiError && error.code === "already_listed";
                    if (listedThere) {
                      attempts.set(pc.server_id, { state: "refused", roster: listedNow });
                      retried(pc.server_id);
                    } else {
                      const reason = windowOpenFailed(error);
                      // final: a retry already armed for this PC ends now, not when it next fires
                      if (reason === "offer-changed") { refusePc(pc.server_id, new SecurityOfferChangedError("relay")); retryStopped(pc.server_id); }
                      attempts.set(pc.server_id, { state: "failed", answered, reason });
                      // A local request timeout can precede even the roster notification. The
                      // server still owns that open; the first retry is not a PC failure fact.
                      reasonFor(pc.server_id, reason === "pc-unresponsive" && !failures.has(pc.server_id) ? "awaiting-registration" : reason);
                      if (reason !== "offer-changed" && !openRetries.has(pc.server_id)) retryLater(pc.server_id);
                    }
                  },
                ).finally(releaseOpen);
              }
              for (const challenge of waiting.values()) answer(challenge);
              waiting.clear();
            };
            rosterSeen.current = awaitRoster;
            pressed.current = press;
            offerAnswered.current();
            awaitRoster();
            continue;
          }
          // Only a retained offer can have a challenge before the first directory. Keep its latest replay on this
          // stream; a disconnect must still reconnect immediately, even while that directory read is pending.
          if (retained.has(line.server_id)) waiting.set(line.server_id, line);
          else answer(line);
        }
      } catch (error) {
        // An older host or a window this host refuses still has the own-page links.
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return;
      } finally {
        connection.abort();
        for (const timer of rosterDeadlines.values()) clearTimeout(timer);
        // a newer stream may be ready already (the effect ran again): only this stream's own callbacks go
        if (rosterSeen.current === awaitRoster) rosterSeen.current = null;
        if (pressed.current === press) pressed.current = null;
        if (!lifetime.signal.aborted) {
          setOutcomes(new Map());
          setReadyKey(undefined);
        }
        // a retry the stream's end cut short is checked when the list is read again (a sign-in, the window shown again)
        for (const [serverId, timer] of openRetries) { clearTimeout(timer); checks.due.add(serverId); }
        if (!lifetime.signal.aborted) offerAnswered.current = null;
      }
      if (!lifetime.signal.aborted) retry = setTimeout(() => { void connect(); }, backoffDelay(retries++));
    };
    void connect();
    return () => {
      lifetime.abort();
      setOutcomes(new Map());
      setReadyKey(undefined);
      setFallbackTries(new Map());
      clearTimeout(retry);
      offerAnswered.current = null;
    };
  }, [enabled, pageShown, publicKey, store]);

  return {
    ...view, retry: (serverId) => pressed.current?.(serverId),
    // The fresh read after refusal, not the previous directory, decides whether the account can take over: until that
    // try is done, then while the window PC it opened is listed and not failed. Once that connection ends, the refusal shows.
    fallbackFor: (id) => {
      if (!enabled || !pageShown || !directoryReady || readyKey !== publicKey || isWindowPc(id)) return false;
      const row = listed.find((machine) => machine.id === id);
      if (!row?.pairing_refused || row.relay === undefined) return false;
      const attempt = fallbackTries.get(id);
      if (attempt?.serverId !== row.relay.server_id || !attempt.done) return true;
      const opened = listedWindowPc(listed, row.relay.server_id);
      return opened !== undefined && opened.state !== "error" && opened.state !== "disconnected";
    },
  };
}
