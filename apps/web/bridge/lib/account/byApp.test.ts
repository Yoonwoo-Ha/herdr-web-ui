import { expect, it } from "bun:test";
import { FakeAccountService } from "../../../../../packages/mux/account-service-fake.ts";
import { memoryAccountStore } from "../../../../../packages/account/store.ts";
import { appSignIn } from "./byApp.ts";

const RETURNS = "http://127.0.0.1:41234/callback", service = "https://account.example";

it("signs in by the browser of the system, and finishes here with what that came back with", async () => {
  const fake = new FakeAccountService(), store = memoryAccountStore(), opened: URL[] = [];
  fake.signInAs("github", "acct_1");
  const by = { returns: async () => RETURNS, open: async (page: string) => { opened.push(new URL(page)); const back = new URL((await fake.fetch(page)).headers.get("location")!); return (back.hash || back.search).slice(1); }, end: () => {} };
  const made = await appSignIn("github", { by, store, service, fetch: fake.fetch });
  expect([made.account, (await store.get("session"))?.account]).toEqual(["acct_1", "acct_1"]);
  expect([opened.length, opened[0]!.origin, opened[0]!.searchParams.get("redirect_uri")]).toEqual([1, service, RETURNS]);
  // the code alone comes back by the address, and never what it is traded with
  expect(opened[0]!.href).not.toContain("verifier=");
});

it("ends the wait where somebody calls it off, and leaves nothing that a late return could finish", async () => {
  const store = memoryAccountStore(), over = new AbortController(), told: string[] = [];
  let fails: (error: Error) => void = () => {};
  const by = { returns: async () => RETURNS, open: () => new Promise<string>((_, failed) => { fails = failed; told.push("opened"); over.abort(); }), end: () => { told.push("ended"); fails(new Error("The sign-in was called off")); } };
  await expect(appSignIn("google", { by, store, service, signal: over.signal })).rejects.toThrow("called off");
  expect([told, Object.keys(await store.get("pending") ?? {}), await store.get("session")]).toEqual([["opened", "ended"], [], undefined]);
});

it("takes no return of another sign-in", async () => {
  const store = memoryAccountStore(), by = { returns: async () => RETURNS, open: async () => "state=other&code=c", end: () => {} };
  await expect(appSignIn("github", { by, store, service, fetch: () => Promise.reject(new Error("nobody is asked")) })).rejects.toThrow("not for the sign-in");
});
