import { unfolded } from "./unfolded.ts";
import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Pc, Shape, Workspace } from "../../../packages/wire/v1.ts";
import type { Way } from "./run.ts";
import { chosen, fingers, keyboard, middle, wordAt } from "./ways.terminal.ts";
import { held, rest } from "./ways.menus.ts";
import { gone, openList, see, tap, until, type Ways } from "./ways.ts";

type At = [x: number, y: number];
const list = (page: Page): Locator => page.getByRole("dialog", { name: "Workspaces" });
/**
 * So far the list stands in sight, in parts of its width; null where it is not there, and -1 while it is on its way by
 * itself: as that ends, WebKit may say between two frames that it stands somewhere else, though every frame shows it right.
 */
const out = (page: Page): Promise<number | null> => page.locator("[role=dialog]:has(.list)").evaluateAll(([list]) => { const { right, width } = list?.getBoundingClientRect() ?? { right: 0, width: 0 }; return !width ? null : list!.getAnimations().length > 0 ? -1 : right / width; });
/** The names of what a menu from below offers, a line for each part of it. */
const parts = (sheet: Locator): Promise<string[]> => sheet.locator(".overflow-y-auto > div").evaluateAll((all) => all.map((part) => [...part.querySelectorAll("a > span:first-of-type, button > span:first-of-type")].map((name) => name.textContent).join()));
const path = (page: Page): string => new URL(page.url()).pathname;
/** So many pixels of it are in sight. */
const shown = (page: Page): Promise<number> => page.locator("[role=dialog]:has(.list)").evaluateAll(([list]) => Math.round(Math.max(0, list?.getBoundingClientRect().right ?? 0)));
/** It is not there, also not on its way back to its side, where it would take the next touch. */
const away = async (page: Page): Promise<boolean> => await out(page) === null;
/** The list a finger draws out is there. */
const ready = (page: Page): Promise<void> => page.locator("[role=dialog]:has(.list)").waitFor({ state: "attached" });
/** A finger goes from one place to another in so many steps, and stays there for some of them before it is lifted. */
const stroke = (page: Page, [x, y]: At, across: number, down = 0, stays = 0): Promise<void> =>
  fingers(page, [...Array.from({ length: 11 }, (_, step) => ({ 1: [x + across * step / 10, y + down * step / 10] as At })), ...Array.from({ length: stays }, () => ({ 1: [x + across, y + down] as At }))]);
/** One finger comes down, goes to these places, and is lifted or taken away, or stays for the next words of it. What it came down on hears of it to the end, and as in Chrome on a phone nobody can stop a move after one of 8 pixels or more that was not stopped. */
const finger = (page: Page, ...words: readonly ["down" | "to" | "up" | "taken", x?: number][]): Promise<void> => page.locator("body").evaluate((body, words) => {
  const kept = body as typeof body & { finger?: { target: Element; from: number; x: number; scrolls: boolean } }, types = { down: "touchstart", to: "touchmove", up: "touchend", taken: "touchcancel" };
  for (const [word, to] of words) {
    if (word === "down") kept.finger = { target: body.ownerDocument.elementFromPoint(to!, 300)!, from: to!, x: to!, scrolls: false };
    const { target, from, scrolls } = kept.finger!, x = kept.finger!.x = to ?? kept.finger!.x, touch = { identifier: 1, target, clientX: x, clientY: 300, pageX: x, pageY: 300 }, touches = word === "up" || word === "taken" ? [] : [touch];
    const goesOn = target.dispatchEvent(Object.assign(new Event(types[word], { bubbles: true, cancelable: !scrolls }), { touches, targetTouches: touches, changedTouches: [touch] }));
    if (word === "to" && goesOn && Math.abs(x - from) >= 8) kept.finger!.scrolls = true;
  }
}, words);
/** A list on its way stays halfway, for a finger to come down on it there, until what this gives back is called. */
const halts = async (page: Page): Promise<() => Promise<void>> => {
  const style = await page.addStyleTag({ content: "[role=dialog] { transition-duration: 60s !important; transition-timing-function: steps(1, jump-both) !important; }" });
  return () => style.evaluate((style) => { (style as Element).remove(); });
};
/** So wide it is beside a pane. */
const wideOf = (page: Page): number => Math.min(300, .8 * page.viewportSize()!.width);
/** A page that was busy hears of where the finger went, and that it is lifted, in one go: so long after it came down. */
const atOnce = (page: Page, [x, y]: At, ms: number, ...to: number[]): Promise<void> => page.locator("main").evaluate(async (main, { x, y, ms, to }) => {
  const target = main.ownerDocument.elementFromPoint(x, y)!, tell = (type: string, clientX: number): void => {
    const touch = { identifier: 1, target, clientX, clientY: y, pageX: clientX, pageY: y }, touches = type === "touchend" ? [] : [touch];
    target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches, targetTouches: touches, changedTouches: [touch] }));
  };
  tell("touchstart", x);
  if (ms) await new Promise((done) => setTimeout(done, ms));
  for (const x of to) tell("touchmove", x);
  tell("touchend", to.at(-1)!);
}, { x, y, ms, to });
/** How tall a sheet is that has come to rest at the lower edge. */
const settled = async (sheet: Locator): Promise<number> => {
  let was = "";
  for (;;) { const now = await sheet.boundingBox(); if (now && JSON.stringify(now) === was) return now.height; was = JSON.stringify(now); await Bun.sleep(60); }
};
/** Nothing comes of a stroke: the list is not there a moment later. */
const nothing = async (page: Page, at: string): Promise<void> => {
  await Bun.sleep(300);
  deepEqual([path(page), await list(page).isVisible()], [at, false]);
};

/** The app of an iPhone's home screen, which is told that it is so large, by its page and by what is seen of it. */
async function phoneApp({ page, pc, open }: Way): Promise<{ field: Locator; tells: (width: number, all: number, seen?: number) => Promise<void>; high: () => Promise<number>; leaves: () => Promise<void> }> {
  pc.gone("question:q1");
  await page.addInitScript(() => {
    const { userAgent } = navigator;
    Object.defineProperty(navigator, "standalone", { get: () => true });
    Object.defineProperty(navigator, "userAgent", { get: () => `${userAgent} iPhone` });
    Object.defineProperty(screen, "width", { get: () => 402 });
    Object.defineProperty(screen, "height", { get: () => 874 });
  });
  // another width would be a turn
  await page.setViewportSize({ width: 402, height: 812 });
  await open();
  const field = page.locator(".composer textarea"), root = page.locator("#root");
  await see(field);
  return {
    field,
    tells: (width, all, seen = all) => page.evaluate(([width, page, seen]) => {
      Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => width });
      Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => page });
      Object.defineProperty(visualViewport, "height", { configurable: true, get: () => seen });
      visualViewport!.dispatchEvent(new Event("resize"));
    }, [width, all, seen]),
    high: () => root.evaluate((root) => root.clientHeight),
    leaves: () => field.evaluate((field) => { (field as unknown as { blur(): void }).blur(); }),
  };
}
/** `stands`: so long its keyboard was open before it is turned there and back; null: it is turned as that opens, and closed right after. */
const turnedWithKeyboard = (stands: number | null) => async (way: Way): Promise<void> => {
  const { field, tells, high, leaves } = await phoneApp(way), { page } = way;
  /** Each time it is opened again it tells of one of these. */
  const opensAgain = async (): Promise<void> => {
    for (const [all, seen] of [[744, 744], [874, -62]] as const) {
      await leaves();
      await tells(402, 812);
      equal(await high(), 812);
      await field.focus();
      await tells(402, all, seen);
      equal(await high(), 416);
      ok(await field.evaluate((field) => field.getBoundingClientRect().bottom <= 416));
    }
  };
  await tells(402, 812);
  await field.focus();
  // keys of one's own: only the bar over those of the phone is there
  await tells(402, 744);
  equal(await high(), 744);
  if (stands !== null) {
    await tells(402, 416);
    await Bun.sleep(stands);
  }
  // turned there and back
  await tells(874, 6);
  await tells(874, 334);
  await tells(402, 520);
  await tells(402, 874, -62);
  if (stands !== null) equal(await high(), 416);
  await tells(402, 416);
  await opensAgain();
  // an update loads the page anew, and iOS goes on as before
  await page.reload();
  await see(field);
  await opensAgain();
  await leaves();
  await tells(402, 812);
  equal(await high(), 812);
};

export const THUMB_WAYS: Ways = {
  "the settings of a phone are a sheet over the list, whose Back leads to its pages first and then out": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    await open("/pane/pay");
    await tap(page.locator("a.back"));
    const settings = page.getByRole("dialog", { name: "Settings" });
    const opens = async (): Promise<void> => { await tap(list(page).getByRole("link", { name: "Settings", exact: true })); await see(settings.getByRole("heading", { name: "Settings", level: 1 })); };
    await see(list(page));
    await page.locator(".list").evaluate((el) => { Object.assign(el, { kept: true }); });
    const isUp = (): Promise<void> => until(async () => { const { x, y, width, height } = (await settings.boundingBox())!; return x === 0 && width === 390 && Math.abs(height - 776) <= 1 && Math.abs(y + height - 844) <= 1; });
    await opens();
    await isUp();
    const into = async (): Promise<void> => { await settings.getByRole("link", { name: "Appearance" }).tap(); await see(settings.getByRole("heading", { name: "Appearance", level: 1 })); };
    await into();
    await page.goBack();
    await see(settings.getByRole("heading", { name: "Settings", level: 1 }));
    await page.goBack();
    await gone(settings);
    equal(path(page), "/");
    await see(list(page));
    // out of a page of them at once, and no Back leads into them again
    await opens();
    await into();
    await settings.getByRole("button", { name: "Close settings" }).tap();
    await gone(settings);
    equal(path(page), "/");
    equal(await page.locator(".list").evaluate((el) => (el as unknown as { kept?: boolean }).kept), true, "the list was made anew");
    // pulled down it goes too, once a finger finds it where it rests
    await opens();
    await isUp();
    await fingers(page, Array.from({ length: 12 }, (_, i) => ({ 1: [195, 90 + i * 40] as At })));
    await gone(settings);
    equal(path(page), "/");
    await page.goBack();
    await until(() => path(page) === "/pane/pay");
  } },

  "a finger that goes to the right draws the list out under it, and what has a use for the stroke itself keeps it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const code = "const all = await db.keys.find(client, key, { until: Date.now(), and: [\"what makes this line longer than a phone is wide\"] });";
    pc.another("pay", [{ id: "e1", at: Date.now(), type: "text", text: `Here:\n\n\`\`\`ts\n${code}\n\`\`\`` }]);
    await open("/pane/pay/chat");
    await ready(page);
    const at: At = [120, 300], pane = "/pane/pay/chat";
    await see(page.getByRole("log"));
    // from the side it is under the finger, and goes back from there when that did not take it far
    const drawn = stroke(page, [12, 300], 120, 0, 20);
    await until(async () => await shown(page) === 120);
    equal(path(page), pane);
    await drawn;
    await until(() => away(page));
    equal(path(page), pane);
    // from the middle a short one is enough, but not one that turns back
    await fingers(page, [...[0, 30, 60, 90, 120, 100, 80, 60, 40, 20], ...Array<number>(10).fill(20)].map((across) => ({ 1: [at[0] + across, at[1]] as At })));
    await nothing(page, pane);
    await stroke(page, at, 70, 0, 10);
    await see(list(page));
    await until(async () => path(page) === "/" && await out(page) === 1);
    // it is the list one comes to by its button: back leads to the pane
    await page.goBack();
    await until(async () => path(page) === pane && await away(page));
    // a quick one throws it out, also where a busy page hears of it at once
    await atOnce(page, at, 0, at[0] + 90);
    await until(async () => path(page) === "/" && await out(page) === 1);
    await page.touchscreen.tap(370, 500);
    await until(async () => path(page) === pane && await away(page));
    // one that is not flat scrolls, one to the left does nothing, and in a field it is for the words
    for (const [from, across, down] of [[at, 100, 70], [at, 20, 200], [[300, 300], -200, 0], [await middle(page.locator(".composer textarea")), 200, 0]] as const) {
      await stroke(page, from as At, across, down, 5);
      await nothing(page, pane);
    }
    // what was scrolled sideways goes back first
    const block = page.locator("pre", { hasText: "const all" });
    await block.evaluate((block) => { block.scrollLeft = 80; });
    await stroke(page, await middle(block), 180, 0, 10);
    await nothing(page, pane);
    await block.evaluate((block) => { block.scrollLeft = 0; });
    await stroke(page, await middle(block), 180, 0, 10);
    await until(() => path(page) === "/");
  } },

  "the list has one width beside a pane, and a finger holds it at any moment, turns it back and puts it away": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const whole = page.viewportSize()!.width, wide = wideOf(page), rests = (): Promise<unknown> => page.evaluate("new Promise((done) => setTimeout(done, 150))");
    // with nothing open below it, it had all the width
    await open("/");
    equal(await list(page).evaluate((list) => list.getBoundingClientRect().width), whole);
    await tap(page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }));
    await until(async () => path(page).startsWith("/pane/pay") && await away(page));
    await ready(page);
    const here = path(page);
    // a slow one, of which Chrome on a phone tells first after 8 pixels
    await finger(page, ["down", 12], ["to", 20.5], ["to", 30], ["to", 132]);
    await until(async () => await shown(page) === 120);
    equal(await page.locator("[role=dialog]:has(.list)").evaluate((list) => list.getBoundingClientRect().width), wide);
    await finger(page, ["to", 12 + wide], ["up"]);
    await until(async () => path(page) === "/" && await out(page) === 1);
    // to the left it goes with the finger too
    await finger(page, ["down", 200], ["to", 180], ["to", 60]);
    equal(await shown(page), wide - 140);
    // and is there again when Android, or a second finger, takes that away
    await finger(page, ["taken"]);
    await until(async () => await out(page) === 1);
    equal(path(page), "/");
    await finger(page, ["down", 200], ["to", 180], ["to", 20]);
    await rests();
    await finger(page, ["up"]);
    await until(async () => path(page) === here && await away(page));
    const halfway = (): Promise<void> => until(async () => await shown(page) === wide / 2);
    let goesOn = await halts(page);
    await tap(page.locator(".back"));
    await halfway();
    await finger(page, ["down", 5], ["to", 35]);
    equal(await shown(page), wide / 2 + 30);
    await finger(page, ["to", 6]);
    equal(await shown(page), wide / 2 + 1);
    await goesOn();
    await finger(page, ["to", -wide / 2], ["up"]);
    await until(async () => path(page) === here && await away(page));
    // on its way back to its side it is caught, and comes again
    await tap(page.locator(".back"));
    await until(async () => await out(page) === 1);
    goesOn = await halts(page);
    await page.touchscreen.tap(whole - 20, 500);
    await halfway();
    await finger(page, ["down", 2], ["to", 330]);
    equal(await shown(page), wide);
    await goesOn();
    await finger(page, ["up"]);
    await until(async () => path(page) === "/" && await out(page) === 1);
  } },

  "what is pressed while the list comes in is done, a finger that rests on it there or comes back at once has it, and with nothing below it it stays": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const whole = page.viewportSize()!.width, wide = wideOf(page), row = page.locator(".agents").getByRole("link", { name: "내보내기 버튼" });
    /** It comes in and stands halfway; whatever begins after that takes its usual time. */
    const halfway = async (press = () => tap(page.locator(".back"))): Promise<void> => { const goesOn = await halts(page); await press(); await until(async () => await shown(page) === wide / 2); await goesOn(); };
    /** The pane is there, and the list does not come again. */
    const there = async (): Promise<void> => { await until(async () => path(page).startsWith("/pane/export") && await away(page)); await Bun.sleep(300); deepEqual([path(page).startsWith("/pane/export"), await away(page)], [true, true]); };
    await open("/pane/pay/chat");
    await ready(page);
    await halfway();
    const { y, height } = (await row.boundingBox())!;
    await page.touchscreen.tap(60, y + height / 2);
    await there();
    await halfway();
    await page.touchscreen.tap(whole - 20, 500);
    await there();
    await halfway();
    await finger(page, ["down", 60]);
    await Bun.sleep(500);
    await finger(page, ["to", 90]);
    equal(await shown(page), wide / 2 + 30);
    await finger(page, ["to", 60 - wide], ["up"]);
    await there();
    // the head stands over it, also while it goes
    await tap(page.locator(".back"));
    await until(async () => await out(page) === 1);
    await halfway(() => page.touchscreen.tap(whole - 20, 500));
    await tap(page.locator(".back"));
    // before the page has done what the first one did
    await until(async () => await out(page) === 1);
    await finger(page, ["down", 200], ["to", 180], ["to", 60], ["up"], ["down", 60], ["to", 90]);
    await Bun.sleep(300);
    equal(await shown(page), wide - 110);
    await finger(page, ["to", 240], ["up"]);
    await until(async () => path(page) === "/" && await out(page) === 1);
    await page.touchscreen.tap(whole - 20, 500);
    await there();
    for (const pane of ["pay", "retry", "export"]) pc.ends(pane);
    await until(async () => path(page) === "/" && await out(page) === 1);
    equal(await shown(page), whole);
    await ready(page);
    await finger(page, ["down", 300], ["to", 280], ["to", 20]);
    equal(await shown(page), whole);
    await finger(page, ["up"]);
    await Bun.sleep(300);
    equal(await shown(page), whole);
  } },

  "a list that a finger let go of before it was ever there comes with its button, whole": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay/chat");
    await ready(page);
    await see(page.getByRole("log"));
    await atOnce(page, [120, 300], 200, 150, 146);
    await nothing(page, "/pane/pay/chat");
    await tap(page.locator(".back"));
    await until(async () => path(page) === "/" && await out(page) === 1);
  } },

  "a finger that goes to the right over a terminal draws the list out, and types and marks nothing there": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const program = pc.terminal("pay");
    // its lines are not broken here, where the browser marks by itself
    program.grid = { columns: 40, rows: 20 };
    program.print("$ bun test\r\n14 pass\r\n");
    await open("/pane/pay/terminal");
    await ready(page);
    const terminal = page.locator(".pane-canvas").first();
    await see(terminal);
    const at = await middle(terminal);
    await stroke(page, [100, at[1]], 230, 0, 40);
    await until(async () => path(page) === "/" && await out(page) === 1);
    equal(await page.locator("[data-mark]").count(), 0);
    equal(pc.terminal("pay").typed, "");
    await page.goBack();
    await until(() => away(page));
    // one that rested first marks
    const word = await wordAt(page, "pass");
    await fingers(page, [...Array.from({ length: 40 }, () => ({ 1: word })), ...Array.from({ length: 8 }, (_, n) => ({ 1: [word[0] + n * 20, word[1]] as At }))]);
    await nothing(page, "/pane/pay/terminal");
    await see(page.locator("[data-mark=end]"));
  } },

  "a finger from the side of the screen is left to a browser that goes back with it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript("window.ongesturestart = null");
    await open("/pane/pay/chat");
    await ready(page);
    await stroke(page, [8, 300], 230, 0, 5);
    await nothing(page, "/pane/pay/chat");
    await stroke(page, [40, 300], 230, 0, 5);
    await until(() => path(page) === "/");
  } },

  "a phone's back closes what lies over the screen, the last one first, and then leaves the screen": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const more = page.locator("main > header").getByRole("button", { name: "More", exact: true }), sheet = page.getByRole("dialog", { name: "More" }), asks = page.getByRole("alertdialog");
    await open("/");
    await tap(page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }));
    await until(() => path(page).startsWith("/pane/pay"));
    const here = path(page), stays = async (what: Locator): Promise<void> => { await gone(what); await Bun.sleep(100); equal(path(page), here); };
    await tap(more);
    await see(sheet);
    await page.goBack();
    await stays(sheet);
    // closed by its own way it leaves nothing behind, and neither does one that asks after it
    await tap(more);
    await tap(sheet.getByRole("button", { name: "Cancel" }));
    await stays(sheet);
    await tap(page.getByRole("button", { name: "Actions for 결제 중복 막기", exact: true }));
    await tap(page.getByRole("dialog").getByRole("button", { name: "Close tab", exact: true }));
    await see(asks);
    await page.goBack();
    await stays(asks);
    // what is chosen there leads on from the pane
    await tap(more);
    await tap(sheet.getByRole("button", { name: "Changed files" }));
    await until(() => path(page).endsWith("/changes"));
    await page.goBack();
    await until(() => path(page) === here);
    await Bun.sleep(100);
    ok(!await sheet.isVisible());
    await page.goBack();
    await until(() => path(page) === "/");
  } },

  "the back of a phone closes a menu over the list and what lies over a chat also in a browser that keeps no list of its places": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // Chrome before 102, Safari before 26.2
    await page.addInitScript("delete window.navigation; delete Window.prototype.navigation; if (window.navigation !== undefined) Object.defineProperty(window, 'navigation', { value: undefined, configurable: true });");
    await open("/");
    equal(await page.evaluate("window.navigation === undefined"), true);
    const row = page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }), over = page.getByRole("dialog", { name: "checkout-api" }), more = page.locator("main > header").getByRole("button", { name: "More", exact: true }), sheet = page.getByRole("dialog", { name: "More" });
    const stays = async (what: Locator, here: string): Promise<void> => { await gone(what); await Bun.sleep(300); deepEqual([path(page), await what.count()], [here, 0]); };
    await tap(list(page).getByRole("button", { name: "Actions for checkout-api" }).first());
    await see(over.getByRole("button", { name: "Rename workspace" }));
    await page.goBack();
    await stays(over, "/");
    // the list is as it was, and leads on
    await tap(row);
    await until(() => path(page).startsWith("/pane/pay"));
    const here = path(page);
    await tap(more);
    await see(sheet);
    await page.goBack();
    await stays(sheet, here);
    // closed by itself it leaves no place behind: the next back is out of the chat
    await tap(more);
    await tap(sheet.getByRole("button", { name: "Cancel" }));
    await stays(sheet, here);
    await page.goBack();
    await until(() => path(page) === "/");
  } },

  "the list of a phone has a line at its side only where the chat under it shows beside it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    /** How wide the list stands on the page, and the line at its right. */
    const side = (): Promise<[width: number, line: number]> => page.locator(".list").evaluate((list) => {
      let line = 0;
      for (let on: Element | null = list; on; on = on.parentElement) line += parseFloat(getComputedStyle(on).borderRightWidth);
      return [Math.round(list.parentElement!.getBoundingClientRect().width), line];
    });
    await open("/");
    await see(list(page));
    deepEqual(await side(), [390, 0]);
    await open("/pane/pay");
    await tap(page.locator("main > header").getByRole("link", { name: /^Back/ }));
    await see(list(page));
    const [width, line] = await side();
    ok(width < 390 && line === 1, `${width} px wide with a line of ${line} px`);
  } },

  "a phone's back closes the allowances over the list, and a page loaded again with a menu open is there without it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const pane = "/pane/pay/chat", more = page.locator("main > header").getByRole("button", { name: "More", exact: true }), sheet = page.getByRole("dialog", { name: "More" });
    await open("/");
    const usage = page.getByRole("dialog", { name: "Subscription usage" });
    await tap(page.getByRole("button", { name: /^Subscription usage/ }));
    await see(usage);
    // and what lies over them before that
    const sources = page.getByRole("menuitemradio", { name: "All PCs" });
    await tap(usage.getByRole("button", { name: /^Read usage from/ }));
    await see(sources);
    await page.goBack();
    await gone(sources);
    ok(await usage.isVisible());
    await page.goBack();
    await gone(usage);
    equal(path(page), "/");
    ok(await list(page).isVisible());
    // a page loaded again with one open has none, and goes back at once
    await open(pane);
    await tap(more);
    await see(sheet);
    await until(() => page.evaluate<boolean>("history.state?.over === 1"));
    await page.reload();
    await see(more);
    await ready(page);
    await until(() => page.evaluate<boolean>("!history.state?.over"));
    equal(path(page), pane);
    // and its links lead on
    await tap(page.locator(".back"));
    await until(() => path(page) === "/");
  } },

  "a phone's back closes the search of a conversation and stays in it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const pane = "/pane/pay/chat", search = page.getByRole("dialog", { name: "Search conversation" });
    await open(pane);
    await tap(page.locator("main > header").getByRole("button", { name: "More", exact: true }));
    await tap(page.getByRole("dialog", { name: "More" }).getByRole("button", { name: "Search conversation" }));
    await see(search);
    await page.goBack();
    await gone(search);
    equal(path(page), pane);
    await see(page.getByRole("log"));
    // what stays of it once the chat has gone to one goes in the same way, and all of them before that
    const bar = page.getByRole("search", { name: "Search conversation" });
    await tap(page.locator("main > header").getByRole("button", { name: "More", exact: true }));
    await tap(page.getByRole("dialog", { name: "More" }).getByRole("button", { name: "Search conversation" }));
    await page.getByRole("combobox", { name: "Search conversation" }).fill("결제");
    await tap(page.getByRole("option").first());
    await gone(search);
    await tap(bar.getByRole("button", { name: "All matches" }));
    await see(search);
    await page.goBack();
    await gone(search);
    await see(bar);
    await page.goBack();
    await gone(bar);
    equal(path(page), pane);
    await see(page.getByRole("log"));
  } },

  "a phone's back calls off what was chosen in a menu and is not here yet, and stays in the chat": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const pane = "/pane/pay/chat", more = page.getByRole("dialog", { name: "More" }), asked: string[] = [];
    const held = Promise.withResolvers<void>();
    // what the service worker fetches cannot be held back
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    await page.route(/\/search-[^/]+\.js$/, async (route) => { asked.push(route.request().url()); await held.promise; await route.continue().catch(() => {}); });
    await open(pane);
    await tap(page.locator("main > header").getByRole("button", { name: "More", exact: true }));
    await tap(more.getByRole("button", { name: "Search conversation" }));
    await gone(more);
    await until(() => asked.length > 0);
    await page.goBack();
    await Bun.sleep(300);
    equal(path(page), pane);
    await see(page.getByRole("log"));
    // it does not come after that either, and once it is here it has the one place that was kept for it
    held.resolve();
    await Bun.sleep(500);
    equal(await page.getByRole("dialog").count() + await page.getByRole("alertdialog").count(), 0);
    await tap(page.locator("main > header").getByRole("button", { name: "More", exact: true }));
    await tap(more.getByRole("button", { name: "Search conversation" }));
    const search = page.getByRole("dialog", { name: "Search conversation" });
    await see(search);
    await page.goBack();
    await gone(search);
    equal(path(page), pane);
  } },

  "a window that gets as narrow as a phone while the search is on its way has a back that calls it off, and a wide one none": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const pane = "/pane/pay/chat", held = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>(), lies = (): Promise<unknown> => page.evaluate("history.state?.over ?? 0");
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    await page.route(/\/search-[^/]+\.js$/, async (route) => { asked.resolve(); await held.promise; await route.continue().catch(() => {}); });
    await open(pane);
    await see(page.getByRole("log"));
    await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Search conversation" }).click();
    await asked.promise;
    equal(await lies(), 0);
    for (const [width, places] of [[390, 1], [1200, 0], [390, 1]] as const) {
      await page.setViewportSize({ width, height: 800 });
      await until(async () => await lies() === places);
    }
    await page.goBack();
    await until(async () => await lies() === 0);
    held.resolve();
    await Bun.sleep(500);
    equal(path(page), pane);
    equal(await page.getByRole("dialog", { name: "Search conversation" }).count(), 0);
  } },

  "a tablet's back closes what runs beside the answer and stays in the chat": { size: { width: 1024, height: 768 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.work.set("pay", { plan: [], tasks: [{ id: "t1", title: "bun test --watch", state: "runs", began: Date.now() - 1_000, ended: null }] });
    await open("/pane/pay/chat");
    const all = page.getByRole("dialog", { name: "Background tasks" });
    await tap(page.locator(".composer").getByRole("button", { name: "1 background task", exact: true }));
    await see(all.getByText("bun test --watch"));
    await page.goBack();
    await gone(all);
    equal(path(page), "/pane/pay/chat");
  } },

  "what a phone's menu has of other pages leads there, and back from there is the screen": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const pane = "/pane/pay/chat", more = page.locator("main > header").getByRole("button", { name: "More", exact: true }), sheet = page.getByRole("dialog", { name: "More" });
    await open(pane);
    await tap(more);
    await see(sheet);
    equal(await sheet.getByRole("button", { name: /earlier screens|old Ovis/ }).count(), 0);
    await page.goBack();
    await gone(sheet);
    await openList(page, open);
    await tap(page.getByRole("button", { name: /^PCs/ }));
    await tap(page.getByRole("button", { name: "Add a PC" }));
    // the devices have a page here
    await until(() => path(page) === "/settings/devices");
    await see(page.getByRole("heading", { level: 1, name: "PCs & devices" }));
  } },

  "a phone's back leaves a question alone that is being done, and all that lies behind it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const asks = page.getByRole("alertdialog");
    await open("/");
    await tap(list(page).getByRole("button", { name: "Actions for checkout-api" }).first());
    await tap(page.getByRole("dialog", { name: "checkout-api" }).getByRole("button", { name: "Close group" }));
    await see(asks);
    pc.delayMs = 1_500;
    const here = path(page);
    await tap(asks.getByRole("button", { name: "Close group", exact: true }));
    await see(asks.getByText("Closing…"));
    await page.goBack();
    await Bun.sleep(100);
    // a place made for it without a press would have the browser pass by all of this page at the next back
    deepEqual([path(page), await asks.isVisible(), await page.evaluate("history.state?.over ?? 0")], [here, true, 0]);
    await gone(asks);
    // it went on to its end
    deepEqual(pc.layouts.map((change) => change.do === "close_workspace" && change.workspace), ["stock", "refund", "checkout"]);
    equal(path(page), "/");
  } },

  "Android's back, which it tells to the list, closes what lies over the list first": { on: "chromium", device: { platform: "Linux armv8l", touch: 5, userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36" }, async walk({ page, open }) {
    await page.addInitScript(`globalThis.watchers = []; globalThis.CloseWatcher = class extends EventTarget { constructor() { super(); watchers.push(this); } destroy() { watchers.splice(watchers.indexOf(this), 1); } }; 0`);
    const back = (): Promise<boolean> => page.evaluate("!watchers.at(-1).dispatchEvent(new Event('cancel', { cancelable: true }))");
    await open("/pane/pay/chat");
    await ready(page);
    await tap(page.locator(".back"));
    await until(() => path(page) === "/");
    const usage = page.getByRole("dialog", { name: "Subscription usage" });
    await tap(page.getByRole("button", { name: /^Subscription usage/ }));
    await see(usage);
    await until(() => page.evaluate<boolean>("watchers.length > 0"));
    ok(await back());
    await gone(usage);
    deepEqual([path(page), await list(page).isVisible()], ["/", true]);
    ok(!await back());
    await until(() => path(page) === "/pane/pay/chat");
    // also where the list is the first place, before which there is no page of Ovis
    await openList(page, open);
    await tap(page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }));
    await until(async () => path(page).startsWith("/pane/pay") && await away(page));
    await ready(page);
    await tap(page.locator(".back"));
    await until(async () => path(page) === "/" && await page.evaluate<boolean>("watchers.length > 0"));
    ok(!await back());
    await until(async () => path(page).startsWith("/pane/pay") && await away(page));
  } },

  "a phone's back closes the window for a new name": { on: "chromium", async walk({ page, open }) {
    await open("/");
    const row = page.locator("[data-menu='workspace:|checkout']").first(), sheet = page.getByRole("dialog", { name: "checkout-api" }), name = page.getByRole("textbox", { name: "Workspace name" });
    await see(row);
    await until(() => page.evaluate<boolean>("performance.getEntriesByType('resource').some(({ name, responseEnd }) => name.includes('/list-menu-') && responseEnd > 0)"));
    await Bun.sleep(200);
    await fingers(page, [{ 1: await middle(row) }], 700);
    await tap(sheet.getByRole("button", { name: "Rename workspace" }));
    await see(name);
    await page.goBack();
    await gone(name);
    equal(path(page), "/");
    ok(await list(page).isVisible());
  } },

  "a phone's head says of which workspace and PC an agent is, as two may have one name": { async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const head = page.locator("main > header");
    pcs.get("mini")!.change("flag", { title: "결제 중복 막기" });
    await open("/pane/pay/chat");
    await see(head.getByRole("heading", { name: "결제 중복 막기" }));
    await see(head.getByText("쓰래드리퍼"));
    await see(head.getByText("checkout-api"));
    ok((await head.boundingBox())!.height < 60);
    await open("/pc/mini/pane/flag/chat");
    await see(head.getByRole("heading", { name: "결제 중복 막기" }));
    await see(head.getByText("맥미니"));
  } },

  "a sheet goes once it is pulled down by a third of its height, and stays for less": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay/chat");
    const sheet = page.getByRole("dialog", { name: "More" });
    await tap(page.locator("main > header").getByRole("button", { name: "More" }));
    await see(sheet.getByRole("button", { name: "Copy link" }));
    const height = await settled(sheet), pull = async (part: number): Promise<void> => { const { x, y } = (await sheet.boundingBox())!; await stroke(page, [x + 180, y + 12], 0, height * part, 20); };
    await pull(.2);
    await until(async () => await settled(sheet) === height);
    ok(await sheet.isVisible());
    await pull(.4);
    await gone(sheet);
  } },

  "the message box stands right over the keyboard of an iPhone, without the room of the bar that lies under that": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const box = page.locator(".composer"), foot = (): Promise<string> => box.evaluate((box) => { box.style.setProperty("--foot-seen", "var(--foot, 34px)"); return getComputedStyle(box).getPropertyValue("--foot-seen").trim(); });
    await see(box);
    // no browser of these has such a bar: its room is in the padding by this alone
    ok(await box.evaluate((box) => {
      const rulesOf = (rules: CSSRuleList): CSSStyleRule[] => [...rules].flatMap((rule) => rule instanceof CSSStyleRule ? [rule] : rule instanceof CSSGroupingRule ? rulesOf(rule.cssRules) : []);
      return [...document.styleSheets, ...document.adoptedStyleSheets].flatMap((sheet) => rulesOf(sheet.cssRules)).some((rule) => /padding-bottom: var\(--foot, ?env\(safe-area-inset-bottom/.test(rule.style.cssText) && box.matches(rule.selectorText));
    }));
    equal(await foot(), "34px");
    await keyboard(page, true);
    equal(await foot(), "0px");
    await keyboard(page, false);
    equal(await foot(), "34px");
    // in the app of the home screen the page gets lower with what is seen of it
    const lower = (by: number): Promise<void> => page.evaluate((by) => {
      Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => innerHeight - by });
      Object.defineProperty(visualViewport, "height", { configurable: true, get: () => innerHeight - by });
      visualViewport!.dispatchEvent(new Event("resize"));
    }, by);
    const field = page.locator(".composer textarea");
    await field.focus();
    await lower(396);
    equal(await foot(), "0px");
    await lower(0);
    equal(await foot(), "34px");
    // and a window that is made lower while nobody writes has no keyboard over it
    await field.evaluate((field) => { (field as unknown as { blur(): void }).blur(); });
    await lower(300);
    equal(await foot(), "34px");
  } },

  "the message box of a phone is not there before what keeps it over a keyboard is, however late that comes": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const letGo = await held(page, /\/assets\/page-height-[^/]+\.js$/), field = page.locator(".composer textarea");
    await open("/pane/pay/chat");
    // what draws the chat is here, and waits for that
    await until(() => page.evaluate<boolean>("performance.getEntriesByType('resource').some(({ name, responseEnd }) => /\\/face-[^/]+\\.js$/.test(name) && responseEnd > 0)"));
    await page.waitForTimeout(300);
    equal(await field.count(), 0);
    await letGo();
    await tap(field);
    await keyboard(page, true);
    ok(await field.evaluate((field) => field.getBoundingClientRect().bottom <= innerHeight - 300));
  } },

  "the message box stays over the keyboard of an iPhone that was turned with it, whatever height that tells of from then on": { walk: turnedWithKeyboard(1_100) },

  "the message box of an iPhone turned right after its keyboard opened stays over that, too": { walk: turnedWithKeyboard(0) },

  "the message box of an iPhone turned as its keyboard opens stays over that, too": { walk: turnedWithKeyboard(null) },

  "the message box of an iPhone stays over the keyboard after any turn, also for whoever writes on it for the first time, and sideways": { async walk(way) {
    const { field, tells, high, leaves } = await phoneApp(way), { page } = way;
    const opens = async (wide: number, whole: number, ...told: [all: number, seen: number, wanted: number][]): Promise<void> => {
      for (const [all, seen, wanted] of told) {
        await leaves();
        await tells(wide, whole);
        equal(await high(), whole);
        await field.focus();
        await tells(wide, all, seen);
        equal(await high(), wanted, `told ${seen} of ${all}, ${wide} wide`);
      }
    };
    // nobody writes as it is turned there and back, and nothing is known of its keyboard: too high is better than behind it
    await tells(402, 812);
    await tells(874, 402);
    await tells(402, 812);
    await opens(402, 812, [744, 744, 365], [874, -62, 365], [416, 416, 416], [744, 744, 416]);
    // sideways, where the page was never seen without a keyboard since it is here
    await page.reload();
    await see(field);
    await field.focus();
    await tells(874, 334);
    equal(await high(), 109);
    await tells(874, 110);
    await tells(874, 334);
    equal(await high(), 110);
    // in the app that is started anew all that is told is right until the next turn. The keyboard may be another one by then: what was kept of it, 416, is too high for one that leaves 380, so the lower guess goes before it
    await page.evaluate(() => { sessionStorage.clear(); });
    await page.reload();
    await see(field);
    await opens(402, 812, [744, 744, 744]);
    await leaves();
    await tells(874, 402);
    await tells(402, 812);
    await opens(402, 812, [744, 744, 365], [874, -62, 365]);
    // each right height that stands takes the place of the one before, a higher one as well
    for (const now of [380, 440, 340]) {
      await opens(402, 812, [now, now, now]);
      await Bun.sleep(400);
      await opens(402, 812, [744, 744, now]);
      await page.reload();
      await see(field);
      await opens(402, 812, [744, 744, now]);
    }
    await page.evaluate(() => { sessionStorage.clear(); });
    await page.reload();
    await see(field);
    await tells(402, 812);
    await tells(874, 402);
    // a kept one that is lower than the guess goes before that
    await opens(402, 812, [744, 744, 340]);
  } },

  "a finger that reads back in a chat, or taps on it, puts the phone's keyboard away, and what was written stays": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.another("pay", Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, at: Date.now(), type: "text" as const, text: `Before ${i}.` })));
    await open("/pane/pay/chat");
    const box = page.getByRole("combobox"), log = page.getByRole("log"), size = page.viewportSize()!, writes = (): Promise<boolean> => box.evaluate((box) => box === document.activeElement), at = async (): Promise<At> => [120, (await log.boundingBox())!.y + 60];
    await see(log.getByText("Before 39."));
    await tap(box);
    await page.keyboard.type("half");
    // there is no keyboard of the phone's: somebody writes with one of their own
    await stroke(page, await at(), 0, 110);
    ok(await writes());
    for (const does of [async () => stroke(page, await at(), 0, 110), async () => log.getByText(/^Before \d+\.$/).last().click({ force: true })]) {
      await tap(box);
      await page.setViewportSize({ ...size, height: size.height - 320 });
      await until(async () => (await box.boundingBox())!.y < size.height - 320);
      // on is no way back
      await stroke(page, [120, (await log.boundingBox())!.y + 120], 0, -60);
      ok(await writes());
      await does();
      await until(async () => !await writes());
      equal(await box.inputValue(), "half");
      await page.setViewportSize(size);
      await until(async () => (await box.boundingBox())!.y > size.height - 320);
    }
  } },

  "the screen stays lit again once somebody comes back to the page, and where the device refuses that the chat works and the choice stays": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => {
      const lit = { now: 0, asked: 0, refused: false }, held = new Set<() => void>();
      Object.assign(globalThis, { lit });
      Object.defineProperty(navigator, "wakeLock", { value: { request: async () => {
        lit.asked++;
        if (lit.refused || document.hidden) throw new DOMException("The battery is low", "NotAllowedError");
        lit.now++;
        const release = (): void => { if (held.delete(release)) lit.now--; };
        held.add(release);
        return { release: async () => { release(); } };
      } } });
      // as a browser does by itself, before the page hears of it
      document.addEventListener("visibilitychange", () => { if (document.hidden) for (const release of [...held]) release(); }, true);
      if (sessionStorage.getItem("begun") === null) localStorage.setItem("ovis:settings", JSON.stringify({ keepScreenOn: true }));
      sessionStorage.setItem("begun", "yes");
    });
    const failed: string[] = [];
    page.on("pageerror", (error) => { failed.push(error.message); });
    const lit = (): Promise<number> => page.evaluate("lit.now"), hide = (hidden: boolean): Promise<unknown> => page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, value: ${hidden} }); document.dispatchEvent(new Event("visibilitychange"))`);
    await open("/pane/pay/chat");
    await until(async () => await lit() === 1);
    await hide(true);
    equal(await lit(), 0);
    const asked = await page.evaluate("lit.asked");
    await hide(false);
    await until(async () => await lit() === 1);
    equal(await page.evaluate("lit.asked"), (asked as number) + 1);
    await hide(true);
    await page.evaluate("lit.refused = true");
    await hide(false);
    await until(async () => await page.evaluate("lit.asked") === (asked as number) + 2);
    equal(await lit(), 0);
    await page.getByRole("combobox").fill("Still here");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 1);
    deepEqual(failed, []);
    // and asked for again the next time, when the device may have more in its battery
    await hide(true);
    await page.evaluate("lit.refused = false");
    await hide(false);
    await until(async () => await lit() === 1);
    // nor has the refusal taken the choice back
    await page.reload();
    await until(async () => await lit() === 1);
  } },

  "the screen stays lit while somebody looks at an agent, where they asked for it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => {
      const lit = { now: 0, asked: 0 };
      Object.assign(globalThis, { lit });
      Object.defineProperty(navigator, "wakeLock", { value: { request: async () => { lit.now++; lit.asked++; let over = false; return { release: async () => { if (!over) lit.now--; over = true; } }; } } });
      localStorage.setItem("ovis:settings", JSON.stringify({ keepScreenOn: sessionStorage.getItem("off") === null }));
    });
    const lit = (): Promise<number> => page.evaluate("lit.now");
    await open("/pane/pay/chat");
    await until(async () => await lit() === 1);
    // the list lies over it
    await tap(page.locator("a.back"));
    await until(async () => await lit() === 0);
    await page.goBack();
    await until(async () => await lit() === 1);
    await page.evaluate("sessionStorage.setItem('off', '1')");
    await page.reload();
    await see(page.getByRole("combobox"));
    await Bun.sleep(200);
    equal(await page.evaluate("lit.asked"), 0);
  } },

  "the keyboard of a phone hides no field of the settings": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await open("/settings/appearance");
    const field = settings.getByRole("textbox", { name: "Chat font", exact: true });
    await see(field);
    // the sheet comes from below
    await until(async () => (await settings.boundingBox())!.y < 70);
    await field.evaluate((field) => { field.scrollIntoView({ block: "end" }); });
    await field.tap();
    await keyboard(page, true);
    await until(async () => { const { y, height } = (await field.boundingBox())!; return y > 0 && y + height <= 544; });
  } },

  "no field makes an iPhone zoom, however small somebody wants the letters": { async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    await page.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ uiFontSize: 10, chatFontSize: 10, showQuickReplies: true })));
    const small = async (): Promise<string[]> => await page.locator("input:not([type=file], [type=checkbox], [type=radio], [aria-hidden=true]), textarea:not(.xterm-helper-textarea), select").evaluateAll((all) => all.filter((one) => {
      const isSmall = (): boolean => parseFloat(getComputedStyle(one).fontSize) < 16;
      if (!isSmall()) return false;
      // it goes by how large the words are once the field has the keyboard
      (one as HTMLElement).focus({ preventScroll: true });
      return isSmall();
    }).map((one) => one.outerHTML.slice(0, 120)));
    for (const [path, field] of [["/", "Search"], ["/pane/pay/chat", "Message"], ["/new", "Directory"], [`/pane/pay/file/${encodeURIComponent("/home/me/shop")}`, "Find a file"], ["/settings/appearance", "Terminal font"], ["/settings/chat", "Quick reply 1"]] as const) {
      await open(path);
      await see(page.getByLabel(field, { exact: false }).first());
      deepEqual(await small(), [], path);
    }
  } },

  "on a phone each menu says under the name where that is, and what closes a workspace stands apart": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/");
    await tap(list(page).getByRole("button", { name: "Actions for checkout-api" }).first());
    await see(page.getByRole("dialog", { name: "checkout-api" }).getByText(/\/home\/me\/shop/));
    // what closes stands beside nothing harmless
    deepEqual(await parts(page.getByRole("dialog", { name: "checkout-api" })), ["Rename workspace", "Close group"]);
    await tap(page.getByRole("button", { name: "Cancel" }));
    await gone(page.getByRole("dialog", { name: "checkout-api" }));
    const agent = page.locator('[data-menu^="agent:"][data-menu$="|export"]').first(), sheet = page.getByRole("dialog", { name: "내보내기 버튼" });
    await agent.scrollIntoViewIfNeeded();
    await rest(page, agent, 700);
    await see(sheet.getByText(/^쓰래드리퍼 · checkout-api · Tab 2$/));
    deepEqual(await parts(sheet), ["Mute alerts", "Move to workspace…,New tab with agent…,Rename tab", "Close tab"]);
    await tap(sheet.getByRole("button", { name: "Cancel" }));
    await open("/pane/pay/chat");
    await tap(page.getByRole("button", { name: "More", exact: true }));
    await see(page.getByRole("dialog", { name: "More" }).getByText("Copy link", { exact: true }));
    // what ends a whole workspace is with that workspace in the list alone
    equal(await page.getByText(/^Close/).count(), 0);
  } },

  "three dots at a tab and at a row of the list open all that can be done with it": { async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null }, { kind: "tab", id: "retry-tab", name: "Again", shape: { pane: "retry" }, alone: null });
    pc.onChange = () => null;
    await open("/pane/pay/chat");
    const ofTab = page.locator("[data-asks]").and(page.getByRole("button", { name: "Actions for Both" })), sheet = page.getByRole("dialog", { name: "Both" });
    await tap(ofTab);
    for (const name of ["Move tab right", "New tab with agent…", "Rename tab", "Rename pane", "Close pane", "Close tab", "Close other tabs"]) await see(sheet.getByText(name, { exact: true }));
    // the other pane of it is there too, each with the mark of its agent, and the one that is shown is told from it
    await see(sheet.getByText("내보내기 버튼"));
    equal(await sheet.locator("a .mark svg").count(), 2);
    equal(await sheet.getByRole("img", { name: "Chosen" }).count(), 1);
    // what is for the panes, for the one that is shown and for the tab stand apart: no two that close follow each other over that
    deepEqual(await parts(sheet), ["결제 중복 막기,내보내기 버튼", "Rename pane,Close pane", "Move tab right,New tab with agent…,Rename tab,Close tab,Close other tabs,Close tabs to the right"]);
    await tap(sheet.getByText("Rename pane", { exact: true }));
    const name = page.getByRole("textbox", { name: "Pane name" });
    await see(name);
    await name.fill("Paying");
    await name.press("Enter");
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts[0], { do: "name", pane: "pay", name: "Paying" });
    await openList(page, open);
    await tap(list(page).getByRole("button", { name: "Actions for checkout-api" }).first());
    await see(page.getByRole("dialog", { name: "checkout-api" }).getByText("Rename workspace", { exact: true }));
    equal(path(page), "/");
    await tap(page.getByRole("button", { name: "Cancel" }));
    await gone(page.getByRole("dialog", { name: "checkout-api" }));
    await tap(list(page).locator(".agents, section").getByRole("button", { name: "Actions for 결제 중복 막기" }).first());
    await see(page.getByRole("dialog", { name: "결제 중복 막기" }).getByText("Mute alerts", { exact: true }));
  } },

  "a link that a finger rests on has its menu in the Android app, which has none of its own": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.another("pay", [{ id: "e1", at: Date.now(), type: "text", text: "See [the docs](https://docs.test/guide) for it." }]);
    await page.addInitScript(() => {
      Object.assign(globalThis, { Capacitor: {} });
      Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Linux; Android 16; wv)" });
    });
    await open("/pane/pay/chat");
    const link = page.getByRole("log").getByRole("link", { name: "the docs" }), sheet = page.getByRole("dialog", { name: "the docs" });
    await see(link);
    const rests = (on: Locator, by: string): Promise<boolean> => on.evaluate((on, by) => { on.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true })); return on.dispatchEvent(new PointerEvent("contextmenu", { pointerType: by, bubbles: true, cancelable: true })); }, by);
    await until(async () => { await rests(link, "touch"); return await sheet.isVisible(); });
    await see(sheet.getByText("Copy link", { exact: true }));
    await see(sheet.getByText("Open link", { exact: true }));
    await tap(sheet.getByRole("button", { name: "Cancel" }));
    await gone(sheet);
    // the words beside it are marked as ever, and so is what a finger drew over them
    equal(await rests(page.getByRole("log").getByText("See the docs for it."), "touch"), true);
    equal(await rests(link, "mouse"), true);
    // a file on a screen of its own has it, and a device that may only watch
    const rested = async (there: Locator): Promise<void> => {
      await see(there);
      await until(async () => { await rests(there, "touch"); return await sheet.isVisible(); });
      await see(sheet.getByText("Copy link", { exact: true }));
    };
    pc.files.set("/home/me/shop/notes.md", "See [the docs](https://docs.test/guide).");
    await open(`/pane/pay/file/${encodeURIComponent("/home/me/shop/notes.md")}`);
    await rested(page.locator(".says").getByRole("link", { name: "the docs" }));
    pc.watch = true;
    await open();
    await rested(link);
  } },

  "on an iPhone's home screen a link that a finger rests on is copied, opened or shared, and not opened as the finger goes": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.another("pay", [{ id: "e1", at: Date.now(), type: "text", text: "See [the docs](https://docs.test/guide) for it." }]);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", { value: true });
      Object.defineProperty(navigator, "clipboard", { value: { writeText: (text: string) => { (globalThis as { copied?: string }).copied = text; return Promise.resolve(); } } });
      Object.defineProperty(navigator, "share", { value: (what: ShareData) => { (globalThis as { shared?: unknown }).shared = what.url; return Promise.reject(new DOMException("closed", "AbortError")); } });
    });
    await open("/pane/pay/chat");
    const link = page.getByRole("log").getByRole("link", { name: "the docs" }), sheet = page.getByRole("dialog", { name: "the docs" });
    await see(link);
    // a browser presses what a finger is lifted from, unless the page has kept it from that
    await page.evaluate("addEventListener('touchend', (event) => { globalThis.kept = event.defaultPrevented; })");
    const at = await middle(link), kept = (): Promise<unknown> => page.evaluate("globalThis.kept");
    await until(async () => { await fingers(page, [{ 1: at }, { 1: at }], 300); return await sheet.isVisible(); });
    equal(await kept(), true);
    deepEqual(await parts(sheet), ["Copy link,Open link,Share link"]);
    // its title may stand under the finger now, and is not marked by that
    equal(await sheet.getByText("the docs", { exact: true }).last().evaluate((title) => getComputedStyle(title).webkitUserSelect), "none");
    await tap(sheet.getByRole("button", { name: "Share link" }));
    await until(() => page.evaluate("globalThis.shared === 'https://docs.test/guide'"));
    await gone(sheet);
    equal(page.context().pages().length, 1);
    // one that scrolls over it, or only taps it, asks for nothing
    await fingers(page, [{ 1: at }, { 1: [at[0], at[1] - 30] }, { 1: [at[0], at[1] - 30] }], 300);
    await fingers(page, [{ 1: at }], 50);
    equal(await kept(), false);
    await Bun.sleep(600);
    equal(await sheet.isVisible(), false);
    equal(await link.evaluate((one) => one.style.webkitUserSelect), "");
    await until(async () => { await fingers(page, [{ 1: at }, { 1: at }], 300); return await sheet.isVisible(); });
    await tap(sheet.getByRole("button", { name: "Copy link" }));
    await until(() => page.evaluate("globalThis.copied === 'https://docs.test/guide'"));
    await gone(sheet);
    await until(async () => { await fingers(page, [{ 1: at }, { 1: at }], 300); return await sheet.isVisible(); });
    await page.context().route("https://docs.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Guide</h1>" }));
    const [opened] = await Promise.all([page.waitForEvent("popup"), tap(sheet.getByRole("button", { name: "Open link" }))]);
    await see(opened.getByRole("heading", { name: "Guide" }));
  } },

  "a page opened again with a menu open is one step from what was before it, also where Safari has one key for two places": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const pane = "/pane/pay/chat", more = page.locator("main > header").getByRole("button", { name: "More", exact: true }), sheet = page.getByRole("dialog", { name: "More" });
    await page.addInitScript(() => {
      if (!sessionStorage.getItem("silent-traverse")) return;
      // as Safari 27.3 has them then
      const entries = [{ key: "e0" }, { key: "e1" }, { key: "e1" }];
      const fake = { currentEntry: { index: 2, key: "e1" }, entries: () => entries, traverseTo: (key: string) => { if (key === "e0") history.go(-1); return { committed: Promise.resolve(), finished: Promise.resolve() }; } };
      Object.defineProperty(window, "navigation", { configurable: true, value: fake });
    });
    await open("/");
    await tap(list(page).locator(`a[href='${pane.replace("/chat", "")}']`).first());
    const again = async (): Promise<void> => {
      await tap(more);
      await see(sheet);
      await until(() => page.evaluate<boolean>("history.state?.over === 1"));
      await page.evaluate("sessionStorage.setItem('silent-traverse', '1')");
      await page.reload();
      await see(more);
      await until(() => page.evaluate<boolean>("!history.state?.over"));
      await page.evaluate("sessionStorage.removeItem('silent-traverse')");
    };
    await again();
    // one step back is one step
    await page.goBack();
    await until(() => path(page) === "/");
    await page.goForward();
    await again();
    await tap(page.locator(".back"));
    await until(() => path(page) === "/");
  } },

  "the box to write in keeps clear of a phone's home bar, and sideways leaves that to the line below it": { async walk({ page, open }) {
    await open("/pane/pay/chat");
    const form = page.locator(".composer form"), foot = page.locator(".pane > footer");
    await see(form);
    const bottom = async (): Promise<number> => { const box = (await form.boundingBox())!; return box.y + box.height; };
    const own = page.context().browser()!.browserType().name() === "chromium" ? await page.context().newCDPSession(page) : null, HOME = own ? 34 : 0;
    await own?.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: HOME, bottomMax: HOME } });
    const { height } = page.viewportSize()!;
    await until(async () => height - await bottom() >= HOME + 8);
    await page.setViewportSize({ width: 874, height: 402 });
    await see(foot);
    await until(async () => { const under = (await foot.boundingBox())!.y - await bottom(); return under >= 8 && under <= 24; });
  } },

  "what stands at the end of a terminal keeps clear of the home bar that lies over it, and leaves no room for one over another pane or the line at the foot of the page (#943)": { on: "chromium", device: { platform: "MacIntel", touch: 5 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab", "tab:retry-tab");
    pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, panes: ["pay", "export", "retry"], tabs: ["pay-tab"] });
    for (const pane of ["pay", "export", "retry"]) pc.terminal(pane).print("$ ");
    const HOME = 20, own = await page.context().newCDPSession(page), split = (split: "right" | "down", first: Shape, second: Shape): Shape => ({ split, share: 0.5, first, second }), [pay, exports, retry] = ["pay", "export", "retry"].map((pane) => ({ pane })) as [Shape, Shape, Shape];
    await own.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: HOME, bottomMax: HOME } });
    const shapes: [many: number, shape: Shape][] = [[1, pay], [2, split("down", pay, exports)], [2, split("right", pay, exports)], [3, split("down", pay, split("right", exports, retry))], [3, split("right", split("down", pay, exports), retry)]];
    const settings = { defaultView: "terminal" }, terminals = page.locator("[data-pane] section.terminal"), keys = page.locator("[data-pane] :is([role=group][aria-label='Terminal keys'], textarea[aria-label='Input line'])");
    // the bar that floats, one as wide as its pane, and the line with the keys behind its button
    for (const looks of [{ settings }, { settings: { ...settings, keyBarItems: [{ type: "key", key: "Escape" }, { type: "key", key: "Tab" }] } }, { settings: { ...settings, terminalInputMode: "line" }, "terminal-fold-key-bar": true }]) {
      await chosen(page, looks);
      await open("/pane/pay/terminal");
      for (const [width, height, different] of [[390, 844, 2], [874, 402, 2], [820, 1180, 2], [1180, 820, 5]] as const) for (const [many, shape] of shapes.slice(0, different)) {
        await page.setViewportSize({ width, height });
        pc.put({ kind: "tab", id: "pay-tab", name: "All", shape, alone: null });
        const seen = width > 768 ? many : 1, read = () => page.evaluate(() => [...document.querySelectorAll("[data-pane]")].map((pane) => {
          const end = pane.firstElementChild!.getBoundingClientRect().bottom;
          return { pane: pane.getAttribute("data-pane"), room: Math.round(end - Math.max(...[...pane.querySelectorAll("button, textarea[aria-label='Input line']")].map((one) => one.getBoundingClientRect().bottom))), end: Math.round(innerHeight - end) };
        }));
        await until(async () => await terminals.count() === seen && await keys.count() === seen);
        // the page goes over to another width in a moment
        let ends = await read();
        for (let before = ""; JSON.stringify(ends) !== before || ends.some(({ end }) => end < 0); ends = await read()) { before = JSON.stringify(ends); await page.waitForTimeout(60); }
        for (const { pane, room, end } of ends) {
          const over = Math.max(0, HOME - end);
          ok(room >= over && room <= Math.max(over, 8) + 4, `${pane} leaves ${room} px under what is pressed in it, and the home bar lies over ${over} px of it: ${JSON.stringify([width, height, shape, looks])}`);
        }
      }
    }
  } },

  "on a phone that is no higher than 700 px the only tab of a workspace takes no row, and the menu of the page has what that offers (#2622)": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const space = pc.entities.get("workspace:checkout") as Workspace, strip = page.getByRole("navigation", { name: space.name }), sheet = page.getByRole("dialog"), entry = (name: string): Locator => sheet.getByRole("button", { name, exact: true });
    // the part that has the menu of a tab comes last of all, and what leads to that is there before
    const letGo = await held(page, /\/assets\/pane-menu-[^/]+\.js$/);
    // a sheet takes no finger in its first half second
    const stands = async (name: string): Promise<void> => { await see(entry(name)); await page.waitForTimeout(600); }, asks = async (): Promise<void> => { await tap(page.locator("main > header").getByRole("button", { name: "More" })); await stands("Copy link"); };
    for (const tabs of [1, 2]) {
      const panes = ["pay", "retry"].slice(0, tabs);
      pc.put({ ...space, panes, tabs: panes.map((id) => `${id}-tab`) });
      await open("/pane/pay/chat");
      await see(page.locator("[role=log]"));
      for (const [width, height] of tabs === 1 ? [[320, 568], [390, 844], [390, 701], [390, 700]] as const : [[320, 568]] as const) {
        await page.setViewportSize({ width, height });
        const isAlone = tabs === 1 && height <= 700, begins = (): Promise<number> => page.evaluate(() => document.querySelector("[role=log]")!.getBoundingClientRect().top - document.querySelector("main > header")!.getBoundingClientRect().bottom);
        await until(async () => await strip.isVisible() !== isAlone && (isAlone ? await begins() < 4 : await begins() >= 40));
      }
      await asks();
      deepEqual([await entry("New tab").count(), await entry("Tab 1…").count()], tabs === 1 ? [1, 1] : [0, 0]);
      if (tabs > 1) return;
      await tap(entry("Tab 1…"));
      await letGo();
      await stands("Close tab");
      await tap(entry("Rename tab"));
      const field = page.getByRole("textbox", { name: "Tab name" });
      await field.fill("Tills");
      await field.press("Enter");
      await until(() => pc.layouts.some((change) => change.do === "name_tab" && change.tab === "pay-tab" && change.name === "Tills"));
      await gone(sheet);
      await asks();
      await tap(entry("New tab"));
      await until(() => pc.layouts.some((change) => change.do === "new_tab" && change.workspace === "checkout"));
      await see(strip);
    }
  } },

  "the only tab of a window that is as low gets its name by a key, for which its row comes back, and in its menu": { size: { width: 700, height: 600 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const space = pc.entities.get("workspace:checkout") as Workspace, strip = page.getByRole("navigation", { name: space.name }), field = strip.getByRole("textbox", { name: "Rename tab" }), box = page.locator(".composer textarea");
    const names = (): unknown[] => pc.layouts.map((change) => change.do === "name_tab" && change.name), writes = (): Promise<boolean> => box.evaluate((box) => box === document.activeElement);
    pc.put({ ...space, panes: ["pay"], tabs: ["pay-tab"] });
    await chosen(page, { settings: { shortcutOverrides: { "rename-tab": "ctrl+alt+r" } } });
    await open("/pane/pay/chat");
    await box.click();
    equal(await strip.count(), 0);
    /** What hears the key comes after the first picture. */
    const asks = (): Promise<void> => until(async () => { await page.keyboard.press("Control+Alt+KeyR"); return field.isVisible(); });
    await asks();
    await page.keyboard.type("Tills");
    await page.keyboard.press("Enter");
    await gone(strip);
    // the field goes at once, and the PC hears the name a moment later
    await until(() => names().length > 0);
    deepEqual([names(), await writes()], [["Tills"], true]);
    await asks();
    await page.keyboard.type("Other");
    await page.keyboard.press("Escape");
    await gone(strip);
    deepEqual([names(), await writes()], [["Tills"], true]);
    const sheet = page.getByRole("dialog"), press = (name: string): Promise<void> => sheet.getByRole("button", { name, exact: true }).click();
    await page.locator("main > header").getByRole("button", { name: "More" }).click();
    await press("Tab 1…");
    await press("Rename tab");
    await page.getByRole("textbox", { name: "Tab name" }).fill("Kiosk");
    await page.keyboard.press("Enter");
    await until(() => names().length === 2);
    await gone(sheet);
    deepEqual([names(), await strip.count()], [["Tills", "Kiosk"], 0]);
  } },

  "where the only tab of a low phone has no row, the menu of the page makes a new one as the plus of that row would": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const space = pc.entities.get("workspace:checkout") as Workspace, strip = page.getByRole("navigation", { name: space.name }), sheet = page.getByRole("dialog"), entry = (name: string): Locator => sheet.getByRole("button", { name, exact: true });
    const news = async (): Promise<string[]> => {
      await tap(page.locator("main > header").getByRole("button", { name: "More" }));
      await see(entry("Copy link"));
      return (await sheet.getByRole("button").allTextContents()).filter((label) => label.startsWith("New tab"));
    };
    pc.put({ ...space, panes: ["pay"], tabs: ["pay-tab"] });
    // one script for all three: of several nobody says which runs last
    await page.addInitScript(() => { localStorage.setItem("ovis:new-session-agent", "codex"); localStorage.setItem("ovis:settings", JSON.stringify({ newTabButton: localStorage.getItem("plus") ?? "terminal" })); });
    await page.setViewportSize({ width: 390, height: 600 });
    for (const [chosenPlus, offered] of [["terminal", []], ["choose", []], ["agent", ["New tab with the last agent"]]] as const) {
      if (chosenPlus !== "terminal") await page.evaluate((plus) => localStorage.setItem("plus", plus), chosenPlus);
      await open("/pane/pay/chat");
      await see(page.locator("[role=log]"));
      equal(await strip.count(), 0);
      deepEqual(await news(), ["New tab with agent…", ...offered, "New tab"], chosenPlus);
    }
    // a sheet takes no finger in its first half second
    await page.waitForTimeout(600);
    await tap(entry("New tab with the last agent"));
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "new_tab", workspace: "checkout", start: { agent: "codex" } }]);
    await see(strip);
  } },

  "nothing inside the list adds horizontal safe-area padding on a phone held sideways": { size: { width: 874, height: 402 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.notices = { open: "10.0.0.1:7421", devices: [], version: { id: "v9", name: "9.0.0" } };
    const safeInsideList = (): Promise<string[]> => page.locator(".list").evaluate((list) => {
      const rules: CSSStyleRule[] = [];
      for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
        let listRules: CSSRuleList;
        try { listRules = sheet.cssRules; } catch { continue; }
        for (const rule of listRules) if (rule instanceof CSSStyleRule) rules.push(rule);
      }
      const hits: string[] = [];
      for (const el of list.querySelectorAll("*")) {
        for (const rule of rules) {
          if (!/safe-area-inset-(?:left|right)/.test(rule.style.cssText)) continue;
          try { if (el.matches(rule.selectorText)) hits.push(`${el.tagName.toLowerCase()}:${rule.selectorText}`); } catch { /* ignore */ }
        }
      }
      return hits;
    });
    await open("/pane/pay/chat");
    const notice = page.locator(".list p[role=status]", { hasText: "Ovis v9.0.0 is available." });
    await see(notice);
    deepEqual(await safeInsideList(), []);
    const box = (await notice.getByRole("button", { name: "Dismiss" }).boundingBox())!;
    ok(box.y + box.height <= 402, `dismiss out of viewport: ${box.y + box.height}`);
    // also check StoppedAll inside the narrow list
    pc.change("pay", { agent: null, status: "unknown" });
    pc.put({ ...pc.entities.get("pc") as Pc, stopped: { restart: "r1", panes: [{ pane: "pay", agent: { id: "claude", name: "Claude" }, at: Date.now() - 60_000 }] } });
    await page.setViewportSize({ width: 390, height: 844 });
    await openList(page, open);
    await see(page.locator(".list").getByText("1 agent session was stopped by the restart."));
    deepEqual(await safeInsideList(), []);
  } },

  "on Safari a left-edge swipe is not prevented by a sheet, while pulling it down still closes it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript("window.ongesturestart = null");
    const more = page.locator("main > header").getByRole("button", { name: "More", exact: true }), sheet = page.getByRole("dialog", { name: "More" });
    await open("/pane/pay/chat");
    await tap(more);
    await see(sheet.getByRole("button", { name: "Copy link" }));
    const height = await settled(sheet);
    const { x, y } = (await sheet.boundingBox())!;
    // left-edge horizontal swipe must not have preventDefault() called by Base UI's Drawer
    const prevented = await page.evaluate(({ sy }) => {
      const target = document.elementFromPoint(10, sy)!;
      const fire = (type: string, cx: number): boolean => {
        const touch = { identifier: 7, target, clientX: cx, clientY: sy, pageX: cx, pageY: sy };
        const touches = type === "touchend" ? [] : [touch];
        const ev = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches, targetTouches: touches, changedTouches: [touch] });
        target.dispatchEvent(ev);
        return ev.defaultPrevented;
      };
      fire("touchstart", 10);
      const moves = [25, 50, 90, 140].map((cx) => fire("touchmove", cx));
      fire("touchend", 140);
      return moves;
    }, { sy: y + 40 });
    deepEqual(prevented, [false, false, false, false]);
    // iOS back swipe triggers popstate -> closes sheet alone and keeps the chat
    await page.goBack();
    await gone(sheet);
    equal(path(page), "/pane/pay/chat");
    // pulling down away from the left edge still closes the sheet
    await tap(more);
    await see(sheet.getByRole("button", { name: "Copy link" }));
    await settled(sheet);
    await stroke(page, [x + 180, y + 12], 0, height * .4, 20);
    await gone(sheet);
    // tapping a button near the left edge still works
    await tap(more);
    const cancel = sheet.getByRole("button", { name: "Cancel" });
    await see(cancel);
    await settled(sheet);
    const cb = (await cancel.boundingBox())!;
    await page.mouse.click(Math.max(cb.x + 2, 15), cb.y + cb.height / 2);
    await gone(sheet);
  } },
};
