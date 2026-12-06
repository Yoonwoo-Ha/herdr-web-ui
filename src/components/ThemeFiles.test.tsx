import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { loadSettings, SettingsProvider } from "../lib/settings.ts";
import type { Mode } from "../lib/themes.ts";
import { ThemeFiles } from "./ThemeFiles.tsx";

const VALID_THEME_JSON = JSON.stringify({
  name: "Late Import",
  dark: {
    base00: "#101216",
    base01: "#1a1d24",
    base02: "#242933",
    base03: "#5c6773",
    base04: "#8a94a3",
    base05: "#d8dee9",
    base06: "#e5e9f0",
    base07: "#eceff4",
    base08: "#bf616a",
    base09: "#d08770",
    base0A: "#ebcb8b",
    base0B: "#a3be8c",
    base0C: "#88c0d0",
    base0D: "#81a1c1",
    base0E: "#b48ead",
    base0F: "#5e81ac",
  },
});

function deferredFile(name: string, promise: Promise<string>): File {
  const file = new File(["{}"], name, { type: "application/json" });
  Object.defineProperty(file, "text", { configurable: true, value: () => promise });
  return file;
}

describe("ThemeFiles", () => {
  let page: Page;
  let savedStorage: PropertyDescriptor | undefined;

  beforeEach(() => {
    page = openPage();
    savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: page.window.localStorage });
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en-US"] });
    page.window.document.documentElement.style.setProperty("--bg", "#12100e");
  });

  afterEach(async () => {
    await page.close();
    if (savedStorage) Object.defineProperty(globalThis, "localStorage", savedStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });

  async function pick(file: File): Promise<void> {
    const input = page.one<HTMLInputElement>('input[type="file"]');
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event);
    });
  }

  it("imports a valid theme file while mounted", async () => {
    const imported: Array<readonly Mode[]> = [];
    const text = Promise.withResolvers<string>();
    await page.render(createElement(SettingsProvider, null, createElement(ThemeFiles, { onImported: (sides) => imported.push(sides) })));
    await pick(deferredFile("late-import.json", text.promise));

    await act(async () => {
      text.resolve(VALID_THEME_JSON);
      await text.promise;
    });

    expect(loadSettings().customThemes.themes.map((entry) => entry.name)).toEqual(["Late Import"]);
    expect(imported).toEqual([["dark"]]);
    expect(page.container.textContent).toContain("Imported Late Import.");
  });

  it.each([
    ["the settings tree unmounts", true],
    ["only ThemeFiles unmounts", false],
  ] as const)("does not write localStorage or update state when file.text() resolves after %s", async (_label, unmountProvider) => {
    const imported: Array<readonly Mode[]> = [];
    const text = Promise.withResolvers<string>();
    await page.render(createElement(SettingsProvider, null, createElement(ThemeFiles, { onImported: (sides) => imported.push(sides) })));
    await pick(deferredFile("late-import.json", text.promise));

    await page.render(unmountProvider ? null : createElement(SettingsProvider, null, null));

    const beforeSettings = page.window.localStorage.getItem("ovis:settings");
    const beforeThemes = page.window.localStorage.getItem("ovis:themes");

    await act(async () => {
      text.resolve(VALID_THEME_JSON);
      await text.promise;
    });

    expect(loadSettings().customThemes.themes).toEqual([]);
    expect(page.window.localStorage.getItem("ovis:settings")).toBe(beforeSettings);
    expect(page.window.localStorage.getItem("ovis:themes")).toBe(beforeThemes);
    expect(imported).toEqual([]);
  });

  it("ignores a rejected file.text() after unmount without calling state setters", async () => {
    const text = Promise.withResolvers<string>();
    await page.render(createElement(SettingsProvider, null, createElement(ThemeFiles, { onImported: () => {} })));
    await pick(deferredFile("broken.json", text.promise));

    await page.render(null);

    await act(async () => {
      text.reject(new Error("read failed"));
      await text.promise.catch(() => undefined);
    });

    expect(loadSettings().customThemes.themes).toEqual([]);
  });
});
