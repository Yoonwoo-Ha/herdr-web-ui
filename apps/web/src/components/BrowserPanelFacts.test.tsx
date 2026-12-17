import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import type { PanelFailure } from "../lib/browserPanels.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { PANE_COVER_SELECTOR } from "../lib/panePresentation.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BrowserPanelDetails, BrowserPanelNotice, type PanelFacts } from "./BrowserPanelFacts.tsx";

let page: Page;
let savedMutationObserver: PropertyDescriptor | undefined;

beforeEach(() => {
  savedMutationObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  page = openPage("http://127.0.0.1:7317/");
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, writable: true, value: page.window.MutationObserver });
  Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
});

afterEach(async () => {
  await page.close();
  if (savedMutationObserver) Object.defineProperty(globalThis, "MutationObserver", savedMutationObserver);
  else Reflect.deleteProperty(globalThis, "MutationObserver");
});

describe("BrowserPanelDetails", () => {
  const facts: PanelFacts = { address: "localhost:5173/app", pc: "Desk", forwarded: true, tab: { name: "build", workspace: "ovis" } };

  async function card(given: PanelFacts): Promise<HTMLElement> {
    await page.render(<SettingsProvider><BrowserPanelDetails facts={given} className="icon-button" modal={false} /></SettingsProvider>);
    await act(async () => { page.one<HTMLButtonElement>("button").click(); });
    return document.querySelector<HTMLElement>(".browser-panel-facts")!;
  }

  it("names the page, its PC, where it is shown, its tab and what closing does, in a card that covers no pane", async () => {
    const region = await card(facts);
    expect(region.getAttribute("role")).toBe("region");
    expect(region.matches(PANE_COVER_SELECTOR)).toBe(false);
    expect(region.querySelector("header")?.textContent).toBe("localhost:5173/app");
    const told = [...region.querySelectorAll("dd")].map((row) => row.textContent ?? "");
    expect(told).toHaveLength(4);
    expect(told[0]).toContain("Desk");
    expect(told[2]).toContain("build");
    expect(told[2]).toContain("ovis");
  });

  it("says something else of closing for a page of this PC, one forwarded from another, and one the server does not keep", async () => {
    const closing = async (given: PanelFacts): Promise<string> => {
      const told = (await card(given)).querySelectorAll("dd")[3]!.textContent ?? "";
      await page.render(null);
      return told;
    };
    const said = [await closing(facts), await closing({ ...facts, forwarded: false }), await closing({ ...facts, tab: null })];
    expect(new Set(said).size).toBe(3);
  });
});

describe("BrowserPanelNotice", () => {
  const notice = async (failure: PanelFailure | null, onRetry = () => {}): Promise<HTMLElement> => {
    await page.render(<SettingsProvider><BrowserPanelNotice address="localhost:5173" pc="Desk" failure={failure} onRetry={onRetry} /></SettingsProvider>);
    return page.one(".web-panel-notice");
  };

  it("is a status while the page is being opened, with nothing to press", async () => {
    const shown = await notice(null);
    expect(shown.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(shown.querySelectorAll('[role="alert"], button')).toHaveLength(0);
    expect(shown.hasAttribute("data-failure")).toBe(false);
  });

  it("is an alert that names the refusal, and offers another try only where one can end it", async () => {
    let retried = 0;
    for (const failure of ["unanswered", "machine_offline", "machine_not_found", "browser_forward_failed"] as const) {
      const shown = await notice(failure, () => { retried += 1; });
      expect(shown.getAttribute("data-failure")).toBe(failure);
      expect(shown.querySelectorAll('[role="alert"]')).toHaveLength(1);
      await act(async () => { shown.querySelector("button")!.click(); });
    }
    expect(retried).toBe(4);
    for (const failure of ["browser_panel_closed", "browser_panels_full", "browser_pc_unsupported", "browser_relay_unsupported", "browser_viewer_elsewhere", "pane_not_found",
      "owner_only", "read_only", "unoffered", "browser_wrong_pc", "browser_profile_not_shared"] as const) {
      const shown = await notice(failure);
      expect(shown.getAttribute("data-failure")).toBe(failure);
      expect(shown.querySelector('[role="alert"]')?.textContent).not.toBe("");
      expect(shown.querySelectorAll("button")).toHaveLength(0);
    }
  });
});
