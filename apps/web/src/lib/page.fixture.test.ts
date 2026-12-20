import { describe, expect, it, jest, spyOn } from "bun:test";
import { createElement } from "react";

import * as i18n from "./i18n.ts";
import { openPage } from "./page.fixture.ts";
import { SettingsProvider } from "./settings.ts";
import { SETTINGS_STORAGE_KEY } from "./themeBoot.ts";

describe("a page", () => {
  // the settings set the language `t()` reads outside a component as they render (settings.ts); a page that leaves it
  // changed would show the next test file in the same bun process another language
  it("restores the language and browser globals after loading settings from page storage", async () => {
    const incoming = i18n.currentLanguage();
    i18n.setCurrentLanguage("ja");
    try {
      const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
      const frame = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
      const page = openPage();
      const loaded = spyOn(i18n, "languageLoaded").mockReturnValue(true);
      page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ language: "ko" }));
      page.setGlobals({ localStorage: page.window.localStorage, requestAnimationFrame: () => 1 });
      try {
        await page.render(createElement(SettingsProvider, null));
        expect(i18n.currentLanguage()).toBe("ko");
      } finally {
        loaded.mockRestore();
        await page.close();
      }
      expect(i18n.currentLanguage()).toBe("ja");
      expect(Object.getOwnPropertyDescriptor(globalThis, "localStorage")).toEqual(storage);
      expect(Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame")).toEqual(frame);
    } finally {
      i18n.setCurrentLanguage(incoming);
    }
  });

  it("cancels pending window timers when it closes so callbacks never reach the next page", async () => {
    const fired: string[] = [];
    jest.useFakeTimers();
    try {
      const first = openPage();
      first.window.setTimeout(() => { fired.push("timeout"); }, 20);
      first.window.setInterval(() => { fired.push("interval"); }, 10);
      await first.close();

      const second = openPage();
      try {
        jest.advanceTimersByTime(60);
        expect(fired).toEqual([]);
      } finally {
        await second.close();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it("delegates window timers to jest.useFakeTimers() enabled after the page opens", async () => {
    const page = openPage();
    const fired: string[] = [];
    jest.useFakeTimers();
    try {
      page.window.setTimeout(() => { fired.push("timeout"); }, 100);
      page.window.setInterval(() => { fired.push("interval"); }, 50);
      jest.advanceTimersByTime(100);
      expect(fired).toEqual(["interval", "timeout", "interval"]);
    } finally {
      jest.useRealTimers();
      await page.close();
    }
  });
});
