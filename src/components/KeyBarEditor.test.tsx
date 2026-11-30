import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";

import { DEFAULT_KEY_BAR_ITEMS, KEY_BAR_ITEMS_MAX, type KeyBarItem } from "../lib/keyBar.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { KEY_BAR_OWN_STORAGE_KEY, KEY_BAR_STORAGE_KEY, loadSettings, sanitizeSettings, saveSettings, SettingsProvider } from "../lib/settings.ts";
import { KeyBarEditor } from "./KeyBarEditor.tsx";

const ESC: KeyBarItem = { type: "key", key: "Escape" };
const F5: KeyBarItem = { type: "key", key: "F5" };
const STATUS: KeyBarItem = { type: "text", text: "git status", enter: true };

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
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS.slice(1));
    expect(chip("Escape").getAttribute("aria-pressed")).toBe("false");
  });

  it("says why the keyboard key and Paste stay where they are, and changes nothing", async () => {
    await open();
    await press(barKey("keyboard"));
    expect(status()).toBe("The mic and the keyboard key stay at the right end.");
    await press(barKey("paste"));
    expect(status()).toBe("This button keeps its own place on the bar.");
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS);
  });

  it("draws a touch screen's own controls only on a touch screen, as the terminal does", async () => {
    await open({ touch: false });
    expect([...page.container.querySelectorAll<HTMLElement>(".key-bar-editor-phone .key-bar button")].map((button) => button.dataset["key"]))
      .toEqual(["Escape", "Tab", "ctrl-c", "Control", "Alt", "Shift", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "panel:history"]);
  });

  it("types nothing and opens no panel when a key of the bar is pressed: the press picks the key", async () => {
    await open();
    await press(barKey("panel:history"));
    expect(document.querySelector(".key-panel")).toBeNull();
    expect(status()).toBe(`History · ${DEFAULT_KEY_BAR_ITEMS.length}/${DEFAULT_KEY_BAR_ITEMS.length}`);
    expect(barKey("panel:history").classList.contains("is-picked")).toBe(true);
  });

  it("picks a text key of the bar like any other key", async () => {
    await open({ saved: { keyBarItems: [STATUS, ESC] } });
    await press(barKey('text:"git status":1'));
    expect(status()).toBe("git status · 1/2");
  });

  it("moves the picked key with the tool buttons, and stops at the bar's end", async () => {
    await open();
    await press(barKey("Tab"));
    await press(tool("Move Tab left"));
    expect(saved().slice(0, 2)).toEqual([DEFAULT_KEY_BAR_ITEMS[1]!, DEFAULT_KEY_BAR_ITEMS[0]!]);
    expect(tool("Move Tab left").getAttribute("aria-disabled")).toBe("true");
    await press(tool("Move Tab left"));
    expect(saved().slice(0, 2)).toEqual([DEFAULT_KEY_BAR_ITEMS[1]!, DEFAULT_KEY_BAR_ITEMS[0]!]);
  });

  it("hands the focus to the key beside the one its Remove tool took off", async () => {
    await open();
    await press(barKey("Tab"));
    await press(tool("Remove Tab"));
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS.filter((_, index) => index !== 1));
    expect(document.activeElement).toBe(barKey("ctrl-c"));
  });

  it("moves a bar key with Shift and an arrow, keeping the focus on it, and takes it off with Delete", async () => {
    await open();
    await act(async () => barKey("Tab").focus());
    await type(barKey("Tab"), "ArrowRight", true);
    expect(saved().slice(0, 3)).toEqual([DEFAULT_KEY_BAR_ITEMS[0]!, DEFAULT_KEY_BAR_ITEMS[2]!, DEFAULT_KEY_BAR_ITEMS[1]!]);
    expect(document.activeElement).toBe(barKey("Tab"));
    expect(status()).toBe(`Tab · 3/${DEFAULT_KEY_BAR_ITEMS.length}`);
    await type(barKey("Tab"), "Delete");
    expect(saved()).toEqual(DEFAULT_KEY_BAR_ITEMS.filter((_, index) => index !== 1));
    expect(document.activeElement).toBe(barKey("Control"));
    expect(status()).toBe(`Ctrl · 3/${DEFAULT_KEY_BAR_ITEMS.length - 1}`);
  });

  it("leaves the focus where the next action puts it after a move that could not be made", async () => {
    await open();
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
    expect([...page.container.querySelectorAll<HTMLElement>(".key-bar-editor-phone .key-bar-row > .key")].map((key) => key.dataset["key"])).toEqual(["direct", "paste", "Escape"]);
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

  it("makes no new key once My keys is full, and says so", async () => {
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    await open({ saved: { keyBarOwnKeys: full } });
    await press(page.one(".key-bar-editor-new"));
    expect(page.container.querySelector(".key-bar-new-key")).toBeNull();
    expect(status()).toBe("My keys is full. Delete a key to make a new one.");
  });
});
