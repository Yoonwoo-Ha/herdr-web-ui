/**
 * What the mailbox's account snapshot read decides, at its seam: when the PC's account binding is cleared (not_listed,
 * a replaced listing) or kept (account_gone, a binding made since), which listing it pins and confirms on a commit,
 * when it lets more rows in (widen), and what it records. The service's pages and listing answers are stubbed; the
 * PC's binding state is a plain object.
 */
import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey } from "../../../packages/crypto/account-records.ts";
import type { AccountSnapshot, AccountSnapshotPage } from "../../../packages/protocol/account-snapshot.ts";
import type { RelayIdentity } from "../relay/identity.ts";
import { TestClock } from "../../../packages/protocol/time.test-helpers.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { AccountMailbox, AccountServiceRefusal, LISTING_CONFIRMED_MS, type ListingVerdict } from "./mailbox.ts";
import type { PageAnswer, SnapshotPorts } from "./snapshot-read.ts";

const ACCOUNT = "acct_1";
const SERVER = "0123456789abcdef0123456789abcdef";
const LISTING_A = "a".repeat(32);
const LISTING_B = "b".repeat(32);
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
const PHONE = await exportAccountKey(pair.publicKey);

const dirs: string[] = [];
afterEach(() => {
  mock.restore();
  setSystemTime();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function page(): PageAnswer {
  const answer: AccountSnapshotPage = {
    v: 1, snapshot: "c".repeat(32), account: ACCOUNT, server_id: SERVER, version: 7, methods_version: 1, page: 0, last: true,
    devices: [{ key: PHONE, no: 1, eligible: true, label: "Phone" }], removed: [], blocks: [], lifts: [], freezes: [],
  };
  return { page: answer };
}

/** The mailbox's own calls the read reaches: its mailbox page (the listing it names) and its listing check. */
interface Internals {
  page(...args: unknown[]): Promise<{ entries: never[]; waiting: never[]; listing: string | null | undefined; admitted: undefined; version: undefined }>;
  askListing(binding: string): Promise<ListingVerdict>;
}

/**
 * A PC in ACCOUNT, bound by `service` (a service binding) or `link` (a device's link), with the listing pinned as
 * `listing`. `named` is what its mailbox page names, `verdict` what a listing check answers.
 */
function pc(over: { service?: string | null; link?: string | null; listing?: string; awaitsFirst?: boolean; pendingBroken?: boolean } = {}) {
  const state = {
    account: ACCOUNT as string | null, service: over.service ?? null, link: over.link ?? null, listing: over.listing,
    moving: false, awaitsFirst: over.awaitsFirst ?? false, gen: 1,
  };
  const clears: [string, string][] = [];
  const pins: [string, string][] = [];
  const narrowed: AccountSnapshot[] = [];
  const committed: AccountSnapshot[] = [];
  let step2Offs = 0;
  let commitError: unknown;
  const clock = new TestClock();
  const devices = {
    opensAll: () => false,
    accountError: null,
    account: () => state.account,
    serviceBinding: () => state.service,
    linkBinding: () => state.link,
    serviceListing: () => state.listing,
    accountRowsMoving: () => state.moving,
    awaitsFirstListing: () => state.awaitsFirst,
    waitClock: () => clock,
    gen: () => state.gen,
    standingAccountBinding: () => { const bind = state.service ?? state.link; return bind === null ? null : { bind_id: bind }; },
    clearAccountBinding: (reason: string, by: string) => {
      clears.push([reason, by]);
      state.service = null;
      state.link = null;
      state.listing = undefined;
      return true;
    },
    pinServiceListing: (binding: string, listing: string) => { pins.push([binding, listing]); state.listing = listing; },
    dropListedRemoved: (snapshot: AccountSnapshot) => { narrowed.push(snapshot); },
  };
  const ports: SnapshotPorts = {
    scope: () => state.account === null ? null : { account: ACCOUNT, serverId: SERVER, binding: "scope", gen: state.gen },
    lastVersion: () => null,
    commit: (snapshot) => {
      if (commitError !== undefined) throw commitError;
      committed.push(snapshot);
    },
    step2Off: () => { step2Offs++; },
  };
  let pendingPath: string | undefined;
  if (over.pendingBroken) {
    const dir = mkdtempSync(join(tmpdir(), "mailbox-snapshot-"));
    dirs.push(dir);
    pendingPath = join(dir, "pending.json");
    writeFileSync(pendingPath, "{ not json");
  }
  const mailbox = new AccountMailbox({
    devices: devices as unknown as DeviceStore,
    identity: () => ({ server_id: SERVER }) as RelayIdentity,
    service: "https://account.test",
    ...(pendingPath === undefined ? {} : { pendingPath }),
    snapshot: { account: () => ACCOUNT, ports: () => ports },
  });
  const internals = mailbox as unknown as Internals;
  let named: string | null | undefined = over.listing;
  let verdict: ListingVerdict = "confirmed";
  let onNamed: () => void = () => {};
  const namedPages = spyOn(internals, "page").mockImplementation(async () => {
    onNamed();
    return { entries: [], waiting: [], listing: named, admitted: undefined, version: undefined };
  });
  const checks = spyOn(internals, "askListing").mockImplementation(async () => verdict);
  let onPage: () => Promise<void> | void = () => {};
  let refusal: unknown;
  const pages = spyOn(mailbox, "snapshotPage").mockImplementation(async () => {
    await onPage();
    if (refusal !== undefined) throw refusal;
    return page();
  });
  return {
    mailbox, state, clock, clears, pins, narrowed, committed, namedPages, checks, pages,
    step2Offs: () => step2Offs,
    names: (listing: string | null | undefined) => { named = listing; },
    answers: (answer: ListingVerdict) => { verdict = answer; },
    whileNaming: (run: () => void) => { onNamed = run; },
    duringPage: (run: () => Promise<void> | void) => { onPage = run; },
    refuses: (error: unknown) => { refusal = error; },
    commitThrows: (error: unknown) => { commitError = error; },
  };
}

const notListed = (gone = false) => new AccountServiceRefusal(403, "not_listed", "/v1/pc/snapshot", null, gone);
const step2Off = (path = "/v1/pc/snapshot") => new AccountServiceRefusal(404, "step2_off", path);

describe("a refusal of the snapshot and the PC's account binding", () => {
  test("not_listed clears a service binding for the account, and marks no account gone", async () => {
    const machine = pc({ service: "S" });
    machine.refuses(notListed());
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "page_failed" });
    expect(machine.clears).toEqual([["unlisted", "account"]]);
    expect(machine.mailbox.accountGone()).toBe(false);
    expect(machine.committed).toEqual([]);
    expect(machine.mailbox.error).toBeNull();
  });

  test("account_gone keeps the binding and marks the account gone until a read of it commits", async () => {
    const machine = pc({ service: "S" });
    machine.refuses(notListed(true));
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "page_failed" });
    expect(machine.clears).toEqual([]);
    expect(machine.mailbox.accountGone()).toBe(true);
    // gone is said of that account alone
    machine.state.account = "acct_other";
    expect(machine.mailbox.accountGone()).toBe(false);
    machine.state.account = ACCOUNT;
    // a read that does not commit leaves it
    machine.refuses(undefined);
    machine.answers("unreachable");
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "unconfirmed" });
    expect(machine.mailbox.accountGone()).toBe(true);
    machine.answers("confirmed");
    expect(await machine.mailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(machine.mailbox.accountGone()).toBe(false);
  });

  test("a service binding made since the read began is not cleared by its not_listed", async () => {
    const machine = pc({ service: "S" });
    machine.duringPage(() => { machine.state.service = "S2"; });
    machine.refuses(notListed());
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "page_failed" });
    expect(machine.pages).toHaveBeenCalledTimes(1);
    expect(machine.clears).toEqual([]);
    expect(machine.state.service).toBe("S2");
  });

  test("not_listed clears a link binding, unless the link still awaits its first listing", async () => {
    const listed = pc({ link: "L", listing: LISTING_A });
    listed.refuses(notListed());
    await listed.mailbox.readSnapshot();
    expect(listed.clears).toEqual([["unlisted", "account"]]);

    const waiting = pc({ link: "L", listing: LISTING_A, awaitsFirst: true });
    waiting.refuses(notListed());
    await waiting.mailbox.readSnapshot();
    expect(waiting.clears).toEqual([]);
  });

  test("another code or path of refusal clears nothing", async () => {
    const machine = pc({ service: "S" });
    machine.refuses(new AccountServiceRefusal(403, "not_listed", "/v1/pc/mailbox"));
    await machine.mailbox.readSnapshot();
    machine.refuses(new AccountServiceRefusal(404, "not_listed", "/v1/pc/snapshot"));
    await machine.mailbox.readSnapshot();
    machine.refuses(new AccountServiceRefusal(403, "forbidden", "/v1/pc/snapshot"));
    await machine.mailbox.readSnapshot();
    expect(machine.clears).toEqual([]);
    expect(machine.step2Offs()).toBe(0);
  });
});

describe("the listing a linked PC's own mailbox names", () => {
  test("a listing other than the pinned one clears the binding before any page is read", async () => {
    const machine = pc({ link: "L", listing: LISTING_A });
    machine.names(LISTING_B);
    expect(await machine.mailbox.readSnapshot()).toBeNull();
    expect(machine.clears).toEqual([["unlisted", "account"]]);
    expect(machine.pages).not.toHaveBeenCalled();
    expect(machine.pins).toEqual([]);
  });

  test("a commit pins the named listing and confirms it from when the read was asked, on both clocks", async () => {
    const start = Date.parse("2026-12-01T00:00:00.000Z");
    setSystemTime(new Date(start));
    const machine = pc({ link: "L" });
    machine.names(LISTING_A);
    machine.duringPage(() => {
      machine.clock.advance(10_000);
      setSystemTime(new Date(start + 50_000));
    });
    expect(await machine.mailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(machine.pins).toEqual([["L", LISTING_A]]);
    expect(machine.mailbox.listingFresh("L")).toBe(true);
    expect(await machine.mailbox.confirmsListing("L")).toBe("confirmed");
    expect(machine.checks).not.toHaveBeenCalled();
    // the wall clock alone, counted from the ask: a minute after it the yes has lapsed though the PC's own clock says 10 s
    setSystemTime(new Date(start + LISTING_CONFIRMED_MS));
    expect(machine.mailbox.listingFresh("L")).toBe(false);
    setSystemTime(new Date(start + LISTING_CONFIRMED_MS - 1));
    expect(machine.mailbox.listingFresh("L")).toBe(true);
    machine.clock.advance(LISTING_CONFIRMED_MS - 10_001);
    expect(machine.mailbox.listingFresh("L")).toBe(true);
    machine.clock.advance(1);
    expect(machine.mailbox.listingFresh("L")).toBe(false);
  });

  test("a check that brought no yes after the read's own answer keeps the read from confirming", async () => {
    const machine = pc({ link: "L", listing: LISTING_A });
    machine.names(LISTING_A);
    machine.answers("unreachable");
    machine.duringPage(async () => { expect(await machine.mailbox.confirmsListing("L")).toBe("unreachable"); });
    expect(await machine.mailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(machine.mailbox.listingFresh("L")).toBe(false);
  });

  test("a yes asked after the read's own answer is kept, not replaced by the read's older one", async () => {
    const machine = pc({ link: "L", listing: LISTING_A });
    machine.names(LISTING_A);
    machine.duringPage(async () => {
      machine.clock.advance(30_000);
      expect(await machine.mailbox.confirmsListing("L")).toBe("confirmed");
    });
    expect(await machine.mailbox.readSnapshot()).toMatchObject({ committed: true });
    machine.clock.advance(40_000);
    expect(machine.mailbox.listingFresh("L")).toBe(true);
  });

  test("no listing named lets no more rows in: the read narrows and pins nothing", async () => {
    for (const named of [undefined, null]) {
      const machine = pc({ link: "L" });
      machine.names(named);
      expect({ named, outcome: await machine.mailbox.readSnapshot() }).toEqual({ named, outcome: { committed: false, reason: "unconfirmed" } });
      expect(machine.narrowed).toHaveLength(1);
      expect(machine.committed).toEqual([]);
      expect(machine.pins).toEqual([]);
      expect(machine.clears).toEqual([]);
    }
  });

  test("an answer that came back for another link binding names nothing", async () => {
    const machine = pc({ link: "L" });
    machine.names(LISTING_A);
    machine.whileNaming(() => { machine.state.link = "L2"; });
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "unconfirmed" });
    expect(machine.pins).toEqual([]);
    expect(machine.clears).toEqual([]);
  });

  test("an answer asked for another account than the snapshot's names nothing", async () => {
    const machine = pc({ link: "L" });
    machine.state.account = "acct_other";
    machine.names(LISTING_A);
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "unconfirmed" });
    expect(machine.pins).toEqual([]);
  });
});

describe("whether a read lets more rows in (widen)", () => {
  test("a service binding commits on a fresh yes for its listing, and only then", async () => {
    const machine = pc({ service: "S" });
    expect(await machine.mailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(machine.checks).toHaveBeenCalledWith("S");
    expect(machine.committed).toHaveLength(1);
    expect(machine.narrowed).toEqual([]);

    machine.answers("unreachable");
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "unconfirmed" });
    expect(machine.committed).toHaveLength(1);
    expect(machine.narrowed).toHaveLength(1);
  });

  test("a yes that is stale by the time it came lets nothing more in", async () => {
    const machine = pc({ service: "S" });
    machine.checks.mockImplementation(async () => {
      machine.clock.advance(LISTING_CONFIRMED_MS);
      return "confirmed";
    });
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "unconfirmed" });
    expect(machine.committed).toEqual([]);
  });

  test("a PC bound by neither a service binding nor a link commits with no listing check", async () => {
    const machine = pc();
    expect(await machine.mailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(machine.checks).not.toHaveBeenCalled();
  });

  test("a waiting queue that cannot be read lets nothing more in", async () => {
    const machine = pc({ service: "S", pendingBroken: true });
    expect(machine.mailbox.holdsEveryAdd()).toBe(true);
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "unconfirmed" });
    expect(machine.committed).toEqual([]);
    expect(machine.narrowed).toHaveLength(1);
  });
});

describe("what a read records and short-circuits", () => {
  test("a throw past the page reader is recorded as the mailbox's error", async () => {
    const machine = pc({ service: "S" });
    machine.commitThrows(new Error("disk full"));
    expect(await machine.mailbox.readSnapshot()).toBeNull();
    expect(machine.mailbox.error).toBe("disk full");
    machine.commitThrows("plain");
    expect(await machine.mailbox.readSnapshot()).toBeNull();
    expect(machine.mailbox.error).toBe("plain");
  });

  test("account rows being moved read nothing", async () => {
    const machine = pc({ service: "S" });
    machine.state.moving = true;
    expect(await machine.mailbox.readSnapshot()).toBeNull();
    expect(machine.pages).not.toHaveBeenCalled();
    expect(machine.namedPages).not.toHaveBeenCalled();
    let worked = false;
    expect(await machine.mailbox.commitMove("S", () => { worked = true; return 1; })).toBeUndefined();
    expect(worked).toBe(false);
    expect(machine.pages).not.toHaveBeenCalled();
  });

  test("step2_off on the snapshot route tells the ports, and a move goes ahead on it", async () => {
    const machine = pc({ service: "S" });
    machine.refuses(step2Off());
    expect(await machine.mailbox.readSnapshot()).toEqual({ committed: false, reason: "page_failed" });
    expect(machine.step2Offs()).toBe(1);
    expect(await machine.mailbox.commitMove("S", () => "moved")).toBe("moved");
    expect(machine.step2Offs()).toBe(2);
    expect(machine.clears).toEqual([]);
  });

  test("step2_off on another route, or after a stop, tells nobody", async () => {
    const other = pc({ service: "S" });
    other.refuses(step2Off("/v1/pc/mailbox"));
    await other.mailbox.readSnapshot();
    expect(other.step2Offs()).toBe(0);

    const stopped = pc({ service: "S" });
    stopped.duringPage(() => { stopped.mailbox.stop(); });
    stopped.refuses(step2Off());
    await stopped.mailbox.readSnapshot();
    expect(stopped.step2Offs()).toBe(0);
  });

  test("a move's read goes ahead for an account that no longer exists, not for one that stopped listing the PC", async () => {
    const gone = pc({ service: "S" });
    gone.refuses(notListed(true));
    expect(await gone.mailbox.commitMove("S", () => "moved")).toBe("moved");

    const unlisted = pc({ service: "S" });
    unlisted.refuses(notListed());
    expect(await unlisted.mailbox.commitMove("S", () => "moved")).toBeUndefined();
    expect(unlisted.clears).toEqual([["unlisted", "account"]]);
  });

  test("a move whose read committed goes ahead; one left unconfirmed or failed does not", async () => {
    const committed = pc({ service: "S" });
    expect(await committed.mailbox.commitMove("S", () => "moved")).toBe("moved");

    const unconfirmed = pc({ service: "S" });
    unconfirmed.answers("unreachable");
    expect(await unconfirmed.mailbox.commitMove("S", () => "moved")).toBeUndefined();

    const failed = pc({ service: "S" });
    failed.commitThrows(new Error("disk full"));
    expect(await failed.mailbox.commitMove("S", () => "moved")).toBeUndefined();
  });

  test("a replaced listing ends a move's read as whole, after clearing the binding", async () => {
    const machine = pc({ link: "L", listing: LISTING_A });
    machine.names(LISTING_B);
    expect(await machine.mailbox.commitMove("L", () => "moved")).toBe("moved");
    expect(machine.clears).toEqual([["unlisted", "account"]]);
    expect(machine.pages).not.toHaveBeenCalled();
  });
});
