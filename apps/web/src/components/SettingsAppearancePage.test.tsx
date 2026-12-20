import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { loadSettings, SettingsProvider, TERMINAL_LINE_HEIGHT_STORAGE_KEY } from "../lib/settings.ts";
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

  it("renders Terminal line height at 1.2× by default, steps by 0.05 within [1.0, 1.6], persists, and resets", async () => {
    await page.render(createElement(SettingsProvider, null, createElement(AppearancePage)));
    const group = () => page.one('[role="group"][aria-label="Terminal line height"]');
    const output = () => group().querySelector("output")!;
    const dec = () => page.one<HTMLButtonElement>('button[aria-label="Decrease terminal line height"]');
    const inc = () => page.one<HTMLButtonElement>('button[aria-label="Increase terminal line height"]');

    expect(output().textContent).toBe("1.2×");

    // Step up: 1.2 -> 1.25 -> 1.3
    await act(async () => inc().click());
    expect(output().textContent).toBe("1.25×");
    expect(loadSettings().terminalLineHeight).toBe(1.25);
    expect(JSON.parse(page.window.localStorage.getItem(TERMINAL_LINE_HEIGHT_STORAGE_KEY) ?? "null")).toBe(1.25);

    await act(async () => inc().click());
    expect(output().textContent).toBe("1.3×");

    // Restore default via SettingsRow reset button
    const reset = page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Terminal line height"]');
    await act(async () => reset.click());
    expect(output().textContent).toBe("1.2×");
    expect(loadSettings().terminalLineHeight).toBe(1.2);

    // Step down to floor 1.0× (4 steps from 1.2×) and check aria-disabled
    await act(async () => dec().click());
    expect(output().textContent).toBe("1.15×");
    await act(async () => dec().click());
    expect(output().textContent).toBe("1.1×");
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
});
