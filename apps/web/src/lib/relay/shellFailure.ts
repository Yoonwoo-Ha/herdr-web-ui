import { AccountOpenUnsupportedError, RelayPcOfflineError, serverOf } from "../../../../../packages/mux/relay-channel.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { nextOpenStep, openRefusalOf } from "../../../../../next/bridge/lib/account/openPc.ts";
import { keepFinding } from "./keptPcFacts.ts";
import { ServerIdentityChangedError } from "../../../../../next/bridge/lib/relay/device.ts";
import { holdWaitMs } from "./joinHold.ts";
import { markPcRemoved } from "../../../../../next/bridge/lib/relay/removedPcs.ts";
import { failureOf, forgetsDevice, keyMismatch, notReadyReasonOf, offerChangedOf, offerOf, type Attempt } from "../../../../../next/bridge/lib/relay/shellState.ts";
import { ADMISSION_WAIT_MS } from "./accountController.ts";
import { askRefusingPcVersion } from "../../../../../next/bridge/lib/relay/pcVersion.ts";
import { issueLaunch } from "../../../../../next/bridge/lib/relay/shellRoute.ts";
import { AccountPcError } from "../account/join.ts";
import { refusalOf } from "./firstLink.ts";
import { ACCOUNT_READ_WAIT_MS, keyRefused, pairingTakesOver } from "../../../../../next/bridge/lib/relay/pcHub.ts";
import { pcOpenability } from "./pcPick.ts";
import { keepLaunchTried, launchTried } from "./shellFront.ts";
import { appShell } from "../../../../../next/bridge/lib/appShell.ts";
import type { ShellPorts } from "./shellPorts.ts";

const HOLD_RETRY_MIN_MS = 1_000;
const HOLD_RETRY_MAX_MS = 30_000;

/**
 * What the shell does when an open fails: the refusal's next step (the account key, the pairing saved here, a wait),
 * what is forgotten or kept, and the failure screen. Over the shell's ports (ShellPorts).
 */
export function createShellFailure(p: ShellPorts) {
  const { replace } = p;
  const accountOpenAgain = async (attempt: Attempt, tries: number): Promise<void> => {
    // the attempt begins with this read, not with the open after it (NetworkRetry)
    p.began();
    const serverId = attempt.offer.server_id, name = attempt.offer.name ?? null;
    p.show({ kind: "connecting", name }, attempt);
    const read = await readAccountWithin();
    if (p.last !== attempt) return;
    const again = read ? accountWayNow(serverId) : null;
    if (again === null) { p.show({ kind: "failed", failure: read ? "not-added-yet" : "account-silent", name, detail: null, server_id: serverId }, attempt); return; }
    await p.connect({ ...again, unseenTries: tries });
  };
  /**
   * The sign-in the attempt was made with is no longer this browser's (another tab signed out, or in again): the PC opens
   * with the sign-in of now, by the pairing it would have fallen back to, or its page says what is missing. A sign-in that
   * reads the same as the attempt's is not tried again: the account did not answer, and the attempt would end here as before.
   */
  const signInReplaced = async (attempt: Attempt): Promise<void> => {
    const serverId = attempt.offer.server_id, name = attempt.offer.name ?? null;
    p.show({ kind: "connecting", name }, attempt);
    const read = await readAccountWithin();
    if (p.last !== attempt) return;
    if (!read) p.accountUnanswered = true;
    const now = accountWayNow(serverId);
    if (now !== null && now.accountOpen?.sign_in_id !== attempt.accountOpen?.sign_in_id) {
      await p.connect({ ...now, ...(attempt.pairingAfter === undefined ? {} : { pairingAfter: attempt.pairingAfter }) });
    } else if (attempt.pairingAfter !== undefined) {
      await p.connect({ ...attempt.pairingAfter, fellBack: true });
    } else if (p.entry.serverId === serverId && p.entry.offer === null) {
      p.last = null; p.opening = null;
      p.noWayIn();
    } else {
      p.show({ kind: "failed", failure: read ? "not-added-yet" : "account-silent", name, detail: null, server_id: serverId }, attempt);
    }
  };
  /** The PC does not take the account's sign-in at all: why, once its version is known (askRefusingPcVersion). */
  const accountRefused = async (error: AccountOpenUnsupportedError, attempt: Attempt): Promise<void> => {
    const name = attempt.offer.name ?? null;
    if (serverOf(error) === undefined) {
      p.show({ kind: "connecting", name }, attempt);
      // a session refused after it opened has no open left (connect): the question is one, which Cancel or the next attempt ends
      p.opening ??= new AbortController();
      await askRefusingPcVersion(error, attempt.offer, p.open, p.opening.signal);
      if (p.last !== attempt) return;
    }
    p.show({ kind: "failed", failure: failureOf(error, attempt, p.shellVersion), name, detail: null, server_id: attempt.offer.server_id }, attempt);
  };
  const failed = async (error: unknown, attempt: Attempt): Promise<void> => {
    if (p.last !== attempt) return;
    const blocked = offerChangedOf(error, attempt.offer); if (blocked !== null) { p.show(blocked, attempt); return; }
    if (error instanceof SignedOutError && attempt.accountOpen !== undefined && attempt.pairingRefused === undefined) { await signInReplaced(attempt); return; }
    // change 8: a PC that turns the account key down (an old PC, or a refusal at sign-in) opens by the pairing saved here instead, once
    if (attempt.pairingAfter !== undefined && pairingTakesOver(error)) {
      await p.connect({ ...attempt.pairingAfter, fellBack: true });
      return;
    }
    // the account key tried after a finished pairing was turned down: whatever it met, that pairing's refusal is the word
    if (attempt.pairingRefused !== undefined) {
      const { error: refusedWith, attempt: pairing } = attempt.pairingRefused;
      p.last = pairing;
      await failed(refusedWith, pairing);
      return;
    }
    // change 8: a finished pairing here that its PC turns down tries the account key once, when the one rule opens the PC by it
    if (attempt.paired && attempt.accountOpen === undefined && attempt.code === false && attempt.fresh !== true && attempt.accountTried !== true
      && attempt.accountless !== true && attempt.signIn === undefined && keyRefused(error)) {
      if (failureOf(error, attempt) === "revoked") {
        const promoted = await promotePendingKey(attempt);
        if (p.last !== attempt) return;
        if (promoted !== null) {
          await p.connect({ ...attempt, retriedPending: true, rowKey: promoted });
          return;
        }
      }
      const byKey = await accountAfterRefusal(attempt.offer.server_id);
      if (p.last !== attempt) return;
      if (byKey !== null) {
        await p.connect({ ...byKey, pairingRefused: { error, attempt: { ...attempt, accountTried: true } } });
        return;
      }
    }
    const refusal = attempt.paired ? openRefusalOf(error, attempt.accountOpen !== undefined) : null;
    const bareRefusal = error instanceof MuxProtocolError && error.code === "auth_failed";
    let seen = false;
    if (bareRefusal && attempt.accountOpen !== undefined) {
      try {
        seen = (await p.decisions.get("admitted_pcs"))?.[attempt.accountOpen.account]?.includes(p.endpointOf(attempt.offer)) === true;
      } catch {
        if (p.last === attempt) p.show({ kind: "failed", failure: "account-silent", name: attempt.offer.name ?? null, detail: null, server_id: attempt.offer.server_id }, attempt);
        return;
      }
    }
    if (p.last !== attempt) return;
    if (bareRefusal && attempt.accountOpen !== undefined && !seen) { await p.waitForPcRead(attempt, attempt.accountOpen); return; }
    if (attempt.accountOpen !== undefined && error instanceof AccountOpenUnsupportedError) { await accountRefused(error, attempt); return; }
    const step = refusal === null ? null : nextOpenStep(refusal, attempt.retriedAccountOpen === true);
    if (step !== null) {
      switch (step.kind) {
        case "retry": await p.connect({ ...attempt, retriedAccountOpen: true }); return;
        case "pair":
          p.show({
            kind: "failed",
            failure: "not-added-yet",
            name: attempt.offer.name ?? null,
            detail: null,
            server_id: attempt.offer.server_id,
          }, attempt);
          return;
        case "wait": {
          const notReady = notReadyReasonOf(error);
          p.show({ kind: "connecting", name: attempt.offer.name ?? null, waiting: true, ...(step.hold === undefined ? {} : { hold: step.hold }), ...(notReady ? { notReady } : {}) }, attempt);
          const remainingMs = holdWaitMs(step.hold, Date.now()) ?? 0;
          const retryMs = attempt.holdRetryMs ?? HOLD_RETRY_MIN_MS;
          p.holdTimer = setTimeout(() => {
            if (p.last === attempt) void p.connect({ ...attempt, notReady, holdRetryMs: Math.min(HOLD_RETRY_MAX_MS, retryMs * 2) });
          }, remainingMs > 0 ? Math.min(remainingMs, retryMs) : retryMs);
          return;
        }
        default: {
          const exhaustive: never = step;
          return exhaustive;
        }
      }
    }
    const inFlight = p.linking.get(attempt.offer.server_id);
    if (inFlight !== undefined && p.refusedLinks.get(attempt.offer.server_id) === undefined) {
      await Promise.race([inFlight, new Promise<void>((resolve) => { setTimeout(resolve, ADMISSION_WAIT_MS); })]);
      if (p.last !== attempt) return;
    }
    const refused = p.refusedLinks.get(attempt.offer.server_id);
    const failure = refusalOf(error) ?? failureOf(error, attempt, p.shellVersion);
    if (failure === "pc-offline" && error instanceof RelayPcOfflineError) keepFinding(attempt.offer.server_id, { kind: "offline", reason: "pc", at: Date.now() }, null);
    const restored = refused !== undefined || (attempt.fresh === true && failure === "revoked") ? await reopenOlder(attempt) : "none";
    if (restored === "restored") { p.refusedLinks.delete(attempt.offer.server_id); return; }
    if (p.last !== attempt) return;
    if (failure === "revoked" && refused === undefined) {
      const promoted = await promotePendingKey(attempt);
      if (p.last !== attempt) return;
      if (promoted !== null) {
        await p.connect({ ...attempt, retriedPending: true, rowKey: promoted });
        return;
      }
    }
    p.markedPairings.delete(attempt.offer.server_id);
    const rowEnded = restored === "none" && refused instanceof AccountPcError && refusalOf(refused) !== null;
    const forgot = forgetsDevice(failure) || rowEnded ? await forgetRow(attempt).catch(() => false) : false;
    if (forgetsDevice(failure) && (attempt.accountOpen !== undefined || attempt.row === undefined || forgot)) {
      markPcRemoved({ server_id: attempt.offer.server_id, account: null, why: "revoked", at: Date.now(), ...(attempt.offer.name ? { name: attempt.offer.name } : {}) });
    }
    if (p.last !== attempt) return;
    p.refusedLinks.delete(attempt.offer.server_id);
    const mismatch = error instanceof ServerIdentityChangedError && error.saved !== undefined && error.offered !== undefined
      ? keyMismatch(attempt.offer.server_id, [{ key: error.saved, from: "saved" }, { key: error.offered, from: "link" }]) : null;
    if (p.launchedHere && attempt.paired && attempt.fresh !== true && p.app === null && failure === "pc-offline" && error instanceof RelayPcOfflineError && refused === undefined && !p.launchStays() && p.entries === 0) {
      const goesOn = await issueLaunch(p.decisions, { resume: true }, () => p.last === attempt && p.entries === 0 && !p.launchStays());
      if (p.last !== attempt) return;
      if (goesOn) {
        // in place of this page: Back to a PC that is off would only connect to it again
        p.cancelAttempt(); p.left = true; keepLaunchTried([...launchTried(), attempt.offer.server_id]); replace("/"); return;
      }
    }
    const finalFailure = (refused === undefined ? null : refusalOf(refused)) ?? failure;
    if (finalFailure === "relay-unreachable" && attempt.paired && !attempt.fresh) {
      keepFinding(attempt.offer.server_id, { kind: "offline", reason: "relay", at: Date.now() }, attempt.offer);
    }
    if (finalFailure !== "pc-offline") p.ownOffline = null;
    if (finalFailure === "app-older") { p.show({ kind: "app-outdated", name: attempt.offer.name ?? null, platform: appShell()?.platform ?? null }, attempt); return; }
    p.show({ kind: "failed", ...(attempt.paired && attempt.fresh !== true ? {} : { pairing: true as const }),
      failure: finalFailure, name: attempt.offer.name ?? null, detail: null, server_id: attempt.offer.server_id, ...(mismatch ? { mismatch } : {}) }, attempt);
  };
  /**
   * Promotes `pending_key` on the saved pairing inside a single store write transaction, only if the stored row
   * still matches this attempt's row id, key, and PC identity. A concurrent Forget or re-pair aborts without writing.
   */
  const promotePendingKey = async (attempt: Attempt): Promise<string | null> => {
    if (attempt.retriedPending || p.refusedLinks.get(attempt.offer.server_id) !== undefined) return null;
    const saved = await p.store.get(attempt.offer.server_id);
    if (p.last !== attempt || saved?.pending_key === undefined) return null;
    const expectedPending = saved.pending_key.public_spki;
    let promoted: string | null = null;
    try {
      await p.store.update(attempt.offer.server_id, (current) => {
        if (current === undefined || current.pending_key === undefined
          || current.pending_key.public_spki !== expectedPending
          || (attempt.row !== undefined && current.device_id !== attempt.row)
          || (attempt.rowKey !== undefined && current.public_spki !== attempt.rowKey)
          || current.server_public_key !== attempt.offer.server_public_key) {
          throw new DOMException("No matching pending key to promote", "AbortError");
        }
        const { pending_key: pending, ...rest } = current;
        promoted = pending.public_spki;
        return { ...rest, private_key: pending.private_key, public_spki: pending.public_spki };
      });
    } catch (error) {
      if (promoted === null && error instanceof DOMException && error.name === "AbortError") return null;
      throw error;
    }
    return promoted;
  };
  const forgetRow = async (attempt: Attempt): Promise<boolean> => {
    if (attempt.accountOpen !== undefined || attempt.row === null) return false;
    if (attempt.row === undefined) { await p.store.remove(attempt.offer.server_id); return true; }
    return p.store.removeRow(attempt.offer.server_id, attempt.row, attempt.rowKey);
  };
  const reopenOlder = async (attempt: Attempt): Promise<"restored" | "none" | "superseded"> => {
    const kept = p.markedPairings.get(attempt.offer.server_id);
    const older = kept?.older;
    if (older === undefined) return "none";
    p.markedPairings.delete(attempt.offer.server_id);
    let superseded = false;
    try {
      await p.store.update(older.server_id, (current) => {
        if (current === undefined || attempt.row == null || current.device_id !== attempt.row
          || (attempt.rowKey !== undefined && current.public_spki !== attempt.rowKey)) {
          superseded = true;
          throw new DOMException("The refused pairing was replaced", "AbortError");
        }
        return older;
      });
    } catch (error) {
      if (superseded) return "superseded";
      void failed(error, attempt);
      return "restored";
    }
    if (p.last === attempt) void p.connect({ offer: offerOf(older), code: false, paired: true, accountEnrollment: attempt.accountEnrollment === true, ...(attempt.signIn ? { signIn: attempt.signIn } : {}) });
    return "restored";
  };
  /** Whether the account answered while a page waits for it (ACCOUNT_READ_WAIT_MS); `reading`: the read waited for. */
  const readAccountWithin = async (reading: Promise<unknown> = p.account.reread()): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ACCOUNT_READ_WAIT_MS); });
    try { return await Promise.race([reading.then(() => true, () => false), late]); } finally { clearTimeout(timer); }
  };
  const accountAfterRefusal = async (serverId: string): Promise<Attempt | null> => {
    if (!p.account.enabled || !await readAccountWithin()) return null;
    return accountWayNow(serverId);
  };
  const accountWayNow = (serverId: string): Attempt | null => {
    const view = p.account.state, openKey = p.account.openKey;
    if (view?.kind !== "signed-in" || view.pcs === null) return null;
    const row = view.pcs.find((pc) => pc.server_id === serverId);
    const way = row === undefined ? null : pcOpenability(row, { keyed: openKey !== null });
    if (way === null || !way.open || openKey === null) return null;
    const { server_id, server_public_key, relay, name } = way.target;
    return { offer: { v: 1, server_id, server_public_key, relay, ...(name === undefined ? {} : { name }) }, code: false, paired: true, accountOpen: openKey };
  };
  return { failed, forgetRow, accountOpenAgain, readAccountWithin, accountWayNow };
}
