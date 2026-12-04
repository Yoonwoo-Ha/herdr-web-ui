import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "./page.fixture.ts";
import type { AppLink } from "./deepLink.ts";
import { SECOND_TAP_MS, useSidebarLayout } from "./useSidebarLayout.ts";

describe("useSidebarLayout", () => {
  let page: Page;
  let layout: ReturnType<typeof useSidebarLayout>;
  let wide: boolean;

  beforeEach(() => {
    page = openPage();
    wide = false;
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => ({ matches: query.includes("min-width: 769px") ? wide : query.includes("max-width: 768px") ? !wide : false, addEventListener() {}, removeEventListener() {} }) });
  });

  afterEach(async () => { await page.close(); });

  async function mount(initialLink: AppLink | null = null): Promise<void> {
    function Probe() { layout = useSidebarLayout({ initialLink }); return null; }
    await page.render(createElement(Probe));
  }
  const shownLink: AppLink = { machine: "local", workspace: null, pane: null, view: null, settings: null, sidebar: "shown" };

  it("opens and closes a phone's drawer", async () => {
    await mount();
    await act(async () => { layout.setDrawerOpen(true); });
    expect(layout.drawerOpen).toBe(true);
    await act(async () => { layout.setDrawerOpen((open) => !open); });
    expect(layout.drawerOpen).toBe(false);
  });

  it("starts with the drawer open for a link that asks for one on a phone", async () => {
    await mount(shownLink);
    expect(layout.drawerOpen).toBe(true);
  });

  it("pairs a tap on the open drawer's mark with the menu button's click that opened it, within SECOND_TAP_MS of it only", async () => {
    await mount();
    expect(layout.secondTapOfOpening(1_000)).toBe(false);
    await act(async () => { layout.toggleDrawerByButton(1_000); });
    expect(layout.drawerOpen).toBe(true);
    expect(layout.secondTapOfOpening(1_100)).toBe(true);
    expect(layout.secondTapOfOpening(1_000 + SECOND_TAP_MS - 1)).toBe(true);
    expect(layout.secondTapOfOpening(1_000 + SECOND_TAP_MS)).toBe(false);
    await act(async () => { layout.setDrawerOpen(false); });
    await act(async () => { layout.setDrawerOpen(true); });
    expect(layout.secondTapOfOpening(1_100)).toBe(false);
  });
});
