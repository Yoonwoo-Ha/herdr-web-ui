/**
 * Pins of how a row that waits to link becomes a device, and how a key is replaced, on a real store over a temp dir:
 * a row paired with a code made for a PC in no account, its link (who is admitted, with which role, account, key and
 * number, what is written in which order and what is told), why a link is turned away, a link window that runs out, a
 * key approved on this PC's screen replaced only by a confirm there, the pairings a new link renews, a code's
 * redemption reserved and released, and that a write that fails leaves the row waiting or the PC closed.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PcAccountState } from "../../account/pc-binding.ts";
import type { MuxClock } from "../../../../packages/mux/relay-mux-engine.ts";
import { TestClock } from "../../relay/test-helpers.ts";
import type { StoredDevice } from "./device-registry.ts";
import { CODE_TTL_MS, DeviceStore, PAIRING_LINK_MS, PairingRateLimitedError, PENDING_PER_CODE, ReplacementNeedsAppError } from "./devices.ts";
import { useDeviceFiles, publicKey as key, hash, registryFile, rowOnDisk } from "./device-store.fixture.ts";

const ACCOUNT = "acct_1";
const REPLACEMENT_TTL_MS = 5 * 60_000;

const { folder, recordWrites, quiet } = useDeviceFiles("ovis-device-linking-");

const pcFile = (dir: string) => JSON.parse(readFileSync(join(dir, "account-pc.json"), "utf8")) as { binding: { account: string; pending?: true } | null; next_admit: number };

/**
 * A store with the release flag on, in no account, on a clock the test moves, and what it tells and writes in one
 * order: every write by file, every code that ends, every pairing told (with what devices.json holds as it is told),
 * and, for the ids it is told to `follow`, every relink and every closed session.
 */
function world(dir = folder()) {
  const pc = PcAccountState.open(dir);
  const store = new DeviceStore(dir, null, null, { pc });
  const clock = new TestClock();
  store.useClock(clock);
  const log: string[] = [];
  const fail = new Set<string>();
  const failNth = new Map<string, number>();
  const names = new Map<string, string>();
  const name = (id: string) => names.get(id) ?? id;
  store.onPaired(event => log.push(`paired ${name(event.device_id)} disk ${registryFile(dir).devices.map(row => name(row.id)).join(",")}`));
  store.onPairingEnded(() => log.push("code ended"));
  recordWrites({ log, fail, failNth });
  const follow = (id: string, as: string) => {
    names.set(id, as);
    store.onLinked(id, session => log.push(`relinked ${as} ${JSON.stringify(session)}`));
    store.onRevoke(id, waiting => log.push(`closed ${as}${waiting ? " (waiting)" : ""}`));
  };
  return { dir, pc, store, clock, log, fail, failNth, follow };
}
type World = ReturnType<typeof world>;

/** A row that waits to link under the relay tab's code, made at the PC: its id, and the key its PAIR named. */
async function waiting(w: World, label: string, k?: string, code?: string): Promise<{ id: string; key: string; code: string }> {
  const made = code ?? w.store.pairingForNoAccount(null, Date.now()).code;
  const named = k ?? await key();
  const paired = w.store.pairRelay(made, label, named, Date.now());
  if (paired === null) throw new Error("not paired");
  w.follow(paired.device.id, label);
  return { id: paired.device.id, key: named, code: made };
}

/** A row on disk paired by a plain code made at the PC, with its key confirmed on this PC's screen: origin `pc`. */
async function screenApproved(w: World, label: string): Promise<{ id: string; key: string }> {
  const k = await key();
  const code = w.store.startPairing(Date.now()).code;
  const redeemed = w.store.redeemCode(code, "code", k);
  if (!redeemed.ok) throw new Error("not redeemed");
  const row = w.store.admitConfirmed({ codeId: redeemed.codeId, key: k, label, source: "screen" });
  if (row === null) throw new Error("not admitted");
  w.follow(row.id, label);
  return { id: row.id, key: k };
}

/** A row on disk paired by a plain code through the relay: a drive row of `k`, in no account. */
async function relayRow(w: World, label: string, k?: string): Promise<{ id: string; key: string }> {
  const named = k ?? await key();
  const code = w.store.startPairing(Date.now()).code;
  const paired = w.store.pairRelay(code, label, named, Date.now());
  if (paired === null) throw new Error("not paired");
  w.follow(paired.device.id, label);
  return { id: paired.device.id, key: named };
}

describe("a row that waits to link, linked (promote)", () => {
  it("becomes a drive member of the link's account in one write, binding first, then the code ends, the device is told and its relinks hear the session", async () => {
    const w = world();
    const a = await waiting(w, "A");
    const b = await waiting(w, "B", undefined, a.code);
    const next = w.pc.nextAdmission();
    w.log.splice(0);
    const linked = w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true);
    expect(linked).toMatchObject({ id: a.id, label: "A", role: "drive", via_relay: true, current: false });
    expect(w.log).toEqual([
      "write account-pc.json", "write account-pc.json", "write devices.json",
      "code ended", "closed B (waiting)", "paired A disk A", "write account-pc.json", "relinked A \"s1\"",
    ]);
    const row = rowOnDisk(w.dir, a.id)!;
    expect(row).toMatchObject({ role: "drive", relay_public_key: a.key, account: ACCOUNT, link_moved_key: false, joined_by: "service", origin: { from: "remote", how: "link", by: null, admit_no: next } });
    expect(row.linked_at).toBe(row.created_at);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(pcFile(w.dir).binding).toMatchObject({ account: ACCOUNT });
    expect(pcFile(w.dir).binding?.pending).toBeUndefined();
    expect([w.store.account(), w.store.provisionalStands(a.id), w.store.provisionalStands(b.id), w.store.sessionRow(b.id), w.store.pairingId()]).toEqual([ACCOUNT, false, false, null, null]);
  });

  it("joins on the code's word when the account service did not vouch, and is no member when the link was refused", async () => {
    const w = world();
    const a = await waiting(w, "A");
    expect(w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "", false)?.role).toBe("drive");
    expect(rowOnDisk(w.dir, a.id)).toMatchObject({ joined_by: "code", account: ACCOUNT });
  });

  it("writes nothing for a link that starts from a key other than the one its PAIR named", async () => {
    const w = world();
    const a = await waiting(w, "A");
    const other = await key();
    w.log.splice(0);
    expect(w.store.linkAccountKey(a.id, other, other, ACCOUNT, "s1", true)).toBeNull();
    expect(w.log).toEqual([]);
    expect([w.store.provisionalStands(a.id), w.store.account()]).toEqual([true, null]);
  });

  it("writes nothing once the PC is in an account, though the row still waits", async () => {
    const w = world();
    const a = await waiting(w, "A");
    w.store.bindByService("acct_other");
    w.log.splice(0);
    expect(w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true)).toBeNull();
    expect(w.log).toEqual([]);
    expect([w.store.provisionalStands(a.id), w.store.account()]).toEqual([true, "acct_other"]);
  });

  it("writes nothing for a link to a key an account removed, and asks no replacement", async () => {
    const dir = folder();
    const removed = await key();
    writeFileSync(join(dir, "account-tombstones.json"), JSON.stringify({ v: 1, tombstones: [{ key: removed, account: ACCOUNT, record_id: "a".repeat(32), removed_at: new Date(Date.now() - 60_000).toISOString() }] }), { mode: 0o600 });
    const w = world(dir);
    expect(w.store.removedByAccount(removed)).toBe(true);
    const a = await waiting(w, "A");
    const b = await waiting(w, "B", removed, a.code);
    w.log.splice(0);
    expect(w.store.linkAccountKey(a.id, a.key, removed, ACCOUNT, "s1", true, true)).toBeNull();
    // a vouched link from the code made at the PC passes the admission guard as a pairing here: only this check refuses it
    expect(w.store.linkAccountKey(b.id, removed, removed, ACCOUNT, "s1", true)).toBeNull();
    expect(w.log).toEqual([]);
    expect([w.store.pendingReplacement(a.id), w.store.provisionalStands(b.id), w.store.removedByAccount(removed)]).toEqual([null, true, true]);
  });

  it("takes no other row once a key is confirmed under the code", async () => {
    const w = world();
    const a = await waiting(w, "A");
    const c = await key();
    const redeemed = w.store.redeemCode(a.code, "qr", c);
    if (!redeemed.ok) throw new Error("not redeemed");
    const confirmed = w.store.admitConfirmed({ codeId: redeemed.codeId, key: c, label: "C", source: "screen" })!;
    w.follow(confirmed.id, "C");
    w.log.splice(0);
    expect(w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true)).toBeNull();
    expect(w.log).toEqual([]);
    // the confirmed row links with its screen origin
    const next = w.pc.nextAdmission();
    expect(w.store.linkAccountKey(confirmed.id, c, c, ACCOUNT, "s2", false)?.role).toBe("drive");
    expect(rowOnDisk(w.dir, confirmed.id)).toMatchObject({ origin: { from: "pc", how: "qr", by: null, admit_no: next }, joined_by: "code" });
  });

  it("lets a key revoked here back in only on a vouched link from the code made at the PC, then clears its tombstone", async () => {
    const w = world();
    const old = await relayRow(w, "Old");
    expect(w.store.revoke(old.id)).toBe(true);
    expect(w.store.isTombstoned(old.key)).toBe(true);
    const a = await waiting(w, "A", old.key);
    w.log.splice(0);
    expect(w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", false)).toBeNull();
    expect(w.log).toEqual([]);
    expect(w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true)?.role).toBe("drive");
    expect(w.log.at(-2)).toBe("relinked A \"s1\"");
    expect(w.log.at(-1)).toBe("write account-tombstones.json");
    expect(w.store.isTombstoned(a.key)).toBe(false);
  });

  it("is made after the removal of its key, even when that removal's time is ahead of the wall clock", async () => {
    const dir = folder();
    const k = await key();
    const ahead = new Date(Date.now() + 86_400_000).toISOString();
    writeFileSync(join(dir, "account-tombstones.json"), JSON.stringify({ v: 1, tombstones: [{ key: k, account: "", record_id: "local", removed_at: ahead }] }), { mode: 0o600 });
    const w = world(dir);
    expect(w.store.isTombstoned(k)).toBe(true);
    const a = await waiting(w, "A", k);
    expect(w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true)?.role).toBe("drive");
    expect(rowOnDisk(dir, a.id)!.created_at).toBe(new Date(Date.parse(ahead) + 1).toISOString());
    expect(rowOnDisk(dir, a.id)!.linked_at).not.toBe(rowOnDisk(dir, a.id)!.created_at);
  });

  it("renews the pairings of its own key: they leave devices.json in the same write, hear an empty relink and close, before its own relink", async () => {
    const w = world();
    const old = await relayRow(w, "Old");
    const a = await waiting(w, "A", old.key);
    expect(w.store.pairingsRenewedBy(old.key)?.map(row => row.id)).toEqual([old.id]);
    w.log.splice(0);
    expect(w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true)?.role).toBe("drive");
    expect(w.log.slice(-3)).toEqual(["relinked Old \"\"", "closed Old", "relinked A \"s1\""]);
    expect(registryFile(w.dir).devices.map(row => row.id)).toEqual([a.id]);
  });

  it("writes nothing when a pairing of its key may not be renewed", async () => {
    const w = world();
    const old = await screenApproved(w, "Old");
    // a key waiting to replace the row's own makes it no pairing a new link may stand in for
    const moved = await key();
    w.store.linkAccountKey(old.id, old.key, moved, ACCOUNT, "", false, true);
    expect(w.store.pairingsRenewedBy(old.key)).toBeNull();
    const a = await waiting(w, "A", old.key);
    w.log.splice(0);
    expect(w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true)).toBeNull();
    expect(w.log).toEqual([]);
    expect(w.store.provisionalStands(a.id)).toBe(true);
  });

  it("leaves the row waiting and takes the binding back when its write fails; the number it took stays taken", async () => {
    const w = world();
    const a = await waiting(w, "A");
    const next = w.pc.nextAdmission();
    w.log.splice(0);
    w.fail.add("devices.json");
    expect(() => w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true)).toThrow("planted write failure, devices.json");
    expect(w.log).toEqual(["write account-pc.json", "write account-pc.json", "fail devices.json", "write account-pc.json"]);
    expect([w.store.provisionalStands(a.id), w.store.account(), pcFile(w.dir).binding]).toEqual([true, null, null]);
    w.fail.clear();
    expect(w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true)?.role).toBe("drive");
    expect(rowOnDisk(w.dir, a.id)!.origin?.admit_no).toBe(next + 1);
  });

  it("fails closed when the binding of a row on disk cannot be made to stand, and the link is no success", async () => {
    const w = world();
    const a = await waiting(w, "A");
    w.log.splice(0);
    w.failNth.set("account-pc.json", 3);
    quiet("error");
    expect(() => w.store.linkAccountKey(a.id, a.key, a.key, ACCOUNT, "s1", true)).toThrow("planted write failure, account-pc.json");
    expect(w.log).toEqual(["write account-pc.json", "write account-pc.json", "write devices.json", "code ended", "paired A disk A", "fail account-pc.json"]);
    expect(rowOnDisk(w.dir, a.id)?.account).toBe(ACCOUNT);
    expect(w.store.failsClosed).toBe(true);
    expect(w.log).not.toContain("relinked A \"s1\"");
  });
});

describe("a link that moves the key of a row that waits", () => {
  it("needs an app that shows the replacement: without one it throws and nothing changes", async () => {
    const w = world();
    const a = await waiting(w, "A");
    w.log.splice(0);
    expect(() => w.store.linkAccountKey(a.id, a.key, "x", ACCOUNT, "s1", true)).toThrow(ReplacementNeedsAppError);
    expect(w.log).toEqual([]);
    expect([w.store.pendingReplacement(a.id), w.store.provisionalStands(a.id)]).toEqual([null, true]);
  });

  it("waits for a confirm on this PC's screen, its link timer replaced; the confirm makes it a member with a screen origin", async () => {
    const w = world();
    const a = await waiting(w, "A");
    const moved = await key();
    w.log.splice(0);
    const shown = w.store.linkAccountKey(a.id, a.key, moved, ACCOUNT, "s1", true, true);
    expect(shown).toMatchObject({ id: a.id, label: "A", role: "watch", current: false, via_relay: true, last_seen_at: null });
    expect(w.log).toEqual([]);
    const asked = w.store.pendingReplacement(a.id)!;
    expect(asked).toMatchObject({ key: moved, account: ACCOUNT });
    expect(asked.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // the link timer is the replacement's now: moving past the link window fires nothing
    w.clock.advance(PAIRING_LINK_MS - 1);
    expect(w.log).toEqual([]);
    expect(w.store.replaceConfirmed({ row: a.id, key: await key(), source: "screen" })).toBeNull();
    expect(w.store.pendingReplacement(a.id)?.key).toBe(moved);
    const next = w.pc.nextAdmission();
    expect(w.store.replaceConfirmed({ row: a.id, key: moved, source: "screen" })).toEqual({ id: a.id, label: "A", role: "drive" });
    expect(w.store.pendingReplacement(a.id)).toBeNull();
    expect(rowOnDisk(w.dir, a.id)).toMatchObject({ relay_public_key: moved, account: ACCOUNT, link_moved_key: true, joined_by: "service", origin: { from: "pc", how: "link", by: null, admit_no: next } });
    expect(w.log.at(-1)).toBe("relinked A \"s1\"");
  });

  it("goes past its link window at the first look, its replacement confirm then admits nothing", async () => {
    const w = world();
    const a = await waiting(w, "A");
    const moved = await key();
    w.store.linkAccountKey(a.id, a.key, moved, ACCOUNT, "s1", true, true);
    w.log.splice(0);
    w.clock.advance(PAIRING_LINK_MS);
    expect(w.log).toEqual([]);
    expect(w.store.replaceConfirmed({ row: a.id, key: moved, source: "screen" })).toBeNull();
    expect(w.log).toEqual(["closed A (waiting)"]);
  });

  it("drops the replacement after five minutes, not before", async () => {
    const w = world();
    const a = await waiting(w, "A");
    const moved = await key();
    const at = Date.now();
    w.store.linkAccountKey(a.id, a.key, moved, ACCOUNT, "s1", true, true);
    const asked = w.store.pendingReplacement(a.id)!;
    expect(asked.at).toBeGreaterThanOrEqual(at);
    expect(w.store.pendingReplacement(a.id, asked.at + REPLACEMENT_TTL_MS)?.key).toBe(moved);
    expect(w.store.pendingReplacement(a.id, asked.at + REPLACEMENT_TTL_MS + 1)).toBeNull();
    expect(w.store.pendingReplacement(a.id, asked.at)).toBeNull();
  });
});

describe("a link from a row on disk (linkAccountKey)", () => {
  it("keeps the key and joins the account in one write of the row, on the device's own word, then relinks", async () => {
    const w = world();
    const r = await relayRow(w, "R");
    w.log.splice(0);
    const linked = w.store.linkAccountKey(r.id, r.key, r.key, ACCOUNT, "s1", false);
    expect(linked).toMatchObject({ id: r.id, role: "drive" });
    expect(w.log).toEqual(["write account-pc.json", "write devices.json", "write account-pc.json", "relinked R \"s1\""]);
    const row = rowOnDisk(w.dir, r.id)!;
    expect(row).toMatchObject({ relay_public_key: r.key, account: ACCOUNT, link_moved_key: false, joined_by: "word" });
    expect(row.origin?.how).toBe("code");
  });

  it("marks a vouched link as the service's word", async () => {
    const w = world();
    const r = await relayRow(w, "R");
    w.store.linkAccountKey(r.id, r.key, r.key, ACCOUNT, "s1", true);
    expect(rowOnDisk(w.dir, r.id)?.joined_by).toBe("service");
  });

  it("moves the key of a row nobody approved on the screen: a new number, no age of the old key", async () => {
    const w = world();
    const r = await relayRow(w, "R");
    const moved = await key();
    const before = rowOnDisk(w.dir, r.id)!.origin!.admit_no;
    w.log.splice(0);
    expect(w.store.linkAccountKey(r.id, r.key, moved, ACCOUNT, "s1", false)?.id).toBe(r.id);
    const row = rowOnDisk(w.dir, r.id)!;
    expect(row).toMatchObject({ relay_public_key: moved, account: ACCOUNT, link_moved_key: true, origin: { how: "link" } });
    expect(row.origin!.admit_no).toBeGreaterThan(before);
    expect(w.log.at(-1)).toBe("relinked R \"s1\"");
  });

  it("tells no link, relinks nothing and ends the row's sessions when the moved key's enrollment refuses it after its write", async () => {
    const w = world();
    const r = await relayRow(w, "R");
    const moved = await key();
    // the account rows turn unreadable as the link writes the row: enroll lets it in no further and answers false
    let linking = false;
    w.store.attachAccountRows({ blocked: () => linking && w.log.includes("write devices.json") ? "account rows unreadable" : null, missing: () => false, rows: () => [], row: () => null, rowsByKey: () => [] } as never);
    w.log.splice(0);
    linking = true;
    expect(w.store.linkAccountKey(r.id, r.key, moved, ACCOUNT, "s1", false)).toBeNull();
    expect(rowOnDisk(w.dir, r.id)?.relay_public_key).toBe(moved);
    expect(w.log.filter(line => line.startsWith("relinked"))).toEqual([]);
    expect(w.log).toContain("closed R");
  });

  it("ends the row's sessions when the moved key's enrollment refuses it and the binding's last write then fails", async () => {
    const w = world();
    const r = await relayRow(w, "R");
    const moved = await key();
    let linking = false;
    // once the row is written the account rows turn unreadable (enroll answers false), and the binding's commit after it fails
    const blocked = () => {
      if (!linking || !w.log.includes("write devices.json")) return null;
      w.fail.add("account-pc.json");
      return "account rows unreadable";
    };
    w.store.attachAccountRows({ blocked, missing: () => false, rows: () => [], row: () => null, rowsByKey: () => [] } as never);
    w.log.splice(0);
    linking = true;
    expect(() => w.store.linkAccountKey(r.id, r.key, moved, ACCOUNT, "s1", false)).toThrow("planted write failure");
    expect(w.log.slice(w.log.indexOf("write devices.json"))).toEqual(expect.arrayContaining(["write devices.json", "fail account-pc.json"]));
    expect(w.log).toContain("closed R");
    expect(w.log.filter(line => line.startsWith("relinked"))).toEqual([]);
  });

  it("ends the row's sessions when the confirmed replacement's enrollment refuses it and the binding's last write then fails", async () => {
    const w = world();
    const s = await screenApproved(w, "S");
    const moved = await key();
    w.store.linkAccountKey(s.id, s.key, moved, ACCOUNT, "s1", true, true);
    let confirming = false;
    const blocked = () => {
      if (!confirming || !w.log.includes("write devices.json")) return null;
      w.fail.add("account-pc.json");
      return "account rows unreadable";
    };
    w.store.attachAccountRows({ blocked, missing: () => false, rows: () => [], row: () => null, rowsByKey: () => [] } as never);
    w.log.splice(0);
    confirming = true;
    expect(() => w.store.replaceConfirmed({ row: s.id, key: moved, source: "screen" })).toThrow("planted write failure");
    expect(w.log.slice(w.log.indexOf("write devices.json"))).toEqual(expect.arrayContaining(["write devices.json", "fail account-pc.json"]));
    expect(w.log).toContain("closed S");
    expect(w.log.filter(line => line.startsWith("relinked"))).toEqual([]);
  });

  it("refuses a moved key the admission guard keeps out, writing nothing", async () => {
    const w = world();
    const r = await relayRow(w, "R");
    const gone = await relayRow(w, "Gone");
    w.store.revoke(gone.id);
    w.log.splice(0);
    expect(w.store.linkAccountKey(r.id, r.key, gone.key, ACCOUNT, "s1", false)).toBeNull();
    expect(w.log).toEqual([]);
  });

  it("asks a replacement of a key approved on this PC's screen, and only from an app; the confirm moves it with a screen origin", async () => {
    const w = world();
    const s = await screenApproved(w, "S");
    const moved = await key();
    w.log.splice(0);
    expect(() => w.store.linkAccountKey(s.id, s.key, moved, ACCOUNT, "s1", true)).toThrow(ReplacementNeedsAppError);
    expect(w.store.linkAccountKey(s.id, s.key, moved, ACCOUNT, "s1", true, true)).toMatchObject({ id: s.id, label: "S" });
    expect(w.log).toEqual([]);
    expect(rowOnDisk(w.dir, s.id)?.relay_public_key).toBe(s.key);
    const next = w.pc.nextAdmission();
    expect(w.store.replaceConfirmed({ row: s.id, key: moved, source: "screen" })).toEqual({ id: s.id, label: "S", role: "drive" });
    expect(w.log.at(-1)).toBe("relinked S \"s1\"");
    expect(rowOnDisk(w.dir, s.id)).toMatchObject({ relay_public_key: moved, account: ACCOUNT, link_moved_key: true, joined_by: "service", origin: { from: "pc", how: "link", by: null, admit_no: next } });
    expect(w.store.replaceConfirmed({ row: s.id, key: moved, source: "screen" })).toBeNull();
  });

  it("tells no link, relinks nothing and ends the row's sessions when the confirmed replacement's enrollment refuses it", async () => {
    const w = world();
    const s = await screenApproved(w, "S");
    const moved = await key();
    w.store.linkAccountKey(s.id, s.key, moved, ACCOUNT, "s1", true, true);
    // the account rows turn unreadable as the confirm writes the row: enroll lets it in no further and answers false
    let confirming = false;
    w.store.attachAccountRows({ blocked: () => confirming && w.log.includes("write devices.json") ? "account rows unreadable" : null, missing: () => false, rows: () => [], row: () => null, rowsByKey: () => [] } as never);
    w.log.splice(0);
    confirming = true;
    expect(w.store.replaceConfirmed({ row: s.id, key: moved, source: "screen" })).toBeNull();
    expect(w.log).toContain("write devices.json");
    expect(w.log.filter(line => line.startsWith("relinked"))).toEqual([]);
    // the row holds the new key on disk by then: every session signed in with the old one ends
    expect(w.log).toContain("closed S");
  });

  it("drops a declined replacement", async () => {
    const w = world();
    const s = await screenApproved(w, "S");
    w.store.linkAccountKey(s.id, s.key, await key(), ACCOUNT, "s1", false, true);
    w.store.declineReplacement(s.id);
    expect(w.store.pendingReplacement(s.id)).toBeNull();
  });

  it("refuses a row that is listed before a move, and one whose pairing time is untrusted", async () => {
    const dir = folder();
    const k1 = await key();
    const k2 = await key();
    const made = new Date(Date.now() - 86_400_000).toISOString();
    const row = (id: string, k: string, fields: Partial<StoredDevice>): StoredDevice => ({ id, label: id, role: "drive", token_hash: hash(id), relay_public_key: k, created_at: made, last_seen_at: null, ...fields });
    writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: made, devices: [
      row("a1a1a1a1a1a1a1a1", k1, { before_move: { account: "acct_old", at: made, listed: true } }),
      row("b1b1b1b1b1b1b1b1", k2, { untrusted_created_at: made }),
    ] }), { mode: 0o600 });
    const w = world(dir);
    w.log.splice(0);
    expect(w.store.linkAccountKey("a1a1a1a1a1a1a1a1", k1, k1, ACCOUNT)).toBeNull();
    expect(w.store.linkAccountKey("b1b1b1b1b1b1b1b1", k2, k2, ACCOUNT)).toBeNull();
    expect(w.log).toEqual([]);
  });

  it("throws before anything when the PC fails closed", async () => {
    const w = world();
    const r = await relayRow(w, "R");
    w.store.attachAccountRows({ blocked: () => "account rows unreadable", missing: () => false, rows: () => [], row: () => null, rowsByKey: () => [] } as never);
    w.log.splice(0);
    expect(() => w.store.linkAccountKey(r.id, r.key, r.key, ACCOUNT)).toThrow("account rows unreadable");
    expect(w.log).toEqual([]);
  });
});

describe("what a link that arrives finds (linkArrived, turnAway, provisional)", () => {
  it("counts a waiting row's links: the sixth turns it away, a link that is not counted is no try, and it names the pinned code", async () => {
    const w = world();
    const a = await waiting(w, "A");
    for (let n = 0; n < 5; n++) {
      const arrival = w.store.linkArrived(a.id)!;
      expect(arrival.provisional).toBe(true);
      expect(arrival.pinned !== null && w.store.issuedAtPc(arrival.pinned)).toBe(true);
    }
    expect(w.store.linkArrived(a.id, false, false)?.provisional).toBe(true);
    w.log.splice(0);
    expect(w.store.linkArrived(a.id)).toBeNull();
    expect(w.log).toEqual(["closed A (waiting)"]);
    const gone = w.store.linkArrived(a.id)!;
    expect(gone.provisional).toBe(false);
    expect(gone.pinned !== null && w.store.issuedAtPc(gone.pinned)).toBe(true);
    expect(w.store.linkArrived(a.id, true)?.provisional).toBe(true);
  });

  it("turns a waiting row away with why, into the code's history; an id that does not wait is left alone", async () => {
    const w = world();
    const code = w.store.startAccountPairing(ACCOUNT, null, Date.now());
    const a = await waiting(w, "A", undefined, code.code);
    const b = await waiting(w, "B", undefined, code.code);
    expect([w.store.waitingFor(a.id), w.store.waitingFor("nobody")]).toEqual([ACCOUNT, null]);
    w.store.linkArrived(a.id);
    w.log.splice(0);
    w.store.turnAway(a.id, "account_mismatch", "acct_z");
    w.store.turnAway(b.id, "unverified");
    w.store.turnAway("nobody", "unverified");
    expect(w.log).toEqual(["closed A (waiting)", "closed B (waiting)"]);
    const state = w.store.accountPairingState(code.pairing.id) as { state: string; turned_away: unknown[] };
    expect(state.state).toBe("live");
    expect(state.turned_away).toEqual([
      { n: 1, id: a.id, label: "A", why: "account_mismatch", link: "sent", account: "acct_z" },
      { n: 2, id: b.id, label: "B", why: "unverified", link: "not_sent" },
    ]);
  });

  it("names no account for a row under the relay tab's code", async () => {
    const w = world();
    const a = await waiting(w, "A");
    expect(w.store.waitingFor(a.id)).toBeNull();
  });

  it("drops a row past its link window at the first look, by the clock read then, whether or not its timer ran", async () => {
    const w = world();
    let now = 0;
    const still: MuxClock = { now: () => now, setTimeout: () => () => {} };
    w.store.useClock(still);
    const a = await waiting(w, "A");
    now = PAIRING_LINK_MS - 1;
    expect(w.store.provisionalStands(a.id)).toBe(true);
    now = PAIRING_LINK_MS;
    w.log.splice(0);
    expect(w.store.provisionalStands(a.id)).toBe(false);
    expect(w.log).toEqual(["closed A (waiting)"]);
  });
});

describe("pairingsRenewedBy", () => {
  it("names the drive rows of a key in no account, and none when one only watches or is in an account", async () => {
    const dir = folder();
    const [k1, k2, k3] = [await key(), await key(), await key()];
    const made = new Date(Date.now() - 86_400_000).toISOString();
    const row = (id: string, k: string, fields: Partial<StoredDevice> = {}): StoredDevice => ({ id, label: id, role: "drive", token_hash: hash(id), relay_public_key: k, created_at: made, last_seen_at: null, ...fields });
    writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: made, devices: [
      row("a1a1a1a1a1a1a1a1", k1), row("a2a2a2a2a2a2a2a2", k1),
      row("b1b1b1b1b1b1b1b1", k2), row("b2b2b2b2b2b2b2b2", k2, { role: "watch" }),
      row("c1c1c1c1c1c1c1c1", k3, { account: ACCOUNT }),
    ] }), { mode: 0o600 });
    const store = new DeviceStore(dir);
    expect(store.pairingsRenewedBy(k1)?.map(r => r.id)).toEqual(["a1a1a1a1a1a1a1a1", "a2a2a2a2a2a2a2a2"]);
    expect(store.pairingsRenewedBy(k2)).toBeNull();
    expect(store.pairingsRenewedBy(k3)).toBeNull();
    expect(store.pairingsRenewedBy(await key())).toEqual([]);
  });
});

describe("redeemCode and releaseRedemption", () => {
  it("takes no code with the release flag off, and no key that is no relay key, counting nothing", async () => {
    expect(new DeviceStore(folder()).redeemCode("123456", "code", await key())).toEqual({ ok: false, reason: "flag_off" });
    const w = world();
    const code = w.store.startPairing(Date.now()).code;
    for (let i = 0; i < 19; i++) w.store.noteRelayFailure("code");
    expect(w.store.redeemCode(code, "code", "x")).toEqual({ ok: false, reason: "invalid_key" });
    expect(() => w.store.assertRelayPairing("code")).not.toThrow();
  });

  it("counts a wrong code, and refuses every redemption while the code path is blocked", async () => {
    const w = world();
    const code = w.store.startPairing(Date.now()).code;
    const k = await key();
    for (let i = 0; i < 19; i++) w.store.noteRelayFailure("code");
    const wrong = code.slice(0, 5) + String((Number(code[5]) + 1) % 10);
    expect(w.store.redeemCode(wrong, "code", k)).toEqual({ ok: false, reason: "invalid_code" });
    expect(() => w.store.redeemCode(code, "code", k)).toThrow(PairingRateLimitedError);
  });

  it("reserves the code's use for a key, at most PENDING_PER_CODE keys at once, writing nothing; a release frees one", async () => {
    const w = world();
    const now = Date.now();
    const code = w.store.startPairing(now).code;
    const keys = await Promise.all(Array.from({ length: PENDING_PER_CODE + 1 }, () => key()));
    w.log.splice(0);
    const first = w.store.redeemCode(code, "qr", keys[0]!, now);
    expect(first).toEqual({ ok: true, codeId: w.store.pairingId()!, closesAt: new Date(now + CODE_TTL_MS).toISOString(), origin: "pc", accountScope: null });
    for (const k of keys.slice(1, PENDING_PER_CODE)) expect(w.store.redeemCode(code, "code", k, now).ok).toBe(true);
    expect(w.store.redeemCode(code, "code", keys[0]!, now).ok).toBe(true);
    expect(w.store.redeemCode(code, "code", keys[PENDING_PER_CODE]!, now)).toEqual({ ok: false, reason: "in_use" });
    w.store.releaseRedemption("not-this-code", keys[0]!);
    expect(w.store.redeemCode(code, "code", keys[PENDING_PER_CODE]!, now)).toEqual({ ok: false, reason: "in_use" });
    w.store.releaseRedemption((first as { codeId: string }).codeId, keys[0]!);
    expect(w.store.redeemCode(code, "code", keys[PENDING_PER_CODE]!, now).ok).toBe(true);
    expect(w.log).toEqual([]);
  });

  it("names the PC's account as the scope of a redemption", async () => {
    const w = world();
    w.store.bindByService(ACCOUNT);
    const code = w.store.startPairing(Date.now()).code;
    expect(w.store.redeemCode(code, "code", await key())).toMatchObject({ ok: true, origin: "pc", accountScope: ACCOUNT });
  });

  it("refuses every key once one is confirmed under a code made for a PC in no account, counting nothing", async () => {
    const w = world();
    const code = w.store.pairingForNoAccount(null, Date.now()).code;
    const c = await key();
    const redeemed = w.store.redeemCode(code, "qr", c);
    if (!redeemed.ok) throw new Error("not redeemed");
    w.store.admitConfirmed({ codeId: redeemed.codeId, key: c, label: "C", source: "screen" });
    for (let i = 0; i < 19; i++) w.store.noteRelayFailure("code");
    const wrong = code.slice(0, 5) + String((Number(code[5]) + 1) % 10);
    expect(w.store.redeemCode(wrong, "code", await key())).toEqual({ ok: false, reason: "in_use" });
    expect(() => w.store.assertRelayPairing("code")).not.toThrow();
  });
});
