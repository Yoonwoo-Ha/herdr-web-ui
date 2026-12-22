import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement, memo, StrictMode } from "react";
import { openPage, type Page } from "./page.fixture.ts";
import { COMPOSER_ARTIFACTS_STORAGE_KEY, ENTER_SENDS_STORAGE_KEY, enterSendsOn, FOLD_UPDATES_STORAGE_KEY, FOLD_WORK_STORAGE_KEY, KEY_BAR_CUSTOM_STYLE_STORAGE_KEY, KEY_BAR_OWN_STORAGE_KEY, KEY_BAR_REVISION_STORAGE_KEY, KEY_BAR_STORAGE_KEY, PHONE_TABS_STORAGE_KEY, SettingsProvider, SHOW_DELEGATED_TASKS_STORAGE_KEY, SIDEBAR_LIST_SWITCH_STORAGE_KEY, SIDEBAR_LISTS_STORAGE_KEY, TERMINAL_FONT_SIZE_STORAGE_KEY, terminalFontSize, useSettings, VOICE_ENGINE_STORAGE_KEY } from "./settings.ts";
import { shallowEqual, useResolvedLanguage, useSettingsSelector, useSettingsStore } from "./settingsSelectors.ts";
import { useLocale, useT } from "./i18n.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings-model.ts";
import { SETTINGS_STORAGE_KEY } from "./themeBoot.ts";
import { RENDERER_KEY, settingsRenderer } from "./ghostty/rendererPick.ts";

describe("settings across tabs", () => {
  let page: Page;
  let readRecord: Storage["getItem"];
  let writeRecord: Storage["setItem"];
  let settings: Settings;
  let update: (patch: Partial<Settings> | ((current: Settings) => Partial<Settings>)) => void;
  let writes: number;
  let full: boolean;
  let unreadable: boolean;

  beforeEach(() => {
    page = openPage();
    settings = DEFAULT_SETTINGS;
    writes = 0;
    full = false;
    unreadable = false;
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en-US"] });
    page.window.document.documentElement.style.setProperty("--bg", "#12100e");
    const { getItem, setItem } = page.window.localStorage;
    // Fixture writes still use the real storage even while the app's access throws.
    readRecord = getItem;
    writeRecord = setItem;
    Object.defineProperties(page.window.localStorage, {
      getItem: { configurable: true, value: (key: string) => { if (unreadable) throw new Error("SecurityError"); return getItem(key); } },
      setItem: { configurable: true, value: (key: string, value: string) => { if (full) throw new Error("QuotaExceededError"); writes++; setItem(key, value); } },
    });
  });

  afterEach(async () => { await page.close(); });

  async function open(strict = false): Promise<void> {
    function Probe() {
      ({ settings, update } = useSettings());
      return null;
    }
    const tree = createElement(SettingsProvider, null, createElement(Probe));
    await page.render(strict ? createElement(StrictMode, null, tree) : tree);
  }

  async function storage(key: string | null): Promise<void> {
    const event = new page.window.StorageEvent("storage", { ...(key === null ? {} : { key }), storageArea: page.window.localStorage });
    await act(async () => { page.window.dispatchEvent(event); });
  }

  it("updates a mounted consumer when another tab saves an override", async () => {
    await open();
    expect(settings.shortcutOverrides).toEqual({});
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ shortcutOverrides: { palette: "ctrl+k" }, chatWidth: "wide" }));

    await storage(SETTINGS_STORAGE_KEY);

    expect(settings.shortcutOverrides).toEqual({ palette: "ctrl+k" });
    expect(settings.chatWidth).toBe(DEFAULT_SETTINGS.chatWidth);
    expect(writes).toBe(0);
  });

  it("has alerts off once another PC's page turned them off for the site", async () => {
    await open();
    expect(settings.alertsOn).toBe(true);
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ alertsOn: false }));
    await storage(SETTINGS_STORAGE_KEY);
    expect(settings.alertsOn).toBe(false);
    expect(writes).toBe(0);
  });

  it("takes both Collapse work values when either key changes in another tab", async () => {
    await open();
    writeRecord(FOLD_UPDATES_STORAGE_KEY, "true");
    await storage(FOLD_UPDATES_STORAGE_KEY);
    expect([settings.foldWork, settings.foldUpdates]).toEqual([true, true]);

    writeRecord(FOLD_WORK_STORAGE_KEY, "false");
    writeRecord(FOLD_UPDATES_STORAGE_KEY, "false");
    await storage(FOLD_WORK_STORAGE_KEY);
    expect([settings.foldWork, settings.foldUpdates]).toEqual([false, false]);
    expect(writes).toBe(0);
  });

  it("follows the sidebar switch another tab chose, so a click here on the list it left writes it back", async () => {
    await open();
    writeRecord(SIDEBAR_LISTS_STORAGE_KEY, JSON.stringify("agents"));

    await storage(SIDEBAR_LISTS_STORAGE_KEY);
    expect(settings.sidebarLists).toBe("agents");

    await act(async () => { update({ sidebarLists: "all" }); });
    expect(JSON.parse(readRecord(SIDEBAR_LISTS_STORAGE_KEY) ?? "null")).toBe("all");
  });

  it.each([
    ["terminalRenderer", RENDERER_KEY, "auto", "dom"],
    ["enterSends", ENTER_SENDS_STORAGE_KEY, null, false],
    ["voiceEngine", VOICE_ENGINE_STORAGE_KEY, "auto", "browser"],
    ["phoneTabs", PHONE_TABS_STORAGE_KEY, "row", "header"],
    ["showDelegatedTasks", SHOW_DELEGATED_TASKS_STORAGE_KEY, false, true],
    ["keyBarCustomStyle", KEY_BAR_CUSTOM_STYLE_STORAGE_KEY, "full", "lean"],
    ["keyBarRevision", KEY_BAR_REVISION_STORAGE_KEY, 0, 4],
  ] as const)("follows %s from another tab without writing it back or replacing the key bar", async (field, key, before, after) => {
    await open();
    const drawn = settings.keyBarItems;
    expect(settings[field]).toBe(before);
    writeRecord(key, JSON.stringify(after));
    await storage(key);
    expect(settings[field]).toBe(after);
    expect(settings.keyBarItems).toBe(drawn);
    expect(writes).toBe(0);
  });

  it("hands the renderer chosen here to the terminals this tab opens, even where storage refused the choice", async () => {
    await open();
    expect(settingsRenderer()).toBe("auto");
    full = true;
    await act(async () => { update({ terminalRenderer: "dom" }); });
    full = false;

    expect(readRecord(RENDERER_KEY)).toBeNull();
    expect(settingsRenderer()).toBe("dom");
  });

  it("follows the list switch another tab turned off", async () => {
    writeRecord(SIDEBAR_LIST_SWITCH_STORAGE_KEY, "true");
    await open();
    expect(settings.sidebarListSwitch).toBe(true);
    writeRecord(SIDEBAR_LIST_SWITCH_STORAGE_KEY, "false");

    await storage(SIDEBAR_LIST_SWITCH_STORAGE_KEY);

    expect(settings.sidebarListSwitch).toBe(false);
  });

  it.each([SETTINGS_STORAGE_KEY, null])("restores defaults when storage is removed with key %j", async (key) => {
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ shortcutOverrides: { palette: "ctrl+k" } }));
    await open();
    page.window.localStorage.clear();

    await storage(key);

    expect(settings.shortcutOverrides).toEqual({});
  });

  it("keeps another tab's change when this tab saves an unrelated setting", async () => {
    await open();
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ language: "en", chatWidth: "wide" }));
    writeRecord(COMPOSER_ARTIFACTS_STORAGE_KEY, "true");

    await act(async () => { update({ terminalFontSize: 20 }); });

    const stored = JSON.parse(readRecord(SETTINGS_STORAGE_KEY) ?? "{}") as Partial<Settings>;
    expect([stored.chatWidth, stored.language, stored.terminalFontSize]).toEqual(["wide", "en", 20]);
    expect(readRecord(COMPOSER_ARTIFACTS_STORAGE_KEY)).toBe("true");
    expect(settings.terminalFontSize).toBe(20);
  });

  it("leaves another tab's change when this tab is handed a value it already holds", async () => {
    await open();
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ language: "ko" }));

    await act(async () => { update({ language: DEFAULT_SETTINGS.language, terminalFontSize: 20 }); });

    const stored = JSON.parse(readRecord(SETTINGS_STORAGE_KEY) ?? "{}") as Partial<Settings>;
    expect([stored.language, stored.terminalFontSize]).toEqual(["ko", 20]);
  });

  it("stores a change whose save failed with this tab's next save", async () => {
    await open();
    full = true;
    await act(async () => { update({ terminalFontSize: 20 }); });
    full = false;

    await act(async () => { update({ chatWidth: "wide" }); });

    const stored = JSON.parse(readRecord(SETTINGS_STORAGE_KEY) ?? "{}") as Partial<Settings>;
    expect([stored.terminalFontSize, stored.chatWidth]).toEqual([20, "wide"]);
  });

  it("reads what this tab holds for a change made from it, while storage refuses every write (#2977)", async () => {
    await open();
    full = true;
    await act(async () => { update({ lockedAgents: ["pc:w1:p1"] }); });

    await act(async () => {
      update((current) => ({ lockedAgents: current.lockedAgents.map((key) => key === "pc:w1:p1" ? "pc:w2:p1" : key) }));
      update((current) => ({ lockedAgents: [...current.lockedAgents, "pc:w1:p3"] }));
    });

    expect(settings.lockedAgents).toEqual(["pc:w2:p1", "pc:w1:p3"]);
  });

  const move = (current: Settings): Partial<Settings> => ({ lockedAgents: current.lockedAgents.map((key) => key === "pc:w1:p1" ? "pc:w2:p1" : key) });

  it.each([false, true])("makes a change from what another tab saved since this one heard, keeping the rest of it (#2977), StrictMode %p", async (strict) => {
    await open(strict);
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ lockedAgents: ["pc:w1:p1", "pc:w1:p2"] }));

    await act(async () => { update(move); });

    expect(settings.lockedAgents).toEqual(["pc:w2:p1", "pc:w1:p2"]);
    expect((JSON.parse(readRecord(SETTINGS_STORAGE_KEY) ?? "{}") as Partial<Settings>).lockedAgents).toEqual(["pc:w2:p1", "pc:w1:p2"]);
  });

  it("keeps what this tab holds when storage stops reading after it loaded (#2977)", async () => {
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ lockedAgents: ["pc:w1:p1", "pc:w1:p2"] }));
    await open();
    unreadable = true;
    full = true;

    await act(async () => { update(move); });

    expect(settings.lockedAgents).toEqual(["pc:w2:p1", "pc:w1:p2"]);
  });

  it("keeps what this tab holds when the stored record is broken", async () => {
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ lockedAgents: ["pc:w1:p1", "pc:w1:p2"] }));
    await open();
    writeRecord(SETTINGS_STORAGE_KEY, "{broken");

    await act(async () => { update(move); });

    expect(settings.lockedAgents).toEqual(["pc:w2:p1", "pc:w1:p2"]);
  });

  it("keeps this tab's change that storage refused over storage's older copy", async () => {
    await open();
    await act(async () => { update({ lockedAgents: ["pc:w1:p1"] }); });
    full = true;
    await act(async () => { update({ lockedAgents: [] }); });

    await act(async () => { update(move); });

    expect(settings.lockedAgents).toEqual([]);
  });

  it("breaks the line on Return on a touch screen until this device chooses, and Enter still sends on a desk", async () => {
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ enterSends: true, terminalFontSize: 20 }));

    await open();

    expect(settings.enterSends).toBeNull();
    expect([enterSendsOn(settings, true), enterSendsOn(settings, false)]).toEqual([false, true]);

    await act(async () => { update({ chatWidth: "wide" }); });
    expect(readRecord(ENTER_SENDS_STORAGE_KEY)).toBe("null");
    expect((JSON.parse(readRecord(SETTINGS_STORAGE_KEY) ?? "{}") as Partial<Settings>).enterSends).toBe(true);
  });

  it("keeps this device's choice when an older tab rewrites the record it loaded before", async () => {
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ enterSends: true }));
    const stale = readRecord(SETTINGS_STORAGE_KEY)!;

    await open();
    await act(async () => { update({ enterSends: false }); });
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ ...JSON.parse(stale), terminalFontSize: 18 }));
    await page.render(null);
    await open();

    expect(settings.enterSends).toBe(false);
    expect(settings.terminalFontSize).toBe(18);
  });

  it("keeps a choice made before: the old record's false, and this key's own true or false", async () => {
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ enterSends: false }));
    await open();

    expect([enterSendsOn(settings, true), enterSendsOn(settings, false)]).toEqual([false, false]);

    await act(async () => { update({ enterSends: true }); });

    expect(readRecord(ENTER_SENDS_STORAGE_KEY)).toBe("true");
    await page.render(null);
    await open();
    expect(settings.enterSends).toBe(true);
    expect(enterSendsOn(settings, true)).toBe(true);
  });

  it("draws the key bar another tab arranged, and keeps the keys that tab made, without saving them again", async () => {
    await open();
    const drawn = settings.keyBarItems;

    writeRecord(KEY_BAR_STORAGE_KEY, JSON.stringify({ items: [{ type: "key", key: "Escape" }, { type: "key", key: "F5" }], custom: null, history: true, controls: true }));
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ keyBarItems: [{ type: "key", key: "Escape" }, { type: "key", key: "F5" }] }));
    await storage(KEY_BAR_STORAGE_KEY);
    expect(settings.keyBarItems).toEqual([{ type: "key", key: "Escape" }, { type: "key", key: "F5" }]);

    writeRecord(KEY_BAR_OWN_STORAGE_KEY, JSON.stringify([{ type: "text", text: "git status", enter: true }]));
    await storage(KEY_BAR_OWN_STORAGE_KEY);
    expect(settings.keyBarOwnKeys).toEqual([{ type: "text", text: "git status", enter: true }]);
    expect(writes).toBe(0);

    // a save of something else in that tab hands this one the same bar, not a new one to redraw
    const taken = settings.keyBarItems;
    expect(taken).not.toBe(drawn);
    await storage(SETTINGS_STORAGE_KEY);
    expect(settings.keyBarItems).toBe(taken);
  });

  it("keeps keyBarRevision on a change of another setting while storage refuses every write", async () => {
    full = true;
    await open();
    await act(async () => { update(() => ({ keyBarOwnKeys: [{ type: "text", text: "git status", enter: true }] })); });
    expect(settings.keyBarRevision).toBe(1);

    await act(async () => { update({ keyBarHaptics: !settings.keyBarHaptics }); });

    expect(settings.keyBarOwnKeys).toEqual([{ type: "text", text: "git status", enter: true }]);
    expect(settings.keyBarRevision).toBe(1);
  });

  it("writes what a function patch sets over a newer value in storage this tab has not heard of", async () => {
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({}));
    await open();
    writeRecord(KEY_BAR_CUSTOM_STYLE_STORAGE_KEY, JSON.stringify("lean"));

    await act(async () => { update(() => ({ keyBarCustomStyle: "full" })); });

    expect(readRecord(KEY_BAR_CUSTOM_STYLE_STORAGE_KEY)).toBe(JSON.stringify("full"));
    expect(settings.keyBarCustomStyle).toBe("full");
  });

  it("ignores storage events for unrelated keys", async () => {
    await open();
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ shortcutOverrides: { palette: "ctrl+k" } }));

    await storage("ovis:unrelated");

    expect(settings.shortcutOverrides).toEqual({});
  });

  it("skips re-rendering language, store, and selector consumers when unrelated settings change", async () => {
    const renders = { lang: 0, i18n: 0, store: 0, font: 0, custom: 0 };
    let seenFont = undefined as number | null | undefined;
    let seenRows = "";
    let storeUpdate!: (patch: Partial<Settings>) => void;

    const LangConsumer = memo(function LangConsumer() {
      renders.lang += 1;
      useResolvedLanguage();
      return null;
    });
    const I18nConsumer = memo(function I18nConsumer() {
      renders.i18n += 1;
      useT();
      useLocale();
      return null;
    });
    const StoreConsumer = memo(function StoreConsumer() {
      renders.store += 1;
      storeUpdate = useSettingsStore().update;
      return null;
    });
    const FontConsumer = memo(function FontConsumer() {
      renders.font += 1;
      seenFont = useSettingsSelector((s) => s.terminalFontSize);
      return null;
    });
    const CustomEqConsumer = memo(function CustomEqConsumer() {
      renders.custom += 1;
      const slice = useSettingsSelector(
        (s) => ({ rows: s.sidebarRows }),
        (a, b) => a.rows === b.rows,
      );
      seenRows = slice.rows;
      return null;
    });

    await page.render(
      createElement(
        SettingsProvider,
        null,
        createElement(LangConsumer),
        createElement(I18nConsumer),
        createElement(StoreConsumer),
        createElement(FontConsumer),
        createElement(CustomEqConsumer),
      ),
    );
    expect(renders).toEqual({ lang: 1, i18n: 1, store: 1, font: 1, custom: 1 });
    expect(seenFont).toBe(DEFAULT_SETTINGS.terminalFontSize);
    expect(seenRows).toBe(DEFAULT_SETTINGS.sidebarRows);

    // Updating an unrelated operational setting must not re-render any of the narrow consumers.
    await act(async () => { storeUpdate({ lockedAgents: ["pc:w1:p1"], usageHidden: ["codex:1"] }); });
    expect(renders).toEqual({ lang: 1, i18n: 1, store: 1, font: 1, custom: 1 });

    // Updating terminalFontSize re-renders only FontConsumer.
    await act(async () => { storeUpdate({ terminalFontSize: 22 }); });
    expect(renders).toEqual({ lang: 1, i18n: 1, store: 1, font: 2, custom: 1 });
    expect(seenFont).toBe(22);

    // Updating sidebarRows to a different value re-renders only CustomEqConsumer.
    const nextRows = DEFAULT_SETTINGS.sidebarRows === "one" ? "two" : "one";
    await act(async () => { storeUpdate({ sidebarRows: nextRows }); });
    expect(renders).toEqual({ lang: 1, i18n: 1, store: 1, font: 2, custom: 2 });
    expect(seenRows).toBe(nextRows);
  });

  it("propagates terminalFontSize choices (including explicit resolved defaults and resets) to already-open tabs", async () => {
    await open();
    expect(settings.terminalFontSize).toBeNull();
    expect(terminalFontSize(settings, true)).toBe(13);
    expect(terminalFontSize(settings, false)).toBe(14);

    // Another tab explicitly picks the desktop default (14px): mirrored main value may match,
    // so the dedicated key event must update this open tab and stay 14px across mobile/desktop transitions.
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ terminalFontSize: 14 }));
    writeRecord(TERMINAL_FONT_SIZE_STORAGE_KEY, JSON.stringify({ value: 14, mirrored: 14 }));
    await storage(TERMINAL_FONT_SIZE_STORAGE_KEY);
    expect(settings.terminalFontSize).toBe(14);
    expect(terminalFontSize(settings, true)).toBe(14);
    expect(terminalFontSize(settings, false)).toBe(14);
    expect(writes).toBe(0);

    // Another tab explicitly picks 13px (mobile default): desktop viewport now resolves 13px too.
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ terminalFontSize: 13 }));
    writeRecord(TERMINAL_FONT_SIZE_STORAGE_KEY, JSON.stringify({ value: 13, mirrored: 13 }));
    await storage(TERMINAL_FONT_SIZE_STORAGE_KEY);
    expect(settings.terminalFontSize).toBe(13);
    expect(terminalFontSize(settings, false)).toBe(13);

    // Another tab resets to automatic (null): viewport-aware defaults resume.
    writeRecord(SETTINGS_STORAGE_KEY, JSON.stringify({ terminalFontSize: 13 }));
    writeRecord(TERMINAL_FONT_SIZE_STORAGE_KEY, JSON.stringify({ value: null, mirrored: 13 }));
    await storage(TERMINAL_FONT_SIZE_STORAGE_KEY);
    expect(settings.terminalFontSize).toBeNull();
    expect(terminalFontSize(settings, true)).toBe(13);
    expect(terminalFontSize(settings, false)).toBe(14);
  });

  it("compares shallow selector slices accurately via shallowEqual", () => {
    expect(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "x" })).toBe(true);
    expect(shallowEqual({ a: 1, b: "x" }, { a: 2, b: "x" })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 1, b: undefined } as Record<string, unknown>)).toBe(false);
  });
});
