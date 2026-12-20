/**
 * What the mailbox's listing check decides: which verdict the account service's word on this PC's listing gives
 * (confirmed, unreachable, readd, refused), when it pins or clears the PC's account binding, how long a yes stands on
 * both clocks, and which of two checks under way wins. The service's answers are stubbed at the mailbox's proved
 * call; the PC's binding state is a plain object.
 */
import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RelayIdentity } from "../relay/identity.ts";
import { TestClock } from "../../../packages/protocol/time.test-helpers.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { AccountMailbox, AccountServiceRefusal, LISTING_CONFIRMED_MS } from "./mailbox.ts";
import type { NamedListing, SnapshotReadPorts } from "./mailbox-snapshot.ts";

const ACCOUNT = "acct_1";
const OTHER_ACCOUNT = "acct_2";
const SERVER = "0123456789abcdef0123456789abcdef";
const OTHER_SERVER = "fedcba9876543210fedcba9876543210";
const LISTING_A = "a".repeat(32);
const LISTING_B = "b".repeat(32);
const BIND = "bind_1";
const START = Date.parse("2026-12-11T00:00:00.000Z");

type Reply = Record<string, unknown> | null;
type Scope = { readonly account: string; readonly listing_id: string };

/** The mailbox's own calls the listing check reaches: every service call goes through proved. */
interface Internals {
  proved(identity: RelayIdentity, path: string, body: Record<string, unknown>, gone?: boolean, completion?: Scope): Promise<Reply>;
  snapshotReadPorts(): SnapshotReadPorts;
  askListingNamed(): Promise<NamedListing | undefined>;
}

const dirs: string[] = [];
afterEach(() => {
  mock.restore();
  setSystemTime();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A mailbox answer naming `listing` (omitted when undefined) and, when given, whether it stands on an admission. */
function says(listing: string | null | undefined, admitted?: boolean): Reply {
  return { records: [], ...(listing === undefined ? {} : { listing_id: listing }), ...(admitted === undefined ? {} : { listing_admitted: admitted }) };
}
const COMPLETED: Reply = { completed_at: new Date(START).toISOString() };
const changed = () => new AccountServiceRefusal(409, "listing_changed", "/v1/pc/complete");

type Answer = Reply | Error | ((body: Record<string, unknown>) => Promise<Reply> | Reply);

/**
 * A PC in ACCOUNT bound by `service` (a service binding) or `link` (a device's link), its listing pinned as `listing`,
 * with `receipt` as the completion receipt kept on disk. `takesPins: false` / `takesClears: false` is a store whose pin
 * or clear does not take.
 */
function pc(over: { service?: string | null; link?: string | null; listing?: string; receipt?: Scope; takesPins?: boolean; takesClears?: boolean } = {}) {
  const state = {
    account: ACCOUNT as string | null, service: over.service ?? null, link: over.link ?? null, listing: over.listing,
    server: SERVER as string | null, identityThrows: false,
  };
  const calls: string[][] = [];
  const clock = new TestClock();
  const devices = {
    opensAll: () => false,
    accountError: null,
    account: () => state.account,
    serviceBinding: () => state.service,
    linkBinding: () => state.link,
    serviceListing: () => state.listing,
    waitClock: () => clock,
    pinServiceListing: (binding: string, listing: string) => {
      calls.push(["pin", binding, listing]);
      if (over.takesPins !== false) state.listing = listing;
    },
    clearAccountBinding: (reason: string, by: string) => {
      calls.push(["clear", reason, by]);
      if (over.takesClears === false) return false;
      state.service = null;
      state.link = null;
      state.listing = undefined;
      return true;
    },
  };
  let completionPath: string | undefined;
  if (over.receipt) {
    const dir = mkdtempSync(join(tmpdir(), "mailbox-listing-"));
    dirs.push(dir);
    completionPath = join(dir, "completion.json");
    writeFileSync(completionPath, JSON.stringify(over.receipt));
  }
  const mailbox = new AccountMailbox({
    devices: devices as unknown as DeviceStore,
    identity: () => {
      if (state.identityThrows) throw new Error("identity unreadable");
      return state.server === null ? undefined : ({ server_id: state.server }) as RelayIdentity;
    },
    service: "https://account.test",
    ...(completionPath === undefined ? {} : { completionPath }),
  });
  const internals = mailbox as unknown as Internals;
  const asked: { path: string; body: Record<string, unknown>; completion?: Scope }[] = [];
  const answers: Record<string, Answer> = {};
  /** Replies held until the test releases them, in the order the calls came. */
  const held: PromiseWithResolvers<Reply>[] = [];
  let holding = false;
  spyOn(internals, "proved").mockImplementation(async (_identity, path, body, _gone, completion) => {
    asked.push({ path, body: { ...body }, ...(completion ? { completion } : {}) });
    if (holding) {
      const reply = Promise.withResolvers<Reply>();
      held.push(reply);
      return await reply.promise;
    }
    const answer = answers[path];
    if (answer === undefined) throw new Error(`unexpected call to ${path}`);
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? await answer(body) : answer;
  });
  return {
    mailbox, state, clock, calls, asked, held,
    paths: () => asked.map(({ path }) => path),
    mailboxSays: (answer: Answer) => { answers["/v1/pc/mailbox"] = answer; },
    completes: (answer: Answer) => { answers["/v1/pc/complete"] = answer; },
    hold: () => { holding = true; },
    ports: () => internals.snapshotReadPorts(),
    askNamed: () => internals.askListingNamed(),
  };
}

describe("a link binding: the PC's own mailbox names its listing", () => {
  test("the pinned listing named again is confirmed, asked as a pull asks, and pins or clears nothing", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    expect(machine.asked).toEqual([{ path: "/v1/pc/mailbox", body: { account: ACCOUNT, ack: null, with_listing_id: true, with_snapshot_version: true } }]);
    expect(machine.calls).toEqual([]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("with no listing pinned yet, the one named is pinned for the binding and confirmed", async () => {
    const machine = pc({ link: BIND });
    machine.mailboxSays(says(LISTING_A));
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    expect(machine.calls).toEqual([["pin", BIND, LISTING_A]]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("a pin that did not take confirms nothing", async () => {
    const machine = pc({ link: BIND, takesPins: false });
    machine.mailboxSays(says(LISTING_A));
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.calls).toEqual([["pin", BIND, LISTING_A]]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("an answer that names no listing decides nothing: unreachable, nothing pinned", async () => {
    const machine = pc({ link: BIND });
    machine.mailboxSays(says(undefined));
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("unreachable");
    expect(machine.calls).toEqual([]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("a listing named as none, or another than the pinned one, is refused and pins or clears nothing", async () => {
    for (const [pinned, named] of [[undefined, null], [LISTING_A, null], [LISTING_A, LISTING_B]] as const) {
      const machine = pc({ link: BIND, ...(pinned === undefined ? {} : { listing: pinned }) });
      machine.mailboxSays(says(named));
      expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
      expect(machine.calls).toEqual([]);
      expect(machine.state.listing).toBe(pinned);
    }
  });

  test("an account, relay identity or link changed during the ask makes the answer refused, and nothing is pinned", async () => {
    const changes: ((state: ReturnType<typeof pc>["state"]) => void)[] = [
      (state) => { state.account = OTHER_ACCOUNT; },
      (state) => { state.server = OTHER_SERVER; },
      (state) => { state.link = "bind_2"; },
    ];
    for (const change of changes) {
      const machine = pc({ link: BIND });
      machine.mailboxSays(() => { change(machine.state); return says(LISTING_A); });
      expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
      expect(machine.calls).toEqual([]);
      expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    }
  });

  test("a listing pinned while the ask was out is not overwritten by its answer", async () => {
    const machine = pc({ link: BIND });
    machine.mailboxSays(() => { machine.state.listing = LISTING_B; return says(LISTING_A); });
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.calls).toEqual([]);
    expect(machine.state.listing).toBe(LISTING_B);
  });

  test("a failed ask is unreachable while the binding stands, refused once it changed", async () => {
    const standing = pc({ link: BIND, listing: LISTING_A });
    standing.mailboxSays(new TypeError("fetch failed"));
    expect(await standing.mailbox.confirmsListing(BIND)).toBe("unreachable");
    const moved = pc({ link: BIND, listing: LISTING_A });
    moved.mailboxSays(() => { moved.state.account = OTHER_ACCOUNT; throw new TypeError("fetch failed"); });
    expect(await moved.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(standing.calls).toEqual([]);
    expect(moved.calls).toEqual([]);
  });
});

describe("a service binding with its listing pinned: the listing's completion receipt answers", () => {
  test("a completion the service took confirms, asked with a proof scoped to the account and the pinned listing", async () => {
    const machine = pc({ service: BIND, listing: LISTING_A });
    machine.completes(COMPLETED);
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    const scope = { account: ACCOUNT, listing_id: LISTING_A };
    expect(machine.asked).toEqual([{ path: "/v1/pc/complete", body: scope, completion: scope }]);
    expect(machine.calls).toEqual([]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("listing_changed is refused and clears the binding as the account's", async () => {
    const machine = pc({ service: BIND, listing: LISTING_A });
    machine.completes(changed());
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.calls).toEqual([["clear", "unlisted", "account"]]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("listing_changed is refused even when the clear did not take", async () => {
    const machine = pc({ service: BIND, listing: LISTING_A, takesClears: false });
    machine.completes(changed());
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.calls).toEqual([["clear", "unlisted", "account"]]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("an answer with no completion time, or another refusal, is unreachable and clears nothing", async () => {
    for (const answer of [{} as Reply, new AccountServiceRefusal(503, null, "/v1/pc/complete"), new TypeError("fetch failed")]) {
      const machine = pc({ service: BIND, listing: LISTING_A });
      machine.completes(answer);
      expect(await machine.mailbox.confirmsListing(BIND)).toBe("unreachable");
      expect(machine.calls).toEqual([]);
      expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    }
  });

  test("a listing pinned anew while the completion was out makes its yes refused", async () => {
    const machine = pc({ service: BIND, listing: LISTING_A });
    machine.completes(() => { machine.state.listing = LISTING_B; return COMPLETED; });
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });
});

describe("a service binding from before listings were kept: pinned from the receipt or the service's word, or cleared", () => {
  test("a kept receipt for this account that the service still confirms pins its listing and confirms", async () => {
    const receipt = { account: ACCOUNT, listing_id: LISTING_A };
    const machine = pc({ service: BIND, receipt });
    machine.completes(COMPLETED);
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    expect(machine.asked).toEqual([{ path: "/v1/pc/complete", body: receipt, completion: receipt }]);
    expect(machine.calls).toEqual([["pin", BIND, LISTING_A]]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("a receipt the service says changed clears the binding as unpinned: readd", async () => {
    const machine = pc({ service: BIND, receipt: { account: ACCOUNT, listing_id: LISTING_A } });
    machine.completes(changed());
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("readd");
    expect(machine.calls).toEqual([["clear", "unlisted", "unpinned"]]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("a receipt the service did not answer for decides nothing, and the binding stays", async () => {
    const machine = pc({ service: BIND, receipt: { account: ACCOUNT, listing_id: LISTING_A } });
    machine.completes({});
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("unreachable");
    expect(machine.calls).toEqual([]);
    expect(machine.state.service).toBe(BIND);
  });

  test("a receipt confirmed after the account changed pins nothing", async () => {
    const machine = pc({ service: BIND, receipt: { account: ACCOUNT, listing_id: LISTING_A } });
    machine.completes(() => { machine.state.account = OTHER_ACCOUNT; return COMPLETED; });
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.calls).toEqual([]);
  });

  test("a receipt for another account is not used: the service's own word is asked", async () => {
    const machine = pc({ service: BIND, receipt: { account: OTHER_ACCOUNT, listing_id: LISTING_B } });
    machine.mailboxSays(says(LISTING_A, true));
    machine.completes(COMPLETED);
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    expect(machine.paths()).toEqual(["/v1/pc/mailbox", "/v1/pc/complete"]);
    expect(machine.asked[1]!.completion).toEqual({ account: ACCOUNT, listing_id: LISTING_A });
    expect(machine.calls).toEqual([["pin", BIND, LISTING_A]]);
  });

  test("with no receipt, a listing the service says stands on an admission here is pinned, then confirmed as a pinned one", async () => {
    const machine = pc({ service: BIND });
    machine.mailboxSays(says(LISTING_A, true));
    machine.completes(COMPLETED);
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    expect(machine.asked).toEqual([
      { path: "/v1/pc/mailbox", body: { account: ACCOUNT, ack: null, with_listing_id: true, with_snapshot_version: true } },
      { path: "/v1/pc/complete", body: { account: ACCOUNT, listing_id: LISTING_A }, completion: { account: ACCOUNT, listing_id: LISTING_A } },
    ]);
    expect(machine.calls).toEqual([["pin", BIND, LISTING_A]]);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("a listing pinned from the service's word that then changed is refused, and the binding cleared as the account's", async () => {
    const machine = pc({ service: BIND });
    machine.mailboxSays(says(LISTING_A, true));
    machine.completes(changed());
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.calls).toEqual([["pin", BIND, LISTING_A], ["clear", "unlisted", "account"]]);
  });

  test("the service saying no admission, or no listing, clears the binding as unpinned: readd", async () => {
    for (const answer of [says(LISTING_A, false), says(null, false)]) {
      const machine = pc({ service: BIND });
      machine.mailboxSays(answer);
      expect(await machine.mailbox.confirmsListing(BIND)).toBe("readd");
      expect(machine.paths()).toEqual(["/v1/pc/mailbox"]);
      expect(machine.calls).toEqual([["clear", "unlisted", "unpinned"]]);
    }
  });

  test("a service that did not say (no field, no listing, a listing of none it says is admitted, no answer) decides nothing", async () => {
    for (const answer of [says(LISTING_A), says(undefined, true), says(null, true), new TypeError("fetch failed") as Answer]) {
      const machine = pc({ service: BIND });
      machine.mailboxSays(answer);
      expect(await machine.mailbox.confirmsListing(BIND)).toBe("unreachable");
      expect(machine.paths()).toEqual(["/v1/pc/mailbox"]);
      expect(machine.calls).toEqual([]);
      expect(machine.state.service).toBe(BIND);
    }
  });

  test("the service's word that came back after the account changed pins nothing", async () => {
    const machine = pc({ service: BIND });
    machine.mailboxSays(() => { machine.state.account = OTHER_ACCOUNT; return says(LISTING_A, true); });
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.calls).toEqual([]);
  });
});

describe("who is asked about at all", () => {
  test("no account, no relay identity, an unreadable one, another binding or a stopped mailbox is refused with no call", async () => {
    const cases: ((machine: ReturnType<typeof pc>) => string)[] = [
      (machine) => { machine.state.account = null; return BIND; },
      (machine) => { machine.state.server = null; return BIND; },
      (machine) => { machine.state.identityThrows = true; return BIND; },
      () => "bind_2",
      (machine) => { machine.mailbox.stop(); return BIND; },
    ];
    for (const setUp of cases) {
      for (const bound of [{ link: BIND, listing: LISTING_A }, { service: BIND, listing: LISTING_A }]) {
        const machine = pc(bound);
        machine.mailboxSays(says(LISTING_A));
        machine.completes(COMPLETED);
        const binding = setUp(machine);
        expect(await machine.mailbox.confirmsListing(binding)).toBe("refused");
        expect(machine.mailbox.listingFresh(binding)).toBe(false);
        expect(machine.asked).toEqual([]);
      }
    }
  });

  test("a mailbox stopped while its ask was out is refused", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(() => { machine.mailbox.stop(); return says(LISTING_A); });
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("a yes is for the listing, account and relay identity it was asked about, and ends with a stop", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    machine.state.listing = LISTING_B;
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    machine.state.listing = LISTING_A;
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    machine.state.account = OTHER_ACCOUNT;
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    machine.state.account = ACCOUNT;
    machine.state.server = OTHER_SERVER;
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    machine.state.server = SERVER;
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    machine.mailbox.stop();
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("refused");
    expect(machine.asked.length).toBe(1);
  });
});

describe("how long a yes stands: LISTING_CONFIRMED_MS from when it was asked for, on both clocks", () => {
  test("on the monotonic clock: a yes stands until LISTING_CONFIRMED_MS, and a check within it asks nothing", async () => {
    setSystemTime(new Date(START));
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    machine.clock.advance(LISTING_CONFIRMED_MS - 1);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    expect(machine.asked.length).toBe(1);
    machine.clock.advance(1);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    expect(machine.asked.length).toBe(2);
  });

  test("on the wall clock alone, and a wall clock set back extends nothing", async () => {
    setSystemTime(new Date(START));
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    setSystemTime(new Date(START + LISTING_CONFIRMED_MS - 1));
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    setSystemTime(new Date(START + LISTING_CONFIRMED_MS));
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    setSystemTime(new Date(START - 1));
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    setSystemTime(new Date(START));
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("counted from when the check was asked for, not from when its answer came", async () => {
    setSystemTime(new Date(START));
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(() => {
      machine.clock.advance(10_000);
      setSystemTime(new Date(START + 10_000));
      return says(LISTING_A);
    });
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    machine.clock.advance(LISTING_CONFIRMED_MS - 10_001);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    machine.clock.advance(1);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("on the wall clock, too, from when the check was asked for", async () => {
    setSystemTime(new Date(START));
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(() => { setSystemTime(new Date(START + 10_000)); return says(LISTING_A); });
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    setSystemTime(new Date(START + LISTING_CONFIRMED_MS - 1));
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    setSystemTime(new Date(START + LISTING_CONFIRMED_MS));
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("a yes that is stale by the time it came is unreachable", async () => {
    setSystemTime(new Date(START));
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(() => { machine.clock.advance(LISTING_CONFIRMED_MS); return says(LISTING_A); });
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("unreachable");
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });
});

describe("checks under way at once, in the order they were asked", () => {
  test("checks of one listing at once share one ask", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.hold();
    const first = machine.mailbox.confirmsListing(BIND);
    const second = machine.mailbox.confirmsListing(BIND);
    expect(machine.asked.length).toBe(1);
    machine.held[0]!.resolve(says(LISTING_A));
    expect(await first).toBe("confirmed");
    expect(await second).toBe("confirmed");
  });

  test("a check that ended is not shared: the next one asks again", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(undefined));
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("unreachable");
    machine.mailboxSays(says(LISTING_A));
    expect(await machine.mailbox.confirmsListing(BIND)).toBe("confirmed");
    expect(machine.asked.length).toBe(2);
  });

  test("a later check that brought no yes ends an earlier yes still on its way", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.hold();
    const ports = machine.ports();
    const earlier = ports.checkListing(BIND);
    const later = ports.checkListing(BIND);
    expect(machine.asked.length).toBe(2);
    machine.held[1]!.resolve(says(undefined));
    expect(await later).toBe("unreachable");
    machine.held[0]!.resolve(says(LISTING_A));
    expect(await earlier).toBe("confirmed");
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("a later check that brought no yes ends a yes already kept", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    expect(await machine.ports().checkListing(BIND)).toBe("confirmed");
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    machine.mailboxSays(says(undefined));
    expect(await machine.ports().checkListing(BIND)).toBe("unreachable");
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("an earlier check's failure that comes after a later yes leaves the yes standing", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.hold();
    const ports = machine.ports();
    const earlier = ports.checkListing(BIND);
    const later = ports.checkListing(BIND);
    machine.held[1]!.resolve(says(LISTING_A));
    expect(await later).toBe("confirmed");
    machine.held[0]!.resolve(says(undefined));
    expect(await earlier).toBe("unreachable");
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("a newer yes is kept: an older one that comes after it does not move its time back", async () => {
    setSystemTime(new Date(START));
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.hold();
    const ports = machine.ports();
    const older = ports.checkListing(BIND);
    machine.clock.advance(30_000);
    const newer = ports.checkListing(BIND);
    machine.held[1]!.resolve(says(LISTING_A));
    expect(await newer).toBe("confirmed");
    machine.held[0]!.resolve(says(LISTING_A));
    expect(await older).toBe("confirmed");
    machine.clock.advance(LISTING_CONFIRMED_MS - 30_000);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    machine.clock.advance(30_000);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });
});

describe("a snapshot read's yes (confirmListing), ordered against checks by the same count", () => {
  test("a read's own answer is kept from when the read was asked", async () => {
    setSystemTime(new Date(START));
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    const answer = (await machine.askNamed())!;
    expect(answer).toEqual({ binding: BIND, account: ACCOUNT, seq: 1, listing: LISTING_A });
    machine.ports().confirmListing(BIND, answer, machine.clock.now(), Date.now());
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    machine.clock.advance(LISTING_CONFIRMED_MS);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("a check asked after the read's answer that brought no yes keeps the read from confirming", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    const answer = (await machine.askNamed())!;
    machine.mailboxSays(says(undefined));
    expect(await machine.ports().checkListing(BIND)).toBe("unreachable");
    machine.ports().confirmListing(BIND, answer, machine.clock.now(), Date.now());
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });

  test("a yes asked after the read's answer is not replaced by the read's older one", async () => {
    setSystemTime(new Date(START));
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    const answer = (await machine.askNamed())!;
    machine.clock.advance(30_000);
    expect(await machine.ports().checkListing(BIND)).toBe("confirmed");
    machine.ports().confirmListing(BIND, answer, 0, START);
    machine.clock.advance(LISTING_CONFIRMED_MS - 30_000);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("a read's answer asked after a check failed is kept: checks and reads share one count", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.hold();
    const ports = machine.ports();
    const first = ports.checkListing(BIND);
    const second = ports.checkListing(BIND);
    const named = machine.askNamed();
    expect(machine.asked.length).toBe(3);
    machine.held[1]!.resolve(says(undefined));
    expect(await second).toBe("unreachable");
    machine.held[2]!.resolve(says(LISTING_A));
    const answer = (await named)!;
    expect(answer.seq).toBe(3);
    ports.confirmListing(BIND, answer, machine.clock.now(), Date.now());
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
    machine.held[0]!.resolve(says(undefined));
    expect(await first).toBe("unreachable");
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("a read's yes timed ahead of either clock stands for nothing", async () => {
    setSystemTime(new Date(START));
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    const ahead = (await machine.askNamed())!;
    machine.ports().confirmListing(BIND, ahead, machine.clock.now() + 1, Date.now());
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    const wallAhead = (await machine.askNamed())!;
    machine.ports().confirmListing(BIND, wallAhead, machine.clock.now(), Date.now() + 1);
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
    const now = (await machine.askNamed())!;
    machine.ports().confirmListing(BIND, now, machine.clock.now(), Date.now());
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("a read's answer for a binding this PC does not hold confirms nothing, and leaves the standing yes alone", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    expect(await machine.ports().checkListing(BIND)).toBe("confirmed");
    const answer = (await machine.askNamed())!;
    machine.ports().confirmListing("bind_2", { ...answer, binding: "bind_2" }, machine.clock.now(), Date.now());
    expect(machine.mailbox.listingFresh("bind_2")).toBe(false);
    expect(machine.mailbox.listingFresh(BIND)).toBe(true);
  });

  test("a read's answer for a mailbox that stopped confirms nothing", async () => {
    const machine = pc({ link: BIND, listing: LISTING_A });
    machine.mailboxSays(says(LISTING_A));
    const answer = (await machine.askNamed())!;
    machine.mailbox.stop();
    machine.ports().confirmListing(BIND, answer, machine.clock.now(), Date.now());
    expect(machine.mailbox.listingFresh(BIND)).toBe(false);
  });
});
