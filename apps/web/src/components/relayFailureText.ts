import type { Translate } from "../lib/i18n.ts";
import type { NotReadyReason, RelayFailure } from "../../../../next/bridge/lib/relay/shellState.ts";
import { PENDING_MS } from "../../../../packages/protocol/pair-fingerprint.ts";
import { pcRow } from "../lib/relay/pcRow.ts";
import type { PcStatus } from "../../../../next/bridge/lib/relay/pcStatus.ts";
import { outOfReachReason, pcWordText } from "./relayPcState.tsx";

export function relayFailureDetail(detail: string | null | undefined): string | null {
  if (detail == null || detail === "" || /^The relay closed the connection \(\d+\)$/.test(detail)) return null;
  return detail;
}

/** Failures that say this device could not reach the PC (off, silent, the relay's way down or refused): a PC's own page
 * re-checks those with the word every list of PCs uses, Check again. Any other failure (a pairing, a sign-in, the account)
 * is tried again as an action. */
const REACH_FAILURES: ReadonlySet<RelayFailure> = new Set(["pc-offline", "pc-unresponsive", "relay-unreachable", "relay-refused", "too-many-windows"]);
export function reachFailure(failure: RelayFailure): boolean {
  return REACH_FAILURES.has(failure);
}

/** Failures the PC's QR code gets past: scanning it pairs this device whatever the PC says of the account. */
export function qrCodeHelps(failure: RelayFailure): boolean {
  return failure === "not-in-account" || failure === "account-refused";
}

const accountReaddText = (t: Translate, name: string): string => t("Add {name} to your account again: on {name}, open Settings → Account.", { name });

/** Why a PC's page waits (NotReadyReason): it tries again by itself, so only a cause the person ends asks something of them. */
export function notReadyText(t: Translate, reason: NotReadyReason, name: string): string {
  return reason === "account-readd" ? accountReaddText(t, name) : t("The Ovis account service did not answer {name}. This page keeps trying.", { name });
}

export function relayFailureText(t: Translate, failure: RelayFailure, name: string, detail?: string | null, probe?: PcStatus): { title: string; copy: string; detail: string | null; retry: boolean } {
  const filtered = relayFailureDetail(detail);
  if (probe && failure === "pc-offline") {
    const row = pcRow({ failure, probe });
    if (row.off) return { title: pcWordText(row.word, t), copy: outOfReachReason(row, null, t) ?? "", detail: filtered, retry: true };
  }
  switch (failure) {
    case "pair-unanswered": return { title: t("No answer from {name}", { name }), copy: t("Try again, then press [Approve] on {name}.", { name }), detail: filtered, retry: true };
    case "pair-declined": return {
      title: t("{name} did not approve this device", { name }),
      copy: t("It was declined, or not approved within {minutes} minutes. Try again and press Approve on {name}.", { name, minutes: PENDING_MS / 60_000 }),
      detail: filtered,
      retry: true,
    };
    case "pair-unavailable": return { title: t("{name} is not taking new devices right now", { name }), copy: t("Its link may have run out (it works for 10 minutes), or it may be paused after too many tries or busy with other devices. Copy a new link on the PC, or wait a few minutes."), detail: filtered, retry: false };
    case "new-devices-refused": return { title: t("{name} cannot add new devices right now", { name }), copy: t("Its Ovis account is past its relay limit, so the relay lets no new device in. Devices already added still connect. Check the account in Settings on the PC, or try again later."), detail: filtered, retry: true };
    case "not-added-yet": return { title: t("{name} has not added this device yet", { name }), copy: t("It adds the devices of your account a few minutes after they join. Try again in a moment."), detail: filtered, retry: true };
    case "pc-offline": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("Could not connect to {name} through the relay. Check that {name} is on and running Ovis, then check again.", { name }), detail: filtered, retry: true };
    case "pc-unresponsive": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("{name} answered but did not finish connecting in time. It may be busy or restarting. Check again in a moment; if it keeps happening, restart Ovis on {name}.", { name }), detail: filtered, retry: true };
    case "relay-unreachable": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("This device could not reach the relay. Check this device's network."), detail: filtered, retry: true };
    case "relay-refused": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("The relay turned this device away. Wait a minute, then try again."), detail: filtered, retry: true };
    case "too-many-windows": return { title: t("Open in too many windows"), copy: t("Too many windows on this device have {name} open, so this one is paused.", { name }), detail: filtered, retry: true };
    case "needs-update": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("{name} and this app speak different versions of the relay protocol. Make sure both run the newest Ovis, then try again.", { name }), detail: filtered, retry: true };
    case "pc-older": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("{name} runs an older Ovis than this app. Update Ovis on the PC, then try again.", { name }), detail: filtered, retry: true };
    case "app-older": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("{name} runs a newer Ovis than this app. Update this app, then try again.", { name }), detail: filtered, retry: true };
    case "not-in-account": return { title: t("{name} is not in your account yet", { name }), copy: t("Add {name} to your account on the PC itself, under Settings → Account, then try again. Or scan the PC's QR code.", { name }), detail: filtered, retry: true };
    case "account-refused": return { title: t("{name} did not accept your account", { name }), copy: t("It may not be in your account yet. Check on the PC, under Settings → Account, then try again. Or scan the PC's QR code."), detail: filtered, retry: true };
    case "revoked": return { title: t("This device was removed from {name}", { name }), copy: t("Its pairing was revoked on the PC, so this device's key for it is gone. To pair again, scan a new QR code on the PC."), detail: filtered, retry: false };
    case "identity-changed": return { title: t("{name} has a new identity", { name }), copy: t("The PC's relay key is not the one this device paired with, so the saved pairing cannot be trusted. Forget it, then pair again from a new QR code on the PC."), detail: filtered, retry: false };
    case "code-expired": return { title: t("That pairing code no longer works"), copy: t("The code was wrong, used up or expired. Scan a new QR code on the PC."), detail: filtered, retry: false };
    case "bad-offer": return { title: t("This pairing link is damaged"), copy: t("Part of the link is missing or changed. Scan the QR code on the PC again, or copy its link whole."), detail: filtered, retry: false };
    // a marked code's pairing stopped before it reached the PC: the code was not used, and the same link tries again
    case "sign-in-first": return { title: t("Sign in to add this device to {name}", { name }), copy: t("Sign in on this device, then scan the QR code again."), detail: filtered, retry: false };
    case "account-unlisted": return { title: t("Your account does not list {name}", { name }), copy: t("Nothing was paired: sign in to the same account on {name}, then try again.", { name }), detail: filtered, retry: true };
    case "account-busy": return { title: t("Too many adds just now"), copy: t("Nothing was paired: wait a few minutes, then try again."), detail: filtered, retry: true };
    case "admission-unanswered": return { title: t("Your Ovis account did not answer"), copy: t("Nothing was paired: check this device's connection, then try again."), detail: filtered, retry: true };
    case "admission-failed": return { title: t("Your account could not check this device"), copy: t("Nothing was paired: sign out and back in on this device, then try again."), detail: filtered, retry: true };
    // paired, but the new key was not taken: no link was sent, so only a new scan pairs again
    case "new-key-unvouched": return { title: t("Your account did not take this device's new key"), copy: t("Show a new QR code on {name} and scan it.", { name }), detail: filtered, retry: false };
    // the PC refused the first link: only a new scan pairs again
    case "link-required": return { title: t("{name} no longer takes this QR code", { name }), copy: t("Show a new QR code on {name} and scan it.", { name }), detail: filtered, retry: false };
    case "account-mismatch": return { title: t("{name} is not set up for your account", { name }), copy: t("On {name}, sign in to your account and show a new QR code, then scan it.", { name }), detail: filtered, retry: false };
    case "unverified-device": return { title: t("{name} could not check this device with your account", { name }), copy: t("Wait a few minutes, then show a new QR code on {name} and scan it.", { name }), detail: filtered, retry: false };
    case "account-silent": return { title: t("Your Ovis account did not answer"), copy: t("Check this device's connection, then try again."), detail: null, retry: true };
    case "pc-full": return { title: t("{name} is not ready to connect", { name }), copy: t("{name} has too many open connections. Close Ovis in a window or on a device you do not use, then try again.", { name }), detail: null, retry: true };
    case "account-unreachable": return { title: t("{name} is not ready to connect", { name }), copy: t("The Ovis account service did not answer {name}. Try again in a moment.", { name }), detail: null, retry: true };
    case "account-readd": return { title: t("{name} is not ready to connect", { name }), copy: accountReaddText(t, name), detail: null, retry: true };
    case "list-pc-held": return { title: t("{name} is not ready to connect", { name }), copy: "", detail: null, retry: true };
    case "offer-changed": return { title: t("Connection blocked"), copy: t("Something on the way to {name} changed the security offer, so this device did not connect. Try again later, or from another network.", { name }), detail: filtered, retry: true };
    case "scan-expired": return { title: t("The QR code ran out while you signed in"), copy: t("Show a new QR code on {name} and scan it.", { name }), detail: filtered, retry: false };
  }
}
