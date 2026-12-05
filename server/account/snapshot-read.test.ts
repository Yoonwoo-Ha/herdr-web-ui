import { describe, expect, test } from "bun:test";
import { exportAccountKey, newRecordId, signSafetyRecord } from "../../shared/account-records.ts";
import type { AccountSnapshot, AccountSnapshotPage } from "../../shared/account-snapshot.ts";
import { readSnapshot, type PageAnswer, type ReadScope, type SnapshotPorts } from "./snapshot-read.ts";

async function key() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { pair, spki: await exportAccountKey(pair.publicKey) };
}

const ACCOUNT = "acct_1";
const SERVER = "0123456789abcdef0123456789abcdef";
const SNAP_A = "a".repeat(32);
const SNAP_B = "b".repeat(32);
const AT = "2026-11-05T01:02:03.456Z";
const [older, newer, newest] = [await key(), await key(), await key()];
const block = await signSafetyRecord({ v: 1, kind: "block", account: ACCOUNT, target: newer.spki, target_no: 2, signer: older.spki, signer_no: 1, signed_at: AT, nonce: newRecordId() }, older.pair.privateKey);

function page(over: Partial<AccountSnapshotPage> = {}): AccountSnapshotPage {
  return {
    v: 1, snapshot: SNAP_A, account: ACCOUNT, server_id: SERVER, version: 7, methods_version: 1, page: 0, last: true,
    devices: [{ key: older.spki, no: 1, eligible: true, label: "Phone" }], removed: [], blocks: [], lifts: [], freezes: [],
    ...over,
  };
}
const answer = (over: Partial<AccountSnapshotPage> = {}): PageAnswer => ({ page: page(over) });

/** A PC as the read sees it: the scope it reads under, its `gen`, and what each port did, in order. */
function pc(options: { lastVersion?: number | null; scope?: () => ReadScope | null } = {}) {
  const state = { gen: 10, binding: "binding-1", account: ACCOUNT, serverId: SERVER };
  const committed: AccountSnapshot[] = [];
  const ports: SnapshotPorts = {
    scope: options.scope ?? (() => ({ ...state })),
    lastVersion: () => options.lastVersion === undefined ? 6 : options.lastVersion,
    commit: snapshot => { committed.push(snapshot); },
  };
  return { ports, state, committed };
}

/** Pages served in order; `asked` is the snapshot id each call named. */
function serve(answers: readonly (PageAnswer | Error)[]) {
  const asked: (string | null)[] = [];
  let index = 0;
  const fetchPage = async (cursor: { snapshot: string | null; page: number }) => {
    asked.push(cursor.snapshot);
    const next = answers[index++];
    if (next === undefined) throw new Error("no more pages");
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchPage, asked };
}

describe("S2-24 whole account reads (G1, T15, T52, T58, T60)", () => {
  test("G1: a whole read commits known device fields despite service extensions", async () => {
    const machine = pc();
    const device = { key: older.spki, no: 1, label: "Phone", eligible: true, provider: "google", two_step: "set" } as const;
    const wire = { ...page(), future_page: 2, devices: [{ ...device, two_step_set: true, future: 1 }] };
    expect(await readSnapshot(serve([{ page: wire }]).fetchPage, machine.ports)).toMatchObject({ committed: true });
    expect(machine.committed.map(stage => stage.devices)).toEqual([[device]]);
  });
  test("G1: partial, mixed or stale snapshots commit no widening or list drop", async () => {
    const first = answer({ last: false, blocks: [block] });
    const cases: { name: string; answers: (PageAnswer | Error)[]; reason: string; lastVersion?: number }[] = [
      { name: "mixed snapshot ids", answers: [first, answer({ page: 1, snapshot: SNAP_B })], reason: "mixed_snapshot" },
      { name: "mixed methods version", answers: [first, answer({ page: 1, methods_version: 2 })], reason: "mixed_snapshot" },
      { name: "snapshot_gone", answers: [first, { snapshot_gone: true }], reason: "snapshot_gone" },
      { name: "a page fails", answers: [first, new Error("503")], reason: "page_failed" },
      { name: "no last page", answers: [first, answer({ page: 1, last: false }), answer({ page: 2, last: false })], reason: "incomplete" },
      { name: "pages out of order", answers: [first, answer({ page: 2 })], reason: "malformed" },
      { name: "another account", answers: [first, answer({ page: 1, account: "acct_2" })], reason: "scope_mismatch" },
      { name: "another relay identity", answers: [first, answer({ page: 1, server_id: "f".repeat(32) })], reason: "scope_mismatch" },
      { name: "older than the last snapshot applied", answers: [answer({ version: 5, blocks: [block] })], reason: "stale", lastVersion: 6 },
      { name: "a missing part is not an empty part", answers: [first, { page: { ...page({ page: 1 }), devices: undefined } }], reason: "malformed" },
      { name: "a key named twice across pages", answers: [first, answer({ page: 1 })], reason: "malformed" },
    ];
    for (const { name, answers, reason, lastVersion } of cases) {
      const machine = pc(lastVersion === undefined ? {} : { lastVersion });
      const outcome = await readSnapshot(serve(answers).fetchPage, machine.ports, 3);
      const got: string = outcome.committed ? "committed" : outcome.reason;
      expect({ name, got }).toEqual({ name, got: reason });
      // A partial read changes neither admissions nor removals.
      expect({ name, committed: machine.committed }).toEqual({ name, committed: [] });
    }
  });

  test("G1: every later page is asked by the first page's snapshot id, and a whole read commits once", async () => {
    const machine = pc();
    const devices = [{ key: older.spki, no: 1, eligible: true, label: "Phone" }, { key: newer.spki, no: 2, eligible: true, label: "Laptop" }, { key: newest.spki, no: 3, eligible: true, label: "Tablet" }];
    const { fetchPage, asked } = serve([answer({ last: false, devices: [devices[0]!] }), answer({ page: 1, last: false, devices: [devices[1]!] }), answer({ page: 2, devices: [devices[2]!] })]);
    const outcome = await readSnapshot(fetchPage, machine.ports);
    expect(asked).toEqual([null, SNAP_A, SNAP_A]);
    expect(outcome).toEqual({ committed: true, snapshot: SNAP_A });
    expect(machine.committed.map((stage) => stage.devices.map((device) => device.no))).toEqual([[1, 2, 3]]);
  });

  test("G1: an account, identity or binding that changed during the read throws the stage away", async () => {
    for (const change of ["account", "serverId", "binding"] as const) {
      const machine = pc();
      const fetchPage = async (cursor: { snapshot: string | null }) => {
        if (cursor.snapshot === null) return answer({ last: false, devices: [] });
        machine.state[change] = `${machine.state[change]}-changed`;
        return answer({ page: 1 });
      };
      const outcome = await readSnapshot(fetchPage, machine.ports);
      expect({ change, outcome }).toEqual({ change, outcome: { committed: false, reason: "scope_changed" } });
      expect(machine.committed).toEqual([]);
    }
  });

  test("G1: a PC in no account reads nothing", async () => {
    const machine = pc({ scope: () => null });
    const { fetchPage, asked } = serve([answer()]);
    expect(await readSnapshot(fetchPage, machine.ports)).toEqual({ committed: false, reason: "unbound" });
    expect(asked).toEqual([]);
  });

  test("an independent removal during a paged read prevents its commit", async () => {
    const raced = pc();
    const read = await readSnapshot(async cursor => {
      if (cursor.page === 0) return answer({ last: false, devices: [] });
      raced.state.gen++;
      return answer({ page: 1 });
    }, raced.ports);
    expect(read).toEqual({ committed: false, reason: "generation_changed" });
    expect(raced.committed).toEqual([]);
  });
});
