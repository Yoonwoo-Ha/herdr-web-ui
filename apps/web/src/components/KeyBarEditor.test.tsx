import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";

import { DEFAULT_KEY_BAR_ITEMS, KEY_BAR_FULL_ITEMS, KEY_BAR_ITEMS_MAX, KEY_BAR_LEAN_ITEMS, keyBarItemId, type KeyBarItem } from "../lib/keyBar.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { KEY_BAR_OWN_STORAGE_KEY, KEY_BAR_STORAGE_KEY, loadSettings, saveSettings, SettingsProvider } from "../lib/settings.ts";
import { sanitizeSettings } from "../lib/settings-sanitize.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { KEY_BAR_OWN_MAX, KEY_PALETTE_BASIC, KEY_PALETTE_FUNCTION, ownKeys } from "../lib/keyBarEdit.ts";
import { KeyBarEditor } from "./KeyBarEditor.tsx";
import { TerminalPage } from "./SettingsTerminalPage.tsx";

const ESC: KeyBarItem = { type: "key", key: "Escape" };
const F5: KeyBarItem = { type: "key", key: "F5" };
const STATUS: KeyBarItem = { type: "text", text: "git status", enter: true };
const PASTE: KeyBarItem = { type: "control", control: "paste" };
const DIRECT: KeyBarItem = { type: "control", control: "direct" };
/** Basic's keys without its touch screen buttons: Esc, Tab, ^C, Ctrl, Alt, Shift, Enter, the arrows and History */
const KEYS = KEY_BAR_FULL_ITEMS.filter((item) => item.type !== "control");
const without = (items: readonly KeyBarItem[], item: KeyBarItem): KeyBarItem[] => items.filter((held) => keyBarItemId(held) !== keyBarItemId(item));

describe("the key bar editor", () => {
  let page: Page;
  // the real key bar the editor draws watches its own size, a frame at a time
  const BAR_GLOBALS = ["ResizeObserver", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  let kept: Map<string, PropertyDescriptor | undefined>;
  beforeEach(() => {
    page = openPage();
    kept = new Map(BAR_GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: page.window.requestAnimationFrame.bind(page.window) });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: page.window.cancelAnimationFrame.bind(page.window) });
  });
  afterEach(async () => {
    await page.close();
    for (const [name, descriptor] of kept) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  /** the editor on a phone, or on a desktop with `touch: false`, over the settings `saved` before it opens */
  const open = async ({ touch = true, saved = {} }: { touch?: boolean; saved?: Record<string, unknown> } = {}) => {
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => ({
      matches: touch && query.includes("pointer: coarse"), addEventListener() {}, removeEventListener() {},
    }) });
    saveSettings(sanitizeSettings(saved));
    await page.render(<SettingsProvider><KeyBarEditor /></SettingsProvider>);
  };
  const chip = (name: string) => page.one<HTMLButtonElement>(`[data-palette-key][aria-label="${name}"]`);
  const barKey = (dataKey: string) => page.one<HTMLButtonElement>(`.key-bar-editor-phone [data-key='${dataKey}']`);
  const tool = (name: string) => page.one<HTMLButtonElement>(`.key-bar-editor-tools button[aria-label="${name}"]`);
  const press = (button: HTMLElement) => act(async () => button.click());
  const type = (key: HTMLElement, name: string, shiftKey = false) => act(async () => {
    key.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true }) as unknown as Event);
  });
  const status = () => page.one(".key-bar-editor-status").textContent;
  const saved = () => loadSettings().keyBarItems;
  /** another tab saves `patch`; with `heard`, this tab gets the storage event of `key` */
  const otherTab = async (patch: Record<string, unknown>, heard: string | null) => {
    saveSettings(sanitizeSettings({ ...loadSettings(), ...patch }));
    if (heard !== null) await act(async () => {
      window.dispatchEvent(new page.window.StorageEvent("storage", { key: heard, storageArea: page.window.localStorage }) as unknown as Event);
    });
  };

  it("puts a tapped palette key at the end of the bar and saves it", async () => {
    await open();
    await press(chip("F5"));
    expect(saved()).toEqual([...DEFAULT_KEY_BAR_ITEMS, F5]);
    expect(chip("F5").getAttribute("aria-pressed")).toBe("true");
  });

  it("takes a key off the bar when its palette key is tapped again", async () => {
    await open();
    await press(chip("Escape"));
    expect(saved()).toEqual(without(DEFAULT_KEY_BAR_ITEMS, ESC));
    expect(chip("Escape").getAttribute("aria-pressed")).toBe("false");
  });

  const floats = () => page.one(".key-bar-editor-phone .key-bar").classList.contains("is-floating");
  const styleChip = (style: "lean" | "full") => page.one<HTMLButtonElement>(`.key-bar-editor-style[data-style="${style}"]`);

  it("keeps Lean's floating row when a Lean bar is edited into a Custom one", async () => {
    await open({ saved: { keyBarItems: KEY_BAR_LEAN_ITEMS } });
    expect(floats()).toBe(true);
    expect(page.container.querySelectorAll(".key-bar-editor-style")).toHaveLength(0);
    await press(chip("F5"));
    expect(saved()).toEqual([...KEY_BAR_LEAN_ITEMS, F5]);
    expect(loadSettings().keyBarCustomStyle).toBe("lean");
    expect(floats()).toBe(true);
    expect(styleChip("lean").getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps Basic's bar when a Basic bar is edited, whatever style an earlier Custom bar had", async () => {
    await open({ saved: { keyBarItems: KEY_BAR_FULL_ITEMS, keyBarCustomStyle: "lean" } });
    await press(chip("F5"));
    expect(loadSettings().keyBarCustomStyle).toBe("full");
    expect(floats()).toBe(false);
    expect(styleChip("full").getAttribute("aria-pressed")).toBe("true");
  });

  it("gives the Custom bar set aside its style back when the edit that took it is undone, or its key taken off again", async () => {
    await open({ saved: { keyBarItems: KEY_BAR_FULL_ITEMS, keyBarCustomItems: [ESC], keyBarCustomStyle: "lean" } });
    await press(chip("F5"));
    expect(loadSettings().keyBarCustomStyle).toBe("full");
    await press(tool("Undo"));
    expect(saved()).toEqual(KEY_BAR_FULL_ITEMS);
    expect(loadSettings().keyBarCustomStyle).toBe("lean");
    await press(chip("F5"));
    expect(loadSettings().keyBarCustomStyle).toBe("full");
    await press(chip("F5"));
    expect(saved()).toEqual(KEY_BAR_FULL_ITEMS);
    expect(loadSettings().keyBarCustomStyle).toBe("lean");
    expect(loadSettings().keyBarCustomItems).toEqual([ESC]);
  });

  it("keeps the new Custom bar's style when Restore defaults sets that bar aside in the older one's place", async () => {
    await open({ saved: { keyBarItems: KEY_BAR_FULL_ITEMS, keyBarCustomItems: [ESC], keyBarCustomStyle: "lean" } });
    await press(chip("F5"));
    await press(tool("Restore defaults"));
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS);
    expect(loadSettings().keyBarCustomItems).toEqual([...KEY_BAR_FULL_ITEMS, F5]);
    expect(loadSettings().keyBarCustomStyle).toBe("full");
  });

  it("saves the style of the layout a bar was edited out of over a style another tab chose, before this tab has heard of it", async () => {
    await open({ saved: { keyBarItems: KEY_BAR_FULL_ITEMS } });
    await otherTab({ keyBarCustomStyle: "lean" }, null);
    await press(chip("F5"));
    expect(loadSettings().keyBarCustomStyle).toBe("full");
    expect(floats()).toBe(false);
  });

  it("draws a Custom bar in the style its two chips choose, and saves the choice", async () => {
    await open({ saved: { keyBarItems: [ESC, F5] } });
    expect(floats()).toBe(false);
    await press(styleChip("lean"));
    expect(loadSettings().keyBarCustomStyle).toBe("lean");
    expect(floats()).toBe(true);
    expect(saved()).toEqual([ESC, F5]);
    await press(styleChip("full"));
    expect(loadSettings().keyBarCustomStyle).toBe("full");
    expect(floats()).toBe(false);
  });

  it("offers no style where no bar floats: on a screen without touch", async () => {
    await open({ touch: false, saved: { keyBarItems: [ESC, F5], keyBarCustomStyle: "lean" } });
    expect(page.container.querySelectorAll(".key-bar-editor-style")).toHaveLength(0);
    expect(floats()).toBe(false);
  });

  it("says why the pinned keyboard key stays where it is, and lets Send be moved, removed and added back", async () => {
    await open();
    await press(barKey("keyboard"));
    expect(status()).toBe("The keyboard key stays at the left end.");
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS);

    const SEND: KeyBarItem = { type: "control", control: "send" };
    await press(barKey("send"));
    expect(status()).toBe(`Send · ${DEFAULT_KEY_BAR_ITEMS.length}/${DEFAULT_KEY_BAR_ITEMS.length}`);
    await press(tool("Move Send left"));
    expect(saved().at(-2)).toEqual(SEND);
    await press(tool("Remove Send"));
    expect(saved()).not.toContainEqual(SEND);
    expect(page.container.querySelector(".key-bar-editor-phone [data-key='send']")).toBeNull();
    await press(chip("Send"));
    expect(saved().at(-1)).toEqual(SEND);
  });

  it("shows no Input line switch a bar does not hold, the input line on or not, until it is added from the palette", async () => {
    await open({ saved: { terminalInputMode: "line", keyBarItems: without(DEFAULT_KEY_BAR_ITEMS, DIRECT) } });
    const row = () => [...page.container.querySelectorAll<HTMLElement>(".key-bar-editor-phone .key-bar-row > .key")].map((key) => key.dataset["key"]);
    expect(row()).not.toContain("direct");
    expect(chip("Input line").getAttribute("aria-pressed")).toBe("false");
    await press(barKey("Escape"));
    expect(status()).toBe(`Esc · 2/${DEFAULT_KEY_BAR_ITEMS.length - 1}`);
    await press(chip("Input line"));
    expect(row().filter((key) => key === "direct")).toHaveLength(1);
    expect(row().at(-1)).toBe("direct");
  });

  it("moves the Input line switch, Paste and Attach files, takes them off and puts them back like any other key", async () => {
    await open();
    const at = DEFAULT_KEY_BAR_ITEMS.findIndex((item) => keyBarItemId(item) === keyBarItemId(PASTE));
    await press(barKey("paste"));
    expect(status()).toBe(`Paste · ${at + 1}/${DEFAULT_KEY_BAR_ITEMS.length}`);
    await press(tool("Move Paste left"));
    expect(saved()[at - 1]).toEqual(PASTE);
    await press(tool("Remove Paste"));
    expect(saved()).toEqual(without(DEFAULT_KEY_BAR_ITEMS, PASTE));
    expect(page.container.querySelector(".key-bar-editor-phone [data-key='paste']")).toBeNull();
    await press(barKey("direct"));
    await press(tool("Remove Input line"));
    const left = without(without(DEFAULT_KEY_BAR_ITEMS, PASTE), DIRECT);
    expect(saved()).toEqual(left);
    await press(chip("Input line"));
    expect(saved()).toEqual([...left, DIRECT]);
    await press(chip("Paste"));
    expect(saved().at(-1)).toEqual(PASTE);
    const ATTACH: KeyBarItem = { type: "control", control: "attach" };
    await press(barKey("attach"));
    await press(tool("Remove Attach files"));
    expect(saved()).not.toContainEqual(ATTACH);
    await press(chip("Attach files"));
    expect(saved().at(-1)).toEqual(ATTACH);
    const SEND: KeyBarItem = { type: "control", control: "send" };
    await press(barKey("direct"));
    await press(tool("Move Input line left"));
    // the bar then ends History, Input line, Send, Paste, Attach files: the switch steps before Send
    expect(saved().slice(-5)).toEqual([{ type: "panel", panel: "history" }, DIRECT, SEND, PASTE, ATTACH]);
    expect(barKey("paste").getAttribute("aria-label")).toBe("Paste");
  });

  it("draws Paste, Attach files and Send on a desktop too, where they can be arranged, but no keyboard key", async () => {
    await open({ touch: false });
    expect([...page.container.querySelectorAll<HTMLElement>(".key-bar-editor-phone .key-bar button")].map((button) => button.dataset["key"]))
      .toEqual(["Control", "Escape", "direct", "panel:arrows", "Tab", "panel:replies", "panel:history", "paste", "attach", "send"]);
  });

  it("types nothing and opens no panel when a key of the bar is pressed: the press picks the key", async () => {
    await open();
    const at = DEFAULT_KEY_BAR_ITEMS.findIndex((item) => item.type === "panel" && item.panel === "history");
    await press(barKey("panel:history"));
    expect(document.querySelector(".key-panel")).toBeNull();
    expect(status()).toBe(`History · ${at + 1}/${DEFAULT_KEY_BAR_ITEMS.length}`);
    expect(barKey("panel:history").classList.contains("is-picked")).toBe(true);
  });

  it("picks a text key of the bar like any other key", async () => {
    await open({ saved: { keyBarItems: [STATUS, ESC] } });
    await press(barKey('text:"git status":1'));
    expect(status()).toBe("git status · 1/2");
  });

  it("moves the picked key with the tool buttons, and stops at the bar's end", async () => {
    await open({ saved: { keyBarItems: KEYS } });
    await press(barKey("Tab"));
    await press(tool("Move Tab left"));
    expect(saved().slice(0, 2)).toEqual([KEYS[1]!, KEYS[0]!]);
    expect(tool("Move Tab left").getAttribute("aria-disabled")).toBe("true");
    await press(tool("Move Tab left"));
    expect(saved().slice(0, 2)).toEqual([KEYS[1]!, KEYS[0]!]);
  });

  it("hands the focus to the key beside the one its Remove tool took off", async () => {
    await open({ saved: { keyBarItems: KEYS } });
    await press(barKey("Tab"));
    await press(tool("Remove Tab"));
    expect(saved()).toEqual(KEYS.filter((_, index) => index !== 1));
    expect(document.activeElement).toBe(barKey("ctrl-c"));
  });

  it("moves a bar key with Shift and an arrow, keeping the focus on it, and takes it off with Delete", async () => {
    await open({ saved: { keyBarItems: KEYS } });
    await act(async () => barKey("Tab").focus());
    await type(barKey("Tab"), "ArrowRight", true);
    expect(saved().slice(0, 3)).toEqual([KEYS[0]!, KEYS[2]!, KEYS[1]!]);
    expect(document.activeElement).toBe(barKey("Tab"));
    expect(status()).toBe(`Tab · 3/${KEYS.length}`);
    await type(barKey("Tab"), "Delete");
    expect(saved()).toEqual(KEYS.filter((_, index) => index !== 1));
    expect(document.activeElement).toBe(barKey("Control"));
    expect(status()).toBe(`Ctrl · 3/${KEYS.length - 1}`);
  });

  it("leaves the focus where the next action puts it after a move that could not be made", async () => {
    await open({ saved: { keyBarItems: KEYS } });
    await act(async () => barKey("Escape").focus());
    await type(barKey("Escape"), "ArrowLeft", true);
    await act(async () => chip("F5").focus());
    await press(chip("F5"));
    expect(document.activeElement).toBe(chip("F5"));
  });

  it("undoes the last change, and the reset before it", async () => {
    await open();
    await press(chip("F5"));
    await press(tool("Restore defaults"));
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS);
    await press(tool("Undo"));
    expect(saved()).toEqual([...DEFAULT_KEY_BAR_ITEMS, F5]);
    await press(tool("Undo"));
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS);
    expect(tool("Undo").getAttribute("aria-disabled")).toBe("true");
  });

  it("takes up another tab's change of the bar, and undoes nothing over it", async () => {
    await open();
    await press(chip("F5"));
    await otherTab({ keyBarItems: [ESC] }, KEY_BAR_STORAGE_KEY);
    expect([...page.container.querySelectorAll<HTMLElement>(".key-bar-editor-phone .key-bar-row > .key")].map((key) => key.dataset["key"])).toEqual(["Escape"]);
    expect(tool("Undo").getAttribute("aria-disabled")).toBe("true");
    await press(tool("Undo"));
    expect(saved()).toEqual([ESC]);
  });

  it("keeps nothing to undo once another tab has changed the bar, even when the bar reads the same again", async () => {
    await open();
    await press(chip("F5"));
    await otherTab({ keyBarItems: [...DEFAULT_KEY_BAR_ITEMS, F5, STATUS] }, KEY_BAR_STORAGE_KEY);
    await otherTab({ keyBarItems: [...DEFAULT_KEY_BAR_ITEMS, F5] }, KEY_BAR_STORAGE_KEY);
    expect(tool("Undo").getAttribute("aria-disabled")).toBe("true");
    await press(tool("Undo"));
    expect(saved()).toEqual([...DEFAULT_KEY_BAR_ITEMS, F5]);
  });

  it("makes an edit on the bar another tab saved, before this tab has heard of it", async () => {
    await open();
    await otherTab({ keyBarItems: [ESC] }, null);
    await press(chip("F5"));
    expect(saved()).toEqual([ESC, F5]);
  });

  it("undoes nothing over a bar another tab saved, before this tab has heard of it", async () => {
    await open();
    await press(chip("F5"));
    await otherTab({ keyBarItems: [ESC] }, null);
    await press(tool("Undo"));
    expect(saved()).toEqual([ESC]);
  });

  it("keeps a new key of the person's own in My keys after it leaves the bar, until it is deleted", async () => {
    await open();
    await press(page.one(".key-bar-editor-new"));
    await page.type(page.container.querySelector<HTMLInputElement>(".key-bar-new-key input")!, "git status");
    await press(page.one('.key-bar-new-key button[type="submit"]'));
    expect(saved().at(-1)).toEqual(STATUS);

    await press(chip("git status"));
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS);
    expect(loadSettings().keyBarOwnKeys).toEqual([STATUS]);
    expect(chip("git status").getAttribute("aria-pressed")).toBe("false");

    await press(page.one(".key-bar-editor-forget"));
    expect(loadSettings().keyBarOwnKeys).toEqual([]);
    expect(page.container.querySelectorAll(".key-bar-editor-own")).toHaveLength(0);
  });

  it("keeps what was typed in New key when another tab fills My keys, and adds nothing until one is deleted", async () => {
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    await open();
    await press(page.one(".key-bar-editor-new"));
    await page.type(page.container.querySelector<HTMLInputElement>(".key-bar-new-key input")!, "git status");
    await otherTab({ keyBarOwnKeys: full }, KEY_BAR_OWN_STORAGE_KEY);
    expect(page.container.querySelector<HTMLInputElement>(".key-bar-new-key input")!.value).toBe("git status");
    await press(page.one('.key-bar-new-key button[type="submit"]'));
    expect(status()).toBe("My keys is full. Delete a key to make a new one.");
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS);
  });

  it("keeps a key made while the bar is full in My keys, and says the bar is full", async () => {
    const lines: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    const fullBar = [...KEY_PALETTE_BASIC, ...KEY_PALETTE_FUNCTION, ...lines].slice(0, KEY_BAR_ITEMS_MAX);
    await open({ saved: { keyBarItems: fullBar } });
    expect(saved()).toHaveLength(KEY_BAR_ITEMS_MAX);
    await press(page.one(".key-bar-editor-new"));
    await page.type(page.container.querySelector<HTMLInputElement>(".key-bar-new-key input")!, "git status");
    await press(page.one('.key-bar-new-key button[type="submit"]'));
    expect(status()).toBe("The key bar is full.");
    expect(saved()).toEqual(fullBar);
    expect(loadSettings().keyBarOwnKeys).toContainEqual(STATUS);
    expect(chip("git status").getAttribute("aria-pressed")).toBe("false");
  });

  it("says My keys are full, not the bar, when another tab filled them before this one heard of it", async () => {
    const lines = (name: string): KeyBarItem[] => Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `${name} ${index}`, enter: false }));
    const fullBar = [...KEY_PALETTE_BASIC, ...KEY_PALETTE_FUNCTION, ...lines("bar")].slice(0, KEY_BAR_ITEMS_MAX);
    await open({ saved: { keyBarItems: fullBar } });
    await press(page.one(".key-bar-editor-new"));
    await page.type(page.container.querySelector<HTMLInputElement>(".key-bar-new-key input")!, "git status");
    await otherTab({ keyBarOwnKeys: lines("kept") }, null);
    await press(page.one('.key-bar-new-key button[type="submit"]'));
    expect(status()).toBe("My keys is full. Delete one first.");
    expect(loadSettings().keyBarOwnKeys).toEqual(lines("kept"));
  });

  it("keeps in My keys a key only the custom bar set aside held, when Restore defaults replaces that bar", async () => {
    const editedLean = KEY_BAR_LEAN_ITEMS.slice(1);
    await open({ saved: { keyBarItems: editedLean, keyBarCustomItems: [ESC, STATUS] } });
    await press(tool("Restore defaults"));
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS);
    expect(loadSettings().keyBarCustomItems).toEqual(editedLean);
    expect(loadSettings().keyBarOwnKeys).toEqual([STATUS]);
    expect(chip("git status").getAttribute("aria-pressed")).toBe("false");
  });

  it("restores no defaults when My keys have no room for a key of the bar, says why, and saves nothing", async () => {
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    await open({ saved: { keyBarItems: [ESC, STATUS], keyBarOwnKeys: full } });
    await press(tool("Restore defaults"));
    expect(status()).toBe("My keys is full. Delete one first.");
    expect(saved()).toEqual([ESC, STATUS]);
    expect(loadSettings().keyBarOwnKeys).toEqual(full);
    expect(loadSettings().keyBarCustomItems).toBeNull();
    expect(tool("Undo").getAttribute("aria-disabled")).toBe("true");
  });

  it("stops saying My keys are full once another tab has made room, and not before", async () => {
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    await open({ saved: { keyBarItems: [ESC, STATUS], keyBarOwnKeys: full } });
    await press(chip("git status"));
    expect(status()).toBe("My keys is full. Delete one first.");
    await otherTab({ keyBarItems: [ESC, STATUS, F5] }, KEY_BAR_STORAGE_KEY);
    expect(status()).toBe("My keys is full. Delete one first.");
    await otherTab({ keyBarOwnKeys: full.slice(1) }, KEY_BAR_OWN_STORAGE_KEY);
    expect(status()).toBe("Drag a key onto the bar, or tap it.");
  });

  it("leaves a key of the person's own on the bar when My keys have no room for it, and says why", async () => {
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    await open({ saved: { keyBarItems: [ESC, STATUS], keyBarOwnKeys: full } });
    await press(chip("git status"));
    expect(status()).toBe("My keys is full. Delete one first.");
    expect(saved()).toEqual([ESC, STATUS]);
    expect(loadSettings().keyBarOwnKeys).toEqual(full);
  });

  it("makes no new key once My keys is full, and says so", async () => {
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    await open({ saved: { keyBarOwnKeys: full } });
    await press(page.one(".key-bar-editor-new"));
    expect(page.container.querySelector(".key-bar-new-key")).toBeNull();
    expect(status()).toBe("My keys is full. Delete a key to make a new one.");
  });

  it("refuses Undo after another tab deletes and recreates a key with identical values before storage events arrive", async () => {
    const lines: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    const fullBar = [...KEY_PALETTE_BASIC, ...KEY_PALETTE_FUNCTION, ...lines].slice(0, KEY_BAR_ITEMS_MAX);
    await open({ saved: { keyBarItems: fullBar } });
    await press(page.one(".key-bar-editor-new"));
    await page.type(page.container.querySelector<HTMLInputElement>(".key-bar-new-key input")!, "git status");
    await press(page.one('.key-bar-new-key button[type="submit"]'));
    expect(loadSettings().keyBarOwnKeys).toEqual([STATUS]);
    expect(tool("Undo").getAttribute("aria-disabled")).toBeNull();

    // Tab B deletes STATUS and recreates it with the exact same text and options before Tab A handles either storage event.
    await otherTab({ keyBarOwnKeys: [] }, null);
    await otherTab({ keyBarOwnKeys: [STATUS] }, null);
    // Both storage events arrive against the final snapshot, whose key bar values match what Tab A saved.
    for (const key of [KEY_BAR_OWN_STORAGE_KEY, KEY_BAR_OWN_STORAGE_KEY]) {
      await act(async () => {
        window.dispatchEvent(new page.window.StorageEvent("storage", { key, storageArea: page.window.localStorage }) as unknown as Event);
      });
    }
    expect(tool("Undo").getAttribute("aria-disabled")).toBe("true");
    await press(tool("Undo"));
    expect(loadSettings().keyBarOwnKeys).toEqual([STATUS]);
  });

  it("refuses Undo when another tab deleted and recreated a key to identical values and no storage event arrived yet", async () => {
    const lines: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    const fullBar = [...KEY_PALETTE_BASIC, ...KEY_PALETTE_FUNCTION, ...lines].slice(0, KEY_BAR_ITEMS_MAX);
    await open({ saved: { keyBarItems: fullBar } });
    await press(page.one(".key-bar-editor-new"));
    await page.type(page.container.querySelector<HTMLInputElement>(".key-bar-new-key input")!, "git status");
    await press(page.one('.key-bar-new-key button[type="submit"]'));
    expect(loadSettings().keyBarOwnKeys).toEqual([STATUS]);

    await otherTab({ keyBarOwnKeys: [] }, null);
    await otherTab({ keyBarOwnKeys: [STATUS] }, null);
    await press(tool("Undo"));
    expect(tool("Undo").getAttribute("aria-disabled")).toBe("true");
    expect(loadSettings().keyBarOwnKeys).toEqual([STATUS]);
  });

  it("drops older Undo steps when an edit runs over another tab's unheard change, while keeping Undo across unrelated saves", async () => {
    await open();
    await press(chip("F5"));
    // Unrelated save in another tab must not clear Undo.
    await otherTab({ terminalFontSize: 20 }, SETTINGS_STORAGE_KEY);
    expect(tool("Undo").getAttribute("aria-disabled")).toBeNull();
    // Unheard bar edit in another tab, then an edit in this tab: Undo takes back only this tab's new edit.
    await otherTab({ keyBarItems: [ESC] }, null);
    await press(chip("F6"));
    expect(saved()).toEqual([ESC, { type: "key", key: "F6" }]);
    await press(tool("Undo"));
    expect(saved()).toEqual([ESC]);
    expect(tool("Undo").getAttribute("aria-disabled")).toBe("true");
    await press(tool("Undo"));
    expect(saved()).toEqual([ESC]);
  });

  it("counts bar-only legacy own keys when New key submits after another tab added one before its storage event arrived", async () => {
    const kept: KeyBarItem[] = Array.from({ length: KEY_BAR_OWN_MAX - 1 }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    const legacyBarOwn: KeyBarItem = { type: "text", text: "legacy bar key", enter: false };
    await open({ saved: { keyBarItems: [ESC], keyBarOwnKeys: kept } });
    await press(page.one(".key-bar-editor-new"));
    await page.type(page.container.querySelector<HTMLInputElement>(".key-bar-new-key input")!, "git status");
    // Another tab adds a bar-only legacy own key before this tab hears the storage event (total ownKeys = 64).
    await otherTab({ keyBarItems: [ESC, legacyBarOwn] }, null);
    await press(page.one('.key-bar-new-key button[type="submit"]'));
    expect(status()).toBe("My keys is full. Delete one first.");
    expect(page.container.querySelector<HTMLInputElement>(".key-bar-new-key input")!.value).toBe("git status");
    expect(loadSettings().keyBarOwnKeys).toHaveLength(KEY_BAR_OWN_MAX - 1);
    expect(ownKeys(loadSettings())).toHaveLength(KEY_BAR_OWN_MAX);
    expect(ownKeys(loadSettings())).not.toContainEqual(STATUS);
  });

  it("still lets a bar-only own key leave the bar when My keys has room for it (63 saved + 1 bar-only)", async () => {
    const kept: KeyBarItem[] = Array.from({ length: KEY_BAR_OWN_MAX - 1 }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    await open({ saved: { keyBarItems: [ESC, STATUS], keyBarOwnKeys: kept } });
    await press(chip("git status"));
    expect(saved()).toEqual([ESC]);
    expect(loadSettings().keyBarOwnKeys).toHaveLength(KEY_BAR_OWN_MAX);
    expect(loadSettings().keyBarOwnKeys).toContainEqual(STATUS);
    expect(ownKeys(loadSettings())).toHaveLength(KEY_BAR_OWN_MAX);
  });
});

describe("the Settings key bar layout chooser", () => {
  let page: Page;
  const BAR_GLOBALS = ["ResizeObserver", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  let kept: Map<string, PropertyDescriptor | undefined>;
  beforeEach(() => {
    page = openPage();
    kept = new Map(BAR_GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: page.window.requestAnimationFrame.bind(page.window) });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: page.window.cancelAnimationFrame.bind(page.window) });
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  });
  afterEach(async () => {
    await page.close();
    for (const [name, descriptor] of kept) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  const activeOwn: KeyBarItem = { type: "text", text: "active own", enter: true };
  const asideOwn: KeyBarItem = { type: "text", text: "aside own", enter: true };
  /** Settings → Terminal, whose Key bar layout row is the chooser */
  const open = () => page.render(<SettingsProvider><TerminalPage keyBarButtonRef={{ current: null }} onEditKeyBar={() => {}} picturesByDefault={false} picturesArrive={false} herdrTui={false} /></SettingsProvider>);
  const press = (button: HTMLElement) => act(async () => button.click());
  const layoutButton = (name: "Lean" | "Basic" | "Custom") =>
    [...page.container.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Key bar layout"] button')]
      .find((button) => button.textContent === name)!;
  const otherTab = async (patch: Record<string, unknown>, heard: string | null) => {
    saveSettings(sanitizeSettings({ ...loadSettings(), ...patch }));
    if (heard !== null) await act(async () => {
      window.dispatchEvent(new page.window.StorageEvent("storage", { key: heard, storageArea: page.window.localStorage }) as unknown as Event);
    });
  };

  it("keeps own keys from both the active custom bar and the displaced set-aside custom bar when switching layouts", async () => {
    saveSettings(sanitizeSettings({ keyBarItems: [ESC, activeOwn], keyBarCustomItems: [F5, asideOwn], keyBarOwnKeys: [] }));
    await open();
    await press(layoutButton("Basic"));
    expect(loadSettings().keyBarItems).toEqual(KEY_BAR_FULL_ITEMS);
    expect(loadSettings().keyBarCustomItems).toEqual([ESC, activeOwn]);
    expect(loadSettings().keyBarOwnKeys).toEqual([activeOwn, asideOwn]);
  });

  it("deduplicates a bar-only own key shared between active and set-aside custom bars when one My keys slot remains", async () => {
    const nearFull: KeyBarItem[] = Array.from({ length: KEY_BAR_OWN_MAX - 1 }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    saveSettings(sanitizeSettings({ keyBarItems: [ESC, STATUS], keyBarCustomItems: [F5, STATUS], keyBarOwnKeys: nearFull }));
    await open();
    await press(layoutButton("Lean"));
    expect(loadSettings().keyBarItems).toEqual(KEY_BAR_LEAN_ITEMS);
    expect(loadSettings().keyBarOwnKeys).toHaveLength(KEY_BAR_OWN_MAX);
    expect(loadSettings().keyBarOwnKeys.filter((item) => keyBarItemId(item) === keyBarItemId(STATUS))).toHaveLength(1);
  });

  it("refuses a layout switch when My keys has no room for the active or displaced custom bar's own keys, shows a status line, and clears it once room opens", async () => {
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_OWN_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    const editedLean = KEY_BAR_LEAN_ITEMS.slice(1);
    saveSettings(sanitizeSettings({ keyBarItems: editedLean, keyBarCustomItems: [ESC, asideOwn], keyBarOwnKeys: full }));
    await open();

    await press(layoutButton("Basic"));
    expect(page.one('[role="status"]').textContent).toBe("My keys is full. Delete one first.");
    expect(loadSettings().keyBarItems).toEqual(editedLean);
    expect(loadSettings().keyBarCustomItems).toEqual([ESC, asideOwn]);
    expect(loadSettings().keyBarOwnKeys).toEqual(full);

    // Another tab makes room in My keys: the status line clears and switching now succeeds.
    await otherTab({ keyBarOwnKeys: full.slice(1) }, KEY_BAR_OWN_STORAGE_KEY);
    expect(page.container.querySelector('[role="status"]')).toBeNull();
    await press(layoutButton("Basic"));
    expect(loadSettings().keyBarItems).toEqual(KEY_BAR_FULL_ITEMS);
    expect(loadSettings().keyBarCustomItems).toEqual(editedLean);
    expect(loadSettings().keyBarOwnKeys).toContainEqual(asideOwn);
  });

  it("still switches between Lean, Basic and Custom when My keys is full and no custom bar is displaced", async () => {
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_OWN_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    saveSettings(sanitizeSettings({ keyBarItems: KEY_BAR_LEAN_ITEMS, keyBarCustomItems: [ESC, asideOwn], keyBarOwnKeys: full }));
    await open();

    await press(layoutButton("Basic"));
    expect(loadSettings().keyBarItems).toEqual(KEY_BAR_FULL_ITEMS);
    expect(loadSettings().keyBarCustomItems).toEqual([ESC, asideOwn]);
    expect(page.container.querySelector('[role="status"]')).toBeNull();

    await press(layoutButton("Custom"));
    expect(loadSettings().keyBarItems).toEqual([ESC, asideOwn]);
    expect(loadSettings().keyBarCustomItems).toEqual([ESC, asideOwn]);
  });

  it("also protects own keys and reports a full My keys status line from TerminalPage's Key bar layout restore button", async () => {
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_OWN_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    saveSettings(sanitizeSettings({ keyBarItems: [ESC, activeOwn], keyBarCustomItems: [F5, asideOwn], keyBarOwnKeys: full }));
    await open();

    await press(page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Key bar layout"]'));
    expect(page.one('[role="status"]').textContent).toBe("My keys is full. Delete one first.");
    expect(loadSettings().keyBarItems).toEqual([ESC, activeOwn]);
    expect(loadSettings().keyBarCustomItems).toEqual([F5, asideOwn]);

    // After another tab clears room for both own keys, restoring succeeds and preserves both.
    await otherTab({ keyBarOwnKeys: [] }, KEY_BAR_OWN_STORAGE_KEY);
    expect(page.container.querySelector('[role="status"]')).toBeNull();
    await press(page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Key bar layout"]'));
    expect(loadSettings().keyBarItems).toEqual(KEY_BAR_LEAN_ITEMS);
    expect(loadSettings().keyBarCustomItems).toEqual([ESC, activeOwn]);
    expect(loadSettings().keyBarOwnKeys).toEqual([activeOwn, asideOwn]);
  });
});
