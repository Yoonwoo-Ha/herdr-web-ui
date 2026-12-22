/**
 * The account's whole snapshot read (Step 2, S2-24) as the PC's mailbox runs it: which listing it rests on, when it
 * lets the account's rows in, and when it clears the PC's account binding. The mailbox owns every piece of state it
 * reads or writes: each is looked up on it where it is used.
 */
import { logAccess } from "../platform/connection-diagnostics.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import type { AccountMailbox } from "./mailbox.ts";
import { AccountServiceRefusal } from "./mailbox-parts.ts";
import { readSnapshot, type ReadOutcome } from "./snapshot-read.ts";

/**
 * The account service's word on this PC's listing: `unreachable` when it gave none (so nothing was decided), `readd`
 * when an older binding could name no listing and was cleared for it, `refused` for every other end.
 */
export type ListingVerdict = "confirmed" | "unreachable" | "readd" | "refused";

/** A mailbox answer's word on this PC's listing, with the binding and account it was asked for. */
export interface NamedListing { readonly seq: number; readonly binding: string; readonly account: string; readonly listing: string | null | undefined }

/** What one read uses of its mailbox: the state it reads and writes, and the mailbox's own calls. Of the device store: these reads, and three writes (clear the binding, pin the listing, drop listed removals). */
type SnapshotMailbox = Pick<AccountMailbox, "stopped" | "pendingError" | "snapshotPage" | "listing" | "listingFresh" | "goneAccount" | "error"> & {
  readonly options: Pick<AccountMailbox["options"], "snapshot"> & {
    readonly devices: Pick<DeviceStore, "accountRowsMoving" | "serviceBinding" | "linkBinding" | "serviceListing" | "waitClock"
      | "awaitsFirstListing" | "clearAccountBinding" | "pinServiceListing" | "dropListedRemoved">;
  };
};

/** `answer`: what this read's own mailbox call named as the PC's listing (a pull's drain, or askListingNamed). */
/** `whole`: the account's rows were read whole, or there were none to read, or the service reads none (step2_off): what unreadKey may rest on. */
/** `switching`: the read right before a move's switch, where a source that no longer exists has nothing left to apply. */
export async function readAccountSnapshot(mailbox: SnapshotMailbox, answer?: NamedListing, switching = false): Promise<{ outcome: ReadOutcome | null; adds: number; whole: boolean }> {
  const empty = { outcome: null, adds: 0, whole: true };
  if (mailbox.options.devices.accountRowsMoving()) return { ...empty, whole: false };
  const snapshot = mailbox.options.snapshot;
  if (!snapshot || mailbox.stopped) return empty;
  const account = snapshot.account();
  const ports = snapshot.ports();
  if (account === null || ports === null) return empty;
  const used = snapshot.used?.();
  // the binding this read is for: a refusal answers for it alone, never for one made after it to the same account
  const binding = mailbox.options.devices.serviceBinding();
  // A PC a device's link bound lets the account's rows in under the listing the account named at their first read.
  // Another listing since is another add of this PC, made with no word of it: it leaves, as when it is not listed
  const linked = mailbox.options.devices.linkBinding();
  // an answer is for the binding and account it was asked for: one that came back to another names nothing
  const named = answer !== undefined && answer.binding === linked && answer.account === account ? answer.listing : undefined;
  const pinned = linked === null ? undefined : mailbox.options.devices.serviceListing();
  const askedAt = mailbox.options.devices.waitClock().now();
  const wallAt = Date.now();
  if (pinned !== undefined && typeof named === "string" && named !== pinned) {
    logAccess({ event: "account.listing.replaced" });
    mailbox.options.devices.clearAccountBinding("unlisted", "account");
    return empty;
  }
  let unlisted = false;
  let gone = false;
  let step2Off = false;
  try {
    const outcome = await readSnapshot(async (cursor) => {
      const page = await mailbox.snapshotPage(account, cursor, used).catch((error: unknown) => {
        if (error instanceof AccountServiceRefusal && error.path === "/v1/pc/snapshot") {
          // A hidden 404 is ambiguous. Only the named refusal can excuse legacy catch-up.
          unlisted = error.status === 403 && error.code === "not_listed";
          gone = unlisted && error.accountGone;
          if (unlisted) logAccess({ event: "account.snapshot.refused", status: 403, reason: "not_listed" });
          step2Off = error.status === 404 && error.code === "step2_off";
        }
        throw error;
      });
      return page;
    }, { ...ports, scope: () => mailbox.stopped ? null : ports.scope(),
      // the snapshot is whole and checked, so the service answered this PC: the listing's answer is the newest thing the commit rests on
      // one a link bound lets more in only under the listing its rows were let in under, named by this read's own mailbox
      widen: async () => mailbox.pendingError === null && (binding !== null ? await mailbox.listing.checkListing(binding) === "confirmed" && mailbox.listingFresh(binding) : (linked === null || (typeof named === "string" && (pinned === undefined || named === pinned)))),
      narrow: (snapshot) => { mailbox.options.devices.dropListedRemoved(snapshot); },
    });
    if (step2Off && !mailbox.stopped) ports.step2Off?.();
    const devices = mailbox.options.devices;
    // A PC stands in its account on the account's listing of it: once the account stops listing it, it leaves. One a
    // device's link just bound is listed by that device after its link: until then, for a bounded time, it is not yet listed
    // An account that no longer exists removed nobody: the PC stays bound to it, rows and all, until its own window,
    // signed in to an account, moves it there (apps/web/src/lib/useOwnWindowPrompts.ts); only a removal makes it leave
    if (gone) mailbox.goneAccount = account;
    else if (outcome.committed) mailbox.goneAccount = null;
    if (unlisted && !gone && ((binding !== null && devices.serviceBinding() === binding) || (linked !== null && devices.linkBinding() === linked && !devices.awaitsFirstListing()))) devices.clearAccountBinding("unlisted", "account");
    else if (outcome.committed && linked !== null && devices.linkBinding() === linked) {
      if (typeof named === "string") devices.pinServiceListing(linked, named);
      if (answer) mailbox.listing.confirmListing(linked, answer, askedAt, wallAt);
    }
    return { outcome, adds: 0, whole: outcome.committed || step2Off || (switching && gone) };
  } catch (error) {
    mailbox.error = error instanceof Error ? error.message : String(error);
    return empty;
  }
}
