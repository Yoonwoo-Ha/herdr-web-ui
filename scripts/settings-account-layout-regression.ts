import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { saveEvidence } from "./browser-page.ts";
import { withDemoBrowser } from "./demo-browser.ts";
import { pressInSettings } from "./settings-page.ts";
import { closeSettings, openSettings } from "./settings-pages-harness.ts";

const SERVICE = "https://account.fixture.test";
const MAP = '[data-testid="relay-orbit-map"]';
const LIST = '[data-section="devices"]';

// Settings opens at the top of PCs & devices, where the browser anchors no scroll: a block arriving above moves what
// is under it on screen, so the tops are read there, with the body's own scroll position beside them.
const tops = (page: Page) => page.evaluate(([map, list]) => {
  const top = (selector: string) => {
    const element = document.querySelector(selector);
    if (element === null) throw new Error(`Missing ${selector}`);
    return element.getBoundingClientRect().top;
  };
  return { map: top(map), list: top(list), scrolled: document.querySelector(".settings-body:not([hidden])")?.scrollTop ?? null };
}, [MAP, LIST] as const);

/** PCs & devices from Settings' own list, as a person opens it: no fold opened, nothing scrolled. */
async function openDevices(page: Page): Promise<void> {
  await openSettings(page);
  const dialog = page.locator(".settings-dialog");
  const tab = dialog.getByRole("tab", { name: "PCs & devices", exact: true });
  if (await tab.count() === 0) await pressInSettings(dialog.getByRole("button", { name: "Back to settings", exact: true }));
  await pressInSettings(tab);
  await dialog.getByRole("tabpanel", { name: "PCs & devices", exact: true }).waitFor();
}

await withDemoBrowser({
  tempPrefix: "ovis-account-layout-",
  beforeTransport: `<meta name="ovis-pc-account-service" content="${SERVICE}">`,
}, async ({ newContext, baseUrl, evidence }) => {
  const changes = [];
  for (const [width, theme] of [[1440, "light"], [390, "light"], [1440, "dark"], [390, "dark"]] as const) {
    const phone = width === 390;
    const context = await newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone, colorScheme: theme, reducedMotion: "reduce" });
    try {
      await context.addInitScript((theme) => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", theme })), theme);
      await context.route(`${SERVICE}/**`, (route) => {
        const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type" };
        if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        switch (new URL(route.request().url()).pathname) {
          case "/v1/providers": return route.fulfill({ headers, json: { providers: ["github", "google"] } });
          case "/v1/pcs": return route.fulfill({ headers, json: { pcs: [] } });
          case "/v1/identities": return route.fulfill({ headers, json: { identities: [] } });
          default: return route.fulfill({ status: 404, headers, json: { error: { code: "not_found" } } });
        }
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await page.goto(`${baseUrl}?demo_relay=on&demo_devices=list`);
      await page.locator(".conn-live").waitFor({ state: "attached" });
      await page.evaluate((service) => new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("ovis-account", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("account");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("account", "readwrite");
          tx.objectStore("account").put({
            service, account: "fixture", provider: "google", sign_in_id: "fixture",
            access_token: "fixture-access", refresh_token: "fixture-refresh", expires_at: Date.now() + 3_600_000,
          }, "session");
          tx.oncomplete = () => { open.result.close(); resolve(); };
          tx.onabort = () => reject(tx.error);
        };
      }), SERVICE);
      const head = page.locator('[data-section="account"] .account-head').getByRole("button", { name: "Manage account", exact: true });
      // a first visit reads the sign-in and shows its row, as a signed-in person's earlier visit did
      await openDevices(page);
      await head.waitFor();
      await closeSettings(page);

      // Hold a write transaction ahead of the app's next session read, so the page draws before the read answers.
      await page.evaluate(() => {
        const open = indexedDB.open("ovis-account", 1);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("account", "readwrite");
          const store = tx.objectStore("account");
          tx.oncomplete = () => db.close();
          document.documentElement.dataset.accountReadHeld = "true";
          const hold = () => {
            if (document.documentElement.dataset.accountReadHeld === "true") store.get("session").onsuccess = hold;
          };
          hold();
        };
      });
      await page.locator('html[data-account-read-held="true"]').waitFor({ state: "attached" });
      await openDevices(page);
      await page.locator(MAP).waitFor();
      await page.locator(LIST).waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      assert.equal(await head.count(), 0, "the signed-in row has not yet appeared");
      const pending = await tops(page);
      await saveEvidence(page, evidence, `account-layout-${width}-${theme}-pending.png`);

      await page.evaluate(() => { delete document.documentElement.dataset.accountReadHeld; });
      await head.waitFor();
      const settled = await tops(page);
      await saveEvidence(page, evidence, `account-layout-${width}-${theme}-settled.png`);
      assert.deepEqual([pending.scrolled, settled.scrolled], [0, 0], "PCs & devices is read at its top, where no scroll anchoring hides a move");
      const shift = { map: settled.map - pending.map, list: settled.list - pending.list };
      changes.push({ width, theme, ...shift });
      console.log(JSON.stringify({ width, theme, pending, settled, shift }));
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(changes.map(({ map, list }) => [map, list]), [[0, 0], [0, 0], [0, 0], [0, 0]], "reading the account must not move the map or the list");
});
