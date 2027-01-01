import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { OwnChrome, Pane, Pc } from "../../../packages/wire/v1.ts";
import type { ScriptedPc } from "./server.ts";
import { push } from "./shop.ts";
import { held } from "./ways.menus.ts";
import { box, gone, see, until, type Ways } from "./ways.ts";

const PC = { size: { width: 1440, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const MAIL = "https://mail.example.com/inbox", SETTINGS = "/settings/browser", PLACE = "/pane/pay/web/-";
const button = (at: Page | Locator, name: string): Locator => at.getByRole("button", { name, exact: true });
const window = (page: Page, name: string): Locator => page.getByRole("dialog", { name, exact: true });
/** What the PC tells of the Chrome on the MacBook; without a word none is connected. */
const chrome = (pc: ScriptedPc, is?: OwnChrome["is"], more: Partial<OwnChrome> = {}): void => pc.put({ ...pc.entities.get("pc") as Pc, browses: true, glances: true, chromes: is ? [{ id: "mac", name: "macbook", is, panes: [], ...more }] : [] });
/** An agent asks for it: Ovis puts the question, and its terminal shows none. */
function asks(pc: ScriptedPc, more: object = {}): void {
  chrome(pc, "ready");
  pc.change("pay", { status: "blocked", since: Date.now() });
  pc.put({ ...push("own"), text: "", about: MAIL, topic: "macbook", tool: "my Chrome", options: [{ id: "yes", label: "Yes", detail: null }, { id: "always", label: "Yes, always", detail: null }, { id: "no", label: "No", detail: null }], ...more });
}
/** It has the page there. */
function works(pc: ScriptedPc, page: object = {}): ReturnType<ScriptedPc["browser"]> {
  const browser = pc.browser("pay");
  browser.put({ url: MAIL, title: "Inbox", driven: true, chrome: { name: "macbook" }, ...page });
  pc.change("pay", { status: "working", since: Date.now(), page: { url: MAIL, at: Date.now(), driven: "pay", chrome: "macbook" } });
  return browser;
}
/** Ovis's own extension is for no other browser. */
const isChrome = (page: Page): boolean => page.context().browser()?.browserType().name() === "chromium";
const NOT_DONE = "Not done.";
const TERMS = /^As you are signed in there, on macbook\. This conversation does not ask again\./;

export const OWN_CHROME_WAYS: Ways = {
  "the Chrome that this page is in connects itself, once its person has pressed the extension there": { ...PC, async walk({ page, pc, open }) {
    const OFFER = { chrome: "mac", hash: "#my-chrome=abc", code: "ABCD-2345", ms: 600_000 }, address = (): string => page.url().replace(/^https?:\/\/[^/]+/, "");
    pc.gone("question:q1");
    pc.computers = [{ at: "office", name: "office", detail: null }];
    pc.offer = OFFER;
    chrome(pc);
    await open(SETTINGS);
    await button(page, "Connect").click();
    const connects = window(page, "Connect my browser"), offered = window(page, "Connect this Chrome"), done = window(page, "The Chrome on Mina's Mac is connected");
    // a Chrome of another computer comes as before. It has no use for an address that only this PC has
    if (isChrome(page)) {
      // this one stands first, and the computers come once somebody asks for them
      await see(button(connects, "Connect this Chrome"));
      equal(await button(connects, "Connect: office").count(), 0);
      await button(connects, "Choose").click();
    }
    await see(button(connects, "Connect: office"));
    equal(await connects.getByText(/open http/).count(), 0);
    if (!isChrome(page)) {
      // no other browser takes that extension
      equal(await button(connects, "Connect this Chrome").count(), 0);
      return;
    }
    const place = address();
    await button(connects, "Connect this Chrome").click();
    await see(offered.getByText("ABCD-2345", { exact: true }));
    await offered.getByText("What the extension can do", { exact: true }).click();
    await see(offered.getByText(/Your tabs themselves, cookies and files it keeps back by itself, from Ovis too\..* a rule that Ovis keeps, not a lock\.$/));
    equal(address(), place + OFFER.hash);
    // whoever closes that has offered nothing any more, and the address is as it was
    await offered.getByRole("button", { name: "Close" }).click();
    await gone(offered);
    await until(() => pc.chromed.at(-1)?.do === "withdraw");
    equal(address(), place);
    // nor does it stand there for whoever leaves this page meanwhile and comes back
    await button(page, "Connect").click();
    await button(connects, "Connect this Chrome").click();
    await until(() => address() === place + OFFER.hash);
    await page.goBack();
    await page.goForward();
    await see(button(page, "Connect"));
    await until(() => address() === place);
    await button(page, "Connect").click();
    await button(connects, "Connect this Chrome").click();
    await until(() => address() === place + OFFER.hash);
    chrome(pc, "ready", { name: "Mina's Mac", comes: true });
    await see(done.getByText(/^Now tell an agent to do something “in my Chrome”\./));
    equal(address(), place);
    await done.locator("footer").getByRole("button", { name: "Close" }).click();
    await gone(done);
    deepEqual(pc.chromed.map(({ do: does }) => does), ["offer", "withdraw", "offer", "offer"]);
    // it comes back by itself: nobody has to try that
    chrome(pc, "away", { name: "Mina's Mac", comes: true });
    await see(page.getByText("Offline now. Reconnects automatically once that Chrome is open."));
    equal(await button(page, "Try again").count(), 0);
    await button(page, "Disconnect").click();
    await see(page.getByRole("alertdialog", { name: "Disconnect the Chrome on Mina's Mac?" }).getByText(/^To use it again you connect it there once more\./));
  } },
  "a PC that reaches no other computer, as one with Windows, offers the extension alone, and says where to open Ovis for it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.offer = { chrome: "mac", hash: "#my-chrome=abc", code: "ABCD-2345", ms: 600_000 };
    pc.browsers = [];
    pc.computers = [];
    chrome(pc);
    await open(SETTINGS);
    await button(page, "Connect").click();
    const connects = window(page, "Connect my browser");
    if (isChrome(page)) await see(button(connects, "Connect this Chrome"));
    else await see(connects.getByText("Open this PC’s Ovis in desktop Chrome to connect the extension."));
    deepEqual([await button(connects, "Choose").count(), await connects.getByText("Your computer is not here?").count(), await connects.getByText(/over SSH/).count()], [0, 0, 0]);
    await connects.getByText("What the extension can do", { exact: true }).click();
    await see(connects.getByText(/Your tabs themselves, cookies and files it keeps back by itself, from Ovis too/));
  } },
  "nobody has pressed the extension in this Chrome for long: that is said, and it is offered anew": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.offer = { chrome: "mac", hash: "#my-chrome=abc", code: "ABCD-2345", ms: 600_000 };
    chrome(pc);
    if (!isChrome(page)) return;
    await page.clock.install();
    await open(SETTINGS);
    await button(page, "Connect").click();
    await button(window(page, "Connect my browser"), "Connect this Chrome").click();
    const failed = window(page, "Not connected"), offered = window(page, "Connect this Chrome");
    await see(offered.getByText("ABCD-2345", { exact: true }));
    await page.clock.fastForward(600_000);
    await see(failed.getByText("Nobody pressed anything there for ten minutes."));
    pc.offer = { ...pc.offer, code: "WXYZ-6789" };
    await button(failed, "Try again").click();
    await see(offered.getByText("WXYZ-6789", { exact: true }));
    // whoever goes back to choose one hears no more of the one before
    await offered.getByRole("button", { name: "Close" }).click();
    await button(page, "Connect").click();
    await button(window(page, "Connect my browser"), "Connect this Chrome").click();
    await see(offered);
    await page.clock.fastForward(600_000);
    // one who has asked anew waits for that, and does not go back in the middle of it
    const anew = pc.hold(/^\/v1\/chromes offer$/);
    await button(failed, "Try again").click();
    await until(async () => await button(failed, "Another computer").isDisabled());
    anew();
    await see(offered);
    await page.clock.fastForward(600_000);
    await see(failed);
    await button(failed, "Another computer").click();
    await see(button(window(page, "Connect my browser"), "Connect this Chrome"));
    equal(await button(page, "Try again").count(), 0);
  } },
  "whoever connects their own Chrome says which computer has it, hears what to press there, and why it was not connected": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.computers = [{ at: "macbook", name: "macbook", detail: "me@macbook.example.net" }, { at: "office", name: "office", detail: null }];
    chrome(pc);
    await open(SETTINGS);
    pc.loseNext = 1;
    await button(page, "Connect").click();
    const connects = window(page, "Connect my browser"), now = connects.locator("[aria-current=step]");
    // nobody knows yet whether there is one
    await see(connects.getByRole("alert").getByText("Could not look for computers."));
    equal(await connects.getByText(/knows no computer/).count(), 0);
    await button(connects, "Try again").click();
    // what Chrome is going to say is said before anything is pressed
    await see(connects.getByText(/^Chrome warns that the extension can read and change all sites\..* a rule Ovis keeps, not a lock\.$/));
    await connects.getByText("What the extension can do", { exact: true }).click();
    await see(connects.getByText(/It can, but Ovis gives an agent only the tabs that Ovis opened.* this is a rule that Ovis keeps, not a lock\.$/));
    await button(connects, "Connect: macbook").click();
    for (const [is, says] of [["reaching", "Connect to macbook"], ["extension", "Add the extension"], ["allow", "Press “Allow”"]] as const) {
      chrome(pc, is);
      await see(now.getByText(says, { exact: true }));
      deepEqual(await now.locator("[data-press]").allTextContents(), is === "reaching" ? [] : is === "extension" ? ["Add to Chrome", "Add extension"] : ["Allow"]);
      // Chrome itself shows no ad for Chrome
      equal(await now.getByText(/An ad for Chrome/).count(), 0);
    }
    chrome(pc, "stopped", { why: "key" });
    const failed = window(page, "Not connected");
    await see(failed.getByRole("alert").getByText(/^It does not take the SSH key of /));
    // a server has no screen to sign in at: they are told of the browser that works there
    chrome(pc, "stopped", { why: "screen" });
    await see(failed.getByRole("alert").getByText(/^Nobody is signed in at its screen\..* If it has no screen, use Ovis's browser: /));
    await button(failed, "Try again").click();
    await until(() => pc.chromed.length === 2);
    chrome(pc, "ready");
    const done = window(page, "The Chrome on macbook is connected");
    await see(done.getByText(/^Now tell an agent to do something “in my Chrome”\./));
    await done.locator("footer").getByRole("button", { name: "Close" }).click();
    await gone(done);
    await see(page.getByText("Say “in my Chrome” in any chat. It asks you first."));
    deepEqual(pc.chromed, [{ do: "begin", at: "macbook" }, { do: "again", chrome: "mac" }]);
  } },

  "whoever has another browser than Chrome says which, and is told of that one from then on, beside a Chrome that is connected already": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.computers = [{ at: "macbook", name: "macbook", detail: null }];
    pc.browsers = [{ id: "chrome", name: "Chrome" }, { id: "aside", name: "Aside" }];
    chrome(pc, "ready");
    await open(SETTINGS);
    await see(page.getByText("Chrome on macbook", { exact: true }));
    await button(page, "Connect").click();
    const connects = window(page, "Connect my browser");
    equal(await connects.getByRole("radio", { name: "Chrome", exact: true }).getAttribute("aria-checked"), "true");
    await connects.getByRole("radio", { name: "Aside", exact: true }).click();
    await see(connects.getByText(/^Pick the computer with your Aside$/));
    await button(connects, "Connect: macbook").click();
    await until(() => pc.chromed.length === 1);
    deepEqual(pc.chromed, [{ do: "begin", at: "macbook", browser: "aside" }]);
    const both = (is: OwnChrome["is"]): void => pc.put({ ...pc.entities.get("pc") as Pc, chromes: [{ id: "other", name: "macbook", is: "ready", panes: [] }, { id: "mac", name: "macbook", browser: "Aside", is, panes: [] }] });
    both("extension");
    // the button of Chrome's store has the name of the browser that it is seen in, and an ad for Chrome may lie over it there
    await see(connects.getByText(/^The Aside on macbook shows its store: Playwright Extension.* Press “Add to Aside”/));
    deepEqual(await connects.locator("[data-press]").allTextContents(), ["Add to Aside", "Add extension"]);
    await see(connects.getByText("No such button? An ad for Chrome may cover it: dismiss that first."));
    both("allow");
    await until(async () => JSON.stringify(await connects.locator("[data-press]").allTextContents()) === JSON.stringify(["Allow"]));
    both("ready");
    await see(window(page, "The Aside on macbook is connected").getByText(/“in my Aside”/));
    await page.keyboard.press("Escape");
    await see(page.getByText("Aside on macbook", { exact: true }));
    // an address goes to the one that they choose, though both are on one computer
    const browser = pc.browser("pay"), which = button(page, "Which browser");
    browser.put(null);
    await open(PLACE);
    await which.click();
    await page.getByRole("menuitemradio", { name: /^My Aside/ }).or(page.getByRole("menuitem", { name: /^My Aside/ })).click();
    await see(which.getByText("My Aside"));
    await page.getByRole("textbox", { name: "Address", exact: true }).fill("mail.example.com");
    await page.keyboard.press("Enter");
    await until(() => browser.did.some(({ type }) => type === "open"));
    deepEqual(browser.did.at(-1), { type: "open", url: "https://mail.example.com/", chrome: "mac" });
  } },

  "the computer with their own Chrome among a hundred: those that are on stand first, the PC of the agents before all, the others are folded, and a field finds one by any of its names": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    chrome(pc);
    const studio = { at: "-", name: "studio", detail: null, here: true, on: true }, laptop = { at: "laptop", name: "laptop", detail: "notebook, me@laptop.example.net", on: true }, attic = { at: "attic", name: "attic", detail: "old-pc, me@192.0.2.7" };
    const servers = Array.from({ length: 12 }, (_, n) => ({ at: `web-${n}`, name: `web-${n}`, detail: `deploy@web-${n}.example.net` }));
    const connects = window(page, "Connect my browser"), finds = connects.getByRole("searchbox", { name: "Find a computer" }), isOn = connects.getByText("On now", { exact: true });
    /** Those that stand there to be pressed, from above. */
    const stand = async (): Promise<string[]> => (await connects.getByRole("button", { name: /^Connect: / }).evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")!.slice("Connect: ".length))));
    const opens = async (computers: ScriptedPc["computers"]): Promise<void> => {
      pc.computers = computers;
      await button(page, "Connect").click();
      await see(button(connects, `Connect: ${computers[0]!.name}`));
    };
    await open(SETTINGS);
    await opens([studio, laptop, ...servers, attic]);
    await see(isOn);
    await see(connects.getByText("Agents run here", { exact: true }));
    deepEqual(await stand(), ["studio", "laptop"]);
    await connects.getByText("13 other computers", { exact: true }).click();
    await until(async () => (await stand()).length === 15);
    deepEqual((await stand()).slice(1, 3), ["laptop", "web-0"]);
    await connects.getByText("13 other computers", { exact: true }).click();
    // by another of its names, and what is folded opens for that
    for (const [words, found] of [["NOTEBOOK", ["laptop"]], ["pc old", ["attic"]], ["agents", ["studio"]], ["example web-1", ["web-1", "web-10", "web-11"]], ["nowhere", []]] as const) {
      await finds.fill(words);
      await until(async () => JSON.stringify(await stand()) === JSON.stringify(found));
      equal(await connects.getByText("Nothing found.").count(), found.length === 0 ? 1 : 0);
    }
    // the first Escape ends the search alone
    await page.keyboard.press("Escape");
    await until(async () => (await stand()).length === 2);
    equal(await finds.inputValue(), "");
    await finds.fill("web-7");
    await button(connects, "Connect: web-7").click();
    await until(() => pc.chromed.length === 1);
    deepEqual(pc.chromed, [{ do: "begin", at: "web-7" }]);
    await page.keyboard.press("Escape");
    await gone(connects);
    // of none it is known that it is on: some stand there for all that
    await opens(servers);
    deepEqual(await stand(), servers.slice(0, 10).map(({ name }) => name));
    equal(await isOn.count(), 0);
    // also with a mouse in a narrow window, which can be pulled down where nothing in it has to scroll
    await page.setViewportSize({ width: 390, height: 1600 });
    await connects.getByText("2 other computers", { exact: true }).click();
    await until(async () => (await stand()).length === 12);
    await page.setViewportSize(PC.size);
    await page.keyboard.press("Escape");
    await gone(connects);
    // a few are seen at once
    await opens([studio, attic]);
    await see(isOn);
    await see(connects.getByText("1 other computer", { exact: true }));
    deepEqual([await stand(), await finds.count()], [["studio", "attic"], 0]);
  } },

  "one that is not connected yet is left with its window, and stands in the settings for whoever closed only the page": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    chrome(pc, "extension");
    await open(SETTINGS);
    await see(page.getByText("Waiting for the extension"));
    await button(page, "Go on").click();
    await see(window(page, "Connect my browser").locator("[aria-current=step]").getByText("Add the extension", { exact: true }));
    await page.keyboard.press("Escape");
    await gone(window(page, "Connect my browser"));
    await until(() => pc.chromed.length === 1);
    deepEqual(pc.chromed, [{ do: "leave", chrome: "mac" }]);
    // these settings are open still
    await see(window(page, "Settings"));
    // so is one whose PC has not said yet that it is on its way
    pc.computers = [{ at: "macbook", name: "macbook", detail: null }];
    chrome(pc);
    const begins = pc.hold(/^\/v1\/chromes begin$/);
    await button(page, "Connect").click();
    await button(window(page, "Connect my browser"), "Connect: macbook").click();
    await until(() => pc.chromed.length === 2);
    await page.keyboard.press("Escape");
    await gone(window(page, "Connect my browser"));
    begins();
    await until(() => pc.chromed.length === 3);
    // and one whose PC has answered, though its list does not have it yet
    await button(page, "Connect").click();
    await button(window(page, "Connect my browser"), "Connect: macbook").click();
    await see(window(page, "Connect my browser").locator("[aria-current=step]").getByText("Connect to macbook", { exact: true }));
    await page.keyboard.press("Escape");
    await until(() => pc.chromed.length === 5);
    // but one that is connected by then stays, as where somebody has done so at another device
    await button(page, "Connect").click();
    const late = pc.hold(/^\/v1\/chromes begin$/);
    await button(window(page, "Connect my browser"), "Connect: macbook").click();
    await until(() => pc.chromed.length === 6);
    chrome(pc, "ready");
    await see(page.getByText("Chrome on macbook"));
    await page.keyboard.press("Escape");
    late();
    await button(page, "Disconnect").click();
    await button(page.getByRole("alertdialog", { name: "Disconnect the Chrome on macbook?" }), "Disconnect").click();
    await gone(page.getByRole("alertdialog"));
    const begin = { do: "begin", at: "macbook" }, leave = { do: "leave", chrome: "mac" };
    deepEqual(pc.chromed.slice(1), [begin, leave, begin, leave, begin, leave]);
  } },

  "their own Chrome in the settings: who may use it, to take that back, asleep, and its end": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    chrome(pc, "ready", { panes: ["pay", "export"], profile: "Work" });
    works(pc);
    await open(SETTINGS);
    await see(page.getByText("Chrome on macbook", { exact: true }));
    await see(page.getByText("Profile: Work", { exact: true }));
    // what came to nothing is said where it was pressed, and not of the next thing
    const failed = page.getByRole("alert").getByText(NOT_DONE);
    pc.loseNext = 1;
    await button(page, "Take back from 결제 중복 막기").click();
    await see(failed);
    const sure = page.getByRole("alertdialog", { name: "Disconnect the Chrome on macbook?" });
    await button(page, "Disconnect").click();
    await see(sure.getByText(/^The tab that an agent has open there closes\. To use it again/));
    await gone(failed);
    await page.keyboard.press("Escape");
    await button(page, "Take back from 결제 중복 막기").click();
    await until(() => pc.chromed.length === 2);
    pc.chromed.shift();
    equal(await failed.count(), 0);
    chrome(pc, "ready", { panes: ["export"] });
    await gone(button(page, "Take back from 결제 중복 막기"));
    // it sleeps: that is said, and to ask whether it is back is a press
    chrome(pc, "away", { panes: ["pay"], why: "silent" });
    await see(page.getByText(/^No answer\. It may be off or asleep/));
    await button(page, "Try again").click();
    await until(() => pc.chromed.length === 2);
    await button(page, "Disconnect").click();
    // nothing closes there while nobody reaches it
    await see(sure.getByText(/^To use it again/));
    await button(sure, "Disconnect").click();
    await gone(sure);
    deepEqual(pc.chromed, [{ do: "forbid", chrome: "mac", pane: "pay" }, { do: "again", chrome: "mac" }, { do: "leave", chrome: "mac" }]);
    chrome(pc);
    await see(button(page, "Connect"));
  } },

  "the settings say which browser an agent uses by itself and what one's own is for, where the PC has both": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    chrome(pc);
    await open(SETTINGS);
    const guide = page.locator("[data-group=which-browser]");
    await see(guide.getByText("Recommended for most work", { exact: true }));
    await see(guide.getByText("Default", { exact: true }));
    await see(guide.getByText(/when a task needs your sign-ins · asks first/i));
    // an older PC has no other to choose
    pc.put({ ...pc.entities.get("pc") as Pc, chromes: undefined });
    await gone(guide);
  } },

  "whether each chat has to ask for their own Chrome is said beside it: without that nobody has to be let in, nor can one alone be kept out": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    chrome(pc, "ready", { panes: ["pay"], paused: false, always: false });
    await open(SETTINGS);
    const own = page.locator("[data-group=own-chrome]"), asksFirst = own.getByRole("switch", { name: "Ask me before a chat uses it: Chrome on macbook", exact: true }), back = button(own, "Take back from 결제 중복 막기");
    await see(asksFirst);
    deepEqual([await asksFirst.getAttribute("aria-checked"), await back.count()], ["true", 1]);
    await asksFirst.click();
    await until(() => pc.chromed.length === 1);
    chrome(pc, "ready", { panes: ["pay"], paused: false, always: true });
    await until(async () => await asksFirst.getAttribute("aria-checked") === "false");
    equal(await back.count(), 0);
    chrome(pc, "ready", { paused: false, always: true });
    await see(own.getByText("Say “in my Chrome” in any chat. No chat asks you first."));
    await asksFirst.click();
    await until(() => pc.chromed.length === 2);
    deepEqual(pc.chromed, [{ do: "always", chrome: "mac" }, { do: "asks", chrome: "mac" }]);
    // an older PC asks each time, and has no such switch
    chrome(pc, "ready", { paused: false });
    await gone(asksFirst);
    await see(own.getByText("Say “in my Chrome” in any chat. It asks you first."));
  } },

  "agents are kept out of their own Chrome for a while by its switch: it stays connected, and is only ended by its button": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    chrome(pc, "ready", { panes: ["pay"], paused: false });
    await open(SETTINGS);
    const own = page.locator("[data-group=own-chrome]"), uses = own.getByRole("switch", { name: "Let agents use Chrome on macbook", exact: true }), isOn = async (): Promise<boolean> => await uses.getAttribute("aria-checked") === "true";
    await see(uses);
    equal(await isOn(), true);
    // what did not come through changes nothing
    pc.loseNext = 1;
    await uses.click();
    await see(own.getByRole("alert").getByText(NOT_DONE));
    equal(await isOn(), true);
    await uses.click();
    await until(() => pc.chromed.length === 2);
    chrome(pc, "ready", { panes: ["pay"], paused: true });
    await see(own.getByText("Paused", { exact: true }));
    await see(own.getByText(/^Agents cannot use it until you turn it on\./));
    await see(page.locator("[data-group=which-browser]").getByText("Paused", { exact: true }));
    // nobody was asked, and whom they had let in stands there still
    deepEqual([await isOn(), await page.getByRole("alertdialog").count(), await button(own, "Take back from 결제 중복 막기").count()], [false, 0, 1]);
    await uses.click();
    await until(() => pc.chromed.length === 3);
    deepEqual(pc.chromed.map(({ do: does }) => does), ["pause", "pause", "resume"]);
    chrome(pc, "ready", { panes: ["pay"], paused: false });
    await see(own.getByText("Connected", { exact: true }));
    // an older PC cannot do that, and has no switch
    chrome(pc, "ready", { panes: ["pay"] });
    await gone(uses);
    await see(button(own, "Disconnect"));
  } },

  "a search in the settings finds a browser of their own by what it waits for, and the way to connect one more": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    chrome(pc, "extension");
    await open(SETTINGS);
    const own = page.locator("[data-group=own-chrome]"), finds = page.getByRole("searchbox", { name: "Search settings" });
    await see(button(own, "Go on"));
    await finds.fill("waiting extension");
    await see(button(own, "Go on"));
    equal(await button(own, "Connect").count(), 0);
    await finds.fill("my browsers");
    await see(button(own, "Go on"));
    await button(own, "Connect").click();
    await see(window(page, "Connect my browser"));
  } },

  "who may only watch is told of their own Chrome, and changes nothing of it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.watch = true;
    chrome(pc, "ready", { panes: ["pay"] });
    await open(SETTINGS);
    await see(page.getByText("Chrome on macbook"));
    await see(window(page, "Settings").getByText("결제 중복 막기"));
    deepEqual([await button(page, "Take back from 결제 중복 막기").count(), await button(page, "Disconnect").count(), await page.getByRole("switch", { name: /^Let agents use / }).count()], [0, 0, 0]);
    chrome(pc);
    await see(page.getByText(/^Chrome or Aside, on this or another computer/));
    equal(await button(page, "Connect").count(), 0);
  } },

  "Ovis itself asks for an agent that is to work in their own Chrome: in its chat, which leads there from its terminal, and over any other pane": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    chrome(pc, "ready");
    await open("/pane/export");
    // what was there before somebody looked is no news
    await see(page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }));
    asks(pc);
    const news = page.getByRole("region", { name: "News from other panes" }), card = page.getByRole("region", { name: "Question" });
    await see(news.getByText("Open this in your own Chrome?"));
    await see(news.getByText(TERMS));
    await see(news.getByText(MAIL));
    await open("/pane/pay/terminal");
    await see(page.locator("section.terminal .pane-canvas"));
    equal(await card.count(), 0);
    // it is this very pane that waits, and what for stands in its chat
    await page.getByRole("link", { name: "1 needs you" }).click();
    await see(card.getByText("Open this in your own Chrome?"));
    await see(card.getByText(TERMS));
    const answered = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/panes/pay/answer"));
    await card.getByRole("button", { name: /Yes$/ }).click();
    const { question, options } = (await answered).postDataJSON() as { question: string; options: string[] };
    deepEqual([question, options], ["own", ["yes"]]);
    await gone(card);
    // one whose conversations nobody can tell apart asks again, and says so
    asks(pc, { id: "own-again", anew: true });
    await see(card.getByText(/^As you are signed in there, on macbook\. .* asked again in the agent’s next turn\./));
    // it is known by now which one asks, and a yes is for more: a press that has begun under the words before is none for these
    const yes = card.getByRole("button", { name: /Yes$/ }), given: string[] = [];
    page.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/panes/pay/answer")) given.push((request.postDataJSON() as { question: string }).question); });
    await until(() => yes.isEnabled());
    await yes.hover();
    await page.mouse.down();
    asks(pc, { id: "own-again" });
    await see(card.getByText(TERMS));
    await page.mouse.up();
    await until(() => yes.isEnabled());
    deepEqual(given, []);
    await yes.click();
    await gone(card);
    deepEqual(given, ["own-again"]);
    // or that none asks for it any more. This one wants to see which tabs are open, and has no address
    asks(pc, { id: "own-always", about: null });
    await see(card.getByText("See which tabs are open in your own Chrome?"));
    const always = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/panes/pay/answer"));
    await card.getByRole("button", { name: /Yes, always$/ }).click();
    deepEqual(((await always).postDataJSON() as { options: string[] }).options, ["always"]);
    await gone(card);
  } },

  "a page that an agent begins to use while somebody is at its chat comes beside it by itself, once, and what they had open there stays": { ...PC, async walk({ page, pc, open }) {
    const browser = page.getByText("Claude Code is using it"), line = page.locator(".opened"), card = page.getByRole("region", { name: "Question" }), message = box(page);
    const boxes = (): Promise<number> => page.locator("[data-box]:not([hidden])").count(), closes = (): Promise<void> => page.locator("[data-box]", { has: browser }).getByRole("button", { name: "Close", exact: true }).click();
    const again = (more: object): void => pc.change("pay", { page: { url: MAIL, at: Date.now(), driven: "pay", chrome: "macbook", ...more } });
    pc.gone("question:q1");
    asks(pc);
    await open("/pane/pay/changes");
    await until(async () => await boxes() === 1);
    await page.getByRole("link", { name: "Chat", exact: true }).first().click();
    await card.getByRole("button", { name: /Yes$/ }).click();
    await gone(card);
    equal(await browser.count(), 0);
    await message.click();
    const at = Date.now();
    works(pc);
    again({ at });
    await see(browser);
    equal(await boxes(), 2);
    equal(await line.count(), 0);
    equal(new URL(page.url()).pathname, "/pane/pay");
    // whoever writes goes on
    await page.keyboard.type("and then");
    await until(async () => /and then/.test(await message.evaluate((field) => (field as unknown as { value?: string }).value ?? field.textContent ?? "")));
    // whoever puts it away is not shown the same one again, wherever the agent goes there, and the chat leads to it
    await closes();
    await gone(browser);
    again({ at, url: `${MAIL}/2` });
    await see(line.getByRole("link", { name: "Show it" }));
    await Bun.sleep(300);
    equal(await browser.count(), 0);
    // nor as this page is loaded anew, or as they come from another pane
    await page.reload();
    await see(line);
    await page.locator(".agents").getByRole("link", { name: "내보내기 버튼" }).click();
    await gone(line);
    await page.goBack();
    await see(line);
    await Bun.sleep(300);
    equal(await browser.count(), 0);
    // the next one is another
    pc.change("pay", { page: undefined });
    await gone(line);
    again({});
    await see(browser);
    equal(await boxes(), 2);
  } },

  "a page that an agent begins to use waits for whoever has the settings open, comes into no narrow window, and stands beside a pane that nobody is at once they come to it": { ...PC, async walk({ page, pc, open }) {
    const browser = page.getByText("Claude Code is using it"), line = page.locator(".opened"), agents = page.locator(".agents"), over = (): void => pc.change("pay", { page: undefined });
    pc.gone("question:q1");
    chrome(pc, "ready");
    // what was there before somebody looked is no news
    works(pc);
    await open("/pane/pay");
    await see(line.getByRole("link", { name: "Show it" }));
    await Bun.sleep(300);
    equal(await browser.count(), 0);
    over();
    await gone(line);
    await page.setViewportSize({ width: 700, height: 900 });
    // the page is drawn narrow a moment later, and until then it has room for that
    await gone(agents);
    works(pc);
    await see(line.getByRole("link", { name: "Show it" }));
    equal(new URL(page.url()).pathname, "/pane/pay");
    await page.setViewportSize(PC.size);
    await see(agents);
    await Bun.sleep(300);
    equal(await browser.count(), 0);
    over();
    await gone(line);
    await agents.getByRole("link", { name: "내보내기 버튼" }).click();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/export"));
    works(pc);
    await Bun.sleep(300);
    equal(await page.locator("[data-box]").count(), 0);
    await agents.getByRole("link", { name: "결제 중복 막기" }).click();
    await see(browser);
    equal(await line.count(), 0);
    await page.locator("[data-box]", { has: browser }).getByRole("button", { name: "Close", exact: true }).click();
    await see(line);
    over();
    await gone(line);
    await page.keyboard.press("Control+Shift+Comma");
    await see(window(page, "Settings"));
    works(pc);
    await Bun.sleep(300);
    equal(await page.locator("[data-box]").count(), 0);
    await page.keyboard.press("Escape");
    await gone(window(page, "Settings"));
    await see(browser);
  } },

  "a page that an agent begins to use opens nothing in a window that is out of sight, which writes nothing either: one in sight has it beside its pane, and what was open there": { ...PC, async walk({ page, pc, open }) {
    const browser = page.getByText("Claude Code is using it"), line = page.locator(".opened"), kept = (of: Page): Promise<string | null> => of.evaluate<string | null>(`localStorage.getItem("ovis:next-boxes")`);
    pc.gone("question:q1");
    chrome(pc, "ready");
    await page.addInitScript(`Object.defineProperty(document, "hidden", { get: () => globalThis.outOfSight === true });
      const { setItem } = Storage.prototype;
      globalThis.wrote = 0;
      Storage.prototype.setItem = function (key, value) { if (key === "ovis:next-boxes") globalThis.wrote += 1; setItem.call(this, key, value); };`);
    await open("/pane/pay");
    await see(box(page));
    await page.evaluate("globalThis.outOfSight = true; document.dispatchEvent(new Event('visibilitychange'))");
    const other = await page.context().newPage();
    await other.goto(`${new URL(page.url()).origin}/pane/export/changes`);
    await see(other.locator("[data-box]"));
    const wrote = (): Promise<number> => page.evaluate<number>("globalThis.wrote"), places = async (): Promise<string[]> => (JSON.parse(await kept(other) ?? "[]") as [string, { pane: string; at: string }[]][]).flatMap(([, all]) => all.map(({ pane, at }) => `${pane} ${at}`));
    deepEqual(await places(), ["export changes"]);
    works(pc);
    await see(line);
    await until(async () => String(await places()) === "export changes,pay web/-");
    equal(await other.locator("[data-box]:not([hidden])").count(), 1);
    await Bun.sleep(300);
    deepEqual([await browser.count(), await wrote()], [0, 0]);
    // it was told there: nor does it come as somebody goes back to that tab
    await page.evaluate("globalThis.outOfSight = false; document.dispatchEvent(new Event('visibilitychange'))");
    await Bun.sleep(300);
    deepEqual([await browser.count(), await line.count(), await wrote()], [0, 1, 0]);
    pc.change("pay", { page: { url: MAIL, at: Date.now(), driven: "pay", chrome: "macbook" } });
    await see(browser);
  } },

  "a page that an agent begins to use before what draws it is here comes beside its pane once that is": { ...PC, async walk({ page, pc, open }) {
    const comes = await held(page, /\/assets\/boxes-[^/]+\.js$/);
    pc.gone("question:q1");
    chrome(pc, "ready");
    await open("/pane/pay");
    await see(box(page));
    works(pc);
    await see(page.locator(".opened"));
    equal(await page.locator("[data-box]").count(), 0);
    // and so does that of another tab, once somebody is there
    const browser = pc.browser("export"), docs = page.getByRole("region", { name: "Docs" });
    browser.put({ url: "https://docs.example.com/", title: "Docs", driven: true });
    pc.change("export", { page: { url: "https://docs.example.com/", at: Date.now(), driven: "export" } });
    pc.change("pay", { title: "결제 다시" });
    await see(page.getByRole("heading", { name: "결제 다시" }));
    await comes();
    await see(page.getByText("Claude Code is using it"));
    equal(await docs.count(), 0);
    await page.locator('[data-tab="export-tab"] a').first().click();
    await see(docs);
    // closed it stays away
    await page.locator("[data-box]", { has: docs }).getByRole("button", { name: "Close", exact: true }).click();
    await gone(docs);
    await page.locator('[data-tab="pay-tab"] a').first().click();
    await see(page.getByText("Claude Code is using it"));
    await page.locator('[data-tab="export-tab"] a').first().click();
    await see(page.locator('[data-pane="export"]'));
    await Bun.sleep(300);
    equal(await docs.count(), 0);
  } },

  ...Object.fromEntries((["out of sight", "with another run of the PC"] as const).map((how) => [`a page that came ${how} before what draws it is here opens nothing once that is`, { ...PC, async walk({ page, pc, open }) {
    const comes = await held(page, /\/assets\/boxes-[^/]+\.js$/), sight = (out: boolean): Promise<unknown> => page.evaluate(`globalThis.outOfSight = ${out}; document.dispatchEvent(new Event("visibilitychange"))`);
    pc.gone("question:q1");
    chrome(pc, "ready");
    pc.put({ ...pc.entities.get("pc") as Pc, run: "one" });
    await page.addInitScript(`Object.defineProperty(document, "hidden", { get: () => globalThis.outOfSight === true })`);
    await open("/pane/pay");
    await see(box(page));
    if (how === "out of sight") {
      await sight(true);
      works(pc);
    } else pc.put({ ...pc.entities.get("pc") as Pc, run: "two" }, { ...pc.entities.get("pane:pay") as Pane, page: { url: MAIL, at: Date.now(), driven: "pay" } });
    await see(page.locator(".opened"));
    await sight(false);
    await comes();
    await Bun.sleep(400);
    equal(await page.locator("[data-box]").count(), 0);
    // the next one does
    pc.change("pay", { page: { url: MAIL, at: Date.now(), driven: "pay" } });
    await see(page.locator("[data-box]"));
  } } satisfies Ways[string]])),

  "a page that an agent begins to use comes beside its pane in one window, and in another one in sight what was open is there still, also as that is loaded anew, and the page beside its own pane": { ...PC, async walk({ page, pc, open }) {
    const browser = (of: Page): Locator => of.getByText("Claude Code is using it"), boxes = (of: Page): Locator => of.locator("[data-box]:not([hidden])");
    pc.gone("question:q1");
    chrome(pc, "ready");
    await open("/pane/pay");
    await see(box(page));
    const other = await page.context().newPage();
    await other.goto(`${new URL(page.url()).origin}/pane/export/changes`);
    await see(boxes(other));
    works(pc);
    await see(browser(page));
    deepEqual([await boxes(page).count(), await boxes(other).count()], [1, 1]);
    await other.reload();
    await see(boxes(other));
    equal(await browser(other).count(), 0);
    await other.locator(".agents").getByRole("link", { name: "결제 중복 막기" }).click();
    await see(browser(other));
    equal(await boxes(other).count(), 2);
  } },

  "a web page beside a chat: in which browser it is, another one opens it anew, and while an agent has it none does": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    chrome(pc, "ready", { panes: ["pay"] });
    const browser = works(pc), which = button(page, "Which browser"), item = (name: RegExp): Locator => page.getByRole("menuitemradio", { name }).or(page.getByRole("menuitem", { name }));
    await open(PLACE);
    await see(which.getByText("My Chrome"));
    await see(page.getByText("Claude Code is using it"));
    await which.click();
    equal(await item(/^Ovis browser/).isDisabled(), true);
    await page.keyboard.press("Escape");
    // what the page saves is on that computer, in a folder that nobody here knows
    browser.put({ note: { id: "1", kind: "saved", name: "report.pdf" } });
    await see(page.getByText("report.pdf is saved on macbook", { exact: true }));
    browser.put({ note: { id: "2", kind: "unsaved", name: "report.pdf" } });
    await see(page.getByText("report.pdf could not be saved on macbook", { exact: true }));
    // its computer sleeps: the page waits, and says so
    browser.put({ chrome: { name: "macbook", away: true } });
    await see(page.getByText("macbook does not answer. It may be asleep. The page goes on once it is back."));
    // it is theirs by now, and no agent waits for it
    browser.put({ chrome: { name: "macbook" }, driven: false, taken: true });
    await which.click();
    await item(/^Ovis browser/).click();
    await until(() => browser.did.some(({ type }) => type === "open"));
    deepEqual(browser.did.filter(({ type }) => type === "open"), [{ type: "open", url: MAIL, chrome: null }]);
    browser.put({ chrome: undefined });
    await see(which.getByText("Ovis browser"));
    await which.click();
    await item(/^My Chrome/).click();
    await until(() => browser.did.filter(({ type }) => type === "open").length === 2);
    deepEqual(browser.did.filter(({ type }) => type === "open").at(-1), { type: "open", url: MAIL, chrome: "mac" });
    // with no page there yet the choice is for the address that comes next
    browser.put(null);
    await open(PLACE);
    await see(which.getByText("Ovis browser"));
    await which.click();
    await item(/^My Chrome/).click();
    await see(which.getByText("My Chrome"));
    await page.getByRole("textbox", { name: "Address", exact: true }).fill("mail.example.com");
    await page.keyboard.press("Enter");
    await until(() => browser.did.filter(({ type }) => type === "open").length === 3);
    deepEqual(browser.did.at(-1), { type: "open", url: "https://mail.example.com/", chrome: "mac" });
    // where one is connected lies over this page, and Back leads to it again
    await which.click();
    await item(/^Settings of my browsers/).click();
    const settings = window(page, "Settings");
    await see(settings.getByText("Chrome on macbook", { exact: true }));
    await page.goBack();
    await gone(settings);
    await see(which);
    // where another PC's is connected is said in the settings there, and not in these
    const mini = pcs.get("mini")!;
    chrome(mini, "ready");
    mini.browser("flag").put({ url: MAIL, title: "Inbox", taken: true });
    await open("/pc/mini/pane/flag/web/-");
    await see(which.getByText("Ovis browser"));
    await which.click();
    await see(item(/^My Chrome/));
    equal(await item(/^Settings of my browsers/).count(), 0);
  } },

  "a page in their own Chrome that is over says why, and its chat whose Chrome the agent uses": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    chrome(pc, "ready", { panes: ["pay"] });
    const browser = works(pc);
    await open("/pane/pay");
    await see(page.locator(".opened").getByText("Using your Chrome on macbook"));
    await open(PLACE);
    await see(page.getByText("Claude Code is using it"));
    for (const [why, says] of [["there", /^This page ended in the Chrome on macbook: .* are yours to close\.$/], ["closed", "The Chrome on macbook was closed, and this page with it."], ["near", /^In your own Chrome Ovis does not open itself/], ["warned", /^The Chrome on macbook warns of this site/], ["away", /^macbook did not answer for a long time/]] as const) {
      browser.ends({ chrome: "macbook", why });
      await see(page.getByText(says));
    }
    // the next one there is none that is over
    browser.put({ url: MAIL, title: "Inbox", driven: true });
    await gone(page.getByText(/^macbook did not answer/));
    ok(await page.getByText("Claude Code is using it").isVisible());
  } },
};
