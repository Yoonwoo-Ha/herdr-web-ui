import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../shared/machines.ts";
import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../shared/protocol.ts";
import type { AppActions } from "../lib/actions.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineSidebar } from "./MachineSidebar.tsx";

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

const desk = pc("local", "local", "Desk", snapshotOf(["api", "web"], [
  pane("api:claude", "api", { agent: "claude", title: "fix login", agent_status: "working" }),
  pane("web:pi", "web", { agent: "pi", title: "styles" }),
]));
const lab = pc("lab", "ssh", "Lab", snapshotOf(["docs"], [pane("docs:codex", "docs", { agent: "codex", title: "review", agent_status: "working" })]));

const mount = async (machines: Machine[]) => {
  await page.render(createElement(SettingsProvider, null, createElement(MachineSidebar, {
    machines, selectedMachineId: "local", selectedPaneId: null, activity, actions,
    onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {},
  })));
};
// happy-dom lays nothing out: a row under a [hidden] fold (the Agents list's resting idle agents) has no box, as in a browser
const laidOut = () => Object.defineProperty(page.window.Element.prototype, "getClientRects", { configurable: true, value(this: Element) {
  return this.closest("[hidden]") === null ? [new page.window.DOMRect(0, 0, 200, 24)] : [];
} });
const workspaceRow = (id: string) => page.one(`li[data-workspace="${id}"] .workspace-select`);
const focused = (): string | null => {
  const row = document.activeElement;
  return row?.closest("li[data-pane]")?.getAttribute("data-pane") ?? row?.closest("li[data-workspace]")?.getAttribute("data-workspace") ?? row?.className ?? null;
};
/** a keydown on the focused element, as the browser sends it: true when the sidebar took the key (preventDefault) */
const press = async (key: string, modifiers: Pick<KeyboardEventInit, "altKey" | "ctrlKey" | "metaKey" | "shiftKey"> = {}): Promise<boolean> => {
  const target = document.activeElement!;
  let taken = false;
  await act(async () => { taken = !target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers })); });
  return taken;
};

it("steps with Down and Up through every shown row, across PCs and on into the Agents list, skipping a folded row and stopping at either end", async () => {
  laidOut();
  await mount([desk, lab]);
  await act(async () => workspaceRow("api").focus());
  const down: (string | null)[] = [];
  for (let step = 0; step < 4; step++) {
    expect(await press("ArrowDown")).toBe(true);
    down.push(focused());
  }
  // the idle pi is folded under "resting": past codex there is no row to go to, and the key stays the browser's
  expect(down).toEqual(["web", "docs", "api:claude", "docs:codex"]);
  expect(await press("ArrowDown")).toBe(false);
  expect(focused()).toBe("docs:codex");
  const up: (string | null)[] = [];
  for (let step = 0; step < 4; step++) {
    expect(await press("ArrowUp")).toBe(true);
    up.push(focused());
  }
  expect(up).toEqual(["api:claude", "docs", "web", "api"]);
  expect(await press("ArrowUp")).toBe(false);
  expect(focused()).toBe("api");
});

it("passes over the agent row of a PC that is off, which cannot take the focus", async () => {
  laidOut();
  const nas = pc("nas", "relay", "NAS", snapshotOf(["media"], [pane("media:opencode", "media", { agent: "opencode", title: "sync" })]));
  // the resting agents shown, so the off PC's agent lies between two the focus can take
  page.window.localStorage.setItem("ovis:agents-resting-open", "1");
  await mount([desk, { ...lab, state: "reconnecting" }, nas]);
  expect([...page.container.querySelectorAll("li[data-pane]:not([hidden])")].map((row) => [row.getAttribute("data-pane"), row.querySelector(".agent-select")!.hasAttribute("disabled")]))
    .toEqual([["api:claude", false], ["web:pi", false], ["docs:codex", true], ["media:opencode", false]]);
  await act(async () => page.one<HTMLElement>('li[data-pane="web:pi"] .agent-select').focus());
  expect(await press("ArrowDown")).toBe(true);
  expect(focused()).toBe("media:opencode");
  expect(await press("ArrowUp")).toBe(true);
  expect(focused()).toBe("web:pi");
});

it("leaves Up and Down with a modifier, and on a control that is not a row, to the browser", async () => {
  laidOut();
  await mount([desk, lab]);
  await act(async () => workspaceRow("web").focus());
  // the focus stays: a modified arrow belongs to another binding (Alt+arrow moves the workspace itself)
  for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const) {
    for (const key of ["ArrowDown", "ArrowUp"]) {
      await press(key, { [modifier]: true });
      expect([modifier, key, focused()]).toEqual([modifier, key, "web"]);
    }
  }
  const manage = page.one('section[aria-label="PC Lab"] button.machine-menu-reader');
  await act(async () => manage.focus());
  expect(await press("ArrowDown")).toBe(false);
  expect(await press("ArrowUp")).toBe(false);
  expect(document.activeElement).toBe(manage);
});
