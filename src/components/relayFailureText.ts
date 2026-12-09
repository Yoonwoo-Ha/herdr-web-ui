import type { Translate } from "../lib/i18n.ts";
import type { RelayFailure } from "../lib/relay/shellState.ts";
import { CONFIRM_MS } from "../../shared/account-devices-api.ts";
import { PAIR_APPROVAL_MS } from "../../shared/relay-pair-sas.ts";

import { pcRow } from "../lib/relay/pcRow.ts";
import type { PcStatus } from "../lib/relay/pcStatus.ts";
import { outOfReachReason, pcWordText } from "./relayPcState.tsx";

export function relayFailureDetail(detail: string | null | undefined): string | null {
  if (detail == null || detail === "" || /^The relay closed the connection \(\d+\)$/.test(detail)) return null;
  return detail;
}

/** How this device came to the PC: the sheet's flow, a code or link pairing that waited on the PC's approval, or its account's key. */
export type RelayFailureFlow = "new" | "join" | "typed-code" | "key-link" | "account-key";

/** Failures that say this device could not reach the PC (off, silent, the relay's way down or refused): a PC's own page
 * re-checks those with the word every list of PCs uses, Check again. Any other failure (a pairing, a sign-in, the account)
 * is tried again as an action. */
const REACH_FAILURES: ReadonlySet<RelayFailure> = new Set(["pc-offline", "pc-unresponsive", "relay-unreachable", "relay-refused"]);
export function reachFailure(failure: RelayFailure): boolean {
  return REACH_FAILURES.has(failure);
}

/**
 * The sheet names its flow, since a refusal there has another cause and another fix than a pairing link's:
 * "new" adds a PC by the digits that its own screen shows; "join" pairs on the PC itself.
 */
export function relayFailureText(t: Translate, failure: RelayFailure, name: string, detail?: string | null, flow?: RelayFailureFlow, probe?: PcStatus): { title: string; copy: string; detail: string | null; retry: boolean } {
  const filtered = relayFailureDetail(detail);
  if (probe && failure === "pc-offline") {
    const row = pcRow({ failure, probe });
    if (row.off) return { title: pcWordText(row.word, t), copy: outOfReachReason(row, null, t) ?? "", detail: filtered, retry: true };
  }
  if (flow === "new") {
    if (failure === "pair-unavailable") return { title: t("{name} is no longer waiting to be added", { name }), copy: t("On {name}, open Settings → PCs & devices and keep that screen open (choose Keep waiting or Add this PC to my account if it shows one), then try again here. If it still refuses, wait a few minutes: it pauses after too many tries.", { name }), detail: filtered, retry: true };
  } else if (flow === "join") {
    if (failure === "pair-unavailable") return { title: t("{name} cannot take this device yet", { name }), copy: t("Show a new QR code on {name} and scan it.", { name }), detail: filtered, retry: true };
    // the PC is on: it could not reach the account service, to check the join (QA E5) or its own listing after the digits
    if (failure === "account-unreachable") return { title: t("{name} could not reach your Ovis account", { name }), copy: t("{name} is on, but it could not reach your Ovis account, so it cannot take this device right now. Try again in a moment.", { name }), detail: filtered, retry: true };
    if (failure === "pair-declined") return { title: t("{name} did not approve this device", { name }), copy: t("Try again and press Approve on {name}.", { name }), detail: filtered, retry: true };
  }
  switch (failure) {
    case "pair-unanswered": return { title: t("No answer from {name}", { name }), copy: t("Try again, then press [Approve] on {name}.", { name }), detail: filtered, retry: true };
    case "pair-declined": {
      const seconds = (flow === "typed-code" || flow === "key-link" ? CONFIRM_MS : PAIR_APPROVAL_MS) / 1000;
      const copy = flow === "typed-code"
        ? t("The code you entered was not approved. Try again and approve the request on {name} within {seconds} seconds.", { name, seconds })
        : t("It was declined, or not approved within {seconds} seconds. Try again and press Approve on {name}.", { name, seconds });
      return { title: t("{name} did not approve this device", { name }), copy, detail: filtered, retry: true };
    }
    case "pair-unavailable": return { title: t("{name} is not taking new devices right now", { name }), copy: t("Its link may have run out (it works for 10 minutes), or it may be paused after too many tries or busy with other devices. Copy a new link on the PC, or wait a few minutes."), detail: filtered, retry: false };
    case "new-devices-refused": return { title: t("{name} cannot add new devices right now", { name }), copy: t("Its Ovis account is past its relay limit, so the relay lets no new device in. Devices already added still connect. Check the account in Settings on the PC, or try again later."), detail: filtered, retry: true };
    case "not-added-yet": return { title: t("{name} has not added this device yet", { name }), copy: t("It adds the devices of your account a few minutes after they join. Try again in a moment."), detail: filtered, retry: true };
    case "pc-offline": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("Could not connect to {name} through the relay. Check that {name} is on and running Ovis, then check again.", { name }), detail: filtered, retry: true };
    case "pc-unresponsive": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("{name} answered but did not finish connecting in time. It may be busy or restarting. Check again in a moment; if it keeps happening, restart Ovis on {name}.", { name }), detail: filtered, retry: true };
    case "relay-unreachable": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("This device could not reach the relay. Check this device's network."), detail: filtered, retry: true };
    case "relay-refused": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("The relay turned this device away. Wait a minute, then try again."), detail: filtered, retry: true };
    case "needs-update": return { title: pcWordText(pcRow({ failure }).word, t), copy: t("{name} and this app speak different versions of the relay protocol. Update Ovis on the PC, then try again.", { name }), detail: filtered, retry: true };
    // the way back is the PC's approval either way: a join it approves for the account's key, a new QR code for a pairing
    case "revoked": return { title: t("This device was removed from {name}", { name }), copy: flow === "account-key" ? t("Ask again, then press [Approve] on {name}.", { name })
      : t("Its pairing was revoked on the PC, so this device's key for it is gone. To pair again, scan a new QR code on the PC."), detail: filtered, retry: false };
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
    case "account-unreachable":
    case "account-readd":
    case "list-pc-held": return { title: t("{name} is not ready to connect", { name }), copy: "", detail: null, retry: true };
    case "scan-expired": return { title: t("The QR code ran out while you signed in"), copy: t("Show a new QR code on {name} and scan it.", { name }), detail: filtered, retry: false };
  }
}
