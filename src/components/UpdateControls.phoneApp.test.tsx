import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PreviewAppUpdate } from "./UpdateControls.tsx";

/**
 * The Android app's HerdrShell.previewUpdate (HerdrShellPlugin, PreviewUpdater), answered as the native side does: a
 * build with a feed answers its phase, its name and, in the Nightly, Get beta updates as the channel, kept across calls.
 */
function androidApp(build: { name?: string; feed: boolean; nightly: boolean }) {
  const calls: Record<string, unknown>[] = [];
  let betaUpdates = true;
  const state = () => ({
    version: "1.0.12-nightly.5540",
    phase: build.feed ? "latest" : "off",
    ...(build.name === undefined ? {} : { name: build.name }),
    ...(build.feed && build.nightly ? { channel: betaUpdates ? "beta" : "stable" } : {}),
  });
  const capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => "android",
    PluginHeaders: [{ name: "HerdrShell", methods: [{ name: "previewUpdate" }] }],
    nativePromise: async (_plugin: string, _method: string, options: Record<string, unknown> = {}) => {
      calls.push(options);
      if (options.action === "channel" && build.nightly) betaUpdates = options.channel === "beta";
      return state();
    },
  };
  return { capacitor, calls };
}

let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(async () => {
  await page.close();
  delete (globalThis as { Capacitor?: unknown }).Capacitor;
});

const mount = async (capacitor: object) => {
  Object.assign(globalThis, { Capacitor: capacitor });
  await page.render(createElement(SettingsProvider, null, createElement(PreviewAppUpdate)));
  // the app's first answer
  await act(async () => {});
};
const betaSwitch = () => page.container.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Get beta updates"]');
const section = () => page.container.querySelector('[data-section="preview-app-update"]');

describe("the Android app's own updates in About", () => {
  it("shows the Nightly by its name with Get beta updates on by default", async () => {
    await mount(androidApp({ name: "Ovis Nightly", feed: true, nightly: true }).capacitor);
    expect(section()?.getAttribute("aria-label")).toBe("Ovis Nightly");
    expect(page.container.textContent).toContain("Running v1.0.12-nightly.5540");
    expect(betaSwitch()?.getAttribute("aria-checked")).toBe("true");
  });

  it("turns Get beta updates off and on in the app, and follows the app's answer", async () => {
    const { capacitor, calls } = androidApp({ name: "Ovis Nightly", feed: true, nightly: true });
    await mount(capacitor);
    await act(async () => { betaSwitch()!.click(); });
    expect(calls.at(-1)).toEqual({ action: "channel", channel: "stable" });
    expect(betaSwitch()?.getAttribute("aria-checked")).toBe("false");
    await act(async () => { betaSwitch()!.click(); });
    expect(calls.at(-1)).toEqual({ action: "channel", channel: "beta" });
    expect(betaSwitch()?.getAttribute("aria-checked")).toBe("true");
  });

  it("has no switch in the preview build, which an app from before the name is", async () => {
    await mount(androidApp({ name: "Ovis Preview", feed: true, nightly: false }).capacitor);
    expect(section()?.getAttribute("aria-label")).toBe("Ovis Preview");
    expect(betaSwitch()).toBeNull();
    await page.close();
    page = openPage();
    await mount(androidApp({ feed: true, nightly: false }).capacitor);
    expect(section()?.getAttribute("aria-label")).toBe("Ovis Preview");
    expect(betaSwitch()).toBeNull();
  });

  it("draws nothing in the store app, which has no feed", async () => {
    await mount(androidApp({ name: "Ovis", feed: false, nightly: false }).capacitor);
    expect(section()).toBeNull();
    expect(betaSwitch()).toBeNull();
  });
});
