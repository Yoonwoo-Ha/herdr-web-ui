import { afterEach, expect, spyOn, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, type FSWatcher } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bytesToHex } from "@noble/hashes/utils.js";
import { accountDeviceId } from "../../../packages/crypto/account-records.ts";
import { importPublicKey } from "../../../packages/mux/relay-e2ee.ts";
import type { FakeAccountService } from "../../../packages/mux/account-service-fake.ts";
import { parseRelayPass, signRelayPass } from "../../../packages/protocol/relay-pass.ts";
import { GLOBAL_APP } from "../../../packages/protocol/relay-regions.ts";
import { createServer } from "../index.ts";
import { privateStateFs } from "../platform/private-state.ts";
import { RelayService } from "../relay/service.ts";
import { bounded, relayConnection } from "../relay/test-helpers.ts";
import { ACCOUNT_DEVICES_FILE } from "./account-devices.ts";
import { ask, firstPairingRead, idleSocket, memberRow, pairingPc, phone, setUpFor } from "./pairing.test-helpers.ts";
import { retryAfterDelayMs, SERVICE_RETRY_MAX_MS } from "./mailbox.ts";
import { PcAccountState } from "./pc-binding.ts";

const FROM = "acct_1";
const INTO = "acct_after";
const service = "https://account.test";
const headers = { "x-herdr-machine": "1" };
const JOURNAL = "account-move.json";
const passKey = crypto.subtle.generateKey("Ed25519", false, ["sign"]);
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

const scratch = (name: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `ovis-move-${name}-`));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** What the test account service is made to answer: leaves that fail, and the destination's pass or mailbox while it is down. */
interface Faults { leave: number; pass: boolean | (() => Response); mailbox: boolean }

async function fixture({ limit = false, sibling = false, relayPass = false } = {}) {
  const member = await memberRow(FROM);
  const leaves: string[] = [];
  const intoPasses: string[] = [];
  const passes = new Map<string, string>();
  let madeAt = Math.floor(Date.now() / 1000);
  const faults: Faults = { leave: 0, pass: false, mailbox: false };
  const siblingDir = sibling ? scratch("sibling") : null;
  const down = () => Response.json({ error: { code: "unavailable", message: "Try again later" } }, { status: 503 });
  const accountFetch = async (request: Request, fake: FakeAccountService): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const body = request.method === "POST" ? await request.clone().json().catch(() => null) as { account?: string } | null : null;
    if (path.endsWith("/leave")) {
      leaves.push(String(body?.account));
      if (faults.leave > 0) { faults.leave -= 1; return down(); }
    }
    if (body?.account === INTO && path === "/v1/pc/relay-pass" && faults.pass) return typeof faults.pass === "function" ? faults.pass() : down();
    if (body?.account === INTO && path === "/v1/pc/mailbox" && faults.mailbox) return down();
    // from the first call on: a relay told once that there are no passes asks again only a minute later
    fake.relayPassSlots ??= limit ? 0 : 10;
    const response = await fake.fetch(request);
    if (path !== "/v1/pc/relay-pass" || !response.ok) return response;
    // a pass names no account, and two of one second are the same text: here each has a time of its own, to be told apart by
    const answer = await response.json() as { pass: string };
    const pass = await signRelayPass((await passKey).privateKey, "face0001", parseRelayPass(answer.pass)!.payload.sid, madeAt++);
    passes.set(pass, String(body?.account));
    if (body?.account === INTO) intoPasses.push(pass);
    return Response.json({ ...answer, pass });
  };
  const pc = await pairingPc({
    rows: [member.row], server: { accountOpensAll: true, ...(siblingDir === null ? {} : { siblingStateDir: siblingDir }) }, relayPass,
    accountFetch,
  });
  cleanups.push(() => pc.close());
  const { services } = pc.app.context;
  const identity = services.relay.currentIdentity();
  if (!identity) throw new Error("Missing fixture identity");
  pc.account.saysListingAdmitted = true;
  pc.account.completions = true;
  await firstPairingRead(pc);
  await setUpFor(pc, FROM);
  const token = pc.account.issueToken(INTO, { twoStep: true });
  const path = `/v1/pcs/${identity.server_id}`;
  const entry = { label: "Desk", public_key: bytesToHex(importPublicKey(identity.public_key)), relay: "wss://relay.test" };
  const send = (route: string, method: string, body?: unknown, bearer = token) => pc.account.fetch(new Request(service + route, {
    method, headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  const put = () => send(path, "PUT", entry);
  const admit = () => send(`${path}/admit`, "POST", {});
  const rows = async (account: string) => (await (await send("/v1/pcs", "GET", undefined, pc.account.issueToken(account))).json()).pcs;
  const move = (stage?: "prepare" | "cancel") => pc.local("/api/account/move", {
    method: "POST", headers, body: { into: INTO, ...(stage === undefined ? {} : { stage }) },
  });
  /** The window's part of a move: the journal, then the destination's listing and admission. */
  const ready = async () => {
    expect((await move("prepare")).status).toBe(200);
    expect((await put()).status).toBe(200);
    expect((await admit()).status).toBe(200);
  };
  const journal = () => existsSync(join(pc.stateDir, JOURNAL));
  /** The account the relay pass this PC keeps on disk was asked for under; null before its first. */
  const passAccount = (): string | null => {
    const path = join(pc.stateDir, "relay", "pass.json");
    return existsSync(path) ? passes.get((JSON.parse(readFileSync(path, "utf8")) as { pass: string }).pass) ?? null : null;
  };
  const passFor = (account: string) => onceIn(join(pc.stateDir, "relay"), () => passAccount() === account);
  const pairings = () => pc.stored().map(({ id, relay_public_key, token_hash, role }) => ({ id, relay_public_key, token_hash, role }));
  return { pc, accountFetch: (request: Request) => accountFetch(request, pc.account), move, ready, put, admit, send, rows, journal, passAccount, passFor, leaves, intoPasses, faults, original: pairings(), keptRows: pairings, path, token, entry, identity, member, siblingDir };
}

function reopen(pc: Awaited<ReturnType<typeof pairingPc>>, options: Partial<Parameters<typeof createServer>[0]> = {}) {
  const app = createServer({
    stateDir: pc.stateDir, port: 0, hostname: "127.0.0.1", token: "", tailscaleOwner: null, sidecar: false,
    accountOpensAll: true, accountService: { url: service, fetch: pc.account.fetch }, ...options,
  });
  cleanups.push(async () => { await app.stop(); });
  return app;
}

/** Resolves once `holds` does of the files in `dir`. */
async function onceIn(dir: string, holds: () => boolean): Promise<void> {
  let watcher: FSWatcher | undefined;
  try {
    await bounded(new Promise<void>((resolve) => {
      watcher = watch(dir, () => { if (holds()) resolve(); });
      if (holds()) resolve();
    }), 20_000);
  } finally { watcher?.close(); }
}

/** Resolves once the move journal of `dir` is gone: the move finished, or was dropped, on the server's own. */
const journalGone = (dir: string): Promise<void> => onceIn(dir, () => !existsSync(join(dir, JOURNAL)));

test("moving a bound PC preserves local rows and leaves its W listing only after the switch", async () => {
  const f = await fixture();
  await f.ready();
  expect(f.journal()).toBe(true);
  expect(await f.move()).toMatchObject({ status: 200, body: { state: "moved", account: INTO } });
  expect(f.pc.devices.account()).toBe(INTO);
  expect(f.keptRows()).toEqual(f.original);
  expect(f.pc.devices.isAccountApproverSession(f.member.row.id, f.member.key.spki)).toBe(false);
  expect(await f.rows(FROM)).toEqual([]);
  expect(await f.rows(INTO)).toMatchObject([{ completed_at: expect.any(String) }]);
  expect(f.leaves).toEqual([FROM]);
  expect(f.journal()).toBe(false);
});

test("a move out of an account that no longer exists finishes into the destination", async () => {
  const f = await fixture();
  await f.ready();
  // the source account is deleted (or folded into another) while the move waits: the service lists the PC there no more
  expect((await f.send("/v1/account", "DELETE", undefined, f.pc.account.issueToken(FROM))).status).toBe(204);
  expect(await f.move()).toMatchObject({ status: 200, body: { state: "moved", account: INTO } });
  expect(f.pc.devices.account()).toBe(INTO);
  expect(f.keptRows()).toEqual(f.original);
  expect(f.journal()).toBe(false);
});

test("a removal by the living source during a move still makes the PC leave it, and gives the move up", async () => {
  const f = await fixture();
  await f.ready();
  expect((await f.send(f.path, "DELETE", undefined, f.pc.account.issueToken(FROM, { twoStep: true }))).status).toBe(204);
  expect(await f.move()).toMatchObject({ status: 200, body: { state: "aborted", account: INTO, reason: "binding_changed" } });
  expect(f.pc.devices.account()).toBeNull();
  expect(f.journal()).toBe(false);
});

test("a PC whose account no longer exists stays in it, rows and all, and says so until a read of it commits", async () => {
  const f = await fixture();
  const mailbox = f.pc.app.context.services.accountMailbox;
  await mailbox.pull();
  expect((await f.pc.local("/api/account/status")).body).not.toHaveProperty("account_gone");
  expect((await f.send("/v1/account", "DELETE", undefined, f.pc.account.issueToken(FROM))).status).toBe(204);
  await mailbox.pull();
  expect(f.pc.devices.account()).toBe(FROM);
  expect(f.keptRows()).toEqual(f.original);
  expect((await f.pc.local("/api/account/status")).body).toMatchObject({ account: FROM, account_gone: true });
});

test("a PC its living account removed leaves it, and is not said to be in a gone account", async () => {
  const f = await fixture();
  const mailbox = f.pc.app.context.services.accountMailbox;
  await mailbox.pull();
  expect((await f.send(f.path, "DELETE", undefined, f.pc.account.issueToken(FROM, { twoStep: true }))).status).toBe(204);
  await mailbox.pull();
  expect(f.pc.devices.account()).toBeNull();
  expect((await f.pc.local("/api/account/status")).body).not.toHaveProperty("account_gone");
});

test("an automatic move out of an account the PC is no longer in starts nothing", async () => {
  const f = await fixture();
  expect(await f.pc.local("/api/account/move", { method: "POST", headers, body: { into: INTO, stage: "prepare", from: "acct_seen_gone" } }))
    .toMatchObject({ status: 409, body: { error: { code: "source_changed" } } });
  expect(f.journal()).toBe(false);
  expect((await f.pc.local("/api/account/move", { method: "POST", headers, body: { into: INTO, stage: "prepare", from: FROM } })).status).toBe(200);
});

test("a drive device cannot start a move through the relay", async () => {
  const f = await fixture();
  const link = await relayConnection(f.pc, { serverId: f.identity.server_id });
  await link.auth({ id: f.member.row.id, keys: f.member.key.keys, publicKey: f.member.key.spki });
  expect(await ask(link, "/api/account/move", { method: "POST", body: { into: INTO, stage: "prepare" } }))
    .toMatchObject({ status: 403 });
  expect(f.journal()).toBe(false);
});

test("a newly listed device keeps its pairing through the move without a wait", async () => {
  const f = await fixture();
  const { accountMailbox, accountRows } = f.pc.app.context.services;
  const listed = await phone();
  const id = accountDeviceId(f.identity.server_id, listed.spki);
  f.pc.account.registerDevice(FROM, listed.spki, "Listed");
  expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(accountRows?.row(id)?.state).toBe("live");
  await f.ready();
  expect((await f.move()).status).toBe(200);
  expect(f.pc.stored().find((row) => row.id === id)?.relay_public_key).toBe(listed.spki);
  const link = await relayConnection(f.pc, { serverId: f.identity.server_id });
  await link.auth({ id, keys: listed.keys, publicKey: listed.spki });
  expect((await ask(link, "/api/devices")).status).toBe(200);
});

test("a paired account key still authenticates after a restart during the local row write", async () => {
  const f = await fixture();
  const { accountMailbox } = f.pc.app.context.services;
  const listed = await phone();
  const id = accountDeviceId(f.identity.server_id, listed.spki);
  f.pc.account.registerDevice(FROM, listed.spki, "Listed");
  expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(f.pc.devices.sessionRow(id)?.key).toBe(listed.spki);
  // the account each listed row of this key stands under, as the PC keeps it on disk
  const listedUnder = (): (string | null)[] => {
    const path = join(f.pc.stateDir, ACCOUNT_DEVICES_FILE);
    if (!existsSync(path)) return [];
    const file = JSON.parse(readFileSync(path, "utf8")) as { account: string | null; devices: { id: string }[] };
    return file.devices.filter((row) => row.id === id).map(() => file.account);
  };
  expect(listedUnder()).toEqual([FROM]);
  await f.ready();
  const rename = privateStateFs.renameSync;
  const write = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (to === join(f.pc.stateDir, "devices.json") && f.pc.devices.account() === INTO) {
      throw Object.assign(new Error("Registry write was interrupted"), { code: "EIO" });
    }
    rename(from, to);
  });
  try {
    expect((await f.move()).status).toBe(202);
    expect(f.pc.devices.account()).toBe(INTO);
    expect(f.journal()).toBe(true);
    expect(f.leaves).toEqual([]);
  } finally { write.mockRestore(); }
  await f.pc.app.stop();
  const app = reopen(f.pc);
  await journalGone(f.pc.stateDir);
  const link = await relayConnection({ ...f.pc, app }, { serverId: f.identity.server_id });
  await link.auth({ id, keys: listed.keys, publicKey: listed.spki });
  expect((await ask(link, "/api/devices")).status).toBe(200);
  expect(listedUnder()).not.toContain(FROM);
  expect(await f.rows(FROM)).toEqual([]);
});

test("plain one press still refuses a PC bound to the named account", async () => {
  const { pc } = await fixture();
  expect(await pc.local("/api/account/one-press", { method: "POST", headers, body: { account: FROM } }))
    .toMatchObject({ status: 409, body: { error: { code: "in_account" } } });
});

test.each(["relay_limit", "cancel"] as const)("%s keeps W and leaves the G listing visible", async (reason) => {
  const f = await fixture({ limit: reason === "relay_limit" });
  // the window cancels a move whose admit it could not make; a refused relay pass gives one up after its admit
  if (reason === "cancel") {
    expect((await f.move("prepare")).status).toBe(200);
    expect((await f.put()).status).toBe(200);
  } else await f.ready();
  const answer = reason === "cancel" ? await f.move("cancel") : await f.move();
  expect(answer.body).toMatchObject({ state: "aborted", account: INTO });
  expect(f.pc.devices.account()).toBe(FROM);
  expect(f.keptRows()).toEqual(f.original);
  expect(await f.rows(FROM)).toHaveLength(1);
  expect(await f.rows(INTO)).toHaveLength(1);
  expect(f.leaves).toEqual([]);
  expect(f.journal()).toBe(false);
  await f.pc.app.stop();
  const app = reopen(f.pc);
  const status = await fetch(`http://127.0.0.1:${app.port}/api/account/move`);
  expect(await status.json()).toEqual({ into: null, aborted: { state: "aborted", account: INTO, reason: reason === "cancel" ? "cancelled" : "relay_limit" } });
});

test("a failed W leave is retried by the server itself until it answers 204", async () => {
  const f = await fixture();
  f.faults.leave = 1;
  await f.ready();
  expect((await f.move()).status).toBe(202);
  expect(f.pc.devices.account()).toBe(INTO);
  expect(f.journal()).toBe(true);
  await journalGone(f.pc.stateDir);
  expect(f.leaves).toEqual([FROM, FROM]);
  expect(await f.rows(FROM)).toEqual([]);
  expect(f.keptRows()).toEqual(f.original);
});

test("after the switch the W leave is retried whatever the destination's completion answers", async () => {
  const f = await fixture();
  f.faults.leave = 1;
  await f.ready();
  expect((await f.move()).status).toBe(202);
  expect(f.pc.devices.account()).toBe(INTO);
  // the destination drops the PC before the retry: its completion is refused from then on, and the PC leaves it
  expect((await f.send(f.path, "DELETE")).status).toBe(204);
  await journalGone(f.pc.stateDir);
  expect(f.leaves).toEqual([FROM, FROM]);
  expect(await f.rows(FROM)).toEqual([]);
  expect(f.keptRows()).toEqual(f.original);
});

test("a prepared move whose window closed after its admit finishes without another request", async () => {
  const f = await fixture();
  await f.ready();
  await journalGone(f.pc.stateDir);
  expect(f.pc.devices.account()).toBe(INTO);
  expect(f.keptRows()).toEqual(f.original);
  expect(await f.rows(FROM)).toEqual([]);
});

test("a cancel after the admission was taken finishes the move instead", async () => {
  const f = await fixture();
  f.faults.pass = true;
  await f.ready();
  expect((await f.move()).status).toBe(202);
  expect(await f.move("cancel")).toMatchObject({ status: 202, body: { state: "pending" } });
  expect(f.journal()).toBe(true);
  expect(f.pc.devices.account()).toBe(FROM);
  f.faults.pass = false;
  await journalGone(f.pc.stateDir);
  expect(f.pc.devices.account()).toBe(INTO);
  expect(await f.rows(FROM)).toEqual([]);
});

test("a cancel the mailbox cannot answer leaves the move as it is", async () => {
  const f = await fixture();
  expect((await f.move("prepare")).status).toBe(200);
  expect((await f.put()).status).toBe(200);
  f.faults.mailbox = true;
  expect(await f.move("cancel")).toMatchObject({ status: 202, body: { state: "pending" } });
  expect(f.journal()).toBe(true);
  f.faults.mailbox = false;
  expect(await f.move("cancel")).toMatchObject({ status: 200, body: { state: "aborted", reason: "cancelled" } });
  expect(f.pc.devices.account()).toBe(FROM);
});

test("the relay pass asked for before the switch is the one the PC keeps", async () => {
  const f = await fixture({ relayPass: true });
  await f.ready();
  expect((await f.move()).status).toBe(200);
  const kept = JSON.parse(readFileSync(join(f.pc.stateDir, "relay", "pass.json"), "utf8")) as { pass: string };
  expect(f.intoPasses).toHaveLength(1);
  expect(kept.pass).toBe(f.intoPasses[0]!);
});

test("a move given up after its switch could not be written leaves the PC the relay pass of its own account", async () => {
  const f = await fixture({ relayPass: true });
  f.pc.app.context.services.relay.accountChanged();
  await f.passFor(FROM);
  const rename = privateStateFs.renameSync;
  const denied = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (to === join(f.pc.stateDir, "account-pc.json")) throw Object.assign(new Error("Sharing violation"), { code: "EPERM" });
    rename(from, to);
  });
  try {
    await f.ready();
    expect((await f.move()).status).toBe(202);
    expect(f.intoPasses.length).toBeGreaterThan(0);
    // the admission was taken: a cancel gives nothing up until the destination drops the PC
    expect((await f.move("cancel")).body).toEqual({ state: "pending" });
    expect((await f.send(f.path, "DELETE")).status).toBe(204);
    expect((await f.move("cancel")).body).toMatchObject({ state: "aborted", account: INTO });
  } finally { denied.mockRestore(); }
  expect(f.pc.devices.account()).toBe(FROM);
  expect(f.passAccount()).toBe(FROM);
});

/** A move whose PC, `named` for an account, stopped as the switch reached its disk, before the pass did; `runs` starts Ovis on that folder again. */
async function stoppedAtTheSwitch(named = FROM) {
  const f = await fixture({ relayPass: true });
  await setUpFor(f.pc, named);
  f.pc.app.context.services.relay.accountChanged();
  await f.passFor(FROM);
  const rename = privateStateFs.renameSync;
  let stopped = false;
  const stop = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (stopped) throw Object.assign(new Error("The PC stopped"), { code: "EIO" });
    rename(from, to);
    stopped = to === join(f.pc.stateDir, "account-pc.json") && PcAccountState.open(f.pc.stateDir).binding()?.account === INTO;
  });
  try {
    await f.ready();
    expect((await f.move()).status).toBe(202);
    await f.pc.app.stop();
  } finally { stop.mockRestore(); }
  expect(stopped).toBe(true);
  expect(PcAccountState.open(f.pc.stateDir).binding()?.account).toBe(INTO);
  expect(f.passAccount()).toBe(FROM);
  const runs = () => {
    const relay = new RelayService({ stateDir: f.pc.stateDir, relay: "wss://relay.test", app: GLOBAL_APP, connect: () => idleSocket(),
      accountService: service, ovisRelays: ["wss://relay.test"], accountFetch: f.accountFetch });
    cleanups.push(() => relay.shutdown());
    return reopen(f.pc, { relay });
  };
  return { ...f, runs };
}

test.each([FROM, INTO])("a PC named for %s and stopped right after the switch reached its disk has the destination's relay pass once it runs again", async (named) => {
  const f = await stoppedAtTheSwitch(named);
  f.runs();
  await journalGone(f.pc.stateDir);
  await f.passFor(INTO);
});

test("a PC stopped again before its new account's relay pass came asks for it as it next starts", async () => {
  const f = await stoppedAtTheSwitch();
  f.faults.pass = true;
  const again = f.runs();
  await journalGone(f.pc.stateDir);
  await again.stop();
  expect(f.passAccount()).toBe(FROM);
  f.faults.pass = false;
  f.runs();
  await f.passFor(INTO);
});

test("a cancel that comes once the server finished the move says the PC moved", async () => {
  const f = await fixture();
  await f.ready();
  await journalGone(f.pc.stateDir);
  expect(await f.move("cancel")).toMatchObject({ status: 200, body: { state: "moved", account: INTO } });
  expect(f.pc.devices.account()).toBe(INTO);
});

test("a cancel that waited for an attempt which gave the move up says how it ended", async () => {
  const f = await fixture();
  await f.ready();
  const mailbox = f.pc.app.context.services.accountMailbox;
  const ask = mailbox.moveRelayPass.bind(mailbox);
  const asked = Promise.withResolvers<void>(), answers = Promise.withResolvers<void>();
  using _slow = spyOn(mailbox, "moveRelayPass").mockImplementation(async (...args) => {
    const answer = await ask(...args);
    asked.resolve();
    await answers.promise;
    return answer;
  });
  const polled = f.move();
  await bounded(asked.promise);
  expect((await f.send(f.path, "DELETE")).status).toBe(204);
  const move = f.pc.app.context.services.accountMove!;
  const cancelled = move.order({ into: INTO, stage: "cancel" });
  answers.resolve();
  const ended = { state: "aborted", account: INTO, reason: "listing_changed" } as const;
  expect((await polled).body).toEqual(ended);
  expect(await cancelled).toEqual(ended);
  expect(f.pc.devices.account()).toBe(FROM);
});

/** Adds the PC, in no account since the destination dropped it (as `hears` finds out), to the account it moved out of again, from its own window. */
async function addAgain(f: Awaited<ReturnType<typeof fixture>>, hears: () => Promise<unknown> = () => f.pc.app.context.services.accountMailbox.pull()): Promise<void> {
  expect((await f.send(f.path, "DELETE")).status).toBe(204);
  await hears();
  expect(f.pc.devices.account()).toBeNull();
  await setUpFor(f.pc, FROM);
  const owner = f.pc.account.issueToken(FROM, { twoStep: true });
  const proof = (await f.pc.local("/api/account/pc-proof", { method: "POST", headers, body: {} })).body;
  expect((await f.send(f.path, "PUT", { ...f.entry, ...proof }, owner)).status).toBe(200);
  expect((await f.send(`${f.path}/admit`, "POST", {}, owner)).status).toBe(200);
  expect((await f.pc.local("/api/account/one-press", { method: "POST", headers, body: { account: FROM } })).status).toBe(200);
  expect(f.pc.devices.account()).toBe(FROM);
}

test("a PC added to its old account again before the move left that one stays in it, with that account's devices", async () => {
  const f = await fixture();
  const listed = await phone();
  const id = accountDeviceId(f.identity.server_id, listed.spki);
  f.faults.leave = Number.POSITIVE_INFINITY;
  await f.ready();
  expect((await f.move()).status).toBe(202);
  // the server's next ask of the old account comes minutes later while it cannot be reached: here, at the next start
  f.pc.app.context.services.accountMove!.stop();
  const asked = f.leaves.length;
  await addAgain(f);
  f.pc.account.registerDevice(FROM, listed.spki, "Listed");
  expect(await f.pc.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(f.pc.app.context.services.accountRows?.row(id)?.state).toBe("live");
  expect(f.journal()).toBe(true);
  await f.pc.app.stop();
  f.faults.leave = 0;
  const app = reopen(f.pc, { accountService: { url: service, fetch: f.accountFetch } });
  await journalGone(f.pc.stateDir);
  expect(f.leaves).toHaveLength(asked);
  expect(await f.rows(FROM)).toHaveLength(1);
  const { accountMailbox, accountRows, devices } = app.context.services;
  await accountMailbox.pull();
  expect(devices.account()).toBe(FROM);
  // still the account's row, which its removal there ends, and no pairing of this PC's own
  expect(accountRows?.row(id)?.key).toBe(listed.spki);
  expect(f.pc.stored().map((row) => row.id)).not.toContain(id);
});

test("a PC back in its old account before the move carried its rows reads that account again", async () => {
  const f = await fixture();
  const { accountMailbox, devices } = f.pc.app.context.services;
  await f.ready();
  const rename = privateStateFs.renameSync;
  const write = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (to === join(f.pc.stateDir, "devices.json")) throw Object.assign(new Error("Sharing violation"), { code: "EPERM" });
    rename(from, to);
  });
  try {
    expect((await f.move()).status).toBe(202);
    expect(devices.account()).toBe(INTO);
    // no read of the destination while the rows wait: a device that signs in is what asks for the PC's listing there
    await addAgain(f, () => accountMailbox.confirmsListing(devices.serviceBinding()!));
  } finally { write.mockRestore(); }
  await f.move();
  await journalGone(f.pc.stateDir);
  const listed = await phone();
  f.pc.account.registerDevice(FROM, listed.spki, "Listed");
  expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(devices.sessionRow(accountDeviceId(f.identity.server_id, listed.spki))?.key).toBe(listed.spki);
});

test("a move that finishes ends the notice of one given up before it", async () => {
  const f = await fixture({ sibling: true });
  expect((await f.move("prepare")).status).toBe(200);
  expect((await f.move("cancel")).body).toMatchObject({ state: "aborted", reason: "cancelled" });
  expect((await f.pc.local("/api/account/move")).body).toMatchObject({ into: null, aborted: { reason: "cancelled" } });
  await f.ready();
  await journalGone(f.pc.stateDir);
  await addAgain(f);
  expect((await f.pc.local("/api/account/move")).body).toEqual({ into: null });
});

test("a sibling folder's lock left by a killed process is taken over at start", async () => {
  const f = await fixture();
  expect((await f.move("prepare")).status).toBe(200);
  expect((await f.put()).status).toBe(200);
  await f.pc.app.stop();
  const sibling = scratch("locked");
  const child = Bun.spawn([process.execPath, "-e", `
    import { withFileLock } from ${JSON.stringify(join(import.meta.dir, "pc-binding.ts"))};
    withFileLock(${JSON.stringify(join(sibling, JOURNAL))}, () => process.kill(process.pid, "SIGKILL"));
  `], { env: { ...process.env }, stdin: "ignore", stdout: "ignore", stderr: "inherit" });
  await bounded(child.exited);
  expect(child.signalCode).toBe("SIGKILL");
  expect(existsSync(join(sibling, `${JOURNAL}.lock`))).toBe(true);
  const app = reopen(f.pc, { siblingStateDir: sibling });
  expect(app.context.services.devices.failsClosed).toBe(false);
  expect((await f.admit()).status).toBe(200);
  await journalGone(f.pc.stateDir);
  expect(app.context.services.devices.account()).toBe(INTO);
  expect(existsSync(join(sibling, JOURNAL))).toBe(false);
});

test("a cancel stopped before its journals went stays a cancel from the sibling folder", async () => {
  const f = await fixture({ sibling: true });
  const siblingDir = f.siblingDir!;
  expect((await f.move("prepare")).status).toBe(200);
  expect((await f.put()).status).toBe(200);
  const unlink = privateStateFs.unlinkSync;
  const stopped = spyOn(privateStateFs, "unlinkSync").mockImplementation((path) => {
    if (String(path).endsWith(JOURNAL)) throw Object.assign(new Error("Stopped while removing the journal"), { code: "EIO" });
    unlink(path);
  });
  try { expect(await f.move("cancel")).toMatchObject({ status: 202, body: { state: "pending" } }); }
  finally { stopped.mockRestore(); }
  expect(f.journal()).toBe(true);
  await f.pc.app.stop();
  // the sibling folder is this PC's too: the same relay identity
  mkdirSync(join(siblingDir, "relay"), { recursive: true });
  copyFileSync(join(f.pc.stateDir, "relay", "identity.json"), join(siblingDir, "relay", "identity.json"));
  expect((await f.admit()).status).toBe(200);
  const app = createServer({
    stateDir: siblingDir, siblingStateDir: f.pc.stateDir, port: 0, hostname: "127.0.0.1", token: "", tailscaleOwner: null, sidecar: false,
    accountOpensAll: true, accountService: { url: service, fetch: f.pc.account.fetch },
  });
  cleanups.push(async () => { await app.stop(); });
  await journalGone(siblingDir);
  expect(app.context.services.devices.account()).toBe(FROM);
  expect(PcAccountState.open(f.pc.stateDir).binding()?.account).toBe(FROM);
  expect(await f.rows(FROM)).toHaveLength(1);
});

test.skipIf(process.platform === "win32").each(["journal", "put", "admit", "admission", "pass", "switch", "complete", "leave"] as const)(
  "SIGKILL after %s leaves one local binding and the server finishes forward by itself", async (boundary) => {
    const f = await fixture();
    await f.pc.app.stop();
    const fake = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => f.pc.account.fetch(request) });
    const child = Bun.spawn([process.execPath, "-e", `
      import { createServer } from ${JSON.stringify(join(import.meta.dir, "../index.ts"))};
      import { privateStateFs } from ${JSON.stringify(join(import.meta.dir, "../platform/private-state.ts"))};
      import { readFileSync } from "node:fs";
      import { join } from "node:path";
      const c = ${JSON.stringify({ boundary, dir: f.pc.stateDir, fake: fake.url.origin, path: f.path, token: f.token, entry: f.entry, into: INTO })};
      const killed = at => { if (at === c.boundary) process.kill(process.pid, "SIGKILL"); };
      const app = createServer({ stateDir: c.dir, port: 0, hostname: "127.0.0.1", token: "", tailscaleOwner: null, sidecar: false,
        accountOpensAll: true, accountService: { url: "https://account.test", fetch: async request => {
          const path = new URL(request.url).pathname;
          const body = await request.clone().json();
          const response = await fetch(new Request(c.fake + path, request));
          if (response.ok) {
            if (body.account === c.into) {
              if (path === "/v1/pc/admission") killed("admission");
              if (path === "/v1/pc/relay-pass") killed("pass");
              if (path === "/v1/pc/complete") killed("complete");
            }
            if (path.endsWith("/leave")) killed("leave");
          }
          return response;
        } },
      });
      const rename = privateStateFs.renameSync;
      privateStateFs.renameSync = (from, to) => {
        rename(from, to);
        if (to === join(c.dir, "account-move.json")) killed("journal");
        if (to === join(c.dir, "account-pc.json") && JSON.parse(readFileSync(to, "utf8")).binding?.account === c.into) killed("switch");
      };
      const base = "http://127.0.0.1:" + app.port;
      const move = stage => fetch(base + "/api/account/move", { method: "POST", headers: {
        origin: base, "x-herdr-machine": "1", "content-type": "application/json",
      }, body: JSON.stringify({ into: c.into, stage }) });
      const requireOk = response => { if (!response.ok) throw new Error("Unexpected HTTP " + response.status); };
      requireOk(await move("prepare"));
      const target = (path, method, body) => fetch(c.fake + path, { method, body: JSON.stringify(body), headers: {
        authorization: "Bearer " + c.token, "content-type": "application/json",
      } });
      requireOk(await target(c.path, "PUT", c.entry));
      killed("put");
      requireOk(await target(c.path + "/admit", "POST", {}));
      killed("admit");
      requireOk(await move());
      await app.stop();
    `], { env: { ...process.env }, stdin: "ignore", stdout: "ignore", stderr: "inherit" });
    try {
      await bounded(child.exited);
      expect(child.signalCode).toBe("SIGKILL");
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await child.exited;
      await fake.stop(true);
    }
    const beforeSwitch = ["journal", "put", "admit", "admission", "pass"].includes(boundary);
    expect(PcAccountState.open(f.pc.stateDir).binding()?.account).toBe(beforeSwitch ? FROM : INTO);
    expect(await f.rows(FROM)).toHaveLength(boundary === "leave" ? 0 : 1);
    const app = reopen(f.pc);
    // the window's part of the move, where the stop came before it: the server waits for it, and asks again by itself
    if (boundary === "journal") expect((await f.put()).status).toBe(200);
    if (boundary === "journal" || boundary === "put") expect((await f.admit()).status).toBe(200);
    await journalGone(f.pc.stateDir);
    expect(app.context.services.devices.account()).toBe(INTO);
    expect(f.keptRows()).toEqual(f.original);
    expect(await f.rows(FROM)).toEqual([]);
    expect(await f.rows(INTO)).toHaveLength(1);
  },
);

test("a denied binding-file replacement keeps W and the server retries without losing rows", async () => {
  const f = await fixture();
  await f.ready();
  const rename = privateStateFs.renameSync;
  const locked = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (to === join(f.pc.stateDir, "account-pc.json")) throw Object.assign(new Error("Sharing violation"), { code: "EPERM" });
    rename(from, to);
  });
  try {
    expect((await f.move()).status).toBe(202);
    expect(f.pc.devices.account()).toBe(FROM);
    expect(f.keptRows()).toEqual(f.original);
    expect(f.leaves).toEqual([]);
    expect(f.journal()).toBe(true);
  } finally { locked.mockRestore(); }
  await journalGone(f.pc.stateDir);
  expect(f.pc.devices.account()).toBe(INTO);
  expect(f.keptRows()).toEqual(f.original);
});

test.skipIf(process.platform !== "win32")("a Windows read handle delays the binding switch without losing rows", async () => {
  const f = await fixture();
  await f.ready();
  const command = "$f=[IO.File]::Open($env:OVIS_MOVE_TEST_FILE,'Open','Read','Read'); [Console]::WriteLine('held'); [Console]::ReadLine(); $f.Dispose()";
  const child = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command], {
    env: { ...process.env, OVIS_MOVE_TEST_FILE: join(f.pc.stateDir, "account-pc.json") }, stdin: "pipe", stdout: "pipe", stderr: "inherit",
  });
  try {
    const reader = child.stdout.getReader();
    expect(new TextDecoder().decode((await bounded(reader.read())).value).trim()).toBe("held");
    expect((await f.move()).status).toBe(202);
    expect(f.pc.devices.account()).toBe(FROM);
    expect(f.keptRows()).toEqual(f.original);
    expect(f.journal()).toBe(true);
  } finally {
    await child.stdin.end();
    await bounded(child.exited);
  }
  await journalGone(f.pc.stateDir);
  expect(f.pc.devices.account()).toBe(INTO);
  expect(f.keptRows()).toEqual(f.original);
});

test("account move clamps Retry-After seconds and HTTP dates to SERVICE_RETRY_MAX_MS (#5688)", async () => {
  const captureRetryDelay = async (status: 429 | 503, retryAfter: () => string): Promise<number> => {
    const f = await fixture();
    await f.ready();
    f.faults.pass = () => Response.json(
      { error: { code: "rate_limited", message: "Try again later" } },
      { status, headers: { "retry-after": retryAfter() } },
    );
    try {
      using scheduled = spyOn(globalThis, "setTimeout");
      expect((await f.move()).status).toBe(202);
      using cancelled = spyOn(globalThis, "clearTimeout");
      f.pc.app.context.services.accountMove!.stop();
      const retry = cancelled.mock.calls[0]?.[0];
      const index = scheduled.mock.results.findIndex(result => result.value === retry);
      const delay = scheduled.mock.calls[index]?.[1];
      if (typeof delay !== "number") throw new Error("Account move did not schedule a retry");
      return delay;
    } finally {
      f.faults.pass = false;
    }
  };

  expect(await captureRetryDelay(429, () => "999999999")).toBe(SERVICE_RETRY_MAX_MS);
  expect(await captureRetryDelay(503, () => "Fri, 31 Dec 9999 23:59:59 GMT")).toBe(SERVICE_RETRY_MAX_MS);
  expect(await captureRetryDelay(503, () => "12")).toBe(12_000);
  const nearDate = () => new Date(Date.now() + 15_000).toUTCString();
  const nearDelay = await captureRetryDelay(429, nearDate);
  expect(nearDelay).toBeGreaterThanOrEqual(13_000);
  expect(nearDelay).toBeLessThanOrEqual(16_000);
});

test("retryAfterDelayMs clamps seconds and HTTP dates to SERVICE_RETRY_MAX_MS and rejects invalid/past values (#5688)", () => {
  const now = Date.UTC(2026, 11, 8, 17, 0, 0);
  expect(retryAfterDelayMs("12", now)).toBe(12_000);
  expect(retryAfterDelayMs("999999999", now)).toBe(SERVICE_RETRY_MAX_MS);
  expect(retryAfterDelayMs("999999999999", now)).toBe(SERVICE_RETRY_MAX_MS);
  expect(retryAfterDelayMs("Tue, 08 Dec 2026 17:00:25 GMT", now)).toBe(25_000);
  expect(retryAfterDelayMs("Fri, 31 Dec 9999 23:59:59 GMT", now)).toBe(SERVICE_RETRY_MAX_MS);
  for (const bad of [null, "", "0", "-5", "soon", "Mon, 01 Jan 2020 00:00:00 GMT", "Tue, 08 Dec 2026 17:00:00 GMT"]) {
    expect(retryAfterDelayMs(bad, now)).toBeNull();
  }
});
