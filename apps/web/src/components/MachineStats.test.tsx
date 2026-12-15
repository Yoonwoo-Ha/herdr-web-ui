import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SystemReport } from "../../../../packages/protocol/system.ts";
import { PANE_COVER_SELECTOR } from "../lib/panePresentation.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PcLoadStatus } from "./MachineStats.tsx";
import { StatusBar } from "./StatusBar.tsx";

const REPORT: SystemReport = {
  sampled_at: 1_700_000_000_000,
  platform: "linux",
  cpu_count: 8,
  cpu_percent: 20,
  memory: { used: 12 * 1024 ** 3, total: 32 * 1024 ** 3, percent: 37.5 },
  load: [1.25, 0.9, 0.75],
  uptime_s: 90_000,
  disks: [
    { path: "/", used: 220 * 1024 ** 3, total: 500 * 1024 ** 3, percent: 44 },
    { path: "/data", used: 100 * 1024 ** 3, total: 1000 * 1024 ** 3, percent: 10 },
  ],
};

const localPc = (patch: Partial<Machine> = {}): Machine =>
  ({ id: "local", kind: "local", name: "workstation", enabled: true, state: "connected", snapshot: null, error: null, action_required: null, remote_ovis: null, ...patch }) as unknown as Machine;

describe("PC load details popover in the desktop status bar (#3447 item 1)", () => {
  let page: Page;
  const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent", "MutationObserver", "CSS", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const saved = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    Object.defineProperties(page.window, {
      matchMedia: {
        configurable: true,
        writable: true,
        value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
      },
      innerWidth: { configurable: true, value: 1440 },
      innerHeight: { configurable: true, value: 900 },
    });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    for (const key of browserGlobals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  });

  afterEach(async () => {
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const mockSystem = () => {
    const pending: Promise<void>[] = [];
    const spy = spyOn(globalThis, "fetch").mockImplementation(((input: RequestInfo | URL) => {
      const url = String(input);
      const res = url.includes("/system")
        ? new Response(JSON.stringify(REPORT), { status: 200, headers: { "content-type": "application/json" } })
        : new Response(JSON.stringify({}), { status: 404, headers: { "content-type": "application/json" } });
      const read = res.json.bind(res);
      const parsed = Promise.withResolvers<void>();
      res.json = () => read().finally(() => parsed.resolve());
      pending.push(parsed.promise);
      return Promise.resolve(res);
    }) as typeof fetch);
    const settle = async () => {
      await act(async () => {
        while (pending.length > 0) await Promise.all(pending.splice(0));
      });
    };
    return { settle, restore: () => spy.mockRestore() };
  };

  it("opens a non-dialog details region from the status bar with real PC casing, memory bytes, load averages, uptime and disks, and closes on Escape or outside press", async () => {
    const styleEl = page.window.document.createElement("style");
    styleEl.textContent = [
      readFileSync(join(import.meta.dir, "..", "styles.css"), "utf8"),
      readFileSync(join(import.meta.dir, "StatusBar.css"), "utf8"),
    ].join("\n");
    page.window.document.head.appendChild(styleEl);

    const api = mockSystem();
    try {
      await page.render(createElement(SettingsProvider, null,
        createElement(StatusBar, {
          machineId: "local",
          workspaceId: "w1",
          machine: "workstation",
          place: "ovis",
          path: "/home/dev/ovis",
          session: null,
          pcLoad: createElement(PcLoadStatus, { machine: localPc() }),
          watching: false,
          waiting: 0,
          onNextWaiting: null,
          connection: "live",
          connectionWord: "Connected",
        })));
      await api.settle();

      const trigger = page.one<HTMLButtonElement>("button.status-bar-load");
      expect(trigger.textContent).toBe("CPU 20% · Memory 38% · Disk 44%");
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(page.window.document.querySelector(".pc-load-popover")).toBeNull();

      await act(async () => { trigger.click(); });
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      const popover = document.querySelector<HTMLElement>(".pc-load-popover")!;
      expect(popover).not.toBeNull();
      // non-modal read-only details card must not match PANE_COVER_SELECTOR (keeps docked browser live and marks finishes seen)
      expect(popover.getAttribute("role")).toBe("region");
      expect(popover.matches(PANE_COVER_SELECTOR)).toBe(false);
      expect(page.window.document.querySelector(PANE_COVER_SELECTOR)).toBeNull();

      // PC name keeps its real casing (no uppercase transform)
      const head = popover.querySelector<HTMLElement>(".pc-load-popover-head")!;
      expect(head.textContent).toBe("workstation");
      expect(getComputedStyle(head).textTransform).not.toBe("uppercase");

      expect(popover.textContent).toContain("12 GB / 32 GB");
      expect(popover.textContent).toContain("1.25 · 0.90 · 0.75");
      expect(popover.textContent).toContain("8 cores");
      expect(popover.textContent).toContain("1d 1h");
      expect(popover.textContent).toContain("220 GB / 500 GB");
      expect(popover.textContent).toContain("/data");
      expect(popover.textContent).toContain("100 GB / 1000 GB");
      expect(popover.querySelectorAll('[role="meter"]')).toHaveLength(2);

      // hover background in StatusBar.css resolves a root token (not sidebar-scoped --side-hover)
      const statusBarCss = readFileSync(join(import.meta.dir, "StatusBar.css"), "utf8");
      expect(statusBarCss).not.toContain("--side-hover");

      await act(async () => {
        (page.window.document.activeElement ?? page.window.document.body).dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(page.window.document.querySelector(".pc-load-popover")).toBeNull();
      expect(page.window.document.activeElement).toBe(trigger as never);

      await act(async () => { trigger.click(); });
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      expect(page.window.document.querySelector(".pc-load-popover")).not.toBeNull();
      await act(async () => {
        page.window.document.body.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true }));
        page.window.document.body.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }));
      });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(Boolean(page.window.document.querySelector(".pc-load-popover"))).toBe(false);
    } finally {
      api.restore();
    }
  });
});
