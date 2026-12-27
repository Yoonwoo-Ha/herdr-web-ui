import { FakeAccountService, WEB_REDIRECT } from "../../../../../packages/mux/account-service-fake.ts";
import { AccountService } from "../../../../../packages/account/service.ts";
import { beginSignIn, finishOwnSignIn } from "../../../../../packages/account/signin.ts";
import { memoryAccountStore, type AccountProvider } from "../../../../../packages/account/store.ts";
import { createAccountController } from "./accountController.ts";
import type { ShellDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";

export const SERVICE = "https://account.example";
export const noDevices: ShellDeviceStore = {
  async get() { return undefined; }, async list() { return []; }, async remove() {}, async removeRow() { return false; },
  async update(_id, change) { return change(undefined); },
};

/** `intercept`: what a test does with one request to the account service before (or instead of) answering it. */
export async function setup(now: () => number = Date.now, accessTokenTtlS?: number, intercept?: (path: string, answer: () => Promise<Response>) => Promise<Response>) {
  const fake = new FakeAccountService(now, accessTokenTtlS);
  fake.signInAs("github", "acct_1");
  const store = memoryAccountStore();
  const service = new AccountService({ store, fetch: fake.fetch });
  const accountFetch: typeof fake.fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (intercept !== undefined) return intercept(path, () => answer(request, path, input, init));
    return answer(request, path, input, init);
  };
  const answer = async (request: Request, path: string, input: Parameters<typeof fake.fetch>[0], init: Parameters<typeof fake.fetch>[1]): Promise<Response> => {
    if (path === "/v1/devices/challenge") return Response.json({ challenge_id: "challenge-1", challenge: "device-key" });
    if (path === "/v1/devices") {
      const { key } = await request.json();
      const token = request.headers.get("authorization")?.slice("Bearer ".length);
      if (typeof key !== "string" || token === undefined) throw new Error("missing key proof");
      return Response.json({ no: fake.registerSessionKey(token, key, "Test phone"), key });
    }
    return fake.fetch(input, init);
  };
  const callback = async (url: string) => new URL((await fake.fetch(url)).headers.get("location") ?? "").hash;
  const signIn = async (provider: AccountProvider) => {
    const url = await beginSignIn(provider, { store, service: SERVICE, redirectUri: WEB_REDIRECT });
    return finishOwnSignIn(url, await callback(url), { store, fetch: fake.fetch });
  };
  const before = await signIn("github");
  const controller = (openSignIn?: (url: string) => void, changed: () => Promise<void> = async () => {}) => createAccountController({
    container: Object.create(null), entryUrl: WEB_REDIRECT, label: "Test phone", store: noDevices, accountStore: store,
    accountService: SERVICE, accountFetch, renderApp: () => ({ render() {}, unmount() {} }),
    ...(openSignIn ? { openSignIn } : {}),
  }, { active: () => false, changed, outdated: () => new Set() });
  return { fake, store, service, before, controller, signIn, callback };
}
