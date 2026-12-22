import { afterEach, beforeEach, expect, it } from "bun:test";
import type { ReactNode } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { WebPanel, WebPanelTabContext } from "./WebPanel.tsx";

const PAGE = "http://127.0.0.1:5173/app";

let page: Page;
let reloadsAsked: number;

beforeEach(() => {
  page = openPage("http://127.0.0.1:7317/");
  Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
  reloadsAsked = 0;
});

afterEach(async () => { await page.close(); });

const panel = (): ReactNode => <WebPanel url={PAGE} source="Desk" onClose={() => {}} onReload={() => { reloadsAsked += 1; }}
  details={(className, modal) => <button type="button" className={className} data-modal={modal}>About</button>} />;
const inWindow = () => page.render(<SettingsProvider>{panel()}</SettingsProvider>);
const asTab = (reloads: number) => page.render(<SettingsProvider><WebPanelTabContext.Provider value={{ reloads }}>{panel()}</WebPanelTabContext.Provider></SettingsProvider>);
const button = (label: string) => page.container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const frame = () => page.one<HTMLIFrameElement>("iframe.web-panel-page");

it("leaves its frame, its name, Close and Reload to the panel whose tab it is, and keeps its address and its other controls", async () => {
  await inWindow();
  expect(page.one(".web-panel-popup").getAttribute("role")).toBe("dialog");
  expect(page.one<HTMLElement>("[data-modal]").dataset["modal"]).toBe("true");
  expect(button("Close page")).not.toBeNull();
  expect(button("Reload page")).not.toBeNull();

  await asTab(0);
  expect(page.container.querySelector(".web-panel-popup")).toBeNull();
  expect(page.container.querySelector(".web-panel-tab")).not.toBeNull();
  expect(button("Close page")).toBeNull();
  expect(button("Reload page")).toBeNull();
  expect(page.one(".web-panel-address").textContent).toBe(PAGE);
  expect(page.one(".web-panel-source").textContent).toContain("Desk");
  expect(button("Open in a new tab")?.getAttribute("href")).toBe(PAGE);
  expect(page.one<HTMLElement>("[data-modal]").dataset["modal"]).toBe("false");
  expect(frame().getAttribute("src")).toBe(PAGE);
});

it("loads the page again, and asks again where it is framed, each time the panel's Reload was pressed", async () => {
  await asTab(0);
  const first = frame();
  await asTab(0);
  expect(frame()).toBe(first);
  expect(reloadsAsked).toBe(0);

  await asTab(1);
  expect(frame()).not.toBe(first);
  expect(reloadsAsked).toBe(1);
  const second = frame();
  await asTab(1);
  expect(frame()).toBe(second);
  expect(reloadsAsked).toBe(1);
});
