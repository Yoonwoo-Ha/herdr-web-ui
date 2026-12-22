import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { isLayoutResizing } from "../lib/resizeHold.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { FilePanelResizer } from "./FilePanelResizer.tsx";
import { SidebarResizer } from "./SidebarResizer.tsx";

describe("edge resizers", () => {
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
    page.setGlobals({ localStorage: page.window.localStorage });
  });

  afterEach(async () => {
    await page.close();
  });

  function wireCapture(el: HTMLDivElement): void {
    const captured = new Set<number>();
    el.setPointerCapture = (id: number) => { captured.add(id); };
    el.hasPointerCapture = (id: number) => captured.has(id);
    el.releasePointerCapture = (id: number) => { captured.delete(id); };
  }

  function pointer(type: string, pointerId: number, clientX: number): Event {
    return new page.window.PointerEvent(type, { bubbles: true, button: 0, buttons: type === "pointerdown" || type === "pointermove" ? 1 : 0, pointerId, clientX }) as unknown as Event;
  }

  it("does not subtract a sidebar peek from the docked panel's available width", async () => {
    Object.defineProperty(page.window, "innerWidth", { configurable: true, value: 1200 });
    await page.render(<SettingsProvider><div className="app sidebar-collapsed"><div className="app-body">
      <aside className="sidebar is-peek" />
      <aside className="file-panel"><FilePanelResizer width={600} onResize={() => {}} /></aside>
    </div></div></SettingsProvider>);
    page.one(".sidebar").getBoundingClientRect = () => new DOMRect(0, 0, 300, 800);
    page.one(".file-panel").getBoundingClientRect = () => new DOMRect(600, 0, 600, 800);
    act(() => { page.window.dispatchEvent(new page.window.Event("resize")); });
    const handle = page.one(".file-panel-resizer");
    expect(handle.getAttribute("aria-valuenow")).toBe("600");
    expect(handle.getAttribute("aria-valuemax")).toBe("720");
  });

  it("applies the current sidebar width on release before the next resize notification", async () => {
    const sizes: (number | null)[] = [];
    await page.render(<SettingsProvider><div className="app"><div className="app-body">
      <aside className="sidebar" />
      <aside className="file-panel"><FilePanelResizer width={400} onResize={size => sizes.push(size)} /></aside>
    </div></div></SettingsProvider>);
    let sidebarWidth = 300;
    page.one(".sidebar").getBoundingClientRect = () => new DOMRect(0, 0, sidebarWidth, 800);
    page.one(".file-panel").getBoundingClientRect = () => new DOMRect(880, 0, 400, 800);
    act(() => { page.window.dispatchEvent(new page.window.Event("resize")); });
    const handle = page.one<HTMLDivElement>(".file-panel-resizer");
    wireCapture(handle);
    act(() => {
      handle.dispatchEvent(pointer("pointerdown", 1, 880));
      handle.dispatchEvent(pointer("pointermove", 1, 680));
      sidebarWidth = 520;
      handle.dispatchEvent(pointer("pointerup", 1, 680));
    });
    expect(sizes).toEqual([440]);
    expect(page.window.localStorage.getItem("ovis:file-panel-width")).toBe("440");
    expect(page.one<HTMLElement>(".app").style.getPropertyValue("--file-panel-user-w")).toBe("440px");
  });

  it("reports both edges within their limits at half-pixel widths and reserves space for the terminal", async () => {
    Object.defineProperty(page.window, "innerWidth", { configurable: true, value: 981 });
    const sizes: (number | null)[] = [];
    await page.render(<SettingsProvider><div className="app-body">
      <aside className="sidebar"><SidebarResizer width={520} onResize={size => sizes.push(size)} /></aside>
      <aside className="file-panel"><FilePanelResizer width={900} onResize={size => sizes.push(size)} /></aside>
    </div></SettingsProvider>);
    const sidebar = page.one<HTMLElement>(".sidebar");
    const file = page.one<HTMLElement>(".file-panel");
    sidebar.getBoundingClientRect = () => new DOMRect(0, 0, 490.5, 800);
    file.getBoundingClientRect = () => new DOMRect(810.5, 0, 170.5, 800);
    act(() => { page.window.dispatchEvent(new page.window.Event("resize")); });
    const edge = page.one<HTMLElement>(".file-panel-resizer");
    expect(page.one(".sidebar-resizer").getAttribute("aria-valuenow")).toBe("490");
    expect(edge.getAttribute("aria-valuemin")).toBe("170");
    expect(edge.getAttribute("aria-valuemax")).toBe("170");
    act(() => { edge.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "End", bubbles: true }) as unknown as Event); });
    expect(sizes).toEqual([170]);
  });

  it.each([
    ["sidebar", SidebarResizer, 397, 477, "ovis:sidebar-width", "--sidebar-user-w"],
    ["file panel", FilePanelResizer, 883, 803, "ovis:file-panel-width", "--file-panel-user-w"],
  ] as const)("%s previews a drag from the grip, commits once, and rolls back an interrupted preview", async (_name, Resizer, from, to, key, property) => {
    const frames: FrameRequestCallback[] = [];
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: (callback: FrameRequestCallback) => frames.push(callback) });
    const committed: (number | null)[] = [];
    await page.render(<SettingsProvider><div className="app"><aside>
      <Resizer width={400} onResize={value => committed.push(value)} />
    </aside></div></SettingsProvider>);
    const handle = page.container.querySelector<HTMLDivElement>('[role="separator"]')!;
    const app = page.container.querySelector<HTMLElement>(".app")!;
    const left = Resizer === SidebarResizer ? 0 : 880;
    handle.parentElement!.getBoundingClientRect = () => new DOMRect(left, 0, 400, 800);
    wireCapture(handle);
    const send = (type: string, x: number) => act(() => { handle.dispatchEvent(pointer(type, 1, x)); });
    send("pointerdown", from);
    send("pointermove", to);
    frames.pop()?.(0);
    expect(app.style.getPropertyValue(property)).toBe("480px");
    expect(committed).toEqual([]);
    expect(page.window.localStorage.getItem(key)).toBeNull();
    send("pointerup", to);
    send("lostpointercapture", to);
    expect(committed).toEqual([480]);
    expect(page.window.localStorage.getItem(key)).toBe("480");
    send("pointerdown", from);
    send("pointermove", (from + to) / 2);
    frames.pop()?.(1);
    expect(app.style.getPropertyValue(property)).toBe("440px");
    await page.render(null);
    expect(app.style.getPropertyValue(property)).toBe("480px");
    expect(committed).toEqual([480]);
    expect(isLayoutResizing()).toBe(false);
  });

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

  it("yields to a thin overflowing list scrollbar and keeps the grip when a stable gutter has no overflow", async () => {
    await page.render(<SettingsProvider><div className="app"><aside className="sidebar">
      <div className="machine-list" />
      <SidebarResizer width={320} onResize={() => {}} />
    </aside></div></SettingsProvider>);
    const handle = page.one<HTMLDivElement>(".sidebar-resizer");
    const list = page.one<HTMLDivElement>(".machine-list");
    handle.getBoundingClientRect = () => new DOMRect(304, 0, 24, 800);
    list.getBoundingClientRect = () => new DOMRect(0, 40, 319, 500);
    let scrollHeight = 900;
    Object.defineProperties(list, {
      offsetWidth: { configurable: true, get: () => 319 },
      clientWidth: { configurable: true, get: () => 309 },
      clientLeft: { configurable: true, get: () => 0 },
      clientHeight: { configurable: true, get: () => 500 },
      scrollHeight: { configurable: true, get: () => scrollHeight },
    });
    const doc = page.window.document as unknown as Document;
    const prevElementsFromPoint = Object.getOwnPropertyDescriptor(doc, "elementsFromPoint");
    Object.defineProperty(doc, "elementsFromPoint", {
      configurable: true,
      value: (x: number, y: number) => (y >= 40 && y < 540 && x >= 0 && x < 319 ? [handle, list] : [handle]),
    });
    const moveMouse = (clientX: number, clientY: number) => act(() => {
      page.window.dispatchEvent(new page.window.PointerEvent("pointermove", {
        bubbles: true, pointerType: "mouse", clientX, clientY, buttons: 0,
      }));
    });
    try {
      // Over the 10 px thin scrollbar [309, 319): grip yields so the scrollbar can be dragged.
      moveMouse(314, 120);
      expect(handle.classList.contains("is-yielding")).toBe(true);

      // Over the resize strip beside the scrollbar [319, 328): grip stays active.
      moveMouse(322, 120);
      expect(handle.classList.contains("is-yielding")).toBe(false);

      // Over the 10 px stable gutter when the list does not overflow: grip stays active.
      scrollHeight = 500;
      moveMouse(314, 120);
      expect(handle.classList.contains("is-yielding")).toBe(false);
    } finally {
      if (prevElementsFromPoint) Object.defineProperty(doc, "elementsFromPoint", prevElementsFromPoint);
      else Reflect.deleteProperty(doc, "elementsFromPoint");
    }
  });
});
