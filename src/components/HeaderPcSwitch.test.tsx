import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";

import type { Machine } from "../../shared/machines.ts";
import type { LogoutWarning } from "../../shared/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { rememberViewedPane } from "../lib/lastViewedPane.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { HeaderPcSwitch } from "./HeaderPcSwitch.tsx";

type Pc = Pick<Machine, "id" | "name" | "state">;
const WORKSTATION: Pc = { id: "local", name: "workstation", state: "connected" };
const LAPTOP: Pc = { id: "laptop", name: "laptop", state: "connected" };
const OLD_BOX: Pc = { id: "old-box", name: "old-box", state: "disconnected" };

describe("the header's PC name", () => {
  let page: Page;
  let picks: [string, string | null][];
  let nativeCalls: string[];

  beforeEach(() => {
    page = openPage();
    picks = [];
    nativeCalls = [];
    const matchMedia = page.window.matchMedia.bind(page.window);
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => {
      const media = matchMedia(query);
      Object.defineProperty(media, "matches", { value: query === SHEET_QUERY });
      return media;
    } });
  });
  afterEach(async () => {
    delete (globalThis as { Capacitor?: unknown }).Capacitor;
    await page.close();
  });

  const inPhoneApp = (): void => {
    (globalThis as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => "ios",
      PluginHeaders: [{ name: "HerdrShell", methods: [{ name: "chooseAnother" }] }],
      nativePromise: async (plugin: string, method: string) => { nativeCalls.push(`${plugin}.${method}`); return {}; },
    };
  };
  const draw = (machines: readonly Pc[], logoutWarning?: LogoutWarning) => page.render(createElement(SettingsProvider, null, createElement(HeaderPcSwitch, {
    name: "workstation", className: "context-title-text", machines, selectedMachineId: "local", logoutWarning,
    onPick: (machineId: string, paneId: string | null) => { picks.push([machineId, paneId]); },
  })));
  const nameButton = () => document.querySelector<HTMLButtonElement>("button.pc-switch");
  const item = (id: string) => document.querySelector<HTMLButtonElement>(`.row-sheet-item[data-item="${id}"]`);
  const press = (target: HTMLElement | null) => act(async () => { target!.click(); });

  it("lists every PC of the sidebar, and a pick opens that PC at the pane last viewed on it", async () => {
    rememberViewedPane("pc", "laptop", "laptop", "w2:p3");
    await draw([WORKSTATION, LAPTOP, OLD_BOX]);
    await press(nameButton());
    expect([...document.querySelectorAll(".row-sheet-item")].map((row) => [row.getAttribute("data-item"), row.getAttribute("aria-pressed")]))
      .toEqual([["pc:local", "true"], ["pc:laptop", null], ["pc:old-box", null]]);
    expect(item("pc:old-box")!.textContent).toContain("Disconnected");
    await press(item("pc:laptop"));
    expect(picks).toEqual([["laptop", "w2:p3"]]);
  });

  it("opens a PC nothing was viewed on yet without a pane, for the PC to pick its own", async () => {
    await draw([WORKSTATION, OLD_BOX]);
    await press(nameButton());
    await press(item("pc:old-box"));
    expect(picks).toEqual([["old-box", null]]);
  });

  it("stays the plain name in a browser with one PC, where there is nothing to switch to", async () => {
    await draw([WORKSTATION]);
    expect(nameButton()).toBeNull();
    expect(document.querySelector(".context-title-text")!.textContent).toBe("workstation");
  });

  it("marks the lone PC beside its existing phone header name without adding a button", async () => {
    await draw([WORKSTATION], { linger_user: "me" });
    const name = page.one(".context-title-text");
    expect(name.textContent).toContain("workstation");
    expect(name.querySelector(".machine-logout-warning")?.getAttribute("title")).toMatch(/last login.*sudo loginctl enable-linger -- me/);
    expect(nameButton()).toBeNull();
    await draw([WORKSTATION]);
    expect(name.querySelector(".machine-logout-warning")).toBeNull();
  });

  it("offers the phone app's own PC list under Other PCs, even with one PC in the sidebar", async () => {
    inPhoneApp();
    await draw([WORKSTATION]);
    expect(nameButton()!.getAttribute("aria-haspopup")).toBe("dialog");
    await press(nameButton());
    expect([item("other-pcs")!.getAttribute("role"), item("other-pcs")!.getAttribute("aria-pressed")]).toEqual([null, null]);
    await press(item("other-pcs"));
    expect(nativeCalls).toEqual(["HerdrShell.chooseAnother"]);
    expect(picks).toEqual([]);
  });

  it("offers Add PC, not a list of PCs to pick from, on a PC's page of the hosted app, inside the phone app too", async () => {
    inPhoneApp();
    const here = `/s/${"a".repeat(32)}/`;
    const meta = document.createElement("meta");
    meta.setAttribute("name", "ovis-shell");
    meta.setAttribute("content", "relay");
    document.head.append(meta);
    page.window.history.replaceState(null, "", here);
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: page.window.sessionStorage });
    try {
      await draw([WORKSTATION, LAPTOP]);
      await press(nameButton());
      expect(item("other-pcs")).toBeNull();
      expect(item("add-pc")!.textContent).toBe("Add PC");
      await press(item("add-pc"));
      // Add PC's Back comes back to this PC's page (RelayShell addEntry)
      expect(sessionStorage.getItem("ovis-add-pc-from")).toBe(here);
      expect(nativeCalls).toEqual([]);
    } finally {
      meta.remove();
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });
});
