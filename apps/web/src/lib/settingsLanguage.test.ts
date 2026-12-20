import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "./page.fixture.ts";

import * as dictionaries from "./i18n/dictionaries.ts";
import { DICTIONARIES } from "./i18n/dictionaries.ts";
import { currentLocale, setCurrentLanguage, t } from "./i18n.ts";
import { SettingsProvider, useSettings } from "./settings.ts";
import { SETTINGS_STORAGE_KEY } from "./themeBoot.ts";

describe("the language SettingsProvider shows", () => {
  let page: Page;
  let shown: string[];

  beforeEach(() => {
    page = openPage();
    shown = [];
    page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ language: "ja" }));
    page.setGlobals({ localStorage: page.window.localStorage });
    spyOn(dictionaries, "languageLoaded").mockImplementation((language) => language === "en");
  });

  afterEach(async () => {
    mock.restore();
    await page.close();
  });

  function Probe() {
    shown.push(useSettings().resolvedLanguage);
    return null;
  }

  it("stays in the language it shows while the chosen one's dictionary is on its way, and switches once it is in", async () => {
    const arrived = Promise.withResolvers<void>();
    spyOn(dictionaries, "loadLanguage").mockImplementation(() => arrived.promise);
    await page.render(createElement(SettingsProvider, null, createElement(Probe)));
    expect(shown.at(-1)).toBe("en");
    await act(async () => { arrived.resolve(); await arrived.promise; });
    expect(shown.at(-1)).toBe("ja");
  });

  it("stays in the language it shows when the chosen one's dictionary cannot be fetched", async () => {
    const failed = Promise.withResolvers<void>();
    spyOn(dictionaries, "loadLanguage").mockImplementation(() => failed.promise);
    await page.render(createElement(SettingsProvider, null, createElement(Probe)));
    await act(async () => { failed.reject(new Error("offline")); await failed.promise.catch(() => undefined); });
    expect(shown).not.toContain("ja");
  });
  it("has t() outside a component follow the language it switches to", async () => {
    const arrived = Promise.withResolvers<void>();
    spyOn(dictionaries, "loadLanguage").mockImplementation(() => arrived.promise);
    const shipped = DICTIONARIES.ja;
    DICTIONARIES.ja = { ...shipped, "Rename pane": "ペインの名前を変更" };
    try {
      await page.render(createElement(SettingsProvider, null, createElement(Probe)));
      expect([t("Rename pane"), currentLocale()]).toEqual(["Rename pane", "en-US"]);
      await act(async () => { arrived.resolve(); await arrived.promise; });
      expect([t("Rename pane"), currentLocale()]).toEqual(["ペインの名前を変更", "ja-JP"]);
    } finally {
      if (shipped === undefined) delete DICTIONARIES.ja;
      else DICTIONARIES.ja = shipped;
      setCurrentLanguage("en");
    }
  });
});
