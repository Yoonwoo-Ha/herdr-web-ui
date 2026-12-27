import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const card = (page: Page): Locator => page.getByRole("group", { name: "Waiting for your answer" });
const button = (page: Page, name: string): Locator => card(page).getByRole("button", { name, exact: true });
/** Somebody has read the card: a key has to wait for a second, which the card counts from when it is drawn, late on a busy machine. */
export const read = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => { setTimeout(done, 1_100); })); }));
const did = (page: Page): Promise<string[]> => page.evaluate("window.did");
/** The account's PCs that wait, as `window.waiting` names them: what is answered is in `window.did`, and comes to what `window.says` has. */
const account = async (page: Page, ...names: string[]): Promise<void> => { await page.addInitScript(`{
  Object.assign(window, { did: [], as: "a 1", says: "done", minutes: 9, waiting: JSON.parse(sessionStorage.getItem("waiting") ?? ${JSON.stringify(JSON.stringify(names))}) });
  const answer = (name, what) => async () => { window.did.push(what + " " + name); await window.holds; if (window.says === "done") window.waiting = window.waiting.filter((one) => one !== name); return window.says; };
  globalThis.ovisWay = (near) => ({ ...near, signedInAs: async () => window.as, joins: async () => { if (window.slow) await new Promise(() => {}); return window.waiting.filter((name) => localStorage.getItem("ovis:unconfirmed-pc:" + name) === null).map((name) => ({ id: "ovis:unconfirmed-pc:" + name, as: window.as, name, os: "Linux", country: "KR", city: "Seoul", at: Date.now() - 60000, until: Date.now() + window.minutes * 60000, add: answer(name, "add"), refuse: answer(name, "refuse") })); } });
}`); };

export const ASK_WAYS: Ways = {
  "a PC that waits to be added says who asks, over the settings too, and is added by a press that was meant for it": { async walk({ page, open }) {
    await account(page, "attic", "cellar");
    await open("/settings/devices");
    const settings = page.getByRole("dialog", { name: "Settings", exact: true });
    await see(settings);
    for (const words of ["Add this PC to your account?", "It calls itself “attic”.", "Asked from: Linux · Seoul, South Korea", "9 minutes left", "1 more"]) await see(card(page).getByText(words, { exact: true }));
    await see(card(page).getByText("Add it only if you started this yourself on that PC."));
    deepEqual(await did(page), []);
    await read(page);
    await button(page, "Add").tap();
    await see(card(page).getByText("It calls itself “cellar”."));
    deepEqual(await did(page), ["add attic"]);
    // nor does a press beside the settings close them
    ok(await settings.isVisible());
    await read(page);
    await button(page, "No").tap();
    await gone(card(page));
    deepEqual(await did(page), ["add attic", "refuse cellar"]);
  } },

  "a press that came before the card could be read, a double one and a held key let nobody in": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic", "cellar");
    await open("/");
    await see(button(page, "Add"));
    await button(page, "Add").dispatchEvent("click", { detail: 1 });
    deepEqual(await did(page), []);
    await read(page);
    await button(page, "Add").dispatchEvent("click", { detail: 2 });
    await Bun.sleep(100);
    deepEqual(await did(page), []);
    await read(page);
    await button(page, "Add").click();
    // the next one stands where that stood
    await see(card(page).getByText("It calls itself “cellar”."));
    await button(page, "Add").focus();
    await page.keyboard.down("Enter");
    for (let i = 0; i < 20; i++) { await page.keyboard.down("Enter"); await Bun.sleep(80); }
    await page.keyboard.up("Enter");
    deepEqual(await did(page), ["add attic"]);
    await read(page);
    await page.keyboard.press("Enter");
    await gone(card(page));
    deepEqual(await did(page), ["add attic", "add cellar"]);
  } },

  "while an answer is on its way another press does nothing": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic");
    await open("/");
    await see(card(page));
    await page.evaluate("window.holds = new Promise((done) => { window.go = done; }); 0");
    await read(page);
    await button(page, "Add").click();
    await see(button(page, "One moment…"));
    for (const name of ["One moment…", "No", "Close"]) ok(await button(page, name).isDisabled());
    await page.evaluate("window.go()");
    await gone(card(page));
    deepEqual(await did(page), ["add attic"]);
  } },

  "the card takes the keyboard from nobody who writes, and never puts it on the yes": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic");
    await open();
    const line = page.locator(".composer textarea");
    await line.click();
    await see(card(page));
    ok(await line.evaluate((field) => field === document.activeElement));
    await page.keyboard.type("go on");
    equal(await line.inputValue(), "go on");
    await page.goto(new URL("/settings/devices", page.url()).href);
    await see(card(page));
    ok(await card(page).evaluate((all) => document.activeElement?.tagName !== "BUTTON" || !all.contains(document.activeElement)));
    deepEqual(await did(page), []);
  } },

  "a request whose time runs out can only be refused, and one that was replaced goes without an answer": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic");
    await open("/");
    await see(card(page));
    await page.evaluate("window.says = 'expired'");
    await read(page);
    await button(page, "Add").click();
    await see(card(page).getByText("Its time ran out. To add this PC, start again there."));
    equal(await button(page, "Add").count(), 0);
    await page.evaluate("window.says = 'changed'; window.waiting = []");
    await read(page);
    await button(page, "No").click();
    await gone(card(page));
  } },

  "why a PC was not added stands on its card, which waits for another press": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic");
    await open("/");
    await see(card(page));
    for (const [says, words] of [["old_sign_in", "Your sign-in is more than ten minutes old."], ["too_many", "This account has added as many PCs as it can today."], ["failed", "That did not work. Try again."]] as const) {
      await page.evaluate((says) => { Object.assign(window, { says }); }, says);
      await read(page);
      await button(page, "Add").click();
      await see(card(page).getByRole("alert").getByText(words));
      equal(await card(page).getByRole("link", { name: "Sign in again" }).count(), says === "old_sign_in" ? 1 : 0);
    }
    deepEqual(await did(page), ["add attic", "add attic", "add attic"]);
  } },

  "a card that was closed stays closed on this device, and answers nothing": { async walk({ page, open }) {
    await account(page, "attic");
    await open("/");
    await see(card(page));
    await read(page);
    await button(page, "Close").tap();
    await gone(card(page));
    // the page begins its own record of that anew
    deepEqual(await did(page), []);
    await page.reload();
    await Bun.sleep(2_600);
    equal(await card(page).count(), 0);
    deepEqual(await did(page), []);
  } },

  "a removed device that asks to come back over Tailscale is let in or kept out on the PC itself": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.dev.returning = { id: "nABC123CNTRL", hostname: "old-pixel", login: "me@example.com", asked_at: new Date().toISOString() };
    await open("/");
    for (const words of ["Let this device in again?", "“old-pixel” was removed on this PC and asks to come back over Tailscale.", "Tailscale login: me@example.com", "Tailscale device: nABC123CNTRL"]) await see(card(page).getByText(words, { exact: true }));
    await read(page);
    await button(page, "Allow").click();
    await gone(card(page));
    deepEqual(pc.dev.returningAnswers, ["allow nABC123CNTRL"]);
    // another one took its place before the answer came: that one is asked about, and nobody was let in
    pc.dev.returning = { id: "nDEF456CNTRL", hostname: "old-ipad", login: null, asked_at: new Date().toISOString() };
    await page.reload();
    await see(card(page).getByText("old-ipad"));
    pc.dev.returning = { ...pc.dev.returning, hostname: "again", asked_at: new Date(Date.now() + 1).toISOString() };
    await read(page);
    await button(page, "Allow").click();
    // the same device, which has asked once more since
    await see(card(page).getByText("“again” was removed on this PC and asks to come back over Tailscale.", { exact: true }));
    pc.dev.returning = { id: "nGHI789CNTRL", hostname: "somebody", login: null, asked_at: new Date().toISOString() };
    await read(page);
    await button(page, "Allow").click();
    await see(card(page).getByText("somebody"));
    await read(page);
    await button(page, "No").click();
    await until(() => pc.dev.returningAnswers.length === 2);
    deepEqual(pc.dev.returningAnswers, ["allow nABC123CNTRL", "decline nGHI789CNTRL"]);
  } },

  "a card that is being answered stays until that is over, also as a device comes that asks": { ...DESKTOP, async walk({ page, pc, open }) {
    await account(page, "attic");
    await open("/");
    await see(card(page));
    await page.evaluate("window.holds = new Promise((done) => { window.go = done; }); 0");
    await read(page);
    await button(page, "Add").click();
    pc.dev.returning = { id: "nABC123CNTRL", hostname: "old-pixel", login: null, asked_at: new Date().toISOString() };
    const asked = page.waitForResponse(/tailnet-nodes$/, { timeout: 20_000 });
    await asked;
    await Bun.sleep(300);
    ok(await button(page, "One moment…").isDisabled());
    await page.evaluate("window.go()");
    await see(card(page).getByText("old-pixel"));
    deepEqual(await did(page), ["add attic"]);
  } },

  "what waits for one account goes as another signs in, and the keyboard stays where somebody went on": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic");
    await open("/settings/devices");
    await see(card(page));
    const search = page.getByRole("dialog", { name: "Settings", exact: true }).getByRole("searchbox").first();
    await search.focus();
    await page.evaluate("window.as = 'b 2'; window.slow = true; dispatchEvent(new Event('ovis:account-session'))");
    await gone(card(page));
    ok(await search.evaluate((field) => field === document.activeElement));
  } },

  "a card whose answer is on its way goes too as another signs in": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic");
    await open("/");
    await see(card(page));
    await page.evaluate("window.holds = new Promise((done) => { window.go = done; }); 0");
    await read(page);
    await button(page, "Add").click();
    await see(button(page, "One moment…"));
    await page.evaluate("window.as = 'b 2'; window.waiting = []; dispatchEvent(new Event('ovis:account-session'))");
    await gone(card(page));
    // the same request, shown to whoever has signed in anew, waits for the answer that is on its way
    await page.evaluate("window.as = 'a 3'; window.waiting = ['attic']; dispatchEvent(new Event('ovis:account-session')); dispatchEvent(new Event('focus'))");
    await see(card(page).getByText("It calls itself “attic”."));
    ok(await button(page, "One moment…").isDisabled());
    await page.evaluate("window.go()");
    await gone(card(page));
    deepEqual(await did(page), ["add attic"]);
  } },

  "nothing that was asked for before a window was shut comes into it again, and an answer from then is still the only one": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic");
    await page.addInitScript("{ const before = globalThis.ovisWay; globalThis.ovisWay = (near) => { const way = before(near); return { ...way, joins: async () => { const all = await way.joins(); if (window.late) { window.waits = true; await window.late; window.came = true; } return all; } }; }; }");
    await open("/");
    await see(card(page));
    const shut = async (): Promise<void> => { await page.evaluate("dispatchEvent(new Event('ovis:next-out'))"); await see(page.getByRole("button", { name: "Open Ovis" })); equal(await card(page).count(), 0); };
    await page.evaluate("window.holds = new Promise((done) => { window.go = done; }); 0");
    await read(page);
    await button(page, "Add").click();
    await see(button(page, "One moment…"));
    await shut();
    await page.getByRole("button", { name: "Open Ovis" }).click();
    await see(card(page).getByText("It calls itself “attic”."));
    ok(await button(page, "One moment…").isDisabled());
    // a look that is still on its way as the window is shut is of nobody by the time it is open again
    await page.evaluate("window.late = new Promise((done) => { window.comes = done; }); window.waiting.push('cellar'); window.go()");
    await until(async () => await card(page).count() === 0);
    await until(() => page.evaluate("window.waits === true"));
    await shut();
    await page.evaluate("window.late = undefined; window.comes()");
    await until(() => page.evaluate("window.came === true"));
    await page.evaluate("new Promise((done) => requestAnimationFrame(() => setTimeout(done)))");
    await page.evaluate("window.as = 'b 2'; window.waiting = []");
    await page.getByRole("button", { name: "Open Ovis" }).click();
    await Bun.sleep(1_000);
    equal(await card(page).count(), 0);
    deepEqual(await did(page), ["add attic"]);
  } },

  "a window that did not hear of another sign-in finds it once somebody comes back to it": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic");
    await open("/");
    await see(card(page));
    await page.evaluate("window.holds = new Promise(() => {}); 0");
    await read(page);
    await button(page, "Add").click();
    await see(button(page, "One moment…"));
    await page.evaluate("window.as = 'b 2'; window.waiting = []");
    // whoever comes back is told anew, though not twice within five seconds
    await until(async () => { await page.evaluate("dispatchEvent(new Event('focus'))"); return await card(page).count() === 0; });
  } },

  "a sign-in that ended is told of until somebody signs in, and not to them": { ...DESKTOP, async walk({ page, open }) {
    await account(page);
    await page.addInitScript("{ const before = globalThis.ovisWay; globalThis.ovisWay = (near) => ({ ...before(near), signedInAs: async () => window.as ?? null, ended: async () => window.over }); window.as = undefined; window.over = { id: 'a1', removed: false }; }");
    await open("/");
    const told = page.getByText("Your sign-in ended.", { exact: false });
    await see(told);
    await page.evaluate("window.over = new Promise(() => {}); window.as = 'b 2'; dispatchEvent(new Event('ovis:account-session'))");
    await gone(told);
  } },

  "somebody who signs in in another window is not told there of the sign-in that ended": { ...DESKTOP, async walk({ page, open }) {
    const keep = (on: Page, name: string, value: object): Promise<void> => on.evaluate(([name, value]) => new Promise<void>((done, fail) => {
      const opens = indexedDB.open("ovis-account");
      opens.onerror = () => fail(opens.error);
      opens.onsuccess = () => {
        const all = opens.result.transaction("account", "readwrite");
        all.objectStore("account").put(value, name);
        all.oncomplete = () => { opens.result.close(); done(); };
      };
    }), [name, value] as const);
    await open("/");
    // made by the page, which gives it its form
    await until(() => page.evaluate(async () => (await indexedDB.databases()).some(({ name }) => name === "ovis-account")));
    await keep(page, "ended_signin", { account: "a", sign_in_id: "1" });
    await page.reload();
    const told = page.getByText("Your sign-in ended.", { exact: false });
    await see(told);
    const other = await page.context().newPage();
    await other.goto(page.url());
    // a service that nobody answers for
    await keep(other, "session", { service: "http://127.0.0.1:1", account: "b", provider: "github", access_token: "t", refresh_token: "r", expires_at: Date.now() + 3_600_000, sign_in_id: "2" });
    await other.evaluate(() => { const says = new BroadcastChannel("ovis:account-store"); says.postMessage("ovis:account-session"); says.close(); });
    await gone(told);
    await other.close();
  } },

  "a page that was opened out of sight asks once somebody looks at it": { ...DESKTOP, async walk({ page, open }) {
    await account(page, "attic");
    const hidden = "Object.defineProperty(document, 'hidden', { value: true, configurable: true })";
    await page.addInitScript(hidden);
    await open("/");
    await Bun.sleep(2_600);
    equal(await card(page).count(), 0);
    await page.evaluate("Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange'))");
    await see(card(page));
  } },

  "nobody is asked before a PC has said that this device may do more than watch": { ...DESKTOP, async walk({ page, pc, open }) {
    await account(page, "attic");
    Object.assign(pc, { watch: true, silent: true });
    await open("/");
    await Bun.sleep(3_000);
    equal(await card(page).count(), 0);
  } },

  "a device that may only watch, and a page that is not the PC's own window, are asked nothing": { ...DESKTOP, async walk({ page, pc, open }) {
    await account(page, "attic");
    pc.watch = true;
    pc.dev.returning = { id: "nABC123CNTRL", hostname: "old-pixel", login: null, asked_at: new Date().toISOString() };
    await open("/");
    await see(page.locator(".list"));
    await Bun.sleep(2_600);
    equal(await card(page).count(), 0);
    pc.watch = false;
    pc.dev.ownWindow = false;
    await page.evaluate("sessionStorage.setItem('waiting', '[]')");
    await page.reload();
    await see(page.locator(".list"));
    await Bun.sleep(1_000);
    equal(await card(page).count(), 0);
  } },
};
