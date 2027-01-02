import { unfolded } from "./unfolded.ts";
import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { projectNextSettings } from "../../../packages/wire/preferences.ts";
import type { Pc } from "../../../packages/wire/v1.ts";
import type { ScriptedPc } from "./server.ts";
import { acts, blocks, gone, letsGo, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const PHONE = { size: { width: 390, height: 844 } } as const;

/** A first start: nothing is open on this PC, and it knows of no other. */
function bare(pc: ScriptedPc): void {
  pc.gone(...[...pc.entities.keys()].filter((key) => !key.startsWith("pc")));
  pc.put({ ...pc.entities.get("pc") as Pc, workspaces: [], others: [] });
}

/** What stands in place of all else while the PC does not let this browser in. */
const door = (page: Page): Locator => page.getByRole("heading", { name: "Pair this device" });
/** The six digits as somebody reads them off the PC. */
const type = async (page: Page, code: string): Promise<void> => { await page.getByRole("textbox", { name: "Pairing code" }).fill(code); await page.getByRole("button", { name: "Pair this device" }).click(); };
const shows = (pc: ScriptedPc, code: string): void => { pc.dev.pendingCode = { code, id: "0".repeat(32), expiresAt: Date.now() + 60_000 }; };

/** A browser of a device that gets alerts, through a push service of its own; what it told the PC of the end of them and of itself. */
async function withAlerts(page: Page): Promise<{ told: string[]; signOut: () => Promise<void>; wish: () => Promise<string | null> }> {
  await page.addInitScript(() => {
    // each address that it makes is another one
    let made = 0, subscription: object | null = null;
    const make = (): object => { const endpoint = `https://push.example/${++made}`; return { endpoint, options: { applicationServerKey: null }, toJSON: () => ({ endpoint, keys: { p256dh: "", auth: "" } }), unsubscribe: () => { subscription = null; return Promise.resolve(true); } }; };
    subscription = make();
    const one = { scope: "", active: {}, update: () => Promise.resolve(), pushManager: { getSubscription: () => Promise.resolve(subscription), subscribe: () => Promise.resolve(subscription ??= make()) } };
    Object.assign(globalThis, { Notification: class { static permission = "granted"; static requestPermission = () => Promise.resolve("granted"); }, PushManager: class {} });
    for (const name of ["getRegistration", "register"]) Object.defineProperty(navigator.serviceWorker, name, { value: () => Promise.resolve(one) });
  });
  const told: string[] = [];
  page.on("request", (request) => { const { pathname } = new URL(request.url()); if (request.method() === "DELETE" && (pathname === "/v1/alerts" || pathname === "/api/auth")) told.push(pathname); });
  return {
    told, wish: () => page.evaluate(() => localStorage.getItem("ovis:settings")),
    signOut: async () => { await page.locator("summary", { hasText: "More" }).click(); await page.getByRole("button", { name: "Sign out of this PC" }).click(); await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click(); },
  };
}

export const SETTINGS_DEVICES_WAYS: Ways = {
  "a PC stays awake while agents work until somebody turns that off, and on battery only where they chose that too": { ...DESKTOP, async walk({ page, pc, open }) {
    const more = page.locator("summary", { hasText: "More" }), keeps = page.getByRole("switch", { name: "Keep this PC awake while agents work" }), battery = page.getByRole("switch", { name: "Also on battery" });
    // one that knows no way to do it offers none
    await open("/settings/devices");
    await more.click();
    await see(page.getByText("Remote action log"));
    equal(await keeps.count(), 0);
    pc.awake = { battery: false, is: "holds", working: 2 };
    await open("/settings/devices");
    await more.click();
    equal(await keeps.getAttribute("aria-checked"), "true");
    await see(page.getByText("Awake now: 2 agents are at work."));
    // it has no battery
    equal(await battery.count(), 0);
    pc.awake = { battery: true, is: "battery", working: 2 };
    await see(page.getByText("On battery now: it sleeps as usual."));
    equal(await battery.getAttribute("aria-checked"), "false");
    await battery.click();
    await until(() => pc.preferences["keepAwakeOnBattery"] === true);
    // another device turns it off while this page is open
    pc.preferences["keepAwakeOnBattery"] = false;
    pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
    await until(async () => (await battery.getAttribute("aria-checked")) === "false");
    await keeps.click();
    await until(() => pc.preferences["keepAwake"] === false);
    await gone(battery);
    await gone(page.getByText("On battery now: it sleeps as usual."));
  } },

  "whoever is let in no more stands at the door, and is where they were once a code of the PC lets them in": { ...PHONE, async walk({ page, pc, open }) {
    await open("/pane/count?ws=stock&settings=terminal");
    await see(page.getByRole("heading", { name: "Terminal", level: 1 }));
    await page.getByRole("button", { name: "Close settings" }).tap();
    await until(() => page.url().endsWith("/pane/count"));
    pc.dev.signedOut = true;
    pc.cut();
    await see(door(page));
    equal(await page.locator(".pane, .list").count(), 0);
    // nor is anything of before shown where the PC is off at the next start
    const asks = /\/(?:v1|api)\//;
    await page.route(asks, (route) => route.abort());
    await page.reload();
    await see(door(page));
    equal(await page.locator(".pane, .list").count(), 0);
    await page.unroute(asks);
    await page.reload();
    await see(door(page));
    await type(page, "12 3");
    await see(page.getByText("Enter all 6 digits of the pairing code."));
    await type(page, "111 111");
    const why = page.getByText("That code is wrong, used up or expired.");
    await see(why);
    // the keyboard of a phone covers what stands under the button
    ok((await why.boundingBox())!.y < (await page.getByRole("button", { name: "Pair this device" }).boundingBox())!.y);
    shows(pc, "123456");
    await type(page, "123 456");
    await gone(door(page));
    await see(page.locator(".pane"));
    ok(page.url().endsWith("/pane/count"));
    equal(pc.dev.devices.length, 1);
  } },

  "a code or a token in a place of the history from before the update lets a browser in as somebody goes back to it, and leaves the address": { ...PHONE, async walk({ page, pc, open }) {
    for (const [from, to] of [["/next/pane/pay?pair=123456", "/pane/pay"], [`/next/#auth=${encodeURIComponent(pc.dev.token)}`, "/"]] as const) {
      pc.dev.signedOut = true;
      shows(pc, "123456");
      await open("/pane/count");
      await see(page.getByRole("button", { name: "Open Ovis" }).or(page.getByText("Have an access token instead?")).first());
      // nothing was looked at here yet: a phone that opens at its list goes on to that
      await page.evaluate((from) => { localStorage.removeItem("ovis:next-viewed"); history.replaceState(null, "", from); history.pushState(null, "", "/pane/count"); }, from);
      await page.goBack();
      await until(() => !pc.dev.signedOut);
      await until(() => { const { pathname, search, hash } = new URL(page.url()); return pathname + search + hash === to; }).catch(() => equal(page.url(), to, from));
    }
  } },

  "a code that somebody goes back to while the page still starts lets the browser in too": { ...PHONE, async walk({ page, pc, open }) {
    pc.dev.signedOut = true;
    shows(pc, "123456");
    await open("/pane/count");
    const door = page.getByText("Have an access token instead?");
    await see(door);
    await page.evaluate(() => { history.replaceState(null, "", "/next/pane/pay?pair=123456"); history.pushState(null, "", "/pane/count"); });
    // what this device keeps is slow to come, and the door waits for it
    const other = await page.context().newPage();
    await blocks(other);
    await page.addInitScript("{ const add = window.addEventListener; window.addEventListener = function (kind, ...how) { if (kind === 'popstate') window.hears = true; return add.call(window, kind, ...how); }; }");
    await page.reload({ waitUntil: "commit" });
    await until(() => page.evaluate<boolean>("window.hears === true"));
    equal(await door.count(), 0);
    await page.evaluate("history.back()");
    await until(() => new URL(page.url()).pathname === "/pane/pay");
    equal(await door.count(), 0);
    await letsGo(other);
    await until(() => !pc.dev.signedOut);
    await until(() => !page.url().includes("pair"));
  } },

  "the code of a QR code and the token of a bookmark let a browser in at once, and stay out of the address": { ...PHONE, async walk({ page, pc, open }) {
    pc.dev.signedOut = true;
    shows(pc, "123456");
    await open("/pane/count?pair=123456");
    await see(page.locator(".pane"));
    ok(page.url().endsWith("/pane/count"));
    equal(pc.dev.pendingCode, null);
    // it is in by a pairing of its own now, and spends no other code
    shows(pc, "654321");
    await open("/pane/count?pair=654321");
    await see(page.locator(".pane"));
    ok(await page.evaluate(() => fetch("/api/devices/pair", { method: "POST", headers: { "x-herdr-machine": "1" }, body: JSON.stringify({ code: "654321" }) }).then((answer) => answer.ok)), "the code is still good");

    pc.dev.signedOut = true;
    await open(`/settings/devices#auth=${encodeURIComponent(pc.dev.token)}`);
    await see(page.getByRole("heading", { name: "PCs & devices", level: 1 }));
    ok(page.url().endsWith("/settings/devices"));
    // one that is spent leads to the door, which says so
    pc.dev.signedOut = true;
    await open("/pane/pay?pair=999999");
    await see(page.getByText("That code is wrong, used up or expired."));
    await page.getByText("Have an access token instead?").tap();
    const token = page.getByLabel("Access token"), unlock = page.getByRole("button", { name: "Unlock" });
    await token.fill("no such token");
    await unlock.tap();
    await see(page.getByText("Token does not match."));
    await token.fill(pc.dev.token);
    await unlock.tap();
    await gone(door(page));
    await see(page.locator(".pane"));
  } },

  "whoever signs out in one window is out in the others too, and none of them keeps the name of a pane": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.authVia = "token";
    await open("/pane/count");
    await until(async () => (await page.title()).includes("재고 세기"));
    const other = await page.context().newPage();
    await other.goto(new URL("/settings/devices", page.url()).href);
    await other.locator("summary", { hasText: "More" }).click();
    await other.getByRole("button", { name: "Sign out of this PC" }).click();
    await other.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
    // the PC does not end what a window had open, which would go on telling it
    for (const at of [other, page]) { await see(door(at)); await until(async () => await at.title() === "Ovis"); }
    equal(await page.locator(".pane, .list").count(), 0);
    // one of them is let in, and with it the other
    shows(pc, "123456");
    await type(other, "123456");
    await gone(door(other));
    equal(await page.locator(".pane").count(), 0);
    await page.getByRole("button", { name: "Open Ovis" }).click();
    await see(page.locator(".pane"));
    await other.close();
  } },

  "a token that is typed at the door goes nowhere else when another window lets the browser in meanwhile": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.signedOut = true;
    await open("/pane/count");
    await page.getByText("Have an access token instead?").click();
    await page.getByLabel("Access token").pressSequentially("half a to");
    const other = await page.context().newPage();
    shows(pc, "123456");
    await other.goto(new URL("/pane/pay?pair=123456", page.url()).href);
    await see(other.locator(".pane"));
    const enters = page.getByRole("button", { name: "Open Ovis" });
    await see(enters);
    await page.keyboard.type("ken");
    await page.keyboard.press("Enter");
    deepEqual(pc.typed, []);
    await enters.click();
    await see(page.locator(".pane"));
    equal(await page.locator(".composer [role=combobox]").inputValue(), "");
    await other.close();
  } },

  "a window whose door is still on its way as another one lets the browser in waits for a press too": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // what the worker of the page fetches goes past a route in WebKit
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    await open("/pane/count");
    await see(page.locator(".pane"));
    let come = (): void => {}, asked = 0;
    const held = new Promise<void>((done) => { come = done; });
    await page.context().route(/\/next\/assets\/door-[^/]*\.js/, async (route) => { asked += 1; await held; await route.continue(); });
    pc.dev.signedOut = true;
    pc.cut();
    await gone(page.locator(".pane"));
    // the door is on its way, and held
    await until(() => asked > 0);
    shows(pc, "123456");
    ok(await page.evaluate(() => fetch("/api/devices/pair", { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ code: "123456" }) }).then((answer) => answer.ok)));
    const enters = page.getByRole("button", { name: "Open Ovis" });
    await see(enters);
    equal(await page.locator(".pane").count(), 0);
    come();
    await enters.click();
    await see(page.locator(".pane"));
  } },

  "a token put behind the address of a page that stands is taken off it, and lets the browser in": { ...PHONE, async walk({ page, pc, open }) {
    pc.dev.signedOut = true;
    await open("/pane/count");
    await see(door(page));
    await page.evaluate(() => { location.hash = "auth=another"; });
    await see(page.getByText("Token does not match."));
    // the keyboard of a phone opens for the field that the reason stands under
    ok(await page.getByLabel("Access token").evaluate((field) => field === document.activeElement));
    ok(page.url().endsWith("/pane/count"));
    await page.evaluate((token) => { location.hash = `auth=${encodeURIComponent(token)}`; }, pc.dev.token);
    await gone(door(page));
    await see(page.locator(".pane"));
    ok(page.url().endsWith("/pane/count"));
  } },

  "a link that is opened at the door leads to its own workspace, though its pane has another one's number by now": { ...PHONE, async walk({ page, pc, open }) {
    pc.dev.signedOut = true;
    await open("/pane/log?ws=refund");
    await see(door(page));
    shows(pc, "123456");
    await page.getByRole("textbox", { name: "Pairing code" }).pressSequentially("123456");
    await page.keyboard.press("Enter");
    await until(() => page.url().endsWith("/pane/refund"));
  } },

  "a refusal that was heard once holds though the line breaks right after it": { ...PHONE, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/count");
    await see(page.locator(".pane"));
    await until(() => page.evaluate<boolean>(`new Promise((done) => { indexedDB.open("ovis-next").onsuccess = ({ target }) => { const got = target.result.transaction("kept").objectStore("kept").get("pc:"); got.onsuccess = () => { target.result.close(); done(got.result !== undefined); }; }; })`));
    pc.dev.signedOut = true;
    let asked = 0;
    await page.route(/\/(?:v1|api)\//, (route) => new URL(route.request().url()).pathname === "/api/health" && ++asked === 1 ? route.continue() : route.abort());
    await open("/pane/count?pair=123456");
    await see(door(page));
    equal(await page.locator(".pane, .list").count(), 0);
  } },

  "a code that a browser cannot keep is said to have been in vain": { ...PHONE, async walk({ page, pc, open }) {
    // said by the PC itself: once the worker has the page, what it asks for goes past a route of the browser
    Object.assign(pc.dev, { signedOut: true, pairInVain: true });
    shows(pc, "123456");
    await open("/pane/count?pair=123456");
    await see(page.getByText("Could not confirm this browser is paired."));
    equal(pc.dev.pendingCode, null);
  } },

  "settings devices and account manage devices, pairing codes, PCs, relay, audit, and sign out": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    // whoever came with the access token stays in as every device is revoked, and is out once signed out
    pc.dev.authVia = "token";
    pc.dev.tokenConfigured = true;
    pc.dev.accountId = "acc_1234567890abcdef";
    pc.dev.accountProvider = "github";
    pc.dev.accountFail = true;
    pc.dev.devices = [
      { id: "0000000000000001", label: "Chrome (Mac)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true },
      { id: "0000000000000002", label: "Ovis app (iPhone)", role: "drive", created_at: "2026-12-21T00:00:00Z", last_seen_at: new Date().toISOString(), current: false, via_relay: true, connection: { route: "lan", rtt_ms: 7, since: "2026-12-21T00:00:00Z" } },
    ];
    pc.dev.relayUsage = { session: { sent: 2048, received: 4096, seconds: 120 }, today: { sent: 2048, received: 4096 }, last_7_days: { sent: 10240, received: 20480 } };

    const logs: string[] = [];
    page.on("console", (msg) => logs.push(msg.text()));

    await open("/settings/environments");
    await see(page.getByRole("heading", { name: "PCs & devices", level: 1 }));
    // Account card fails first, then succeeds on Retry
    const accAlert = page.getByRole("alert").filter({ hasText: "Account status failed" });
    await see(accAlert);
    pc.dev.accountFail = false;
    await accAlert.getByRole("button", { name: "Retry" }).click();
    const account = page.locator("[data-account-row]");
    await see(account.getByText("GitHub", { exact: true }).filter({ visible: true }));
    await see(account.getByRole("link", { name: "Manage account" }));
    // the name of the account is for its own page
    equal(await page.getByText("acc_12345678").count(), 0);

    // Devices list + Check now + Rename + Confirm-before-remove
    await see(page.getByText("Chrome · Mac"));
    await see(page.getByText("Ovis app · iPhone"));
    await see(page.getByText("Local · 7 ms"));
    await page.getByRole("button", { name: "Check now" }).click();
    await until(() => pc.dev.deviceChecks === 1);

    await acts(page, "Ovis app · iPhone", "Rename");
    const devInput = page.getByRole("textbox", { name: "Device name" });
    await devInput.fill("Work iPhone");
    await page.getByRole("button", { name: "Save name" }).click();
    await see(page.getByText("Work iPhone"));

    // Removing a device asks first: Cancel keeps it, Confirm removes it
    await acts(page, "Work iPhone", "Remove");
    const dlg = page.getByRole("alertdialog");
    await see(dlg.getByText("Remove Work iPhone from this PC?"));
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await gone(dlg);
    await see(page.getByText("Work iPhone"));
    await acts(page, "Work iPhone", "Remove");
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await gone(page.getByText("Work iPhone"));

    // Pairing code: never in localStorage, URL, or console; leaves page on expiry and on use
    pc.dev.pairTtlMs = 700;
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true });
    // it lies over the settings and goes alone
    await see(sheet);
    await page.keyboard.press("Escape");
    await gone(sheet);
    await see(page.getByRole("dialog", { name: "Settings" }));
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await see(sheet);
    equal(await sheet.evaluate((el) => { const { x, y, width } = el.getBoundingClientRect(); return el.contains(el.ownerDocument.elementFromPoint(x + width / 2, y + 20)); }), true);
    // the relay is off, and digits alone are made only by a press
    equal(pc.dev.pairCounter, 0);
    await sheet.getByRole("button", { name: "Get code" }).click();
    const shownCode = (await sheet.locator("output").textContent())?.replace(/\s/g, "") ?? "";
    equal(shownCode.length, 6);
    const leaked = await page.evaluate((code) => Object.values(localStorage).some((v) => v.includes(code)) || location.href.includes(code), shownCode);
    equal(leaked, false);
    equal(logs.some((l) => l.includes(shownCode)), false);
    // Code leaves the page once expired
    await see(sheet.getByText("This code expired."));
    equal(await sheet.locator("output").count(), 0);

    // Second code leaves the page once used (new device joins)
    pc.dev.pairTtlMs = 60_000;
    await sheet.getByRole("button", { name: "Get code" }).click();
    await see(sheet.locator("output"));
    pc.dev.devices = [...pc.dev.devices, { id: "0000000000000003", label: "Pixel 9", role: "drive", created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), current: false }];
    await gone(sheet.locator("output"));
    await see(page.getByText("Paired: Pixel 9."));

    // Add PC by address: refusal first, then success clears code input
    await sheet.getByRole("tab", { name: "Add PC" }).click();
    pc.dev.addressPcRefusal = "wrong_code";
    await sheet.getByRole("textbox", { name: "PC address" }).fill("https://lab.example.com");
    await sheet.getByRole("textbox", { name: "Pairing code" }).fill("654321");
    await sheet.getByRole("button", { name: "Connect" }).click();
    await see(sheet.getByText("That code is wrong, spent or expired. Show a new code on that PC and type it."));
    // what the PC says of one address is not said of another one that was typed meanwhile
    const later = pc.hold(/machines\/address/), connect = sheet.getByRole("button", { name: "Connect", exact: true });
    await connect.click();
    await see(sheet.getByRole("button", { name: "Connecting" }));
    await sheet.getByRole("textbox", { name: "PC address" }).fill("https://other.example.com");
    later();
    await see(connect);
    equal(await sheet.getByRole("alert").count(), 0);
    pc.dev.addressPcRefusal = null;
    await sheet.getByRole("textbox", { name: "PC address" }).fill("https://lab.example.com");
    await sheet.getByRole("textbox", { name: "Pairing code" }).fill("654321");
    await connect.click();
    await see(sheet.getByText("Added lab."));
    equal(await sheet.getByRole("textbox", { name: "Pairing code" }).inputValue(), "");
    // with no code: a PC that does not know this one by its Tailscale login asks for it, one that does is added
    await sheet.getByRole("textbox", { name: "PC address" }).fill("https://desk.example.ts.net");
    await connect.click();
    await see(sheet.getByText("Type the six-digit code that PC shows."));
    pc.dev.addressPcOwnTailnet = true;
    await connect.click();
    await see(sheet.getByText("Added desk."));
    await sheet.getByRole("button", { name: "Close" }).click();
    await gone(sheet);

    // Other PCs: rename, disconnect, remove with confirmation
    await see(page.getByText("맥미니", { exact: true }));
    await acts(page, "맥미니", "Remove PC");
    await see(page.getByRole("alertdialog").getByText("Remove PC 맥미니?"));
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove PC" }).click();
    await until(() => pc.keeps.some(([id, m]) => id === "mini" && m === "DELETE"));

    // More settings: Show in sidebar, Remote action log, Ovis relay, Relay data, Revoke all, Sign out
    await page.locator("summary", { hasText: "More" }).click();
    await see(page.getByText("/home/me/.ovis/audit.jsonl"));
    await see(page.getByText("Relay data"));
    await see(page.getByText("2 KB"));
    const hideSwitch = page.getByRole("switch", { name: "Show 맥미니 in sidebar" });
    await hideSwitch.click();
    equal(await hideSwitch.getAttribute("aria-checked"), "false");
    ok(JSON.parse(await page.evaluate(() => localStorage.getItem("ovis:hidden-pcs") ?? "[]")).includes("mini"));

    const relaySwitch = page.getByRole("switch", { name: "Let this PC be reached from anywhere" });
    await relaySwitch.click();
    await see(page.getByText("Online · Incoming connections to this PC (0)"));
    await see(page.getByRole("switch", { name: "Direct connection" }));

    // Revoke all asks confirmation first
    await page.getByRole("button", { name: "Revoke all" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke all" }).click();
    await see(page.getByText("Every paired device was revoked, and the Tailscale devices this PC has seen are kept out."));

    // Sign out of this PC asks confirmation first
    await page.getByRole("button", { name: "Sign out of this PC" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
    await see(door(page));
    equal(pc.dev.signedOut, true);
    void pcs;
  } },

  "a device that was removed in the settings' devices stays gone, though a check from before is told only then": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // only what comes through the relay can be checked
    pc.dev.devices = [
      { id: "0000000000000001", label: "Chrome (Mac)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true, via_relay: true },
      { id: "0000000000000002", label: "Old phone", role: "drive", created_at: "2026-12-21T00:00:00Z", last_seen_at: new Date().toISOString(), current: false },
    ];
    // the PC has looked by then, and its answer is long on its way
    const { promise: takes, resolve: goes } = Promise.withResolvers<void>();
    pc.dev.checkComes = takes;
    await open("/settings/environments");
    await see(page.getByText("Old phone"));
    await page.getByRole("button", { name: "Check now" }).click();
    await until(() => pc.dev.deviceChecks === 1);
    await acts(page, "Old phone", "Remove");
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
    // its row has gone, and not only its button, which nobody can press beside the question
    await until(async () => await page.getByText("Old phone").count() === 0);
    goes();
    // the check is over here too
    await until(() => page.getByRole("button", { name: "Check now" }).isEnabled());
    // neither in the list nor told as a new one
    equal(await page.getByText("Old phone").count(), 0);
  } },

  "a check of the devices that takes long tells what has changed since, though the list was read again meanwhile": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const seen = { role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: false } as const;
    pc.dev.devices = [{ ...seen, id: "0000000000000001", label: "Chrome (Mac)", current: true, via_relay: true }, { ...seen, id: "0000000000000002", label: "Old phone" }];
    const { promise: takes, resolve: goes } = Promise.withResolvers<void>();
    pc.dev.checkTakes = takes;
    await open("/settings/environments");
    await see(page.getByText("Old phone"));
    await page.getByRole("button", { name: "Check now" }).click();
    await until(() => pc.dev.deviceChecks === 1);
    await acts(page, "Old phone", "Rename");
    await page.getByRole("textbox", { name: "Device name" }).fill("Work phone");
    await page.getByRole("button", { name: "Save name" }).click();
    await see(page.getByText("Work phone"));
    // one more was let in from elsewhere before the check is over
    pc.dev.devices.push({ ...seen, id: "0000000000000003", label: "Tablet" });
    goes();
    await see(page.getByText("Paired: Tablet."));
    await see(page.getByRole("button", { name: "Actions for Tablet" }));
  } },

  "a device that was removed does not come back by a check from before where the list could not be read since": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const seen = { role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: false } as const;
    pc.dev.devices = [{ ...seen, id: "0000000000000001", label: "Chrome (Mac)", current: true, via_relay: true }, { ...seen, id: "0000000000000002", label: "Old phone" }];
    const { promise: comes, resolve: arrives } = Promise.withResolvers<void>();
    pc.dev.checkComes = comes;
    await open("/settings/environments");
    await see(page.getByText("Old phone"));
    await page.getByRole("button", { name: "Check now" }).click();
    await until(() => pc.dev.deviceChecks === 1);
    pc.dev.devicesFail = true;
    await acts(page, "Old phone", "Remove");
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await see(page.getByRole("alert"));
    pc.dev.devicesFail = false;
    arrives();
    await gone(page.getByText("Old phone"));
    await gone(page.getByRole("alert"));
  } },

  "the first list of the devices shows, though the one asked for after a cut could not be read": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.devices = [{ id: "0000000000000002", label: "Old phone", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: false }];
    const { promise: takes, resolve: goes } = Promise.withResolvers<void>();
    pc.dev.listTakes = takes;
    await open("/settings/environments");
    // the PC has it, and not only the page has sent it
    await until(() => pc.dev.deviceLists > 0);
    // it is on its way as the line is lost, and the page asks again once that is back
    const second = page.waitForResponse((answer) => answer.url().endsWith("/api/devices") && answer.status() === 503);
    pc.dev.devicesFail = true;
    pc.cut();
    await second;
    await see(page.getByRole("alert"));
    goes();
    await see(page.getByText("Old phone"));
    await gone(page.getByRole("alert"));
  } },

  "devices that were all revoked are not told as paired anew by a check from before": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.authVia = "token";
    pc.dev.tokenConfigured = true;
    pc.dev.devices = [{ id: "0000000000000002", label: "Old phone", role: "drive", created_at: "2026-12-21T00:00:00Z", last_seen_at: new Date().toISOString(), current: false, via_relay: true }];
    await open("/settings/environments");
    await see(page.getByText("Old phone"));
    const check = Promise.withResolvers<void>(), list = Promise.withResolvers<void>();
    pc.dev.checkComes = check.promise;
    pc.dev.listTakes = list.promise;
    const checked = page.waitForResponse((answer) => answer.url().endsWith("/api/devices?check=1"));
    await page.getByRole("button", { name: "Check now" }).click();
    await until(() => pc.dev.deviceChecks === 1);
    await page.locator("summary", { hasText: "More" }).click();
    await page.getByRole("button", { name: "Revoke all" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke all" }).click();
    await see(page.getByText("Every paired device was revoked, and the Tailscale devices this PC has seen are kept out."));
    // the check comes first, and only then the list as it is now, with one that the account lets in
    pc.dev.devices = [{ id: "0000000000000003", label: "Account phone", role: "drive", created_at: "2026-12-22T00:00:00Z", last_seen_at: new Date().toISOString(), current: false, through_account: true }];
    check.resolve();
    await (await checked).finished();
    list.resolve();
    await see(page.getByText("Account phone"));
    equal(await page.getByText("Old phone").count(), 0);
    await see(page.getByText("Every paired device was revoked, and the Tailscale devices this PC has seen are kept out."));
  } },

  "settings devices handle refusals with retry, watch-only mode, and an away PC": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.dev.authVia = "device";
    pc.dev.devices = [
      { id: "0000000000000001", label: "My Phone", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: false },
      { id: "0000000000000002", label: "Older Mac", role: "drive", created_at: "2026-12-19T00:00:00Z", last_seen_at: new Date().toISOString(), current: false, remote_revoke: "older" },
    ];
    pcs.get("mini")!.off = true;

    await open("/settings/devices");
    await see(page.getByText("My Phone"));
    // Away second PC is explicitly named as offline
    await see(page.getByText("맥미니", { exact: true }));
    // it is asked for again and again, which is said
    await see(page.getByText("Reconnecting…"));

    // Refused device rename does not alter device name; retry succeeds
    pc.dev.deviceMutateFail = true;
    await acts(page, "My Phone", "Rename");
    await page.getByRole("textbox", { name: "Device name" }).fill("Renamed Phone");
    await page.getByRole("button", { name: "Save name" }).click();
    await see(page.getByText("Could not rename this device. Try again."));
    pc.dev.deviceMutateFail = false;
    await page.getByRole("button", { name: "Save name" }).click();
    await see(page.getByText("Renamed Phone"));

    // Refused device removal keeps device in list and stays retryable in dialog
    pc.dev.revokeFail = true;
    await acts(page, "Renamed Phone", "Remove");
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await see(page.getByRole("alertdialog").getByText("Renamed Phone could not be removed. Try again."));
    pc.dev.revokeFail = false;
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await gone(page.getByText("Renamed Phone"));

    // Older device explains why this device cannot remove it
    await acts(page, "Older Mac", "Remove");
    await see(page.getByRole("alertdialog").getByText("Older Mac can't be removed from this device"));
    await page.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();

    // Failed PC disconnect shows retryable error; failed sign-out stays signed in until confirmed
    pc.dev.machineFail = "PC busy";
    await acts(page, "맥미니", "Disconnect");
    const pcAlert = page.getByRole("alert").filter({ hasText: "PC busy" });
    await see(pcAlert);
    pc.dev.machineFail = null;
    await pcAlert.getByRole("button", { name: "Retry" }).click();
    await gone(pcAlert);
    deepEqual(pc.keeps, [["mini", "PATCH", { enabled: false }]]);

    await page.locator("summary", { hasText: "More" }).click();
    pc.dev.signOutFail = true;
    await page.getByRole("button", { name: "Sign out of this PC" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
    await see(page.getByRole("alertdialog").getByText("Sign-out failed"));
    equal(pc.dev.signedOut, false);
    pc.dev.signOutFail = false;
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
    await see(door(page));

    // Watch-only mode hides all write actions and never sends forbidden writes
    pc.dev.signedOut = false;
    pc.watch = true;
    await open("/settings/devices");
    await see(page.getByText("This device can only watch."));
    // the pane under the settings asks for its changed files before the page knows that it may only watch
    pc.forbidden = 0;
    await see(page.locator("[data-account-row]").getByText("View only").filter({ visible: true }));
    equal(await page.locator("[data-account-row]").getByRole("link").count(), 0);
    equal(await page.getByRole("button", { name: "Connect", exact: true }).count(), 0);
    equal(await page.getByRole("button", { name: /^(?:Actions for|Add$|Reconnect)/ }).count(), 0);
    equal(pc.forbidden, 0);
  } },

  "settings github saves pull requests only after PC confirms, checks multi-PC gh status, and respects watch-only": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.dev.githubStatusFail = true;
    const mini = pcs.get("mini")!;
    mini.dev.githubStatus = { gh: "missing" };
    // Mark hatch offline so we verify live + missing + away in one multi-PC view
    pcs.get("hatch")!.off = true;

    await open("/settings/github");
    await see(page.getByRole("heading", { name: "GitHub", level: 1 }));
    // Multi-PC status: own PC fails first -> retry -> @alice; mini missing -> Install gh; hatch away -> No connection
    await see(page.getByText("Couldn't read gh on this PC."));
    await see(page.getByText("GitHub CLI (gh) is not installed."));
    await see(page.getByRole("link", { name: "Install gh" }));
    await see(page.getByText("호스트해치", { exact: true }));
    await see(page.getByText("No connection"));

    pc.dev.githubStatusFail = false;
    pc.dev.githubStatus = { gh: "found", accounts: [{ host: "github.com", login: "alice", active: true }, { host: "github.com", login: "old", active: false }] };
    await page.getByRole("button", { name: "Retry" }).click();
    await see(page.getByText("@alice"));
    equal(await page.getByText("@old").count(), 0);

    // Show pull requests does NOT flip on failure; Retry saves and updates switch + localStorage
    const prSwitch = page.getByRole("switch", { name: "Show pull requests" });
    equal(await prSwitch.getAttribute("aria-checked"), "true");
    pc.preferencesFail = true;
    await prSwitch.click();
    const prAlert = page.getByRole("alert").filter({ hasText: "Could not save this setting on the PC." });
    await see(prAlert);
    equal(await prSwitch.getAttribute("aria-checked"), "true");
    pc.preferencesFail = false;
    await prAlert.getByRole("button", { name: "Retry" }).click();
    await gone(prAlert);
    equal(await prSwitch.getAttribute("aria-checked"), "false");
    equal(pc.preferences["showPullRequests"], false);

    // GitHub sign-in failure shows alert and stays on Settings; retry opens sign-in terminal pane
    pc.dev.githubSignInFail = true;
    await page.getByRole("button", { name: "Sign in again" }).click();
    await see(page.getByText("Couldn't open the sign-in tab."));
    pc.dev.githubSignInFail = false;
    await page.getByRole("button", { name: "Sign in again" }).click();
    await page.waitForURL("**/pane/gh-signin-1/terminal");
    equal(pc.dev.githubSignIns, 1);

    // Watch-only disables PR toggle and hides GitHub CLI sign-in section
    pc.watch = true;
    await open("/settings/github");
    await see(page.getByText("This device can only watch."));
    equal(await page.getByRole("switch", { name: "Show pull requests" }).isDisabled(), true);
    equal(await page.getByText("GitHub CLI sign-in").count(), 0);
  } },

  "settings devices and github on a phone fit 390px without sideways scrolling": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    pc.dev.accountId = "acc_1234567890abcdef";
    pc.dev.accountProvider = "github";
    pc.dev.devices = [{ id: "0000000000000001", label: "Ovis app (iPhone)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true, via_relay: true }];
    pc.dev.githubStatus = { gh: "found", accounts: [{ host: "github.com", login: "alice", active: true }] };

    await open("/settings");
    await see(page.getByRole("heading", { name: "Settings", level: 1 }));
    await see(page.getByRole("link", { name: "GitHub" }));
    for (const label of ["PCs & devices", "GitHub"]) {
      await page.getByRole("link", { name: label }).tap();
      await see(page.getByRole("heading", { name: label, level: 1 }));
      if (label === "PCs & devices") {
        await see(page.locator("details[open] > summary", { hasText: "More" }));
        equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
        await page.getByRole("button", { name: "Connect", exact: true }).tap();
        await see(page.getByRole("dialog", { name: "Connect", exact: true }));
        equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
        await page.getByRole("dialog", { name: "Connect", exact: true }).getByRole("button", { name: "Close" }).tap();
      } else {
        await see(page.getByText("@alice"));
        equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
      }
      await page.getByRole("link", { name: "Back to settings" }).tap();
      await see(page.getByRole("heading", { name: "Settings", level: 1 }));
    }
    await page.getByRole("button", { name: "Close settings" }).tap();
    await until(() => !new URL(page.url()).pathname.startsWith("/settings"));
  } },

  "a code or a link of the settings' devices ends once nobody sees it any more, and never a newer one of another window": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.relayStatus = { phase: "online", blocked: null, error: null, sessions: 0, direct: { on: false } };
    const parts = (page: Page) => { const sheet = page.getByRole("dialog", { name: "Connect", exact: true }); return { add: page.getByRole("button", { name: "Connect", exact: true }), sheet, digits: sheet.locator("output"), close: sheet.getByRole("button", { name: "Close" }) }; };
    const { add, sheet, digits, close } = parts(page), ended = (): Promise<void> => until(() => pc.dev.pendingCode === null);
    const show = async (): Promise<void> => { await add.click(); await see(digits); ok(pc.dev.pendingCode); };
    await open("/");
    await page.locator("a[href='/settings']").first().click();
    await page.getByRole("link", { name: "PCs & devices" }).click();

    // with the window it stands in, whoever closes it
    await show();
    await close.click();
    await ended();
    await show();
    await page.keyboard.press("Escape");
    await ended();
    // with the page
    await show();
    await page.goBack();
    await ended();
    await open("/settings/devices");
    await show();
    await page.reload();
    await ended();
    await see(add);
    equal(await digits.count(), 0);
    await show();
    await page.goto("about:blank");
    await ended();

    // one that comes only after that is ended as it comes
    await open("/settings/devices");
    const late = pc.hold(/relay\/offer$/), asked = pc.parts.length;
    await add.click();
    await until(() => pc.parts.slice(asked).includes("/api/relay/offer"));
    await close.click();
    await gone(sheet);
    const before = pc.dev.pairCancels.length;
    late();
    await until(() => pc.dev.pairCancels.length === before + 1 && pc.dev.pendingCode === null);

    // the PC keeps one, so that what was made before leaves the page as well
    await show();
    const shown = await digits.textContent();
    // the QR code and the six digits beside it are one
    await see(sheet.getByRole("img", { name: "QR code that pairs a phone through the relay" }));
    equal(shown!.replace(/\s/g, ""), pc.dev.pendingCode!.code);
    await sheet.getByRole("button", { name: "New QR" }).click();
    await until(async () => await digits.textContent() !== shown);
    equal((await digits.textContent())!.replace(/\s/g, ""), pc.dev.pendingCode!.code);
    // nor is it taken any more once somebody calls it off
    await sheet.getByRole("button", { name: "Cancel code" }).click();
    await gone(digits);
    await ended();
    equal(await sheet.getByRole("img").count(), 0);
    await sheet.getByRole("button", { name: "Show QR" }).click();
    await see(digits);
    await close.click();
    await ended();

    // another window made one since: that one stays
    await show();
    const other = await page.context().newPage(), its = parts(other);
    await other.goto(page.url());
    await its.add.click();
    await see(its.digits);
    const newer = pc.dev.pendingCode!.code, cancels = pc.dev.pairCancels.length;
    await close.click();
    await until(() => pc.dev.pairCancels.length === cancels + 1);
    equal(pc.dev.pendingCode?.code, newer);
    await its.close.click();
    await ended();
  } },

  "what a page says as it is left reaches the PC past the worker of the page, each time": { ...DESKTOP, async walk({ page, pc, open }) {
    await open("/");
    await page.evaluate("navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready)");
    // the smallest page there is, which is gone at once: there Chrome lost four of five
    const leaves = async (): Promise<void> => { await page.goto(new URL("/sw.js", page.url()).href); };
    await leaves();
    await until(() => page.evaluate<boolean>("navigator.serviceWorker.controller !== null"));
    const codes = Array.from({ length: 20 }, (_, i) => String(100_000 + i));
    for (const code of codes) {
      await page.evaluate((code) => { addEventListener("pagehide", () => { void fetch("/api/devices/pair/cancel", { method: "POST", keepalive: true, headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ code }) }); }); }, code);
      await leaves();
    }
    const came = (): string[] => codes.filter((code) => pc.dev.pairCancels.some((one) => one.code === code));
    await until(() => came().length === codes.length).catch(() => {});
    deepEqual(came(), codes);
  } },

  "a window of a phone's settings comes from below, darkens them, and a phone's back takes it alone": { ...PHONE, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.tailscale = "missing";
    pc.dev.devices = [{ id: "0000000000000001", label: "My Phone", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true }];
    await open("/settings");
    await page.getByRole("link", { name: "PCs & devices" }).tap();
    const settings = page.getByRole("dialog", { name: "Settings", includeHidden: true }), size = page.viewportSize()!;
    /** At the foot of the screen and as wide, with the page above it out of reach. */
    const isSheet = async (window: Locator): Promise<void> => {
      await until(async () => { const { x, y, width, height } = (await window.boundingBox())!; return x === 0 && width === size.width && Math.round(y + height) === size.height; });
      equal(await settings.evaluate((el) => { const { x, y, width } = el.getBoundingClientRect(); return el.contains(el.ownerDocument.elementFromPoint(x + width / 2, y + 20)); }), false);
      // one shade for the settings, and one over them
      equal(await page.locator("[role=presentation].bg-scrim").count(), 2);
    };
    const connect = page.getByRole("dialog", { name: "Connect", exact: true });
    await page.getByRole("button", { name: "Connect", exact: true }).tap();
    await see(connect);
    await isSheet(connect);
    await connect.getByRole("tab", { name: "Add PC" }).tap();
    equal(await connect.getByRole("link", { name: "Get Tailscale" }).getAttribute("href"), "https://tailscale.com/download/linux");
    await page.goBack();
    await gone(connect);
    await see(settings);
    await acts(page, "My Phone", "Remove");
    const asked = page.getByRole("alertdialog");
    await see(asked);
    await isSheet(asked);
    await until(() => asked.getByRole("button", { name: "Cancel" }).evaluate((no) => no === no.ownerDocument.activeElement));
    // beside it is no as well, however soon, where the finger had not pressed before
    await page.touchscreen.tap(size.width / 2, 100);
    await gone(asked);
    await see(settings.getByText("My Phone"));
    equal(pc.dev.devices.length, 1);
  } },

  "a PC that no phone can open yet offers the relay for it with its warnings, and shows the QR code by itself once it is on": { ...DESKTOP, async walk({ page, pc, open }) {
    bare(pc);
    pc.tailscale = "missing";
    pc.dev.relayWaits = true;
    await open("/settings/devices");
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true }), qr = sheet.getByRole("img", { name: "QR code that pairs a phone through the relay" }), turnOn = sheet.getByRole("button", { name: "Turn on" });
    const search = page.getByRole("searchbox", { name: "Search settings" }), starts = page.getByRole("button", { name: "Connect", exact: true });
    for (const sought of ["phone connect", "add pc", "pair code"]) { await search.fill(sought); await see(starts); }
    await search.fill("");
    await starts.click();
    // what it is for, what it closes and what it may cost stand there before anything is on
    await see(sheet.getByText("Reach this PC from anywhere."));
    await see(sheet.getByText("New browsers will then need a code."));
    const warning = sheet.getByText("Keep SSH or a screen working on this PC");
    await see(warning);
    equal(pc.dev.relayStatus?.phase, "off");
    equal(pc.dev.pendingCode, null);
    // nor is a code that leads nowhere said to be a phone's
    await see(sheet.getByText("Type it on the other device where it opens this PC's Ovis").first());

    await turnOn.click();
    await see(sheet.getByText("Connecting…"));
    equal(await qr.count(), 0);
    // while it closes the gate no other way is begun
    ok(await sheet.getByRole("radio", { name: "Tailscale" }).isDisabled());
    pc.dev.relayWaits = false;
    await see(qr);
    ok(pc.dev.pendingCode);

    // the phone is in, which the window says, and the page as well once that is closed
    pc.dev.devices = [{ id: "0000000000000009", label: "Ovis app (iPhone)", role: "drive", created_at: new Date().toISOString(), last_seen_at: null, current: false, via_relay: true }];
    await gone(qr);
    await see(sheet.getByText("Paired: Ovis app · iPhone."));
    // it is put away on this device, for today's screens as well
    await sheet.getByRole("button", { name: "Dismiss" }).click();
    await gone(warning);
    equal(await page.evaluate(() => localStorage.getItem("ovis:relay-only-warning-dismissed")), "1");
    await sheet.getByRole("button", { name: "Close" }).click();
    await gone(sheet);
    await see(page.getByText("Paired: Ovis app · iPhone."));

    // on already, it takes no other press; and the page loaded anew asks the PC for nothing
    pc.dev.pendingCode = null;
    await page.goto("about:blank");
    await open("/settings/devices");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await see(qr);
    equal(await warning.count(), 0);
    const made = pc.dev.pairCounter;
    await page.reload();
    await see(page.getByRole("button", { name: "Connect", exact: true }));
    equal(await sheet.count(), 0);
    equal(pc.dev.pairCounter, made);
  } },

  "an address that Tailscale has for this PC comes first for a phone, and the relay after it": { ...DESKTOP, async walk({ page, pc, open }) {
    bare(pc);
    pc.servingUrl = "https://workstation.tail1234.ts.net";
    await open("/settings/devices");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true }), qr = sheet.getByRole("img", { name: "QR code that pairs a device with this PC" });
    await see(qr);
    await see(sheet.getByText("workstation.tail1234.ts.net", { exact: true }));
    const turnOn = sheet.getByRole("button", { name: "Turn on" }), by = (name: string): Locator => sheet.getByRole("radio", { name });
    equal(await by("Tailscale").getAttribute("aria-checked"), "true");
    equal(await turnOn.count(), 0);
    // what the relay ends as it comes on leaves the page before that
    const first = pc.dev.pendingCode!.code;
    await by("Relay").click();
    await see(turnOn);
    await until(() => pc.dev.pairCancels.some(({ code }) => code === first));
    equal(await qr.count(), 0);
    equal(pc.dev.relayStatus?.phase, "off");
    await turnOn.click();
    await see(sheet.getByRole("img", { name: "QR code that pairs a phone through the relay" }));
    equal(await qr.count(), 0);
    // and back again
    await by("Tailscale").click();
    await see(qr);
    await until(() => pc.dev.pairCancels.some(({ id }) => id !== undefined));
    await by("Relay").click();
    await see(sheet.getByRole("img", { name: "QR code that pairs a phone through the relay" }));
    // the button that had the keyboard is gone, and Escape closes the window all the same
    await page.keyboard.press("Escape");
    await gone(sheet);
  } },

  "whoever wants a phone here without the relay is led through each step of Tailscale, down to a QR code": { ...DESKTOP, async walk({ page, pc, open }) {
    bare(pc);
    pc.tailscale = "missing";
    await open("/settings/devices");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true });
    await sheet.getByRole("radio", { name: "Tailscale" }).click();
    equal(await sheet.getByRole("link", { name: "Get Tailscale" }).getAttribute("href"), "https://tailscale.com/download/linux");
    // it is asked again while the step stands there: it was installed, turned on and signed in to elsewhere
    pc.platform = "darwin";
    pc.tailscale = "stopped";
    await sheet.getByRole("button", { name: "Open Tailscale" }).click();
    await until(() => pc.tailscaleAsks.join() === "open");
    pc.tailscale = "running";
    pc.serveCommand = "tailscale serve --bg --https=443 http://127.0.0.1:7317";
    pc.serveRefusal = { code: "tailscale_refused", operator: true };
    const serve = sheet.getByRole("button", { name: "Open with Tailscale" });
    await serve.click();
    await see(sheet.getByText(pc.serveCommand));
    await see(sheet.getByText("sudo tailscale set --operator=$USER"));
    pc.serveRefusal = null;
    await serve.click();
    // there is an address now, and with it what somebody came for
    await see(sheet.getByText("workstation.tail1234.ts.net", { exact: true }));
    await see(sheet.getByRole("img", { name: "QR code that pairs a device with this PC" }));
    equal(pc.dev.relayStatus?.phase, "off");
  } },

  "a PC that can offer a phone no way says why, and gives no code as if it were one": { ...DESKTOP, async walk({ page, pc, open }) {
    bare(pc);
    pc.tailscale = "missing";
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true }), start = async (): Promise<void> => {
      await page.goto("about:blank");
      await open("/settings/devices");
      await page.getByRole("button", { name: "Connect", exact: true }).click();
      await see(sheet);
    };
    const code = sheet.getByRole("button", { name: "Get code" });
    // only `tailscale serve` leads in: that is the way that stands there, with no press before it, and no code, which could be typed nowhere
    pc.dev.relayStatus = { phase: "off", blocked: "serve_only", error: null, sessions: 0 };
    await start();
    await see(sheet.getByText("OVIS_TAILSCALE_SERVE_ONLY says tailscale serve is the only way in."));
    await see(sheet.getByRole("link", { name: "Get Tailscale" }));
    equal(await sheet.getByRole("button", { name: "Turn on" }).count(), 0);
    equal(await code.count() + await sheet.getByRole("img").count() + pc.dev.pairCounter, 0);
    // once it does there is a place for one
    pc.tailscale = "running";
    pc.serveCommand = "tailscale serve --bg --https=443 http://127.0.0.1:7317";
    await sheet.getByRole("button", { name: "Open with Tailscale" }).click();
    await see(sheet.getByRole("img", { name: "QR code that pairs a device with this PC" }));
    pc.tailscale = "missing";
    pc.servingUrl = pc.serveCommand = null;
    pc.dev.pairCounter = 0;
    // the relay lets the PC in by an account alone; a proxy or another PC may still lead here
    pc.dev.relayStatus = { phase: "error", blocked: null, error: "refused", sessions: 0, pass: { state: "no_account", relay: "missing", enforce_at: null, refused: true } };
    await start();
    await see(sheet.getByText("The Ovis relay needs an Ovis account."));
    await see(sheet.getByRole("link", { name: "Sign in to Ovis" }));
    await see(code);
    equal(await sheet.getByRole("img").count() + pc.dev.pairCounter, 0);
    // it does not start
    pc.dev.relayStatus = { phase: "off", blocked: null, error: null, sessions: 0 };
    pc.dev.relayStartError = "no key store";
    await start();
    await sheet.getByRole("button", { name: "Turn on" }).click();
    await see(sheet.getByRole("alert").getByText("Couldn't turn it on: no key store"));
    equal(await sheet.getByRole("alert").count(), 1);
    pc.dev.relayStartError = null;
    await sheet.getByRole("button", { name: "Retry" }).click();
    await see(sheet.getByRole("img", { name: "QR code that pairs a phone through the relay" }));
    // whoever only watches is sent to the PC
    pc.watch = true;
    await page.goto("about:blank");
    await open("/settings/devices");
    await see(page.getByText("Open Ovis on the PC itself to add a connection."));
    equal(await page.getByRole("button", { name: "Connect", exact: true }).count(), 0);
  } },

  "a browser that is let in only while no device is paired stays in as the relay is turned on for a phone": { ...DESKTOP, async walk({ page, pc, open }) {
    bare(pc);
    pc.dev.authVia = "open";
    pc.dev.ownWindow = false;
    await open("/settings/devices");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true });
    // cookies are off: it would be out, so nothing is turned on
    pc.dev.pairRefused = true;
    await sheet.getByRole("button", { name: "Turn on" }).click();
    await see(sheet.getByRole("alert"));
    equal(pc.dev.relayStatus?.phase, "off");
    pc.dev.pairRefused = false;
    await sheet.getByRole("button", { name: "Turn on" }).click();
    await see(sheet.getByRole("img", { name: "QR code that pairs a phone through the relay" }));
    await see(sheet.getByText("This browser is connected first."));
    equal(pc.dev.signedOut, false);
    equal(pc.dev.devices.length, 1);
  } },

  "about names the version of an Ovis that cannot update itself, and updates herdr": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.unmanaged = true;
    pc.herdrUpdate = { phase: "idle", output: null };
    await open("/settings/about");
    await see(page.getByText("Running v0.5.19"));
    await see(page.getByText("Start with bun run start or the herdr plugin to enable updates."));
    const update = page.getByRole("button", { name: "Update herdr" });
    await update.click();
    await see(page.getByText("Updating herdr…"));
    equal(await update.isDisabled(), true);
    pc.herdrUpdate = { phase: "error", output: "no space left on device" };
    await see(page.getByRole("alert").getByText("no space left on device"));
    equal(await update.isDisabled(), false);
  } },

  "a release is installed from the settings once somebody said so, and only the one that was shown": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const update = page.getByRole("button", { name: "Update and restart" }), check = page.getByRole("button", { name: "Check for updates" }), sure = page.getByRole("alertdialog", { name: "Update and restart" }), yes = sure.getByRole("button", { name: "Update and restart" });
    const offered = { managed: true, latest_revision: "b".repeat(40), latest_version: "0.6.0", available: true, checked_at: "2026-12-27T00:00:00Z", revision_bound_install: true };
    pc.releases = { ...offered, available: false };
    await open("/settings/about");
    await see(page.getByText("Up to date."));
    pc.releases = offered;
    await check.press("Enter");
    await see(page.getByText("Version v0.6.0 is available."));
    equal(await update.evaluate((one) => one === document.activeElement), true);
    // it starts anew under whoever works there: nothing goes out before somebody says so
    await update.click();
    await see(sure.getByText("herdr sessions keep running"));
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    deepEqual(pc.updateAsks, [{ path: "/api/updates/check", body: {} }]);
    pc.updateRefusal = { code: "update_offer_changed", message: "A different update is on offer now." };
    await update.click();
    await yes.click();
    await see(page.getByRole("alert").getByText("A newer release was published after you chose this update"));
    pc.updateRefusal = null;
    await update.press("Enter");
    await see(sure);
    pc.releases = { ...offered, phase: "building" };
    await yes.press("Enter");
    await gone(sure);
    // it is off by now, and has the keyboard all the same
    await until(() => update.evaluate((one) => one === document.activeElement));
    await see(page.getByRole("status").getByText("Installing dependencies and building…"));
    deepEqual(pc.updateAsks.slice(1), [1, 2].map(() => ({ path: "/api/updates/install", body: { expected_revision: offered.latest_revision } })));
    equal(await update.isDisabled(), true);
    // nobody answers while the PC starts anew
    pc.releases = { ...offered, phase: "restarting" };
    await see(page.getByRole("status").getByText("Restarting the bridge…"));
    pc.appVersion = "0.6.0";
    pc.releases = { ...offered, available: false };
    await see(page.getByText("Running v0.6.0"));
    await see(page.getByText("Up to date."));
    pc.releases = { ...offered, phase: "error", error: "Ovis 0.7.0 needs Bun 1.5 or newer." };
    await open("/settings/about");
    await see(page.getByRole("alert").getByText("Ovis 0.7.0 needs Bun 1.5 or newer."));
    await see(update);
    // a PC that would install whatever it finds is not asked
    pc.releases = { ...offered, revision_bound_install: undefined };
    await open("/settings/about");
    await see(page.getByText("Restart Ovis on this PC to update from here"));
    equal(await update.count(), 0);
  } },

  "an install whose answer was lost says how it failed once the PC does": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.releases = { managed: true, latest_revision: "b".repeat(40), latest_version: "0.6.0", available: true, checked_at: "2026-12-27T00:00:00Z", revision_bound_install: true };
    // Playwright does not see in WebKit what the worker of the page asks for
    await page.addInitScript("const asks = fetch; let lost = 0; globalThis.fetch = (of, how) => { const said = asks(of, how); return String(of?.url ?? of).endsWith('/api/updates/install') ? said.then(() => { if (++lost === 1) throw new TypeError('lost'); return new Response('Bad Gateway', { status: 502 }); }) : said; }");
    await open("/settings/about");
    // no answer at all, and one of something on the way to the PC
    for (const times of [1, 2]) {
      await page.getByRole("button", { name: "Update and restart" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Update and restart" }).click();
      await until(() => pc.updateAsks.length === times);
      await see(page.getByRole("alert").getByText("It may have been done all the same"));
    }
    // it failed before it had looked for releases again
    pc.releases = { ...pc.releases, phase: "error", error: "Could not reach GitHub." };
    await page.getByRole("alert").getByText("Could not reach GitHub.").waitFor({ timeout: 20_000 });
  } },

  "the counts stand as the last press left them, though the answer to an earlier one comes after it": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.telemetryEnabled = false;
    // the first answer waits until it is let go
    await page.addInitScript("const asks = fetch; let first = true; globalThis.fetch = async (of, how) => { const said = await asks(of, how); if (first && how?.method === 'POST' && String(of?.url ?? of).endsWith('/api/telemetry')) { first = false; await new Promise((go) => { globalThis.letGo = go; }); } return said; }");
    await open("/settings/about");
    const counts = page.getByRole("switch", { name: "Send anonymous usage counts" }), search = page.getByRole("searchbox", { name: "Search settings" });
    await counts.click();
    await until(() => pc.telemetryEnabled);
    await search.fill("usage counts");
    const found = page.getByRole("region", { name: "Search results" }).getByRole("switch", { name: "Send anonymous usage counts" });
    await until(async () => await found.getAttribute("aria-checked") === "true");
    await found.click();
    await until(async () => await found.getAttribute("aria-checked") === "false");
    await page.evaluate("letGo()");
    await search.fill("");
    await gone(found);
    await until(() => counts.isEnabled());
    equal(await counts.getAttribute("aria-checked"), "false");
    equal(pc.telemetryEnabled, false);
  } },

  "the counts stand the same on their page and in the search over it, also where they cannot be read again": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.telemetryEnabled = false;
    await open("/settings/about");
    const counts = page.getByRole("switch", { name: "Send anonymous usage counts" }), search = page.getByRole("searchbox", { name: "Search settings" });
    await see(counts);
    equal(await counts.getAttribute("aria-checked"), "false");
    await search.fill("usage counts");
    const found = page.getByRole("region", { name: "Search results" }).getByRole("switch", { name: "Send anonymous usage counts" });
    await see(found);
    pc.countsUnread = true;
    await found.click();
    await until(async () => await found.getAttribute("aria-checked") === "true");
    await search.fill("");
    await gone(found);
    equal(await counts.getAttribute("aria-checked"), "true");
  } },

  "the counts are turned off and on in the settings, and a device that only watches does neither that nor an update": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/settings/about");
    const counts = page.getByRole("switch", { name: "Send anonymous usage counts" }), stands = async (on: boolean): Promise<void> => until(async () => await counts.getAttribute("aria-checked") === String(on));
    await stands(true);
    await counts.click();
    await stands(false);
    deepEqual([pc.telemetryReadings, pc.telemetryEnabled], [[{ enabled: false }], false]);
    await page.getByText("What is sent").click();
    await see(page.getByText('"runtime": "herdr"'));
    await counts.click();
    await stands(true);
    equal(pc.telemetryEnabled, true);
    pc.releases = { managed: true, latest_revision: "b".repeat(40), latest_version: "0.6.0", available: true, revision_bound_install: true };
    pc.watch = true;
    await open("/settings/about");
    await see(page.getByText("Version v0.6.0 is available."));
    await see(page.getByText("Send anonymous usage counts"));
    equal(await page.getByRole("button", { name: "Update and restart" }).count() + await page.getByRole("button", { name: "Check for updates" }).count() + await counts.count(), 0);
    pc.watch = false;
    pc.countsBlocked = true;
    await open("/settings/about");
    await see(page.getByText("Turned off on this PC by OVIS_TELEMETRY=0"));
    equal(await counts.count(), 0);
  } },

  "an update of herdr that no answer came for is uncertain only until the PC says how it ended": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.herdrUpdate = { phase: "idle", output: null };
    // Playwright does not see in WebKit what the worker of the page asks for
    await page.addInitScript("const asks = fetch; globalThis.fetch = (of, how) => how?.method === 'POST' && String(of?.url ?? of).endsWith('/api/herdr/update') ? Promise.reject(new TypeError('lost')) : asks(of, how)");
    await open("/settings/about");
    const unsure = page.getByRole("alert").getByText("It may have been done all the same");
    await page.getByRole("button", { name: "Update herdr" }).click();
    await see(unsure);
    pc.herdrUpdate = { phase: "error", output: "no space left on device", finished_at: "2026-12-27T00:00:00.000Z" };
    await page.getByRole("alert").getByText("no space left on device").waitFor({ timeout: 20_000 });
    equal(await unsure.count(), 0);
  } },

  "whoever says yes to a question of the settings has the keyboard again where they asked": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    await open("/settings/permissions");
    const asks = page.getByRole("switch", { name: "Skip every permission" }), question = page.getByRole("alertdialog");
    for (const answer of ["Cancel", "Apply"]) {
      await asks.focus();
      await page.keyboard.press("Enter");
      await question.getByRole("button", { name: answer }).press("Enter");
      await gone(question);
      await until(() => asks.evaluate((one) => one === document.activeElement));
    }
  } },

  "the button that empties the search of the list does so also once the field has lost the keyboard": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/");
    const field = page.getByRole("searchbox", { name: "Search" }).first();
    await field.fill("retry");
    await field.evaluate((one: HTMLElement) => one.blur());
    await page.getByRole("button", { name: "Clear search" }).click();
    await until(async () => await field.inputValue() === "");
    await gone(page.getByRole("button", { name: "Clear search" }));
  } },

  "the settings name the PCs whose usage could not be read, and count what was changed of the devices": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    pcs.get("mini")!.off = true;
    await open("/settings/usage");
    await page.getByRole("radio", { name: "Remaining" }).click();
    await see(page.getByText("Offline or unavailable: 맥미니"));
    await page.getByRole("link", { name: "PCs & devices" }).click();
    const fold = page.locator("summary", { hasText: "More" });
    await see(fold);
    equal(await fold.innerText(), "More");
    await page.getByRole("switch", { name: "Keep screen on" }).click();
    await see(fold.getByText("1 changed"));
  } },

  "the list of the settings on a phone and each page about agents, connections and Ovis itself go down to their last row": { size: { width: 390, height: 480 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.relayStatus = { phase: "online", blocked: null, error: null, sessions: 0, direct: { on: false } };
    const sheet = page.getByRole("dialog", { name: "Settings", exact: true }), stuck: string[] = [];
    for (const each of ["", "/agents", "/permissions", "/models", "/usage", "/runtime", "/devices", "/github", "/experimental", "/about"]) {
      await open(`/settings${each}`);
      await see(each ? sheet.locator("section").first() : sheet.getByRole("link", { name: "About" }));
      if (each === "/devices") { await sheet.locator("summary", { hasText: "More" }).click(); await see(sheet.getByText("Show in sidebar")); }
      // what a script alone can move does not count
      const ends = (): Promise<boolean> => sheet.evaluate((all) => {
        const box = [...all.querySelectorAll("*")].find((one) => ["auto", "scroll"].includes(getComputedStyle(one).overflowY));
        if (!box) return false;
        box.scrollTop = box.scrollHeight;
        return Math.max(...[...box.children].map((one) => one.getBoundingClientRect().bottom)) <= innerHeight + 1;
      });
      if (!await ends()) { await Bun.sleep(500); if (!await ends()) stuck.push(each || "the list"); }
    }
    deepEqual(stuck, []);
  } },

  "a code that this browser took to pair itself in the settings' devices, and could not use, ends at once": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.devices = [];
    pc.dev.authVia = "open";
    const pair = page.getByRole("button", { name: "Pair this device now" });
    pc.dev.pairRefused = true;
    await open("/settings/devices");
    await pair.click();
    await see(page.getByText("Device store unavailable"));
    await until(() => pc.dev.pendingCode === null);
    equal(pc.dev.pairCancels.length, 1);

    // one that was used is not asked back
    pc.dev.pairRefused = false;
    await pair.click();
    await gone(pair);
    await until(() => pc.dev.devices.some(({ current }) => current));
    equal(pc.dev.pairCancels.length, 1);
  } },

  "a device that uses the code of the settings' devices at once takes it off the page": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.devices = [{ id: "0000000000000001", label: "Chrome (Mac)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true }];
    pc.dev.usesAtOnce = { id: "0000000000000002", label: "Pixel 9", role: "drive", created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), current: false };
    await open("/settings/devices");
    await see(page.getByText("Chrome · Mac"));
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true });
    await sheet.getByRole("button", { name: "Get code" }).click();
    await see(page.getByText("Paired: Pixel 9."));
    await gone(sheet.locator("output"));
  } },

  "whoever ends the way in of this browser in the settings' devices comes to the sign-in, with nothing left of before": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const own = page.getByText("Chrome · Mac"), sure = page.getByRole("alertdialog");
    const begin = async (via: "device" | "local"): Promise<void> => {
      Object.assign(pc.dev, { signedOut: false, authVia: via });
      pc.dev.devices = ["Chrome (Mac)", "iPad"].map((label, i) => ({ id: `000000000000000${i + 1}`, label, role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: via === "device" && i === 0 }));
      await open("/settings/devices");
      await see(own);
      await page.locator("summary", { hasText: "More" }).click();
    };
    const out = async (): Promise<void> => {
      await see(door(page));
      equal(await own.count(), 0);
      ok(page.url().endsWith("/settings/devices"));
    };
    // this one is taken off the PC
    await begin("device");
    await acts(page, "Chrome · Mac", "Remove");
    await sure.getByRole("button", { name: "Remove" }).click();
    await out();
    // all of them are
    await begin("device");
    await page.getByRole("button", { name: "Revoke all" }).click();
    await sure.getByRole("button", { name: "Revoke all" }).click();
    await out();
    // it is signed out, also where the answer to that was lost on its way
    for (const lost of [false, true]) {
      await begin("device");
      if (lost) await page.route("**/api/auth", async (route) => { await route.fetch(); await route.abort(); });
      await page.getByRole("button", { name: "Sign out of this PC" }).click();
      await sure.getByRole("button", { name: "Sign out" }).click();
      await out();
    }
    // the PC's own window stays as every device goes, and another one that is taken off changes nothing here
    await begin("local");
    await acts(page, "iPad", "Remove");
    await sure.getByRole("button", { name: "Remove" }).click();
    await gone(page.getByText("iPad"));
    await see(own);
    await page.getByRole("button", { name: "Revoke all" }).click();
    await sure.getByRole("button", { name: "Revoke all" }).click();
    await see(page.getByText("Every paired device was revoked, and the Tailscale devices this PC has seen are kept out."));
    await see(page.getByText("No devices paired yet."));
    equal(await door(page).count(), 0);
  } },

  "no alert comes to a browser any more that was signed out in the settings' devices, and they are wanted as before": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.authVia = "device";
    pc.dev.devices = [{ id: "0000000000000001", label: "Chrome (Mac)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true }];
    const { told, signOut, wish } = await withAlerts(page);
    await open("/settings/devices");
    const before = await wish(), other = await page.context().newPage();
    await other.goto(new URL("/settings/chat", page.url()).href);
    // no other window gets a new address for them while the PC still takes one from this browser
    const goOn = pc.hold(/^\/api\/auth$/), mayTurn = (): Promise<boolean> => other.evaluate(() => navigator.locks.request("ovis-next-alerts", { ifAvailable: true }, (turn) => turn !== null));
    await until(mayTurn);
    await signOut();
    await until(() => pc.parts.includes("/api/auth"));
    equal(await mayTurn(), false);
    goOn();
    await see(door(page));
    deepEqual(told, ["/v1/alerts", "/api/auth"]);
    equal(await wish(), before);
    await other.close();
  } },

  "a device that has its alerts off sends none to try them, and one that its browser has no address for says so": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await withAlerts(page);
    await open("/settings/alerts");
    const send = page.getByRole("button", { name: "Send test" }), again = page.getByRole("button", { name: "Turn alerts on again" });
    await see(send);
    await page.evaluate(async () => { await (await (await navigator.serviceWorker.getRegistration())!.pushManager.getSubscription())!.unsubscribe(); });
    await send.click();
    await see(page.getByText("This device's push subscription is missing. Turn alerts on again."));
    deepEqual(pc.alertsTried, []);
    await again.click();
    await see(page.getByText("Alerts are on."));
    const turn = page.getByRole("switch", { name: "Get alerts" });
    equal(await turn.isChecked(), true);
    await turn.click();
    await until(async () => !await turn.isChecked() && await turn.isEnabled());
    // to try them would have to turn them on
    equal(await send.count(), 0);
    deepEqual(pc.alertsTried, []);
  } },

  "an alert to try them is sent to this device, and one that has lost its address turns them on again": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await withAlerts(page);
    await open("/settings/alerts");
    const send = page.getByRole("button", { name: "Send test" }), again = page.getByRole("button", { name: "Turn alerts on again" });
    await see(send);
    const goOn = pc.hold(/^push\/test$/);
    await send.click();
    await see(page.getByRole("button", { name: "Sending…", disabled: true }));
    goOn();
    await see(page.getByText("Test notification sent. Check this device for the alert."));
    deepEqual(pc.alertsTried, ["https://push.example/1"]);
    pc.alertTryFails = { status: 502, code: "push_failed" };
    await send.click();
    await see(page.getByText("Could not send the test notification. Try again."));
    equal(await again.count(), 0);
    pc.alertTryFails = { status: 410, code: "subscription_gone" };
    await send.click();
    await see(page.getByText("The push service retired this device's subscription. Turn alerts on again to make a new one."));
    await again.click();
    await see(page.getByText("Alerts are on."));
    await gone(again);
    pc.alertTryFails = null;
    await send.click();
    await see(page.getByText("Test notification sent. Check this device for the alert."));
    equal(pc.alertsTried.at(-1), "https://push.example/2");
    // the PC has the new address, and not only this browser
    ok(pc.alertPuts.some((put) => JSON.stringify(put).includes('"https://push.example/2"')));
    // a page of whatever stands before the PC is no word of it
    pc.alertTryFails = { status: 200, code: "signed_out" };
    await send.click();
    await see(page.getByText("Could not send the test notification. Try again."));
    pc.alertTryFails = { status: 403, code: "read_only" };
    await send.click();
    await see(page.getByText("This device can only watch."));
    ok(await send.isDisabled());
  } },

  "a window that hangs over the alerts keeps no other one from being signed out, nor its alerts coming": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.authVia = "device";
    pc.dev.devices = [{ id: "0000000000000001", label: "Chrome (Mac)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true }];
    const { told, signOut } = await withAlerts(page), other = await page.context().newPage();
    await open("/settings/devices");
    await other.goto(new URL("/settings/chat", page.url()).href);
    await other.evaluate(() => { void navigator.locks.request("ovis-next-alerts", () => new Promise(() => {})); });
    await until(() => other.evaluate(() => navigator.locks.request("ovis-next-alerts", { ifAvailable: true }, (turn) => turn === null)));
    await signOut();
    await see(door(page));
    deepEqual(told, ["/v1/alerts", "/api/auth"]);
    await other.close();
  } },

  "a PC hidden from the list in another window stays so when the settings of this one hide one too": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const other = await page.context().newPage(), mini = { name: "Show 맥미니 in sidebar" }, hatch = { name: "Show 호스트해치 in sidebar" }, now = (at: Page, of: { name: string }): Promise<string | null> => at.getByRole("switch", of).getAttribute("aria-checked");
    await open("/settings/devices");
    await other.goto(page.url());
    // these settings are there only after 3 s in WebKit, and on a busy machine after nearly 10 s: a press before that has no time left. And what is pressed stands in front, as WebKit seldom draws a page behind another one
    for (const at of [page, other]) await see(at.locator("summary", { hasText: "More" }));
    for (const at of [page, other]) { await at.bringToFront(); await at.locator("summary", { hasText: "More" }).click(); await see(at.getByRole("switch", mini)); }
    await other.getByRole("switch", mini).click();
    await until(async () => await now(page, mini) === "false");
    await page.bringToFront();
    await page.getByRole("switch", hatch).click();
    await until(async () => await now(other, hatch) === "false");
    deepEqual([await now(page, mini), await now(other, mini), await now(page, hatch)], ["false", "false", "false"]);
    equal(await page.evaluate(() => (JSON.parse(localStorage.getItem("ovis:hidden-pcs") ?? "[]") as string[]).length), 2);
    await other.close();
  } },

  "pull requests turned off in another window are off in the settings of this one too": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const other = await page.context().newPage(), prs = { name: "Show pull requests" }, now = (at: Page): Promise<string | null> => at.getByRole("switch", prs).getAttribute("aria-checked");
    await open("/settings/github");
    await other.goto(page.url());
    for (const at of [page, other]) { await see(at.getByRole("switch", prs)); equal(await now(at), "true"); }
    await other.getByRole("switch", prs).click();
    await until(() => pc.preferences["showPullRequests"] === false);
    await until(async () => await now(page) === "false");
    await other.close();
  } },

  "a device that the PC lets only watch by now changes nothing on the settings' devices and GitHub pages either": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.devices = [{ id: "0000000000000001", label: "My Phone", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: false }];
    pc.dev.githubStatus = { gh: "found", accounts: [{ host: "github.com", login: "alice", active: true }] };
    const only = page.getByText("This device can only watch."), to = (name: string): Promise<void> => page.getByRole("link", { name }).click();
    // the page hears of it by the first change that is refused
    await open("/settings/github");
    await see(page.getByText("@alice"));
    pc.watch = true;
    await page.getByRole("switch", { name: "Show pull requests" }).click();
    await see(only);
    equal(await page.getByRole("switch", { name: "Show pull requests" }).isDisabled(), true);
    equal(await page.getByRole("alert").count(), 0);
    equal(await page.getByText("GitHub CLI sign-in").count(), 0);
    await to("PCs & devices");
    await see(page.getByText("My Phone"));
    await see(only);
    equal(await page.getByRole("button", { name: /^(?:Connect$|Add$|Actions for |Reconnect)/ }).count(), 0);
    await page.locator("summary", { hasText: "More" }).click();
    equal(await page.getByRole("switch", { name: "Let this PC be reached from anywhere" }).count(), 0);
    equal(await page.getByRole("button", { name: "Revoke all" }).count(), 0);
  } },

  "a machine that takes devices through its account alone says so where the settings' devices would give a code or a link": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.machineProfile = true;
    pc.dev.relayStatus = { phase: "online", blocked: null, error: null, sessions: 0, direct: { on: false } };
    await open("/settings/devices");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true }), says = sheet.getByRole("alert").getByText("Run ovis add on this machine, then scan its QR code with a signed-in device.");
    await see(says);
    await sheet.getByRole("button", { name: "Show QR" }).click();
    await see(says);
    equal(await sheet.getByRole("alert").count(), 1);
    equal(await sheet.getByRole("img").count() + await sheet.locator("output").count(), 0);
  } },

  "a name that is typed for a device is there again after an alert closed the settings": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.devices = [
      { id: "0000000000000001", label: "Chrome (Mac)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true },
      { id: "0000000000000002", label: "Ovis app (iPhone)", role: "drive", created_at: "2026-12-21T00:00:00Z", last_seen_at: new Date().toISOString(), current: false },
    ];
    await open("/settings/devices");
    await acts(page, "Ovis app · iPhone", "Rename");
    const field = page.getByRole("textbox", { name: "Device name" }), goes = (path: string): Promise<unknown> => page.evaluate((path) => { history.pushState(null, "", path); dispatchEvent(new PopStateEvent("popstate")); }, path);
    await field.fill("Work iPh");
    await goes("/pane/pay");
    await gone(field);
    await goes("/settings/devices");
    await until(async () => await field.inputValue() === "Work iPh");
    // and not once it was let go of
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await goes("/pane/pay");
    await goes("/settings/devices");
    await see(page.getByRole("button", { name: "Actions for Ovis app · iPhone" }));
    equal(await field.count(), 0);
  } },

  "what the relay closes is said before the switch in the settings turns it on, and a browser that only the open gate lets in stays in": { ...DESKTOP, async walk({ page, pc, open }) {
    bare(pc);
    Object.assign(pc.dev, { authVia: "open", ownWindow: false });
    await open("/settings/devices");
    const relay = page.getByRole("switch", { name: "Let this PC be reached from anywhere" }), sure = page.getByRole("alertdialog");
    await relay.click();
    await see(sure.getByText("Turning on the relay closes the device gate"));
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    equal(pc.dev.relayStatus?.phase, "off");
    // it cannot be paired itself, and would be out
    pc.dev.pairRefused = true;
    await relay.click();
    await sure.getByRole("button", { name: "Turn on" }).click();
    await see(sure.getByRole("alert"));
    equal(pc.dev.relayStatus?.phase, "off");
    pc.dev.pairRefused = false;
    await sure.getByRole("button", { name: "Turn on" }).click();
    await gone(sure);
    await until(async () => await relay.getAttribute("aria-checked") === "true");
    deepEqual([pc.dev.signedOut, pc.dev.devices.length], [false, 1]);
  } },

  "a PC of one's own Tailscale is added by one press, one that wants its code asks for it, and one that is here already is not offered": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.devices = [{ id: "d-proto", label: "Phone (constructor)", role: "drive", created_at: "2026-01-01T00:00:00.000Z", last_seen_at: null, current: false }];
    pc.dev.sshCandidates = [
      { name: "desk", destination: "desk.tail1234.ts.net", detail: null, source: "tailscale" },
      { name: "desk-root", destination: "desk-root", detail: "root@desk.tail1234.ts.net", source: "ssh_config", tailnet: "desk.tail1234.ts.net" },
      { name: "attic", destination: "attic.tail1234.ts.net", detail: null, source: "tailscale" },
      { name: "mini", destination: "mini.tail1234.ts.net", detail: null, source: "tailscale" }, { name: "build", destination: "build", detail: "me@10.0.0.4", source: "ssh_config" },
    ];
    pc.dev.addresses = { mini: "https://mini.tail1234.ts.net" };
    pc.dev.addressPcOwnTailnet = true;
    await open("/settings/devices");
    await see(page.getByText("Phone (constructor)"));
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true }), address = sheet.getByRole("textbox", { name: "PC address" }), code = sheet.getByRole("textbox", { name: "Pairing code" });
    equal(await sheet.getByRole("tab", { name: "Add PC" }).getAttribute("aria-selected"), "true");
    await see(sheet.getByText("Found PCs"));
    // an ssh host has no address of an Ovis, and mini is here
    deepEqual(await sheet.getByRole("listitem").locator("p:first-child").allInnerTexts(), ["desk", "attic"]);
    equal(pc.dev.pairCounter, 0);
    await sheet.getByRole("button", { name: "Add desk" }).click();
    await see(sheet.getByText("Added desk."));
    deepEqual(pc.dev.addressPcAdds, [{ address: "https://desk.tail1234.ts.net", code: "" }]);
    pc.dev.addressPcOwnTailnet = false;
    await sheet.getByRole("button", { name: "Add attic" }).click();
    await see(sheet.getByText("Type the six-digit code that PC shows."));
    equal(await address.inputValue(), "https://attic.tail1234.ts.net");
    // a code is copied with a space in it
    await code.fill("482 910");
    equal(await code.inputValue(), "482910");
    await sheet.getByRole("button", { name: "Connect", exact: true }).click();
    await see(sheet.getByText("Added attic."));
    deepEqual(pc.dev.addressPcAdds.at(-1), { address: "https://attic.tail1234.ts.net", code: "482910" });
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await gone(sheet);
  } },

  "a browser that only the open gate lets in pairs itself before it adds a PC, and asks the PC for none before that": { ...DESKTOP, async walk({ page, pc, open }) {
    bare(pc);
    Object.assign(pc.dev, { authVia: "open", ownWindow: false, addressPcOwnTailnet: true, sshCandidates: [{ name: "desk", destination: "desk.tail1234.ts.net", detail: null, source: "tailscale" }] });
    const asked: string[] = [], sheet = page.getByRole("dialog", { name: "Connect", exact: true }), pair = sheet.getByRole("button", { name: "Pair this device now" }), connect = sheet.getByRole("button", { name: "Connect", exact: true });
    page.on("request", (request) => { const { pathname } = new URL(request.url()); if (/^\/api\/machines\/(?:ssh-candidates|address)$/.test(pathname)) asked.push(pathname); });
    // nobody knows yet how it is let in
    const told = pc.hold(/^\/api\/health\?scope=bridge$/);
    pc.dev.healthFailed = true;
    await open("/settings/devices");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await see(sheet.getByText("Loading…"));
    ok(await connect.isDisabled());
    told();
    // a failed health check leaves access unknown rather than falling through to AddPcHere
    await see(sheet.getByRole("alert"));
    ok(await connect.isDisabled());
    deepEqual(asked, []);
    pc.dev.healthFailed = false;
    await sheet.getByRole("button", { name: "Retry" }).click();
    await see(pair);
    await see(sheet.getByText("Anyone who can reach this address gets in until a device is paired."));
    ok(await connect.isDisabled());
    equal(await sheet.getByRole("textbox").count(), 0);
    pc.dev.pairRefused = true;
    await pair.click();
    await see(sheet.getByRole("alert"));
    // from the other tab and back it is no other
    await sheet.getByRole("tab", { name: "Connect device" }).click();
    await sheet.getByRole("tab", { name: "Add PC" }).click();
    await see(pair);
    deepEqual(asked, []);
    pc.dev.pairRefused = false;
    await pair.click();
    await see(sheet.getByRole("button", { name: "Add desk" }));
    equal(await pair.count(), 0);
    deepEqual([pc.dev.devices.length, pc.dev.signedOut], [1, false]);
    await sheet.getByRole("button", { name: "Add desk" }).click();
    await see(sheet.getByText("Added desk."));
    deepEqual(asked, ["/api/machines/ssh-candidates", "/api/machines/address"]);
  } },

  "a browser that is here through the relay is sent to the PC to add another one, and asks for none": { ...DESKTOP, async walk({ page, pc, open }) {
    bare(pc);
    Object.assign(pc.dev, { authVia: "relay", ownWindow: false, sshCandidates: [{ name: "desk", destination: "desk.tail1234.ts.net", detail: null, source: "tailscale" }] });
    const asked: string[] = [], sheet = page.getByRole("dialog", { name: "Connect", exact: true });
    page.on("request", (request) => { if (request.url().includes("/api/machines/ssh-candidates")) asked.push(request.url()); });
    await open("/settings/devices");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await see(sheet.getByText("Open Ovis on the PC itself to add a connection."));
    ok(await sheet.getByRole("button", { name: "Connect", exact: true }).isDisabled());
    equal(await sheet.getByRole("textbox").count(), 0);
    deepEqual(asked, []);
  } },
  "a PC is added over SSH: one this PC knows with a press, what its installer and Tailscale say, and what to run where it is refused": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.dev.sshCandidates = [{ name: "lab", destination: "lab", detail: "me@10.0.0.7", source: "ssh_config" }, { name: "attic", destination: "attic.example.ts.net", detail: "attic.example.ts.net", source: "tailscale" }];
    bare(pc);
    await open("/settings/environments");
    // among the first of its part: while the browsers start, a slow runner took more than ten seconds to this press
    await page.getByRole("button", { name: "Add", exact: true }).click({ timeout: 30_000 });
    const sheet = page.getByRole("dialog", { name: "Connect", exact: true });
    await sheet.getByRole("radio", { name: "SSH" }).click();
    const host = sheet.getByRole("textbox", { name: "SSH host" }), connect = sheet.getByRole("button", { name: "Connect", exact: true });
    ok(await connect.isDisabled());

    // a refusal has the command that ends it, and what is typed next takes it away
    pc.dev.sshAnswers = [{ status: 502, body: { error: { code: "ssh_pc_auth", message: "refused", said: "me@10.0.0.9: Permission denied (publickey).", command: "ssh-copy-id me@10.0.0.9" } } }];
    await host.fill("me@10.0.0.9");
    await connect.click();
    await see(sheet.getByRole("alert").filter({ hasText: "took no SSH key" }));
    await see(sheet.getByText("ssh-copy-id me@10.0.0.9", { exact: true }));
    await see(sheet.getByText("Permission denied (publickey)."));
    await host.fill("bare@10.0.0.9:2222");
    equal(await sheet.getByRole("alert").count(), 0);

    // nothing is installed before somebody asks for it
    pc.dev.sshAnswers = [{ status: 409, body: { error: { code: "ssh_pc_no_ovis", message: "none", command: "curl -fsSL https://ovis.sh/install.sh | sh" } } }];
    await connect.click();
    await see(sheet.getByText("Ovis is not installed on that PC."));
    const installed = Promise.withResolvers<void>();
    pc.dev.sshAnswers = [{ status: 202, body: { said: "downloading herdr" } }, { comes: installed.promise }];
    await sheet.getByRole("button", { name: "Install Ovis there" }).click();
    await see(sheet.getByText("downloading herdr"));
    await see(sheet.getByText("Installing Ovis on bare@10.0.0.9:2222."));
    installed.resolve();
    await see(sheet.getByText("Added 10.0.0.9."));
    deepEqual(pc.dev.sshAdds, [{ destination: "me@10.0.0.9" }, { destination: "bare@10.0.0.9:2222" }, { destination: "bare@10.0.0.9:2222", install: true }, { destination: "bare@10.0.0.9:2222", install: true }]);

    // Tailscale waits for a person: only its own link is one
    const approved = Promise.withResolvers<void>();
    pc.dev.sshAnswers = [{ status: 202, body: { said: "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/12ab34" } }, { comes: approved.promise }];
    await sheet.getByRole("button", { name: "Add attic" }).click();
    equal(await sheet.getByRole("link", { name: "Approve in Tailscale" }).getAttribute("href"), "https://login.tailscale.com/a/12ab34");
    approved.resolve();
    await see(sheet.getByText("Added attic.example.ts.net."));
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await gone(sheet);
    equal(await page.getByRole("dialog", { name: "Settings" }).getByText("SSH", { exact: true }).count(), 2);
  } },
  "a PC over SSH that is not reached says why, what to run, and is tried again with a press": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    const own = pc.entities.get("pc") as Pc;
    pc.put({ ...own, others: [{ id: "mini", name: "lab", way: "ssh", why: "host_key", command: "ssh me@lab" }] });
    pcs.get("mini")!.off = true;
    await open("/settings/environments");
    await see(page.getByText("This PC does not know that PC's host key yet."));
    await see(page.getByText("ssh me@lab", { exact: true }));
    equal(await page.getByText("Reconnecting").count(), 0);
    await page.getByRole("button", { name: "Try again" }).click();
    await until(() => pc.keeps.length > 0);
    deepEqual(pc.keeps, [["mini", "PATCH", { enabled: true }]]);
    pcs.get("mini")!.off = false;
    pc.put({ ...own, others: [{ id: "mini", name: "lab", way: "ssh" }] });
    await gone(page.getByText("This PC does not know that PC's host key yet."));
  } },

  "a PC that could not read its lists of other PCs names each file it keeps them in, to whoever can add those PCs again": { ...DESKTOP, async walk({ page, pc, open }) {
    const said = page.getByText("Saved PC data was damaged");
    const kept = ["address-pcs.json.corrupt-2026-12-29T07-06-23-123Z", "ssh-pcs.json.corrupt-2026-12-29T07-06-23-130Z"];
    for (const files of [kept.slice(0, 1), kept.slice(1), kept]) {
      pc.dev.setAside = files;
      await open("/settings/devices");
      await see(said);
      for (const file of kept) equal((await said.textContent())!.includes(file), files.includes(file));
    }
    // a device that only watches adds none, and one of a PC that lost none has nothing to be told
    for (const none of [() => { pc.watch = true; }, () => { pc.watch = false; pc.dev.setAside = []; }]) {
      none();
      await open("/settings/devices");
      await see(page.getByText("맥미니", { exact: true }));
      await page.waitForLoadState("networkidle");
      equal(await said.count(), 0);
    }
  } },
};
