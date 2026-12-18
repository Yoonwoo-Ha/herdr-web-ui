import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "../apps/host/index.ts";
import { pressInto } from "../apps/host/account/listed-pc.test-helpers.ts";
import { RelayService } from "../apps/host/relay/service.ts";
import { startBunRelay } from "../apps/relay/bun.ts";
import { FakeAccountService } from "../packages/mux/account-service-fake.ts";
import { chromePath } from "./chrome-path.ts";
import { openSettingsPage, sheetRisen } from "./settings-page.ts";
import { ensureBuiltClient, runClientDir } from "./built-client.ts";

await ensureBuiltClient("pc-add-guidance-regression");
await import("./test-herdr.ts");
const dir = mkdtempSync(join(tmpdir(), "pc-add-guidance-"));
const evidence = process.env["UI_EVIDENCE_DIR"];
if (!evidence) throw new Error("UI_EVIDENCE_DIR must name disposable evidence storage");
mkdirSync(evidence, { recursive: true });
const serviceUrl = "https://account.fixture.test";
process.env["OVIS_ACCOUNT_SERVICE_URL"] = serviceUrl;
const account = new FakeAccountService();
account.opensAll = true;
const relay = startBunRelay({ port: 0, limiters: {
  perAddress: { async limit() { return { success: true }; } }, global: { async limit() { return { success: true }; } },
} });
const service = new RelayService({ stateDir: dir, relay: `wss://127.0.0.1:${relay.port}`, connect: url => {
  const target = new URL(url);
  return new WebSocket(`ws://127.0.0.1:${relay.port}${target.pathname}${target.search}`);
} });
const app = createServer({ distDir: runClientDir(), port: 0, hostname: "127.0.0.1", stateDir: dir, token: "", platform: "linux",
  accountOpensAll: true, tailscaleOwner: "fixture@example.test", sidecar: false, registerBridge: false,
  relay: service, accountService: { url: serviceUrl, fetch: account.fetch } });
const base = `http://127.0.0.1:${app.port}`;
const browser = await chromium.launch({ headless: true, executablePath: chromePath(), args: ["--no-sandbox"] });
try {
  assert.equal((await fetch(`${base}/api/relay/start`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } })).status, 200);
  await pressInto(account, app.context.services, "acct_guidance");
  for (const language of ["en", "ko"] as const) for (const width of [390, 1440]) for (const theme of ["light", "dark"] as const) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    try {
      await context.addInitScript(({ language, theme }) => localStorage.setItem("ovis:settings", JSON.stringify({ language, theme })), { language, theme });
      await context.route(`${serviceUrl}/**`, async route => {
        const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type",
          "access-control-allow-methods": "GET, POST, PUT, DELETE" };
        if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
        const body = route.request().postData();
        const response = await account.fetch(route.request().url(), { method: route.request().method(), headers: route.request().headers(),
          ...(body === null ? {} : { body }) });
        await route.fulfill({ status: response.status, headers: { ...Object.fromEntries(response.headers), ...cors }, body: await response.text() });
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(base, { waitUntil: "domcontentloaded" });
      await page.locator(".conn-live").waitFor({ state: "attached" });
      await page.keyboard.press("ControlOrMeta+Shift+Comma");
      await openSettingsPage(page, language === "en" ? "PCs & devices" : "PC와 기기", language === "en" ? "Back to settings" : "설정으로 돌아가기");
      await page.locator('.settings-dialog [data-section="devices"]').getByRole("button", { name: language === "en" ? "Add a connection" : "연결 추가", exact: true }).click();
      const sheet = page.locator(".connect-phone-dialog");
      await sheetRisen(page, ".connect-phone-dialog");
      await sheet.locator('.connect-tabs [data-tab="relay"]').click();
      // signed out of a PC in an account: the sign-in alone, no line above it and never the Add from account prompt (owner, 0.5.10)
      const signin = sheet.getByTestId("connect-signin");
      const provider = signin.getByRole("button", { name: /GitHub/ });
      await provider.waitFor();
      assert.equal(await sheet.getByTestId("pc-add-source-bound").count(), 0);
      assert.equal(await signin.locator("p.settings-description, p.settings-hint").count(), 0);
      // one hairline between the sign-in and the phone's QR code: the QR part's own, none again on the phone part it opens with
      const scan = sheet.locator('[data-testid="connect-account-qr"] > [data-testid="connect-phone-scan"]');
      await scan.waitFor();
      assert.equal(await scan.evaluate((el) => getComputedStyle(el).borderTopWidth), "0px", "no second hairline above the phone's QR code");
      assert.equal(await provider.isEnabled(), true);
      assert.ok(!(await sheet.innerText()).includes("acct_"));
      assert.equal(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth), true, "No horizontal clipping");
      await page.screenshot({ path: join(evidence, `signin-${language}-${width}-${theme}.png`) });
      assert.deepEqual(errors, []);
      console.log(`PASS signin ${language} ${width} ${theme}`);
    } finally { await context.close(); }
  }
} finally {
  await browser.close(); await app.stop(); await service.shutdown(); await relay.stop();
  rmSync(dir, { recursive: true, force: true });
}
