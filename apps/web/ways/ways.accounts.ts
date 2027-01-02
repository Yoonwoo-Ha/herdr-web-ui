import { unfolded } from "./unfolded.ts";
import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { UsageAccount } from "../../../packages/wire/usage.ts";
import type { Pc } from "../../../packages/wire/v1.ts";
import type { ScriptedPc } from "./server.ts";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const account = (id: string, name: string, more: Partial<UsageAccount> = {}): UsageAccount => ({ id, key: `${id}:${name}`, account: `${name}@example.com`, plan: "max", problem: null, ...more });
/** The fold with the accounts and the hub. */
const card = (page: Page): Locator => page.getByRole("dialog", { name: "Settings", exact: true }).locator("details").filter({ has: page.locator("[data-group=accounts]") }).first();
/** A PC that shows what is left of these accounts. */
function has(pc: ScriptedPc, ...providers: UsageAccount[]): void {
  pc.gone("question:q1");
  pc.preferences = { showUsage: true };
  pc.put({ ...pc.entities.get("pc") as Pc, usage: true });
  pc.usage = { providers, removed: [] };
}
/** Everything the page has by now, and all that went out from it but for what is `meant` to have it. */
function told(page: Page, meant: string): () => Promise<string> {
  const said: string[] = [];
  page.on("request", (request) => { said.push(request.url()); if (!request.url().endsWith(meant)) said.push(request.postData() ?? ""); });
  page.on("console", (line) => { said.push(line.text()); });
  return async () => `${said.join("\n")}${await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.cookie, location.href, history.state, document.documentElement.outerHTML]))}`;
}

export const ACCOUNT_WAYS: Ways = {
  "an account is taken off the list of the settings only once somebody said so, comes back, and is signed in to again": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    has(pc, account("claude", "work"), account("codex", "home", { problem: "expired" }), account("claude", "cliproxy:7", { account: "lent@example.com" }));
    await open("/settings/usage");
    const list = card(page), sure = page.getByRole("alertdialog", { name: "Remove Claude · work@example.com?" }), button = (name: string): Locator => list.getByRole("button", { name, exact: true });
    await see(list.getByText("Claude · max · Signed in", { exact: true }));
    await see(list.getByText("Claude · max · Hub · Signed in", { exact: true }));
    // what the hub lends is the hub's to end
    equal(await button("Remove Claude · lent@example.com").count(), 0);
    await button("Remove Claude · work@example.com").click();
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    deepEqual(pc.accountAsks, []);
    await button("Remove Claude · work@example.com").click();
    await sure.getByRole("button", { name: "Remove", exact: true }).click();
    await gone(sure);
    await see(list.getByText("Claude · Removed from Ovis", { exact: true }));
    await button("Restore Claude · work@example.com").click();
    await see(button("Remove Claude · work@example.com"));
    deepEqual(pc.accountAsks, ["DELETE claude:work", "POST claude:work"]);
    pc.usage = { providers: [], removed: [account("claude", "work")] };
    await button("Remove Claude · work@example.com").click();
    pc.usage = { providers: [account("codex", "home", { problem: "expired" })], removed: [] };
    await sure.getByRole("button", { name: "Remove", exact: true }).click();
    await see(list.getByRole("alert").getByText("It was changed meanwhile, so nothing was removed."));
    await button("Sign in again to Codex · home@example.com").click();
    await see(page.getByRole("dialog", { name: "Sign in to Codex" }));
    await until(() => pc.signIns.length === 1);
    deepEqual(pc.signIns, ["codex codex:home true"]);
    pc.watch = true;
    await open("/settings/usage");
    await see(list.getByText("home@example.com"));
    equal(await list.locator("[data-group=accounts]").getByRole("button").count(), 0);
  } },

  "another account is added in the settings to its end, one that is left is ended once, and the code stays nowhere": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    has(pc);
    const secret = "never-kept-9f3a#state", all = told(page, "/api/usage/login/code");
    await open("/settings/usage");
    const adds = page.getByRole("dialog", { name: "Add account" }), name = adds.getByRole("textbox", { name: "Account name", exact: true }), start = adds.getByRole("button", { name: "Start sign-in" }), begin = (): Promise<void> => card(page).getByRole("button", { name: "Add account" }).click();
    await begin();
    await adds.getByRole("radio", { name: "Codex" }).click();
    await name.fill("My work");
    await start.click();
    equal(await name.evaluate((one: HTMLInputElement) => one.validity.patternMismatch), true);
    deepEqual(pc.signIns, []);
    await name.fill("one");
    await start.click();
    const codex = page.getByRole("dialog", { name: "Sign in to Codex" });
    await see(codex.getByText("Waiting for Codex to show its sign-in page…"));
    await page.keyboard.press("Escape");
    await gone(codex);
    await until(() => pc.signIns.length === 2);
    await begin();
    await name.fill("work");
    await name.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Sign in to Claude Code" }), code = dialog.getByRole("textbox", { name: "Paste the code the page shows" });
    pc.signIn = { ...pc.signIn, url: "https://claude.ai/oauth?code=1", wants_code: true };
    await code.fill(secret);
    await code.press("Enter");
    await until(() => pc.signIns.length === 4);
    pc.usage = { providers: [account("claude", "work")] };
    pc.signIn = { ...pc.signIn, wants_code: false, ended: true, succeeded: true, account: "work@example.com" };
    await see(dialog.getByText("Signed in as work@example.com."));
    await dialog.getByRole("button", { name: "Done" }).click();
    await see(card(page).getByText("work@example.com"));
    deepEqual(pc.signIns, ["codex one true", "/cancel one", "claude work true", `/code one ${secret}`]);
    ok(!(await all()).includes("never-kept"));
  } },

  "neither an account nor a hub is removed that took the place of the one somebody said yes to": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    const more = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name) => account("claude", name));
    has(pc, account("codex", "home", { key: "codex@0123456789ab", whose: "one" }), ...more);
    pc.hub = { configured: true, url: "http://a.local:8317", ok: true, problem: null };
    await open("/settings/usage");
    const list = card(page), sure = page.getByRole("alertdialog"), yes = sure.getByRole("button", { name: "Remove", exact: true }), changed = list.getByRole("alert").getByText("It was changed meanwhile");
    await list.getByRole("button", { name: "Remove Codex · home@example.com" }).click();
    await see(sure);
    // the same person in another workspace, whose plan is another one
    const other = account("codex", "home", { key: "codex@0123456789ab", whose: "two", plan: "team" });
    pc.usage = { providers: [other, ...more], removed: [] };
    await yes.click();
    await see(changed);
    await see(list.getByText("Codex · team · Signed in"));
    deepEqual(pc.usage, { providers: [other, ...more], removed: [] });
    // it is said below the last account, and somebody pressed at the first
    await until(() => changed.evaluate((element) => { const { top, bottom } = element.getBoundingClientRect(), at = document.elementFromPoint(innerWidth / 2, (top + bottom) / 2); return top >= 0 && bottom <= innerHeight && (at?.contains(element) || element.contains(at)) === true; }));
    await list.getByRole("button", { name: "Remove hub" }).click();
    await see(sure.getByText("The accounts of http://a.local:8317 disappear"));
    pc.hub = { ...pc.hub, url: "http://b.local:8317" };
    await yes.click();
    await see(changed);
    await see(list.getByText("http://b.local:8317 · Connected"));
    equal(pc.hub.configured, true);
  } },

  "an older Ovis of the PC is asked to take an account off as it knows it, and where it cannot is said to need an update": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.accountsOld = true;
    has(pc, account("claude", "work"), account("codex", "home", { key: "codex@0123456789ab", whose: "one" }));
    await open("/settings/usage");
    const list = card(page), yes = page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true });
    await list.getByRole("button", { name: "Remove Claude · work@example.com" }).click();
    await yes.click();
    await see(list.getByText("Claude · Removed from Ovis", { exact: true }));
    // the PC went back to an older Ovis after it told whose this one is
    await list.getByRole("button", { name: "Remove Codex · home@example.com" }).click();
    await yes.click();
    await see(list.getByRole("alert").getByText("The Ovis there is too old for it. Update it first."));
    await see(list.getByRole("button", { name: "Remove Codex · home@example.com" }));
    deepEqual(pc.accountAsks, ["DELETE claude:work", "DELETE codex@0123456789ab"]);
  } },

  "a new key of the hub whose answer was lost is not taken for saved, on the page and in the search, and is asked for again": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    has(pc);
    pc.hub = { configured: true, url: "http://hub.local:8317", ok: true, problem: null };
    pc.hubKey = "old";
    // Playwright does not see in WebKit what the worker of the page asks for
    await page.addInitScript("const asks = fetch; let lost = 0; globalThis.fetch = (of, how) => { const said = asks(of, how); return how?.method === 'PUT' && String(of?.url ?? of).endsWith('/api/cliproxy') && ++lost < 3 ? said.then(() => { if (lost === 1) throw new TypeError('lost'); return new Response('Bad Gateway', { status: 502 }); }) : said; }");
    await open("/settings/usage");
    await see(card(page).getByText("http://hub.local:8317 · Connected"));
    const search = page.getByRole("searchbox", { name: "Search settings" }), form = page.getByRole("dialog", { name: "Connect a hub" }), key = form.getByLabel("Management key", { exact: true }), go = form.getByRole("button", { name: "Connect", exact: true }), unknown = /it is not known whether it saved the new key/;
    await search.fill("hub");
    await page.getByRole("region", { name: "Search results" }).getByRole("button", { name: "Hub: Edit" }).click();
    await key.fill("new");
    await go.click();
    await see(form.getByRole("alert").getByText(unknown));
    // without one the key from before could answer for it
    await go.click();
    equal(await key.evaluate((one: HTMLInputElement) => one.validity.valueMissing), true);
    equal(pc.hubAsks.length, 1);
    // nor does one know it where something on the way to the PC answers in its place
    await key.fill("new");
    await go.click();
    await until(() => pc.hubAsks.length === 2);
    await see(form.getByRole("alert").getByText(unknown));
    await page.keyboard.press("Escape");
    await gone(form);
    await search.fill("");
    await see(card(page).getByRole("alert").getByText(unknown));
    // nor is it forgotten while somebody looks at other settings
    await page.getByRole("link", { name: "Terminal", exact: true }).click();
    await gone(card(page));
    await page.getByRole("link", { name: "Agents", exact: true }).click();
    await see(card(page).getByRole("alert").getByText(unknown));
    await card(page).getByRole("button", { name: "Hub: Edit" }).click();
    await key.fill("new");
    await go.click();
    await gone(form);
    await gone(card(page).getByRole("alert"));
    deepEqual(pc.hubAsks, Array(3).fill("PUT http://hub.local:8317 key"));
  } },

  "accounts and a hub that could not be read say so, and are read again for whoever asks": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    has(pc, account("claude", "work"));
    pc.accountsUnread = true;
    await open("/settings/usage");
    const list = card(page);
    await see(list.getByRole("alert").getByText("Could not read this PC's accounts."));
    equal(await list.getByText("Loading…").count(), 0);
    pc.accountsUnread = false;
    await list.getByRole("button", { name: "Try again" }).click();
    await see(list.getByText("work@example.com"));
    await see(list.getByRole("button", { name: "Hub: Connect" }));
    await gone(list.getByRole("alert"));
  } },

  "a hub is connected with its key, changed without it and removed, and the key stays nowhere on the page": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    has(pc);
    const secret = "never-kept-51c7", all = told(page, "/api/cliproxy"), list = card(page), form = page.getByRole("dialog", { name: "Connect a hub" }), url = form.getByRole("textbox", { name: "Hub URL" }), key = form.getByLabel("Management key", { exact: true }), go = form.getByRole("button", { name: "Connect" });
    await open("/settings/usage");
    await list.getByRole("button", { name: "Hub: Connect" }).click();
    pc.hubProblem = "The hub refused the key.";
    await url.fill("http://hub.local:8317");
    await key.fill(secret);
    await go.click();
    await see(form.getByRole("alert").getByText("The hub refused the key."));
    equal(await key.inputValue(), "");
    pc.hubProblem = null;
    pc.usage = { providers: [account("claude", "cliproxy:7", { account: "lent@example.com" })] };
    // it was saved with that key
    await go.click();
    await gone(form);
    await see(list.getByText("http://hub.local:8317 · Connected"));
    await see(list.getByText("lent@example.com"));
    await list.getByRole("button", { name: "Hub: Edit" }).click();
    await url.fill("http://other.local:8317");
    await go.click();
    await see(form.getByRole("alert").getByText("Invalid Hub request"));
    await page.keyboard.press("Escape");
    await gone(form);
    await list.getByRole("button", { name: "Remove hub" }).click();
    await page.getByRole("alertdialog", { name: "Remove hub?" }).getByRole("button", { name: "Remove", exact: true }).click();
    await see(list.getByRole("button", { name: "Hub: Connect" }));
    deepEqual(pc.hubAsks, ["PUT http://hub.local:8317 key", "PUT http://hub.local:8317", "PUT http://other.local:8317", "DELETE http://hub.local:8317"]);
    ok(!(await all()).includes("never-kept"));
  } },

  "an account is signed in to through the hub in a tab of its own, one that is left is ended there, and the address with its code stays nowhere": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    has(pc, account("claude", "work"));
    const context = page.context(), secret = "never-kept-77d1", all = told(page, "/api/cliproxy/callback"), adds = page.getByRole("dialog", { name: "Add account" }), start = adds.getByRole("button", { name: "Start sign-in" });
    await context.route("https://hub.example/**", (route) => route.fulfill({ contentType: "text/html", body: "Who are you?" }));
    const through = async (whose: string): Promise<void> => { await card(page).getByRole("button", { name: "Add account" }).click(); await adds.getByRole("radio", { name: whose }).click(); await adds.getByRole("radio", { name: "Through the hub" }).click(); };
    const begins = async (): Promise<Page> => { const [tab] = await Promise.all([context.waitForEvent("page"), start.click()]); await tab.waitForURL(/^https:\/\/hub\.example\/authorize/); return tab; };
    await open("/settings/usage");
    // without a hub there is one to connect first, and then one goes on where one was
    await through("Codex");
    equal(await start.count(), 0);
    await adds.getByRole("button", { name: "Connect a hub first" }).click();
    const form = page.getByRole("dialog", { name: "Connect a hub" });
    await form.getByLabel("Management key", { exact: true }).fill("key");
    await form.getByRole("button", { name: "Connect", exact: true }).click();
    await see(start);
    equal(await adds.getByRole("radio", { name: "Codex" }).getAttribute("aria-checked"), "true");
    const codex = page.getByRole("dialog", { name: "Sign in to Codex" }), left = await begins();
    // the page of somebody else has no hold on this one
    equal(await left.evaluate(() => opener), null);
    await see(codex.getByText("Waiting for sign-in…"));
    await page.keyboard.press("Escape");
    await gone(codex);
    await until(() => pc.hubSignIns.size === 0);
    // whoever has done with it goes back; WebKit draws no page behind another one
    const back = async (from: Page): Promise<void> => { await from.close(); await page.bringToFront(); };
    await back(left);
    await through("Claude");
    const claude = page.getByRole("dialog", { name: "Sign in to Claude" }), tab = await begins(), landed = claude.getByRole("textbox", { name: "On another device? Paste the address you landed on." });
    await landed.fill("https://elsewhere.example/?code=1");
    await claude.getByRole("button", { name: "Submit" }).click();
    await see(claude.getByRole("alert").getByText("Invalid Hub request"));
    const state = new URL(tab.url()).searchParams.get("state")!;
    pc.usage = { providers: [account("claude", "work"), account("claude", "cliproxy:7", { account: "lent@example.com" })], removed: [] };
    await landed.fill(`http://localhost:54545/callback?state=${state}&code=${secret}`);
    await landed.press("Enter");
    await gone(claude);
    await see(card(page).getByText("lent@example.com"));
    deepEqual(pc.hubSignInAsks.map((one) => one.replace(/ https?:.*/, "")), ["POST login codex", "DELETE login s1", "POST login claude", `POST callback claude ${state}`, `POST callback claude ${state}`]);
    ok(!(await all()).includes("never-kept"));
    await back(tab);
    // a browser that opens no tab has a link, and so have an app and the home screen of an iPhone, which open none for it
    await page.evaluate(() => { window.open = () => null; });
    const link = claude.getByRole("link", { name: "Open sign-in page" }), byLink = async (n: number): Promise<void> => {
      await through("Claude");
      await start.click();
      await see(link);
      deepEqual([await link.getAttribute("href"), await link.getAttribute("target"), context.pages().length], [`https://hub.example/authorize?state=s${n}`, "_blank", 1]);
      pc.hubSignIns.set(`s${n}`, "ok");
      await gone(claude);
    };
    await byLink(6);
    await page.addInitScript(() => { Object.defineProperty(navigator, "standalone", { get: () => true }); });
    await page.reload();
    await byLink(7);
  } },

  "the accounts of a service have the order that somebody gives them, and one that is hidden from the usage says so and is shown again": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    has(pc, account("claude", "work"), account("claude", "home"), account("codex", "one"));
    // as the earlier screens left it
    pc.preferences = { showUsage: true, usageOrder: ["claude:home", "claude:work", "claude:gone"], usageHidden: ["claude:home"] };
    await open("/settings/usage");
    const list = card(page), button = (name: string): Locator => list.getByRole("button", { name, exact: true }), names = async (): Promise<string[]> => (await list.getByText(/@example\.com$/).allTextContents());
    await until(async () => (await names()).join() === "home@example.com,work@example.com,one@example.com");
    await see(list.getByText("Claude · max · Hidden in the usage · Signed in", { exact: true }));
    // none goes to another service, and one alone goes nowhere
    deepEqual([await button("Move Claude · home@example.com up").isDisabled(), await button("Move Claude · work@example.com down").isDisabled(), await button("Move Codex · one@example.com up").count()], [true, true, 0]);
    await button("Move Claude · home@example.com down").click();
    await until(async () => (await names()).join() === "work@example.com,home@example.com,one@example.com");
    await until(() => JSON.stringify(pc.preferences["usageOrder"]) === JSON.stringify(["claude:work", "claude:home", "codex:one", "claude:gone"]));
    const shows = button("Show Claude · home@example.com in the usage");
    equal(await shows.getAttribute("aria-pressed"), "false");
    await shows.click();
    await until(() => JSON.stringify(pc.preferences["usageHidden"]) === "[]");
    equal(await shows.getAttribute("aria-pressed"), "true");
  } },
};
