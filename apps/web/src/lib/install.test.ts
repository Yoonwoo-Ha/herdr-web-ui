import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { withGlobals } from "./test-helpers.ts";
import { installedState, installHelp, isAppWindow, type InstalledStateInput } from "./install.ts";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0";

function detect(modes: string[], rest: Partial<Omit<InstalledStateInput, "matches">> = {}): boolean {
  return installedState({
    matches: (query) => modes.some((mode) => query === `(display-mode: ${mode})`),
    iosStandalone: false,
    installedByEvent: false,
    relatedInstalled: false,
    previous: false,
    ...rest,
  });
}

describe("installedState", () => {
  it("recognizes installed window modes, excluding ordinary tabs", () => {
    for (const mode of ["standalone", "minimal-ui", "window-controls-overlay", "tabbed", "unframed"]) {
      expect(detect([mode]), mode).toBe(true);
    }
    expect(detect(["browser"])).toBe(false);
    expect(detect([])).toBe(false);
  });

  it("keeps the previous verdict only while fullscreen", () => {
    for (const previous of [true, false]) expect(detect(["fullscreen"], { previous })).toBe(previous);
    expect(detect(["browser"], { previous: true })).toBe(false);
  });

  it("takes each install signal in a tab and in fullscreen", () => {
    for (const signal of [{ iosStandalone: true }, { relatedInstalled: true }, { installedByEvent: true }]) {
      expect(detect(["browser"], signal), JSON.stringify(signal)).toBe(true);
      expect(detect(["fullscreen"], signal), JSON.stringify(signal)).toBe(true);
    }
  });
});

describe("related app refresh", () => {
  for (const trigger of ["focus", "visibilitychange"]) {
    for (const byEvent of [false, true]) {
      it(`detects uninstall on ${trigger} with appinstalled=${byEvent}`, async () => {
        const page = new EventTarget();
        const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
        let apps = [{ platform: "webapp" }];
        let query = Promise.resolve(apps);
        Object.assign(page, {
          top: page,
          matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
        });
        await withGlobals({
          window: page, document,
          navigator: { userAgent: CHROME, getInstalledRelatedApps: () => (query = Promise.resolve(apps)) },
        }, async () => {
          const modulePath = `./install.ts?refresh=${trigger}-${byEvent}`;
          const { useInstallPrompt } = await import(modulePath);
          await query;
          const State = () => String(useInstallPrompt().installed);
          expect(renderToStaticMarkup(createElement(State))).toBe("true");
          if (byEvent) page.dispatchEvent(new Event("appinstalled"));
          apps = [];

          (trigger === "focus" ? page : document).dispatchEvent(new Event(trigger));
          await query;

          expect(renderToStaticMarkup(createElement(State))).toBe("false");
        });
      });
    }
  }
});

it("counts an Ovis for Mac window as installed and Safari on the same Mac as a tab", async () => {
  for (const [userAgent, installed] of [[`${IPAD} OvisMac/1.0.0`, "true"], [IPAD, "false"]] as const) {
    const page = Object.assign(new EventTarget(), { matchMedia: () => Object.assign(new EventTarget(), { matches: false }) });
    await withGlobals({ window: page, navigator: { userAgent, maxTouchPoints: 0 } }, async () => {
      const { useInstallPrompt } = await import(`./install.ts?mac=${installed}`);
      const State = () => String(useInstallPrompt().installed);
      expect(renderToStaticMarkup(createElement(State))).toBe(installed);
    });
  }
});

describe("installHelp", () => {
  it("points iPhones and iPads (which report a Mac) at Add to Home Screen", () => {
    expect(installHelp({ userAgent: IPHONE, secure: false, maxTouchPoints: 5 })).toContain("Add to Home Screen");
    expect(installHelp({ userAgent: IPAD, secure: true, maxTouchPoints: 5 })).toContain("Add to Home Screen");
  });

  it("names the platform's own route elsewhere", () => {
    expect(installHelp({ userAgent: IPAD, secure: true, maxTouchPoints: 0 })).toContain("Add to Dock");
    expect(installHelp({ userAgent: ANDROID, secure: true, maxTouchPoints: 5 })).toContain("Add to Home screen");
    expect(installHelp({ userAgent: CHROME, secure: true, maxTouchPoints: 0 })).toContain("address bar");
    expect(installHelp({ userAgent: FIREFOX, secure: true, maxTouchPoints: 0 })).toContain("Chrome or Edge");
  });

  it("asks for HTTPS before anything else a browser needs to install", () => {
    expect(installHelp({ userAgent: CHROME, secure: false, maxTouchPoints: 0 })).toContain("HTTPS");
    expect(installHelp({ userAgent: ANDROID, secure: false, maxTouchPoints: 5 })).toContain("HTTPS");
  });
});

describe("isAppWindow", () => {
  const inWindow = (modes: string[], standalone = false): boolean => {
    return withGlobals({
      window: { matchMedia: (query: string) => ({ matches: modes.some((mode) => query === `(display-mode: ${mode})`) }) },
      navigator: { standalone },
    }, isAppWindow);
  };

  it("recognizes app windows and forgets the previous verdict in a tab", () => {
    expect(inWindow(["minimal-ui"])).toBe(true);
    expect(inWindow([], true)).toBe(true);
    expect(inWindow(["standalone"])).toBe(true);
    expect(inWindow(["browser"])).toBe(false);
  });
});
