/**
 * DeviceStore as server/index.ts builds it: this PC's account state and the account's rows, nothing else. Every
 * expected value below is what such a store answers today, written out, so a change to the store that changes a
 * sign-in, a write's notice, a response or an older app's answer fails here.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { key, type Key } from "../services/access/device-store.fixture.ts";
import { ACCOUNT } from "./account-devices.test-helpers.ts";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountDeviceId, newRecordId, signSafetyRecord } from "../../../packages/crypto/account-records.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { rotateRelayIdentity } from "../relay/identity.ts";
import { relayConnection, relayFixture } from "../relay/test-helpers.ts";

const fixtures: ReturnType<typeof relayFixture>[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
/** One time for every older row, so no two of them are told apart by the millisecond they were written in. */
const THEN = ago(30);
const file = (dir: string, name: string, value: unknown) => writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 });

/** A devices.json row as an older release left it: no origin, which the first start stamps (or not) itself. Its cookie token is its id. */
function row(id: string, fields: Record<string, unknown>) {
  return { id, label: id, role: "drive", token_hash: hash(id), created_at: THEN, last_seen_at: null, ...fields };
}

/** A row of `account-devices.json` as an older release wrote it (v1 keeps each row's state). */
function listedRow(serverId: string, k: Key, no: number, state: "live" | "expired") {
  return { id: accountDeviceId(serverId, k.spki), key: k.spki, no, label: `Listed ${no}`,
    origin: { from: "remote", how: "list", by: null, admit_no: no, at: ago(20) }, confirmed_at: ago(20), last_signin_day: null, state, hold_until: null };
}

/** The server as a person runs it, on a state folder `prepare` filled first. */
function pcWith(prepare: (dir: string) => void, options: Parameters<typeof relayFixture>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-production-store-"));
  prepare(dir);
  const fixture = relayFixture(false, { ...options, stateDir: dir });
  fixtures.push(fixture);
  return { fixture, devices: fixture.app.context.services.devices };
}

type Outcome = { relay: string | null; account: string | null; session: string | null; cookie?: string | null; keptOut?: string | null };

/** What each way in answers for row `id`: relay AUTH, account-row AUTH, its session, its cookie, and a new pairing of its key. */
async function outcome(devices: DeviceStore, serverId: string, id: string, signer?: Key, token?: string): Promise<Outcome> {
  const proof = async () => {
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    if (!signer) return { nonce, signature: "A".repeat(86) };
    const message = Buffer.concat([Buffer.from("ovis-relay-auth/1"), nonce, Buffer.from(serverId)]);
    return { nonce, signature: Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer.keys.privateKey, message)).toString("base64url") };
  };
  const named = (match: { id: string; role: string } | null) => match === null ? null : match.id === id ? `match:${match.role}` : `other:${match.role}`;
  const relayProof = await proof();
  const relay = named(await devices.matchRelay(id, relayProof.nonce, relayProof.signature, serverId));
  const accountProof = await proof();
  const answer = await devices.matchAccountRelay(id, accountProof.nonce, accountProof.signature, serverId);
  const account = answer === null ? null : "match" in answer ? named(answer.match) : `refused:${answer.refused.refused}`;
  const seen = devices.sessionRow(id);
  const session = seen === null ? null : `${seen.role}${seen.provisional ? ":provisional" : ""}`;
  return { relay, account, session, ...(token === undefined ? {} : { cookie: named(devices.match(token)) }), ...(signer === undefined ? {} : { keptOut: devices.keptOut(signer.spki) }) };
}

const SIGNS_IN = { relay: "match:drive", account: null, session: "drive", keptOut: null };
const OUT = { relay: null, account: null, session: null, keptOut: null };

describe("sign-in outcomes on a store built as server/index.ts builds it", () => {
  test("a PC in an account: every kind of row answers both AUTH calls, its session, its cookie and a new pairing as today", async () => {
    const k = Object.fromEntries(await Promise.all(["relay", "member", "listedMember", "unlistedMember", "heldListed", "heldUnlisted", "untrusted", "revoked", "listed", "expired"]
      .map(async (name) => [name, await key()] as const))) as Record<string, Key>;
    let serverId = "";
    const { devices } = pcWith((dir) => {
      serverId = rotateRelayIdentity(dir).server_id;
      file(dir, "devices.json", { gate_closed_at: ago(30), devices: [
        row("c000000000000001", {}),
        row("a000000000000001", { relay_public_key: k.relay!.spki }),
        row("a000000000000002", { relay_public_key: k.member!.spki, account: ACCOUNT, linked_at: ago(29) }),
        row("a000000000000003", { relay_public_key: k.listedMember!.spki, account: ACCOUNT, added_by: "a000000000000002" }),
        row("a000000000000004", { relay_public_key: k.unlistedMember!.spki, account: ACCOUNT, added_by: "a000000000000002" }),
        row("a000000000000005", { relay_public_key: k.heldListed!.spki, account: ACCOUNT, held: "1".repeat(32) }),
        row("a000000000000006", { relay_public_key: k.heldUnlisted!.spki, account: ACCOUNT, held: "2".repeat(32) }),
        row("a000000000000007", { relay_public_key: k.untrusted!.spki, created_at: new Date(Date.now() + 2 * 86_400_000).toISOString() }),
      ] });
      file(dir, "account-devices.json", { v: 1, account: ACCOUNT, server_id: serverId, snapshot: "1".padStart(32, "0"), version: 1, devices: [
        listedRow(serverId, k.listed!, 1, "live"), listedRow(serverId, k.expired!, 2, "expired"),
        listedRow(serverId, k.listedMember!, 3, "live"), listedRow(serverId, k.heldListed!, 4, "live"),
      ] });
      file(dir, "account-tombstones.json", { v: 2, tombstones: [{ key: k.revoked!.spki, account: "", record_id: "local", removed_at: ago(5) }], restored: [] });
    });
    const table: Record<string, Outcome> = {
      cookie: await outcome(devices, serverId, "c000000000000001", undefined, "c000000000000001"),
      relayPairing: await outcome(devices, serverId, "a000000000000001", k.relay),
      linkedMember: await outcome(devices, serverId, "a000000000000002", k.member),
      snapshotOnlyListed: await outcome(devices, serverId, "a000000000000003", k.listedMember),
      snapshotOnlyUnlisted: await outcome(devices, serverId, "a000000000000004", k.unlistedMember),
      heldListed: await outcome(devices, serverId, "a000000000000005", k.heldListed),
      heldUnlisted: await outcome(devices, serverId, "a000000000000006", k.heldUnlisted),
      untrustedLegacy: await outcome(devices, serverId, "a000000000000007", k.untrusted),
      listedLive: await outcome(devices, serverId, accountDeviceId(serverId, k.listed!.spki), k.listed),
      listedExpired: await outcome(devices, serverId, accountDeviceId(serverId, k.expired!.spki), k.expired),
      wrongKey: await outcome(devices, serverId, "a000000000000001", k.member),
      revokedBefore: await outcome(devices, serverId, "a000000000000099", k.revoked),
    };
    // a pairing on this PC itself ends the local Revoke of its key
    const repaired = devices.pairRelay(devices.startPairing().code, "Back", k.revoked!.spki);
    table["revokedAfter"] = await outcome(devices, serverId, repaired!.device.id, k.revoked);
    expect(table).toEqual({
      cookie: { relay: null, account: null, session: "drive", cookie: "match:drive" },
      relayPairing: SIGNS_IN,
      linkedMember: SIGNS_IN,
      snapshotOnlyListed: SIGNS_IN,
      snapshotOnlyUnlisted: OUT,
      heldListed: { relay: "match:drive", account: "match:drive", session: "drive", keptOut: null },
      heldUnlisted: OUT,
      untrustedLegacy: { ...SIGNS_IN, keptOut: "untrusted" },
      listedLive: { relay: null, account: "match:drive", session: "drive", keptOut: null },
      listedExpired: { relay: null, account: "refused:not_listed", session: null, keptOut: null },
      // a session's row is read without a proof; the proof is AUTH's alone
      wrongKey: { relay: null, account: null, session: "drive", keptOut: null },
      revokedBefore: { ...OUT, keptOut: "revoked" },
      revokedAfter: SIGNS_IN,
    });
  });

  test("a PC in no account: a row that waits to link signs in as a watcher of its own until it links", async () => {
    let serverId = "";
    const { devices } = pcWith((dir) => { serverId = rotateRelayIdentity(dir).server_id; });
    const phone = await key();
    const waiting = devices.pairRelay(devices.pairingForNoAccount().code, "Waiting", phone.spki);
    expect(await outcome(devices, serverId, waiting!.device.id, phone)).toEqual({ relay: "match:watch", account: null, session: "watch:provisional", keptOut: null });
  });

  test("a copy a foreign sibling folder brought in opens nothing", async () => {
    const other = mkdtempSync(join(tmpdir(), "ovis-production-other-"));
    dirs.push(other);
    rotateRelayIdentity(other);
    let serverId = "";
    const { devices } = pcWith((dir) => {
      serverId = rotateRelayIdentity(dir).server_id;
      file(dir, "devices.json", { gate_closed_at: ago(30), devices: [row("c000000000000002", { imported: true }), row("c000000000000003", {})] });
    }, { siblingStateDir: other });
    expect({
      imported: await outcome(devices, serverId, "c000000000000002", undefined, "c000000000000002"),
      own: await outcome(devices, serverId, "c000000000000003", undefined, "c000000000000003"),
    }).toEqual({
      imported: { relay: null, account: null, session: null, cookie: null },
      own: { relay: null, account: null, session: "drive", cookie: "match:drive" },
    });
  });

  for (const [name, damage] of [
    ["account-tombstones.json", (dir: string) => file(dir, "account-tombstones.json", "{")],
    ["revoke-all.json", (dir: string) => file(dir, "revoke-all.json", "{")],
    ["account-devices.json", (dir: string) => {
      file(dir, "account-tombstones.json", { v: 2, tombstones: [], restored: [] });
      file(dir, "account-devices.json", "{");
    }],
  ] as const) {
    test(`a damaged ${name} lets no row in`, async () => {
      const phone = await key();
      let serverId = "";
      const { devices } = pcWith((dir) => {
        serverId = rotateRelayIdentity(dir).server_id;
        file(dir, "devices.json", { gate_closed_at: ago(30), devices: [row("c000000000000004", {}), row("a000000000000008", { relay_public_key: phone.spki, account: ACCOUNT })] });
        damage(dir);
      });
      expect({
        cookie: await outcome(devices, serverId, "c000000000000004", undefined, "c000000000000004"),
        relay: await outcome(devices, serverId, "a000000000000008", phone),
        refused: devices.accountError !== null,
      }).toEqual({
        cookie: { relay: null, account: null, session: null, cookie: null },
        relay: { ...OUT, keptOut: "closed" },
        refused: true,
      });
    });
  }
});

/** A PC in ACCOUNT with a member it linked, a relay pairing, a cookie, a row the account lists, and a key it revoked. */
async function accountPc() {
  const k = { member: await key(), relay: await key(), listed: await key(), revoked: await key() };
  let serverId = "";
  const pc = pcWith((dir) => {
    serverId = rotateRelayIdentity(dir).server_id;
    file(dir, "devices.json", { gate_closed_at: ago(30), devices: [
      row("c000000000000001", {}),
      row("a000000000000001", { relay_public_key: k.relay.spki }),
      row("a000000000000002", { relay_public_key: k.member.spki, account: ACCOUNT, linked_at: ago(29) }),
    ] });
    file(dir, "account-devices.json", { v: 1, account: ACCOUNT, server_id: serverId, snapshot: "1".padStart(32, "0"), version: 1, devices: [listedRow(serverId, k.listed, 1, "live")] });
    file(dir, "account-tombstones.json", { v: 2, tombstones: [{ key: k.revoked.spki, account: "", record_id: "local", removed_at: ago(5) }], restored: [] });
  });
  const names: Record<string, string> = { [accountDeviceId(serverId, k.listed.spki)]: "<listed>", [k.listed.spki]: "<listed key>", [k.member.spki]: "<member>", [k.revoked.spki]: "<revoked>" };
  return { ...pc, k, names };
}

/** The body with every time, and each value `names` lists, replaced by a name, so it reads the same on each run. */
function steady(body: unknown, names: Record<string, string>): unknown {
  let text = JSON.stringify(body);
  for (const [value, name] of Object.entries(names)) text = text.replaceAll(value, name);
  return JSON.parse(text.replace(/"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/g, "\"<time>\""));
}

describe("every devices.json write tells the listed-row listeners (machine-pairing-events.ts)", () => {
  test("a rename, a pairing and a Revoke each tell once while the account rows are on disk", async () => {
    const { devices } = await accountPc();
    let told = 0;
    devices.onListedChange(() => { told++; });
    const counts: Record<string, number> = {};
    const count = (name: string, change: () => unknown) => { told = 0; change(); counts[name] = told; };
    count("rename", () => devices.update("a000000000000001", { label: "Renamed" }));
    const phone = await key();
    let paired = "";
    count("pairing", () => { paired = devices.pairRelay(devices.startPairing().code, "Phone", phone.spki)!.device.id; });
    count("revoke", () => devices.revoke(paired));
    expect(counts).toEqual({ rename: 1, pairing: 1, revoke: 1 });
  });

  test("a PC with no account rows on disk tells nobody of a write", async () => {
    const { devices } = pcWith((dir) => { file(dir, "devices.json", { gate_closed_at: ago(30), devices: [row("c000000000000001", {})] }); });
    let told = 0;
    devices.onListedChange(() => { told++; });
    devices.update("c000000000000001", { label: "Renamed" });
    expect(told).toBe(0);
  });
});

describe("the JSON older and current apps read", () => {
  const plain = (id: string, fields: Record<string, unknown> = {}) => ({ created_at: "<time>", current: false, id, label: id, last_seen_at: null, role: "drive", ...fields });
  // a caller that may drive is told each such row's account device key (DevicesPanel removes it from the account by it)
  const listed = (fields: Record<string, unknown> = {}) => ({ ...plain("<listed>", { label: "Listed 1", through_account: true, via_relay: true, account_device_key: "<listed key>" }), ...fields });

  test("GET /api/devices, from this PC and from a member through the relay", async () => {
    const { fixture, k, names } = await accountPc();
    const here = await (await fetch(`http://127.0.0.1:${fixture.app.port}/api/devices`)).json();
    const link = await relayConnection(fixture);
    await link.auth({ keys: k.member.keys, publicKey: k.member.spki, id: "a000000000000002" });
    const relayed = await (await link.open("/api/devices", { headers: [["x-herdr-machine", "1"]] }).response).json();
    const member = plain("a000000000000002", { account: ACCOUNT, account_key: "<member>", via_relay: true });
    expect({ here: steady(here, names), relayed: steady(relayed, names) }).toEqual({
      here: { devices: [plain("c000000000000001"), plain("a000000000000001", { via_relay: true }), member, listed()] },
      relayed: {
        devices: [
          plain("c000000000000001", { remote_revoke: "unorderable" }),
          plain("a000000000000001", { via_relay: true, remote_revoke: "unorderable" }),
          { ...member, current: true, last_seen_at: "<time>", remote_revoke: "allowed" },
          listed({ remote_revoke: "allowed" }),
        ],
        revoke_all: "local_only",
      },
    });
  });

  test("a device in both files is one member", async () => {
    const both = await key(), other = await key();
    const { devices } = pcWith((dir) => {
      const serverId = rotateRelayIdentity(dir).server_id;
      file(dir, "devices.json", { gate_closed_at: ago(30), devices: [row("a000000000000003", { relay_public_key: both.spki, account: ACCOUNT, added_by: "a000000000000002" })] });
      file(dir, "account-devices.json", { v: 1, account: ACCOUNT, server_id: serverId, snapshot: "1".padStart(32, "0"), version: 1, devices: [listedRow(serverId, both, 1, "live"), listedRow(serverId, other, 2, "live")] });
    });
    expect(devices.accountRows().members).toBe(2);
  });

  test("GET /api/account/status on this PC", async () => {
    const { fixture, names } = await accountPc();
    expect(steady(await (await fetch(`http://127.0.0.1:${fixture.app.port}/api/account/status`)).json(), names)).toEqual({
      account: ACCOUNT, pc_add_from_account: true, members: 2, unlinked: ["a000000000000001"], own_word: [],
      removals: [], adds: [], blocked: ["<revoked>"], enrolling: false, blocked_all: false,
      mailbox: { last_pull_at: null, error: null }, waiting_for_add: false,
    });
  });
});

describe("what an older app still sends is answered as today", () => {
  async function notMe(k: Awaited<ReturnType<typeof accountPc>>["k"]) {
    return await signSafetyRecord({ v: 1, kind: "block", account: ACCOUNT, target: k.relay.spki, target_no: 9, signer_no: 1, signer: k.member.spki,
      signed_at: new Date().toISOString(), nonce: newRecordId() }, k.member.keys.privateKey);
  }

  test("retired notice frames on the events socket are ignored and the socket stays open", async () => {
    const { fixture, devices, k } = await accountPc();
    const block = await notMe(k);
    const socket = new WebSocket(`ws://127.0.0.1:${fixture.app.port}/ws`, { headers: { cookie: "ovis_device=c000000000000001" } } as unknown as string[]);
    try {
      const replies = await new Promise<unknown[]>((resolve, reject) => {
        const received: unknown[] = [];
        let sent = false;
        socket.onerror = () => reject(new Error("Could not open the events socket"));
        socket.onclose = () => reject(new Error("The events socket closed"));
        socket.onmessage = (event) => {
          const frame = JSON.parse(String(event.data)) as { type: string; id?: unknown };
          if (!sent) {
            if (frame.type === "device-notice-replay") received.push(frame);
            if (frame.type !== "snapshot" && frame.type !== "error") return;
            sent = true;
            socket.send(JSON.stringify({ type: "notice-seen", seq: 3 }));
            socket.send(JSON.stringify({ type: "notice-answer", id: "n1", answer: "not_me", blocks: [block] }));
            socket.send(JSON.stringify({ type: "ping", id: 7 }));
          } else if (frame.type === "pong" && frame.id === 7) resolve(received);
          else received.push(frame);
        };
      });
      expect({ replies, open: socket.readyState === WebSocket.OPEN, target: devices.has("a000000000000001") }).toEqual({
        replies: [], open: true, target: true,
      });
    } finally { socket.close(); }
  });

  test("a Not me posted as an account record through the relay is refused as record_invalid", async () => {
    const { fixture, devices, k } = await accountPc();
    const block = await notMe(k);
    const link = await relayConnection(fixture);
    await link.auth({ keys: k.member.keys, publicKey: k.member.spki, id: "a000000000000002" });
    const request = link.open("/api/account/records", { method: "POST", headers: [["content-type", "application/json"], ["x-herdr-machine", "1"]], body: "stream" });
    void request.stream.sendBody(new Response(JSON.stringify({ records: [block] })).body!).catch(() => {});
    const response = await request.response;
    expect({ status: response.status, body: await response.json(), target: devices.has("a000000000000001") }).toEqual({
      status: 200, body: { results: [{ id: block.id, outcome: "refused", code: "record_invalid" }] }, target: true,
    });
  });
});
