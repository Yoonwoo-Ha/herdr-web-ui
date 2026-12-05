/**
 * Manage account → My devices lists a second device and offers Remove at desktop and phone widths, in light and dark.
 *
 * The demo opens the real Settings panel with a fixture PC. The browser routes the account service to an
 * in-memory fake. Nothing leaves this machine.
 *
 *   bun scripts/account-device-list-regression.ts
 *
 * UI_EVIDENCE_DIR=<dir> keeps a screenshot of each step.
 */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { exportAccountKey } from "../shared/account-records.ts";
import { FakeAccountService } from "../shared/account-service-fake.ts";
import { saveEvidence } from "./browser-page.ts";
import { withDemoBrowser } from "./demo-browser.ts";
import { pressInSettings, sheetRisen } from "./settings-page.ts";

const ACCOUNT = "acct_device_list";
const ACCOUNT_SERVICE = "https://account.fixture.test";
const PHONE = { width: 390, height: 844 } as const;
const DESK = { width: 1280, height: 800 } as const;
const NEW_DEVICE = await exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])).publicKey);

/** Store a sign-in with a key matching the current device in the fixture directory. */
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
  await withDemoBrowser({ tempPrefix: "ovis-account-devices-", prefix: "/" }, async ({ openPage, baseUrl, evidence }) => {
    const url = `${baseUrl}?settings=devices&demo_account=member&demo_devices=account`;
    // The page the sign-in is stored from names no Settings page: one that does pushes Settings' history entry at its
    // own pace, and the goto to the same address that lands just after it is the browser's reload of that entry,
    // which the app steps out of with Settings closed (src/lib/settingsHistory.ts).
    const signInPage = `${baseUrl}?demo_account=member&demo_devices=account`;
    for (const theme of ["light", "dark"] as const) {
      for (const size of [DESK, PHONE]) {
        const phone = size === PHONE;
        const where = `${size.width}px, ${theme}`;
        const name = `account-devices-${theme}-${size.width}`;
        const fake = new FakeAccountService();
        fake.opensAll = true;
        const token = fake.issueToken(ACCOUNT);
        let ownKey = "";

        await openPage({
          url: signInPage,
          viewport: size,
          contextOptions: { isMobile: phone, hasTouch: phone, timezoneId: "Asia/Seoul" },
          language: "en",
          theme,
          timeoutMs: 20_000,
          waitUntil: "domcontentloaded",
          checkErrors: where,
          beforeGoto: async (_page, context) => {
            await context.addInitScript((service) => {
              Object.defineProperty(window, "ovisAccount", { value: {
                service, providers: ["github"],
                start: () => { throw new Error("The fixture already has a sign-in"); },
                open: () => { throw new Error("The fixture does not open an external page"); },
              } });
            }, ACCOUNT_SERVICE);
            await context.route(`${ACCOUNT_SERVICE}/**`, async (route) => {
              const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, PUT, DELETE" };
              if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
              const path = new URL(route.request().url()).pathname;
              if (path === "/v1/devices" && route.request().method() === "GET") {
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
          await page.goto(url);
          assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), phone, `the browser is a touch phone only at the phone's width (${where})`);
          await page.locator(".settings-dialog").waitFor();
          await sheetRisen(page);
          await pressInSettings(page.locator("[data-section='account'] [data-action='manage-account']"));
          const devices = page.locator("[data-testid='manage-account'] [data-testid='account-devices']");
          const mac = devices.getByRole("listitem").filter({ hasText: "New Mac" });
          await mac.getByRole("button", { name: "Remove", exact: true }).waitFor();
          await saveEvidence(page, evidence, `${name}.png`, { animations: "disabled" });
          await page.keyboard.press("Escape");
          await page.locator("[data-testid='manage-account']").waitFor({ state: "detached" });
          await pressInSettings(page.getByRole("button", { name: "Close settings", exact: true }));
          await page.locator(".settings-dialog").waitFor({ state: "detached" });
        });
      }
    }
    console.log("PASS Manage account lists the second device with Remove at desktop and phone widths in light and dark");
  });
} catch (error) {
  console.error(error);
  code = 1;
}
process.exit(code);
