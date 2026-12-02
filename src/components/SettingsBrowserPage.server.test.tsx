import { expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { ServerMessage } from "../../shared/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import type { MachineSessionRegistry } from "../lib/machineSession.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { BrowserPage } from "./SettingsBrowserPage.tsx";

/**
 * Settings → Browser on a PC whose server would run its agents' browser but has no Chrome or Edge
 * (server/browser-host/download.ts): its owner downloads Chrome for Testing there, and once the PC lists its browser,
 * the built-in browser's own rows take that row's place.
 */
async function withBrowserPage(chrome: (method: string) => Response, check: (page: Page, list: (features: string[]) => void) => Promise<void>,
  start: { features: string[]; settings?: Record<string, unknown> } = { features: ["server-browser-download"] }) {
  const page = openPage();
  if (start.settings) page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(start.settings));
  let features = new Set(start.features);
  const heard = new Set<(message: ServerMessage) => void>();
  const socket = {
    hostsBrowser: () => features.has("server-browser"),
    offersBrowserDownload: () => features.has("server-browser-download"),
    on: (handler: (message: ServerMessage) => void) => { heard.add(handler); return () => { heard.delete(handler); }; },
  };
  const sessions = { peek: (id: string) => id === "local" ? { socket } : undefined, retainMachines: () => {}, closeAll: () => {} } as unknown as MachineSessionRegistry;
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/browser/chrome") return chrome(init?.method ?? "GET");
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
  const list = (next: string[]) => {
    features = new Set(next);
    for (const handler of [...heard]) handler({ type: "features", features: next } as ServerMessage);
  };
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  try {
    await page.render(<MachineSessionsProvider machineIds={[]} sessions={sessions}><SettingsProvider><BrowserPage /></SettingsProvider></MachineSessionsProvider>);
    await check(page, (next) => act(() => list(next)));
  } finally {
    try {
      await page.close();
    } finally {
      fetch.mockRestore();
      if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
      else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  }
}

const button = (page: Page, label: string) => ([...page.window.document.querySelectorAll("button")] as unknown as HTMLButtonElement[]).find((each) => each.textContent === label) ?? null;

test("offers Chrome for Testing to download where the PC has no browser, and the built-in browser once it has", () =>
  withBrowserPage((method) => Response.json(method === "POST" ? { state: "downloading", received: 50, total: 200 } : { state: "idle" }, { status: method === "POST" ? 202 : 200 }), async (page, list) => {
    expect(button(page, "Download Chrome")).not.toBeNull();
    expect(page.window.document.body.textContent).not.toContain("This PC runs a browser without a window for the agents Ovis starts here");
    await act(async () => { button(page, "Download Chrome")!.click(); });
    expect(button(page, "Downloading 25%")?.disabled).toBe(true);
    await list(["server-browser"]);
    expect(button(page, "Downloading 25%")).toBeNull();
    expect(button(page, "Download Chrome")).toBeNull();
    expect(page.window.document.body.textContent).toContain("This PC runs a browser without a window for the agents Ovis starts here");
  }));

test("shows no start command an agent typed in a terminal could copy: Ovis fills the endpoint and token in at launch", () =>
  withBrowserPage(() => Response.json({ state: "idle" }), async (page) => {
    const document = page.window.document;
    expect(document.querySelectorAll("select").length).toBeGreaterThan(0);
    expect(document.querySelector("code")).toBeNull();
    // the line in its place says who gets the tool: the built-in browser points a terminal's agent to `ovis browser`,
    // an MCP tool names the agent's own command, which gets nothing typed in a terminal
    const rows = [...document.querySelectorAll(".settings-row")] as unknown as HTMLElement[];
    const line = (agent: string) => rows.find((each) => each.querySelector(`#settings-${agent}-browser-tool`) !== null)?.querySelector(".settings-condition")?.textContent;
    expect(line("claude")).toContain("ovis browser");
    expect(line("codex")).toContain("codex");
  }, { features: ["server-browser"], settings: { builtInBrowser: true, agentBrowserTools: { claude: "ovis", codex: "playwright" } } }));

test("says why a download did not start, and offers it again", () =>
  withBrowserPage((method) => method === "POST" ? Response.json({ error: { code: "forbidden", message: "Only this PC's owner can download its browser" } }, { status: 403 }) : Response.json({ state: "idle" }), async (page) => {
    await act(async () => { button(page, "Download Chrome")!.click(); });
    expect(page.window.document.querySelector('[role="alert"]')?.textContent).toBe("Only this PC's owner can download its browser");
    expect(button(page, "Try again")?.disabled).toBe(false);
  }));
