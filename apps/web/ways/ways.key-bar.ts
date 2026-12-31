import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { fingers, middle } from "./ways.terminal.ts";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const EDITOR = "/settings/key-bar";
const sheet = (page: Page) => page.getByRole("dialog", { name: "Settings", exact: true });
const preview = (page: Page) => sheet(page).getByRole("group", { name: "Key bar preview" });
const keyIn = (page: Page, name: string) => preview(page).locator("[data-key]").and(page.getByRole("button", { name, exact: true }));
const chip = (page: Page, group: string, name: string) => sheet(page).getByRole("group", { name: group }).getByRole("button", { name, exact: true });
const press = (page: Page, name: string) => sheet(page).getByRole("button", { name, exact: true }).click();
const bar = (page: Page): Promise<string[]> => preview(page).locator("[data-key]").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")!));
const says = (page: Page, text: string) => see(sheet(page).getByRole("status").getByText(text, { exact: true }));
const LEAN = ["Ctrl", "Escape", "Input line", "Arrow pad", "Tab", "Quick replies", "History", "Paste", "Attach files", "Send"];
const plus = (at: number, name: string, from = LEAN): string[] => [...from.slice(0, at), name, ...from.slice(at)];
const kept = (page: Page): Promise<Record<string, unknown>> => page.evaluate(() => Object.fromEntries(["key-bar", "key-bar-own", "key-bar-revision", "key-bar-send", "key-bar-input-line", "key-bar-custom-style", "settings"].map((key) => [key, JSON.parse(localStorage.getItem(`ovis:${key}`) ?? "null")])));
/** The keys it shows stand still, to be measured. */
const settled = async (part: Locator): Promise<[number, number]> => { let was = ""; await until(async () => { const now = JSON.stringify(await part.boundingBox()), same = now === was; was = now; return same; }); return middle(part); };

export const KEY_BAR_WAYS: Ways = {
  "the keys of the bar are chosen in the settings, kept as today's client keeps them, and stand in a terminal at once": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { if (!localStorage.getItem("ovis:settings")) localStorage.setItem("ovis:settings", JSON.stringify({ theme: "dark", darkTheme: "codex", lightTheme: "amber" })); });
    await open("/pane/log/terminal");
    const terminal = page.getByRole("group", { name: "Terminal keys" }), own = page;
    await see(terminal);
    const other = await page.context().newPage();
    await other.goto(new URL("/settings/terminal", page.url()).href);
    await sheet(other).getByRole("link", { name: "Edit key bar" }).click();
    await see(sheet(other).getByRole("heading", { name: "Key bar", exact: true }));
    await until(() => sheet(other).getByRole("link", { name: "Back to settings" }).evaluate((one) => one === document.activeElement));
    // the editor is a part of its own, and may come a moment after its page
    await see(preview(other));
    deepEqual(await bar(other), LEAN);
    await chip(other, "Function keys", "Home").tap();
    deepEqual(await bar(other), [...LEAN, "Home"]);
    equal(await chip(other, "Function keys", "Home").getAttribute("aria-pressed"), "true");
    await see(terminal.locator('[data-key*="Home"]'));
    const { "key-bar": stored, settings, ...rest } = await kept(other) as { "key-bar": { items: { type: string; key?: string }[] }; settings: Record<string, unknown> };
    deepEqual({ ...stored, items: stored.items.length }, { items: 11, custom: null, history: true, controls: true, send: true, inputLine: true });
    deepEqual(rest, { "key-bar-own": [], "key-bar-revision": 1, "key-bar-send": true, "key-bar-input-line": true, "key-bar-custom-style": "lean" });
    // an older tab reads the plain keys there, and changes them only there
    deepEqual(settings["keyBarItems"], stored.items.filter(({ type }) => type === "key" || type === "modifier"));
    await keyIn(other, "Tab").tap();
    await says(other, "Tab · 5/11");
    await press(other, "Move Tab left");
    deepEqual(await bar(other), ["Ctrl", "Escape", "Input line", "Tab", "Arrow pad", ...LEAN.slice(5), "Home"]);
    await press(other, "Remove Tab");
    await until(() => keyIn(other, "Arrow pad").evaluate((one) => one === document.activeElement));
    await gone(terminal.locator('[data-key*="Tab"]'));
    await press(other, "Undo"); await press(other, "Undo"); await press(other, "Undo");
    deepEqual(await bar(other), LEAN);
    await gone(terminal.locator('[data-key*="Home"]'));
    equal(await sheet(other).getByRole("button", { name: "Undo" }).getAttribute("aria-disabled"), "true");
    // what is always there is no key to move
    await preview(other).getByRole("button", { name: "Keyboard" }).tap();
    await says(other, "The keyboard key stays at the left end.");
    // its switches come behind the keys, and are found
    await sheet(other).getByRole("switch", { name: "Hide the key bar in the input line" }).tap();
    equal(await other.evaluate(() => localStorage.getItem("ovis:terminal-fold-key-bar")), "true");
    await sheet(other).getByRole("link", { name: "Back to settings" }).tap();
    await until(() => sheet(other).getByRole("link", { name: "Edit key bar" }).evaluate((one) => one === document.activeElement));
    await sheet(other).getByRole("button", { name: "Restore defaults: Keys on the bar" }).tap();
    equal(await other.evaluate(() => localStorage.getItem("ovis:terminal-fold-key-bar")), "false");
    await other.close();
    await see(own.getByRole("group", { name: "Terminal keys" }));
  } },

  "a mouse drags a key onto the bar, to another place in it and off it again, and Escape puts it back": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open(EDITOR);
    await see(preview(page));
    const to = async (key: Locator, x: number, y: number): Promise<void> => { const [fromX, fromY] = await settled(key); await page.mouse.move(fromX, fromY); await page.mouse.down(); /* up first: sideways it pulls the row along */ await page.mouse.move(fromX, fromY - 12, { steps: 3 }); await page.mouse.move(x, y, { steps: 8 }); await page.waitForTimeout(60); };
    const [tabX, tabY] = await settled(keyIn(page, "Tab"));
    await to(chip(page, "Basic keys", "Enter"), tabX - 2, tabY);
    await page.mouse.up();
    await until(async () => (await bar(page)).length === 11);
    deepEqual(await bar(page), plus(4, "Enter"));
    // the click of the release chose nothing and took nothing off
    equal(await chip(page, "Basic keys", "Enter").getAttribute("aria-pressed"), "true");
    const [ctrlX, ctrlY] = await settled(keyIn(page, "Ctrl"));
    await to(keyIn(page, "Enter"), ctrlX - 20, ctrlY);
    await page.mouse.up();
    await until(async () => (await bar(page))[0] === "Enter");
    deepEqual(await bar(page), ["Enter", ...LEAN]);
    await to(keyIn(page, "Enter"), 700, 300);
    await see(preview(page).getByText("Drop here to take it off the bar"));
    await page.keyboard.press("Escape");
    await gone(preview(page).getByText("Drop here to take it off the bar"));
    await page.mouse.up();
    deepEqual(await bar(page), ["Enter", ...LEAN]);
    // and the settings are still there
    await to(keyIn(page, "Enter"), 700, 300);
    await page.mouse.up();
    await until(async () => (await bar(page)).length === 10);
    deepEqual(await bar(page), LEAN);
    equal(await page.locator("body > [aria-hidden=true].fixed").count(), 0);
  } },

  "a finger that rests on a key carries it, and one that moves at once does not": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open(EDITOR);
    await see(preview(page));
    const esc = await settled(chip(page, "Basic keys", "Enter")), [x, y] = await settled(keyIn(page, "Escape")), way: Record<number, [number, number]>[] = [...Array.from({ length: 20 }, () => ({ 1: esc })), ...Array.from({ length: 8 }, (_, step) => ({ 1: [esc[0] + (x - esc[0]) * (step + 1) / 8, esc[1] + (y - esc[1]) * (step + 1) / 8] as [number, number] })), { 1: [x, y] }];
    await fingers(page, Array.from({ length: 8 }, (_, step) => ({ 1: [esc[0], esc[1] - step * 8] })), 25);
    deepEqual(await bar(page), LEAN);
    await fingers(page, way, 25);
    await until(async () => (await bar(page)).length === 11);
    ok([1, 2].includes((await bar(page)).indexOf("Enter")), (await bar(page)).join());
    await see(sheet(page));
  } },

  "what was changed of the key bar stays as the window gets as narrow as a phone and wide again, and Back leads to the settings": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/settings/terminal");
    await sheet(page).getByRole("link", { name: "Edit key bar" }).click();
    await see(preview(page));
    await chip(page, "Function keys", "Home").click();
    await until(async () => (await bar(page)).includes("Home"));
    const now = await bar(page);
    for (const width of [390, 1300, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await see(preview(page));
      deepEqual(await bar(page), now);
      // nothing of it is cut off at the side
      ok(await sheet(page).evaluate((all) => all.scrollWidth <= all.clientWidth + 1), `wider than the ${width} px it has`);
    }
    await page.goBack();
    await see(sheet(page).getByRole("link", { name: "Edit key bar" }));
    equal(new URL(page.url()).pathname, "/settings/terminal");
    await sheet(page).getByRole("link", { name: "Edit key bar" }).click();
    await see(preview(page));
    deepEqual(await bar(page), now);
  } },

  "the keyboard walks along the key bar, moves its keys and takes them off": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open(EDITOR);
    await see(preview(page));
    const at = (name: string) => until(() => keyIn(page, name).evaluate((one) => one === document.activeElement));
    equal(await preview(page).locator("[data-key][tabindex='0']").count(), 1);
    await keyIn(page, "Ctrl").focus();
    await page.keyboard.press("ArrowRight"); await at("Escape"); await says(page, "Esc · 2/10");
    await page.keyboard.press("Shift+ArrowRight"); await at("Escape");
    deepEqual((await bar(page)).slice(0, 4), ["Ctrl", "Input line", "Escape", "Arrow pad"]);
    await page.keyboard.press("Delete"); await at("Arrow pad");
    deepEqual(await bar(page), ["Ctrl", ...LEAN.slice(2)]);
    await press(page, "Restore defaults");
    deepEqual(await bar(page), LEAN);
    // the bar that was made is the one that Custom brings back
    await sheet(page).getByRole("link", { name: "Back to settings" }).click();
    const layout = sheet(page).getByRole("radiogroup", { name: "Key bar layout" }), chosen = (name: string) => see(layout.getByRole("radio", { name, checked: true }));
    await chosen("Lean");
    await layout.getByRole("radio", { name: "Custom" }).click();
    await chosen("Custom");
    equal((await kept(page) as { "key-bar": { items: unknown[] } })["key-bar"].items.length, 9);
    await layout.getByRole("radio", { name: "Basic" }).click();
    await chosen("Basic");
    await sheet(page).getByRole("button", { name: "Restore defaults: Key bar layout" }).click();
    await chosen("Lean");
  } },

  "whoever made no bar yet makes one where they choose Custom": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/settings/terminal");
    await sheet(page).getByRole("radiogroup", { name: "Key bar layout" }).getByRole("radio", { name: "Custom" }).click();
    await see(sheet(page).getByRole("heading", { name: "Key bar", exact: true }));
    await see(preview(page));
    // back leads where one came from, and out of the settings from there
    await page.goBack();
    await see(sheet(page).getByRole("link", { name: "Edit key bar" }));
    // also from what the search has found, which it ends
    const search = sheet(page).getByRole("searchbox", { name: "Search settings" }), back = sheet(page).getByRole("link", { name: "Back to settings" }), layout = sheet(page).getByRole("radiogroup", { name: "Key bar layout" });
    await search.fill("layout");
    await see(layout);
    equal(await sheet(page).getByRole("link", { name: "Edit key bar" }).count(), 0);
    await layout.getByRole("radio", { name: "Custom" }).click();
    await see(preview(page));
    equal(await search.inputValue(), "");
    await until(() => back.evaluate((one) => one === document.activeElement));
    await back.click();
    await search.fill("key bar");
    await sheet(page).getByRole("link", { name: "Edit key bar" }).click();
    await see(preview(page));
    equal(await search.inputValue(), "");
  } },

  "a key stays on the bar until the page is closed where the browser has no room to keep it as today's client does": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { if (!localStorage.getItem("ovis:settings")) localStorage.setItem("ovis:settings", JSON.stringify({ theme: "dark" })); });
    await open(EDITOR);
    await chip(page, "Basic keys", "Enter").click();
    await until(async () => (await bar(page)).length === 11);
    await page.evaluate("{ const set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (key === 'ovis:settings') throw new DOMException('', 'QuotaExceededError'); set.call(this, key, value); }; }");
    await chip(page, "Basic keys", "Shift Tab").click();
    await until(async () => (await bar(page)).length === 12);
    await press(page, "Undo");
    deepEqual((await bar(page)).length, 11);
    await press(page, "Undo");
    deepEqual(await bar(page), LEAN);
  } },

  "somebody makes keys of their own, gives them names and deletes them": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open(EDITOR);
    await press(page, "New key");
    const form = sheet(page).locator("form"), add = (name: string) => form.getByRole("button", { name, exact: true });
    ok(await add("Add text key").isDisabled());
    await form.getByLabel("Text to type").fill("git status");
    await form.getByLabel("Key name (optional)").fill("st");
    await add("Add text key").click();
    await gone(form);
    deepEqual(await bar(page), [...LEAN, "st"]);
    await see(chip(page, "My keys", "st"));
    await press(page, "New key");
    await form.getByLabel("Text to type").fill("git status");
    ok(await add("Already added").isDisabled());
    await form.getByRole("radio", { name: "Custom combination" }).click();
    await form.getByRole("button", { name: "Ctrl", exact: true }).click();
    await form.getByRole("combobox", { name: "Base key" }).click();
    await page.getByRole("option", { name: "Single character" }).click();
    await see(form.getByText("Enter one character."));
    await form.getByLabel("Character", { exact: true }).fill("b");
    await see(form.getByText("Ctrl+b", { exact: true }));
    await add("Then another key").click();
    await form.getByLabel("Character", { exact: true }).fill("c");
    await see(form.getByText("Ctrl+b, c", { exact: true }));
    await add("Add combination").click();
    deepEqual(await bar(page), [...LEAN, "st", "Ctrl+b, c"]);
    deepEqual((await kept(page))["key-bar-own"], [{ type: "text", text: "git status", enter: true, label: "st" }, { type: "steps", steps: [{ key: "b", modifiers: { ctrl: true, alt: false, shift: false } }, { key: "c", modifiers: { ctrl: false, alt: false, shift: false } }] }]);
    // off the bar it is still one of theirs, until they delete it
    await chip(page, "My keys", "st").click();
    deepEqual(await bar(page), [...LEAN, "Ctrl+b, c"]);
    await press(page, "Delete the key st");
    await gone(chip(page, "My keys", "st"));
    // the bar is theirs now, and looks as they choose
    const looks = sheet(page).getByRole("group", { name: "Bar style" });
    equal(await looks.getByRole("button", { name: "Lean" }).getAttribute("aria-pressed"), "true");
    await looks.getByRole("button", { name: "Basic" }).click();
    const look = async (): Promise<unknown> => (await kept(page))["key-bar-custom-style"];
    equal(await look(), "full");
    // it looks so again once it is back, and one chosen since for the same bar stays
    await press(page, "Restore defaults");
    deepEqual(await bar(page), LEAN);
    await press(page, "Undo");
    deepEqual(await bar(page), [...LEAN, "Ctrl+b, c"]);
    equal(await look(), "full");
    await looks.getByRole("button", { name: "Lean" }).click();
    await press(page, "Undo");
    deepEqual(await bar(page), [...LEAN, "Ctrl+b, c"]);
    equal(await look(), "lean");
    // what another window makes of the bar is not undone here
    const other = await page.context().newPage();
    await other.goto(new URL(EDITOR, page.url()).href);
    await chip(other, "Basic keys", "Enter").click();
    await other.close();
    await see(keyIn(page, "Enter"));
    equal(await sheet(page).getByRole("button", { name: "Undo" }).getAttribute("aria-disabled"), "true");
  } },
};
