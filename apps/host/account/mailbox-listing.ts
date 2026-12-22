/**
 * The mailbox's check of this PC's listing in its account: whether the account still holds the listing this PC was
 * admitted in (askServiceListing, which pins or clears the PC's account binding on the service's word), and how long a
 * yes stands and which of the checks under way it came from (ListingChecks). The mailbox owns its service calls, its
 * completion receipt and its stop: each is looked up on it where it is used.
 */
import type { RelayIdentity } from "../relay/identity.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import type { AccountMailbox } from "./mailbox.ts";
import type { ListingVerdict, NamedListing } from "./mailbox-snapshot.ts";
import { completed, LISTING_CONFIRMED_MS, listingChanged, type CompletionScope } from "./mailbox-parts.ts";
import { UNPINNED_CLEAR } from "./pc-binding.ts";

/** What the listing check uses of its mailbox: the state it reads, and the mailbox's own service calls. Of the device store: these reads, and two writes (pin the listing, clear the binding). */
type ListingMailbox = Readonly<Pick<AccountMailbox, "stopped" | "completion" | "page" | "confirmCompletion" | "askListing">> & {
  readonly options: Pick<AccountMailbox["options"], "identity"> & {
    readonly devices: Pick<DeviceStore, "account" | "serviceBinding" | "linkBinding" | "serviceListing" | "waitClock" | "pinServiceListing" | "clearAccountBinding">;
  };
};

/**
 * The yes that stands for this PC's listing, and the checks that asked for one: every check and every mailbox read that
 * names the listing takes its place in one count (nextSeq), so a newer word always wins over an older one.
 */
export class ListingChecks {
  private listingConfirmed: { readonly key: string; readonly at: number; readonly wallAt: number; readonly seq: number } | null = null;
  /** The newest check that brought no yes: a yes asked for before it is not kept. */
  private listingFailed: { readonly key: string; readonly seq: number } | null = null;
  private listingChecks = 0;
  private listingCheck: { readonly key: string; readonly verdict: Promise<ListingVerdict> } | null = null;

  constructor(private readonly mailbox: ListingMailbox) {}

  /** The next place in the count, for a mailbox read that names the listing (a pull's drain, or askListingNamed). */
  nextSeq(): number { return ++this.listingChecks; }

  /**
   * Whether the account still holds the listing this PC was admitted in. A successful snapshot identifies the account,
   * not the listing, so only the admitted listing's scoped receipt answers. One positive answer stands for
   * LISTING_CONFIRMED_MS from when it was asked for, so a burst of sign-ins asks once; nothing else is kept.
   */
  async confirmsListing(binding: string): Promise<ListingVerdict> {
    const key = this.listingKey(binding);
    if (key === null) return "refused";
    if (this.listingStands(key)) return "confirmed";
    const verdict = await (this.listingCheck?.key === key ? this.listingCheck.verdict : this.checkListing(binding));
    if (verdict !== "confirmed") return verdict;
    const now = this.listingKey(binding);
    if (now === null) return "refused";
    return this.listingStands(now) ? "confirmed" : "unreachable";
  }

  /** Whether a positive answer for this binding's listing stands now: what a grant or a commit made later than its check rests on. */
  listingFresh(binding: string): boolean {
    const key = this.listingKey(binding);
    return key !== null && this.listingStands(key);
  }

  /**
   * The same question, asked now: a read that releases account rows never rests on an answer from before its pages.
   */
  checkListing(binding: string): Promise<ListingVerdict> {
    const key = this.listingKey(binding);
    if (key === null) return Promise.resolve("refused");
    const at = this.mailbox.options.devices.waitClock().now();
    const wallAt = Date.now();
    const seq = ++this.listingChecks;
    const verdict = this.mailbox.askListing(binding).then((answer) => {
      const kept = this.listingConfirmed;
      if (answer !== "confirmed") {
        // a later check that brought no yes ends an earlier yes for the same listing, also one still on its way
        const failed = this.listingFailed;
        if (failed === null || failed.key !== key || failed.seq < seq) this.listingFailed = { key, seq };
        if (kept !== null && kept.key === key && kept.seq <= seq) this.listingConfirmed = null;
        return answer;
      }
      const confirmed = this.listingKey(binding);
      if (confirmed === null) return "refused";
      if (this.listingFailed?.key === confirmed && this.listingFailed.seq > seq) return answer;
      if (kept === null || kept.key !== confirmed || kept.seq <= seq) this.listingConfirmed = { key: confirmed, at, wallAt, seq };
      return answer;
    });
    if (this.listingCheck?.key !== key) {
      const check = { key, verdict };
      this.listingCheck = check;
      void verdict.finally(() => { if (this.listingCheck === check) this.listingCheck = null; });
    }
    return verdict;
  }

  /** A yes for `binding`'s listing, asked at `at`/`wallAt` by `answer`, unless a newer check said otherwise. */
  confirmListing(binding: string, answer: NamedListing, at: number, wallAt: number): void {
    const key = this.listingKey(binding);
    if (key !== null && !(this.listingFailed?.key === key && this.listingFailed.seq > answer.seq)
      && !(this.listingConfirmed?.key === key && this.listingConfirmed.seq > answer.seq)) {
      this.listingConfirmed = { key, at, wallAt, seq: answer.seq };
    }
  }

  private listingKey(binding: string): string | null {
    const devices = this.mailbox.options.devices;
    const account = devices.account();
    let identity: RelayIdentity | undefined;
    try { identity = this.mailbox.options.identity(); } catch { return null; }
    if (this.mailbox.stopped || !identity || account === null || (devices.serviceBinding() ?? devices.linkBinding()) !== binding) return null;
    return [binding, account, identity.server_id, devices.serviceListing() ?? ""].join("\0");
  }

  /** Both clocks bound it: the PC's wall clock set back, or a sleep the monotonic clock did not count, extends nothing. */
  private listingStands(key: string): boolean {
    const kept = this.listingConfirmed;
    if (kept === null || kept.key !== key) return false;
    const age = this.mailbox.options.devices.waitClock().now() - kept.at;
    const wallAge = Date.now() - kept.wallAt;
    return age >= 0 && age < LISTING_CONFIRMED_MS && wallAge >= 0 && wallAge < LISTING_CONFIRMED_MS;
  }
}

export async function askServiceListing(mailbox: ListingMailbox, binding: string): Promise<ListingVerdict> {
  const devices = mailbox.options.devices;
  const account = devices.account();
  let identity: RelayIdentity | undefined;
  try { identity = mailbox.options.identity(); } catch { return "refused"; }
  if (!identity || account === null || mailbox.stopped) return "refused";
  const serverId = identity.server_id;
  const listing = devices.serviceListing();
  const linked = devices.linkBinding() === binding;
  const bound = () => !mailbox.stopped && devices.account() === account && (linked ? devices.linkBinding() : devices.serviceBinding()) === binding
    && mailbox.options.identity()?.server_id === serverId;
  if (!bound()) return "refused";
  // every answer is for the listing it asked about: one that a pin or a clear replaced meanwhile decides nothing
  const current = () => bound() && devices.serviceListing() === listing;
  try {
    if (linked) {
      // This mailbox response names the listing of the PC proving its identity. It is not a device-list read.
      const named = (await mailbox.page(identity, account, null)).listing;
      if (!current()) return "refused";
      if (named === undefined) return "unreachable";
      if (named === null || (listing !== undefined && named !== listing)) return "refused";
      if (listing === undefined) devices.pinServiceListing(binding, named);
      return bound() && devices.serviceListing() === named ? "confirmed" : "refused";
    }
    if (listing !== undefined) {
      const answer = await listingCompleted(mailbox, identity, { account, listing_id: listing });
      return answer === "changed" || !current() ? "refused" : answer;
    }
    const pinned = await pinOldBinding(mailbox, identity, binding, account, current);
    if (pinned === "confirmed") return bound() && devices.serviceListing() !== undefined ? "confirmed" : "refused";
    // the service did not say, or what it pinned is not confirmed yet: nothing is decided, and the binding stays
    if (pinned === "unreachable") return bound() ? "unreachable" : "refused";
    if (!current()) return "refused";
    devices.clearAccountBinding("unlisted", UNPINNED_CLEAR);
    return "readd";
  } catch { return bound() ? "unreachable" : "refused"; }
}

async function listingCompleted(mailbox: ListingMailbox, identity: RelayIdentity, scope: CompletionScope): Promise<"confirmed" | "changed" | "unreachable"> {
  try { return completed(await mailbox.confirmCompletion(identity, scope)) ? "confirmed" : "unreachable"; }
  catch (error) { return listingChanged(error) ? "changed" : "unreachable"; }
}

/**
 * The one place that says whether a binding from before listings were kept (0.5.9) may name one, and pins it. Two
 * sources count. The completion receipt this PC kept from its bind, when the service still confirms that listing.
 * With no receipt, the service's own word (`listing_admitted` beside `listing_id` in a mailbox answer) that the
 * listing it holds this PC under stands on a one-press admission this PC took: that listing is pinned, then
 * confirmed as every pinned one is. An admission as such is no evidence (a device of the account can list the PC
 * again and admit it with no press here), nor is the account's current listing, which this PC's own mailbox pull
 * would let it complete.
 * `unpinnable`: the service refused the receipt, or said the listing stands on no such admission, or that there is
 * none. `unreachable`: it did not say (no answer, a malformed one, or a service from before the field), which is
 * never a no. What becomes of the binding is the caller's.
 */
async function pinOldBinding(mailbox: ListingMailbox, identity: RelayIdentity, binding: string, account: string, current: () => boolean): Promise<"confirmed" | "unreachable" | "unpinnable"> {
  const receipt = mailbox.completion;
  if (receipt !== null && receipt.account === account) {
    const kept = await listingCompleted(mailbox, identity, receipt);
    if (kept === "confirmed" && current()) mailbox.options.devices.pinServiceListing(binding, receipt.listing_id);
    return kept === "changed" ? "unpinnable" : kept;
  }
  // asked as a pull asks, acknowledging nothing: an answer a pull would reject says nothing
  const said = await mailbox.page(identity, account, null).catch(() => null);
  if (said === null || said.admitted === undefined || said.listing === undefined || (said.listing === null && said.admitted)) return "unreachable";
  if (said.listing === null || !said.admitted) return "unpinnable";
  // the answer is for the binding and account it was asked for
  if (!current()) return "unreachable";
  mailbox.options.devices.pinServiceListing(binding, said.listing);
  // pinned from here on: a listing that changed since the answer is refused as any pinned one's, by the caller
  const now = await listingCompleted(mailbox, identity, { account, listing_id: said.listing });
  return now === "changed" ? "unpinnable" : now;
}
