import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "./page.fixture.ts";

import * as i18n from "./i18n.ts";
import { SettingsProvider, useSettings } from "./settings.ts";
import { SETTINGS_STORAGE_KEY } from "./themeBoot.ts";

describe("the language SettingsProvider shows", () => {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;
  let shown: string[];

  beforeEach(() => {
    page = openPage();
    shown = [];
    page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ language: "ja" }));
    for (const [key, value] of Object.entries({ localStorage: page.window.localStorage })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    spyOn(i18n, "languageLoaded").mockImplementation((language) => language === "en");
  });

  afterEach(async () => {
    mock.restore();
    await page.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  function Probe() {
    shown.push(useSettings().resolvedLanguage);
    return null;
  }

  it("stays in the language it shows while the chosen one's dictionary is on its way, and switches once it is in", async () => {
    const arrived = Promise.withResolvers<void>();
    spyOn(i18n, "loadLanguage").mockImplementation(() => arrived.promise);
    await page.render(createElement(SettingsProvider, null, createElement(Probe)));
    expect(shown.at(-1)).toBe("en");
    await act(async () => { arrived.resolve(); await arrived.promise; });
    expect(shown.at(-1)).toBe("ja");
  });

  it("stays in the language it shows when the chosen one's dictionary cannot be fetched", async () => {
    const failed = Promise.withResolvers<void>();
    spyOn(i18n, "loadLanguage").mockImplementation(() => failed.promise);
    await page.render(createElement(SettingsProvider, null, createElement(Probe)));
    await act(async () => { failed.reject(new Error("offline")); await failed.promise.catch(() => undefined); });
    expect(shown).not.toContain("ja");
  });
});
