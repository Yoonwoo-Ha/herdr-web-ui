import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Limit, Pane, Pc } from "../protocol/v1.ts";
import type { MockPairedDevice } from "./server-devices.ts";
import type { ScriptedPc } from "./server.ts";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const device = (id: number, label: string, more: Partial<MockPairedDevice> = {}): MockPairedDevice =>
  ({ id: String(id).padStart(16, "0"), label, role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: false, ...more });
/** What went out to the PC that is asked so. */
function asked(page: Page, method: string, path: RegExp): string[] {
  const all: string[] = [];
  page.on("request", (request) => { const { pathname } = new URL(request.url()); if (request.method() === method && path.test(pathname)) all.push(pathname); });
  return all;
}
const has = (on: Locator): Promise<void> => until(() => on.evaluate((one) => one === document.activeElement));
const paired = (pc: ScriptedPc): void => { pc.gone("question:q1"); Object.assign(pc.dev, { authVia: "token", tokenConfigured: true, devices: [device(1, "Old phone"), device(2, "Work Mac")] }); };

export const ACCESS_WAYS: Ways = {
  "all devices are revoked only by a yes, and where the PC cannot save that it says that none was, and can be asked again": { ...DESKTOP, async walk({ page, pc, open }) {
    paired(pc);
    const sent = asked(page, "POST", /\/revoke-all$/), sure = page.getByRole("alertdialog"), all = page.getByRole("button", { name: "Revoke all" }), yes = sure.getByRole("button", { name: "Revoke all" });
    await open("/settings/devices");
    await see(page.getByText("Old phone"));
    await page.getByText("More settings").click();
    await all.click();
    // whoever presses Enter without reading revokes nothing
    await has(sure.getByRole("button", { name: "Cancel" }));
    await page.keyboard.press("Escape");
    await gone(sure);
    deepEqual(sent, []);
    pc.dev.revokeFail = true;
    await all.click();
    await yes.click();
    await see(sure.getByText("Nothing was revoked. Try again."));
    for (const name of ["Old phone", "Work Mac"]) equal(await page.getByText(name, { exact: true }).count(), 1);
    pc.dev.revokeFail = false;
    await yes.click();
    await gone(sure);
    await see(page.getByText("Every paired device was revoked, and the Tailscale devices this PC has seen are kept out."));
    equal(await page.getByText("Old phone", { exact: true }).count(), 0);
    equal(sent.length, 2);
  } },

  "devices that only the account lets in say so, and alone offer no Revoke all": { ...DESKTOP, async walk({ page, pc, open }) {
    paired(pc);
    pc.dev.devices = [device(3, "Galaxy S25", { through_account: true }), device(4, "Office PC", { through_account: true })];
    await open("/settings/devices");
    await see(page.getByText("Galaxy S25"));
    equal(await page.getByText("Through your account").count(), 2);
    await page.getByText("More settings").click();
    await see(page.getByText("Remote action log"));
    equal(await page.getByRole("button", { name: "Revoke all" }).count(), 0);
    await page.getByRole("button", { name: "Remove Galaxy S25 from this PC" }).click();
    await see(page.getByRole("alertdialog").getByText("It stays in your account and on your other PCs."));
  } },

  "whoever does not sign out after all stays signed in, and the PC hears nothing of it": { ...DESKTOP, async walk({ page, pc, open }) {
    paired(pc);
    const sent = asked(page, "DELETE", /^\/(?:api\/auth|v1\/alerts)$/), sure = page.getByRole("alertdialog"), out = page.getByRole("button", { name: "Sign out of this PC" });
    await open("/settings/devices");
    await page.getByText("More settings").click();
    for (const no of [() => sure.getByRole("button", { name: "Cancel" }).click(), () => page.keyboard.press("Escape")]) {
      await out.click();
      await has(sure.getByRole("button", { name: "Cancel" }));
      await no();
      await gone(sure);
    }
    deepEqual([sent, pc.dev.signedOut], [[], false]);
    await see(page.getByText("Old phone"));
  } },

  "a PC is removed only by a yes, once however often that is pressed, and stays with the reason where it was refused": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const sent = asked(page, "DELETE", /^\/api\/machines\//), sure = page.getByRole("alertdialog"), yes = sure.getByRole("button", { name: "Remove PC" }), remove = page.getByRole("button", { name: "Remove PC 맥미니" });
    const go = pc.hold(/^\/api\/machines\/mini$/);
    await open("/settings/devices");
    // on a busy runner this page alone takes up to ten seconds, and a press has to have its own
    await remove.waitFor({ timeout: 30_000 });
    await remove.click();
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    deepEqual(sent, []);
    pc.dev.machineFail = "PC busy";
    await remove.click();
    await yes.click();
    await until(() => sent.length === 1);
    await yes.click({ force: true });
    go();
    await see(sure.getByText("PC busy"));
    deepEqual([sent.length, await page.getByText("맥미니", { exact: true }).count() > 0], [1, true]);
    pc.dev.machineFail = null;
    await yes.click();
    await gone(sure);
    deepEqual(pc.keeps, [["mini", "DELETE", null]]);
  } },

  "one PC always stays in the list, and one that is hidden is still opened by its address": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // the second one is not here any more, and counts for none
    await page.addInitScript(() => { if (!localStorage.getItem("ovis:hidden-pcs")) localStorage.setItem("ovis:hidden-pcs", '["mini","gone-long-ago"]'); });
    await open("/settings/devices");
    await page.getByText("More settings").click();
    const shows = (name: string): Locator => page.getByRole("switch", { name: `Show ${name} in sidebar` }), all = page.getByRole("switch", { name: /^Show .+ in sidebar$/ });
    await see(shows("맥미니"));
    equal(await shows("맥미니").getAttribute("aria-checked"), "false");
    await shows("호스트해치").click();
    const last = all.and(page.locator('[aria-checked="true"]'));
    await until(async () => await last.count() === 1);
    equal(await last.isDisabled(), true);
    ok(!(await page.evaluate(() => localStorage.getItem("ovis:hidden-pcs")))!.includes("gone-long-ago"));
    await page.goto(new URL("/pc/mini/pane/flag/terminal", page.url()).href);
    await see(page.getByRole("heading", { level: 1 }));
    await until(() => new URL(page.url()).pathname === "/pc/mini/pane/flag/terminal");
  } },

  "whoever hides the PC they look at in the settings stands at another one, also once these are closed and after a reload": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const path = (): string => new URL(page.url()).pathname;
    await open("/pc/mini/pane/flag/terminal");
    await see(page.getByRole("heading", { level: 1 }));
    await page.keyboard.press("Control+Shift+Comma");
    const sheet = page.getByRole("dialog", { name: "Settings", exact: true });
    await see(sheet);
    await sheet.getByRole("link", { name: "PCs & devices" }).click();
    await sheet.getByText("More settings").click();
    await sheet.getByRole("switch", { name: "Show 맥미니 in sidebar" }).click();
    await until(async () => await page.evaluate(() => localStorage.getItem("ovis:hidden-pcs")) === '["mini"]');
    if (await sheet.isVisible()) await sheet.getByRole("button", { name: "Close settings" }).click();
    await gone(sheet);
    ok(!path().startsWith("/pc/mini"), path());
    await page.reload();
    await see(page.locator(".agents li, .pc").first());
    ok(!path().startsWith("/pc/mini"), path());
    equal(await page.locator('[data-menu^="pc:/pc/mini|"]').count(), 0);
  } },

  "the devices stay where they are as the account of the PC is read": { ...DESKTOP, async walk({ page, pc, open }) {
    paired(pc);
    Object.assign(pc.dev, { accountId: "0123456789abcdef", accountProvider: "github" });
    const go = pc.hold(/account\/status$/), row = page.getByText("Old phone", { exact: true }), top = async (): Promise<number> => (await row.boundingBox())!.y;
    await open("/settings/devices");
    await see(row);
    // it is on its way still, and says so
    const loading = page.getByText("Loading…", { exact: true }).first(), account = page.getByText("0123456789ab");
    await see(loading);
    equal(await account.count(), 0);
    const before = await top();
    go();
    await see(account);
    equal(await top(), before);
  } },

  "a sign-in that the PC refuses says why, and one that ends without an account says that nobody is signed in": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.preferences = { showUsage: true };
    pc.usage = { providers: [{ id: "claude", key: "claude:work", account: "work@example.com", plan: "max", problem: "expired" }], removed: [] };
    pc.signInRefusal = { code: "cli_unavailable", message: "Claude Code is not installed on this PC" };
    const again = page.getByRole("button", { name: "Sign in again to Claude · work@example.com" }), dialog = page.getByRole("dialog", { name: "Sign in to Claude Code" });
    await open("/settings/usage");
    await again.click();
    await see(dialog.getByText("Claude Code is not installed on this PC"));
    await dialog.getByRole("button", { name: "Done" }).click();
    await gone(dialog);
    pc.signInRefusal = null;
    await again.click();
    await until(() => pc.signIns.length === 1);
    pc.signIn = { ...pc.signIn, ended: true, succeeded: false };
    await see(dialog.getByText("The sign-in ended without signing in."));
  } },

  "nothing of the accounts is asked for or shown before somebody turned that on": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const strip = page.getByRole("button", { name: /^Subscription usage/ }), all = asked(page, "GET", /^\/(?:v1\/limits|api\/(?:usage|cliproxy))/);
    pc.preferences = { showUsage: false };
    pc.put({ ...pc.entities.get("pc") as Pc, usage: false });
    await open("/");
    await see(page.locator(".agents li").first());
    // the news of a PC comes all at once: what it tells next has come after the limits it had
    pc.put({ ...pc.entities.get("pane:pay") as Pane, title: "All is there" });
    await see(page.getByText("All is there").first());
    deepEqual([await strip.count(), all], [0, []]);
    pc.put({ ...pc.entities.get("pc") as Pc, usage: true });
    await see(strip);
  } },

  "a device that only watches is told whose sign-in is over, and has no button for it": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.watch = true;
    pc.put({ ...pc.entities.get("limit:claude|sam@example.com|") as Limit, problem: "signed_out", renew: "claude:one" });
    await open("/");
    await page.getByRole("button", { name: /^Subscription usage/ }).click();
    await see(page.getByRole("listitem", { name: "Claude · sam@example.com" }));
    equal(await page.getByRole("button", { name: /^Sign in again to/ }).count(), 0);
    pc.watch = false;
    pc.cut();
    await see(page.getByRole("button", { name: "Sign in again to Claude · sam@example.com" }));
  } },
};
