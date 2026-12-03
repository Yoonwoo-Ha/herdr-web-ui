import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, createElement, useEffect } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../shared/machines.ts";
import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../shared/protocol.ts";
import type { AppActions } from "../lib/actions.ts";
import { SettingsProvider, SIDEBAR_FILTER_STORAGE_KEY, SIDEBAR_LIST_SWITCH_STORAGE_KEY, SIDEBAR_LISTS_STORAGE_KEY } from "../lib/settings.ts";
import { useRosterState } from "../lib/useMachineRoster.ts";
import { installOtherPcs, OtherPcs, useAccountOtherPcs, type OtherPcEvents } from "../lib/relay/otherPcs.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "../lib/account/myPcs.ts";
import { ACCOUNT_SESSION_EVENT } from "../lib/account/store.ts";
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

const desktopPcId = "a".repeat(32);
const holdDesktopLinks = (value: Partial<NonNullable<Parameters<typeof MachineSidebar>[0]["desktopKeyPcs"]>> = {}) => ({
  pcs: [{ server_id: desktopPcId, name: "Studio" }],
  status: new Map(),
  recheck: () => {},
  signInAgain: null,
  ...value,
});

it("uses a foldable driving group rather than a link for an own-window PC", async () => {
  const studio: Machine = { ...pc("studio", "relay", "Studio", snapshotOf(["studio-ws"], [pane("studio:term", "studio-ws")])), view_only: true, own_window_drives: true, server_id: desktopPcId };
  function Desktop() {
    const { machines, setMachines } = useRosterState(true);
    useEffect(() => { setMachines([desk, studio]); }, [setMachines]);
    return createElement(MachineSidebar, {
      machines, desktopKeyPcs: holdDesktopLinks(), selectedMachineId: "local", selectedPaneId: null, activity, actions,
      onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {},
    });
  }
  await page.render(createElement(SettingsProvider, null, createElement(Desktop)));
  const group = page.one('section[aria-label="PC Studio"]');
  const title = page.one<HTMLButtonElement>('button[aria-label="Collapse Studio"]');
  expect(group.textContent).not.toContain("View only");
  expect(page.container.querySelector(`a[href="/s/${desktopPcId}/"]`)).toBeNull();
  expect(title.getAttribute("aria-expanded")).toBe("true");
  expect(group.querySelector('li[data-workspace="studio-ws"]')).not.toBeNull();
  // a PC's own window keeps Add PC in Settings
  expect(page.container.querySelector(".machine-add-pc")).toBeNull();
  await act(async () => { title.click(); });
  expect(title.getAttribute("aria-expanded")).toBe("false");
  expect(group.querySelector('li[data-workspace="studio-ws"]')).toBeNull();
});

it("opens a new workspace on the PC whose + was pressed, from every PC row a driving device sees", async () => {
  const asked: string[] = [];
  const sidebar = (watching: boolean) => createElement(SettingsProvider, null, createElement(MachineSidebar, {
    machines: [desk, lab], selectedMachineId: "local", selectedPaneId: null, activity, actions, watching,
    onSelect: () => {}, onNew: (machineId: string) => { asked.push(machineId); }, onSetup: () => {}, onUsageLogin: () => {},
  }));
  await page.render(sidebar(false));
  const plus = page.one<HTMLButtonElement>('section[aria-label="PC Lab"] button[aria-label="New workspace · Lab"]');
  expect(page.container.querySelectorAll("button.machine-new").length).toBe(2);
  await act(async () => { plus.click(); });
  expect(asked).toEqual(["lab"]);
  await page.render(sidebar(true));
  expect(page.container.querySelector("button.machine-new")).toBeNull();
});

it("lists another PC of the hosted app as a folded tree of its own, whose + connects it and then opens New workspace there", async () => {
  const laptopId = "b".repeat(32);
  const opened: string[] = [];
  let events: OtherPcEvents | undefined;
  const others = new OtherPcs({
    open: async (serverId) => {
      opened.push(serverId);
      return { kind: "relay", route: "relay", fetch: async () => Response.json({}), openSocket: () => ({}) as never, openEventSource: () => ({}) as never, resourceUrl: (path: string) => path, close: () => {} };
    },
    events: (_machineId, _transport, told) => { events = told; return () => {}; },
    hidden: () => false, onVisibility: () => () => {}, setTimeout: () => () => {}, storage: null, foldKey: (id) => id,
  });
  installOtherPcs(others);
  others.setCandidates([{ server_id: laptopId, name: "Laptop", relay: "wss://relay.ovis.sh" }]);
  const asked: string[] = [];
  function Shell() {
    const { machines, setMachines } = useRosterState();
    useEffect(() => { setMachines([desk]); }, [setMachines]);
    return createElement(MachineSidebar, {
      machines, selectedMachineId: "local", selectedPaneId: null, activity, actions,
      onSelect: () => {}, onNew: (machineId: string) => { asked.push(machineId); }, onSetup: () => {}, onUsageLogin: () => {},
    });
  }
  try {
    await page.render(createElement(SettingsProvider, null, createElement(Shell)));
    const group = page.one('section[aria-label="PC Laptop"]');
    expect(page.one('button[aria-label="Expand Laptop"]').getAttribute("aria-expanded")).toBe("false");
    // folded with no session is no fault: no off dot, no greyed name, and nothing opened
    expect(group.querySelector(".machine-dot")).toBeNull();
    expect(group.classList.contains("is-offline")).toBe(false);
    expect(opened).toEqual([]);
    await act(async () => { page.one<HTMLButtonElement>('button[aria-label="New workspace · Laptop"]').click(); });
    expect(opened).toEqual([laptopId]);
    expect(asked).toEqual([]);
    await act(async () => {
      events!.live(true);
      events!.machines([{ ...pc("local", "local", "Laptop", snapshotOf(["laptop-ws"], [pane("laptop:term", "laptop-ws")])) }]);
    });
    expect(asked).toEqual([`shell-pc-${laptopId}`]);
    expect(group.querySelector('li[data-workspace="laptop-ws"]')).not.toBeNull();
    expect(page.container.querySelector(`a[href="/s/${laptopId}/"]`)).toBeNull();
  } finally {
    installOtherPcs(null);
  }
});

it("lists the account's PCs this device has no pairing for on a PC's page of the hosted app: a tree where its key opens one, the off ones in the off fold", async () => {
  const [hereId, deskId, cursorA, cursorB, winId] = ["c", "d", "e", "f", "0"].map((digit) => digit.repeat(32)) as [string, string, string, string, string];
  const meta = page.window.document.createElement("meta");
  meta.setAttribute("name", "ovis-shell");
  meta.setAttribute("content", "relay");
  page.window.document.head.append(meta);
  page.window.history.replaceState(null, "", `/s/${hereId}/`);
  const opened: string[] = [];
  const others = new OtherPcs({
    open: async (serverId) => { opened.push(serverId); throw new Error("not in this test"); },
    events: () => () => {}, hidden: () => false, onVisibility: () => () => {}, setTimeout: () => () => {}, storage: null, foldKey: (id) => id,
    account: {
      rows: () => [
        { server_id: deskId, name: "Desk", relay: "wss://relay.ovis.sh", open: true, off: false },
        { server_id: cursorA, name: "cursor", relay: "wss://relay.ovis.sh", open: true, off: true },
        { server_id: cursorB, name: "cursor", relay: "wss://relay.ovis.sh", open: false, off: true },
        { server_id: winId, name: "DESKTOP-K8DAINV", relay: "wss://relay.ovis.sh", open: false, off: true },
      ],
      read: async () => {},
    },
  });
  installOtherPcs(others);
  // this page has no IndexedDB, so this device's own pairings read as none
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  const laptop = pc("local", "local", "Laptop", snapshotOf(["laptop-ws"], [pane("laptop:term", "laptop-ws")]));
  function Shell() {
    const { machines, setMachines } = useRosterState();
    useEffect(() => { setMachines([laptop]); }, [setMachines]);
    return createElement(MachineSidebar, {
      machines, selectedMachineId: "local", selectedPaneId: null, activity, actions,
      onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {},
    });
  }
  try {
    // the account's PCs are read as the list shows: their first rows are told to the list's subscribers
    const read = new Promise<void>((resolve) => { const stop = others.subscribe(() => { stop(); resolve(); }); });
    await page.render(createElement(SettingsProvider, null, createElement(Shell)));
    await act(async () => { await read; });
    // the page's own PC is named beside the others, and Desk is a folded tree of its own, not a link
    expect(page.one('section[aria-label="PC Laptop"]').classList.contains("is-headerless")).toBe(false);
    const desk = page.one('section[aria-label="PC Desk"]');
    expect(desk.classList.contains("is-offline")).toBe(false);
    expect(page.container.querySelector(`a[href="/s/${deskId}/"]`)).toBeNull();
    expect(opened).toEqual([]);
    const summary = page.one<HTMLButtonElement>(".machine-list .machine-offline-toggle");
    expect(summary.textContent).toBe("3 PCs off");
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    const offRows = [cursorA, cursorB, winId].map((id) => page.one(`a[href="/s/${id}/"]`).closest<HTMLElement>(".shell-pc")!);
    for (const row of offRows) expect(row.closest("[hidden]")).not.toBeNull();
    // nothing of this device checks an account PC: its muted row says Off to a screen reader alone (the fold says it),
    // with no Check again that would drop its row
    expect(offRows.map((row) => row.querySelector(".visually-hidden")?.textContent)).toEqual(["Off", "Off", "Off"]);
    expect(page.container.querySelector(".shell-pc-check, .shell-pc-off")).toBeNull();
    const tails = offRows.slice(0, 2).map((row) => row.querySelector(".machine-kind")?.textContent);
    expect(tails[0]).not.toBe(tails[1]);
    expect(tails.every((tail) => tail?.startsWith("· "))).toBe(true);
    // adding a PC is the list's last row here, where every PC is: there is no list of PCs to pick from
    const add = page.one<HTMLButtonElement>(".machine-list > button.machine-add-pc");
    expect(add.textContent).toBe("Add PC");
    expect(add.previousElementSibling?.querySelector(".shell-pcs")).not.toBeNull();
  } finally {
    warned.mockRestore();
    installOtherPcs(null);
    meta.remove();
    page.window.history.replaceState(null, "", "/");
  }
});

it("reads the account's PCs once as a PC's page opens with its list folded away, again when the list shows, when the account's PCs or the sign-in change, and when the window is back", async () => {
  let reads = 0;
  const others = new OtherPcs({
    open: async () => { throw new Error("not in this test"); }, events: () => () => {}, hidden: () => false, onVisibility: () => () => {},
    setTimeout: () => () => {}, storage: null, foldKey: (id) => id,
    account: { rows: () => [], read: async () => { reads += 1; } },
  });
  // a window that has the focus as the page opens
  Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
  function Probe({ shown }: { shown: boolean }) { useAccountOtherPcs(others, shown); return null; }
  await page.render(createElement(Probe, { shown: false }));
  expect(reads).toBe(1);
  await page.render(createElement(Probe, { shown: false }));
  expect(reads).toBe(1);
  await page.render(createElement(Probe, { shown: true }));
  expect(reads).toBe(2);
  await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_PCS_CHANGED_EVENT)); });
  expect(reads).toBe(3);
  // a sign-out or another account read again, so nothing of the account before stays listed
  await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_SESSION_EVENT)); });
  expect(reads).toBe(4);
  // back from another tab or app, where the sign-in may have changed without this window's event: read once
  await act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });
  expect(reads).toBe(4);
  await act(async () => { page.window.dispatchEvent(new page.window.Event("blur")); page.window.dispatchEvent(new page.window.Event("focus")); });
  expect(reads).toBe(5);
});

it("reads the account's PCs again the first time a PC's page opened in a background tab shows", async () => {
  let reads = 0;
  const others = new OtherPcs({
    open: async () => { throw new Error("not in this test"); }, events: () => () => {}, hidden: () => false, onVisibility: () => () => {},
    setTimeout: () => () => {}, storage: null, foldKey: (id) => id,
    account: { rows: () => [], read: async () => { reads += 1; } },
  });
  let state: DocumentVisibilityState = "hidden";
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => state });
  function Probe() { useAccountOtherPcs(others, false); return null; }
  await page.render(createElement(Probe));
  expect(reads).toBe(1);
  state = "visible";
  await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
  expect(reads).toBe(2);
});

it("reads the account's PCs again the first time a PC's page opened in a visible window without the focus gets it", async () => {
  let reads = 0;
  const others = new OtherPcs({
    open: async () => { throw new Error("not in this test"); }, events: () => () => {}, hidden: () => false, onVisibility: () => () => {},
    setTimeout: () => () => {}, storage: null, foldKey: (id) => id,
    account: { rows: () => [], read: async () => { reads += 1; } },
  });
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => "visible" });
  Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => false });
  function Probe() { useAccountOtherPcs(others, false); return null; }
  await page.render(createElement(Probe));
  expect(reads).toBe(1);
  await act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });
  expect(reads).toBe(2);
});

it("folds an unreachable group and an off link together at the end of the PC list", async () => {
  const checked: string[] = [];
  const unreachable: Machine = { ...lab, state: "reconnecting", error: "ssh: connect to host lab port 22: No route to host" };
  const desktopKeyPcs = holdDesktopLinks({
    status: new Map([[desktopPcId, { kind: "offline", reason: "pc" }]]),
    recheck: (id: string) => { checked.push(id); },
  });
  await page.render(createElement(SettingsProvider, null, createElement(MachineSidebar, {
    machines: [desk, unreachable], desktopKeyPcs, selectedMachineId: "local", selectedPaneId: null, activity, actions,
    onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {},
  })));
  const summary = page.one<HTMLButtonElement>('.machine-list .machine-offline-toggle[aria-expanded="false"]');
  const group = page.one('section[aria-label="PC Lab"]');
  const link = page.one(`a[href="/s/${desktopPcId}/"]`);
  expect(summary.textContent).toBe("2 PCs off");
  expect(group.hidden).toBe(true);
  expect(link.closest("[hidden]")).not.toBeNull();
  expect(summary.parentElement?.nextElementSibling).toBe(group);
  await act(async () => { summary.click(); });
  expect(summary.getAttribute("aria-expanded")).toBe("true");
  expect(group.hidden).toBe(false);
  expect(link.closest("[hidden]")).toBeNull();
  const check = page.one<HTMLButtonElement>(".shell-pc-check");
  expect(check.textContent).toBe("Check again");
  await act(async () => { check.click(); });
  expect(checked).toEqual([desktopPcId]);
});

it("shows a matching PC from the folded off group while the filter is on, and folds it again when cleared", async () => {
  const nas: Machine = { ...pc("nas", "relay", "NAS", snapshotOf(["media"], [])), state: "reconnecting", error: "The PC did not answer through the relay" };
  page.window.localStorage.setItem(SIDEBAR_FILTER_STORAGE_KEY, "true");
  await mount([desk, nas]);
  const group = page.one('section[aria-label="PC NAS"]');
  expect(group.hidden).toBe(true);
  const field = page.one<HTMLInputElement>(".sidebar-filter-input");
  await page.type(field, "NAS");
  expect(group.hidden).toBe(false);
  expect(page.one(".machine-offline-toggle").getAttribute("aria-expanded")).toBe("true");
  await page.type(field, "");
  expect(group.hidden).toBe(true);
});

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

it("steps through the agents under their workspace, as the switch's Workspaces lists them", async () => {
  laidOut();
  page.window.localStorage.setItem(SIDEBAR_LIST_SWITCH_STORAGE_KEY, "true");
  page.window.localStorage.setItem(SIDEBAR_LISTS_STORAGE_KEY, JSON.stringify("workspaces"));
  await mount([desk]);
  await act(async () => workspaceRow("api").focus());
  const row = () => document.activeElement?.closest("li[data-agent-pane]")?.getAttribute("data-agent-pane") ?? focused();
  const down: (string | null)[] = [];
  for (let step = 0; step < 3; step++) {
    expect(await press("ArrowDown")).toBe(true);
    down.push(row());
  }
  expect(down).toEqual(["api:claude", "web", "web:pi"]);
  expect(await press("ArrowUp")).toBe(true);
  expect(row()).toBe("web");
});

it("steps through the agents under their workspace when the Agents list is hidden", async () => {
  laidOut();
  page.window.localStorage.setItem("ovis:sidebar-agent-tree", "true");
  page.window.localStorage.setItem("ovis:sidebar-hide-agents-list", "true");
  await mount([desk]);
  await act(async () => workspaceRow("api").focus());
  const row = () => document.activeElement?.closest("li[data-agent-pane]")?.getAttribute("data-agent-pane") ?? focused();
  const down: (string | null)[] = [];
  for (let step = 0; step < 3; step++) {
    expect(await press("ArrowDown")).toBe(true);
    down.push(row());
  }
  expect(down).toEqual(["api:claude", "web", "web:pi"]);
  expect(await press("ArrowUp")).toBe(true);
  expect(row()).toBe("web");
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
