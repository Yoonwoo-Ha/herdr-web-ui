import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { docPanels, type DocPanel } from "../lib/docPanels.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { panelLists, type PanelList } from "../lib/panelLists.ts";
import { isLayoutResizing } from "../lib/resizeHold.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import { PaneCanvas } from "./PaneCanvas.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });

const makePane = (id: string): HerdrPane =>
  ({ pane_id: id, workspace_id: "w1", tab_id: "t1", terminal_id: `${id}:term`, revision: 1, focused: id === "p1", agent_status: "idle", label: id }) as HerdrPane;

const P1 = makePane("p1");
const P2 = makePane("p2");

const lone: SessionSnapshot = {
  protocol: 22, version: "test", agents: [],
  workspaces: [{ workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null }],
  tabs: [{ tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: true, agent_status: "idle" }],
  panes: [P1],
  layouts: [{ tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 }, panes: [{ pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 100, height: 40 } }], splits: [] }],
};

const pair = (zoomed: boolean): SessionSnapshot => ({
  ...lone,
  panes: [P1, P2],
  layouts: [{
    tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed, area: { x: 0, y: 0, width: 100, height: 40 },
    panes: [{ pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 50, height: 40 } }, { pane_id: "p2", focused: false, rect: { x: 50, y: 0, width: 50, height: 40 } }],
    splits: [{ id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 40 } }],
  }],
});

describe("a pane's document panel in its tab's layout", () => {
  let page: Page;
  let asked: string[];
  let selected: [string, boolean | undefined][];
  let splits: Map<string, boolean>;

  beforeEach(() => {
    page = openPage();
    asked = [];
    selected = [];
    splits = new Map();
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
    Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
    page.setGlobals({ localStorage: page.window.localStorage });
    setTransport({ ...nativeTransport, fetch: async (input) => { asked.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url); return Response.json({}); } });
  });

  afterEach(async () => {
    await act(async () => { docPanels.close("local", P1); docPanels.close("local", P2); panelLists.show("local", P1, null); });
    setTransport(nativeTransport);
    await page.close();
  });

  const draw = (snapshot: SessionSnapshot, panels = true, selectedPaneId = "p1", docLists = false) => page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
    createElement(PaneCanvas, {
      snapshot, pane: snapshot.panes.find((item) => item.pane_id === selectedPaneId) as HerdrPane, selectedPaneId, onChanged: () => {},
      onSelect: (paneId: string, focusInput?: boolean) => { selected.push([paneId, focusInput]); },
      renderPane: (item: HerdrPane | null, _active: boolean, split: boolean) => { if (item) splits.set(item.pane_id, split); return null; },
      docLists, renderDocPanel: panels ? (owner: HerdrPane, panel: DocPanel | null, _shown: boolean, list: PanelList | null) => createElement("p", { className: "probe" }, `${owner.pane_id}: ${list === null ? "" : `[${list}] `}${(panel?.tabs ?? []).map((tab) => tab.doc.kind === "web" ? tab.doc.url : tab.doc.path).join(", ")}`) : undefined,
    }))));
  const frame = (id: string) => page.container.querySelector<HTMLElement>(`.pane-frame[data-layout-pane="${id}"]`)!;
  const panel = (id: string) => page.container.querySelector<HTMLElement>(`.doc-panel[data-doc-panel="${id}"]`);
  const open = (pane: HerdrPane, path: string) => act(async () => { docPanels.open("local", pane, { kind: "file", path }); });

  it("stands right of the pane, in the cell the pane had alone, at the share kept for it", async () => {
    await open(P1, "docs/guide.md");
    await act(async () => { docPanels.resize("local", P1, 0.4); });
    await draw(lone);
    expect(panel("p1")!.textContent).toBe("p1: docs/guide.md");
    expect(frame("p1").style.width).toContain("40%");
    expect(panel("p1")!.style.left).toContain("40%");
    expect(panel("p1")!.style.width).toContain("60%");
    expect(panel("p1")!.style.height).toContain("100%");
  });

  it("is as wide as a list while it holds one alone, never more than half the cell, and takes the share kept for it with the first document", async () => {
    await draw(lone, true, "p1", true);
    expect(panel("p1")).toBeNull();
    await act(async () => { panelLists.show("local", P1, "files"); });
    expect(panel("p1")!.textContent).toBe("p1: [files] ");
    expect(frame("p1").style.width).toContain("100% - min(var(--panel-list-w), 50%)");
    expect(panel("p1")!.style.width).toContain("min(var(--panel-list-w), 50%)");
    expect(frame("p1").classList.contains("is-single")).toBe(false);
    expect(page.container.querySelector(".doc-panel-divider")).toBeNull();

    await open(P1, "docs/guide.md");
    const width = frame("p1").style.width;
    expect(width).toContain("50%");
    expect(page.container.querySelector(".doc-panel-divider")).not.toBeNull();
    // with a document open the list comes and goes inside the panel: the terminal keeps its width
    await act(async () => { panelLists.show("local", P1, null); });
    expect([frame("p1").style.width, panel("p1")!.textContent]).toEqual([width, "p1: docs/guide.md"]);
    await act(async () => { panelLists.show("local", P1, "files"); });
    expect(frame("p1").style.width).toBe(width);
  });

  it("stays mounted out of reach once its list was shut, so the list comes back as it was left", async () => {
    await act(async () => { panelLists.show("local", P1, "files"); });
    await draw(lone, true, "p1", true);
    const list = panel("p1");
    await act(async () => { panelLists.show("local", P1, null); });
    expect(frame("p1").style.width).toContain("100% - ");
    expect(frame("p1").style.width).not.toContain("min(");
    expect(frame("p1").classList.contains("is-single")).toBe(true);
    expect([panel("p1"), panel("p1")!.classList.contains("is-hidden"), panel("p1")!.hasAttribute("inert")]).toEqual([list, true, true]);
    await act(async () => { panelLists.show("local", P1, "files"); });
    expect([panel("p1"), panel("p1")!.classList.contains("is-hidden")]).toEqual([list, false]);
  });

  it("holds no list where files do not open beside the pane", async () => {
    await act(async () => { panelLists.show("local", P1, "files"); });
    await draw(lone);
    expect(panel("p1")).toBeNull();
    expect(frame("p1").classList.contains("is-single")).toBe(true);
  });

  it("gives its pane the title row and the narrow drawing of a split pane", async () => {
    await draw(lone);
    expect(frame("p1").classList.contains("is-single")).toBe(true);
    expect(splits.get("p1")).toBe(false);
    await open(P1, "docs/guide.md");
    expect(frame("p1").classList.contains("is-single")).toBe(false);
    expect(frame("p1").querySelector(".pane-frame-head")).not.toBeNull();
    expect(splits.get("p1")).toBe(true);
  });

  it("is not drawn where the window has no room for one, and its pane keeps its whole cell", async () => {
    await open(P1, "docs/guide.md");
    await draw(lone, false);
    expect(page.container.querySelector(".doc-panel")).toBeNull();
    expect(frame("p1").style.width).toContain("100%");
    expect(frame("p1").classList.contains("is-single")).toBe(true);
  });

  it("cuts only its own pane's cell in a split tab", async () => {
    await open(P2, "notes.txt");
    await draw(pair(false));
    expect(frame("p1").style.width).toContain("50%");
    expect(frame("p2").style.left).toContain("50%");
    expect(frame("p2").style.width).toContain("25%");
    expect(panel("p2")!.style.left).toContain("75%");
    expect(panel("p1")).toBeNull();
  });

  it("places a page of the pane's PC as it places a file: in that pane's cell, among its documents, and beside no other pane", async () => {
    await open(P2, "notes.txt");
    await act(async () => { docPanels.open("local", P2, { kind: "web", url: "http://localhost:5173/" }); });
    await draw(pair(false));
    expect(panel("p2")!.textContent).toBe("p2: notes.txt, http://localhost:5173/");
    expect(frame("p2").style.width).toContain("25%");
    expect(panel("p2")!.style.left).toContain("75%");
    expect(panel("p2")!.style.width).toContain("25%");
    expect(panel("p1")).toBeNull();
    expect(frame("p1").style.width).toContain("50%");
  });

  it("waits, kept and out of reach, behind a pane that herdr shows alone", async () => {
    await open(P2, "notes.txt");
    await draw(pair(false));
    await draw(pair(true));
    expect(panel("p2")!.classList.contains("is-hidden")).toBe(true);
    expect(panel("p2")!.hasAttribute("inert")).toBe(true);
    expect(panel("p2")!.textContent).toBe("p2: notes.txt");
    await draw(pair(false));
    expect(panel("p2")!.classList.contains("is-hidden")).toBe(false);
  });

  it("selects its pane on a press, without sending the keyboard to the terminal", async () => {
    await open(P2, "notes.txt");
    await draw(pair(false));
    await act(async () => { panel("p2")!.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }) as unknown as Event); });
    expect(selected).toEqual([["p2", false]]);
  });

  it("moves its divider by the arrow keys and by a drag, and keeps the share", async () => {
    await open(P1, "docs/guide.md");
    await draw(lone);
    const divider = () => page.container.querySelector<HTMLElement>(".doc-panel-divider")!;
    expect(divider().getAttribute("aria-valuenow")).toBe("50");
    await act(async () => { divider().dispatchEvent(new page.window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowLeft" }) as unknown as Event); });
    expect(docPanels.of("local", P1)!.ratio).toBe(0.45);
    expect(frame("p1").style.width).toContain("45%");

    const canvas = page.container.querySelector<HTMLElement>(".pane-canvas")!;
    Object.defineProperty(canvas, "getBoundingClientRect", { configurable: true, value: () => new page.window.DOMRect(100, 0, 1000, 500) });
    const captured = new Set<number>();
    const handle = divider();
    handle.setPointerCapture = (id: number) => { captured.add(id); };
    handle.hasPointerCapture = (id: number) => captured.has(id);
    handle.releasePointerCapture = (id: number) => { captured.delete(id); };
    const fire = (type: string, clientX: number) => act(async () => { handle.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true, button: 0, pointerId: 7, clientX, clientY: 200 }) as unknown as Event); });
    await fire("pointerdown", 550);
    await fire("pointermove", 400);
    expect(frame("p1").style.width).toContain("30%");
    expect(docPanels.of("local", P1)!.ratio).toBe(0.45);
    await fire("pointerup", 400);
    expect(docPanels.of("local", P1)!.ratio).toBe(0.3);
    await fire("pointermove", 900);
    expect(frame("p1").style.width).toContain("30%");
  });

  it("ends a drag of its divider when the panel goes mid-drag, so the terminals fit again and the next drag starts", async () => {
    await open(P1, "docs/guide.md");
    await draw(lone);
    const canvas = page.container.querySelector<HTMLElement>(".pane-canvas")!;
    Object.defineProperty(canvas, "getBoundingClientRect", { configurable: true, value: () => new page.window.DOMRect(100, 0, 1000, 500) });
    const press = async (type: string): Promise<void> => {
      const handle = page.container.querySelector<HTMLElement>(".doc-panel-divider")!;
      handle.setPointerCapture = () => {};
      await act(async () => { handle.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true, button: 0, pointerId: 7, clientX: 550, clientY: 200 }) as unknown as Event); });
    };
    expect(isLayoutResizing()).toBe(false);
    await press("pointerdown");
    expect(isLayoutResizing()).toBe(true);
    expect(document.documentElement.hasAttribute("data-layout-resizing")).toBe(true);
    await act(async () => { docPanels.close("local", P1); });
    expect(isLayoutResizing()).toBe(false);
    expect(document.documentElement.hasAttribute("data-layout-resizing")).toBe(false);

    await open(P1, "docs/guide.md");
    await press("pointerdown");
    expect(isLayoutResizing()).toBe(true);
    await press("pointerup");
    expect(isLayoutResizing()).toBe(false);
  });

  it("closes with no close or layout request to the PC: its pane takes the cell back", async () => {
    await open(P1, "docs/guide.md");
    await draw(lone);
    asked.length = 0;
    await act(async () => { docPanels.close("local", P1); });
    expect(panel("p1")).toBeNull();
    expect(frame("p1").style.width).toContain("100%");
    expect(frame("p1").classList.contains("is-single")).toBe(true);
    expect(asked).toEqual([]);
  });
});
