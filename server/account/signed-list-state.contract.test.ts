/**
 * A PC that an Ovis from 0.5.10 to 0.5.13 left pinned to its account's signed list, or removed by it (`account-pc.json`
 * `v: 2`): this Ovis follows no list, so it never goes by the account service's word for that binding. It fails closed,
 * with Step 2 on or off here, and only this PC itself gets in.
 */
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bounded, relayConnection, relayFixture } from "../relay/test-helpers.ts";
import { ADMISSION_FILE } from "./admission-order.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";
import { PcAccountState, signedListOnDisk } from "./pc-binding.ts";

const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0).reverse()) close(); });

const LIST = "ab".repeat(32);

type PcFile = { gen: number; next_admit: number; binding: { bind_id: string } | null; clears: unknown[] };

async function leftByAnOlderOvis(rewrite: (file: PcFile, serverId: string) => object) {
  const pc = await createListedPc((close) => closes.push(close));
  const sanity = await relayConnection(pc.fixture, { serverId: pc.serverId });
  expect(await sanity.auth(pc.member)).toMatchObject({ role: "drive" });
  pc.fixture.app.stop();
  const path = join(pc.fixture.stateDir, ADMISSION_FILE);
  writeFileSync(path, JSON.stringify(rewrite(JSON.parse(readFileSync(path, "utf8")) as PcFile, pc.serverId)), { mode: 0o600 });
  return pc;
}

const pinned = (file: PcFile) => ({ ...file, v: 2, gen: file.gen + 1, binding: { ...file.binding, list: LIST } });

async function signInFails(fixture: ReturnType<typeof relayFixture>, serverId: string, device: { id: string; keys: CryptoKeyPair; publicKey: string }) {
  const link = await relayConnection(fixture, { serverId });
  return await link.auth(device).then(() => "auth_ok", async () => await bounded(link.serverError));
}

test("a PC pinned to its account's list by an older Ovis fails closed: it says why, and lets no device of the account in", async () => {
  const pc = await leftByAnOlderOvis(pinned);
  const dir = pc.fixture.stateDir;
  expect(signedListOnDisk(dir)).toBe(true);
  expect(PcAccountState.open(dir).strict).toContain("signed list");
  const again = relayFixture(false, { stateDir: dir, accountOpensAll: true, accountService: { url: "https://account.test", fetch: pc.service.fetch } });
  closes.push(() => again.app.stop());
  const { devices } = again.app.context.services;
  expect(devices.failsClosed).toBe(true);
  expect(devices.accountError).toContain("signed list");
  expect(await signInFails(again, pc.serverId, pc.member)).toBe("auth_failed");
  expect(await signInFails(again, pc.serverId, pc.device)).toBe("auth_failed");
});

test("started with Step 2 turned off here, such a PC reads its account file all the same and fails closed", async () => {
  const pc = await leftByAnOlderOvis(pinned);
  const off = relayFixture(false, { stateDir: pc.fixture.stateDir, accountOpensAll: false, accountService: { url: "https://account.test", fetch: pc.service.fetch } });
  closes.push(() => off.app.stop());
  const { devices } = off.app.context.services;
  expect(devices.opensAll()).toBe(true);
  expect(devices.failsClosed).toBe(true);
  expect(await signInFails(off, pc.serverId, pc.member)).toBe("auth_failed");
});

test("a running server whose account file an older Ovis on this PC rewrites to v 2 fails closed at the next sign-in", async () => {
  const pc = await createListedPc((close) => closes.push(close));
  const before = await relayConnection(pc.fixture, { serverId: pc.serverId });
  expect(await before.auth(pc.member)).toMatchObject({ role: "drive" });
  const path = join(pc.fixture.stateDir, ADMISSION_FILE);
  writeFileSync(path, JSON.stringify(pinned(JSON.parse(readFileSync(path, "utf8")) as PcFile)), { mode: 0o600 });
  expect(await signInFails(pc.fixture, pc.serverId, pc.member)).toBe("auth_failed");
  expect(await signInFails(pc.fixture, pc.serverId, pc.device)).toBe("auth_failed");
  const { devices } = pc.fixture.app.context.services;
  expect(devices.failsClosed).toBe(true);
  expect(devices.accountError).toContain("signed list");
  // nothing of this server's is written over what the older Ovis wrote
  expect(signedListOnDisk(pc.fixture.stateDir)).toBe(true);
});

test("such a PC's own window is told why it lets nobody in, and no other caller is", async () => {
  const pc = await leftByAnOlderOvis(pinned);
  const again = relayFixture(false, { stateDir: pc.fixture.stateDir, token: "own-window", accountOpensAll: true, accountService: { url: "https://account.test", fetch: pc.service.fetch } });
  closes.push(() => again.app.stop());
  const status = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${again.app.port}/api/account/status`, { headers: { authorization: "Bearer own-window", ...headers } });
  const own = await status({});
  expect(own.status).toBe(403);
  expect(await own.json()).toMatchObject({ error: { code: "strict", reason: expect.stringContaining("signed list") } });
  const other = await status({ "x-forwarded-for": "100.64.0.9" });
  expect(other.status).toBe(403);
  const told = await other.json() as { error: { code: string; reason?: string } };
  expect(told.error.code).toBe("strict");
  expect(told.error.reason).toBeUndefined();
});

test("a PC its account's list removed (no binding left, a removal kept) fails closed too", async () => {
  const pc = await leftByAnOlderOvis((file, serverId) => ({ ...file, v: 2, gen: file.gen + 1, binding: null,
    clears: [...file.clears, { bind_id: file.binding!.bind_id, reason: "unlisted", by: "list", admits: file.next_admit, removed_as: { account: ACCOUNT, server_id: serverId } }] }));
  const again = relayFixture(false, { stateDir: pc.fixture.stateDir, accountOpensAll: false, accountService: { url: "https://account.test", fetch: pc.service.fetch } });
  closes.push(() => again.app.stop());
  expect(again.app.context.services.devices.failsClosed).toBe(true);
  expect(await signInFails(again, pc.serverId, pc.member)).toBe("auth_failed");
});
