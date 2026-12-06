import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act, createElement } from "react";

import type { AlertPrefs } from "../../shared/notify-policy.ts";
import * as i18n from "./i18n.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { SettingsProvider, useSettings } from "./settings.ts";
import { SETTINGS_STORAGE_KEY } from "./themeBoot.ts";
import { useAlertPrefs } from "./useAlerts.ts";

describe("useAlertPrefs", () => {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;

  beforeEach(() => {
    page = openPage();
    for (const [key, value] of Object.entries({ localStorage: page.window.localStorage })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    spyOn(i18n, "languageLoaded").mockReturnValue(true);
    spyOn(i18n, "loadLanguage").mockResolvedValue(undefined);
  });

  afterEach(async () => {
    mock.restore();
    await page.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const setLanguages = (languages: readonly string[]): void => {
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: languages });
  };

  it("updates alerts.language when the system language changes while language is set to system", async () => {
    setLanguages(["en-US"]);
    const seen: AlertPrefs[] = [];
    function Probe() {
      const { alerts } = useAlertPrefs(useSettings());
      seen.push(alerts);
      return null;
    }

    await page.render(createElement(SettingsProvider, null, createElement(Probe)));
    const initial = seen.at(-1)!;
    expect(initial.language).toBe("en");

    setLanguages(["ko-KR"]);
    await act(async () => {
      page.window.dispatchEvent(new page.window.Event("languagechange"));
      await Promise.resolve();
    });
    const korean = seen.at(-1)!;
    expect(korean.language).toBe("ko");
    expect(korean).not.toBe(initial);

    setLanguages(["ja-JP"]);
    await act(async () => {
      page.window.dispatchEvent(new page.window.Event("languagechange"));
      await Promise.resolve();
    });
    expect(seen.at(-1)!.language).toBe("ja");
  });

  it("keeps alerts stable on system languagechange when an explicit language is chosen", async () => {
    page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ language: "ko" }));
    setLanguages(["en-US"]);
    const seen: AlertPrefs[] = [];
    function Probe() {
      const { alerts } = useAlertPrefs(useSettings());
      seen.push(alerts);
      return null;
    }

    await page.render(createElement(SettingsProvider, null, createElement(Probe)));
    const initial = seen.at(-1)!;
    expect(initial.language).toBe("ko");

    setLanguages(["ja-JP"]);
    await act(async () => {
      page.window.dispatchEvent(new page.window.Event("languagechange"));
      await Promise.resolve();
    });
    expect(seen.at(-1)).toBe(initial);
    expect(seen.at(-1)!.language).toBe("ko");
  });
});
