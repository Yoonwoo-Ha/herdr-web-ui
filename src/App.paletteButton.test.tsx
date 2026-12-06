import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { SessionSnapshot } from "../shared/protocol.ts";
import { indexedAccountStore } from "./lib/account/store.ts";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { GhosttyTerminal } from "./lib/ghostty/terminal.ts";
import { openPage, type Page } from "./lib/page.fixture.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSelection } from "./lib/useSplitView.ts";
import { App } from "./App.tsx";

const snapshot: SessionSnapshot = {
  ...NOTICE_SNAPSHOT,
  workspaces: [
    { workspace_id: "w1", label: "Alpha", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null },
  ],
  tabs: [
    { tab_id: "t1", workspace_id: "w1", label: "Alpha tab", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
  ],
  panes: [
    { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term1", revision: 1, focused: true, agent_status: "idle", restore_error: "No test terminal" },
  ],
};

describe("header palette button visibility (#3447 item 5a)", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage("http://localhost:4881/");
  });

  afterEach(async () => {
    await page.close();
  });

  async function renderApp(width: number, sidebarRows: "one" | "two", check: () => Promise<void> | void): Promise<void> {
    const originals = new Map<string, PropertyDescriptor | undefined>();
    const install = (key: string, value: unknown): void => {
      originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    };
    const { window } = page;
    const matchesQuery = (query: string): boolean => {
      if (query === "(min-width: 769px)") return width >= 769;
      if (query === "(max-width: 768px)") return width <= 768;
      if (query === "(hover: hover) and (pointer: fine)") return width >= 769;
      return false;
    };
    const matchMedia = (query: string) => Object.assign(new EventTarget(), { matches: matchesQuery(query), media: query });
    Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
    window.happyDOM.setViewport({ width, height: width >= 769 ? 900 : 844 });
    Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => true });
    Object.defineProperty(window.navigator, "platform", { configurable: true, value: "Linux" });
    install("localStorage", window.localStorage);
    install("sessionStorage", window.sessionStorage);
    install("location", window.location);
    install("history", window.history);
    Object.defineProperty(window.history, "go", { configurable: true, value: () => {} });
    install("matchMedia", matchMedia);
    install("HTMLElement", window.HTMLElement);
    install("HTMLInputElement", window.HTMLInputElement);
    install("HTMLTextAreaElement", window.HTMLTextAreaElement);
    install("Element", window.Element);
    install("Node", window.Node);
    install("requestAnimationFrame", window.requestAnimationFrame.bind(window));
    install("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
    install("MutationObserver", class { observe() {} disconnect() {} });
    install("ResizeObserver", class { observe() {} disconnect() {} });
    install("WebSocket", DeviceNoticeWire);
    install("EventSource", class extends EventTarget { close() {} });
    install("__HERDR_TEST_HOOKS__", false);

    const styleEl = window.document.createElement("style");
    styleEl.textContent = [
      readFileSync(join(import.meta.dir, "styles.css"), "utf8"),
      readFileSync(join(import.meta.dir, "components", "Sidebar.css"), "utf8"),
    ].join("\n");
    window.document.head.appendChild(styleEl);

    const terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
    const account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), window.location.href);
      if (pathname === "/api/health") return Response.json({ auth: { required: false, authenticated: true, role: "drive" }, herdr: { version: "0.9.5", protocol: 22 } });
      if (pathname === "/api/machines") return Response.json({ machines: [
        { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot },
      ] });
      return new Response(null, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));

    try {
      window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", sidebarRows }));
      storeSelection("local", "p1");
      await page.render(createElement(SettingsProvider, null, createElement(App)));
      await check();
    } finally {
      await page.render(null);
      terminal.mockRestore();
      account.mockRestore();
      fetch.mockRestore();
      for (const [key, previous] of originals) {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  }

  it("hides .palette-button on desktop when one-line sidebar rows show +, and shows it when collapsed", async () => {
    await renderApp(1440, "one", async () => {
      expect(page.container.querySelector(".header-side .new-workspace-button")).not.toBeNull();
      const palette = page.one<HTMLButtonElement>(".header-side .palette-button");
      expect(getComputedStyle(palette).display).toBe("none");

      await act(async () => { page.one<HTMLButtonElement>(".header-side .sidebar-toggle").click(); });
      expect(page.container.querySelector(".header-side .new-workspace-button")).toBeNull();
      expect(getComputedStyle(palette).display).not.toBe("none");
    });
  });

  it("shows .palette-button on desktop when two-line sidebar rows omit +", async () => {
    await renderApp(1440, "two", () => {
      expect(page.container.querySelector(".header-side .new-workspace-button")).toBeNull();
      const palette = page.one<HTMLButtonElement>(".header-side .palette-button");
      expect(getComputedStyle(palette).display).not.toBe("none");
    });
  });

  it("keeps .palette-button hidden on phones", async () => {
    await renderApp(390, "two", () => {
      const palette = page.one<HTMLButtonElement>(".header-side .palette-button");
      expect(getComputedStyle(palette).display).toBe("none");
    });
  });
});
