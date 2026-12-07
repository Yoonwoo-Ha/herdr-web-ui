import { describe, expect, it } from "bun:test";
import type { MyPc } from "../account/myPcs.ts";
import type { RelayDevice } from "./device.ts";
import { accountOpenablePcs, accountOtherRows, pcOpenability, type PcOpenReason } from "./pcPick.ts";

const ID = "a".repeat(32);
const KEY = "server-key";
const RELAY = "wss://relay.example";

/** An account PC this device may open by the account key: trusted, confirmed, past its new window, nothing saved here. */
function accountPc(over: Partial<MyPc> = {}): MyPc {
  return {
    server_id: ID, name: "Desk", offline: false, outdated: false, last_seen_at: new Date().toISOString(), added_at: new Date(Date.now() - 864e5).toISOString(),
    new_until: null, listed: true, joined: true, paired: false, linked: false, join: { server_public_key: KEY, relay: RELAY }, accountOpen: true, ...over,
  };
}

async function saved(over: Partial<RelayDevice> = {}): Promise<RelayDevice> {
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { server_id: ID, server_public_key: KEY, relay: RELAY, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone", ...over };
}

const open = { fresh: true, keyed: true };

describe("pcOpenability: the one rule for opening an account PC by the account key, with the reason it may not", () => {
  it("opens a trusted, confirmed PC past its new window that nothing here saved, by the key and relay its row carries", () => {
    expect(pcOpenability(accountPc(), { devices: [], ...open })).toEqual({ open: true, target: { server_id: ID, server_public_key: KEY, relay: RELAY, name: "Desk" } });
    expect(pcOpenability(accountPc({ offline: true }), { devices: [], ...open })).toEqual({ open: true, target: { server_id: ID, server_public_key: KEY, relay: RELAY, name: "Desk", off: true } });
  });

  it.each<[string, () => Promise<{ pc: MyPc; devices: RelayDevice[]; fresh?: boolean; keyed?: boolean }>, PcOpenReason]>([
    ["a finished pairing here opens it its own way", async () => ({ pc: accountPc(), devices: [await saved()] }), "paired_here"],
    ["a pairing here that never finished (no device id)", async () => ({ pc: accountPc(), devices: [await saved({ device_id: null })] }), "unfinished_pairing"],
    ["a row only an account introduction saved", async () => ({ pc: accountPc(), devices: [await saved({ introduced_at: Date.now() })] }), "introduced_only"],
    ["this device has no account key registered", async () => ({ pc: accountPc(), devices: [], keyed: false }), "no_key"],
    ["the account's last read failed (its rows are the ones kept from before)", async () => ({ pc: accountPc(), devices: [], fresh: false }), "stale_read"],
    ["the PC does not take the account's devices for this key", async () => ({ pc: accountPc({ accountOpen: undefined }), devices: [] }), "not_trusted"],
    ["the row has no key its id vouches for", async () => ({ pc: accountPc({ join: undefined }), devices: [] }), "not_trusted"],
    ["the PC never pulled this account's mailbox (listing unconfirmed)", async () => ({ pc: accountPc({ last_seen_at: null }), devices: [] }), "unconfirmed"],
    ["the PC is inside its 24 hours in the account", async () => ({ pc: accountPc({ new_until: new Date(Date.now() + 3_600_000).toISOString() }), devices: [] }), "new_pc"],
    ["its new window does not read as a time", async () => ({ pc: accountPc({ new_until: null, new_until_unreadable: true }), devices: [] }), "new_pc"],
  ])("refuses when %s", async (_case, make, reason) => {
    const { pc, devices, fresh = true, keyed = true } = await make();
    expect(pcOpenability(pc, { devices, fresh, keyed })).toEqual({ open: false, reason });
  });

  it("says the first reason in a fixed order: what is saved here, then this device's key, then the read, then the PC's own state", async () => {
    const all = accountPc({ accountOpen: undefined, last_seen_at: null, new_until: new Date(Date.now() + 3_600_000).toISOString() });
    expect(pcOpenability(all, { devices: [await saved({ device_id: null })], fresh: false, keyed: false })).toEqual({ open: false, reason: "unfinished_pairing" });
    expect(pcOpenability(all, { devices: [], fresh: false, keyed: false })).toEqual({ open: false, reason: "no_key" });
    expect(pcOpenability(all, { devices: [], fresh: false, keyed: true })).toEqual({ open: false, reason: "stale_read" });
    expect(pcOpenability(all, { devices: [], fresh: true, keyed: true })).toEqual({ open: false, reason: "not_trusted" });
  });

  it("accountOpenablePcs lists exactly the PCs pcOpenability opens", async () => {
    const other = accountPc({ server_id: "b".repeat(32), name: "Other", last_seen_at: null });
    expect(accountOpenablePcs([accountPc(), other], { account: "acct", devices: [], fresh: true }).map((pc) => pc.server_id)).toEqual([ID]);
    expect(accountOpenablePcs([accountPc(), other], { account: "acct", devices: [], fresh: false })).toEqual([]);
  });
});

describe("accountOtherRows: the account's PCs the sidebar lists beside this device's own pairings", () => {
  it("lists a PC whose pairing here never finished, with its reason, instead of a row that silently never opens", async () => {
    expect(accountOtherRows([accountPc()], { devices: [await saved({ device_id: null })], fresh: true, keyed: true }))
      .toEqual([{ server_id: ID, name: "Desk", relay: RELAY, server_public_key: KEY, open: false, off: false, reason: "unfinished_pairing" }]);
  });

  it("leaves out a PC a finished pairing here lists already, and one that never joined the account", async () => {
    expect(accountOtherRows([accountPc()], { devices: [await saved()], fresh: true, keyed: true })).toEqual([]);
    expect(accountOtherRows([accountPc({ joined: undefined })], { devices: [], fresh: true, keyed: true })).toEqual([]);
    expect(accountOtherRows([accountPc()], { devices: [await saved({ introduced_at: Date.now() })], fresh: true, keyed: true })).toEqual([]);
  });

  it("opens none by the account key from rows a failed read kept, and says why", () => {
    expect(accountOtherRows([accountPc({ offline: true })], { devices: [], fresh: false, keyed: true }))
      .toEqual([{ server_id: ID, name: "Desk", relay: RELAY, server_public_key: KEY, open: false, off: true, reason: "stale_read" }]);
  });

  it("opens one pcOpenability opens, with no reason", () => {
    expect(accountOtherRows([accountPc()], { devices: [], fresh: true, keyed: true }))
      .toEqual([{ server_id: ID, name: "Desk", relay: RELAY, server_public_key: KEY, open: true, off: false }]);
  });
});
