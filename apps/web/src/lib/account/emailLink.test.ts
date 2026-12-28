import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { FakeAccountService, WEB_REDIRECT } from "../../../../../packages/mux/account-service-fake.ts";
import { setup } from "../relay/accountController.methods.test-helpers.ts";
import { openPage } from "../page.fixture.ts";
import { currentLanguage, setCurrentLanguage } from "../i18n.ts";
import { nativeSignIn } from "../../../../../next/bridge/lib/account/native.ts";
import { AccountService } from "../../../../../packages/account/service.ts";
import { beginSignIn, finishSignIn, signInReturn } from "../../../../../packages/account/signin.ts";
import { memoryAccountStore, memoryLock, type AccountProvider, type AccountStore } from "../../../../../packages/account/store.ts";

const SERVICE = "https://account.example";

/** A service with email linking on: the GitHub-made account `acct_made` holds the verified email a new Google or Apple sign-in has. */
function world({ emailLink = true as boolean | null } = {}) {
  let now = Date.parse("2026-11-20T12:00:00Z");
  const fake = new FakeAccountService(() => now);
  fake.emailLink = emailLink;
  fake.signInAs("github", "acct_made");
  fake.signInAs("google", "acct_new");
  fake.emailHolders = { google: "acct_made", apple: "acct_made" };
  fake.emailHints = { acct_made: "d***@example.com" };
  const starts: Record<string, unknown>[] = [];
  const grants: Record<string, unknown>[] = [];
  const fetch = async (input: Request | string | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    if (request.method === "POST" && path.endsWith("/device")) starts.push(await request.clone().json() as Record<string, unknown>);
    if (request.method === "POST" && path === "/v1/token") grants.push(await request.clone().json() as Record<string, unknown>);
    return fake.fetch(request);
  };
  const redirect = async (provider: AccountProvider, store: AccountStore, options: Partial<Parameters<typeof beginSignIn>[1]> = {}) => {
    const start = await beginSignIn(provider, { store, service: SERVICE, redirectUri: WEB_REDIRECT, ...options } as Parameters<typeof beginSignIn>[1]);
    const returned = signInReturn(new URL((await fake.fetch(start)).headers.get("location") ?? "").hash);
    if (returned === null) throw new Error("no sign-in came back");
    return { start: new URL(start), finish: () => finishSignIn(returned, { store, fetch }) };
  };
  const signIn = async (provider: AccountProvider, store = memoryAccountStore()) => {
    const session = await (await redirect(provider, store)).finish();
    return { session, store, service: new AccountService({ store, fetch, lock: memoryLock(), now: () => now }) };
  };
  return { fake, fetch, starts, grants, redirect, signIn, advance: (ms: number) => { now += ms; }, now: () => now };
}

describe("the hosted app's sign-in", () => {
  // the errors it reads are the English text
  let language = currentLanguage();
  beforeEach(() => { language = currentLanguage(); setCurrentLanguage("en"); });
  afterEach(() => { setCurrentLanguage(language); });

  it("says the email could not be checked, as a sign-in to try again", async () => {
    const browser = openPage(WEB_REDIRECT);
    try {
      const fixture = await setup();
      await fixture.store.set("session", undefined);
      fixture.fake.emailLink = true;
      fixture.fake.emailUnavailable.add("google");
      const opened = Promise.withResolvers<string>();
      const first = fixture.controller(opened.resolve);
      const second = fixture.controller();
      try {
        first.signIn("google");
        const back = await fixture.callback(await opened.promise);
        await second.load(signInReturn(back));
        expect(second.state).toMatchObject({ kind: "signed-out", error: "Could not check your email. Try again." });
      } finally {
        first.dispose();
        second.dispose();
      }
    } finally {
      await browser.close();
    }
  });

  it("asks a first sign-in to be linked by email and names no create", async () => {
    const browser = openPage(WEB_REDIRECT);
    try {
      const fixture = await setup();
      await fixture.store.set("session", undefined);
      const opened = Promise.withResolvers<string>();
      const controller = fixture.controller(opened.resolve);
      try {
        controller.signIn("google");
        const start = new URL(await opened.promise);
        expect(start.searchParams.get("link")).toBe("auto");
        expect(start.searchParams.has("create")).toBe(false);
      } finally {
        controller.dispose();
      }
    } finally {
      await browser.close();
    }
  });

  it.each(["error=existing_account&existing_provider=github", "error=no_account"])("ends as a cancelled sign-in when an older service answers %s", async (answer) => {
    const browser = openPage(WEB_REDIRECT);
    try {
      const fixture = await setup();
      await fixture.store.set("session", undefined);
      const opened = Promise.withResolvers<string>();
      const first = fixture.controller(opened.resolve);
      const second = fixture.controller();
      try {
        first.signIn("google");
        const state = new URL(await opened.promise).searchParams.get("state");
        await second.load(signInReturn(`#${answer}&state=${state}`));
        expect(second.state).toMatchObject({ kind: "signed-out", error: "The sign-in was cancelled.", provider: "google" });
        expect(await fixture.store.get("pending")).toEqual({});
        expect(await fixture.store.get("session")).toBeUndefined();
      } finally {
        first.dispose();
        second.dispose();
      }
    } finally {
      await browser.close();
    }
  });
});

describe("Sign in with Apple in the iOS app", () => {
  const capacitor = Object.getOwnPropertyDescriptor(globalThis, "Capacitor");
  afterEach(() => {
    if (capacitor === undefined) Reflect.deleteProperty(globalThis, "Capacitor");
    else Object.defineProperty(globalThis, "Capacitor", capacitor);
  });

  it("asks the grant to be linked and names no email: the service reads it from the signed token", async () => {
    const { fake, fetch, grants, signIn } = world();
    await signIn("github");
    grants.length = 0;
    Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: {
      isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [{ name: "OvisAuth" }],
      nativePromise: async (_plugin: string, _method: string, { nonce }: { nonce: string }) => ({ idToken: fake.appleIdToken("acct_apple", nonce) }),
    } });
    const send = spyOn(globalThis, "fetch").mockImplementation(Object.assign(fetch, { preconnect: () => {} }));
    try {
      const session = await nativeSignIn("apple", { store: memoryAccountStore(), service: SERVICE });
      expect(grants).toEqual([{ grant_type: "apple_id_token", id_token: expect.any(String), nonce: expect.any(String), link: "auto" }]);
      expect(session).toMatchObject({ account: "acct_made", provider: "apple" });
    } finally { send.mockRestore(); }
  });

  it("keeps Apple as a way in of the account it made, which a later sign-in by the same email joins", async () => {
    const { fake, fetch, signIn } = world();
    fake.emailHolders = { google: "acct_apple" };
    Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: {
      isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [{ name: "OvisAuth" }],
      nativePromise: async (_plugin: string, _method: string, { nonce }: { nonce: string }) => ({ idToken: fake.appleIdToken("acct_apple", nonce) }),
    } });
    const send = spyOn(globalThis, "fetch").mockImplementation(Object.assign(fetch, { preconnect: () => {} }));
    try {
      expect(await nativeSignIn("apple", { store: memoryAccountStore(), service: SERVICE })).toMatchObject({ account: "acct_apple", provider: "apple" });
    } finally { send.mockRestore(); }
    expect((await signIn("google")).session).toMatchObject({ account: "acct_apple", provider: "google" });
  });
});
