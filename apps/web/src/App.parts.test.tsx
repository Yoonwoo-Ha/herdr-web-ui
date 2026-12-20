import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { App } from "./App.tsx";
import { indexedAccountStore } from "../../../packages/account/store.ts";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { GhosttyTerminal } from "./lib/ghostty/terminal.ts";
import { openPage, reactProps, type Page } from "./lib/page.fixture.ts";
import { PANE_TABPANEL_ID } from "./lib/paneRegion.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSelection } from "./lib/useSplitView.ts";

// The desktop App with one workspace of two tabs, the first with two panes: what its header, its pane slot, its actions
// and its dialogs draw and do.
const snapshot: SessionSnapshot = {
  ...NOTICE_SNAPSHOT,
  workspaces: [{ workspace_id: "w1", label: "Alpha", active_tab_id: "t1", number: 1, tab_count: 2, pane_count: 3, focused: true, agent_status: "idle", worktree: null }],
  tabs: [
    { tab_id: "t1", workspace_id: "w1", label: "First", number: 1, pane_count: 2, focused: true, agent_status: "idle" },
    { tab_id: "t2", workspace_id: "w1", label: "Second", number: 2, pane_count: 1, focused: false, agent_status: "idle" },
  ],
  panes: [
    { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term1", revision: 1, focused: true, agent_status: "idle", cwd: "/work/alpha", restore_error: "No test terminal" },
    { pane_id: "p3", workspace_id: "w1", tab_id: "t1", terminal_id: "term3", revision: 1, focused: false, agent_status: "idle", cwd: "/work/alpha", restore_error: "No test terminal" },
    { pane_id: "p2", workspace_id: "w1", tab_id: "t2", terminal_id: "term2", revision: 1, focused: false, agent_status: "idle", cwd: "/work/beta", restore_error: "No test terminal" },
  ],
};

let page: Page;
beforeEach(() => { page = openPage("http://localhost:4882/"); });
afterEach(async () => { await page.close(); });

type Sent = { pathname: string; body: unknown };

const tabCreated = (): Response => Response.json({ pane_id: "p9", tab_id: "t9", workspace_id: "w1" });

async function renderApp(check: (sent: (pathname: string) => Sent[], wire: DeviceNoticeWire) => Promise<void>, tabCreate: (body: unknown) => Response = tabCreated): Promise<void> {
  // each override registers its own undo as it is made, so a failed setup or a failed unmount still undoes what was done
  const undo: Array<() => void> = [];
  const install = (key: string, value: unknown): void => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    undo.push(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  try {
    const { window } = page;
    const matchesQuery = (query: string): boolean => query === "(min-width: 769px)" || query === "(hover: hover) and (pointer: fine)";
    const matchMedia = (query: string) => Object.assign(new EventTarget(), { matches: matchesQuery(query), media: query });
    Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
    window.happyDOM.setViewport({ width: 1440, height: 900 });
    Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => true });
    Object.defineProperty(window.navigator, "platform", { configurable: true, value: "Linux" });
    install("localStorage", window.localStorage);
    install("sessionStorage", window.sessionStorage);
    install("location", window.location);
    install("history", window.history);
    Object.defineProperty(window.history, "go", { configurable: true, value: () => {} });
    install("matchMedia", matchMedia);
    install("HTMLElement", window.HTMLElement);
    install("HTMLInputElement", window.HTMLInputElement);
    install("HTMLTextAreaElement", window.HTMLTextAreaElement);
    install("Element", window.Element);
    install("Node", window.Node);
    install("requestAnimationFrame", window.requestAnimationFrame.bind(window));
    install("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
    install("MutationObserver", class { observe() {} disconnect() {} });
    install("ResizeObserver", class { observe() {} disconnect() {} });
    const sockets: DeviceNoticeWire[] = [];
    install("WebSocket", class extends DeviceNoticeWire {
      constructor(url: string) { super(url); sockets.push(this); }
    });
    install("EventSource", class extends EventTarget { close() {} });
    install("__HERDR_TEST_HOOKS__", false);

    const calls: Sent[] = [];
    const sent = (pathname: string): Sent[] => calls.filter((call) => call.pathname === pathname);
    const terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
    undo.push(() => terminal.mockRestore());
    const account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
    undo.push(() => account.mockRestore());
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), window.location.href);
      if (pathname === "/api/health") return Response.json({ auth: { required: false, authenticated: true, role: "drive" }, herdr: { version: "0.9.5", protocol: 22 } });
      calls.push({ pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      if (pathname === "/api/machines") return Response.json({ machines: [{ id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot }] });
      if (pathname === "/api/tab/create") return tabCreate(calls.at(-1)!.body);
      return new Response(null, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));
    undo.push(() => fetch.mockRestore());

    window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
    storeSelection("local", "p1");
    await page.render(<SettingsProvider><App /></SettingsProvider>);
    try {
      await check(sent, sockets.at(-1)!);
    } finally {
      await page.render(null);
    }
  } finally {
    for (const step of undo.reverse()) step();
  }
}

const press = (key: string, code: string) => act(async () => {
  page.window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key, code, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
});
const headerTab = (): string | null => page.container.querySelector('header .header-tabs [role="tab"][aria-selected="true"]')?.getAttribute("data-tab-id") ?? null;
const panelLabel = (): string | null => page.container.querySelector(`#${PANE_TABPANEL_ID}`)?.getAttribute("aria-label") ?? null;
const currentPane = (): string | null => page.container.querySelector(".pane-frame.is-current")?.getAttribute("data-layout-pane") ?? null;

it("draws the selected pane's tab row, lens switch, Files and connection in the header, and its slot below", async () => {
  await renderApp(async () => {
    const header = page.one("header.app-header.is-zoned");
    expect(headerTab()).toBe("t1");
    expect(header.querySelector('.view-switch[role="group"][aria-label="Chat / Terminal"]')).not.toBeNull();
    expect(header.querySelector('.header-files-button[aria-label="Browse files"]')).not.toBeNull();
    expect(header.querySelector('.header-meta .conn[role="status"]')).not.toBeNull();
    const slot = page.one('.pane-split > .pane-slot[data-slot="a"]');
    expect(slot.getAttribute("data-machine")).toBe("local");
    const panel = page.one(`#${PANE_TABPANEL_ID}`);
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panelLabel()).toBe("First");
    expect(slot.contains(panel)).toBe(true);
  });
});

it("moves to the next pane inside a tab, to the next tab, and round to the first pane after the last", async () => {
  await renderApp(async () => {
    expect([headerTab(), currentPane()]).toEqual(["t1", "p1"]);
    await press("ArrowDown", "ArrowDown");
    expect([headerTab(), currentPane()]).toEqual(["t1", "p3"]);
    await press("}", "BracketRight");
    expect([headerTab(), panelLabel(), currentPane()]).toEqual(["t2", "Second", "p2"]);
    await press("ArrowDown", "ArrowDown");
    expect([headerTab(), panelLabel(), currentPane()]).toEqual(["t1", "First", "p1"]);
  });
});

it("opens New workspace and the palette from their shortcuts", async () => {
  const waitForSelector = async (selector: string) => {
    const deadline = Date.now() + 5_000;
    while (!page.window.document.querySelector(selector)) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${selector}`);
      await Bun.sleep(10);
      await act(async () => {});
    }
    return page.window.document.querySelector(selector);
  };
  await renderApp(async () => {
    expect(page.window.document.querySelector(".new-session-modal")).toBeNull();
    await press("O", "KeyO");
    const titleEl = await waitForSelector("#new-session-title");
    const title = titleEl?.textContent ?? null;
    expect(title?.startsWith("New workspace")).toBe(true);
    expect(page.window.document.querySelector('.command-palette[role="dialog"]')).toBeNull();
    await press("K", "KeyK");
    expect(await waitForSelector('.command-palette[role="dialog"][aria-label="Command palette"]')).not.toBeNull();
  });
});

it("asks for a shell tab in the selected pane's workspace and folder from the header's +", async () => {
  await renderApp(async (sent) => {
    await act(async () => { page.one<HTMLButtonElement>("header .header-tabs .tab-strip-add").click(); });
    expect(sent("/api/tab/create").map((call) => call.body)).toEqual([{ workspace_id: "w1", cwd: "/work/alpha", label: null, agent: null }]);
  });
});

it("asks again without the folder when the workspace's folder is gone, so the server starts the tab at home (#4819)", async () => {
  const gone = (body: unknown): Response => (body as { cwd: string | null }).cwd === null ? tabCreated()
    : Response.json({ error: { code: "invalid_cwd", message: "cwd must be an existing directory" } }, { status: 400 });
  await renderApp(async (sent) => {
    await act(async () => { page.one<HTMLButtonElement>("header .header-tabs .tab-strip-add").click(); });
    expect(sent("/api/tab/create").map((call) => call.body)).toEqual([
      { workspace_id: "w1", cwd: "/work/alpha", label: null, agent: null },
      { workspace_id: "w1", cwd: null, label: null, agent: null },
    ]);
  }, gone);
});

it("lets the subscribed roster supply the new terminal without an extra machines read", async () => {
  await renderApp(async (sent, wire) => {
    await act(async () => { wire.open(); wire.snapshot(["machine-events"]); });
    expect(wire.sent.some((frame) => frame.type === "machine-events")).toBe(true);
    const reads = sent("/api/machines").length;
    await act(async () => { page.one<HTMLButtonElement>("header .header-tabs .tab-strip-add").click(); });
    expect(sent("/api/tab/create")).toHaveLength(1);
    const created = {
      ...snapshot,
      panes: [...snapshot.panes, { ...snapshot.panes[2]!, pane_id: "p9", tab_id: "t9", terminal_id: "term9" }],
      tabs: [...snapshot.tabs, { ...snapshot.tabs[1]!, tab_id: "t9", number: 3 }],
    };
    await act(async () => wire.read({ type: "machine-event", event: { type: "machines", machines: [
      { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: created },
    ] } }));
    expect(headerTab()).toBe("t9");
    expect(sent("/api/machines").length - reads).toBe(0);
  });
});

it("updates the waiting badge and selected title through the feed without committing any of the 21 peer tabs", async () => {
  Object.defineProperty(page.window.HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return this.classList.contains("tab-strip") ? 4096 : 0;
  } });
  await renderApp(async (_, wire) => {
    await act(async () => { wire.open(); wire.snapshot(["machine-events"]); });
    const many = structuredClone(snapshot);
    for (let i = 3; i <= 22; i++) {
      many.tabs.push({ ...snapshot.tabs[1]!, tab_id: `t${i}`, label: `Tab ${i}`, number: i });
      many.panes.push({ ...snapshot.panes[2]!, pane_id: `extra${i}`, tab_id: `t${i}`, terminal_id: `extra${i}` });
    }
    many.workspaces[0]!.tab_count = many.tabs.length;
    many.workspaces[0]!.pane_count = many.panes.length;
    const push = (snapshot: SessionSnapshot) => act(async () => wire.read({ type: "machine-event", event: { type: "machines", machines: [
      { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot },
    ] } }));
    await push(many);
    const tabs = [...page.container.querySelectorAll('[role="tab"][data-tab-id]')];
    expect(tabs).toHaveLength(22);
    const second = page.one('[role="tab"][data-tab-id="t2"]');
    const before = tabs.map(reactProps);
    const root = page.one(".app");
    const appProps = reactProps(root);
    await act(async () => {
      wire.read({ type: "machine-event", event: { type: "machine-message", machine_id: "local",
        message: { type: "pane-status", pane_id: "p2", agent_status: "blocked" } } });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(second.querySelector('[data-status="blocked"]')).not.toBeNull();
    expect(document.title).toStartWith("(1) ");
    expect(tabs.filter((el, i) => reactProps(el) !== before[i]).map((el) => el.getAttribute("data-tab-id"))).toEqual(["t2"]);
    expect(reactProps(root) === appProps).toBe(true);

    const peer = reactProps(second);
    const renamed = structuredClone(many);
    renamed.panes[0]!.terminal_title = "Build report";
    renamed.panes[2]!.agent_status = "blocked";
    await push(renamed);
    expect(document.title).toContain("Build report");
    expect(page.one("h1").textContent).toBe("Build report");
    expect(reactProps(second) === peer).toBe(true);
  });
});

it("keeps actionable PC and pairing requests outside NoticeSlot while folding passive notices inside it", async () => {
  await renderApp(async (_, wire) => {
    await act(async () => {
      wire.open();
      wire.snapshot(["machine-events"]);
      wire.read({
        type: "machine-event",
        event: {
          type: "machines",
          machines: [
            { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot },
            { id: "remote-1", name: "Build box", kind: "ssh", enabled: true, state: "error", error: "needs setup", action_required: "update_bridge", snapshot: null },
          ],
        },
      });
      wire.read({
        type: "machine-event",
        event: {
          type: "pending-redemptions",
          pending: [{ id: "key-1", label: "Tablet", fingerprint: "ABCD-1234", via: "relay", redeemed_at: new Date().toISOString(), slots: { used: 1, of: 5 } }],
        },
      });
      wire.read({
        type: "machine-event",
        event: { type: "device-removed", event_id: "ev-1", device_id: "dev-1", label: "Old phone", removed_at: new Date().toISOString() },
      });
      wire.read({
        type: "machine-event",
        event: { type: "device-removed", event_id: "ev-2", device_id: "dev-2", label: "Old tablet", removed_at: new Date().toISOString() },
      });
    });

    const slot = page.one(".notice-slot");
    const pending = page.one(".pending-keys");
    expect(pending.closest(".notice-slot") === null).toBe(true);
    expect(pending.hasAttribute("data-notice-folded")).toBe(false);

    const machineBanner = [...page.container.querySelectorAll<HTMLElement>(".update-notice")].find((el) => el.textContent?.includes("Build box"));
    expect(machineBanner !== undefined).toBe(true);
    expect(machineBanner!.closest(".notice-slot") === null).toBe(true);
    expect(machineBanner!.hasAttribute("data-notice-folded")).toBe(false);

    const removedInSlot = slot.querySelectorAll(".is-paired");
    expect(removedInSlot.length).toBe(2);
    expect(slot.getAttribute("data-count")).toBe("2");
  });
});
