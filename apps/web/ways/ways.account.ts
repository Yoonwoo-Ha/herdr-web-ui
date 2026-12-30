import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { gone, see, tap, until, type Ways } from "./ways.ts";
import { read } from "./ways.asks.ts";

const DESKTOP = { size: { width: 1300, height: 1000 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const settings = (page: Page): Locator => page.getByRole("dialog", { name: "Settings", exact: true });
const button = (page: Page, name: string): Locator => settings(page).getByRole("button", { name, exact: true });
const did = (page: Page): Promise<string[]> => page.evaluate("window.did");
/** An account as apps/web/bridge/account.ts gives it. `window.now` has who is signed in, `window.says` what a change comes to, `window.ends` how a sign-in ends once `window.go` is called. */
const account = async (page: Page, signedIn: boolean, ways = ["github", "google"]): Promise<void> => { await page.addInitScript(`{
  const heard = new Set(), tell = () => { for (const one of heard) one(); };
  const who = (account, by = window.by) => ({ provider: by, account, as: account + " " + by,
    devices: async () => window.devices.map(({ fixed, ...one }) => ({ ...one, ...one.current || fixed ? {} : { remove: async () => { window.did.push("device " + one.name + " of " + account); if (window.says === null) window.devices = window.devices.filter(({ id }) => id !== one.id); return window.says; } } })),
    pcs: async () => window.pcs.map((one) => ({ ...one, remove: async () => { window.did.push("pc " + one.name); if (window.says === null) window.pcs = window.pcs.filter(({ id }) => id !== one.id); return window.says; } })),
    signOut: async () => { window.did.push("out of " + account); if (window.now === account) window.now = null; tell(); },
    ways: async () => (window.settles !== null && window.settles <= Date.now() && (window.reads = (window.reads ?? 0) + 1), window.ways) && { settles: window.settles, changes: window.ways.length > 1 ? [{ kind: "add", provider: "google", at: Date.UTC(2026, 11, 20), device: 2 }] : [],
      ways: window.ways.map((provider) => ({ provider, ...provider !== by && window.settles === null && { remove: async () => { window.did.push("without " + provider); if (window.says === null) window.ways = window.ways.filter((one) => one !== provider); return window.says; } } })),
      adds: window.adds === null ? null : window.settles !== null ? [] : ["github", "google", "apple"].filter((one) => !window.ways.includes(one)).map((provider) => ({ provider, add: async () => { window.did.push("with " + provider); await window.holds; setTimeout(() => { window.answered = (window.answered ?? 0) + 1; }); if (window.says === null) { window.ways = [...window.ways, provider]; window.by = provider; } return window.says ?? "done"; } })) },
    ends: async () => window.may === "yes" ? { signOutEverywhere: async () => { window.did.push("every sign-in of " + account); if (window.says === null) { window.now = null; tell(); } return window.says; }, deleteAccount: async () => { window.did.push("delete " + account); await window.holds; if (window.says === null) { if (window.now === account) window.now = null; tell(); } setTimeout(() => { window.answered = (window.answered ?? 0) + 1; }); return window.says; } } : window.may,
    addThisPc: async () => { window.did.push("add"); return window.adds === "waits" ? { taken: async () => window.taken } : window.adds; } });
  Object.assign(window, { did: [], says: null, adds: "done", taken: "waits", may: "yes", ways: null, by: "github", settles: null, now: ${signedIn} ? "acct_one_of_mine" : null, tell,
    devices: [{ id: "k1", name: "Laptop", no: 1, os: "Linux", lastUse: "2026-12-27", current: true }, { id: "k2", name: "Pixel", no: 2, os: "Android", lastUse: null, current: false }, { id: "k3", name: "", no: 3, os: null, lastUse: "2026-12-01", current: false, fixed: true }],
    pcs: [{ id: "p1", name: "attic", seen: Date.now() - 3600000, waits: false }] });
  globalThis.ovisWay = (near) => ({ ...near, accountPage: async () => ({ ways: ${JSON.stringify(ways)}, who: async () => window.now === null ? null : who(window.now), follow: (one) => { heard.add(one); return () => heard.delete(one); },
    signIn: async (way, signal, shows) => { window.did.push("in by " + way); if (window.step) shows(window.step); const end = await new Promise((done) => { window.go = done; signal.addEventListener("abort", () => done(window.commits ? "done" : "cancelled")); }); if (signal.aborted) window.did.push("called off"); if (end === "done") window.now = "acct_one_of_mine"; return end; } }) });
}`); };

export const OVIS_ACCOUNT_WAYS: Ways = {
  "somebody signs in to their account in the settings, sees its PCs and devices, and signs out": { ...DESKTOP, async walk({ page, open }) {
    await account(page, false);
    await open("/settings/account");
    await see(settings(page).getByText("Sign in to use your PCs from your phone and from other PCs."));
    await see(settings(page).getByRole("heading", { name: "Account", level: 1 }));
    equal(await settings(page).getByText("Devices of the account").count(), 0);
    await button(page, "Sign in with GitHub").click();
    await see(settings(page).getByText("Finish signing in on the page that opened."));
    await page.evaluate("window.go('done')");
    for (const words of ["Signed in with GitHub", "Account ID: acct_one_of_", "attic", "Pixel", "Device 3"]) await see(settings(page).getByText(words, { exact: true }));
    await button(page, "Sign out").click();
    const sure = page.getByRole("alertdialog", { name: "Sign out on this device?" });
    await see(sure);
    deepEqual(await did(page), ["in by github"]);
    await sure.getByRole("button", { name: "Sign out" }).click();
    await see(button(page, "Sign in with GitHub"));
    equal(await settings(page).getByText("attic", { exact: true }).count(), 0);
    deepEqual(await did(page), ["in by github", "out of acct_one_of_mine"]);
  } },

  "a sign-in with a code shows it, can be called off, and says why it did not come to an end": { async walk({ page, open }) {
    await account(page, false, ["ovis"]);
    await page.addInitScript("window.step = { page: 'https://account.ovis.sh/link', code: 'ABCD-1234' }");
    await open("/settings/account");
    await button(page, "Sign in").tap();
    await see(settings(page).getByText("ABCD-1234", { exact: true }));
    equal(await settings(page).getByRole("link", { name: "Open the sign-in page" }).getAttribute("href"), "https://account.ovis.sh/link");
    await button(page, "Cancel").tap();
    await until(async () => (await did(page)).includes("called off"));
    await button(page, "Sign in").tap();
    await see(settings(page).getByText("ABCD-1234", { exact: true }));
    await page.evaluate("window.go('denied')");
    await see(settings(page).getByRole("alert").getByText("The sign-in was cancelled or refused."));
    // one that was done already as somebody called it off is not told as called off
    await page.evaluate("window.commits = true");
    await button(page, "Sign in").tap();
    await see(settings(page).getByText("ABCD-1234", { exact: true }));
    await button(page, "Cancel").tap();
    await see(settings(page).getByText("Signed in with GitHub", { exact: true }));
    // the code is nobody else's to read afterwards
    ok(!(await page.evaluate("JSON.stringify([localStorage, sessionStorage, location.href, history.state])") as string).includes("ABCD-1234"));
  } },

  "a device and a PC leave the account only once somebody said so, and this device is not among them": { ...DESKTOP, async walk({ page, open }) {
    await account(page, true);
    await open("/settings/account");
    await see(button(page, "Remove Pixel"));
    // nor one that this sign-in may not remove
    for (const name of ["Remove Laptop", "Remove Device 3"]) equal(await button(page, name).count(), 0);
    await button(page, "Remove Pixel").click();
    const sure = page.getByRole("alertdialog", { name: "Remove Pixel from your account?" });
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    deepEqual(await did(page), []);
    await button(page, "Remove Pixel").click();
    // another account in another tab meanwhile: what was asked about is that of the one shown
    await page.evaluate("window.now = 'acct_of_somebody'");
    await sure.getByRole("button", { name: "Remove", exact: true }).click();
    await gone(settings(page).getByText("Pixel", { exact: true }));
    await button(page, "Remove attic").click();
    await page.getByRole("alertdialog", { name: "Remove attic from your account?" }).getByRole("button", { name: "Remove", exact: true }).click();
    await gone(settings(page).getByText("attic", { exact: true }));
    deepEqual(await did(page), ["device Pixel of acct_one_of_mine", "pc attic"]);
  } },

  "an open list of the account drops a device that was removed elsewhere and shows one that came, under a question that somebody is asked": { ...DESKTOP, async walk({ page, open }) {
    await account(page, true);
    await page.clock.install();
    await open("/settings/account");
    await see(settings(page).getByText("Pixel", { exact: true }));
    await button(page, "Remove attic").click();
    const sure = page.getByRole("alertdialog", { name: "Remove attic from your account?" });
    await see(sure);
    await page.evaluate("window.devices = [window.devices[0], { id: 'k9', name: 'Unknown phone', no: 9, os: 'Android', lastUse: null, current: false }]");
    await page.clock.fastForward(61_000);
    // what lies under the question has no role meanwhile
    await see(page.getByText("Unknown phone", { exact: true }));
    equal(await page.getByText("Pixel", { exact: true }).count(), 0);
    await see(sure);
    // a minute in which the service does not answer takes nothing away, and moves nothing under a finger
    await page.evaluate("Object.assign(window, { had: window.devices, devices: null })");
    await page.clock.fastForward(61_000);
    await page.evaluate("Object.assign(window, { devices: window.had })");
    await sure.getByRole("button", { name: "Cancel" }).click();
    for (const name of ["Unknown phone", "attic"]) await see(settings(page).getByText(name, { exact: true }));
    equal(await settings(page).getByRole("alert").count(), 0);
  } },

  "a removal that wants a newer sign-in says so, leaves all as it was and offers one": { ...DESKTOP, async walk({ page, open }) {
    await account(page, true);
    await open("/settings/account");
    await see(button(page, "Remove attic"));
    await page.evaluate("window.says = 'old_sign_in'");
    await button(page, "Remove attic").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
    await see(settings(page).getByRole("alert").getByText("Your sign-in is more than ten minutes old."));
    await see(settings(page).getByText("attic", { exact: true }));
    await button(page, "Sign in with GitHub").click();
    await page.evaluate("window.go('done')");
    await gone(settings(page).getByRole("alert"));
    // nor does one for another account take the place of this one
    await page.evaluate("window.says = 'old_sign_in'");
    await button(page, "Remove attic").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
    await button(page, "Sign in with GitHub").click();
    await page.evaluate("window.go('other')");
    await see(settings(page).getByText("That is another account than the one you were signed in to. Nothing was changed."));
    await see(settings(page).getByText("Signed in with GitHub", { exact: true }));
    // the new sign-in removes nothing by itself
    deepEqual(await did(page), ["pc attic", "in by github", "pc attic", "in by github"]);
  } },

  "a sign-in that ended on another page is gone from this one": { ...DESKTOP, async walk({ page, open }) {
    await account(page, true);
    await open("/settings/account");
    await see(button(page, "Remove attic"));
    await page.evaluate("window.now = null; window.tell()");
    await see(button(page, "Sign in with GitHub"));
    equal(await button(page, "Remove attic").count(), 0);
  } },

  "a PC in no account is added by one press, or waits for another device, and one in another account is not": { ...DESKTOP, async walk({ page, pc, open }) {
    await account(page, true);
    await open("/settings/account");
    await see(settings(page).getByText("This PC is not in your account yet."));
    await page.evaluate("window.adds = 'relay_off'");
    await button(page, "Add this PC").click();
    await see(settings(page).getByRole("alert").getByText("Turn on the relay of this PC first, then add it."));
    await page.evaluate("window.adds = 'waits'");
    await button(page, "Add this PC").click();
    await see(settings(page).getByText("Say yes on another device of your account to add this PC."));
    ok(await button(page, "Add this PC").isDisabled());
    // however often the PC says something meanwhile
    const says = setInterval(() => { pc.dev.accountId = null; void page.evaluate("window.tell()").catch(() => {}); }, 1_000);
    await page.evaluate("window.taken = 'declined'");
    await see(settings(page).getByRole("alert").getByText("Another device of your account said no."));
    clearInterval(says);
    await page.evaluate("window.taken = 'waits'");
    await button(page, "Add this PC").click();
    await see(settings(page).getByText("Say yes on another device of your account to add this PC."));
    pc.dev.accountId = "acct_one_of_mine";
    await page.evaluate("window.taken = 'done'");
    await see(settings(page).getByText("This PC is in your account."));
    equal(await button(page, "Add this PC").count(), 0);
    pc.dev.accountId = "acct_of_somebody";
    await page.reload();
    await see(settings(page).getByText("This PC is in another account."));
    equal(await button(page, "Add this PC").count(), 0);
  } },

  "a device that may only watch sees no account, and a page that cannot sign in says where one can": { ...DESKTOP, async walk({ page, pc, open }) {
    await account(page, true);
    pc.watch = true;
    await open("/settings/account");
    await see(settings(page).getByText("Account sign-in and changes require a device that can drive this PC."));
    equal(await settings(page).getByText("Signed in with GitHub").count(), 0);
    pc.watch = false;
    await page.addInitScript("{ const before = globalThis.ovisWay; globalThis.ovisWay = (near) => ({ ...before(near), accountPage: async () => null }); }");
    await page.reload();
    await see(settings(page).getByText("This page cannot sign in."));
  } },

  "nothing of the account is offered before the PC has said whether this device may do more than watch": { ...DESKTOP, async walk({ page, pc, open }) {
    await account(page, true);
    await open("/settings/account");
    await see(button(page, "Remove attic"));
    // it could do more the last time
    Object.assign(pc, { watch: true, silent: true });
    await page.reload();
    await see(settings(page).getByRole("heading", { name: "Account", exact: true }).first());
    await Bun.sleep(1_500);
    equal(await settings(page).getByText("Signed in with GitHub").count(), 0);
    equal(await button(page, "Remove attic").count(), 0);
  } },

  "an answer that wants a newer sign-in leads to one, though somebody is signed in": { ...DESKTOP, async walk({ page, open }) {
    await account(page, true);
    await page.addInitScript(`{ const before = globalThis.ovisWay, no = async () => "old_sign_in"; globalThis.ovisWay = (near) => ({ ...before(near), signedInAs: async () => "a 1",
      joins: async () => [{ id: "ovis:unconfirmed-pc:attic", as: "a 1", name: "attic", os: "Linux", country: null, city: null, at: Date.now() - 60000, until: Date.now() + 540000, add: no, refuse: no }] }); }`);
    await open("/");
    const card = page.getByRole("group", { name: "Waiting for your answer" });
    await see(card);
    await read(page);
    await card.getByRole("button", { name: "No", exact: true }).click();
    await card.getByRole("link", { name: "Sign in again" }).click();
    await button(page, "Sign in with GitHub").click();
    await page.evaluate("window.go('done')");
    await gone(button(page, "Sign in with GitHub"));
    await see(settings(page).getByText("Signed in with GitHub", { exact: true }));
    deepEqual(await did(page), ["in by github"]);
  } },

  "the page of the account is one press from the devices, and back on a phone leads to them": { async walk({ page, open }) {
    await account(page, true);
    await open("/settings/devices");
    await page.getByRole("link", { name: "Sign in to Ovis" }).tap();
    await see(page.getByRole("heading", { name: "Account", level: 1 }));
    await page.getByRole("link", { name: "Back to PCs & devices" }).tap();
    await see(page.getByRole("heading", { name: "PCs & devices", level: 1 }));
  } },

  "a sign-in that is under way goes on while somebody searches the settings": { ...DESKTOP, async walk({ page, open }) {
    await account(page, false);
    await open("/settings/account");
    await button(page, "Sign in with GitHub").click();
    const waits = settings(page).getByText("Finish signing in on the page that opened."), search = settings(page).getByRole("searchbox");
    await see(waits);
    await search.fill("font");
    await gone(waits);
    await search.fill("");
    await see(waits);
    await page.evaluate("window.go('done')");
    await see(settings(page).getByText("Signed in with GitHub", { exact: true }));
  } },

  "devices and PCs of the account that could not be read again stay in sight, and say so": { ...DESKTOP, async walk({ page, open }) {
    await account(page, true);
    await open("/settings/account");
    await see(settings(page).getByText("Pixel", { exact: true }));
    await page.evaluate("window.before = window.devices; window.devices = null; window.tell()");
    const alert = settings(page).getByRole("alert");
    await see(alert);
    equal(await settings(page).getByText("Pixel", { exact: true }).count(), 1);
    await page.evaluate("window.devices = window.before");
    await alert.getByRole("button").click();
    await gone(alert);
  } },

  "an account is deleted by a second answer alone, which says before what goes, and never by two quick presses": { async walk({ page, open }) {
    await account(page, true);
    await open("/settings/account");
    const erase = button(page, "Delete account"), sure = page.getByRole("alertdialog", { name: "Delete account for good?" }), yes = sure.getByRole("button", { name: "Delete account" });
    await tap(erase);
    await see(sure.getByText("It cannot be undone."));
    await tap(sure.getByRole("button", { name: "Cancel" }));
    await gone(sure);
    // a finger that is on the answer as soon as that is there is too quick for it
    const quick = page.evaluate<void>(`new Promise((over) => { const finds = () => {
      const yes = [...document.querySelectorAll("[role=alertdialog] button")].find((one) => one.textContent === "Delete account");
      if (!yes) return requestAnimationFrame(finds);
      const finger = { bubbles: true, cancelable: true, composed: true, pointerType: "touch", pointerId: 7, isPrimary: true, button: 0 };
      for (const type of ["pointerdown", "pointerup", "click"]) yes.dispatchEvent(new PointerEvent(type, finger));
      over();
    }; finds(); })`);
    await tap(erase);
    await quick;
    await see(sure);
    deepEqual(await did(page), []);
    // it is refused first, and stays then
    await page.evaluate("window.says = 'renews'");
    await tap(yes);
    await see(settings(page).getByText("Cancel your subscription first, then delete the account."));
    equal(await settings(page).getByText("Your account was deleted.").count(), 0);
    await page.evaluate("window.says = null; window.holds = new Promise((done) => { window.lets = done; }); void 0");
    await tap(erase);
    await tap(yes);
    equal(await sure.getByRole("button", { name: "Delete account" }).isDisabled(), true);
    await page.evaluate("window.lets()");
    await see(settings(page).getByText("Your account was deleted."));
    await see(button(page, "Sign in with GitHub"));
    deepEqual(await did(page), ["delete acct_one_of_mine", "delete acct_one_of_mine"]);
  } },

  "every device is signed out by a second answer, and what a sign-in may not end is not offered": { ...DESKTOP, async walk({ page, open }) {
    await account(page, true);
    await open("/settings/account");
    await button(page, "Sign out every device").click();
    const sure = page.getByRole("alertdialog", { name: "Sign out every device?" });
    await see(sure.getByText("Devices paired with a PC can still open it"));
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    deepEqual(await did(page), []);
    await button(page, "Sign out every device").click();
    await sure.getByRole("button", { name: "Sign out every device" }).click();
    await see(settings(page).getByText("Every device was signed out."));
    deepEqual(await did(page), ["every sign-in of acct_one_of_mine"]);
    // one that was made with a code ends no account, and one by a way that was only just added does not yet
    for (const [may, says] of [["elsewhere", 1], ["later", 0]] as const) {
      await page.evaluate((may) => { Object.assign(window, { may, now: "acct_one_of_mine" }); (window as unknown as { tell: () => void }).tell(); }, may);
      await see(button(page, "Sign out"));
      await see(settings(page).getByText("Pixel", { exact: true }));
      await until(async () => await settings(page).getByText("To delete your account, use the Ovis phone app").count() === says);
      equal(await button(page, "Delete account").count() + await button(page, "Sign out every device").count(), 0);
    }
  } },

  "a question of one sign-in goes as somebody else signs in, and an account that was deleted meanwhile is told of": { ...DESKTOP, async walk({ page, open }) {
    await account(page, true);
    await open("/settings/account");
    const sure = page.getByRole("alertdialog", { name: "Delete account for good?" }), other = (): Promise<void> => page.evaluate("window.now = 'acct_of_another'; tell();");
    await button(page, "Delete account").click();
    await see(sure);
    await other();
    await gone(sure);
    await see(settings(page).getByText("Account ID: acct_of_anot"));
    equal(await settings(page).getByRole("alert").count(), 0);
    deepEqual(await did(page), []);
    // it is under way at the service as somebody signs in in another tab
    await page.evaluate("window.now = 'acct_one_of_mine'; tell(); window.holds = new Promise((done) => { window.lets = done; }); void 0");
    await see(settings(page).getByText("Account ID: acct_one_of_"));
    await button(page, "Delete account").click();
    await sure.getByRole("button", { name: "Delete account" }).click();
    await until(async () => (await did(page)).length === 1);
    await other();
    await see(settings(page).getByText("Account ID: acct_of_anot"));
    await page.evaluate("window.lets()");
    await see(settings(page).getByText("The previous account was deleted. You're now signed in to another account."));
    await see(button(page, "Sign out"));
    // and why the one of before was refused is nothing to them, nor that every device of that account was signed out
    await page.evaluate("window.now = 'acct_one_of_mine'; tell(); window.says = 'renews'; window.holds = new Promise((done) => { window.lets = done; }); void 0");
    await see(settings(page).getByText("Account ID: acct_one_of_"));
    await button(page, "Delete account").click();
    await sure.getByRole("button", { name: "Delete account" }).click();
    await until(async () => (await did(page)).length === 2);
    await other();
    await see(settings(page).getByText("Account ID: acct_of_anot"));
    await page.evaluate("window.lets()");
    await until(() => page.evaluate<boolean>("window.answered === 2"));
    equal(await settings(page).getByRole("alert").count(), 0);
    // nor what was told already
    await page.evaluate("window.now = 'acct_one_of_mine'; tell()");
    await see(settings(page).getByText("Account ID: acct_one_of_"));
    await button(page, "Delete account").click();
    await sure.getByRole("button", { name: "Delete account" }).click();
    await see(settings(page).getByRole("alert").getByText("Cancel your subscription first, then delete the account."));
    await other();
    await see(settings(page).getByText("Account ID: acct_of_anot"));
    equal(await settings(page).getByRole("alert").count(), 0);
    await page.evaluate("window.now = 'acct_one_of_mine'; window.says = null; tell()");
    await see(settings(page).getByText("Account ID: acct_one_of_"));
    await button(page, "Sign out every device").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out every device" }).click();
    await see(settings(page).getByText("Every device was signed out."));
    await other();
    await see(settings(page).getByText("Account ID: acct_of_anot"));
    equal(await settings(page).getByText("Every device was signed out.").count(), 0);
  } },

  "the ways to sign in to the account are added and removed, each by a press of its own, and what changed is told": { ...DESKTOP, async walk({ page, open }) {
    await account(page, true);
    await page.addInitScript("window.ways = ['github'];");
    await open("/settings/account");
    const by = settings(page).getByText("You signed in with it on this device.");
    await see(by);
    equal(await button(page, "Remove GitHub").count(), 0, "the way of this very sign-in stays");
    await page.evaluate("window.says = 'in_use'");
    await button(page, "Add Google").click();
    await see(settings(page).getByRole("alert").getByText("That sign-in is linked to another Ovis account."));
    await see(settings(page).getByRole("link", { name: "See how" }));
    await page.evaluate("window.says = null");
    await button(page, "Add Google").click();
    // this device is signed in by the new one from then on
    await see(settings(page).getByText("Signed in with Google"));
    await see(button(page, "Remove GitHub"));
    equal(await button(page, "Remove Google").count() + await settings(page).getByRole("alert").count(), 0);
    await see(settings(page).getByText(/Dec \d+ · Google added · Device 2/));
    await button(page, "Remove GitHub").click();
    const sure = page.getByRole("alertdialog", { name: "Remove GitHub from your account?" });
    await see(sure.getByText("You can no longer sign in to this account with GitHub."));
    deepEqual(await did(page), ["with google", "with google"]);
    await sure.getByRole("button", { name: "Remove", exact: true }).click();
    await see(button(page, "Add GitHub"));
    deepEqual(await did(page), ["with google", "with google", "without github"]);
    // why it was not added is nothing to whoever signed in meanwhile
    await page.evaluate("window.says = 'in_use'; window.answered = 0; window.holds = new Promise((done) => { window.lets = done; }); void 0");
    await button(page, "Add GitHub").click();
    await until(async () => (await did(page)).length === 4);
    await page.evaluate("window.now = 'acct_of_another'; tell();");
    await see(settings(page).getByText("Account ID: acct_of_anot"));
    await page.evaluate("window.lets()");
    await until(() => page.evaluate<boolean>("window.answered === 1"));
    equal(await settings(page).getByRole("alert").count(), 0);
    // one that was only just added changes nothing yet, and a page of a PC itself adds none
    await page.evaluate("Object.assign(window, { settles: Date.now() + 3600000, ways: ['github', 'google'] }); tell();");
    await see(settings(page).getByText(/^Changes available from /));
    equal(await button(page, "Remove GitHub").count() + await button(page, "Add Apple").count(), 0);
    // and offers it by itself once that time is over
    await page.evaluate("window.settles = Date.now(); tell();");
    await until(() => page.evaluate<boolean>("window.reads > 0"));
    await page.evaluate("window.settles = null");
    await see(button(page, "Add Apple"));
    await page.evaluate("Object.assign(window, { settles: null, adds: null }); tell();");
    await see(settings(page).getByText("Add another way to sign in at app.ovis.sh or in the Ovis phone app."));
  } },
};
