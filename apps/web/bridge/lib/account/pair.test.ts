import { afterAll, beforeEach, expect, it } from "bun:test";
import { FakeAccountService } from "../../../../../packages/mux/account-service-fake.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { AccountService } from "../../../../../packages/account/service.ts";
import { type AccountSession, type AccountStore, memoryAccountStore, memoryLock, newKey } from "../../../../../packages/account/store.ts";
import type { SavedDevice, ShellDeviceStore } from "../relay/device.ts";
import type { openRelayTransport } from "../relay/transport.ts";
import { forgetPairing, takePendingKey } from "./first.ts";
import { SecurityOfferChangedError } from "../relay/channel.ts";
import { linkThisDevice, PairedAnewError } from "./link.ts";
import { pair } from "./pair.ts";

const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {} } });
afterAll(() => { if (before) Object.defineProperty(globalThis, "localStorage", before); else Reflect.deleteProperty(globalThis, "localStorage"); });

const ACCOUNT = "acct_owner", ORIGIN = "https://account.ovis.sh", { publicKey } = generateKeyPair();
const offer: RelayOffer = { v: 1, server_id: deriveServerId(publicKey), server_public_key: exportPublicKey(publicKey), relay: "wss://relay.ovis.sh", code: "123456", name: "attic" }, marked: RelayOffer = { ...offer, admission: 1 };
const NEW = "0123456789abcdef", OLD = "fedcba9876543210";
let fake: FakeAccountService, accounts: AccountStore, session: AccountSession, rows: Map<string, SavedDevice>, did: string[];

const stored = (id: string): AccountSession => ({ service: ORIGIN, account: ACCOUNT, provider: "github", access_token: fake.issueToken(ACCOUNT, { provider: "github" }), refresh_token: id, expires_at: Date.now() + 3_600_000, sign_in_id: id.repeat(32), signed_in_at: Date.now() });
beforeEach(async () => {
  fake = new FakeAccountService();
  Object.assign(fake, { opensAll: true });
  accounts = memoryAccountStore();
  session = stored("a");
  await accounts.set("session", session);
  [rows, did] = [new Map(), []];
});

const store = {
  update: async (id: string, change: (now: SavedDevice | undefined) => SavedDevice) => { const next = change(rows.get(id)); rows.set(id, next); return next; },
  removeRow: async (id: string, row: string | null, key?: string | null) => { const now = rows.get(id); return now?.device_id === row && (key == null || now.public_spki === key) && rows.delete(id); },
} as unknown as ShellDeviceStore;
/** Pairs with a PC that answers each link with the next of `links`, or refuses the code with `refuses`. */
function pairs(to: RelayOffer, as: AccountSession | null, { links = [200], refuses, breaks = false, meanwhile = async () => {} }: { links?: (number | string | Error)[]; /** The line breaks as the PC has admitted the device. */ breaks?: boolean; refuses?: Error; meanwhile?: () => Promise<void> } = {}, signal = new AbortController().signal) {
  const devices = { ...store, get: async (id: string) => rows.get(id) } as unknown as ShellDeviceStore;
  /** As the PC has it: a connection that paired has proven no key yet, and only one opened with that key brings a device into the account. */
  const open = (async (with_: RelayOffer, options: { accountKey?: Awaited<ReturnType<typeof newKey>>; store: ShellDeviceStore }) => {
    const isPairing = with_.code !== undefined;
    did.push(!isPairing ? "opens by its key" : options.accountKey ? "opens for the account" : "opens");
    if (refuses) throw refuses;
    if (isPairing) {
      // as getDevice and AUTH_OK do it (packages/mux)
      const key = await options.store.get(to.server_id) ?? options.accountKey ?? await newKey();
      await options.store.update(to.server_id, (now) => {
        if (now && now.public_spki !== key.public_spki) throw new MuxProtocolError("auth_changed", "Stored relay identity changed during authentication");
        return { server_id: to.server_id, server_public_key: to.server_public_key, relay: to.relay, device_id: NEW, private_key: key.private_key, public_spki: key.public_spki, label: "Phone" };
      });
      if (breaks) throw new MuxProtocolError("internal_error", "Relay socket closed");
    } else await meanwhile();
    const { device_id: deviceId, public_spki: deviceKey } = rows.get(to.server_id)!;
    return { deviceId, deviceKey, close: () => { did.push("closes"); }, fetch: async (path: string) => {
      did.push(path);
      if (isPairing) return Response.json({ error: { code: "link_not_owner" } }, { status: 403 });
      const answer = links.shift()!;
      if (answer instanceof Error) throw answer;
      return typeof answer === "number" ? Response.json({}, { status: answer }) : Response.json({ error: { code: answer } }, { status: 503, headers: { "retry-after": "0" } });
    } };
  }) as unknown as typeof openRelayTransport;
  const service = new AccountService({ store: accounts, fetch: async (...asked) => { const request = new Request(...asked as [string, RequestInit]); did.push(`${request.method} ${new URL(request.url).pathname}`); return fake.fetch(request); }, lock: memoryLock() });
  return pair(to, as, { service, accounts, devices, label: "Phone", pause: async () => {}, open }, signal, () => { did.push("spent"); });
}

it("pairs with a usual code by a key of this device alone, and asks no account, whoever is signed in", async () => {
  expect(await pairs(offer, session)).toBeNull();
  expect(did).toEqual(["opens", "spent", "closes"]);
  expect(rows.size).toBe(1);
});

it("never opens a PC whose id is not made from the key of the link", async () => {
  const other = exportPublicKey(generateKeyPair().publicKey);
  for (const to of [offer, marked]) expect(await pairs({ ...to, server_public_key: other }, session)).toBe("forged");
  expect(did).toEqual([]);
});

it("uses no code for an account while nobody is signed in, or another than said yes", async () => {
  expect(await pairs(marked, null)).toBe("sign_in");
  await accounts.set("session", stored("b"));
  expect(await pairs(marked, session)).toBe("sign_in");
  expect(did).toEqual([]);
});

it("has the account hold this device and the PC before the code is used, and then joins it", async () => {
  expect(await pairs(marked, session)).toBeNull();
  expect(did.slice(-8)).toEqual([`PUT /v1/pcs/${offer.server_id}`, "POST /v1/admissions", "opens for the account", "spent", "opens by its key", "/api/account/link", "closes", "closes"]);
  const key = (await accounts.get("key"))!;
  expect(fake.quietAdmissions().map(({ key }) => key)).toEqual([key.public_spki]);
  expect(rows.get(offer.server_id)).toMatchObject({ public_spki: key.public_spki, account: ACCOUNT });
});

it("keeps the code where the account does not take it", async () => {
  fake.revokeToken(session.access_token);
  expect(["sign_in", "account"]).toContain((await pairs(marked, session))!);
  expect(did.some((one) => one.startsWith("opens"))).toBe(false);
});

it("asks the PC again while that cannot ask the account, and forgets the pairing where it says no", async () => {
  expect(await pairs(marked, session, { links: ["account_unavailable", 200] })).toBeNull();
  expect(rows.size).toBe(1);
  rows.clear();
  expect(await pairs(marked, session, { links: ["unverified_device"] })).toBe("link");
  expect(rows.size).toBe(0);
});

it("sends no word of the account to the PC once somebody signed out while it was opened", async () => {
  expect(await pairs(marked, session, { meanwhile: () => accounts.set("session", undefined) })).toBe("sign_in");
  expect(did).not.toContain("/api/account/link");
  expect(rows.size).toBe(0);
});

it("says that a code is used up, and nothing where somebody called it off", async () => {
  expect(await pairs(offer, null, { refuses: new MuxProtocolError("auth_failed", "refused") })).toBe("code-expired");
  const over = new AbortController();
  over.abort();
  await expect(pairs(offer, null, { refuses: new MuxProtocolError("auth_failed", "refused") }, over.signal)).rejects.toThrow();
});

/** A pairing of this device with that PC from before. */
async function older(more: Partial<SavedDevice> = {}): Promise<SavedDevice> {
  const key = await newKey(), row = { server_id: offer.server_id, server_public_key: offer.server_public_key, relay: offer.relay, device_id: OLD, private_key: key.private_key, public_spki: key.public_spki, label: "Phone", ...more } as SavedDevice;
  rows.set(offer.server_id, row);
  return row;
}

it("has the pairing from before again where the PC does not take this device into the account, says nothing, or somebody signed out", async () => {
  const row = await older();
  for (const [how, why] of [[{ links: ["unverified_device"] }, "link"], [{ links: [new TypeError("lost")] }, "pc-offline"], [{ meanwhile: () => accounts.set("session", undefined) }, "sign_in"]] as const) {
    expect(await pairs(marked, session, how as Parameters<typeof pairs>[2])).toBe(why);
    expect(rows.get(offer.server_id)).toBe(row);
  }
});

it("keeps the pairing where the answer to the link was lost and there was none before", async () => {
  expect(await pairs(marked, session, { links: [new TypeError("lost")] })).toBe("pc-offline");
  expect(rows.get(offer.server_id)).toMatchObject({ device_id: NEW, public_spki: (await accounts.get("key"))!.public_spki });
});

it("tries the other key of a pairing once, for that very pairing alone", async () => {
  const other = await newKey(), row = await older({ pending_key: other }), opened = { deviceId: OLD, publicSpki: row.public_spki };
  expect(await takePendingKey(offer.server_id, { ...opened, publicSpki: "another" }, store)).toBe(false);
  expect(await takePendingKey(offer.server_id, opened, store)).toBe(true);
  expect(rows.get(offer.server_id)).toMatchObject({ device_id: OLD, public_spki: other.public_spki });
  expect(await takePendingKey(offer.server_id, { deviceId: OLD, publicSpki: other.public_spki }, store)).toBe(false);
});

it("brings a device that had a pairing of its own into the account by the account's key", async () => {
  await older();
  expect(await pairs(marked, session)).toBeNull();
  expect(rows.get(offer.server_id)).toMatchObject({ device_id: NEW, public_spki: (await accounts.get("key"))!.public_spki, account: ACCOUNT });
});

it("has spent the code and gives the pairing from before back where the line breaks as the PC admits this device", async () => {
  const row = await older();
  expect(await pairs(marked, session, { breaks: true })).not.toBeNull();
  expect([did.filter((one) => one === "spent").length, rows.get(offer.server_id) === row]).toEqual([1, true]);
  rows.clear();
  expect(await pairs(marked, session, { breaks: true })).not.toBeNull();
  expect(rows.size).toBe(0);
  // one of this device alone is whole as it is
  expect(await pairs(offer, null, { breaks: true })).not.toBeNull();
  expect([did.filter((one) => one === "spent").length, rows.size]).toEqual([3, 1]);
});

it("links nothing that was forgotten meanwhile", async () => {
  const device = await older();
  rows.clear();
  await expect(linkThisDevice({ fetch: async (path) => { did.push(path); return Response.json({}); }, device, key: await accounts.key(), account: ACCOUNT, store })).rejects.toBeInstanceOf(PairedAnewError);
  expect([rows.size, did]).toEqual([0, []]);
});

it("leaves a pairing that another page made meanwhile as it is", async () => {
  let newer: SavedDevice | undefined;
  expect(await pairs(marked, session, { links: ["unverified_device"], meanwhile: async () => { newer = await older(); } })).toBe("link");
  expect(rows.get(offer.server_id)).toBe(newer!);
  expect(did).not.toContain("/api/account/link");
  expect(await forgetPairing(offer.server_id, { deviceId: NEW, publicSpki: "x" }, null, store)).toBe(false);
  expect(rows.get(offer.server_id)).toBe(newer!);
  expect(await forgetPairing(offer.server_id, { deviceId: OLD, publicSpki: newer!.public_spki }, null, store)).toBe(true);
});

it("tells apart who changed the security offer, spends no code and keeps the pairing from before", async () => {
  const row = await older();
  for (const path of ["relay", "network"] as const) for (const [to, as] of [[offer, null], [marked, session]] as const) {
    expect(await pairs(to, as, { refuses: new SecurityOfferChangedError(path) })).toBe(`blocked-${path}`);
    expect([did.includes("spent"), rows.get(offer.server_id) === row]).toEqual([false, true]);
  }
});
