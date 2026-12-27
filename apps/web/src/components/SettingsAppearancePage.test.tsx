import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { translate } from "../lib/i18n.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { loadSettings, MOBILE_TERMINAL_QUERY, SettingsProvider, TERMINAL_LINE_HEIGHT_STORAGE_KEY } from "../lib/settings.ts";
import { AppearancePage } from "./SettingsAppearancePage.tsx";

describe("SettingsAppearancePage terminal line height", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage();
    page.setGlobals({
      ResizeObserver: page.window.ResizeObserver,
      IntersectionObserver: page.window.IntersectionObserver,
    });
  });

  afterEach(() => page.close());

  it("renders Terminal line height at 1.1× by default, steps by 0.05 within [1.0, 1.6], persists, and resets", async () => {
    await page.render(createElement(SettingsProvider, null, createElement(AppearancePage)));
    const group = () => page.one('[role="group"][aria-label="Terminal line height"]');
    const output = () => group().querySelector("output")!;
    const dec = () => page.one<HTMLButtonElement>('button[aria-label="Decrease terminal line height"]');
    const inc = () => page.one<HTMLButtonElement>('button[aria-label="Increase terminal line height"]');

    expect(output().textContent).toBe("1.1×");

    // Step up: 1.1 -> 1.15 -> 1.2
    await act(async () => inc().click());
    expect(output().textContent).toBe("1.15×");
    expect(loadSettings().terminalLineHeight).toBe(1.15);
    expect(JSON.parse(page.window.localStorage.getItem(TERMINAL_LINE_HEIGHT_STORAGE_KEY) ?? "null")).toBe(1.15);

    await act(async () => inc().click());
    expect(output().textContent).toBe("1.2×");

    // Restore default via SettingsRow reset button
    const reset = page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Terminal line height"]');
    await act(async () => reset.click());
    expect(output().textContent).toBe("1.1×");
    expect(loadSettings().terminalLineHeight).toBeNull();

    // Step down to the floor and check aria-disabled
    await act(async () => dec().click());
    expect(output().textContent).toBe("1.05×");
    await act(async () => dec().click());
    expect(output().textContent).toBe("1.0×");
    expect(dec().getAttribute("aria-disabled")).toBe("true");
    await act(async () => dec().click());
    expect(output().textContent).toBe("1.0×");

    // Step up to ceiling 1.6× and check aria-disabled
    for (let i = 0; i < 12; i += 1) {
      await act(async () => inc().click());
    }
    expect(output().textContent).toBe("1.6×");
    expect(inc().getAttribute("aria-disabled")).toBe("true");
    await act(async () => inc().click());
    expect(output().textContent).toBe("1.6×");
  });

  it("defaults to 13px and 1.0× on narrow/mobile screens, persists overrides, and resets to mobile defaults", async () => {
    page.window.matchMedia = ((query: string) => ({
      matches: query === MOBILE_TERMINAL_QUERY,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof page.window.matchMedia;
    await page.render(createElement(SettingsProvider, null, createElement(AppearancePage)));
    const sizeInput = () => page.one<HTMLInputElement>('input[aria-label="Terminal font size"]');
    const incSize = () => page.one<HTMLButtonElement>('button[aria-label="Increase terminal font size"]');
    const lineOutput = () => page.one('[role="group"][aria-label="Terminal line height"] output');
    const incLine = () => page.one<HTMLButtonElement>('button[aria-label="Increase terminal line height"]');

    expect(sizeInput().value).toBe("13");
    expect(lineOutput().textContent).toBe("1.0×");
    expect(page.container.querySelector('button[aria-label="Restore defaults: Terminal font"]')).toBeNull();
    expect(page.container.querySelector('button[aria-label="Restore defaults: Terminal line height"]')).toBeNull();

    await act(async () => incSize().click());
    await act(async () => incLine().click());
    expect(sizeInput().value).toBe("14");
    expect(lineOutput().textContent).toBe("1.05×");
    expect(loadSettings().terminalFontSize).toBe(14);
    expect(loadSettings().terminalLineHeight).toBe(1.05);

    await act(async () => page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Terminal font"]').click());
    await act(async () => page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Terminal line height"]').click());
    expect(sizeInput().value).toBe("13");
    expect(lineOutput().textContent).toBe("1.0×");
    expect(loadSettings().terminalFontSize).toBeNull();
    expect(loadSettings().terminalLineHeight).toBeNull();
  });

  it("records a deliberate typed font size matching the resolved default while leaving untouched inputs automatic", async () => {
    await page.render(createElement(SettingsProvider, null, createElement(AppearancePage)));
    const sizeInput = () => page.one<HTMLInputElement>('input[aria-label="Terminal font size"]');

    // Focus and blur without editing leaves the setting automatic (null)
    await act(async () => {
      sizeInput().focus();
      sizeInput().blur();
    });
    expect(loadSettings().terminalFontSize).toBeNull();

    // Explicitly typing the desktop default (14) and pressing Enter persists 14
    await page.type(sizeInput(), "");
    await page.type(sizeInput(), "14");
    await act(async () => {
      sizeInput().dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event);
    });
    expect(loadSettings().terminalFontSize).toBe(14);

    // Reset back to automatic, type 14 again, and unmount without blur: unmount commit persists 14
    await act(async () => page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Terminal font"]').click());
    expect(loadSettings().terminalFontSize).toBeNull();
    await page.type(sizeInput(), "");
    await page.type(sizeInput(), "14");
    await page.render(createElement("div"));
    expect(loadSettings().terminalFontSize).toBe(14);
  });

  it("offers the rows of the list only where these screens open, and leaves the choice as it is", async () => {
    const offers = async (language: "en" | "ja" = "en"): Promise<boolean> => {
      await page.render(createElement("div"));
      await page.render(createElement(SettingsProvider, null, createElement(AppearancePage)));
      // the rest of the group stays
      page.one(`[role="group"][aria-label="${translate(language, "Agents order")}"]`);
      return page.container.querySelector(`[role="group"][aria-label="${translate(language, "Sidebar rows")}"]`) !== null;
    };
    page.setGlobals({ localStorage: page.window.localStorage });
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", sidebarRows: "two" }));
    expect(await offers()).toBe(true);
    page.window.document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-new-first" content="1">');
    expect(await offers()).toBe(false);
    expect(loadSettings().sidebarRows).toBe("two");
    // somebody went back to today's on this device; Japanese, which the new ones speak too, does not bring them back
    page.window.localStorage.setItem("ovis:screens", "today");
    expect(await offers()).toBe(true);
    page.window.localStorage.removeItem("ovis:screens");
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "ja", sidebarRows: "two" }));
    expect(await offers("ja")).toBe(false);
  });
});
