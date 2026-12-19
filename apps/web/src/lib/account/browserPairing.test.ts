import { expect, it } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { AccountService } from "../../../../../packages/account/service.ts";
import { SignedOutError, type DirectoryPc } from "../../../../../packages/account/service-wire.ts";
import { memoryAccountStore, newKey, type AccountSession } from "../../../../../packages/account/store.ts";
import { generateKeyPair, exportPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import type { RelayChannel, RelayChannelOptions } from "../relay/channel.ts";
import type { RelayTransport } from "../relay/transport.ts";
import { browserPairTarget, pairMatches, requestBrowserPair } from "./browserPairing.ts";
import { myPcs } from "./myPcs.ts";
import { browserCandidates, browserPcOpen } from "./browserPcs.ts";
import { openPage } from "../page.fixture.ts";

const serverKey = generateKeyPair().publicKey;
const id = deriveServerId(serverKey);
const owner = { account: "acct", sign_in_id: "browser" };
const now = new Date().toISOString();
const entry: DirectoryPc = { server_id: id, label: "Office", relay: "wss://relay.ovis.sh", added_at: now,
  public_key: bytesToHex(serverKey), last_seen_at: now, admitted_at: now };
const session: AccountSession = { ...owner, provider: "github", service: "https://account.test",
  access_token: "fixture", refresh_token: "fixture", expires_at: Date.now() + 3600_000 };
const pc = myPcs([entry], [], { now: Date.now() })[0]!;
const target = browserPairTarget(pc)!;
const paired = () => browserCandidates([pc], [], "own", owner.account, owner.sign_in_id, [],
  new Map([[id, { added_at: now, device_id: "1234" }]]));

async function fixture() {
  const store = memoryAccountStore();
  await store.set("session", session);
  let entries = [entry];
  let posts = 0;
  const service = new AccountService({ store, fetch: async input => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path === "/v1/pcs") return Response.json({ pcs: entries });
    if (path === "/v1/admissions") { posts++; return Response.json({}); }
    if (path === "/v1/signout") return new Response(null, { status: 204 });
    throw new Error("unexpected account call");
  } });
  const run = async (onCompare: () => Promise<void>, signal = new AbortController().signal) => {
    const page = openPage();
    try {
      await requestBrowserPair(target, owner, store, signal, () => {}, service, async (offer, options?: RelayChannelOptions) => {
        expect(options?.intent).toBe("account");
        await options!.compare!("123456");
        await onCompare();
        return { device: { ...offer, ...options!.accountKey, device_id: "1234" }, close() {} } as unknown as RelayChannel;
      });
    } finally { await page.close(); }
  };
  return { store, service, run, posts: () => posts, list: (next: DirectoryPc[]) => { entries = next; } };
}

it("requires a completed listing and refuses a changed target before asking for approval", async () => {
  const f = await fixture();
  expect(browserPairTarget(myPcs([{ ...entry, last_seen_at: null }], [], { now: Date.now() })[0]!)).toBeUndefined();
  f.list([{ ...entry, public_key: bytesToHex(generateKeyPair().publicKey) }]);
  await expect(f.run(async () => {})).rejects.toThrow("listing changed");
  expect(f.posts()).toBe(0);
  expect(await f.store.get("browser_pairs")).toBeUndefined();
});

it("a late approval is discarded on cancel, sign-in replacement or unlisting", async () => {
  for (const why of ["cancel", "sign-in", "unlist"]) {
    const f = await fixture();
    const abort = new AbortController();
    await expect(f.run(async () => {
      if (why === "cancel") abort.abort();
      if (why === "sign-in") await f.store.set("session", { ...session, sign_in_id: "other" });
      if (why === "unlist") f.list([]);
    }, abort.signal)).rejects.toThrow();
    expect(f.posts()).toBe(1);
    expect(await f.store.get("browser_pairs")).toBeUndefined();
  }
});

it("a device-code pairing belongs only to the approved PC and sign-in, and sign-out removes it", async () => {
  const f = await fixture();
  await f.run(async () => {});
  const pair = (await f.store.get("browser_pairs"))!.devices[id]!;
  expect(pair.key.private_key.extractable).toBe(false);
  expect(pairMatches(pair, target)).toBe(true);
  expect(pairMatches(pair, { ...target, addedAt: "relisted" })).toBe(false);
  expect(await f.store.get("signin_key")).toBeUndefined();
  const candidates = paired();
  expect(candidates).toHaveLength(1);
  expect(candidates[0]!.browser?.serverPublicKey).toBe(exportPublicKey(serverKey));
  await f.service.signOut();
  expect(await f.store.get("browser_pairs")).toBeUndefined();
  const open = browserPcOpen(f.store, async () => { throw new Error("unexpected open"); });
  await expect(open(id, new AbortController().signal, () => {}, candidates[0]!)).rejects.toBeInstanceOf(SignedOutError);
});

it.each(["login", "link"])("installing a new sign-in via %s clears the previous browser pairings", async way => {
  const f = await fixture();
  await f.store.set("browser_pairs", { ...owner, devices: { [id]: { server_public_key: exportPublicKey(serverKey),
    added_at: now, device_id: "1234", key: await newKey() } } });
  const generation = await AccountService.signInGeneration(f.store);
  const next = { ...session, sign_in_id: "other", sign_in_generation: generation, refresh_token: "other" };
  if (way === "link") await f.service.installMethodLink({ session, generation }, next);
  else expect(await AccountService.storeSignIn(f.store, next)).toBe(true);
  expect(await f.store.get("browser_pairs")).toBeUndefined();
});

it.each(["auth_revoked", "auth_failed", "timeout", "auth_changed", "internal_error"] as const)(
  "an initial %s only forgets a definitively refused PC", async code => {
    const f = await fixture();
    await f.run(async () => {});
    const pair = (await f.store.get("browser_pairs"))!.devices[id]!;
    await f.store.set("browser_pairs", { ...owner, devices: { [id]: pair, other: { ...pair, device_id: "other" } } });
    const error = new MuxProtocolError(code, code);
    const open = browserPcOpen(f.store, async () => { throw error; });
    const page = openPage();
    try {
      await expect(open(id, new AbortController().signal, () => {}, paired()[0]!)).rejects.toBe(error);
      const devices = (await f.store.get("browser_pairs"))!.devices;
      expect(devices.other?.device_id).toBe("other");
      expect(devices[id]).toBe(code === "auth_revoked" || code === "auth_failed" ? undefined : pair);
      expect(f.posts()).toBe(1);
    } finally { await page.close(); }
  });

it.each(["current", "new key", "new login"])("a live revocation only drops its own browser key (%s)", async which => {
  const f = await fixture();
  await f.run(async () => {});
  const pair = (await f.store.get("browser_pairs"))!.devices[id]!;
  let fail!: (error: Error) => void;
  const open = browserPcOpen(f.store, async (_offer, options) => {
    fail = options!.onFatal!;
    return {} as RelayTransport;
  });
  const page = openPage();
  try {
    let failure: Error | undefined;
    await open(id, new AbortController().signal, error => { failure = error; }, paired()[0]!);
    if (which === "new key") await f.store.set("browser_pairs", { ...owner, devices: { [id]: { ...pair, key: await newKey() } } });
    if (which === "new login") {
      await f.store.set("session", { ...session, sign_in_id: "new" });
      await f.store.set("browser_pairs", { ...owner, sign_in_id: "new", devices: { [id]: pair } });
    }
    const before = await f.store.get("browser_pairs");
    const error = new MuxProtocolError("auth_revoked", "revoked");
    fail(error);
    expect(failure).toBe(error);
    expect(await f.store.get("browser_pairs")).toBe(which === "current" ? undefined : before);
    expect(f.posts()).toBe(1);
  } finally { await page.close(); }
});
