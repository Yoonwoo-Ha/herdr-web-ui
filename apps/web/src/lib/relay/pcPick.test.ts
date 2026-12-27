import { describe, expect, it } from "bun:test";
import type { MyPc } from "../../../../../next/bridge/lib/account/myPcs.ts";
import type { RelayDevice } from "../../../../../next/bridge/lib/relay/device.ts";
import { accountOpenablePcs, accountOtherRows, openablePcs, pcOpenability, type PcOpenReason } from "./pcPick.ts";

const ID = "a".repeat(32);
const KEY = "server-key";
const RELAY = "wss://relay.example";
const SEEN_AT = "2026-12-09T00:00:00Z";

/** An account PC this device may open by the account key: a trusted route. */
function accountPc(over: Partial<MyPc> = {}): MyPc {
  return {
    server_id: ID, name: "Desk", offline: false, outdated: false, last_seen_at: SEEN_AT, added_at: new Date(Date.now() - 864e5).toISOString(),
    listed: true, joined: true, paired: false, linked: false, join: { server_public_key: KEY, relay: RELAY }, accountOpen: true, ...over,
  };
}

/** `pc` with no `key` at all, as the myPcs read leaves a row it has none for. */
function without(pc: MyPc, key: "join" | "accountOpen" | "joined"): MyPc {
  const { [key]: _dropped, ...rest } = pc;
  return rest;
}

async function saved(over: Partial<RelayDevice> = {}): Promise<RelayDevice> {
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { server_id: ID, server_public_key: KEY, relay: RELAY, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone", ...over };
}

const open = { keyed: true };

describe("pcOpenability: the one rule for opening an account PC by the account key, with the reason it may not", () => {
  it("opens a trusted PC by the key and relay its row carries", () => {
    expect(pcOpenability(accountPc(), open)).toEqual({ open: true, target: { server_id: ID, server_public_key: KEY, relay: RELAY, name: "Desk", lastSeenAt: SEEN_AT } });
    expect(pcOpenability(accountPc({ offline: true }), open)).toEqual({ open: true, target: { server_id: ID, server_public_key: KEY, relay: RELAY, name: "Desk", off: true, lastSeenAt: SEEN_AT } });
  });

  // change 8: the account key first for the account's PCs, a pairing saved here or not
  it("opens a PC a finished pairing here also opens by the account key, by the route the account vouches for", () => {
    const paired = without(accountPc({ paired: true, accountRoute: { server_public_key: KEY, relay: RELAY } }), "join");
    expect(pcOpenability(paired, open)).toEqual({ open: true, target: { server_id: ID, server_public_key: KEY, relay: RELAY, name: "Desk", lastSeenAt: SEEN_AT } });
  });

  it("opens a PC whose pairing here never finished by the account key: that pairing no longer holds it back", async () => {
    const devices = [await saved({ device_id: null })];
    expect(accountOtherRows([accountPc()], { devices, ...open })).toEqual([{ server_id: ID, name: "Desk", relay: RELAY, server_public_key: KEY, open: true, off: false, lastSeenAt: SEEN_AT }]);
  });

  it.each<[string, () => Promise<{ pc: MyPc; devices: RelayDevice[]; fresh?: boolean; keyed?: boolean }>, PcOpenReason]>([
    ["a PC paired here whose account row has no key its id vouches for", async () => ({ pc: without(accountPc({ paired: true }), "join"), devices: [await saved()] }), "not_trusted"],
    ["this device has no account key registered", async () => ({ pc: accountPc(), devices: [], keyed: false }), "no_key"],
    ["the PC does not take the account's devices for this key", async () => ({ pc: without(accountPc(), "accountOpen"), devices: [] }), "not_trusted"],
    ["the row has no key its id vouches for", async () => ({ pc: without(accountPc(), "join"), devices: [] }), "not_trusted"],
  ])("refuses when %s", async (_case, make, reason) => {
    const { pc, keyed = true } = await make();
    expect(pcOpenability(pc, { keyed })).toEqual({ open: false, reason });
  });

  it.each([
    ["the old service sends a future new-PC window", async () => ({ pc: { ...accountPc(), new_until: new Date(Date.now() + 3_600_000).toISOString() }, here: { devices: [], ...open } })],
    ["the PC has not pulled its mailbox", async () => ({ pc: accountPc({ last_seen_at: null }), here: { devices: [], ...open } })],
    ["the only saved row came from an introduction", async () => ({ pc: accountPc(), here: { ...open, devices: [await saved({ introduced_at: Date.now() })] } })],
    ["the last read failed but kept the trusted route", async () => ({ pc: accountPc(), here: { devices: [], ...open, fresh: false } })],
  ] as const)("opens by the account key when %s", async (_case, make) => {
    const { pc, here } = await make();
    expect(pcOpenability(pc, here)).toEqual({ open: true, target: { server_id: ID, server_public_key: KEY, relay: RELAY, name: "Desk", lastSeenAt: pc.last_seen_at } });
  });

  it("carries the account's check-in on a joined PC's target, none on a PC that has not joined", () => {
    const target = (pc: MyPc) => { const opened = pcOpenability(pc, open); return opened.open ? opened.target : null; };
    expect([target(accountPc())?.lastSeenAt, target(accountPc({ last_seen_at: null }))?.lastSeenAt]).toEqual([SEEN_AT, null]);
    expect(target(without(accountPc({ last_seen_at: null }), "joined"))).not.toHaveProperty("lastSeenAt");
  });

  it("says no_key before not_trusted when both are missing", () => {
    const pc = without(accountPc(), "accountOpen");
    expect(pcOpenability(pc, { keyed: false })).toEqual({ open: false, reason: "no_key" });
    expect(pcOpenability(pc, open)).toEqual({ open: false, reason: "not_trusted" });
  });

  it("accountOpenablePcs lists exactly the PCs the registered key can open", () => {
    const other = accountPc({ server_id: "b".repeat(32), last_seen_at: null });
    const notTrusted = without(accountPc({ server_id: "c".repeat(32) }), "accountOpen");
    expect(accountOpenablePcs([accountPc(), other, notTrusted]).map((pc) => pc.server_id)).toEqual([ID, other.server_id]);
  });

  it("a finished saved route opens regardless of its old introduction marker", async () => {
    const finished = await saved({ introduced_at: 1 });
    expect(openablePcs([finished, await saved({ device_id: null })])).toEqual([finished]);
  });
});

describe("accountOtherRows: the account's PCs the sidebar lists beside this device's own pairings", () => {
  it("lists a PC whose pairing here never finished as one the account key opens", async () => {
    expect(accountOtherRows([accountPc()], { devices: [await saved({ device_id: null })], keyed: true }))
      .toEqual([{ server_id: ID, name: "Desk", relay: RELAY, server_public_key: KEY, open: true, off: false, lastSeenAt: SEEN_AT }]);
  });

  it("leaves out a PC a finished pairing here lists already, and one that never joined the account", async () => {
    expect(accountOtherRows([accountPc()], { devices: [await saved()], keyed: true })).toEqual([]);
    expect(accountOtherRows([without(accountPc(), "joined")], { devices: [], keyed: true })).toEqual([]);
    expect(accountOtherRows([accountPc()], { devices: [await saved({ introduced_at: Date.now() })], keyed: true })).toEqual([]);
  });

  it("still offers to open an offline account PC", () => {
    expect(accountOtherRows([accountPc({ offline: true })], { devices: [], keyed: true }))
      .toEqual([{ server_id: ID, name: "Desk", relay: RELAY, server_public_key: KEY, open: true, off: true, lastSeenAt: SEEN_AT }]);
  });

  it("opens one pcOpenability opens, with no reason", () => {
    expect(accountOtherRows([accountPc()], { devices: [], keyed: true }))
      .toEqual([{ server_id: ID, name: "Desk", relay: RELAY, server_public_key: KEY, open: true, off: false, lastSeenAt: SEEN_AT }]);
  });
});
