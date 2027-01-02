import { unfolded } from "./unfolded.ts";
import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Limit, Pane, Pc } from "../../../packages/wire/v1.ts";
import type { MockPairedDevice } from "./server-devices.ts";
import type { ScriptedPc } from "./server.ts";
import { acts, gone, see, tap, until, type Ways } from "./ways.ts";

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

const KB = 1024, NONE = { sent: 0, received: 0 };
/** What went out to the PC for its relay. */
function askedOfRelay(page: Page): string[] {
  const all: string[] = [];
  page.on("request", (request) => { const { pathname } = new URL(request.url()); if (request.method() === "POST" && pathname.startsWith("/api/relay/")) all.push(pathname.slice("/api/relay/".length)); });
  return all;
}
const more = async (page: Page): Promise<void> => { await page.locator("summary", { hasText: "More" }).click(); await see(page.getByText("Remote action log")); };
const row = (page: Page, name: string): Locator => page.locator("[data-row]").filter({ hasText: name });
/** A PC that is reached through the relay, by whoever sits at it. */
const online = (pc: ScriptedPc, sessions = 0): void => { pc.gone("question:q1"); pc.dev.relayStatus = { phase: "online", blocked: null, error: null, sessions, direct: { on: false } }; };

export const ACCESS_WAYS: Ways = {
  "all devices are revoked only by a yes, and where the PC cannot save that it says that none was, and can be asked again": { ...DESKTOP, async walk({ page, pc, open }) {
    paired(pc);
    const sent = asked(page, "POST", /\/revoke-all$/), sure = page.getByRole("alertdialog"), all = page.getByRole("button", { name: "Revoke all" }), yes = sure.getByRole("button", { name: "Revoke all" });
    await open("/settings/devices");
    await see(page.getByText("Old phone"));
    await page.locator("summary", { hasText: "More" }).click();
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
    equal(await page.getByText("Account", { exact: true }).filter({ visible: true }).count(), 3);
    await page.locator("summary", { hasText: "More" }).click();
    await see(page.getByText("Remote action log"));
    equal(await page.getByRole("button", { name: "Revoke all" }).count(), 0);
    await acts(page, "Galaxy S25", "Remove");
    await see(page.getByRole("alertdialog").getByText("It stays in your account and on your other PCs."));
  } },

  "whoever does not sign out after all stays signed in, and the PC hears nothing of it": { ...DESKTOP, async walk({ page, pc, open }) {
    paired(pc);
    const sent = asked(page, "DELETE", /^\/(?:api\/auth|v1\/alerts)$/), sure = page.getByRole("alertdialog"), out = page.getByRole("button", { name: "Sign out of this PC" });
    await open("/settings/devices");
    await page.locator("summary", { hasText: "More" }).click();
    for (const no of [() => sure.getByRole("button", { name: "Cancel" }).click(), () => page.keyboard.press("Escape")]) {
      await out.click();
      await has(sure.getByRole("button", { name: "Cancel" }));
      await no();
      await gone(sure);
    }
    deepEqual([sent, pc.dev.signedOut], [[], false]);
    await see(page.getByText("Old phone"));
  } },

  ...Object.fromEntries((["a finger", "a mouse"] as const).map((by): [string, Ways[string]] => [`two quick presses of ${by} on what asks first are no yes, wherever its button stands, and a press after that is`, { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    paired(pc);
    const sent = asked(page, "POST", /\/revoke-all$/), sure = page.getByRole("alertdialog"), all = page.getByRole("button", { name: "Revoke all" }).first(), yes = sure.getByRole("button", { name: "Revoke all" }), no = sure.getByRole("button", { name: "Cancel" });
    await open("/settings/devices");
    await more(page);
    await tap(all);
    await see(yes);
    await Bun.sleep(400);
    const to = (await yes.boundingBox())!, y = to.y + to.height / 2;
    await tap(no);
    await gone(sure);
    // scrolled to where the yes comes up
    await all.evaluate((button, y) => {
      let box = button.parentElement!;
      while (box.scrollHeight <= box.clientHeight + 1) box = box.parentElement!;
      const at = button.getBoundingClientRect();
      box.scrollTop += at.y + at.height / 2 - y;
    }, y);
    await Bun.sleep(200);
    const from = (await all.boundingBox())!, at = [Math.min(to.x + to.width / 2, from.x + from.width - 4), y] as const;
    ok(from.y <= y && y <= from.y + from.height);
    const press = (): Promise<void> => by === "a finger" ? page.touchscreen.tap(...at) : page.mouse.click(...at);
    // with the last one the window comes late, as on a slow computer, and somebody has pressed again by then
    for (const [gap, late] of [[40, 0], [70, 0], [100, 0], [140, 0], [200, 0], [0, 800]] as const) {
      if (late) await page.evaluate(`document.addEventListener("click", () => { for (const end = performance.now() + ${late}; performance.now() < end;); }, { capture: true, once: true })`);
      await press();
      await Bun.sleep(gap);
      await press();
      await Bun.sleep(400);
      deepEqual([gap, sent], [gap, []]);
      // the second one may have come beside the window, which was still on its way
      if (await sure.count() > 0) await tap(no);
      await gone(sure);
    }
    await tap(all);
    await tap(yes);
    await until(() => sent.length === 1);
  } }])),

  "a PC is removed only by a yes, once however often that is pressed, and stays with the reason where it was refused": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const sent = asked(page, "DELETE", /^\/api\/machines\//), sure = page.getByRole("alertdialog"), yes = sure.getByRole("button", { name: "Remove PC" }), remove = { click: (): Promise<void> => acts(page, "맥미니", "Remove PC") };
    const go = pc.hold(/^\/api\/machines\/mini$/);
    await open("/settings/devices");
    // on a busy runner this page alone takes up to ten seconds, and a press has to have its own
    await page.getByRole("button", { name: "Actions for 맥미니" }).waitFor({ timeout: 30_000 });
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
    await page.locator("summary", { hasText: "More" }).click();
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
    await sheet.locator("summary", { hasText: "More" }).click();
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
    const loading = page.locator("[data-account-row]").getByText("…", { exact: true }).filter({ visible: true }), account = page.locator("[data-account-row]").getByText("GitHub", { exact: true }).filter({ visible: true });
    await see(loading);
    equal(await account.count(), 0);
    const before = await top();
    go();
    await see(account);
    equal(await top(), before);
  } },

  ...Object.fromEntries(["en", "ko", "ja", "zh"].flatMap((language) => ([[320, 14], [360, 14], [390, 14], [320, 20]] as const).map(([width, uiFontSize]): [string, Ways[string]] => [`the devices stand at one place on a phone, whatever the account of the PC comes to, ${language}, ${width} px, letters of ${uiFontSize}`, { size: { width, height: 844 }, async walk({ page, pc, open }) {
    paired(pc);
    const ends: Record<string, { is: object; says: Locator }> = {}, account = page.locator("[data-account-row]"), leads = account.locator("a:visible"), alert = account.getByRole("alert");
    const none = { accountId: null, accountProvider: null, accountStrict: null, accountFail: false };
    Object.assign(ends, { in: { is: { ...none, accountId: "0123456789abcdef", accountProvider: "github" }, says: account.getByText("GitHub", { exact: true }).filter({ visible: true }) }, out: { is: none, says: leads }, refused: { is: { ...none, accountStrict: "strict" }, says: alert }, away: { is: { ...none, accountFail: true }, says: alert } });
    // where the card of the devices stands in the page, in every frame
    await page.addInitScript((kept) => {
      localStorage.setItem("ovis:settings", kept);
      const tops = new Set<number>(), look = (): void => {
        const devices = document.querySelector("[data-account-row]")?.closest("section")?.nextElementSibling;
        if (devices) tops.add(Math.round((devices.getBoundingClientRect().top - devices.parentElement!.getBoundingClientRect().top) * 2) / 2);
        requestAnimationFrame(look);
      };
      Object.assign(window, { tops });
      look();
    }, JSON.stringify({ language, uiFontSize }));
    const tops = new Set<number>();
    for (const [end, { is, says }] of Object.entries(ends)) {
      Object.assign(pc.dev, is);
      const go = pc.hold(/account\/status$/);
      await open("/settings/devices");
      await see(page.getByText("Old phone", { exact: true }));
      equal(await leads.count() + await alert.count(), 0, "it is being read");
      go();
      await see(says);
      const [needs, has] = await account.locator("> :first-child").evaluate((all) => [all.scrollHeight, all.clientHeight]);
      ok(needs! <= has! + 1, `${end}: its words take ${needs} px of ${has}`);
      for (const top of await page.evaluate<number[]>("[...tops]")) tops.add(top);
    }
    equal(tops.size, 1, [...tops].join(", "));
  } }]))),

  "a sign-in that the PC refuses says why, and one that ends without an account says that nobody is signed in": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    pc.preferences = { showUsage: true };
    pc.usage = { providers: [{ id: "claude", key: "claude:work", account: "work@example.com", plan: "max", problem: "expired" }], removed: [] };
    pc.signInRefusal = { code: "cli_unavailable", message: "Claude Code is not installed on this PC" };
    const again = page.getByRole("button", { name: "Sign in again to Claude · work@example.com" }), dialog = page.getByRole("dialog", { name: "Sign in to Claude Code" });
    await open("/settings/usage");
    await see(again);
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

  "what went through the relay is told for each PC by session, day and week, within its card on a phone, and not at all where nothing did": { size: { width: 390, height: 844 }, async walk({ page, pc, pcs, open }) {
    online(pc);
    let told = 0;
    page.on("requestfinished", (request) => { if (new URL(request.url()).pathname.endsWith("/relay/usage")) told += 1; });
    await open("/settings/devices");
    await more(page);
    await see(page.getByText("Ovis relay", { exact: true }));
    // this PC and the two behind it have said that nothing did
    await until(() => told >= 3);
    await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
    equal(await page.getByText("Relay data").count(), 0);
    pc.dev.relayUsage = { session: { sent: 2 * KB, received: 3 * KB, seconds: 120 }, today: { sent: 4 * KB, received: 5 * KB }, last_7_days: { sent: 6 * KB, received: 1234567 * KB } };
    pcs.get("mini")!.dev.relayUsage = { session: { ...NONE, seconds: 5 }, today: NONE, last_7_days: { sent: 9 * KB, received: 0 } };
    await page.reload();
    await more(page);
    const tables = page.getByRole("table");
    await until(() => told >= 6);
    await until(async () => await tables.count() === 2);
    // the third PC has none, as nothing of it went that way
    const all = await tables.evaluateAll((every) => every.map((table) => [table.previousElementSibling!.textContent, ...[...table.querySelectorAll("tbody tr")].map((row) => [...row.children].map((cell) => cell.textContent.replace(/\s/g, " ")).join(" | "))]));
    deepEqual(all, [["쓰래드리퍼This PC", "Since Ovis started 2m ago | 2 KB | 3 KB", "Today | 4 KB | 5 KB", "Last 7 days | 6 KB | 1.2 GB"], ["맥미니", "Since Ovis started 5s ago | 0 B | 0 B", "Today | 0 B | 0 B", "Last 7 days | 9 KB | 0 B"]]);
    // the card is what has the edge around it, whatever stands between
    const within = await tables.evaluateAll((every) => every.map((table) => {
      let card: Element = table;
      while (getComputedStyle(card).borderTopLeftRadius === "0px") card = card.parentElement!;
      const { left, right } = card.getBoundingClientRect(), own = table.getBoundingClientRect();
      return card !== document.documentElement && right <= innerWidth && own.left >= left && own.right <= right;
    }));
    deepEqual(within, [true, true]);
    equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  } },

  "a relay that does not start says why, and is tried again from there": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.relayStartError = "Could not start the relay.";
    const sent = askedOfRelay(page), relay = page.getByRole("switch", { name: "Let this PC be reached from anywhere", includeHidden: true });
    await open("/settings/devices");
    await more(page);
    await see(page.getByText("Off. Nothing goes through the relay."));
    await relay.click();
    const sure = page.getByRole("alertdialog"), alert = sure.getByRole("alert").filter({ hasText: "Could not start the relay." });
    await sure.getByRole("button", { name: "Turn on" }).click();
    await see(alert);
    equal(await relay.getAttribute("aria-checked"), "false");
    pc.dev.relayStartError = null;
    await sure.getByRole("button", { name: "Turn on" }).click();
    await see(page.getByText("Online · Incoming connections to this PC (0)"));
    await gone(sure);
    deepEqual([await relay.getAttribute("aria-checked"), sent], ["true", ["start", "start"]]);
  } },

  "the PC gets another name on the relay only by a yes, and keeps the one it has where that failed": { ...DESKTOP, async walk({ page, pc, open }) {
    online(pc, 2);
    pc.dev.devices = [device(1, "Old phone"), device(2, "Phone of the relay", { via_relay: true })];
    Object.assign(pc.dev, { accountId: "0123456789abcdef", accountProvider: "github" });
    const sent = askedOfRelay(page), sure = page.getByRole("alertdialog"), reset = row(page, "Reset relay identity").getByRole("button", { name: "Reset" });
    await open("/settings/devices");
    await more(page);
    await see(page.getByText("Online · Incoming connections to this PC (2)"));
    await reset.click();
    await see(sure.getByText("Phones paired through the relay will need to scan a new code."));
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    deepEqual([sent, pc.dev.relayNames], [[], 0]);
    pc.dev.relayKeepsName = true;
    await reset.click();
    await sure.getByRole("button", { name: "Reset" }).click();
    await see(sure.getByText("Cannot reset the relay identity while this PC's paired device registry is unreadable."));
    deepEqual([pc.dev.relayNames, pc.dev.devices.length], [0, 2]);
    await see(page.getByText("Phone of the relay"));
    pc.dev.relayKeepsName = false;
    await sure.getByRole("button", { name: "Reset" }).click();
    await gone(sure);
    deepEqual([sent, pc.dev.relayNames], [["reset-identity", "reset-identity"], 1]);
    // whoever came by the old name is out, and so the PC is of its account: the page shows neither any more
    await gone(page.getByText("Phone of the relay"));
    await gone(page.locator("[data-account-row]").getByText("GitHub", { exact: true }).filter({ visible: true }));
    await see(page.getByText("Old phone"));
  } },

  "a device that came by the relay and resets its name from beside the PC is out itself, and sees nothing of before": { ...DESKTOP, async walk({ page, pc, open }) {
    online(pc);
    Object.assign(pc.dev, { authVia: "device", devices: [device(1, "Old phone"), device(2, "This browser", { via_relay: true, current: true })] });
    const sure = page.getByRole("alertdialog");
    for (const lost of [false, true]) {
      Object.assign(pc.dev, { signedOut: false, devices: [device(1, "Old phone"), device(2, "This browser", { via_relay: true, current: true })] });
      await open("/settings/devices");
      await more(page);
      await row(page, "Reset relay identity").getByRole("button", { name: "Reset" }).click();
      // where the PC says nothing any more to one that it has let out
      if (lost) await page.route("**/api/health?scope=bridge", (route) => route.abort());
      await sure.getByRole("button", { name: "Reset" }).click();
      await until(() => pc.dev.signedOut);
      await gone(page.getByText("This browser"));
      await gone(page.getByText("Old phone"));
    }
  } },

  "a PC that a page had lost hears for its log how long that was, once the page has it again and not before": { ...DESKTOP, async walk({ page, pc, open }) {
    await open("/");
    await see(page.locator(".agents li").first());
    await page.waitForLoadState("networkidle");
    pc.off = true;
    pc.cut();
    const lost = Date.now();
    await see(page.getByText("No connection").first());
    equal(pc.losses.length, 0);
    const back = Date.now();
    pc.off = false;
    await until(() => pc.losses.length > 0);
    const { events } = pc.losses[0]!, [close, open_] = events;
    deepEqual(events.map(({ kind, visibility, online }) => [kind, visibility, online]), [["close", "visible", true], ["open", "visible", true]]);
    // what was under way comes a moment after the cut still, and of a quiet PC the last word may be some seconds old. It is back no sooner than it can be
    ok(close!.at <= lost + 1_000 && open_!.at >= back && open_!.elapsed_ms === open_!.at - close!.at, JSON.stringify({ lost, back, events }));
  } },

  "a PC that is reached by Tailscale Serve alone offers no relay, and says why": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.relayStatus = { phase: "off", blocked: "serve_only", error: null, sessions: 0 };
    await open("/settings/devices");
    await more(page);
    await see(page.getByText("Blocked: OVIS_TAILSCALE_SERVE_ONLY says tailscale serve is the only way in."));
    equal(await page.getByRole("switch", { name: "Let this PC be reached from anywhere" }).count() + await page.getByText("Reset relay identity").count(), 0);
  } },

  "a device says by which way it is here and how far that is, and one of the relay that has gone says since when": { ...DESKTOP, async walk({ page, pc, open }) {
    online(pc);
    const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString(), one = (id: number, label: string, rest: Partial<MockPairedDevice>): MockPairedDevice => ({ id: String(id).padStart(16, "0"), label, role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: ago(0), current: false, via_relay: true, ...rest });
    pc.dev.devices = [one(1, "Phone here", { connection: { route: "relay", rtt_ms: 41.6, since: ago(3) } }), one(2, "Phone at home", { connection: { route: "lan", rtt_ms: null, since: ago(3) } }), one(3, "Phone that left", { last_seen_at: ago(200) }), one(4, "Browser of the house", { last_seen_at: ago(200), via_relay: undefined } as unknown as Partial<MockPairedDevice>)];
    await open("/settings/devices");
    await see(page.getByText("Phone here"));
    const says = async (label: string): Promise<string> => (await row(page, label).first().innerText()).replaceAll("\n", " ");
    ok((await says("Phone here")).includes("Relay · 42 ms"), await says("Phone here"));
    const home = await says("Phone at home");
    ok(home.includes("Local") && !home.includes(" ms"), home);
    ok((await says("Phone that left")).includes("Offline · 3h ago"), await says("Phone that left"));
    // a browser that is not on the relay may be open all the same
    const house = await says("Browser of the house");
    ok(house.includes("3h ago") && !house.includes("Offline"), house);
    await until(async () => await page.getByRole("button", { name: "Check now" }).count() === 1);
  } },
};
