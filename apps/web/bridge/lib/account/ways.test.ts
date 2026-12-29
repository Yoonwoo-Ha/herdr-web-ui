import { beforeEach, expect, it } from "bun:test";
import { FakeAccountService, WEB_REDIRECT } from "../../../../../packages/mux/account-service-fake.ts";
import { AccountService } from "../../../../../packages/account/service.ts";
import { signInReturn, takePendingSignIn } from "../../../../../packages/account/signin.ts";
import { type AccountSession, type AccountStore, memoryAccountStore, memoryLock } from "../../../../../packages/account/store.ts";
import { addEnds, addLeaves } from "./ways.ts";

const ACCOUNT = "acct_owner", ORIGIN = "https://account.example", MINUTE = 60_000;
let now: number, fake: FakeAccountService, store: AccountStore, service: AccountService, session: AccountSession;
const signIn = async (account = ACCOUNT, id = "b".repeat(32)): Promise<void> => {
  session = { service: ORIGIN, account, provider: "github", access_token: fake.issueToken(account, { provider: "github" }), refresh_token: id, expires_at: now + 60 * MINUTE, sign_in_id: id, signed_in_at: now };
  await store.set("session", session);
};
beforeEach(async () => {
  now = Date.now();
  fake = new FakeAccountService(() => now);
  store = memoryAccountStore();
  service = new AccountService({ store, fetch: fake.fetch, lock: memoryLock(), now: () => now });
  await signIn();
});
const mine = (): AccountService => service.forSignIn(session), ways = async (): Promise<string[]> => (await service.identities()).identities.map(({ provider }) => provider).sort();
const leaves = (): Promise<string> => addLeaves(mine(), store, session, "google", WEB_REDIRECT, "a".repeat(32));
/** The browser goes there, signs in and is sent back. */
const comesBack = async (url: string): Promise<{ pending: NonNullable<Awaited<ReturnType<typeof takePendingSignIn>>>; returned: NonNullable<ReturnType<typeof signInReturn>> }> => {
  const returned = signInReturn(new URL((await fake.fetch(url)).headers.get("location")!).hash)!;
  return { pending: (await takePendingSignIn(store, returned.state))!, returned };
};

it("adds another way to the very account that asked for it, and this device stays signed in to that", async () => {
  fake.signInAs("google", "acct_new");
  const { pending, returned } = await comesBack(await leaves());
  expect(pending.pc).toBe("a".repeat(32));
  await addEnds(service, store, pending, returned, fake.fetch);
  expect((await store.get("session"))?.account).toBe(ACCOUNT);
  expect(await ways()).toContain("google");
});

it("gives it to nobody who signed in here while the browser was away", async () => {
  fake.signInAs("google", "acct_new");
  const { pending, returned } = await comesBack(await leaves());
  await signIn("acct_other", "d".repeat(32));
  await expect(addEnds(service, store, pending, returned, fake.fetch)).rejects.toThrow();
  expect((await store.get("session"))?.account).toBe("acct_other");
  expect(await ways()).not.toContain("google");
});

it("begins nothing with a sign-in that is too old for it, and leaves nothing that waits", async () => {
  now += 11 * MINUTE;
  await expect(leaves()).rejects.toMatchObject({ code: "reauth_required" });
  expect(await store.get("pending")).toBeUndefined();
});

it("stands in no address but the provider's, and its answer counts once", async () => {
  fake.signInAs("google", "acct_new");
  const url = new URL(await leaves());
  expect(url.origin).toBe(ORIGIN);
  expect(url.href).not.toContain(session.access_token);
  const { returned } = await comesBack(url.href);
  expect(await takePendingSignIn(store, returned.state)).toBeUndefined();
});
