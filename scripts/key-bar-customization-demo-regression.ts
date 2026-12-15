import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { appFaces } from "./app-faces.ts";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";
import { openSettingsPage } from "./settings-page.ts";
import { sheetEntryLeft } from "./sheets-settled.ts";
import { shownRows } from "./shown-rows.ts";
import { keyBarItemId, type KeyBarItem } from "../apps/web/src/lib/keyBar.ts";

// Editing and typing stay in this disposable, loopback-only app; no herdr session or user
// terminal is opened.
const repo = join(import.meta.dir, "..");
const evidence = process.env.UI_EVIDENCE_DIR;
const SETTINGS_KEY = "ovis:settings";
// a bar from before the Input line switch and Paste were its keys has them first, its keys follow, with the keyboard
// control pinned at the start (Attach files shows only once its setting is on)
const withControls = (keys: readonly string[]): string[] => ["keyboard", "direct", "paste", ...keys];
const MIGRATED_ITEMS = ["Escape", "Tab", "BackTab", "Control", "Alt", "Shift", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "ctrl-c", "ctrl-d", "ctrl-z", "pipe", "tilde", "slash"];
const MIGRATED_KEYS = withControls(MIGRATED_ITEMS);
// Restore defaults brings Lean, Paste and Send last (Send pinned right); Lean and Basic have no Input line switch while typing goes straight in
const DEFAULT_KEY_BAR_KEYS = ["keyboard", "Control", "Escape", "Tab", "panel:arrows", "panel:replies", "panel:history", "paste", "send"];
const BASIC_KEY_BAR_KEYS = ["keyboard", "paste", "Escape", "Tab", "ctrl-c", "Control", "Alt", "Shift", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "panel:history", "send"];

interface InputFrame { type: "input" | "keys"; pane_id: string; text?: string; keys?: string[] }
const framesOf = (page: Page): Promise<InputFrame[]> => page.evaluate(() => (window as unknown as { keyBarFrames: InputFrame[] }).keyBarFrames);
const keysOf = (page: Page): Promise<string[]> => page.locator(".key-bar-row [data-key], .key-bar-pinned [data-key]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-key")!));
const settingsOf = (page: Page): Promise<Record<string, unknown>> => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), SETTINGS_KEY);
const settled = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const settingsScrolls = new WeakMap<Page, number>();
let capturedSettings = false;
let capturedDetail = false;

const ready = async (page: Page): Promise<void> => {
  await page.locator(".conn-live").waitFor({ state: "attached" });
  await page.locator(".key-bar").waitFor();
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('.key-bar [data-key="keyboard"]')?.disabled === false);
};
const openMainSettings = async (page: Page): Promise<Locator> => {
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  await page.keyboard.press(`${mac ? "Meta" : "Control"}+Shift+Comma`);
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog.waitFor();
  await openSettingsPage(page, "Terminal");
  assert.equal(await dialog.locator(".key-bar-settings").count(), 0, "the Terminal page keeps the key-bar editor behind its compact row");
  return dialog;
};
const openSettings = async (page: Page): Promise<Locator> => {
  const main = await openMainSettings(page);
  const edit = main.getByRole("button", { name: "Edit key bar", exact: true });
  await edit.scrollIntoViewIfNeeded();
  if (evidence && !capturedSettings) {
    mkdirSync(evidence, { recursive: true });
    await settled(page);
    await page.screenshot({ path: join(evidence, "compact-settings-key-bar-phone.png") });
    capturedSettings = true;
  }
  settingsScrolls.set(page, await main.locator(".settings-body").evaluate((node) => node.scrollTop));
  await edit.tap();
  const detail = page.getByRole("dialog", { name: "Key bar", exact: true });
  await detail.locator(".key-bar-settings").waitFor();
  if (evidence && !capturedDetail) {
    await settled(page);
    await page.screenshot({ path: join(evidence, "key-bar-detail-phone.png") });
    capturedDetail = true;
  }
  return detail;
};
const returnedToSettings = async (page: Page): Promise<Locator> => {
  const main = page.getByRole("dialog", { name: "Settings", exact: true });
  await main.waitFor();
  assert.equal(await main.locator(".key-bar-settings").count(), 0);
  const edit = main.getByRole("button", { name: "Edit key bar", exact: true });
  await page.waitForFunction((scroll) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>(".settings-dialog button")].find((node) => node.textContent?.trim() === "Edit key bar");
    const body = document.querySelector(".settings-body");
    return button !== undefined && document.activeElement === button && body !== null && Math.abs(body.scrollTop - scroll) <= 1;
  }, settingsScrolls.get(page)!, { timeout: 5_000 });
  return edit;
};
const closeSettings = async (page: Page, dialog: Locator): Promise<void> => {
  await dialog.getByRole("button", { name: "Close settings", exact: true }).tap();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("dialog", { name: "Settings", exact: true }).count(), 0, "Close settings closes the whole dialog rather than only returning from the detail");
  await ready(page);
};
const expectFrame = async (page: Page, press: () => Promise<unknown>, expected: Omit<InputFrame, "pane_id">): Promise<void> => {
  const before = (await framesOf(page)).length;
  await press();
  await page.waitForFunction((count) => (window as unknown as { keyBarFrames: InputFrame[] }).keyBarFrames.length > count, before, { timeout: 5_000 });
  assert.deepEqual((await framesOf(page)).slice(before), [{ pane_id: panes.api, ...expected }]);
};
const chip = (editor: Locator, name: string): Locator => editor.locator(`[data-palette-key][aria-label="${name}"]`);
const openCombination = async (editor: Locator): Promise<Locator> => {
  const form = editor.locator(".key-bar-new-key");
  if (await form.count() === 0) await editor.getByRole("button", { name: "New key", exact: true }).tap();
  await form.getByRole("button", { name: "Custom combination", exact: true }).tap();
  return form;
};
const setCharacter = async (form: Locator, character: string, wanted: string[]): Promise<void> => {
  await form.getByRole("combobox", { name: "Base key", exact: true }).selectOption("character");
  await form.getByRole("textbox", { name: "Character", exact: true }).fill(character);
  const modifiers = form.getByRole("group", { name: "Combination modifiers", exact: true });
  for (const name of ["Ctrl", "Alt", "Shift"]) {
    const button = modifiers.getByRole("button", { name, exact: true });
    if ((await button.getAttribute("aria-pressed") === "true") !== wanted.includes(name)) await button.tap();
  }
};
const addCharacter = async (editor: Locator, character: string, wanted: string[]): Promise<void> => {
  const form = await openCombination(editor);
  await setCharacter(form, character, wanted);
  await form.getByRole("button", { name: "Add combination", exact: true }).tap();
  await form.waitFor({ state: "detached" });
};
// a press on a key of the bar the editor draws picks it; the tool beside its name then moves it
const moveLeft = async (editor: Locator, dataKey: string, name: string): Promise<void> => {
  await editor.locator(`.key-bar-editor-phone [data-key='${dataKey}']`).tap();
  await editor.getByRole("button", { name: `Move ${name} left`, exact: true }).tap();
};

async function checkDragging(page: Page): Promise<void> {
  const original = await settingsOf(page);
  let dialog = await openSettings(page);
  // the saved bar and the bar the editor draws, each key by the name the bar gives its button
  const savedKeys = async (): Promise<string[]> => {
    const items = (await settingsOf(page)).keyBarItems as KeyBarItem[] | undefined;
    assert.ok(Array.isArray(items), "the layout is saved as an ordered array");
    return items.map((item) => item.type === "modifier" ? { ctrl: "Control", alt: "Alt", shift: "Shift" }[item.modifier] : item.type === "key" ? item.key : keyBarItemId(item));
  };
  const row = (): Locator => dialog.locator(".key-bar-editor-phone .key-bar-row");
  // the drags below move the keys; the Input line switch, Paste and Attach files the migration put first stay where they are
  const barKeys = (): Locator => row().locator(":scope > .key:not([data-key='direct']):not([data-key='paste']):not([data-key='attach'])");
  const barKey = (index: number): Locator => barKeys().nth(index);
  const shownKeys = (): Promise<string[]> => barKeys().evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-key")!));
  const before = [...MIGRATED_ITEMS];
  assert.deepEqual(await shownKeys(), before, "the editor draws the bar the terminal has");
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", point?: { x: number; y: number }): Promise<unknown> =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
  const center = async (node: Locator): Promise<{ x: number; y: number }> => {
    const box = await node.boundingBox();
    assert.ok(box, "the gesture target is visible");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  // a finger lifts a key by holding still: the editor says so once the key is up
  const lifted = (): Promise<unknown> => page.waitForFunction(() => document.querySelector(".key-bar-editor")?.hasAttribute("data-dragging") === true, undefined, { timeout: 5_000 });
  const putDown = (): Promise<unknown> => page.waitForFunction(() => document.querySelector(".key-bar-editor")?.hasAttribute("data-dragging") === false && document.querySelector(".key-bar-editor-ghost") === null);
  const slide = async (from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> => {
    for (let step = 1; step <= 10; step++) {
      await touch("touchMove", { x: from.x + (to.x - from.x) * step / 10, y: from.y + (to.y - from.y) * step / 10 });
      await settled(page);
    }
  };
  const trackSaves = (): Promise<void> => page.evaluate((key) => {
    const originalSet = Storage.prototype.setItem;
    const recorder = window as unknown as { keyBarSettingsWrites: number };
    recorder.keyBarSettingsWrites = 0;
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && name === key) recorder.keyBarSettingsWrites++;
      originalSet.call(this, name, value);
    };
  }, SETTINGS_KEY);
  const saves = (): Promise<number> => page.evaluate(() => {
    const recorder = window as unknown as { keyBarSettingsWrites: number };
    return recorder.keyBarSettingsWrites;
  });
  try {
    await trackSaves();
    assert.equal(await row().evaluate((node) => node.scrollWidth > node.clientWidth), true, "the migrated bar is wider than the phone, so its row scrolls");
    await row().evaluate((node) => { node.scrollLeft = node.scrollWidth; });
    const last = await center(barKey(before.length - 1));
    if (evidence) await page.screenshot({ path: join(evidence, "key-bar-drag-before-phone.png") });
    const framesBefore = await framesOf(page);
    await touch("touchStart", last);
    await lifted();
    const rowBox = await row().boundingBox();
    assert.ok(rowBox);
    // held at the row's left edge, the row scrolls under the finger to its start
    const edge = { x: rowBox.x + 6, y: last.y };
    await slide(last, edge);
    await page.waitForFunction(() => document.querySelector(".key-bar-editor-phone .key-bar-row")!.scrollLeft === 0, undefined, { timeout: 10_000 });
    assert.equal(await saves(), 0, "holding and edge scrolling do not save intermediate orders");
    assert.deepEqual(await shownKeys(), before, "no key changes place in the bar until release");
    if (evidence) await page.screenshot({ path: join(evidence, "key-bar-drag-during-phone.png") });
    await touch("touchEnd");
    await putDown();
    const expected = [before.at(-1)!, ...before.slice(0, -1)];
    assert.deepEqual(await shownKeys(), expected, "a long press moves the last key to the first slot");
    assert.deepEqual(await savedKeys(), expected, "the exact order drawn is saved");
    assert.equal(await saves(), 1, "one release saves once, not once per crossed key");
    assert.deepEqual(await framesOf(page), framesBefore, "editing the layout never types into a terminal");
    if (evidence) await page.screenshot({ path: join(evidence, "key-bar-drag-after-phone.png") });
    await closeSettings(page, dialog);
    const terminalOrder = await keysOf(page);
    // let go at the row's left edge, the key lands before the Input line switch and Paste too (still after the pinned keyboard control)
    assert.deepEqual(terminalOrder, ["keyboard", MIGRATED_ITEMS.at(-1)!, "direct", "paste", ...MIGRATED_ITEMS.slice(0, -1)]);
    await page.reload();
    await ready(page);
    assert.deepEqual(await keysOf(page), terminalOrder, "the dragged order persists through reload");
    dialog = await openSettings(page);
    assert.deepEqual(await shownKeys(), expected);
    await trackSaves();
    const saved = (await settingsOf(page)).keyBarItems;

    let start = await center(barKey(0));
    let target = await center(barKey(2));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    // the bar's row runs past its end, so a mouse lifts its key as a finger does: by holding still
    await lifted();
    await page.mouse.move(target.x, target.y, { steps: 8 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await putDown();
    assert.equal(await dialog.isVisible(), true, "Escape cancels the drag, not the key-bar detail");
    assert.deepEqual((await settingsOf(page)).keyBarItems, saved);
    assert.equal(await saves(), 0, "Escape does not persist an intermediate order");

    await touch("touchStart", start);
    await lifted();
    await touch("touchMove", target);
    await touch("touchCancel");
    await putDown();
    assert.deepEqual((await settingsOf(page)).keyBarItems, saved);
    assert.equal(await saves(), 0, "a cancelled touch restores without saving");
    await touch("touchStart", start);
    await lifted();
    await touch("touchEnd");
    await putDown();
    assert.equal(await saves(), 0, "releasing in the original slot does not save");
    // held by its edge and let go there, beside a wider and a narrower neighbour: still its own slot
    for (const index of [1, 2]) {
      await barKey(index).evaluate((node) => node.scrollIntoView({ inline: "center", block: "nearest" }));
      const held = await barKey(index).boundingBox();
      assert.ok(held);
      for (const x of [held.x + 3, held.x + held.width - 3]) {
        await touch("touchStart", { x, y: start.y });
        await lifted();
        await touch("touchEnd");
        await putDown();
      }
    }
    await row().evaluate((node) => { node.scrollLeft = 0; });
    assert.equal(await saves(), 0, "a key held by its edge and let go where it was does not move");
    // Escape puts a palette key back, and the mouse's release on that same key adds nothing
    const f6 = dialog.locator('[data-palette-key][aria-label="F6"]');
    await f6.scrollIntoViewIfNeeded();
    const onF6 = await center(f6);
    await page.mouse.move(onF6.x - 6, onF6.y);
    await page.mouse.down();
    await page.mouse.move(onF6.x + 6, onF6.y, { steps: 4 });
    await lifted();
    await page.keyboard.press("Escape");
    await putDown();
    await page.mouse.up();
    await settled(page);
    assert.equal(await f6.getAttribute("aria-pressed"), "false", "the release after Escape is no tap on the key");
    assert.equal(await saves(), 0, "a drag put back with Escape saves nothing");
    await dialog.locator(".key-bar-editor-palette").evaluate((node) => { node.scrollTop = 0; });

    const rowRect = await row().boundingBox();
    assert.ok(rowRect);
    const swipe = { x: rowRect.x + rowRect.width - 16, y: rowRect.y + rowRect.height / 2 };
    await touch("touchStart", swipe);
    await slide(swipe, { x: swipe.x - 160, y: swipe.y });
    await touch("touchEnd");
    await page.waitForFunction(() => document.querySelector(".key-bar-editor-phone .key-bar-row")!.scrollLeft > 0);
    assert.deepEqual((await settingsOf(page)).keyBarItems, saved, "a swipe along the bar scrolls it without moving a key");
    const chip = await center(dialog.locator("[data-palette-key]").nth(2));
    await touch("touchStart", chip);
    await slide(chip, { x: chip.x, y: chip.y - 120 });
    await touch("touchEnd");
    await page.waitForFunction(() => document.querySelector(".key-bar-editor-palette")!.scrollTop > 0);
    assert.deepEqual((await settingsOf(page)).keyBarItems, saved, "a swipe over the palette scrolls it without adding a key");
    assert.equal(await saves(), 0, "native scrolling does not save");
    await dialog.locator(".key-bar-editor-palette").evaluate((node) => { node.scrollTop = 0; });
    await row().evaluate((node) => { node.scrollLeft = 0; });

    // a mouse's sideways drag over the bar scrolls it as a swipe does: it lifts no key and picks none
    const dragged = { x: rowRect.x + rowRect.width - 16, y: rowRect.y + rowRect.height / 2 };
    await page.mouse.move(dragged.x, dragged.y);
    await page.mouse.down();
    await page.mouse.move(dragged.x - 160, dragged.y, { steps: 8 });
    await page.waitForFunction(() => document.querySelector(".key-bar-editor-phone .key-bar-row")!.scrollLeft > 0);
    assert.equal(await page.locator(".key-bar-editor-ghost").count(), 0, "a sideways mouse drag lifts no key");
    await page.mouse.up();
    await settled(page);
    assert.equal(await dialog.locator(".key-bar-editor-phone .key.is-picked").count(), 0, "the release of a drag that scrolled the bar picks no key");
    // and its wheel turns the row sideways
    await row().evaluate((node) => { node.scrollLeft = 0; });
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => document.querySelector(".key-bar-editor-phone .key-bar-row")!.scrollLeft > 0);
    assert.deepEqual((await settingsOf(page)).keyBarItems, saved, "a mouse that scrolls the bar moves no key");
    assert.equal(await saves(), 0, "scrolling with a mouse does not save");
    await row().evaluate((node) => { node.scrollLeft = 0; });

    start = await center(barKey(0));
    const third = await barKey(2).boundingBox();
    assert.ok(third);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await lifted();
    // a key passes a neighbour when its middle passes the middle of that neighbour's place
    await page.mouse.move(third.x + third.width / 2 + 4, start.y, { steps: 8 });
    await page.mouse.up();
    await putDown();
    const mouseOrder = [expected[1]!, expected[2]!, expected[0]!, ...expected.slice(3)];
    assert.deepEqual(await savedKeys(), mouseOrder, "a mouse moves a key it held still on");
    assert.equal(await saves(), 1);

    // from the palette down to the bar: the sheet stays where it is, and the key lands where it is dropped
    const f5 = dialog.locator('[data-palette-key][aria-label="F5"]');
    await f5.scrollIntoViewIfNeeded();
    start = await center(f5);
    const first = await barKey(0).boundingBox();
    assert.ok(first);
    const sheetBefore = await dialog.boundingBox();
    assert.ok(sheetBefore);
    await touch("touchStart", start);
    await lifted();
    await slide(start, { x: first.x + first.width + 2, y: first.y + first.height / 2 });
    const sheetDuring = await dialog.boundingBox();
    assert.ok(sheetDuring);
    assert.ok(Math.abs(sheetDuring.y - sheetBefore.y) < 1, "dragging a key down to the bar never drags the Settings sheet");
    await touch("touchEnd");
    await putDown();
    const added = [mouseOrder[0]!, "F5", ...mouseOrder.slice(1)];
    assert.equal(await dialog.isVisible(), true, "a downward drag does not dismiss Settings");
    assert.deepEqual(await savedKeys(), added, "a key dragged from the palette is added at the spot it is dropped on");
    assert.equal(await f5.getAttribute("aria-pressed"), "true");
    assert.equal(await saves(), 2);

    // off the bar: the key is taken off
    start = await center(barKey(1));
    await touch("touchStart", start);
    await lifted();
    await slide(start, { x: start.x, y: start.y - 260 });
    await dialog.locator(".key-bar-editor-drop[data-active]").waitFor();
    await touch("touchEnd");
    await putDown();
    assert.deepEqual(await savedKeys(), mouseOrder, "a key dragged off the bar is taken off it");
    assert.equal(await saves(), 3, "each completed drag saves once");

    await dialog.locator('.key-bar-editor-phone [data-key="keyboard"]').tap();
    assert.match(await dialog.locator(".key-bar-editor-status").textContent() ?? "", /stays at the left end/, "the keyboard key says why it cannot be moved");
    await dialog.locator('.key-bar-editor-phone [data-key="paste"]').tap();
    assert.match(await dialog.locator(".key-bar-editor-status").textContent() ?? "", /^Paste · \d+\/\d+$/, "Paste is picked like any key of the bar");
    assert.equal(await saves(), 3, "a press in the editor's bar changes nothing");
    assert.deepEqual(await framesOf(page), framesBefore, "the bar drawn in the editor types nothing");
    console.log("PASS long-press drag last-to-first with edge scrolling, one save on release, reload persistence, Escape/touchcancel/no-op cancellation, swipes, mouse drags and a wheel that scroll, mouse reorder, palette-to-bar add, drag off to remove, a pinned key that says why and Paste picked like a key");
  } finally { await cdp.detach(); }
  await page.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), { key: SETTINGS_KEY, value: original });
  await page.reload();
  await ready(page);
}

// The demo replaces WebSocket itself, so install the recorder after it and before the app.
// Record input only: output ACKs and resize frames must not race the input assertions.
const record = `<script>(() => {
  const Demo = window.WebSocket;
  window.keyBarFrames = [];
  window.WebSocket = function (url, protocols) {
    const socket = new Demo(url, protocols);
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      const frame = JSON.parse(String(raw));
      if (frame.type === "input" || frame.type === "keys") window.keyBarFrames.push(frame);
      send(raw);
    };
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) Object.defineProperty(window.WebSocket, name, { value: Demo[name] });
})();</script>`;

await withDemoBrowser({ tempPrefix: "herdr-key-bar-demo-", afterTransport: `\n    ${record}` }, async ({ newContext, baseUrl }) => {
  const context = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await context.addInitScript(({ pane, key }) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify({
        language: "en", terminalInputMode: "direct",
        keyBarExtras: ["alt", "shift-tab", "home-end", "page-up-down", "ctrl-d", "ctrl-z", "pipe", "tilde", "slash"],
      }));
      localStorage.setItem(`ovis:view:${pane}`, "terminal");
    }, { pane: panes.api, key: SETTINGS_KEY });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.api)}`);
    await ready(page);
    await appFaces(page);
    assert.deepEqual(await keysOf(page), MIGRATED_KEYS, "old extras retain every fixed key, modifier and paired extra in their original order");
    await checkDragging(page);

    // a Custom bar is drawn in the style its two chips choose, in the editor and in the terminal alike
    const atScreenBottom = (): Promise<boolean[]> => page.locator(".key-bar").evaluateAll((bars) => bars.map((bar) => bar.classList.contains("is-at-screen-bottom")));
    const placed = await atScreenBottom();
    let styled = await openSettings(page);
    await styled.locator('.key-bar-editor-style[data-style="lean"]').tap();
    await styled.locator(".key-bar-editor-phone .key-bar.is-floating").waitFor();
    await closeSettings(page, styled);
    const terminalBars = (): Promise<boolean[]> => page.locator(".key-bar").evaluateAll((bars) => bars.map((bar) => bar.classList.contains("is-floating")));
    assert.deepEqual(await terminalBars(), [true], "the terminal draws a Custom bar in Lean's style as the rounded floating row");
    assert.deepEqual(await keysOf(page), MIGRATED_KEYS, "the style changes how the bar is drawn, and neither its keys nor their order: Paste stays beside the Input line switch, where its note shows");
    styled = await openSettings(page);
    await styled.locator('.key-bar-editor-style[data-style="full"]').tap();
    await styled.locator(".key-bar-editor-phone .key-bar:not(.is-floating)").waitFor();
    await closeSettings(page, styled);
    assert.deepEqual(await terminalBars(), [false], "Basic's style puts the bar back across the screen");
    assert.deepEqual(placed, [true], "the terminal's bar sits at the screen's bottom here, with the room that takes");
    assert.deepEqual(await atScreenBottom(), placed, "a bar that stops floating has that room again without a resize");
    assert.deepEqual(await keysOf(page), MIGRATED_KEYS);
    // the layouts as well: Lean floats, and Basic, back across the screen, has its room at the bottom again
    const chooseLayout = async (name: string): Promise<void> => {
      const main = await openMainSettings(page);
      await main.getByRole("group", { name: "Key bar layout", exact: true }).getByRole("button", { name, exact: true }).tap();
      await closeSettings(page, main);
    };
    await chooseLayout("Lean");
    assert.deepEqual(await terminalBars(), [true], "Lean floats");
    await chooseLayout("Basic");
    assert.deepEqual(await terminalBars(), [false]);
    assert.deepEqual(await atScreenBottom(), placed, "from Lean to Basic the bar has its room at the screen's bottom again without a resize");
    await chooseLayout("Custom");
    assert.deepEqual(await keysOf(page), MIGRATED_KEYS, "Custom brings the bar set aside back");
    assert.deepEqual(await atScreenBottom(), placed);
    console.log("PASS a Custom bar floats as Lean's does when its style says so, in the editor and in the terminal, and goes back with Basic's; a bar that stops floating, by its style or its layout, keeps its room at the screen's bottom");

    let dialog = await openSettings(page);
    let editor = dialog.locator(".key-bar-settings");
    await chip(editor, "Tab").tap();
    await chip(editor, "Backspace").tap();
    await chip(editor, "Delete").tap();
    await moveLeft(editor, "Backspace", "Backspace");
    await chip(editor, "Shift").tap();
    assert.equal(await chip(editor, "Shift").getAttribute("aria-pressed"), "false");
    await chip(editor, "Shift").tap();
    assert.equal(await chip(editor, "Shift").getAttribute("aria-pressed"), "true");

    let form = await openCombination(editor);
    await setCharacter(form, "ww", []);
    assert.equal(await form.locator('button[type="submit"]').isDisabled(), true, "a combination accepts one character");
    await addCharacter(editor, "w", ["Ctrl"]);
    form = await openCombination(editor);
    await setCharacter(form, "w", ["Ctrl"]);
    assert.equal(await form.locator('button[type="submit"]').isDisabled(), true, "duplicate combinations are refused");
    await addCharacter(editor, "+", ["Alt"]);
    await addCharacter(editor, " ", ["Shift"]);
    await addCharacter(editor, "q", []);
    await moveLeft(editor, 'key:"w":100', "Ctrl+w");
    const beforeBack = (await settingsOf(page)).keyBarItems;
    await dialog.getByRole("button", { name: "Back to settings", exact: true }).tap();
    let edit = await returnedToSettings(page);
    await edit.tap();
    dialog = page.getByRole("dialog", { name: "Key bar", exact: true });
    await dialog.locator(".key-bar-settings").waitFor();
    assert.deepEqual((await settingsOf(page)).keyBarItems, beforeBack, "Back keeps the edited layout when the detail is reopened");
    await chip(dialog, "Ctrl+w").waitFor();
    await page.keyboard.press("Escape");
    await returnedToSettings(page);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Settings", exact: true }).waitFor({ state: "hidden" });
    await ready(page);
    dialog = await openSettings(page);
    await chip(dialog, "Ctrl+w").waitFor();
    assert.deepEqual((await settingsOf(page)).keyBarItems, beforeBack, "Escape backs out of the detail without discarding the saved layout");
    console.log("PASS compact Settings opens the key-bar detail; Back and Escape restore the parent's scroll and focus without losing edits, and a second Escape closes Settings");
    await closeSettings(page, dialog);
    const editedKeys = await keysOf(page);
    assert.equal(editedKeys.includes("Tab"), false);
    assert.ok(editedKeys.includes("Backspace") && editedKeys.includes("Delete"));
    assert.ok(editedKeys.indexOf("Backspace") < editedKeys.indexOf("slash"), "move up changes the terminal's order");
    assert.ok(editedKeys.indexOf("Shift") > editedKeys.indexOf("Delete"), "a removed modifier can be added at the end");
    const saved = (await settingsOf(page)).keyBarItems;
    await page.reload();
    await ready(page);
    assert.deepEqual(await keysOf(page), editedKeys, "reload preserves additions, removals and order");
    assert.deepEqual((await settingsOf(page)).keyBarItems, saved);
    console.log("PASS legacy extras migrate to the full bar; keys, modifiers and combinations can be added, removed and reordered, and survive reload");

    const bar = page.locator(".key-bar");
    const input = page.locator(".xterm-helper-textarea");
    await input.focus();
    await bar.locator('[data-key="Control"]').tap();
    await expectFrame(page, () => bar.locator('[data-key="ArrowLeft"]').tap(), { type: "keys", keys: ["ctrl+left"] });
    await bar.locator('[data-key="Alt"]').tap();
    await bar.locator('[data-key="Shift"]').tap();
    for (const [name, chord] of [["Ctrl+w", "ctrl+w"], ["Alt++", "alt+plus"], ["Shift+Space", "shift+space"], ["q", "q"]]) {
      await expectFrame(page, () => bar.getByRole("button", { name: `Press ${name}`, exact: true }).tap(), { type: "keys", keys: [chord!] });
      assert.equal(await input.evaluate((node) => document.activeElement === node), true, "key taps preserve direct typing focus");
    }
    assert.equal(await bar.locator('[data-key="Control"]').getAttribute("aria-pressed"), "false", "Ctrl held for one key let go after Left");
    assert.equal(await bar.locator('[data-key="Alt"]').getAttribute("data-latch"), "once");
    await bar.locator('[data-key="Control"]').tap();
    await bar.locator('[data-key="Shift"]').tap();
    assert.equal(await bar.locator('[data-key="Shift"]').getAttribute("data-latch"), "locked");
    await bar.locator('[data-key="Shift"]').tap();
    assert.equal(await bar.locator('[data-key="Shift"]').getAttribute("aria-pressed"), "false");
    await expectFrame(page, () => bar.locator('[data-key="ctrl-d"]').tap(), { type: "keys", keys: ["ctrl+alt+d"] });
    await bar.locator('[data-key="Alt"]').tap();
    await expectFrame(page, () => bar.locator('[data-key="Delete"]').tap(), { type: "input", text: "\x1b[3;3~" });
    assert.equal(await bar.locator('[data-key="Alt"]').getAttribute("aria-pressed"), "false", "Alt held for one key let go after Delete");
    const beforePaste = (await framesOf(page)).length;
    await input.evaluate((node) => {
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "ㅍ", code: "KeyV", ctrlKey: true, bubbles: true, cancelable: true }));
      node.dispatchEvent(new KeyboardEvent("keyup", { key: "ㅍ", code: "KeyV", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await settled(page);
    assert.equal((await framesOf(page)).length, beforePaste, "native Ctrl+V stays a clipboard shortcut with a non-Latin layout");
    console.log("PASS ordinary keys inherit held modifiers; saved combinations override them, including plus and space, and clipboard shortcuts stay native");

    await bar.locator('[data-key="Alt"]').tap();
    assert.equal(await bar.locator('[data-key="Alt"]').getAttribute("aria-pressed"), "true");
    dialog = await openSettings(page);
    editor = dialog.locator(".key-bar-settings");
    await chip(editor, "Alt").tap();
    await closeSettings(page, dialog);
    assert.equal(await bar.locator('[data-key="Alt"]').count(), 0);
    await input.evaluate((node) => { (node as HTMLTextAreaElement).value = ""; });
    await input.focus();
    await settled(page);
    await input.focus();
    await expectFrame(page, () => input.press("z"), { type: "input", text: "z" });
    dialog = await openSettings(page);
    editor = dialog.locator(".key-bar-settings");
    await chip(editor, "Alt").tap();
    await closeSettings(page, dialog);
    assert.equal(await bar.locator('[data-key="Alt"]').getAttribute("aria-pressed"), "false");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "the phone page has no sideways overflow");
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      await appFaces(page);
      await page.screenshot({ path: join(evidence, "custom-key-bar-phone.png") });
    }
    console.log("PASS removing an armed modifier clears it and re-adding it does not restore the old hold");

    dialog = await openSettings(page);
    editor = dialog.locator(".key-bar-settings");
    const onBar = editor.locator('[data-palette-key][aria-pressed="true"]');
    while (await onBar.count()) await onBar.first().tap();
    // the Input line switch, Paste, Attach files and Send go with the rest: only the pinned keyboard control remains
    await page.waitForFunction(() => document.querySelectorAll(".key-bar-editor-phone .key-bar-row > .key").length === 0);
    await closeSettings(page, dialog);
    assert.deepEqual(await keysOf(page), ["keyboard"], "an empty list keeps only the pinned keyboard control");
    await page.reload();
    await ready(page);
    assert.deepEqual(await keysOf(page), ["keyboard"], "an intentionally empty list survives reload");
    dialog = await openSettings(page);
    await dialog.locator('.key-bar-settings [data-palette-key][aria-label="Input line"]').tap();
    await dialog.locator('.key-bar-settings [data-palette-key][aria-label="Send"]').tap();
    await closeSettings(page, dialog);
    assert.deepEqual(await keysOf(page), ["keyboard", "direct", "send"], "the Input line switch and Send come back from the palette");
    await bar.locator('[data-key="direct"]').tap();
    await page.getByRole("textbox", { name: "Terminal input line", exact: true }).waitFor();
    assert.deepEqual(await keysOf(page), ["keyboard", "direct"], "opening the input line hides the bar's duplicate Send key");
    await bar.locator('[data-key="direct"]').tap();
    await page.getByRole("textbox", { name: "Terminal input line", exact: true }).waitFor({ state: "hidden" });
    assert.deepEqual(await keysOf(page), ["keyboard", "direct", "send"], "closing the input line brings the pinned Send key back");
    dialog = await openSettings(page);
    await dialog.locator(".key-bar-settings").getByRole("button", { name: "Restore defaults", exact: true }).tap();
    await closeSettings(page, dialog);
    assert.deepEqual(await keysOf(page), DEFAULT_KEY_BAR_KEYS);
    // the checks that follow are of Basic's row: Ctrl+C on it, the bar across the screen's width, Shift and Enter
    const layouts = await openMainSettings(page);
    await layouts.getByRole("group", { name: "Key bar layout", exact: true }).getByRole("button", { name: "Basic", exact: true }).click();
    await closeSettings(page, layouts);
    assert.deepEqual(await keysOf(page), BASIC_KEY_BAR_KEYS);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await settled(page);
      const controlC = await page.evaluate(() => {
        const row = document.querySelector<HTMLElement>(".key-bar-row");
        const bar = row && getComputedStyle(row).display === "contents" ? row.closest<HTMLElement>(".key-bar") : row;
        const key = bar?.querySelector<HTMLElement>('[data-key="ctrl-c"]');
        if (!bar || !key) return null;
        bar.scrollLeft = 0;
        const barRect = bar.getBoundingClientRect();
        const keyRect = key.getBoundingClientRect();
        return {
          visibleAtStart: getComputedStyle(bar).display !== "none"
            && keyRect.left >= barRect.left
            && keyRect.right <= barRect.left + bar.clientWidth,
          scrollLeft: bar.scrollLeft,
        };
      });
      assert.deepEqual(controlC, { visibleAtStart: true, scrollLeft: 0 }, `Ctrl+C is visible without horizontal scrolling at ${width}px`);
      if (evidence && width === 390) {
        mkdirSync(evidence, { recursive: true });
        await appFaces(page);
        await page.screenshot({ path: join(evidence, "key-bar-defaults-390.png") });
      }
    }

    // Chromium on Linux has no safe-area inset: give the page's stylesheet a 34px home-indicator
    // inset.
    const inset = await context.newPage();
    await inset.route("**/*.css", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace(/env\(safe-area-inset-bottom(?:,\s*0px)?\)/g, "34px") });
    });
    await inset.goto(`${baseUrl}?pane=${encodeURIComponent(panes.api)}`);
    const barBox = (): Promise<{ bottom: number; paddingBottom: string; paddingLeft: string }> => inset.locator(".key-bar").evaluate((row) => {
      const style = getComputedStyle(row);
      return { bottom: row.getBoundingClientRect().bottom, paddingBottom: style.paddingBottom, paddingLeft: style.paddingLeft };
    });
    await inset.locator(".key-bar").waitFor();
    await inset.waitForFunction(() => document.querySelector(".key-bar")!.getBoundingClientRect().bottom >= innerHeight - 1);
    assert.deepEqual(await barBox().then(({ paddingBottom, paddingLeft }) => ({ paddingBottom, paddingLeft })), { paddingBottom: "26px", paddingLeft: "8px" }, "the bar at the bottom of the screen keeps room for the home indicator, less its own padding");
    await inset.evaluate(() => { document.querySelector(".key-bar")!.parentElement!.style.height = "700px"; });
    await inset.waitForFunction(() => document.querySelector(".key-bar")!.getBoundingClientRect().bottom < innerHeight - 1);
    await inset.waitForFunction(() => getComputedStyle(document.querySelector(".key-bar")!).paddingBottom === "0px", undefined, { timeout: 5_000 });
    assert.deepEqual(await barBox().then(({ paddingBottom, paddingLeft }) => ({ paddingBottom, paddingLeft })), { paddingBottom: "0px", paddingLeft: "8px" }, "a bar above the bottom of the screen has no home-indicator room");
    await inset.close();
    console.log("PASS only the bar at the bottom of the screen keeps home-indicator room, and every bar stands off the pane's edges");

    await page.setViewportSize({ width: 1280, height: 844 });
    await settled(page);
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    const openSidebarAction = async (): Promise<Locator> => {
      await page.keyboard.press("ControlOrMeta+Shift+k");
      await palette.waitFor({ timeout: 5_000 });
      await palette.getByRole("searchbox", { name: "Search panes and actions", exact: true }).fill("Toggle sidebar");
      const action = palette.getByRole("option").filter({ hasText: "Toggle sidebar" });
      await action.waitFor({ state: "visible", timeout: 5_000 });
      return action;
    };
    const closePalette = async (): Promise<void> => {
      await page.keyboard.press("Escape");
      await palette.waitFor({ state: "hidden", timeout: 5_000 });
      // a screen worked by touch: the palette held a history entry, and a reload asked for before the history is off it is dropped
      await sheetEntryLeft(page);
    };
    const modifierLabel = await page.evaluate(() => /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl");
    const expectSidebarHint = async (action: Locator, key: string): Promise<void> => {
      const hint = action.locator(".palette-shortcut");
      await hint.waitFor({ state: "visible", timeout: 5_000 });
      assert.equal(await hint.getAttribute("aria-label"), `${modifierLabel} + Shift + ${key}`);
      assert.deepEqual(await hint.locator("kbd").allTextContents(), [modifierLabel, "Shift", key]);
    };
    const openShortcutSettings = async (): Promise<Locator> => {
      await page.keyboard.press("ControlOrMeta+Shift+Comma");
      const settings = page.getByRole("dialog", { name: "Settings", exact: true });
      await settings.waitFor({ timeout: 5_000 });
      await openSettingsPage(page, "Shortcuts");
      return settings;
    };
    let action = await openSidebarAction();
    await expectSidebarHint(action, "B");
    await closePalette();

    dialog = await openShortcutSettings();
    let sidebarShortcut = dialog.getByRole("combobox", { name: "Toggle sidebar", exact: true });
    await sidebarShortcut.selectOption("x");
    await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key)!).shortcutOverrides["toggle-sidebar"] === "x", SETTINGS_KEY, { timeout: 5_000 });
    await closeSettings(page, dialog);
    action = await openSidebarAction();
    await expectSidebarHint(action, "X");
    await closePalette();
    await page.reload();
    await ready(page);
    const savedOverrides = (await settingsOf(page)).shortcutOverrides as Record<string, string | null>;
    assert.equal(savedOverrides["toggle-sidebar"], "x", "a shortcut rebinding survives reload");
    action = await openSidebarAction();
    await expectSidebarHint(action, "X");
    await closePalette();

    dialog = await openShortcutSettings();
    sidebarShortcut = dialog.getByRole("combobox", { name: "Toggle sidebar", exact: true });
    await sidebarShortcut.selectOption("off");
    await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key)!).shortcutOverrides["toggle-sidebar"] === null, SETTINGS_KEY, { timeout: 5_000 });
    await closeSettings(page, dialog);
    action = await openSidebarAction();
    assert.equal(await action.locator(".palette-shortcut").count(), 0, "disabling a shortcut removes its CommandPalette hint");
    await closePalette();

    dialog = await openShortcutSettings();
    sidebarShortcut = dialog.getByRole("combobox", { name: "Toggle sidebar", exact: true });
    await sidebarShortcut.selectOption("t");
    await dialog.getByRole("button", { name: "Restore defaults: Toggle sidebar", exact: true }).waitFor({ timeout: 5_000 });
    // the options carry no Reserved note: a key the browser may keep is said under its row once it is chosen
    await dialog.getByRole("status").filter({ hasText: /^Your browser or operating system may intercept / }).first().waitFor({ timeout: 5_000 });
    assert.equal(((await settingsOf(page)).shortcutOverrides as Record<string, string>)["toggle-sidebar"], "t", "a reservation warns without silently changing the configured key");
    await dialog.getByRole("button", { name: "Reset shortcuts", exact: true }).click();
    await page.waitForFunction((key) => Object.keys(JSON.parse(localStorage.getItem(key)!).shortcutOverrides).length === 0, SETTINGS_KEY, { timeout: 5_000 });
    sidebarShortcut = dialog.getByRole("combobox", { name: "Toggle sidebar", exact: true });
    await page.waitForFunction(() => (document.querySelector<HTMLSelectElement>('.settings-dialog select[aria-label="Toggle sidebar"]')?.value ?? "") === "default", undefined, { timeout: 5_000 });
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      await sidebarShortcut.scrollIntoViewIfNeeded();
      await appFaces(page);
      await page.screenshot({ path: join(evidence, "shortcuts-settings-defaults.png") });
      await page.setViewportSize({ width: 390, height: 844 });
      await settled(page);
      await dialog.locator(".settings-body").evaluate((node) => { node.scrollTop = 0; });
      await page.screenshot({ path: join(evidence, "shortcuts-settings-phone.png") });
      await page.setViewportSize({ width: 1280, height: 844 });
      await settled(page);
    }
    await closeSettings(page, dialog);
    action = await openSidebarAction();
    await expectSidebarHint(action, "B");
    if (evidence) {
      await appFaces(page);
      await page.screenshot({ path: join(evidence, "command-palette-shortcut-defaults.png") });
    }
    await closePalette();

    const dispatchPhysicalK = async (isComposing: boolean): Promise<void> => {
      await input.focus();
      await input.evaluate((node, composing) => {
        const mac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
        node.dispatchEvent(new KeyboardEvent("keydown", {
          key: "ㅏ",
          code: "KeyK",
          ctrlKey: !mac,
          metaKey: mac,
          shiftKey: true,
          isComposing: composing,
          bubbles: true,
          cancelable: true,
        }));
      }, isComposing);
    };
    const beforePhysicalShortcut = (await framesOf(page)).length;
    await dispatchPhysicalK(false);
    await palette.waitFor({ state: "visible", timeout: 5_000 });
    await settled(page);
    assert.equal((await framesOf(page)).length, beforePhysicalShortcut, "a non-Latin physical Mod+Shift+K opens the palette without sending terminal input");
    await closePalette();
    await dispatchPhysicalK(true);
    await settled(page);
    assert.equal(await palette.count(), 0, "the composing equivalent does not open the command palette");
    assert.deepEqual(errors, []);
    console.log("PASS restoring defaults keeps Ctrl+C visible; shortcut hints update, disable and reset; physical non-Latin Mod+Shift+K opens the palette without terminal input, but composition does not");

    const shell = await context.newPage();
    shell.on("pageerror", (error) => errors.push(error.message));
    await shell.goto(`${baseUrl}?pane=${encodeURIComponent(panes.shell)}`);
    await ready(shell);
    const shellBar = shell.locator(".key-bar");
    const screen = (): Promise<string> => shell.evaluate((shown) => (document.querySelector(shown)?.textContent ?? "").replaceAll("\u00a0", " "), shownRows());
    const shows = async (wanted: string): Promise<void> => {
      const deadline = Date.now() + 5_000;
      while (!(await screen()).includes(wanted)) {
        assert.ok(Date.now() < deadline, `the demo shell shows ${JSON.stringify(wanted)}; it shows ${JSON.stringify((await screen()).trim())}`);
        await Bun.sleep(50);
      }
    };
    // the shell first replays a recorded session, with the gaps between its frames capped at
    // half a second: typing before it ends is drawn over by the frames that follow
    let replayed = "";
    let replayedSince = Date.now();
    const replayDeadline = Date.now() + 15_000;
    while (Date.now() - replayedSince < 1_000) {
      assert.ok(Date.now() < replayDeadline, "the demo shell's replay comes to rest");
      const now = await screen();
      if (now !== replayed || now.trim() === "") { replayed = now; replayedSince = Date.now(); }
      await Bun.sleep(50);
    }
    await shell.locator(".xterm-helper-textarea").focus();
    await shell.keyboard.insertText("ls");
    await shows("$ ls");
    await shellBar.locator('[data-key="Shift"]').tap();
    await shellBar.locator('[data-key="Enter"]').tap();
    await shows("package.json");
    assert.equal(await shellBar.locator('[data-key="Shift"]').getAttribute("aria-pressed"), "false");
    await shellBar.locator('[data-key="Shift"]').tap();
    await shell.keyboard.insertText("q");
    await shows("$ Q");
    await shellBar.locator('[data-key="Control"]').tap();
    await shell.keyboard.insertText("c");
    await shows("^C");
    assert.deepEqual(errors, []);
    console.log("PASS the demo's shell runs a line on Shift+Enter, types a held Shift's capital and takes Ctrl+C from the held modifier");
  } finally { await context.close(); }
});
