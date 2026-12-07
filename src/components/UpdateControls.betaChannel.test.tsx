import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";

import { DESKTOP_APP_UPDATES, type UpdateChannel, type UpdateStatus } from "../../shared/update.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { UpdatesModel } from "../lib/updates.ts";
import { SettingsBare } from "./SettingsControls.tsx";
import { UpdateControls } from "./UpdateControls.tsx";

Object.assign(globalThis, { __APP_VERSION__: "0.5.11-beta.3" });

const desktopServer = {
  status: {
    managed: false, auto_update: false, phase: "idle", current_revision: null, latest_revision: null,
    current_version: null, latest_version: null, available: false, checked_at: null, blocked_reason: DESKTOP_APP_UPDATES, error: null,
  } satisfies UpdateStatus,
  error: null, busy: false, needsReload: false, reload: null, notes: null, installed: null,
  request: async () => undefined, failure: null, offered: null,
} as unknown as UpdatesModel;

/** The app's preload bridge (app/electron/src/preload.ts ovisUpdate), answered as main does: the state follows a written channel */
function appBridge(channel: UpdateChannel | null, withSwitch = true) {
  const chosen: UpdateChannel[] = [];
  const listeners = new Set<(state: unknown) => void>();
  let state = { version: "0.5.11-beta.3", phase: "latest", update: null, percent: null, error: null, channel };
  const bridge = {
    current: async () => null, onChange: () => () => {}, install: async () => {}, close: () => {},
    state: async () => state,
    onState: (listener: (state: unknown) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    check: async () => {},
    ...(withSwitch ? {
      setChannel: async (next: UpdateChannel) => {
        chosen.push(next);
        state = { ...state, channel: next };
        for (const listener of listeners) listener(state);
      },
    } : {}),
  };
  return { bridge, chosen };
}

let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(async () => { await page.close(); });

const mount = async (bridge: object) => {
  Object.assign(page.window, { ovisUpdate: bridge });
  await page.render(createElement(SettingsProvider, null,
    createElement(SettingsBare.Provider, { value: true }, createElement(UpdateControls, { updates: desktopServer }))));
  // the bridge's first answer
  await act(async () => {});
};
const betaSwitch = () => page.container.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Get beta updates"]');

describe("Get beta updates in About", () => {
  it("shows the channel the app follows, with its line under the switch", async () => {
    await mount(appBridge("beta").bridge);
    expect(betaSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(betaSwitch()?.closest(".settings-row")?.querySelector(".update-channel-note")).not.toBeNull();
  });

  it("hands the chosen channel to the app, and follows the app's answer", async () => {
    const { bridge, chosen } = appBridge("beta");
    await mount(bridge);
    await act(async () => { betaSwitch()!.click(); });
    expect(chosen).toEqual(["stable"]);
    expect(betaSwitch()?.getAttribute("aria-checked")).toBe("false");
    await act(async () => { betaSwitch()!.click(); });
    expect(chosen).toEqual(["stable", "beta"]);
    expect(betaSwitch()?.getAttribute("aria-checked")).toBe("true");
  });

  it("is not drawn where the app offers no channel (Windows, a staging build) or from an app from before the switch", async () => {
    await mount(appBridge(null).bridge);
    expect(page.container.textContent).toContain("Running v0.5.11-beta.3");
    expect(betaSwitch()).toBeNull();
    await page.close();
    page = openPage();
    await mount(appBridge("stable", false).bridge);
    expect(page.container.textContent).toContain("Running v0.5.11-beta.3");
    expect(betaSwitch()).toBeNull();
  });

  it("is not drawn in a browser, where there is no app", async () => {
    await page.render(createElement(SettingsProvider, null,
      createElement(SettingsBare.Provider, { value: true }, createElement(UpdateControls, { updates: desktopServer }))));
    expect(betaSwitch()).toBeNull();
  });
});
