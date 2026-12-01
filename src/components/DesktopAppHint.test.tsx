import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import { SettingsProvider } from "../lib/settings.ts";
import { DesktopAppHint } from "./DesktopAppHint.tsx";

const MAC_APP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/0.5.10 Safari/605.1.15 OvisMac/0.5.10";
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ELECTRON = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Ovis/0.5.13 Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36";

describe("the desktop app hint", () => {
  let page: Page;

  afterEach(async () => {
    await page.close();
    Reflect.deleteProperty(globalThis, "__APP_VERSION__");
  });

  const open = async (userAgent: string, version = "0.5.14") => {
    Object.assign(globalThis, { __APP_VERSION__: version });
    page = openPage();
    Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: userAgent });
    await page.render(<SettingsProvider><DesktopAppHint /></SettingsProvider>);
  };
  const hint = () => page.container.querySelector('[data-testid="desktop-app-hint"]');

  it("shows in the Mac app window, with a download link to the desktop app", async () => {
    await open(MAC_APP);
    expect(hint()).not.toBeNull();
    expect(page.one<HTMLAnchorElement>('[data-testid="desktop-app-hint"] a').href).toBe("https://ovis.sh/");
  });

  it.each([["a browser", SAFARI], ["the desktop app", ELECTRON]])("does not show in %s", async (_where, userAgent) => {
    await open(userAgent);
    expect(hint()).toBeNull();
  });

  it.each(["0.5.13", "0.5.14-beta.6", "0.5.14-rc.1"])("does not show on %s, before the desktop app's first stable release with sign-in", async (version) => {
    await open(MAC_APP, version);
    expect(hint()).toBeNull();
  });

  it("shows on a later stable release", async () => {
    await open(MAC_APP, "0.6.0");
    expect(hint()).not.toBeNull();
  });

  it("stays closed once dismissed, also in a later window", async () => {
    await open(MAC_APP);
    await act(async () => { page.one<HTMLButtonElement>('[data-testid="desktop-app-hint"] button').click(); });
    expect(hint()).toBeNull();
    await page.render(null);
    await page.render(<SettingsProvider><DesktopAppHint /></SettingsProvider>);
    expect(hint()).toBeNull();
  });
});
