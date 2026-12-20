import type { DeviceNoticeWire } from "./deviceNoticeWire.fixture.ts";
import type { Page } from "./page.fixture.ts";

/** The storage, navigation and live connections App expects on top of openPage's DOM globals. */
export function installAppGlobals(page: Page, WebSocket: typeof DeviceNoticeWire) {
  const { window } = page;
  Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => true });
  Object.defineProperty(window.navigator, "platform", { configurable: true, value: "Linux" });
  page.setGlobals({
    localStorage: window.localStorage, sessionStorage: window.sessionStorage, location: window.location, history: window.history,
    WebSocket, EventSource: class extends EventTarget { close() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    __HERDR_TEST_HOOKS__: false,
  });
}
