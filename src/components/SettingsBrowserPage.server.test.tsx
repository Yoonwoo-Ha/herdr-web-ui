import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { act } from "react";

import type { ServerMessage } from "../../shared/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import type { MachineSessionRegistry } from "../lib/machineSession.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { forgetOwnBrowsersForTests, OWN_BROWSERS_POLL_MS } from "../lib/ownBrowsers.ts";
import { BrowserPage } from "./SettingsBrowserPage.tsx";
import { SettingsQuery } from "./SettingsControls.tsx";

// what a PC answered is kept while the app runs: each test starts on one that has not answered
afterEach(forgetOwnBrowsersForTests);

/**
 * Settings → Browser on a PC whose server would run its agents' browser but has no Chrome or Edge
 * (server/browser-host/download.ts): its owner downloads Chrome for Testing there, and once the PC lists its browser,
 * the built-in browser's own rows take that row's place. And on a PC whose server finds browsers of the person's
 * (`own`: its answer to GET /api/browser/own, server/browser-host/own.ts): the browser agents use is chosen there.
 * `words`: what is typed in Settings' search, as the dialog hands it to its pages.
 */
async function withBrowserPage(chrome: (method: string) => Response, check: (page: Page, list: (features: string[]) => void) => Promise<void>,
  start: { features: string[]; settings?: Record<string, unknown>; own?: () => Response; words?: readonly string[] } = { features: ["server-browser-download"] }) {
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
    if (url.pathname === "/api/browser/own" && start.own) return start.own();
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
  const list = (next: string[]) => {
    features = new Set(next);
    for (const handler of [...heard]) handler({ type: "features", features: next } as ServerMessage);
  };
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  try {
    await page.render(<MachineSessionsProvider machineIds={[]} sessions={sessions}><SettingsProvider><SettingsQuery.Provider value={start.words ?? []}><BrowserPage /></SettingsQuery.Provider></SettingsProvider></MachineSessionsProvider>);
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

const idle = () => Response.json({ state: "idle" });
/** the PC's answer for its own browsers: each one found, and how it stands for agents */
const found = (...browsers: [id: string, state: string][]) => Response.json({ chosen: "ovis", browsers: browsers.map(([id, state]) => ({ id, name: id, state })) });
const radios = (page: Page) => [...page.window.document.querySelectorAll('input[type="radio"]')] as unknown as HTMLInputElement[];
const chips = (page: Page) => [...page.window.document.querySelectorAll(".settings-chip")] as unknown as HTMLButtonElement[];
const chip = (page: Page, name: string) => chips(page).find((each) => each.textContent === name)!;
const agentBrowser = (page: Page) => (JSON.parse(page.window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}") as { agentBrowser?: string }).agentBrowser;
/** the page hidden, then shown again: each as a turn of its own, as a person leaves and comes back */
async function comeBack(page: Page): Promise<void> {
  for (const state of ["hidden", "visible"]) {
    await act(async () => {
      Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: state });
      page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
    });
  }
}

test("offers the person's own browsers the PC found, a chip each, and no choice where it found none", () => {
  let answer = () => found(["chrome", "needs_step"], ["ego", "ready"]);
  let asked = 0;
  return withBrowserPage(idle, async (page) => {
    expect(radios(page).map((radio) => radio.checked)).toEqual([false, true]);
    expect(chips(page).map((each) => [each.textContent, each.getAttribute("aria-pressed")])).toEqual([["Chrome", "false"], ["ego lite", "false"]]);
    // read again when the page shows; a read that did not reach the PC keeps what is shown
    answer = () => new Response(null, { status: 502 });
    await comeBack(page);
    expect(asked).toBe(2);
    expect(chips(page)).toHaveLength(2);
    // the PC's own answer changes it: with no browser of the person's there is nothing to choose
    answer = () => found();
    await comeBack(page);
    expect(asked).toBe(3);
    expect(radios(page)).toHaveLength(0);
    expect(chips(page)).toHaveLength(0);
  }, { features: [], own: () => { asked += 1; return answer(); } });
});

test("opens again as the PC last answered, where it does not answer anew", async () => {
  await withBrowserPage(idle, async (page) => { expect(chips(page)).toHaveLength(2); }, { features: [], own: () => found(["chrome", "ready"], ["ego", "ready"]) });
  await withBrowserPage(idle, async (page) => {
    expect(radios(page)).toHaveLength(2);
    expect(chips(page).map((each) => each.textContent)).toEqual(["Chrome", "ego lite"]);
  }, { features: [], own: () => new Response(null, { status: 502 }) });
});

test("is found in Settings' search by the name of a browser it lists", async () => {
  const row = (page: Page) => page.window.document.getElementById("settings-agent-browser-own");
  const own = () => found(["chrome", "ready"], ["ego", "ready"]);
  await withBrowserPage(idle, async (page) => { expect(row(page)).not.toBeNull(); }, { features: [], own, words: ["chrome"] });
  await withBrowserPage(idle, async (page) => { expect(row(page)).toBeNull(); }, { features: [], own, words: ["firefox"] });
});

test("saves the browser a chip names for the agents, reads how it stands again, and goes back to the Ovis browser from its row", () => {
  let asked = 0;
  return withBrowserPage(idle, async (page) => {
    const before = asked;
    await act(async () => { chip(page, "ego lite").click(); });
    expect(agentBrowser(page)).toBe("ego");
    expect(radios(page).map((radio) => radio.checked)).toEqual([true, false]);
    expect(chip(page, "ego lite").getAttribute("aria-pressed")).toBe("true");
    expect(asked).toBeGreaterThan(before);
    await act(async () => { radios(page)[1]!.click(); });
    expect(agentBrowser(page)).toBe("ovis");
    // My browser itself takes the first one the PC lists
    await act(async () => { radios(page)[0]!.click(); });
    expect(agentBrowser(page)).toBe("chrome");
  }, { features: [], own: () => { asked += 1; return found(["chrome", "needs_step"], ["ego", "ready"]); } });
});

test("shows the one-time step only while the chosen browser still needs it, and follows that browser as it opens to agents", () => {
  jest.useFakeTimers();
  let state = "needs_step";
  return withBrowserPage(idle, async (page) => {
    try {
      const steps = () => page.window.document.querySelectorAll(".settings-steps li").length;
      // how the chosen one stands, at its row's end: nothing, a word alone (ready), or the word after the dot of a live connection
      const stands = () => { const state = page.window.document.querySelector(".settings-state"); return state === null ? null : state.querySelector('.status-dot[data-state="ready"]') === null ? "word" : "dot"; };
      expect(steps()).toBe(2);
      expect(stands()).toBeNull();
      // the person turned remote debugging on in that browser: no press here, the page reads it
      state = "ready";
      await act(async () => { jest.advanceTimersByTime(OWN_BROWSERS_POLL_MS); });
      expect(steps()).toBe(0);
      expect(stands()).toBe("word");
      state = "connected";
      await act(async () => { jest.advanceTimersByTime(OWN_BROWSERS_POLL_MS); });
      expect(stands()).toBe("dot");
      // another browser of theirs, not chosen, shows no step of its own
      expect(chips(page).map((each) => each.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    } finally {
      jest.useRealTimers();
    }
  }, { features: [], settings: { agentBrowser: "chrome" }, own: () => found(["chrome", state], ["ego", "needs_step"]) });
});

test("keeps the blocked sites while a browser of the person's is chosen and the built-in browser is off", async () => {
  const box = (page: Page) => page.window.document.querySelector("textarea.settings-blocked-sites");
  await withBrowserPage(idle, async (page) => { expect(box(page)).not.toBeNull(); }, { features: [], settings: { builtInBrowser: false, agentBrowser: "chrome" } });
  await withBrowserPage(idle, async (page) => { expect(box(page)).toBeNull(); }, { features: [], settings: { builtInBrowser: false } });
});

test("offers every agent the Ovis browser tool while a browser of the person's is chosen", async () => {
  const offered = (page: Page) => ([...page.window.document.querySelectorAll('select option[value="ovis"]')] as unknown as HTMLOptionElement[]).map((option) => option.disabled);
  // the tool for every agent, then Claude Code, Codex, GitHub Copilot and OmO
  await withBrowserPage(idle, async (page) => { expect(offered(page)).toEqual([false, false, false, false, false]); }, { features: [], settings: { agentBrowser: "chrome" } });
  await withBrowserPage(idle, async (page) => { expect(offered(page)).toEqual([]); }, { features: [] });
});

test("says to turn the built-in browser on where the Ovis browser is chosen while its switch on this page is off", () => {
  const hint = (page: Page) => page.window.document.getElementById("settings-agent-browser-ovis")!.closest(".settings-row")!.querySelectorAll(".settings-condition").length;
  return withBrowserPage(idle, async (page) => {
    expect(hint(page)).toBe(1);
    await act(async () => { (page.window.document.querySelector('[role="switch"]') as unknown as HTMLButtonElement).click(); });
    expect(hint(page)).toBe(0);
    await act(async () => { (page.window.document.querySelector('[role="switch"]') as unknown as HTMLButtonElement).click(); });
    expect(hint(page)).toBe(1);
    await act(async () => { chip(page, "Chrome").click(); });
    expect(hint(page)).toBe(0);
  }, { features: ["server-browser"], settings: { builtInBrowser: false }, own: () => found(["chrome", "ready"]) });
});
