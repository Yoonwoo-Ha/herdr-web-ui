import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { isLayoutResizing } from "../lib/resizeHold.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { FilePanelResizer } from "./FilePanelResizer.tsx";
import { SidebarResizer } from "./SidebarResizer.tsx";

describe("edge resizers release the global resize hold on lostpointercapture", () => {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;

  beforeEach(() => {
    page = openPage();
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
    Object.defineProperty(page.window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    for (const [key, value] of Object.entries({ localStorage: page.window.localStorage, HTMLElement: page.window.HTMLElement })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
  });

  afterEach(async () => {
    await page.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  });

  function wireCapture(el: HTMLDivElement): void {
    const captured = new Set<number>();
    el.setPointerCapture = (id: number) => { captured.add(id); };
    el.hasPointerCapture = (id: number) => captured.has(id);
    el.releasePointerCapture = (id: number) => { captured.delete(id); };
  }

  function pointer(type: string, pointerId: number, clientX: number): Event {
    return new page.window.PointerEvent(type, { bubbles: true, button: 0, pointerId, clientX }) as unknown as Event;
  }

  it.each([
    ["SidebarResizer", () => createElement("div", { className: "app" },
      createElement("div", { className: "sidebar" }, createElement(SidebarResizer, { width: 260, onResize: () => {} })))],
    ["FilePanelResizer", () => createElement("div", { className: "app" },
      createElement("div", { className: "file-panel" }, createElement(FilePanelResizer, { width: 360, onResize: () => {} })))],
  ] as const)("%s clears the hold and allows another drag after lostpointercapture without pointerup", async (_name, build) => {
    await page.render(createElement(SettingsProvider, null, build()));
    const handle = page.container.querySelector<HTMLDivElement>('[role="separator"]')!;
    expect(handle).not.toBeNull();
    const parent = handle.parentElement!;
    Object.defineProperty(parent, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 300, bottom: 800, width: 300, height: 800, x: 0, y: 0, toJSON: () => ({}) }),
    });
    wireCapture(handle);

    expect(isLayoutResizing()).toBe(false);
    act(() => { handle.dispatchEvent(pointer("pointerdown", 1, 300)); });
    expect(isLayoutResizing()).toBe(true);

    // A different pointer losing capture must not end pointer 1's active drag.
    act(() => { handle.dispatchEvent(pointer("lostpointercapture", 2, 300)); });
    expect(isLayoutResizing()).toBe(true);

    // Losing capture on pointer 1 without pointerup releases the hold and unlocks a fresh drag.
    act(() => { handle.dispatchEvent(pointer("lostpointercapture", 1, 300)); });
    expect(isLayoutResizing()).toBe(false);

    act(() => { handle.dispatchEvent(pointer("pointerdown", 3, 300)); });
    expect(isLayoutResizing()).toBe(true);
    act(() => { handle.dispatchEvent(pointer("pointerup", 3, 300)); });
    expect(isLayoutResizing()).toBe(false);
  });
});
