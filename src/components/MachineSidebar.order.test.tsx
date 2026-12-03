import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, reactProps, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../shared/machines.ts";
import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../shared/protocol.ts";
import type { AppActions } from "../lib/actions.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineSidebar } from "./MachineSidebar.tsx";
import { MACHINE_ORDER_KEY } from "../lib/machineOrder.ts";

const actions = new Proxy({}, { get: () => () => {} }) as AppActions;
const activity = { seqs: () => new Map<string, number>(), status: (_machineId: string, pane: { agent_status?: PaneInfo["agent_status"] }) => pane.agent_status };
const workspace = (id: string): WorkspaceInfo =>
  ({ workspace_id: id, label: id, active_tab_id: `${id}:t1`, number: 1, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle", worktree: null });
const pane = (id: string, workspaceId: string, extra: Partial<PaneInfo> = {}): PaneInfo =>
  ({ pane_id: id, workspace_id: workspaceId, tab_id: `${workspaceId}:t1`, terminal_id: `${id}:term`, revision: 1, focused: false, agent_status: "idle", ...extra });
const snapshotOf = (workspaces: string[], panes: PaneInfo[]): SessionSnapshot => ({
  protocol: 22, version: "test", layouts: [], agents: [],
  workspaces: workspaces.map(workspace),
  tabs: workspaces.map((id) => ({ tab_id: `${id}:t1`, workspace_id: id, label: "1", number: 1, pane_count: 1, focused: false, agent_status: "idle" })),
  panes,
});
const pc = (id: string, kind: Machine["kind"], name: string, snapshot: SessionSnapshot, state: Machine["state"] = "connected"): Machine =>
  ({ id, kind, name, enabled: true, state, snapshot, error: null, action_required: null, remote_ovis: null }) as unknown as Machine;

let page: Page;
let fetched: { mockRestore(): void };
const descriptors = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
  Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: "test" });
  Object.defineProperty(page.window, "innerWidth", { configurable: true, value: 1280 });
  Object.defineProperty(page.window, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: (run: FrameRequestCallback) => { run(0); return 1; } });
  Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
  for (const [key, value] of Object.entries({ localStorage: page.window.localStorage, HTMLElement: page.window.HTMLElement })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ error: "not a repository" }, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
});

afterEach(async () => {
  fetched.mockRestore();
  await page.close();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  descriptors.clear();
});

const desk = pc("local", "local", "Desk", snapshotOf(["api"], [pane("api:claude", "api", { agent: "claude", title: "fix login" })]));
const lab = pc("lab", "ssh", "Lab", snapshotOf(["docs"], [pane("docs:codex", "docs", { agent: "codex", title: "review" })]));
const home = pc("home", "ssh", "Home", snapshotOf(["notes"], [pane("notes:pi", "notes", { agent: "pi", title: "notes" })]));

const mount = async (machines: Machine[]) => {
  await page.render(createElement(SettingsProvider, null, createElement(MachineSidebar, {
    machines, selectedMachineId: "local", selectedPaneId: null, activity, actions,
    onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {},
  })));
};
const stored = (): unknown => JSON.parse(page.window.localStorage.getItem(MACHINE_ORDER_KEY) ?? "null");
const group = (name: string) => page.one(`section[aria-label="PC ${name}"]`);
// happy-dom lays nothing out, and a menu whose anchor has no box closes at once, as in a browser; the menu samples
// its anchor every frame, so a frame that ran at once would sample forever (MachineSidebar.recheck.test.tsx)
const laidOut = () => {
  for (const [key, value] of Object.entries({ clientWidth: 200, clientHeight: 800, offsetWidth: 200, offsetHeight: 100 })) Object.defineProperty(page.window.HTMLElement.prototype, key, { configurable: true, value });
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
  spyOn(page.window.HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new page.window.DOMRect(0, 0, 200, 24));
};
const openMenu = async (name: string) => { laidOut(); await act(async () => { group(name).querySelector<HTMLButtonElement>(".machine-menu-reader")!.click(); }); };
const press = async (target: HTMLElement, key: string, modifiers: Pick<KeyboardEventInit, "altKey" | "ctrlKey" | "metaKey" | "shiftKey"> = {}): Promise<boolean> => {
  let taken = false;
  await act(async () => { taken = !target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers })); });
  return taken;
};

it("leaves the moves out of a PC's menu, which keeps its items", async () => {
  await mount([desk, lab, home]);
  await openMenu("Desk");
  expect([...document.querySelectorAll("[data-item]")].map((entry) => entry.getAttribute("data-item"))).toEqual(["new"]);
});

it("moves a PC with Alt+Up and Alt+Down on its title, and leaves the key to the browser at an end", async () => {
  await mount([desk, lab, home]);
  const title = group("Lab").querySelector<HTMLButtonElement>(".machine-title")!;
  expect(title.getAttribute("aria-keyshortcuts")).toContain("Alt+ArrowUp Alt+ArrowDown");
  expect(await press(title, "ArrowDown", { altKey: true })).toBe(true);
  expect(stored()).toEqual(["local", "home", "lab"]);
  // a plain arrow is the list's own step, not a move
  page.window.localStorage.removeItem(MACHINE_ORDER_KEY);
  expect(await press(group("Desk").querySelector<HTMLButtonElement>(".machine-title")!, "ArrowDown")).toBe(false);
  expect(await press(group("Desk").querySelector<HTMLButtonElement>(".machine-title")!, "ArrowUp", { altKey: true })).toBe(true);
  expect(stored()).toBeNull();
});

it("drops a dragged PC's header before or after the PC under the pointer, and takes no other drag", async () => {
  await mount([desk, lab, home]);
  const data = new Map<string, string>();
  const transfer = { types: [] as string[], effectAllowed: "", dropEffect: "", setData(type: string, value: string) { data.set(type, value); this.types = [...data.keys()]; }, getData: (type: string) => data.get(type) ?? "" };
  const box = { top: 100, height: 40, left: 0, width: 200, bottom: 140, right: 200 };
  const fire = async (element: Element, handler: string, clientY = 0) => {
    let prevented = false;
    await act(async () => { (reactProps(element)[handler] as (event: unknown) => void)({ dataTransfer: transfer, clientY, currentTarget: { getBoundingClientRect: () => box }, preventDefault: () => { prevented = true; } }); });
    return prevented;
  };
  const header = group("Home").querySelector(".machine-header")!;
  expect(header.getAttribute("draggable")).toBe("true");
  await fire(header, "onDragStart");
  expect(await fire(group("Desk"), "onDragOver", 110)).toBe(true);
  expect(group("Desk").getAttribute("data-drop")).toBe("before");
  // the lower half of Lab, the PC right above Home, is where Home already is: no line for a drop that changes nothing
  await fire(group("Lab"), "onDragOver", 130);
  expect(group("Lab").hasAttribute("data-drop")).toBe(false);
  // leaving a group for a place outside it takes its line away
  await fire(group("Desk"), "onDragOver", 110);
  await act(async () => { (reactProps(group("Desk")).onDragLeave as (event: unknown) => void)({ currentTarget: group("Desk"), relatedTarget: document.body }); });
  expect(group("Desk").hasAttribute("data-drop")).toBe(false);
  await fire(group("Desk"), "onDragOver", 110);
  await fire(group("Desk"), "onDrop");
  expect(stored()).toEqual(["home", "local", "lab"]);
  expect(group("Desk").hasAttribute("data-drop")).toBe(false);
  // dropped on the lower half of Desk, the PC right above it, Lab stays where it is
  await fire(group("Lab").querySelector(".machine-header")!, "onDragStart");
  await fire(group("Desk"), "onDragOver", 130);
  expect(group("Desk").hasAttribute("data-drop")).toBe(false);
  await fire(group("Desk"), "onDrop", 130);
  expect(stored()).toEqual(["home", "local", "lab"]);
  // a workspace dragged over a PC is not a PC's move
  data.clear();
  transfer.types = ["application/x-herdr-workspace"];
  expect(await fire(group("Lab"), "onDragOver", 110)).toBe(false);
});

it("draws no move for a lone PC", async () => {
  await mount([lab]);
  expect(group("Lab").querySelector(".machine-header")!.hasAttribute("draggable")).toBe(false);
});

it("moves past the folded offline section only to the next PC in the same section", async () => {
  const offline: Machine = { ...lab, state: "reconnecting", error: "ssh: connect to host lab port 22: No route to host" };
  await mount([desk, offline, home]);
  expect(group("Lab").hidden).toBe(true);

  await press(page.one('section[aria-label="PC Desk"] .machine-title'), "ArrowDown", { altKey: true });

  expect(stored()).toEqual(["lab", "home", "local"]);
});
