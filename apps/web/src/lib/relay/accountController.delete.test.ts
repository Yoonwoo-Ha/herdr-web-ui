import { setShellRoute } from "./shellRoute.ts";
import { createShellTestPage } from "./shell.fixture.ts";
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import type { ReactElement } from "react";

import { FakeAccountService } from "../../../../../packages/mux/account-service-fake.ts";
import { exportPublicKey, generateKeyPair, importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { RelayShell, type RelayShellProps } from "../../components/RelayShell.tsx";
import { AccountService } from "../../../../../packages/account/service.ts";
import { signInKey, trySignInKey } from "../account/signInKey.ts";
import { memoryAccountStore } from "../../../../../packages/account/store.ts";
import type { ShellDeviceStore } from "./device.ts";
import { ADMISSION_WAIT_MS, FRESH_KEY_WAIT_MS } from "./accountController.ts";
import { mountRelayShell, type RelayShellMount } from "./shell.tsx";
import { shellAccountActions } from "../account/hostedSignIn.ts";

const SERVICE = "https://account.ovis.sh";
const ACCOUNT = "acct-test";

async function until(holds: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 10_000; turn++) { if (holds()) return; await Promise.resolve(); }
  throw new Error(`gave up waiting for ${what}`);
}

describe("deleting the account from the hosted shell", () => {
  let browser: ReturnType<typeof createShellTestPage>;
  let rendered: ReactElement[];
  beforeEach(() => { browser = createShellTestPage(); rendered = []; drew = undefined; });
  afterEach(() => { browser.dispose(); });

  const noDevices: ShellDeviceStore = {
    async get() { return undefined; }, async list() { return []; }, async remove() {}, async removeRow() { return false; },
    async update(_serverId, change) { return change(undefined); },
  };
  const shellProps = (element: ReactElement): RelayShellProps => {
    let node = element;
    while (node.type !== RelayShell) node = (node.props as { children: ReactElement }).children;
    return node.props as RelayShellProps;
  };
  const last = (): RelayShellProps => shellProps(rendered.at(-1)!);
  const accountView = () => { const { state } = last(); return state.kind === "list" || state.kind === "empty" ? state.account ?? null : null; };
  // each shell draws into the list of the test that mounted it: a shell whose work outlives its test (a key registration
  // ending late) never lands in a later test's list, where last() would hand that test the earlier shell
  let drew: (() => void) | undefined;
  const root = () => { const mine = rendered; return { render(element: ReactElement) { mine.push(element); if (mine === rendered) drew?.(); }, unmount() {} }; };
  /** The draw after which `holds`: the state itself, never a count of event-loop turns (WebCrypto ends on another thread). */
  const drawnWhen = (holds: () => boolean): Promise<void> => new Promise((resolve) => {
    if (holds()) { resolve(); return; }
    drew = () => { if (holds()) { drew = undefined; resolve(); } };
  });

  function accountShell(accountStore: ReturnType<typeof memoryAccountStore>): RelayShellMount {
    return {
      container: {} as HTMLElement, entryUrl: "https://app.ovis.sh/", shellVersion: "0.0.0-test", label: "Test phone",
      renderApp: () => { throw new Error("the app is not expected here"); },
      createRoot: root,
      open: () => Promise.reject(new Error("no connection is expected here")),
      checkPc: async () => ({ kind: "offline", reason: "relay" }),
      reload: async () => {},
      accountService: SERVICE, accountProviders: ["github", "apple"], accountStore, store: noDevices,
    };
  }

  async function signedInShell(clock: () => number = Date.now, provider: "github" | "apple" = "github", onDelete?: (store: ReturnType<typeof memoryAccountStore>, fake: FakeAccountService) => Promise<void>, beforeDelete?: () => Promise<void>, registerDevices = false) {
    const fake = new FakeAccountService(clock);
    const accountStore = memoryAccountStore();
    await accountStore.set("session", { service: SERVICE, account: ACCOUNT, provider, access_token: fake.issueToken(ACCOUNT), refresh_token: "refresh", expires_at: clock() + 3_600_000 });
    const mount: RelayShellMount = {
      ...accountShell(accountStore),
      accountFetch: async (input, init) => {
        const req = new Request(input, init);
        const path = new URL(req.url).pathname;
        if (registerDevices && path === "/v1/devices/challenge" && req.method === "POST") return Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" });
        if (registerDevices && path === "/v1/devices" && req.method === "POST") {
          const { key } = JSON.parse(String(init?.body)) as { key: string };
          return Response.json({ no: 7, key });
        }
        if (beforeDelete !== undefined && req.method === "DELETE") await beforeDelete();
        const answer = await fake.fetch(input, init);
        if (onDelete !== undefined && req.method === "DELETE") await onDelete(accountStore, fake);
        return answer;
      },
    };
    await mountRelayShell(mount);
    await until(() => accountView()?.kind === "signed-in", "the signed-in front page");
    return { fake, accountStore };
  }

  it("deletes the account at the service, signs this device out and says so", async () => {
    const { fake, accountStore } = await signedInShell();
    void shellAccountActions()?.deleteAccount();
    await until(() => accountView()?.kind === "signed-out", "the signed-out front page");
    expect(fake.deleted(ACCOUNT)).toBe(true);
    expect(accountView()).toEqual({ kind: "signed-out", error: null, notice: "Your account was deleted." });
    expect(await accountStore.get("session")).toBeUndefined();
  });

  it("asks for a fresh sign-in in a browser when this one is over ten minutes old, and deletes nothing", async () => {
    let now = Date.now();
    const { fake, accountStore } = await signedInShell(() => now);
    now += 11 * 60_000;
    void shellAccountActions()?.deleteAccount();
    await until(() => { const view = accountView(); return view?.kind === "signed-in" && view.deleteError !== undefined; }, "the refusal");
    expect(fake.deleted(ACCOUNT)).toBe(false);
    expect(accountView()).toMatchObject({ kind: "signed-in", error: null, deleteError: "To delete your account, sign out, sign in again, then delete it within ten minutes." });
    expect(await accountStore.get("session")).toBeDefined();
  });

  it("deletes only the sign-in on screen: another tab's sign-in to another account meanwhile is left alone", async () => {
    const { fake, accountStore } = await signedInShell();
    const shown = (await accountStore.get("session"))!;
    await accountStore.set("session", { ...shown, account: "acct-two", access_token: fake.issueToken("acct-two"), refresh_token: "refresh-two", sign_in_id: "another-sign-in" });
    const before = fake.requests.length;
    await shellAccountActions()?.deleteAccount();
    expect(fake.requests.slice(before)).not.toContain("DELETE /v1/account");
    expect(fake.deleted("acct-two")).toBe(false);
    expect(accountView()).toMatchObject({ kind: "signed-in", error: null });
    expect((await accountStore.get("session"))?.account).toBe("acct-two");
  });

  it("shows the sign-in that took the deleted one's place while the delete was out, not a signed-out page", async () => {
    const { fake, accountStore } = await signedInShell(Date.now, "github", async (store, service) => {
      const mine = (await store.get("session"))!;
      await store.set("session", { ...mine, account: "acct-two", access_token: service.issueToken("acct-two"), refresh_token: "refresh-two", sign_in_id: "another-sign-in" });
    });
    void shellAccountActions()?.deleteAccount();
    const readAfter = () => fake.requests.slice(fake.requests.indexOf("DELETE /v1/account") + 1).includes("GET /v1/pcs");
    await until(() => fake.deleted(ACCOUNT) && (accountView()?.kind === "signed-out" || (readAfter() && (accountView() as { pcs?: unknown }).pcs != null)), "the delete settled");
    expect(accountView()?.kind).toBe("signed-in");
    expect((await accountStore.get("session"))?.account).toBe("acct-two");
  });

  it("says the previous account was deleted when another tab's sign-in took its place while the delete was out", async () => {
    const { fake } = await signedInShell(Date.now, "github", async (store, service) => {
      const mine = (await store.get("session"))!;
      await store.set("session", { ...mine, account: "acct-two", access_token: service.issueToken("acct-two"), refresh_token: "refresh-two", sign_in_id: "another-sign-in" });
    });
    const said = await shellAccountActions()?.deleteAccount();
    expect(fake.deleted(ACCOUNT)).toBe(true);
    expect(said).toBe("The previous account was deleted. You're now signed in to another account.");
    expect(accountView()).toMatchObject({ kind: "signed-in", deleteError: said });
  });

  it("says nothing was deleted when another tab signed in to another account before the press", async () => {
    const { fake, accountStore } = await signedInShell();
    const shown = (await accountStore.get("session"))!;
    await accountStore.set("session", { ...shown, account: "acct-two", access_token: fake.issueToken("acct-two"), refresh_token: "refresh-two", sign_in_id: "another-sign-in" });
    const said = await shellAccountActions()?.deleteAccount();
    expect([fake.deleted(ACCOUNT), fake.deleted("acct-two")]).toEqual([false, false]);
    expect(said).toBe("Not deleted: you're signed in to another account. Sign in to the account you want to delete.");
    expect(accountView()).toMatchObject({ kind: "signed-in", deleteError: said });
  });

  it("draws the signed-out page when another tab signed out before the press, and sends nothing", async () => {
    const { fake, accountStore } = await signedInShell();
    await accountStore.set("session", undefined);
    const before = fake.requests.length;
    await shellAccountActions()?.deleteAccount();
    expect(fake.requests.slice(before)).not.toContain("DELETE /v1/account");
    expect(accountView()?.kind).toBe("signed-out");
  });

  it("after a delete whose answer was lost, the next press finds the sign-in gone: signed out, saying so, and the key kept", async () => {
    let deletes = 0;
    const { fake, accountStore } = await signedInShell(Date.now, "github", async () => {
      if (++deletes === 1) throw new TypeError("network connection lost");
    });
    const key = (await accountStore.key()).public_spki;
    await shellAccountActions()?.deleteAccount();
    expect(fake.deleted(ACCOUNT)).toBe(true);
    expect(accountView()).toMatchObject({ kind: "signed-in", deleteError: "The account could not be deleted. Try again." });
    await shellAccountActions()?.deleteAccount();
    expect(accountView()).toMatchObject({ kind: "signed-out", error: "Your sign-in ended. Sign in again to see every PC of your account." });
    expect(await accountStore.get("session")).toBeUndefined();
    // a 401 is no proof the account went: the key stays rather than risk a live account's
    expect((await accountStore.key()).public_spki).toBe(key);
  });

  it("keeps the key of an account that still exists: a delete that never left the device, then a sign-out in another tab", async () => {
    let deletes = 0;
    const { fake, accountStore } = await signedInShell(Date.now, "github", undefined, async () => {
      if (++deletes === 1) throw new TypeError("offline");
    });
    const key = (await accountStore.key()).public_spki;
    await shellAccountActions()?.deleteAccount();
    expect(fake.deleted(ACCOUNT)).toBe(false);
    await accountStore.set("session", undefined);
    await shellAccountActions()?.deleteAccount();
    expect(fake.deleted(ACCOUNT)).toBe(false);
    expect(accountView()).toMatchObject({ kind: "signed-out", error: "Your sign-in ended. Sign in again to see every PC of your account." });
    expect((await accountStore.key()).public_spki).toBe(key);
  });

  describe("in the phone app, with a sign-in over ten minutes old", () => {
    const savedFetch = globalThis.fetch;
    afterEach(() => { Reflect.deleteProperty(globalThis, "Capacitor"); globalThis.fetch = savedFetch; });
    function usePhone() {
      Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: { isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [{ name: "OvisAuth" }], nativePromise: async () => ({ idToken: "apple-id-token" }) } });
    }

    function signInResponse(fake: FakeAccountService, refresh_token: string) {
      globalThis.fetch = Object.assign(async () => Response.json({
        access_token: fake.issueToken(ACCOUNT), refresh_token, expires_in: 3600, account: ACCOUNT, provider: "apple",
      }), { preconnect: savedFetch.preconnect });
    }

    function directoryRow(now: number) {
      const boxPair = generateKeyPair();
      const boxServerId = deriveServerId(boxPair.publicKey);
      const boxPubHex = Array.from(importPublicKey(exportPublicKey(boxPair.publicKey)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      return {
        server_id: boxServerId, label: "Desk", public_key: boxPubHex, relay: "wss://relay-ap.ovis.sh",
        added_at: new Date(now - 2 * 864e5).toISOString(), last_seen_at: new Date(now - 60_000).toISOString(),
        new_until: null,
      };
    }

    const nativeSignInTo = (fake: FakeAccountService, to: string): Promise<void> => {
      const tokened = Promise.withResolvers<void>();
      usePhone();
      globalThis.fetch = Object.assign(async () => { tokened.resolve(); return Response.json({ access_token: fake.issueToken(to), refresh_token: `refresh-${to}`, expires_in: 3600, account: to, provider: "apple" }); }, { preconnect: savedFetch.preconnect });
      return tokened.promise;
    };

    it("signs in again in place with the same method and deletes the same account", async () => {
      let now = Date.now();
      const { fake, accountStore } = await signedInShell(() => now, "apple");
      now += 11 * 60_000;
      const tokened = nativeSignInTo(fake, ACCOUNT);
      void shellAccountActions()?.deleteAccount();
      await tokened;
      await until(() => accountView()?.kind === "signed-out", "the signed-out front page");
      expect(fake.deleted(ACCOUNT)).toBe(true);
      expect(fake.requests.filter((line) => line === "DELETE /v1/account")).toHaveLength(2);
      expect(await accountStore.get("session")).toBeUndefined();
    });

    it("signs in again over nothing another tab stored after the refusal, and deletes nothing", async () => {
      let now = Date.now();
      const { fake, accountStore } = await signedInShell(() => now, "apple", async (store, service) => {
        const mine = (await store.get("session"))!;
        await store.set("session", { ...mine, account: "acct-two", access_token: service.issueToken("acct-two"), refresh_token: "refresh-two", sign_in_id: "another-sign-in" });
      });
      now += 11 * 60_000;
      const tokened = nativeSignInTo(fake, ACCOUNT);
      let signedInAgain = false;
      void tokened.then(() => { signedInAgain = true; });
      await shellAccountActions()?.deleteAccount();
      expect(signedInAgain).toBe(false);
      expect(accountView()).toMatchObject({ kind: "signed-in", error: null });
      expect(fake.deleted(ACCOUNT)).toBe(false);
      expect(fake.deleted("acct-two")).toBe(false);
      expect((await accountStore.get("session"))?.account).toBe("acct-two");
    });

    it("calls the delete off when the person signs out while the sign-in sheet is open: its answer deletes and stores nothing", async () => {
      let now = Date.now();
      const { fake, accountStore } = await signedInShell(() => now, "apple");
      now += 11 * 60_000;
      const sheet = Promise.withResolvers<{ idToken: string }>();
      const opened = Promise.withResolvers<void>();
      Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: { isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [{ name: "OvisAuth" }], nativePromise: () => { opened.resolve(); return sheet.promise; } } });
      globalThis.fetch = Object.assign(async () => { return Response.json({ access_token: fake.issueToken(ACCOUNT), refresh_token: "refresh-again", expires_in: 3600, account: ACCOUNT, provider: "apple" }); }, { preconnect: savedFetch.preconnect });
      let settled = false;
      const done = shellAccountActions()?.deleteAccount();
      void done?.then(() => { settled = true; });
      await opened.promise;
      shellAccountActions()?.signOut();
      await until(() => accountView()?.kind === "signed-out", "the signed-out front page");
      // the sheet answers after the sign-out: it is either exchanged and not stored, or refused as a sign-in of a
      // generation that ended; either way the delete is called off
      sheet.resolve({ idToken: "apple-id-token" });
      await until(() => settled, "the delete to end");
      expect(fake.requests.filter((line) => line === "DELETE /v1/account")).toHaveLength(1);
      expect(fake.deleted(ACCOUNT)).toBe(false);
      expect(await accountStore.get("session")).toBeUndefined();
      expect(accountView()).toMatchObject({ kind: "signed-out", error: null });
    });

    it("calls the delete off when the person signs out while the sign-in again is being stored", async () => {
      let now = Date.now();
      const { fake, accountStore } = await signedInShell(() => now, "apple");
      now += 11 * 60_000;
      let installs = 0;
      const reached = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const updateMany = accountStore.updateMany.bind(accountStore);
      accountStore.updateMany = async (names, change) => {
        // After checking the held session's generation, pause its actual install transaction.
        if (names.some((name) => name === "session") && installs > 0 && --installs === 0) { reached.resolve(); await gate.promise; }
        return updateMany(names, change);
      };
      usePhone();
      globalThis.fetch = Object.assign(async () => { installs = 2; return Response.json({ access_token: fake.issueToken(ACCOUNT), refresh_token: "refresh-again", expires_in: 3600, account: ACCOUNT, provider: "apple" }); }, { preconnect: savedFetch.preconnect });
      const done = shellAccountActions()?.deleteAccount();
      await reached.promise;
      shellAccountActions()?.signOut();
      gate.resolve();
      await done;
      expect(fake.requests.filter((line) => line === "DELETE /v1/account")).toHaveLength(1);
      expect(fake.deleted(ACCOUNT)).toBe(false);
      expect((await accountStore.get("session"))?.refresh_token).not.toBe("refresh-again");
    });

    it("deletes nothing when the sign-in again lands in another account", async () => {
      let now = Date.now();
      const { fake } = await signedInShell(() => now, "apple");
      now += 11 * 60_000;
      const tokened = nativeSignInTo(fake, "acct-other");
      void shellAccountActions()?.deleteAccount();
      await tokened;
      await until(() => { const view = accountView(); return view?.kind === "signed-in" && view.deleteError !== undefined; }, "the refusal");
      expect(fake.deleted(ACCOUNT)).toBe(false);
      expect(fake.deleted("acct-other")).toBe(false);
      expect(accountView()).toMatchObject({ error: null, deleteError: "You signed in to another account. Nothing was deleted." });
    });

    it("registers a sign-in key for the new sign-in after in-place freshSignIn so account PC access stays alive", async () => {
      let now = Date.now();
      usePhone();
      const { fake, accountStore } = await signedInShell(() => now, "apple", undefined, undefined, true);
      const from = (await accountStore.get("session"))!;
      now += 11 * 60_000;
      signInResponse(fake, "refresh-fresh");
      const again = await shellAccountActions()?.freshSignIn?.(from, () => {});
      expect(again?.sign_in_id).toBeDefined();
      expect(again?.sign_in_id).not.toBe(from.sign_in_id);
      const key = await accountStore.get("signin_key");
      expect(key?.account).toBe(ACCOUNT);
      expect(key?.sign_in_id).toBe(again!.sign_in_id);
      expect(key?.no).toBe(7);
    });

    it("still returns the installed fresh session when registering signin_key hits a storage error, and retries bounded on later refreshes", async () => {
      let now = Date.now();
      usePhone();
      const { fake, accountStore } = await signedInShell(() => now, "apple", undefined, undefined, true);
      const from = (await accountStore.get("session"))!;
      // seed an older sign-in key so the old sign_in_id remains in storage when storing the new pending key fails
      await accountStore.set("signin_key", { account: ACCOUNT, sign_in_id: from.sign_in_id!, key: await accountStore.key(), no: 3 });
      now += 11 * 60_000;
      let failKeyWrites = 1;
      const origUpdateMany = accountStore.updateMany.bind(accountStore);
      accountStore.updateMany = async (names, change) => {
        if (names.some((name) => name === "signin_key") && failKeyWrites > 0) {
          failKeyWrites -= 1;
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        return origUpdateMany(names, change);
      };
      signInResponse(fake, "refresh-quota");
      const again = await shellAccountActions()?.freshSignIn?.(from, () => {});
      expect(again?.refresh_token).toBe("refresh-quota");
      expect((await accountStore.get("session"))?.refresh_token).toBe("refresh-quota");
      // old key still in store after the one-time quota error
      expect((await accountStore.get("signin_key"))?.sign_in_id).toBe(from.sign_in_id);

      // once storage recovers, the next directory refresh retries registration and restores the new sign-in key
      await last().onRefreshAccount?.();
      const recovered = await accountStore.get("signin_key");
      expect(recovered?.sign_in_id).toBe(again!.sign_in_id);
      expect(recovered?.no).toBe(7);

      // if storage keeps failing persistently after another freshSignIn, retries stay bounded (at most 3) without failing refreshes
      now += 11 * 60_000;
      let keyWriteAttempts = 0;
      failKeyWrites = 100;
      accountStore.updateMany = async (names, change) => {
        if (names.some((name) => name === "signin_key")) {
          keyWriteAttempts += 1;
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        return origUpdateMany(names, change);
      };
      signInResponse(fake, "refresh-quota-2");
      const again2 = await shellAccountActions()?.freshSignIn?.(again!, () => {});
      expect(again2?.refresh_token).toBe("refresh-quota-2");
      expect(keyWriteAttempts).toBe(1);
      for (let round = 0; round < 5; round += 1) await last().onRefreshAccount?.();
      // 1 initial attempt during freshSignIn + 3 bounded retries on refresh = 4 total
      expect(keyWriteAttempts).toBe(4);
      expect(accountView()?.kind).toBe("signed-in");
    });

    it.each([
      { outcome: "resumes", lock: null },
      { outcome: "is refused with storage locked during the session reread", lock: "reread" },
      { outcome: "is refused with storage locked during the replacement refresh", lock: "replacement" },
    ] as const)(
      "preserves the new sign-in's registration retry when the old refresh $outcome",
      async ({ lock }) => {
        const refused = lock !== null;
        let now = Date.now();
        usePhone();
        const fake = new FakeAccountService(() => now);
        const accountStore = memoryAccountStore();
        await accountStore.set("session", {
          service: SERVICE, account: ACCOUNT, provider: "apple", access_token: fake.issueToken(ACCOUNT),
          refresh_token: refused ? "refresh-1" : "refresh-old", expires_at: now + 3_600_000,
        });
        const pcsGate = Promise.withResolvers<void>();
        const pcsEntered = Promise.withResolvers<void>();
        let holdNextPcs = false;
        let failChallenge = false;
        const postedKeys: string[] = [];
        await mountRelayShell({
          ...accountShell(accountStore),
          accountFetch: async (input, init) => {
            const req = new Request(input, init);
            const path = new URL(req.url).pathname;
            if (path === "/v1/pcs" && holdNextPcs) {
              holdNextPcs = false;
              pcsEntered.resolve();
              await pcsGate.promise;
              if (refused) return Response.json({ error: { code: "unauthorized", message: "Revoked" } }, { status: 401 });
            }
            if (path === "/v1/devices/challenge" && req.method === "POST") {
              if (failChallenge) {
                failChallenge = false;
                return Response.json({ error: { code: "unavailable", message: "Try later" } }, { status: 503 });
              }
              return Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" });
            }
            if (path === "/v1/devices" && req.method === "POST") {
              const { key } = JSON.parse(String(init?.body)) as { key: string };
              postedKeys.push(key);
              return Response.json({ no: 7, key });
            }
            return fake.fetch(input, init);
          },
        });
        await until(() => accountView()?.kind === "signed-in", "initial signed-in front page");
        const from = (await accountStore.get("session"))!;
        await accountStore.set("signin_key", { account: ACCOUNT, sign_in_id: from.sign_in_id!, key: await accountStore.key(), no: 2 });

        // Pause the old refresh, then fail the first save of the new sign-in's pending key.
        holdNextPcs = true;
        const oldRefresh = last().onRefreshAccount?.();
        await pcsEntered.promise;
        now += 11 * 60_000;
        const origUpdateMany = accountStore.updateMany.bind(accountStore);
        let failPendingSave = 1;
        accountStore.updateMany = async (names, change) => {
          if (names.some((name) => name === "signin_key") && failPendingSave > 0) {
            failPendingSave -= 1;
            throw new DOMException("Quota exceeded", "QuotaExceededError");
          }
          return origUpdateMany(names, change);
        };
        const token = refused ? "refresh-2" : "refresh-new";
        signInResponse(fake, token);
        const again = await shellAccountActions()?.freshSignIn?.(from, () => {});
        expect(again?.refresh_token).toBe(token);
        expect(failPendingSave).toBe(0);
        expect((await accountStore.get("signin_key"))?.sign_in_id).toBe(from.sign_in_id);

        const origUpdate = accountStore.update.bind(accountStore);
        if (refused) {
          const origGet = accountStore.get.bind(accountStore);
          // A successful reread draws the replacement's heading with no directory yet.
          // Lock storage on the chosen side of that transition, independent of call counts.
          const replacing = () => {
            const shown = accountView();
            return shown?.kind === "signed-in" && shown.pcs === null;
          };
          expect(replacing()).toBe(false);
          const lockNow = () => (replacing() ? "replacement" : "reread") === lock;
          const failedReads: string[] = [];
          const locked = (method: string): Promise<never> => {
            failedReads.push(method);
            return Promise.reject(new DOMException("Storage temporarily locked", "InvalidStateError"));
          };
          accountStore.update = (name, change) => name === "session" && lockNow() ? locked("update") : origUpdate(name, change);
          accountStore.get = (name) => name === "session" && lockNow() ? locked("get") : origGet(name);
          pcsGate.resolve();
          await oldRefresh;
          expect(failedReads).toEqual(["update", "get"]);
          expect(accountView()).toMatchObject({ kind: "signed-in", error: expect.any(String) });
          expect((await accountStore.get("signin_key"))?.sign_in_id).toBe(from.sign_in_id);

          // Once storage recovers, the next refresh picks up the fresh session and completes registration
          accountStore.update = origUpdate;
          accountStore.get = origGet;
          await last().onRefreshAccount?.();
        } else {
          pcsGate.resolve();
          await oldRefresh;
        }
        const recovered = await accountStore.get("signin_key");
        expect(recovered?.sign_in_id).toBe(again!.sign_in_id);
        expect(recovered?.no).toBe(7);
        if (lock === "replacement") return;

        // Keep failing the key-number write. A failed challenge skips only the initial POST.
        now += 11 * 60_000;
        failChallenge = refused;
        postedKeys.length = 0;
        accountStore.update = async (name, change) => {
          if (name === "signin_key") throw new DOMException("Quota exceeded", "QuotaExceededError");
          return origUpdate(name, change);
        };
        const nextToken = refused ? "refresh-3" : "refresh-post-pending";
        signInResponse(fake, nextToken);
        const again2 = await shellAccountActions()?.freshSignIn?.(again!, () => {});
        expect(again2?.refresh_token).toBe(nextToken);
        const pendingKey = await accountStore.get("signin_key");
        expect(pendingKey?.sign_in_id).toBe(again2!.sign_in_id);
        expect(pendingKey?.no).toBeNull();
        const initialPosts = refused ? 0 : 1;
        expect(postedKeys).toHaveLength(initialPosts);
        for (let round = 0; round < 6; round += 1) await last().onRefreshAccount?.();
        expect(postedKeys).toHaveLength(initialPosts + 3);
        expect(new Set(postedKeys).size).toBe(1);
      },
    );

    it("bounds initial key registration wait during freshSignIn and prevents an older registration failure from erasing a newer sign-in's retry", async () => {
      let now = Date.now();
      usePhone();
      const fake = new FakeAccountService(() => now);
      const accountStore = memoryAccountStore();
      await accountStore.set("session", { service: SERVICE, account: ACCOUNT, provider: "apple", access_token: fake.issueToken(ACCOUNT), refresh_token: "refresh-base", expires_at: now + 3_600_000 });
      let holdChallenge: ReturnType<typeof Promise.withResolvers<Response>> | null = null;
      const challengeHeld = Promise.withResolvers<void>();
      await mountRelayShell({
        ...accountShell(accountStore),
        accountFetch: async (input, init) => {
          const req = new Request(input, init);
          const path = new URL(req.url).pathname;
          if (path === "/v1/devices/challenge" && req.method === "POST") {
            if (holdChallenge !== null) {
              const gate = holdChallenge; holdChallenge = null; challengeHeld.resolve();
              return gate.promise;
            }
            return Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" });
          }
          if (path === "/v1/devices" && req.method === "POST") {
            const { key } = JSON.parse(String(init?.body)) as { key: string };
            return Response.json({ no: 7, key });
          }
          return fake.fetch(input, init);
        },
      });
      await until(() => accountView()?.kind === "signed-in", "initial signed-in front page");
      const base = (await accountStore.get("session"))!;

      // 1. Stalled device-key challenge must NOT stall freshSignIn past FRESH_KEY_WAIT_MS
      const stalledGate = Promise.withResolvers<Response>();
      holdChallenge = stalledGate;
      now += 11 * 60_000;
      signInResponse(fake, "refresh-slow-1");
      jest.useFakeTimers();
      let firstFresh: typeof base | null = null;
      try {
        const runningFirst = shellAccountActions()!.freshSignIn!(base, () => {});
        await challengeHeld.promise;
        jest.advanceTimersByTime(FRESH_KEY_WAIT_MS);
        firstFresh = await runningFirst;
      } finally {
        jest.useRealTimers();
      }
      expect(firstFresh?.refresh_token).toBe("refresh-slow-1");

      // 2. Second freshSignIn installs a newer session with a one-time key-write error while the first's challenge is STILL pending
      now += 11 * 60_000;
      const origUpdateMany = accountStore.updateMany.bind(accountStore);
      let failNewKeyWrite = 1;
      accountStore.updateMany = async (names, change) => {
        if (names.some((name) => name === "signin_key") && failNewKeyWrite > 0) {
          failNewKeyWrite -= 1;
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        return origUpdateMany(names, change);
      };
      signInResponse(fake, "refresh-newer-2");
      const secondFresh = await shellAccountActions()!.freshSignIn!(firstFresh!, () => {});
      expect(secondFresh?.refresh_token).toBe("refresh-newer-2");

      // Now fail the FIRST attempt's late challenge: it must NOT erase the SECOND session's pending retry!
      stalledGate.reject(new TypeError("late network failure"));
      await Promise.resolve();
      await Promise.resolve();

      // Storage has recovered; the next directory refresh must register the SECOND session's sign-in key
      await last().onRefreshAccount?.();
      const recovered = await accountStore.get("signin_key");
      expect(recovered?.sign_in_id).toBe(secondFresh!.sign_in_id);
      expect(recovered?.no).toBe(7);
    });

    it("coalesces stalled key registration so directory refresh publishes immediately, upgrades on late completion, and aborts hung challenges", async () => {
      setShellRoute({ visited: true });
      let now = Date.now();
      usePhone();
      const fake = new FakeAccountService(() => now);
      const accountStore = memoryAccountStore();
      await accountStore.set("session", {
        service: SERVICE, account: ACCOUNT, provider: "apple",
        access_token: fake.issueToken(ACCOUNT), refresh_token: "refresh-0", expires_at: now + 3_600_000,
      });
      const dirRow = directoryRow(now);

      let challengeCalls = 0;
      let holdNextChallenge = false;
      const held: { gate: ReturnType<typeof Promise.withResolvers<Response>> | null; signal: AbortSignal | undefined; issued: ReturnType<typeof Promise.withResolvers<void>> } = { gate: null, signal: undefined, issued: Promise.withResolvers<void>() };
      await mountRelayShell({
        ...accountShell(accountStore),
        navigate: () => {},
        checkPc: async () => ({ kind: "offline", reason: "pc", at: now }),
        accountFetch: async (input, init) => {
          const req = new Request(input, init);
          const path = new URL(req.url).pathname;
          if (path === "/v1/pcs" && req.method === "GET") return Response.json({ pcs: [dirRow] });
          if (path === "/v1/devices/challenge" && req.method === "POST") {
            challengeCalls += 1;
            if (holdNextChallenge) {
              const gate = Promise.withResolvers<Response>();
              held.gate = gate;
              held.signal = init?.signal ?? undefined;
              init?.signal?.addEventListener("abort", () => gate.reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError")), { once: true });
              held.issued.resolve();
              return gate.promise;
            }
            return Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" });
          }
          if (path === "/v1/devices" && req.method === "POST") {
            const { key } = JSON.parse(String(init?.body)) as { key: string };
            return Response.json({ no: 9, key });
          }
          return fake.fetch(input, init);
        },
      });
      await until(() => { const v = accountView(); return v?.kind === "signed-in" && v.pcs !== null; }, "initial signed-in view");
      const base = (await accountStore.get("session"))!;

      // 1. Hold /v1/devices/challenge open: freshSignIn returns after FRESH_KEY_WAIT_MS while the single challenge stays open.
      holdNextChallenge = true;
      now += 11 * 60_000;
      signInResponse(fake, "refresh-stalled-1");
      jest.useFakeTimers();
      try {
        const runningFresh = shellAccountActions()!.freshSignIn!(base, () => {});
        await held.issued.promise;
        expect(challengeCalls).toBe(1);
        jest.advanceTimersByTime(FRESH_KEY_WAIT_MS);
        const fresh = await runningFresh;
        expect(fresh?.refresh_token).toBe("refresh-stalled-1");

        // 2. While that challenge is still stalled, directory refreshes publish immediately without starting a second challenge!
        await last().onRefreshAccount?.();
        await last().onRefreshAccount?.();
        expect(challengeCalls).toBe(1);
        const viewWhilePending = accountView();
        expect(viewWhilePending?.kind === "signed-in" && viewWhilePending.pcs?.length).toBe(1);
        expect(viewWhilePending?.kind === "signed-in" ? viewWhilePending.pcs?.[0]?.accountOpen : null).toBeUndefined();

        // 3. When that coalesced challenge eventually succeeds before ADMISSION_WAIT_MS, accountOpen upgrades live!
        held.gate!.resolve(Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" }));
        await drawnWhen(() => { const v = accountView(); return v?.kind === "signed-in" && v.pcs?.[0]?.accountOpen === true; });
        const upgraded = accountView();
        expect(upgraded?.kind === "signed-in" && upgraded.pcs?.[0]?.accountOpen).toBe(true);
        expect((await accountStore.get("signin_key"))?.no).toBe(9);

        // 4. If a challenge stays hung past ADMISSION_WAIT_MS, its AbortSignal is aborted cleanly.
        const resetHeld = (): void => { held.gate = null; held.signal = undefined; held.issued = Promise.withResolvers<void>(); };
        const signalNow = (): AbortSignal | undefined => held.signal;
        resetHeld();
        now += 11 * 60_000;
        signInResponse(fake, "refresh-stalled-2");
        const runningSecond = shellAccountActions()!.freshSignIn!(fresh!, () => {});
        await held.issued.promise;
        expect(challengeCalls).toBe(2);
        expect(signalNow()?.aborted).toBe(false);
        jest.advanceTimersByTime(FRESH_KEY_WAIT_MS);
        await runningSecond;
        expect(signalNow()?.aborted).toBe(false);
        jest.advanceTimersByTime(ADMISSION_WAIT_MS);
        // the held challenge is refused exactly when its signal aborts
        await held.gate!.promise.then(() => undefined, () => undefined);
        expect(signalNow()?.aborted).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it("releases a stalled signin_key storage read at ADMISSION_WAIT_MS and discards late Account Open upgrades after an account swap during store.list", async () => {
      setShellRoute({ visited: true });
      let now = Date.now();
      usePhone();
      const fake = new FakeAccountService(() => now);
      const accountStore = memoryAccountStore();
      await accountStore.set("session", {
        service: SERVICE, account: ACCOUNT, provider: "apple",
        access_token: fake.issueToken(ACCOUNT), refresh_token: "refresh-0", expires_at: now + 3_600_000,
      });
      const dirRow = directoryRow(now);

      let holdFirstKeyRead = false;
      const stalledReadGate = Promise.withResolvers<undefined>();
      const stalledReadCaptured = Promise.withResolvers<void>();
      let trackSessionReads = false;
      const sessionReadAfterSwap = Promise.withResolvers<void>();
      const origGet = accountStore.get.bind(accountStore);
      accountStore.get = (async (name: Parameters<typeof origGet>[0]) => {
        if (name === "signin_key" && holdFirstKeyRead) {
          holdFirstKeyRead = false;
          stalledReadCaptured.resolve();
          return stalledReadGate.promise;
        }
        return origGet(name);
      }) as typeof accountStore.get;
      const origUpdate = accountStore.update.bind(accountStore);
      accountStore.update = (async (name: Parameters<typeof origUpdate>[0], change: Parameters<typeof origUpdate>[1]) => {
        const value = await origUpdate(name, change);
        if (name === "session" && trackSessionReads) sessionReadAfterSwap.resolve();
        return value;
      }) as typeof accountStore.update;

      let holdStoreList = false;
      const storeListGate = Promise.withResolvers<void>();
      const storeListHeld = Promise.withResolvers<void>();
      const gatedDevices: ShellDeviceStore = {
        ...noDevices,
        async list() {
          if (holdStoreList) {
            holdStoreList = false;
            storeListHeld.resolve();
            await storeListGate.promise;
          }
          return [];
        },
      };

      let challengeCalls = 0;
      const heldChallenge: { gate: ReturnType<typeof Promise.withResolvers<Response>> | null; issued: ReturnType<typeof Promise.withResolvers<void>> } = { gate: null, issued: Promise.withResolvers<void>() };
      let holdNextChallenge = false;
      await mountRelayShell({
        ...accountShell(accountStore),
        navigate: () => {},
        store: gatedDevices,
        accountFetch: async (input, init) => {
          const req = new Request(input, init);
          const path = new URL(req.url).pathname;
          if (path === "/v1/pcs" && req.method === "GET") return Response.json({ pcs: [dirRow] });
          if (path === "/v1/devices/challenge" && req.method === "POST") {
            challengeCalls += 1;
            if (holdNextChallenge) {
              const gate = Promise.withResolvers<Response>();
              heldChallenge.gate = gate;
              heldChallenge.issued.resolve();
              return gate.promise;
            }
            return Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" });
          }
          if (path === "/v1/devices" && req.method === "POST") {
            const { key } = JSON.parse(String(init?.body)) as { key: string };
            return Response.json({ no: 11, key });
          }
          return fake.fetch(input, init);
        },
      });
      await until(() => { const v = accountView(); return v?.kind === "signed-in" && v.pcs !== null; }, "initial signed-in view");
      const base = (await accountStore.get("session"))!;

      // 1. Hold signin_key read inside trySignInKey past ADMISSION_WAIT_MS: the slot MUST release at ADMISSION_WAIT_MS
      //    so the next refresh can register while the old read is still hung!
      holdFirstKeyRead = true;
      now += 11 * 60_000;
      signInResponse(fake, "refresh-storage-1");
      jest.useFakeTimers();
      try {
        const runningFresh = shellAccountActions()!.freshSignIn!(base, () => {});
        await stalledReadCaptured.promise;
        jest.advanceTimersByTime(FRESH_KEY_WAIT_MS);
        const fresh = await runningFresh;
        expect(fresh?.refresh_token).toBe("refresh-storage-1");

        // Advance past ADMISSION_WAIT_MS while the original signin_key read is STILL unresolved: onAbort releases the slot synchronously
        jest.advanceTimersByTime(ADMISSION_WAIT_MS);

        // Next refresh MUST issue a challenge and register the key even though stalledReadGate never resolved!
        await last().onRefreshAccount?.();
        expect(challengeCalls).toBe(1);
        expect((await accountStore.get("signin_key"))?.no).toBe(11);

        // Releasing the expired old read afterwards must NOT clobber the registered key or issue another challenge
        stalledReadGate.resolve(undefined);
        await stalledReadGate.promise;
        await last().onRefreshAccount?.();
        expect(challengeCalls).toBe(1);
        expect((await accountStore.get("signin_key"))?.no).toBe(11);

        // 2. Replace account A with account B DURING applyRegisteredKey's store.list() read:
        //    A's late Account Open upgrade MUST be discarded (neither accountOpen nor openKey updated for A).
        holdNextChallenge = true;
        now += 11 * 60_000;
        signInResponse(fake, "refresh-swap-a");
        const runningA = shellAccountActions()!.freshSignIn!(fresh!, () => {});
        await heldChallenge.issued.promise;
        jest.advanceTimersByTime(FRESH_KEY_WAIT_MS);
        await runningA;

        // Publish A's directory view with accountOpen=undefined while A's challenge is still pending
        await last().onRefreshAccount?.();
        const beforeUpgrade = accountView();
        expect(beforeUpgrade?.kind === "signed-in" ? beforeUpgrade.pcs?.[0]?.accountOpen : null).toBeUndefined();

        // Pause applyRegisteredKey right inside store.list()
        holdStoreList = true;
        heldChallenge.gate!.resolve(Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" }));
        await storeListHeld.promise;

        // Another tab replaces stored session with account B while applyRegisteredKey awaits store.list()
        await accountStore.set("session", {
          service: SERVICE, account: "acct-other", provider: "github", sign_in_id: "sign-in-b",
          access_token: fake.issueToken("acct-other"), refresh_token: "refresh-b", expires_at: now + 3_600_000,
        });
        trackSessionReads = true;
        storeListGate.resolve();
        // Wait until applyRegisteredKey performs its post-store.list session revalidation and discards the upgrade
        await sessionReadAfterSwap.promise;

        // A's row MUST NOT have been upgraded to accountOpen=true!
        const afterSwap = accountView();
        expect(afterSwap?.kind === "signed-in" ? afterSwap.pcs?.[0]?.accountOpen : null).toBeUndefined();
      } finally {
        jest.useRealTimers();
      }
    });

    it("never lets an aborted 404 signInKey attempt delete a same-sign-in retry's stored key, and verifies key retention before returning success", async () => {
      const now = Date.now();
      const fake = new FakeAccountService(() => now);
      const accountStore = memoryAccountStore();
      const session = {
        service: SERVICE, account: ACCOUNT, provider: "apple" as const, sign_in_id: "sign-in-overlap-404",
        access_token: fake.issueToken(ACCOUNT), refresh_token: "refresh-overlap", expires_at: now + 3_600_000,
      };
      await accountStore.set("session", session);

      // Pause the first attempt during AccountService's post-404 session reread (updateMany(["session", "generation"]))
      let challengeCount = 0;
      let pauseNextSessionReread = false;
      const post404Gate = Promise.withResolvers<void>();
      const post404Paused = Promise.withResolvers<void>();
      const origUpdateMany = accountStore.updateMany.bind(accountStore);
      accountStore.updateMany = (async (names: Parameters<typeof origUpdateMany>[0], change: Parameters<typeof origUpdateMany>[1]) => {
        if (names.includes("session") && pauseNextSessionReread) {
          pauseNextSessionReread = false;
          post404Paused.resolve();
          await post404Gate.promise;
        }
        return origUpdateMany(names, change);
      }) as typeof accountStore.updateMany;

      const service = new AccountService({
        store: accountStore,
        fetch: async (input, init) => {
          const req = new Request(input, init);
          const path = new URL(req.url).pathname;
          if (path === "/v1/devices/challenge" && req.method === "POST") {
            challengeCount += 1;
            if (challengeCount === 1) {
              pauseNextSessionReread = true;
              return new Response(JSON.stringify({ error: { code: "not_found", message: "no release" } }), { status: 404, headers: { "content-type": "application/json" } });
            }
            return Response.json({ challenge_id: "34".repeat(16), challenge: "register-retry" });
          }
          if (path === "/v1/devices" && req.method === "POST") {
            const { key } = JSON.parse(String(init?.body)) as { key: string };
            return Response.json({ no: 9, key });
          }
          return fake.fetch(input, init);
        },
      });

      // 1. Start attempt 1 (gets 404, pauses during session reread), abort it, then start attempt 2 for the SAME sign-in
      const abort1 = new AbortController();
      const attempt1 = trySignInKey(accountStore, service, session, "Test phone", abort1.signal);
      await post404Paused.promise;
      abort1.abort(new DOMException("Timed out", "AbortError"));

      // Resume attempt 1 right as attempt 2 runs: attempt 1 MUST NOT delete the pending signin_key!
      const attempt2 = signInKey(accountStore, service, session, "Test phone");
      post404Gate.resolve();
      const [res1, res2] = await Promise.all([attempt1, attempt2]);
      expect(res1).toBeNull();
      expect(res2?.no).toBe(9);
      const stored = await accountStore.get("signin_key");
      expect(stored?.sign_in_id).toBe(session.sign_in_id);
      expect(stored?.no).toBe(9);
      expect(stored?.key.public_spki).toBe(res2?.key.public_spki);

      // 2. If signin_key is removed externally before numbering completes, signInKey returns null (never claims success without storing the key)
      await accountStore.update("signin_key", () => undefined);
      const serviceWiped = new AccountService({
        store: accountStore,
        fetch: async (input, init) => {
          const req = new Request(input, init);
          const path = new URL(req.url).pathname;
          if (path === "/v1/devices/challenge" && req.method === "POST") return Response.json({ challenge_id: "56".repeat(16), challenge: "wipe-mid-flight" });
          if (path === "/v1/devices" && req.method === "POST") {
            await accountStore.update("signin_key", () => undefined);
            const { key } = JSON.parse(String(init?.body)) as { key: string };
            return Response.json({ no: 10, key });
          }
          return fake.fetch(input, init);
        },
      });
      const wipedResult = await signInKey(accountStore, serviceWiped, session, "Test phone");
      expect(wipedResult).toBeNull();
      expect(await accountStore.get("signin_key")).toBeUndefined();
    });

    it("recovers device-key registration on a later refresh when an ordinary native sign-in times out before saving signin_key", async () => {
      setShellRoute({ visited: true });
      const now = Date.now();
      usePhone();
      const fake = new FakeAccountService(() => now);
      const accountStore = memoryAccountStore();
      const dirRow = directoryRow(now);

      // Stall the VERY FIRST signin_key read inside ordinary signIn() past ADMISSION_WAIT_MS
      let holdFirstKeyRead = true;
      const stalledGate = Promise.withResolvers<undefined>();
      const stalledCaptured = Promise.withResolvers<void>();
      const origGet = accountStore.get.bind(accountStore);
      accountStore.get = (async (name: Parameters<typeof origGet>[0]) => {
        if (name === "signin_key" && holdFirstKeyRead) {
          holdFirstKeyRead = false;
          stalledCaptured.resolve();
          return stalledGate.promise;
        }
        return origGet(name);
      }) as typeof accountStore.get;

      let challenges = 0;
      signInResponse(fake, "refresh-ordinary");
      await mountRelayShell({
        ...accountShell(accountStore),
        navigate: () => {},
        checkPc: async () => ({ kind: "offline", reason: "pc", at: now }),
        accountFetch: async (input, init) => {
          const req = new Request(input, init);
          const path = new URL(req.url).pathname;
          if (path === "/v1/pcs" && req.method === "GET") return Response.json({ pcs: [dirRow] });
          if (path === "/v1/devices/challenge" && req.method === "POST") {
            challenges += 1;
            return Response.json({ challenge_id: "78".repeat(16), challenge: "ordinary-recovery" });
          }
          if (path === "/v1/devices" && req.method === "POST") {
            const { key } = JSON.parse(String(init?.body)) as { key: string };
            return Response.json({ no: 14, key });
          }
          return fake.fetch(input, init);
        },
      });
      await until(() => accountView()?.kind === "signed-out", "signed-out front page");

      jest.useFakeTimers();
      try {
        last().onSignIn?.("apple");
        await stalledCaptured.promise;

        // Expire the ordinary sign-in's registration deadline before signin_key was stored
        jest.advanceTimersByTime(ADMISSION_WAIT_MS);
        await drawnWhen(() => { const v = accountView(); return v?.kind === "signed-in" && v.pcs !== null; });
        expect(challenges).toBe(0);
        expect(await accountStore.get("signin_key")).toBeUndefined();

        // Next directory refresh MUST retry and register the ordinary sign-in's key (enabling accountOpen)
        stalledGate.resolve(undefined);
        await last().onRefreshAccount?.();
        expect(challenges).toBe(1);
        expect((await accountStore.get("signin_key"))?.no).toBe(14);
        const afterRefresh = accountView();
        expect(afterRefresh?.kind === "signed-in" && afterRefresh.pcs?.[0]?.accountOpen).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it("says to cancel a subscription that still renews first", async () => {
    const { fake } = await signedInShell();
    fake.subscribe(ACCOUNT);
    void shellAccountActions()?.deleteAccount();
    await until(() => { const view = accountView(); return view?.kind === "signed-in" && view.deleteError !== undefined; }, "the refusal");
    expect(fake.deleted(ACCOUNT)).toBe(false);
    expect(accountView()).toMatchObject({ kind: "signed-in", error: null, deleteError: "Cancel your subscription first, then delete the account." });
  });
});
