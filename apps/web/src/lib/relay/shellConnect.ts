import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { accountDevice, withAccountDevice } from "../../../../../next/bridge/lib/account/accountDevice.ts";
import { noteSession, SEEN_PCS_MAX } from "../account/seenPcs.ts";
import { keepFinding } from "./keptPcFacts.ts";
import { importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import { ACCOUNT_SIGN_OUT_EVENT } from "../../../../../packages/account/service.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { forgetShown } from "../../../../../next/bridge/lib/nextKept.ts";
import { goOnToNext, inBuild, stayOnceUsed } from "../../../../../next/bridge/lib/nextShell.ts";
import { setTransport } from "../../../../../next/bridge/lib/transport.ts";
import type { SavedDevice } from "../../../../../next/bridge/lib/relay/device.ts";
import { clearPcRemoved } from "../../../../../next/bridge/lib/relay/removedPcs.ts";
import { failureOf, forgetsDevice, markRemovedPc, offerDigest, openWayOf, type Attempt } from "../../../../../next/bridge/lib/relay/shellState.ts";
import type { RelayTransport } from "../../../../../next/bridge/lib/relay/transport.ts";
import { installOtherPcs, routedTransport } from "./otherPcs.ts";
import { shellOtherPcs } from "./otherPcsShell.ts";
import { ConsentChangedError } from "./accountController.ts";
import { endPairingSubject, withPairingConsent } from "./pairingHandoff.ts";
import { refusalOf } from "./firstLink.ts";
import { keepLaunchTried } from "./shellFront.ts";
import type { ShellPorts } from "./shellPorts.ts";

/** How long a fresh account pairing waits for its link and sign-in before the PC opens anyway: a PC slow to answer must not hold the app. */
export const ACCOUNT_STEPS_WAIT_MS = 15_000;

/** The PC a hand open was marking as chosen was forgotten meanwhile: nothing is written for it. */
export class PcForgotten extends Error {
  constructor() { super("This PC was forgotten on this device"); this.name = "PcForgotten"; }
}

/**
 * The shell's open of a PC: one attempt from its connecting screen to the PC's admission, the enrollment that follows,
 * and the app it starts. Over the shell's ports (ShellPorts): the shell keeps every value these read and write.
 */
export function createShellConnect(p: ShellPorts) {
  if (inBuild()) window.addEventListener(ACCOUNT_SIGN_OUT_EVENT, forgetShown);
  // the mount's callbacks, called as plain functions, as the shell calls them: never with the ports as their receiver
  const { open, countOpen } = p;
  /** The PC's relay key as this device's record of its PCs names it (account/seenPcs.ts). */
  const endpointOf = (offer: RelayOffer): string => Array.from(importPublicKey(offer.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join("");
  /**
   * This device's own record of the PCs it held sessions with (account/seenPcs.ts): the PC just let it in, on a
   * channel bound to that PC's relay key, while signed in. Nothing waits for it; a refusal checks the account-store admission record.
   */
  const noteAdmitted = async (attempt: Attempt): Promise<void> => {
    try {
      const signedIn = attempt.accountOpen?.account ?? attempt.signIn?.account ?? attempt.recordFor;
      if (signedIn === undefined) return;
      const endpoint = endpointOf(attempt.offer);
      const made = !attempt.paired || attempt.fresh === true;
      const scanned = attempt.code && attempt.offer.admission === 1 && attempt.accountEnrollment === true && !attempt.accountless;
      await p.decisions.update("admitted_pcs", (all) => ({ ...all, [signedIn]: [...(all?.[signedIn] ?? []).filter((key) => key !== endpoint), endpoint].slice(-SEEN_PCS_MAX) }));
      await noteSession(signedIn, endpoint, !made ? "none" : scanned ? "added" : "paired");
    } catch (error) {
      console.warn("Ovis: this session was not written to the device's record of its PCs", error instanceof Error ? error.name : error);
    }
  };

  const observeOwnAssignment = (attempt: Attempt, controller: AbortController): void => {
    if (controller.signal.aborted || p.last !== attempt || p.shown?.kind !== "connecting") return;
    const id = attempt.offer.server_id;
    p.ownOffline = { id, finding: { kind: "offline", reason: "pc", at: Date.now() } };
    keepFinding(id, p.ownOffline.finding, attempt.offer);
    // The final relay socket still listens for the PC: showing the finding is not a failed handshake.
    p.show({ kind: "failed", failure: "pc-offline", name: attempt.offer.name ?? null, detail: null, server_id: id }, attempt);
  };

  const connect = async (attempt: Attempt): Promise<void> => {
    clearTimeout(p.holdTimer);
    p.began();
    if (!attempt.paired && p.codeLapsed(attempt.offer)) { p.askNewScan(attempt.offer); return; }
    // nor does a link refused before a new pairing
    if (!attempt.paired) p.refusedLinks.delete(attempt.offer.server_id);
    p.last = attempt;
    p.opening?.abort();
    p.ownOffline = null;
    const controller = new AbortController();
    p.opening = controller;
    p.show({ kind: "connecting", name: attempt.offer.name ?? null, ...(attempt.paired && attempt.fresh !== true ? {} : { pairing: true as const }), ...(attempt.notReady ? { notReady: attempt.notReady } : {}) }, attempt);
    attempt.notReady = undefined;
    let opened: RelayTransport;
    try {
      // a saved pairing signs in with the row its record names: that row is the one this attempt may forget or promote
      if (attempt.paired && attempt.accountOpen === undefined && attempt.row === undefined) {
        const existing = await p.store.get(attempt.offer.server_id);
        attempt.row = existing?.device_id ?? null;
        attempt.rowKey = existing?.public_spki ?? null;
        if (controller.signal.aborted) return;
      }
      const accountOpen = attempt.accountOpen;
      if (accountOpen !== undefined) {
        const session = await p.account.stored();
        controller.signal.throwIfAborted();
        if (session?.sign_in_id !== accountOpen.sign_in_id || session.account !== accountOpen.account) throw new SignedOutError();
      }
      const prepared = accountOpen === undefined ? await p.account.prepare(attempt.offer, controller.signal, p.consentOf(attempt), attempt.addIfMissing === true) : {};
      attempt.accountEnrollment = prepared.accountKey !== undefined;
      if (prepared.account !== undefined) attempt.recordFor = prepared.account;
      if (!attempt.paired) {
        const marked = attempt.offer.code !== undefined && attempt.offer.admission === 1;
        const saved = marked ? await p.store.get(attempt.offer.server_id) : undefined;
        // a Cancel, or another link, while the record was read: what a refused link restores is the newer attempt's
        if (controller.signal.aborted) return;
        if (marked) p.markedPairings.set(attempt.offer.server_id, saved?.device_id != null ? { older: saved } : {});
        else p.markedPairings.delete(attempt.offer.server_id);
      }
      if (!attempt.paired && (attempt.accountless || attempt.signIn)) {
        attempt.consent = { id: `${offerDigest(attempt.offer)}:${crypto.randomUUID()}`, owner: !attempt.accountless && attempt.signIn?.sign_in_id ? { account: attempt.signIn.account, sign_in_id: attempt.signIn.sign_in_id } : null };
      }
      opened = await open(attempt.offer, {
        store: !attempt.paired ? withPairingConsent(p.store, attempt.consent) : p.store, label: p.label, signal: controller.signal,
        ...prepared,
        handOffSavedRefusals: attempt.paired,
        ...(!attempt.paired && attempt.offer.code !== undefined ? {
          keyProof: (keyFingerprint: string) => {
            if (controller.signal.aborted || p.last !== attempt) return;
            attempt.approvalPending = true;
            if (p.shown?.kind === "connecting") p.show({ ...p.shown, keyFingerprint }, attempt);
          },
        } : {}),
        onAssigned: (pcOnline) => {
          if (pcOnline === false && !p.launchedHere && p.entry.serverId === attempt.offer.server_id && p.entry.offer === null
            && attempt.paired && attempt.fresh !== true && attempt.pairingRefused === undefined) {
            observeOwnAssignment(attempt, controller);
          }
        },
        ...(accountOpen === undefined ? {} : { store: withAccountDevice(p.store, accountDevice(attempt.offer, accountOpen.key)), accountOpensAll: true }),
        ...(p.directSocket ? { directSocket: p.directSocket, ...(p.directTailnet ? { directTailnet: p.directTailnet } : {}) } : {}),
        onPcAway: () => { void p.moveAway(opened); },
        // the PC turned this phone away after it was in: the app goes, and the reason takes its place
        onFatal: (error) => {
          if (p.transport !== opened || p.last === null) return;
          p.transport = null;
          p.app?.unmount();
          p.app = null;
          installOtherPcs(null);
          p.updates.cancel();
          void p.failed(error, p.last);
        },
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ConsentChangedError && p.last === attempt) {
        if (!attempt.paired && p.entry.offer === attempt.offer) { p.last = null; p.opening = null; p.readAgain(attempt.offer, () => undefined); return; }
        // a PC this page already paired opens with the key it holds, and joins no account
        if (attempt.paired) { await connect({ ...attempt, accountless: true }); return; }
      }
      await p.failed(error, attempt);
      return;
    }
    if (controller.signal.aborted) { opened.close(); return; }
    p.ownOffline = null;
    // the row the PC admitted this session as, which its channel saved: only it may be replaced by an older record, or
    // forgotten. Not read from the store again, where another tab may have saved a newer pairing of this PC since
    attempt.row = opened.deviceId ?? null;
    if (opened.deviceKey !== undefined) attempt.rowKey = opened.deviceKey;
    void noteAdmitted(attempt);
    p.opening = null;
    markRemovedPc(attempt.offer.server_id, null);
    clearPcRemoved(attempt.offer.server_id);
    p.openedBy = openWayOf(attempt);
    // change 8: the account key opened a PC that had turned this device's pairing down as revoked: that pairing is
    // forgotten, as the refusal would have done; the PC is not marked removed, it just let this device in
    const refusedBefore = attempt.pairingRefused;
    if (refusedBefore !== undefined && forgetsDevice(failureOf(refusedBefore.error, { code: false, paired: true }))) {
      void p.forgetRow(refusedBefore.attempt).catch(() => undefined);
    }
    // the PC admitted this phone: a pairing code is spent, and every later attempt (Try again on
    // the update screen included) signs with the saved device key instead of pairing again
    const { code, ...saved } = attempt.offer;
    const fresh = !attempt.paired || attempt.fresh === true;
    const enrolled: Attempt = { ...(attempt.consent ? { consent: attempt.consent } : {}), offer: saved, code: false, paired: true, accountEnrollment: attempt.accountEnrollment === true, retryEnrollment: attempt.retryEnrollment === true, ...(attempt.row === undefined ? {} : { row: attempt.row }), ...(attempt.rowKey === undefined ? {} : { rowKey: attempt.rowKey }), ...(fresh ? { fresh: true } : {}), ...(attempt.accountless ? { accountless: true } : {}), ...(attempt.signIn ? { signIn: attempt.signIn } : {}), ...(attempt.recordFor === undefined ? {} : { recordFor: attempt.recordFor }), ...(attempt.accountOpen ? { accountOpen: attempt.accountOpen } : {}), ...(attempt.retriedAccountOpen ? { retriedAccountOpen: true } : {}) };
    p.last = enrolled;
    if (code !== undefined && p.entry.offer !== null) p.entry = { ...p.entry, offer: null };
    p.transport = opened;
    await p.updates.admit(opened, enrolled);
  };

  const keepOwnAnswer = (opened: RelayTransport, attempt: Attempt): void => {
    const route = opened.answeredRoute;
    if (route) keepFinding(attempt.offer.server_id, { kind: "answered", route, rttMs: 0 }, null);
  };
  const enterApp = (opened: RelayTransport, attempt: Attempt): void => {
    p.lastPc = attempt.offer.server_id;
    void p.decisions.set("last_pc", p.lastPc).catch(() => undefined);
    keepLaunchTried([]);
    // what the lists of every page of this browser may say of it meanwhile: it answered here (keptPcFacts, display only)
    keepOwnAnswer(opened, attempt);
    // the pairing's own page opened the PC: a later load of it acts as whoever is signed in then
    endPairingSubject(p.decisions, attempt.offer.server_id);
    if (attempt.consent) void p.store.update(attempt.offer.server_id, (row: SavedDevice | undefined) => {
      if (!row) throw new PcForgotten();
      if (row.pending_consent?.id !== attempt.consent?.id) return row;
      const { pending_consent: _consumed, ...rest } = row;
      return rest;
    }).catch((error: unknown) => { if (!(error instanceof PcForgotten)) console.warn("Ovis: pairing consent was not consumed", error); });

    // the sidebar's other PCs, each on a session of its own (otherPcs.ts): their requests leave this PC's carrier
    const others = shellOtherPcs({ label: p.label, directSocket: p.directSocket, directTailnet: p.directTailnet, account: p.account, open, countOpen });
    installOtherPcs(others);
    setTransport(routedTransport(opened, others));
    if (p.openedBy !== null) { countOpen(p.openedBy); p.openedBy = null; }
    p.shell?.unmount(); p.shell = null;
    p.app = p.mount.renderApp(); p.account.armRefresh();
    stayOnceUsed();
    p.keepSaved();
    p.registerPending(attempt.offer.server_id);
    p.last = { ...attempt, fresh: false };
  };
  const linkRefused = (opened: RelayTransport, attempt: Attempt, error: unknown): boolean => {
    if (attempt.fresh !== true || refusalOf(error) === null) return false;
    p.refusedLinks.set(attempt.offer.server_id, error);
    if (p.app === null && p.last === attempt && p.transport === opened && p.shown?.kind === "connecting") {
      p.transport = null;
      void p.failed(error, attempt);
    }
    return true;
  };
  const enroll = (opened: RelayTransport, attempt: Attempt, settled?: () => void, signal?: AbortSignal): void => {
    if (attempt.accountless || attempt.accountOpen !== undefined) return;
    p.enrolling.add(opened);
    const done = p.account.enroll(opened, attempt.offer.server_id, attempt.fresh === true, { consent: p.consentOf(attempt), ...(settled ? { settled } : {}), ...(signal ? { signal } : {}) }).then((enrollment) => {
      p.markedPairings.delete(attempt.offer.server_id);
      if (p.app === null && p.last === attempt && p.shown?.kind === "ready") p.show({ ...p.shown, enrollment });
    }, (error: unknown) => {
      if (linkRefused(opened, attempt, error)) return "failed" as const;
      console.warn("Ovis: this PC did not join the account yet", error instanceof Error ? error.name : error);
      if (p.app === null && p.last === attempt && p.shown?.kind === "ready") p.show({ ...p.shown, enrollment: "failed" });
      return "failed" as const;
    }).finally(() => { p.enrolling.delete(opened); if (p.transport !== opened) opened.close(); }).then((failed) => { if (p.transport === opened) goOn(opened, attempt, failed === "failed"); });
    if (attempt.fresh === true && p.markedPairings.has(attempt.offer.server_id)) {
      const settledLink = done.then(() => undefined, () => undefined);
      p.linking.set(attempt.offer.server_id, settledLink);
      void settledLink.then(() => { if (p.linking.get(attempt.offer.server_id) === settledLink) p.linking.delete(attempt.offer.server_id); });
    }
  };
  const accepted = (opened: RelayTransport, attempt: Attempt): void => {
    if (p.transport !== opened) return;
    if (attempt.retryEnrollment) { p.last = attempt; p.show({ kind: "ready", name: attempt.offer.name ?? null, server_id: attempt.offer.server_id, enrollment: attempt.accountEnrollment ? "pending" : "local" }); enroll(opened, attempt); return; }
    if (attempt.fresh && attempt.accountEnrollment && !attempt.accountless) {
      p.last = attempt;
      p.show({ kind: "connecting", name: attempt.offer.name ?? null, approved: true, pairing: true });
      let waited: ReturnType<typeof setTimeout> | undefined;
      const steps = new AbortController();
      p.frontSteps?.abort();
      p.frontSteps = steps;
      const enter = (): void => {
        clearTimeout(waited);
        if (p.frontSteps === steps) p.frontSteps = null;
        if (steps.signal.aborted || p.transport !== opened || p.last !== attempt || p.app !== null) return;
        enterApp(opened, attempt);
      };
      if (!p.markedPairings.has(attempt.offer.server_id)) waited = setTimeout(enter, ACCOUNT_STEPS_WAIT_MS);
      enroll(opened, attempt, enter, steps.signal);
      return;
    }
    enterApp(opened, attempt);
    enroll(opened, attempt);
    goOn(opened, attempt);
  };
  /** To the new screens, once this page has done all that is today's: nothing of it is left half done. */
  const goOn = (opened: RelayTransport, attempt: Attempt, failed = false): void => {
    if (!inBuild() || p.app === null || p.enrolling.has(opened)) return;
    void p.decisions.get("session").then((session) => goOnToNext(attempt.offer.server_id, opened, failed || (attempt.accountless && session) ? null : session?.sign_in_id ?? ""))
      .catch((error: unknown) => { console.warn("Ovis: the new screens were not opened", error instanceof Error ? error.name : error); });
  };
  return { connect, endpointOf, enroll, keepOwnAnswer, enterApp, accepted };
}
