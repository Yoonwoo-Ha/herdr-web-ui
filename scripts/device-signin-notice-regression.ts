/**
 * The account's "A new device signed in" card (src/components/DeviceSigninNotice.tsx) on the PC's own window in a real
 * browser, light and dark:
 *
 * - at a PC's width (1280) it shows the new device with That was me and Not me;
 * - at a phone's width (390, touch) it never shows, once the device sign-ins read has answered, while My devices in
 *   Manage account still lists the new device.
 *
 * The PC is a real one (createServer); the account service is the in-memory fake (shared/account-service-fake.ts), a
 * route of the browser context, with the device sign-ins read answered beside it. Nothing leaves this machine.
 *
 *   bun run check run --build -- bun scripts/device-signin-notice-regression.ts
 *
 * UI_EVIDENCE_DIR=<dir> keeps a screenshot of each step.
 */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { exportAccountKey } from "../shared/account-records.ts";
import { FakeAccountService } from "../shared/account-service-fake.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { openSettingsPage, pressInSettings, sheetRisen } from "./settings-page.ts";

const ACCOUNT = "acct_device_signin_card";
const ACCOUNT_SERVICE = "https://account.fixture.test";
const PHONE = { width: 390, height: 844 } as const;
const DESK = { width: 1280, height: 800 } as const;
const NEW_DEVICE = await exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])).publicKey);
const previousService = process.env["OVIS_ACCOUNT_SERVICE_URL"];
process.env["OVIS_ACCOUNT_SERVICE_URL"] = ACCOUNT_SERVICE;

let fake = new FakeAccountService();
const accountService = { url: ACCOUNT_SERVICE, fetch: (input: RequestInfo | URL, init?: RequestInit) => fake.fetch(input, init) };

/** signed in with the app's own sign-in and a registered key of its own, older than the new device's: Not me is offered */
async function signIn(page: Page, accessToken: string): Promise<string> {
  return await page.evaluate(({ url, account, accessToken }) => new Promise<string>((resolve, reject) => {
    void crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]).then(async (pair) => {
      const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
      const publicSpki = btoa(String.fromCharCode(...spki)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const request = indexedDB.open("ovis-account", 1);
      request.onupgradeneeded = () => { request.result.createObjectStore("account"); };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction("account", "readwrite");
        const store = tx.objectStore("account");
        store.put({ service: url, account, sign_in_id: "fixture", provider: "github", access_token: accessToken, refresh_token: "fixture-refresh", expires_at: Date.now() + 3_600_000 }, "session");
        store.put({ account, sign_in_id: "fixture", key: { private_key: pair.privateKey, public_spki: publicSpki }, no: 1 }, "signin_key");
        tx.oncomplete = () => { request.result.close(); resolve(publicSpki); };
        tx.onabort = () => reject(tx.error);
      };
    }, reject);
  }), { url: ACCOUNT_SERVICE, account: ACCOUNT, accessToken });
}

let code = 0;
try {
  await withLiveBrowser({
    tempPrefix: "ovis-device-signin-",
    server: { sidecar: false, registerBridge: false, accountService, accountOpensAll: true, platform: "linux" },
  }, async ({ openPage, shot: takeShot }) => {
    const shot = (page: Page, name: string) => takeShot(page, `${name}.png`, { animations: "disabled" });
    for (const theme of ["light", "dark"] as const) {
      for (const size of [DESK, PHONE]) {
        const phone = size === PHONE;
        const where = `${size.width}px, ${theme}`;
        const name = (step: string) => `device-signin-${theme}-${size.width}-${step}`;
        fake = new FakeAccountService();
        fake.opensAll = true;
        const token = fake.issueToken(ACCOUNT);
        let signinsRead = Promise.withResolvers<void>();
        let ownKey = "";

        await openPage({
          viewport: size,
          contextOptions: { isMobile: phone, hasTouch: phone, timezoneId: "Asia/Seoul" },
          language: "en",
          theme,
          timeoutMs: 20_000,
          waitUntil: "domcontentloaded",
          checkErrors: where,
          beforeGoto: async (_page, context) => {
            await context.route("**/api/access", (route) => route.fulfill({ json: { port: 0, tailscale: { state: "missing", dns_name: null, serving_url: null, serve_command: null, serve_url: null } } }));
            await context.route(`${ACCOUNT_SERVICE}/**`, async (route) => {
              const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, PUT, DELETE" };
              if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
              const url = new URL(route.request().url());
              if (url.pathname === "/v1/admissions" && url.searchParams.get("include") === "device-signins") {
                await route.fulfill({ headers: cors, json: { admissions: [], device_signins: [{ no: 2, key: NEW_DEVICE, label: "New Mac", os: "macos", country: "KR", city: "Seoul", at: new Date().toISOString(), provider: "github" }] } });
                signinsRead.resolve();
                return;
              }
              if (url.pathname === "/v1/devices" && route.request().method() === "GET") {
                return route.fulfill({ headers: cors, json: { device_removal: true, devices: [
                  { no: 1, key: ownKey, label: "This browser", current: true, removed: false },
                  { no: 2, key: NEW_DEVICE, label: "New Mac", os: "macos", current: false, removed: false },
                ] } });
              }
              const body = route.request().postData();
              const response = await fake.fetch(route.request().url(), { method: route.request().method(), headers: route.request().headers(), ...(body === null ? {} : { body }) });
              return route.fulfill({ status: response.status, headers: { ...Object.fromEntries(response.headers), ...cors }, body: await response.text() });
            });
          },
        }, async ({ page }) => {
          ownKey = await signIn(page, token);
          signinsRead = Promise.withResolvers<void>();
          await page.reload({ waitUntil: "domcontentloaded" });
          assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), phone, `the browser is a touch phone only at the phone's width (${where})`);
          const card = page.locator("[data-device-signin]");

          if (!phone) {
            await card.waitFor();
            assert.match(await card.innerText(), /A new device signed in[\s\S]*New Mac/, `the card names the new device (${where})`);
            for (const label of ["That was me", "Not me"]) assert.equal(await card.getByRole("button", { name: label, exact: true }).count(), 1, `the card offers ${label} (${where})`);
            await shot(page, name("1-card"));
            return;
          }

          // the read has answered and My devices has drawn from the same account: a card would be up by now
          await Promise.race([signinsRead.promise, new Promise((_, reject) =>
            AbortSignal.timeout(20_000).addEventListener("abort", () => reject(new Error(`the device sign-ins read never came (${where})`))))]);
          await shot(page, name("1-no-card"));
          await page.keyboard.press("ControlOrMeta+Shift+Comma");
          await page.locator(".settings-dialog").waitFor();
          await sheetRisen(page);
          await openSettingsPage(page, "PCs & devices", "Back to settings");
          await pressInSettings(page.locator("[data-section='account'] [data-action='manage-account']"));
          const devices = page.locator("[data-testid='manage-account'] [data-testid='account-devices']");
          await devices.getByText("New Mac").waitFor();
          await shot(page, name("2-my-devices"));
          await page.keyboard.press("Escape");
          await page.locator("[data-testid='manage-account']").waitFor({ state: "detached" });
          await pressInSettings(page.getByRole("button", { name: "Close settings", exact: true }));
          await page.locator(".settings-dialog").waitFor({ state: "detached" });
          assert.equal(await card.count(), 0, `a phone shows no new-device card (${where})`);
          assert.equal(await page.getByRole("button", { name: "Not me", exact: true }).count(), 0, `a phone offers no Not me (${where})`);
        });
      }
    }
    console.log("PASS a PC's width shows the new-device card with That was me and Not me; a phone shows none, and My devices still lists the device");
  });
} catch (error) {
  console.error(error);
  code = 1;
} finally {
  if (previousService === undefined) delete process.env["OVIS_ACCOUNT_SERVICE_URL"];
  else process.env["OVIS_ACCOUNT_SERVICE_URL"] = previousService;
}
process.exit(code);
