import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement, useState } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BackgroundTasks } from "./BackgroundTasks.tsx";

let page: Page;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const descriptors = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  page = openPage();
  const values = {
    Node: page.window.Node,
    Element: page.window.Element,
    HTMLElement: page.window.HTMLElement,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  };
  for (const [key, value] of Object.entries(values)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () =>
    Response.json({ tasks: [], runs: [], moreRunning: 0, serverTime: Date.now() }), { preconnect: globalThis.fetch.preconnect }));
});

afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  descriptors.clear();
});

function Harness() {
  const [openRequest, setOpenRequest] = useState(0);
  const [showFooter, setShowFooter] = useState(true);
  return createElement(SettingsProvider, null,
    createElement("div", null,
      showFooter && createElement("button", {
        id: "footer-btn",
        type: "button",
        onClick: () => setOpenRequest((n) => n + 1),
      }, "Waiting for background tasks…"),
      createElement("button", {
        id: "hide-footer",
        type: "button",
        onClick: () => setShowFooter(false),
      }, "Hide footer"),
      createElement(BackgroundTasks, { paneId: "w1:p1", count: 2, omo: false, subagents: true, openRequest }),
    ),
  );
}

describe("BackgroundTasks focus management", () => {
  it("moves focus into the tasks panel when opened from the footer button and restores focus on Escape", async () => {
    await page.render(createElement(Harness));
    const footer = page.one<HTMLButtonElement>("#footer-btn");
    footer.focus();
    expect(document.activeElement?.id).toBe("footer-btn");

    await act(async () => {
      footer.click();
      await Promise.resolve();
    });
    const dialog = page.one<HTMLDivElement>(".bg-tasks-menu[role='dialog']");
    expect(dialog.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement === dialog).toBe(true);

    // Escape closes the dialog and restores focus to the footer trigger.
    await act(async () => {
      page.window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(page.container.querySelector(".bg-tasks-menu")).toBeNull();
    expect(document.activeElement === footer).toBe(true);

    // Clicking again reopens and moves focus into the dialog; if the footer disappears before Escape, focus falls back to the chip toggle.
    await act(async () => {
      footer.click();
      await Promise.resolve();
    });
    const reopened = page.one<HTMLDivElement>(".bg-tasks-menu[role='dialog']");
    expect(document.activeElement === reopened).toBe(true);
    await act(async () => { page.one<HTMLButtonElement>("#hide-footer").click(); });
    reopened.focus();
    await act(async () => {
      page.window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.activeElement === page.one(".bg-tasks-toggle")).toBe(true);
  });
});
