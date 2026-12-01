import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BrowserPanel, type BrowserPanelProps } from "./BrowserPanel.tsx";
import type { DesktopBrowserTab, PickedBrowserElement } from "../lib/desktopBrowser.ts";

const TAB: DesktopBrowserTab = {
  id: 7,
  profile: "mine",
  address: "http://localhost:5173/",
  title: "Checkout",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  held: false,
  owner: null,
};

const PICKED: PickedBrowserElement = {
  address: "http://localhost:5173/",
  title: "Checkout",
  tag: "button",
  role: "button",
  id: "pay-btn",
  classes: ["primary"],
  name: "Pay now",
  text: "Pay now",
  rect: { x: 10, y: 20, width: 120, height: 36 },
  imageDataUrl: null,
};

let page: Page;
const observedGlobals = ["MutationObserver", "ResizeObserver", "requestAnimationFrame", "cancelAnimationFrame"] as const;
const savedGlobals = new Map(observedGlobals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));

function installBridge(bridge: Record<string, unknown> | undefined): void {
  Object.defineProperty(page.window, "ovisBrowser", { configurable: true, value: bridge });
}

function renderPanel(props: BrowserPanelProps): Promise<void> {
  return page.render(createElement(SettingsProvider, null, createElement(BrowserPanel, props)));
}

beforeEach(() => {
  page = openPage();
  for (const name of ["MutationObserver", "requestAnimationFrame", "cancelAnimationFrame"] as const) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: page.window[name] });
  }
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: class {
      observe() {}
      disconnect() {}
    },
  });
});

afterEach(async () => {
  installBridge(undefined);
  await page.close();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe("BrowserPanel element picker", () => {
  it("shows the Pick element button only when the bridge supports picking and attaches the chosen element", async () => {
    let resolvePick: ((value: PickedBrowserElement | null) => void) | null = null;
    const cancelled: (number | undefined)[] = [];
    installBridge({
      current: () => Promise.resolve(null),
      onChange: () => () => undefined,
      close: () => undefined,
      show: () => undefined,
      hide: () => undefined,
      pick: () => new Promise<PickedBrowserElement | null>((resolve) => { resolvePick = resolve; }),
      cancelPick: (id?: number) => { cancelled.push(id); },
    });

    const attached: PickedBrowserElement[] = [];
    await renderPanel({
      tab: TAB,
      canPick: true,
      onOpened: () => undefined,
      onClose: () => undefined,
      onPicked: (el) => { attached.push(el); return true; },
    });

    const pickButton = page.one<HTMLButtonElement>('button[aria-label="Pick element"]');
    expect(pickButton.disabled).toBe(false);

    await act(async () => { pickButton.click(); });
    expect(pickButton.getAttribute("aria-pressed")).toBe("true");
    expect(page.container.textContent).toContain("Click an element on the page to attach it to the chat.");

    await act(async () => {
      resolvePick?.(PICKED);
      await Promise.resolve();
    });

    expect(attached).toEqual([PICKED]);
    expect(pickButton.getAttribute("aria-pressed")).toBe("false");
    expect(cancelled).toEqual([]);
  });

  it("cancels an active pick when Cancel is clicked or the panel is covered", async () => {
    const cancelled: (number | undefined)[] = [];
    installBridge({
      current: () => Promise.resolve(null),
      onChange: () => () => undefined,
      close: () => undefined,
      show: () => undefined,
      hide: () => undefined,
      pick: () => new Promise<PickedBrowserElement | null>(() => undefined),
      cancelPick: (id?: number) => { cancelled.push(id); },
    });

    await renderPanel({ tab: TAB, canPick: true, onOpened: () => undefined, onClose: () => undefined, onPicked: () => true });

    const pickButton = page.one<HTMLButtonElement>('button[aria-label="Pick element"]');
    await act(async () => { pickButton.click(); });
    expect(pickButton.getAttribute("aria-pressed")).toBe("true");

    await renderPanel({ tab: TAB, canPick: true, covered: true, onOpened: () => undefined, onClose: () => undefined, onPicked: () => true });
    expect(pickButton.getAttribute("aria-pressed")).toBe("false");
    expect(cancelled).toContain(TAB.id);
  });

  it("shows an alert when the message box is full", async () => {
    installBridge({
      current: () => Promise.resolve(null),
      onChange: () => () => undefined,
      close: () => undefined,
      show: () => undefined,
      hide: () => undefined,
      pick: () => Promise.resolve(PICKED),
      cancelPick: () => undefined,
    });

    await renderPanel({ tab: TAB, canPick: true, onOpened: () => undefined, onClose: () => undefined, onPicked: () => false });

    await act(async () => {
      page.one<HTMLButtonElement>('button[aria-label="Pick element"]').click();
      await Promise.resolve();
    });

    expect(page.one('[role="alert"]').textContent).toBe("The message box is full.");
  });
});

const baseProps = { tab: TAB, onOpened: () => undefined, onClose: () => undefined };
const heldTab: DesktopBrowserTab = { ...TAB, id: 1, profile: "agent", held: true, owner: "p1" };

describe("BrowserPanel tab placement", () => {
  let asked: unknown[][];
  beforeEach(() => {
    asked = [];
    installBridge({
      current: () => Promise.resolve(null),
      onChange: () => () => undefined,
      close: () => undefined,
      show: (id: number) => asked.push(["show", id]),
      hide: () => asked.push(["hide"]),
      hold: (id: number, held: boolean) => asked.push(["hold", id, held]),
      freeze: async (id: number) => { asked.push(["freeze", id]); return "data:image/png;base64,AAAA"; },
    });
  });

  it("gives an agent's tab the person held back to the agent when another tab is shown", async () => {
    await renderPanel({ ...baseProps, tab: heldTab });
    asked = [];
    await renderPanel(baseProps);
    expect(asked.filter(([what]) => what === "hold")).toEqual([["hold", 1, false]]);
  });

  it("gives control back on close even if the desktop has not acknowledged the take-over", async () => {
    const tab = { ...heldTab, held: false };
    await renderPanel({
      ...baseProps, tab,
      onClose: () => { void page.render(null); },
    });
    const take = [...page.container.querySelectorAll("button")].find((button) => button.textContent === "Take control");
    if (!take) throw new Error("No Take control button");
    await act(async () => { take.click(); });
    await renderPanel({ ...baseProps, tab: { ...tab }, onClose: () => { void page.render(null); } });
    await act(async () => { page.one<HTMLButtonElement>('button[aria-label="Close"]').click(); });
    expect(asked.filter(([what]) => what === "hold")).toEqual([["hold", 1, true], ["hold", 1, false]]);
  });

  it("pictures a covered tab before it is hidden, so its place shows it as it was", async () => {
    await renderPanel(baseProps);
    asked = [];
    await renderPanel({ ...baseProps, covered: true });
    // freeze() pictures the shown tab and hides it itself: a hide first would leave it nothing to picture
    expect(asked).toEqual([["freeze", TAB.id]]);
    expect(page.one(".browser-panel-still").getAttribute("src")).toBe("data:image/png;base64,AAAA");
  });

  it("asks for the newly selected tab when switching under a cover", async () => {
    await renderPanel({ ...baseProps, covered: true });
    asked = [];
    await renderPanel({ ...baseProps, tab: heldTab, covered: true });
    expect(asked).toContainEqual(["freeze", heldTab.id]);
  });
});
