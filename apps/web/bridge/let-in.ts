import { type AccountStore, indexedAccountStore } from "../../../packages/account/store.ts";
import { forgetPairing, takePendingKey } from "./lib/account/first.ts";
import { isRead, setRead } from "./lib/account/signInKey.ts";
import type { ShellDeviceStore } from "./lib/relay/device.ts";
import type { PhonePc, PhonePcs } from "./pcs.ts";
import { sleep } from "./ready.ts";
import { until } from "./shown.ts";

/**
 * A PC may not have read of a sign-in yet, or cannot ask its account just now: it turns the device away then, as it does one that
 * it does not know. So long it is waited before each further try: together longer than the five minutes after which a PC reads
 * its account by itself, and once after the minute in which it does not read it again for the same key (docs/account.md).
 */
const AGAIN_MS = [5_000, 15_000, 45_000, 90_000, 180_000] as const;

/** So many times a pairing that was refused leads to another try: with the key that a change of keys left behind, with one that another page has made, and without any. */
const PAIRINGS = 3;

/** What became of it: the PC, which is there or says itself why not, or in a word why there is none to ask. */
export type Came = { readonly pc: PhonePc; readonly isIn: boolean } | "unknown" | "removed" | "not_in";
interface With {
  /** Hears that the PC could not say yet whether it lets this device in, and is asked again. */ readonly waits?: () => void;
  readonly devices?: Pick<ShellDeviceStore, "update" | "removeRow">; readonly accounts?: Pick<AccountStore, "get" | "update">;
}

/**
 * Opens a PC with whatever this device holds for it: the key of its sign-in, or a pairing. The PC alone says whom it lets in,
 * and what it said of one key holds for no other: a pairing that it has ended goes, and then the account is asked for it.
 */
export async function letIn(id: string, pcs: Pick<PhonePcs, "find" | "look">, signal: AbortSignal, { waits = () => {}, devices, accounts = indexedAccountStore }: With = {}): Promise<Came> {
  for (let tries = 0, turns = 0, hasEnded = false; ;) {
    const pc = await until(pcs.find(id, true), signal);
    if (!pc) return hasEnded ? "removed" : "unknown";
    pc.again();
    if (await until(pc.connected(), signal)) return { pc, isIn: true };
    const { why, candidate: { browser, saved, name } } = pc;
    if (pc.blocked) return { pc, isIn: false };
    // it was the pairing that was refused, also where the account lists the PC and its key was tried first
    if (why === "revoked" && saved && turns++ < PAIRINGS) {
      // where that is another one by now, as another page has paired anew, that one is tried
      if (!await takePendingKey(id, saved, devices) && await forgetPairing(id, saved, name, devices)) hasEnded = true;
      await pcs.look();
      continue;
    }
    if (why === "revoked") return "not_in";
    const isUnread = why === "not-added-yet" && browser !== undefined && !await isRead(accounts, browser.signInId, id), pause = AGAIN_MS[tries++];
    if (pause !== undefined && (isUnread || why === "account-unreachable")) {
      waits();
      await until(sleep(pause), signal);
      continue;
    }
    if (isUnread) await setRead(accounts, browser.signInId, id);
    return { pc, isIn: false };
  }
}
