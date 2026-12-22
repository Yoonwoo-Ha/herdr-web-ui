import { afterEach, beforeEach, describe, expect, it, spyOn, type Mock } from "bun:test";
import { act, type ReactNode } from "react";

import { AGENT_CATALOG, catalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import { MAX_FIRST_MESSAGE_CHARS } from "../../../../packages/protocol/launch-rules.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import type { AppActions } from "../lib/actions.ts";
import { AppLayoutContext, appLayoutOf, ReorderContext } from "../lib/machineContext.tsx";
import { collieMessage } from "../lib/collie.ts";
import { t } from "../lib/i18n.ts";
import { clearOptimisticRoster } from "../lib/optimisticRoster.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { loadSettings, PINNED_TABS_STORAGE_KEY, SettingsProvider } from "../lib/settings.ts";
import { currentSidebarPins, setSidebarPins } from "../lib/sidebarPins.ts";
import { tabPinKey } from "../lib/tabPins.ts";
import { until } from "../lib/test-helpers.ts";
import { ReorderCoordinator } from "../lib/workspaceOrder.ts";
import { AgentSidebar } from "./AgentSidebar.tsx";
import { clearNewSessionDrafts, NewSessionDialog } from "./NewSessionDialog.tsx";
import { ExperimentalPage } from "./SettingsExperimentalPage.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { TabStrip } from "./TabStrip.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const workspace = (id: string, first: string): WorkspaceInfo =>
  ({ workspace_id: id, label: id, active_tab_id: `${first}:t`, number: 1, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle", worktree: null });
/** Two projects: `app` holds a, b and c, one a tab, and `docs` holds d. */
const pc = (collies?: string[]): SessionSnapshot => {
  const panes = ["a", "b", "c", "d"].map((id) => ({
    pane_id: id, tab_id: `${id}:t`, workspace_id: id === "d" ? "docs" : "app", terminal_id: `${id}:term`, revision: 1, focused: false,
    agent: "claude", agent_status: "idle" as const, title: `Agent ${id}`,
  }));
  return {
    protocol: 22, version: "test", layouts: [], agents: [], panes, workspaces: [workspace("app", "a"), workspace("docs", "d")],
    tabs: panes.map((pane, at) => ({ tab_id: pane.tab_id, workspace_id: pane.workspace_id, label: `tab ${pane.pane_id}`, number: at + 1, pane_count: 1, focused: false, agent_status: "idle" })),
    ...(collies ? { collies } : {}),
  };
};

describe("the Collie on this device", () => {
  let page: Page;
  let fetch: Mock<typeof globalThis.fetch>;
  let sent: Record<string, unknown>[];
  let refused: boolean;
  let asked: string[];
  let pins: string[];

  beforeEach(() => {
    clearOptimisticRoster();
    clearNewSessionDrafts();
    page = openPage("http://ovis.test/");
    page.setGlobals(Object.fromEntries(["Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "CSS", "ResizeObserver", "localStorage"].map((name) => [name, page.window[name as "Event"]])));
    Object.defineProperties(page.window, {
      matchMedia: { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
      innerWidth: { configurable: true, value: 1280 },
      innerHeight: { configurable: true, value: 800 },
      requestAnimationFrame: { configurable: true, value: () => 1 },
      cancelAnimationFrame: { configurable: true, value: () => {} },
    });
    sent = [];
    refused = false;
    asked = [];
    pins = currentSidebarPins();
    setSidebarPins([]);
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/agent-catalog")) return Response.json({ platform: "linux", agents: AGENT_CATALOG.filter(({ id }) => id === "opencode" || id === "codex")
        .map((entry) => catalogRow(entry, "linux", { installed: false, binary: null, on_path: null, version: null, version_error: null, meets_min_version: null })) });
      if (url.includes("/agents/models")) return Response.json({ models: [], efforts: [] });
      if (url.includes("/agents/catalog")) return Response.json({ agents: [] });
      if (url.includes("/agent/commands")) return Response.json({ commands: [] });
      if (url.includes("/agents")) return Response.json({ agents: [{ kind: "opencode", label: "OpenCode" }, { kind: "codex", label: "Codex" }, { kind: "claude", label: "Claude Code" }] });
      if (url.includes("/tab/create")) {
        sent.push(JSON.parse(typeof init?.body === "string" ? init.body : "null") as Record<string, unknown>);
        return refused
          ? Response.json({ error: { code: "collie_exists", message: "This project already has a Collie." } }, { status: 409 })
          : Response.json({ pane_id: "new", workspace_id: "app", tab_id: "new:t", agent_started: true, first_message: { id: "m1" } });
      }
      // what else a row asks for (its repository's branches) is answered with nothing
      return Response.json({ entries: [] });
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    await page.render(null);
    fetch.mockRestore();
    clearOptimisticRoster();
    clearNewSessionDrafts();
    await page.close();
    setSidebarPins(pins);
  });

  const turnOn = (): void => { page.window.localStorage.setItem("ovis:collie", "true"); };
  const show = (node: ReactNode) => page.render(<SettingsProvider><AppLayoutContext.Provider value={TUI}><ReorderContext.Provider value={new ReorderCoordinator()}>{node}</ReorderContext.Provider></AppLayoutContext.Provider></SettingsProvider>);
  const actions = new Proxy({}, { get: (_, name) => (...given: unknown[]) => { asked.push(`${String(name)} ${JSON.stringify(given)}`); } }) as AppActions;
  const buttons = () => [...page.window.document.querySelectorAll(".row-menu button[data-item]")] as unknown as HTMLButtonElement[];
  const menu = async (label: string) => {
    await act(async () => { page.one(`[aria-label="More for ${label}"]`).click(); });
    return buttons().map((item) => item.getAttribute("data-item"));
  };
  const choose = (id: string) => act(async () => { buttons().find((item) => item.getAttribute("data-item") === id)!.click(); });

  describe("its switch", () => {
    it("is off until chosen, is kept on this device, and asks the PC for nothing", async () => {
      await show(<ExperimentalPage />);
      const toggle = () => page.one('[role="switch"][aria-label="Collie"]');
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      await act(async () => { toggle().click(); });
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      expect(page.window.localStorage.getItem("ovis:collie")).toBe("true");
      expect(loadSettings().collie).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
      await act(async () => { toggle().click(); });
      expect(loadSettings().collie).toBe(false);
    });
  });

  describe("the project's row", () => {
    const sidebar = (snapshot: SessionSnapshot, props: { watching?: boolean; selectedPaneId?: string } = {}) => show(<Sidebar snapshot={snapshot} online selectedPaneId={null} actions={actions} {...props} />);

    it("is main's with the switch off, though the PC names a Collie", async () => {
      await sidebar(pc());
      const before = page.container.innerHTML;
      const items = await menu("app");
      await page.render(null);
      await sidebar(pc(["b"]));
      expect(page.container.innerHTML.replaceAll(/:r\w+:|_r_\w+_/g, "")).toBe(before.replaceAll(/:r\w+:|_r_\w+_/g, ""));
      expect(await menu("app")).toEqual(items);
      expect(items).not.toContain("collie");
    });

    it("calls one for a project that has none, after New tab with agent", async () => {
      turnOn();
      await sidebar(pc([]));
      const items = await menu("docs");
      expect(items.indexOf("collie")).toBe(items.indexOf("new-tab") + 1);
      expect(buttons().find((item) => item.getAttribute("data-item") === "collie")!.textContent).toBe("Call the Collie…");
      await choose("collie");
      expect(asked).toEqual([`openNewTab [{"machineId":"local","workspaceId":"docs","collie":true}]`]);
    });

    it("shows the one a project has, from the menu and by a press on the row", async () => {
      turnOn();
      await sidebar(pc(["b"]));
      await menu("app");
      expect(buttons().find((item) => item.getAttribute("data-item") === "collie")!.textContent).toBe("Call the Collie");
      await choose("collie");
      await act(async () => { page.one('[data-pane="a"]').click(); });
      await act(async () => { page.one('[data-pane="d"]').click(); });
      expect(asked).toEqual([`selectPane ["b"]`, `selectPane ["b"]`, `selectPane ["d"]`]);
    });

    it("shows one that stands in a worktree by a press on its project, and the project's own tab by the next press or with the switch off", async () => {
      const tree = (linked: boolean) => ({ is_linked_worktree: linked, repo_key: "r", repo_name: "r", checkout_path: linked ? "/r-side" : "/r" }) as NonNullable<WorkspaceInfo["worktree"]>;
      const held = pc(["d"]);
      const snapshot = { ...held, workspaces: held.workspaces.map((each) => ({ ...each, worktree: tree(each.workspace_id === "docs") })) };
      const press = (row: string) => act(async () => { page.one(`[data-pane="${row}"]`).click(); });
      await sidebar(snapshot);
      await press("a");
      await page.render(null);
      expect(asked.splice(0)).toEqual([`selectPane ["a"]`]);
      turnOn();
      await sidebar(snapshot);
      await press("a");
      await press("d");
      await sidebar(snapshot, { selectedPaneId: "d" });
      await press("a");
      // its place in a worktree ends: the project's row is main's again
      await sidebar({ ...snapshot, collies: [] });
      await press("a");
      expect(asked).toEqual([`selectPane ["d"]`, `selectPane ["d"]`, `selectPane ["a"]`, `selectPane ["a"]`]);
    });

    it("leaves two worktrees of a project that is not open to their own tabs", async () => {
      turnOn();
      const held = pc(["d"]);
      const snapshot = { ...held, workspaces: held.workspaces.map((each) => ({ ...each, worktree: { is_linked_worktree: true, repo_key: "r", repo_name: "r", checkout_path: `/${each.workspace_id}` } as NonNullable<WorkspaceInfo["worktree"]> })) };
      await sidebar(snapshot);
      await act(async () => { page.one('[data-pane="a"]').click(); });
      expect(asked).toEqual([`selectPane ["a"]`]);
    });

    it("does not offer it to a watching device, nor on a PC whose Ovis names no Collies", async () => {
      turnOn();
      await sidebar(pc([]), { watching: true });
      expect(await menu("app")).not.toContain("collie");
      await page.render(null);
      await sidebar(pc());
      expect(await menu("app")).not.toContain("collie");
    });
  });

  describe("the agent rows", () => {
    const machines = (collies?: string[]) => [{ id: "local", label: "PC", kind: "local", state: "connected", snapshot: pc(collies) }] as unknown as Machine[];
    const rows = (collies?: string[]) => show(<AgentSidebar machines={machines(collies)} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />);
    const faces = () => [...page.container.querySelectorAll(".collie-face")].map((face) => face.closest("[data-pane]")?.getAttribute("data-pane"));

    it("puts the face on the Collie's row alone, named for a screen reader, and takes it off when the role ends", async () => {
      turnOn();
      await rows(["b"]);
      expect(faces()).toEqual(["b"]);
      expect(page.one(".collie-face").getAttribute("role")).toBe("img");
      expect(page.one(".collie-face title").textContent).toBe("Collie");
      await rows([]);
      expect(faces()).toEqual([]);
    });

    it("draws main's rows with the switch off", async () => {
      await rows();
      const before = page.container.innerHTML;
      await rows(["b"]);
      expect(page.container.innerHTML).toBe(before);
    });
  });

  describe("its tab", () => {
    const strip = (snapshot: SessionSnapshot) => show(<TabStrip snapshot={snapshot} workspace={snapshot.workspaces[0]!} selectedPane={snapshot.panes[0]!} onSelectPane={() => {}} onNewTab={() => {}} onNewTerminal={async () => {}} />);
    const drawn = () => [...page.container.querySelectorAll("[data-tab-id]")].map((tab) => tab.getAttribute("data-tab-id"));

    it("stands before the others and before the pinned ones, only with the switch on", async () => {
      page.window.localStorage.setItem(PINNED_TABS_STORAGE_KEY, JSON.stringify([tabPinKey("local", { tab_id: "b:t", terminal_id: "b:term" })]));
      await strip(pc(["c"]));
      expect(drawn()).toEqual(["b:t", "a:t", "c:t"]);
      await page.render(null);
      turnOn();
      await strip(pc(["c"]));
      expect(drawn()).toEqual(["c:t", "b:t", "a:t"]);
      await strip(pc([]));
      expect(drawn()).toEqual(["b:t", "a:t", "c:t"]);
    });
  });

  describe("the dialog", () => {
    const dialog = (collie: boolean, agent: string | null = null, created: (...given: unknown[]) => void = () => {}) => show(<NewSessionDialog open defaultCwd="/work"
      tab={{ workspaceId: "app", workspaceLabel: "app", cwd: "/work", number: 4, ...(collie ? { collie: true } : {}) }}
      {...(agent ? { prefill: { cwd: null, name: null, agent } } : {})} onClose={() => {}} onCreated={created} />);
    const press = () => act(async () => { (page.window.document.querySelector(".new-session-submit") as unknown as HTMLButtonElement).click(); });
    const agent = () => page.window.document.querySelector(".agent-picker-trigger") as unknown as HTMLButtonElement;
    const title = () => page.window.document.querySelector("#new-session-title")?.textContent;
    const field = () => page.window.document.querySelector("#new-session-prompt") as unknown as HTMLTextAreaElement;

    it("starts the agent as the project's Collie, with what a Collie does before the person's words", async () => {
      turnOn();
      const created: unknown[][] = [];
      await dialog(true, "claude", (...given) => { created.push(given); });
      await until(() => agent().textContent?.includes("Claude Code") === true, "the PC's agents");
      expect(title()).toBe("Call the Collie · app");
      await page.type(field(), "Fix the login");
      await press();
      await until(() => created.length > 0, "the new tab");
      expect(sent).toHaveLength(1);
      const [body] = sent;
      expect(body).toMatchObject({ workspace_id: "app", cwd: "/work", label: "Collie", collie: true });
      const told = JSON.stringify(body);
      expect(told).toContain("You are the Collie of this project.");
      expect(told).toMatch(/Ask me before you delete anything that loses work, deploy or spend money\. When you ask me, use an Ovis question card, [^"]*\\n\\nFix the login/);
      expect(created).toEqual([["new", true, true]]);
    });

    it("says of an agent without question cards that it asks in its replies, and tells it of none", async () => {
      turnOn();
      const hint = () => page.window.document.querySelector("#new-session-prompt-hint")?.textContent;
      await dialog(true, "claude");
      await until(() => agent().textContent?.includes("Claude Code") === true, "the PC's agents");
      expect(hint()).toBe("Say what you want done. The agent is told first what a Collie does.");
      await page.render(null);
      await dialog(true, "codex");
      await until(() => agent().textContent?.includes("Codex") === true, "the PC's agents");
      expect(hint()).toBe("Say what you want done. The agent is told first what a Collie does. Question cards do not work with Codex yet: it asks you in its replies.");
      await press();
      await until(() => sent.length > 0, "the new tab");
      expect(JSON.stringify(sent[0])).toContain("You are the Collie of this project.");
      expect(JSON.stringify(sent[0])).not.toContain("card");
    });

    it("offers the agents that can hand work on, and no shell", async () => {
      turnOn();
      await dialog(true, "opencode");
      await until(() => agent().textContent?.includes("Claude Code") === true, "Claude Code in OpenCode's place");
      await act(async () => { agent().click(); });
      const offered = [...page.window.document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
      expect(offered.join()).toContain("Codex");
      expect(offered.join()).not.toMatch(/OpenCode|Shell/);
    });

    it("offers to install the agents that can hand work on, and any agent for an ordinary new tab", async () => {
      turnOn();
      const offered = async (collie: boolean) => {
        await dialog(collie, "claude");
        await until(() => agent().textContent?.includes("Claude Code") === true, "the PC's agents");
        await act(async () => { agent().click(); });
        const list = [...page.window.document.querySelectorAll(".agent-picker-list button, [role=option]")] as unknown as HTMLElement[];
        await act(async () => { list.find((row) => row.textContent?.includes("Add another agent"))!.click(); });
        await until(() => page.window.document.querySelector(".setup-tile") !== null, "the agents to install");
        const names = [...page.window.document.querySelectorAll(".setup-tile")].map((tile) => tile.textContent).join();
        await page.render(null);
        return [/Codex/.test(names), /OpenCode/.test(names)];
      };
      expect(await offered(true)).toEqual([true, false]);
      expect(await offered(false)).toEqual([true, true]);
    });

    it("takes no more words than the PC does with what a Collie does before them", async () => {
      turnOn();
      const room = async (collie: boolean) => {
        await dialog(collie, "claude");
        await until(() => agent().textContent?.includes("Claude Code") === true, "the PC's agents");
        const { maxLength } = field();
        await page.render(null);
        return maxLength;
      };
      const words = "x".repeat(await room(true));
      expect(collieMessage(words, "claude", t)).toHaveLength(MAX_FIRST_MESSAGE_CHARS);
      expect(await room(false)).toBe(MAX_FIRST_MESSAGE_CHARS);
    });

    it("says it in words when another device called one first, and keeps what was typed", async () => {
      turnOn();
      refused = true;
      const created: unknown[][] = [];
      await dialog(true, "claude", (...given) => { created.push(given); });
      await until(() => agent().textContent?.includes("Claude Code") === true, "the PC's agents");
      await page.type(field(), "Fix the login");
      await press();
      await until(() => page.window.document.querySelector(".new-session-error") !== null, "the refusal");
      expect(page.window.document.querySelector(".new-session-error")?.textContent).toContain("This project already has a Collie. Press the project to see it.");
      expect(field().value).toBe("Fix the login");
      expect(created).toEqual([]);
    });

    it("sends no word of it for an ordinary new tab", async () => {
      turnOn();
      await dialog(false, "claude");
      await until(() => agent().textContent?.includes("Claude Code") === true, "the PC's agents");
      expect(title()).toBe("New tab · app");
      await page.type(field(), "Fix the login");
      await press();
      await until(() => sent.length > 0, "the request");
      expect(sent[0]).not.toHaveProperty("collie");
      expect(JSON.stringify(sent[0])).not.toContain("Collie");
    });
  });
});
