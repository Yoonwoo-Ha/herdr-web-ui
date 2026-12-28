import { expect, it } from "bun:test";
import { FakeAccountService, WEB_REDIRECT } from "../../../../../packages/mux/account-service-fake.ts";
import { beginSignIn, finishOwnSignIn } from "../../../../../packages/account/signin.ts";
import { memoryAccountStore } from "../../../../../packages/account/store.ts";
import { holdingSessionStore } from "../../../../../next/bridge/lib/account/heldSignIn.ts";

it("leaves the word that a sign-in is over where a new one is called off", async () => {
  const fake = new FakeAccountService(), store = memoryAccountStore(), over = { account: "acct_1", sign_in_id: "one" };
  fake.signInAs("github", "acct_1");
  await store.set("ended_signin", over);
  const held = holdingSessionStore(store), url = await beginSignIn("github", { store: held, service: "https://account.example", redirectUri: WEB_REDIRECT });
  await finishOwnSignIn(url, new URL((await fake.fetch(url)).headers.get("location") ?? "").hash, { store: held, fetch: fake.fetch });
  expect([await store.get("session"), await store.get("ended_signin")]).toEqual([undefined, over]);
});
