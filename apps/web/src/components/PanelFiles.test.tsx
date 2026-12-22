import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement, useSyncExternalStore } from "react";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { docPanels } from "../lib/docPanels.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { panelLists } from "../lib/panelLists.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { stubGlobals } from "../lib/test-helpers.ts";
import { nativeTransport, setTransport } from "../lib/transport.ts";
import { DocPanel } from "./DocPanel.tsx";

const P1 = { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "p1:term", revision: 1, focused: true, agent_status: "idle", label: "p1", agent: "codex", cwd: "/w" } as HerdrPane;
const TREE: Record<string, { directories: string[]; files: string[] }> = {
  "/w": { directories: ["docs", "src"], files: ["LICENSE", "README.md", "logo.png"] },
  "/w/src": { directories: ["lib"], files: ["App.tsx"] },
  "/w/src/lib": { directories: [], files: ["a.ts"] },
  "/w/docs": { directories: [], files: ["한글.md"] },
  "/other": { directories: [], files: ["else.ts"] },
};

describe("the files of a pane in its document panel", () => {
  let page: Page;
  let restoreGlobals: () => void;
  let listed: string[];
  let made: [string, string][];
  let opened: [string, boolean | undefined][];
  let pane: HerdrPane;
  let watching: boolean;
  /** what POST /api/workspace/directories refuses with */
  let refusal: string | null;
  /** the PC of the pane, and every PC a request went to */
  let machine: string;
  let asked: Set<string>;
  /** what the PC finds by name, and what its answers wait for: `POST` a folder being made, `stat` a file asked about */
  let findable: string[];
  let waits: { POST?: Promise<void>; stat?: Promise<void> };
  /** the PC names what it made as Windows does */
  let windows: boolean;

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    restoreGlobals = stubGlobals({ MutationObserver: page.window.MutationObserver, ResizeObserver: page.window.ResizeObserver, CSS: page.window.CSS });
    Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    listed = [];
    made = [];
    opened = [];
    pane = P1;
    watching = false;
    refusal = null;
    machine = "local";
    asked = new Set();
    findable = ["src/lib/deep/Button.tsx", ".github/button.yml"];
    waits = {};
    windows = false;
    setTransport({
      ...nativeTransport,
      fetch: async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost:7317");
        const path = url.searchParams.get("path") ?? "";
        const remote = /^\/api\/machines\/([^/]+)\/(.*)$/.exec(url.pathname);
        asked.add(remote?.[1] ?? "local");
        if (remote) url.pathname = `/api/${remote[2]}`;
        if (url.pathname === "/api/workspace/directories" && init?.method === "POST") {
          const body = JSON.parse(init.body as string) as { path: string; name: string };
          await waits.POST;
          if (refusal !== null) return Response.json({ error: { code: refusal, message: "no" } }, { status: 409 });
          made.push([body.path, body.name]);
          TREE[body.path] = { ...TREE[body.path]!, directories: [...TREE[body.path]!.directories, body.name].sort() };
          TREE[`${body.path}/${body.name}`] = { directories: [], files: [] };
          return Response.json({ path: windows ? `C:\\w\\${body.name}` : `${body.path}/${body.name}` }, { status: 201 });
        }
        if (url.pathname === "/api/workspace/directories") {
          const hidden = url.searchParams.get("hidden") === "1";
          listed.push(`${path}${hidden ? " +hidden" : ""}`);
          const found = TREE[path];
          if (found === undefined) return Response.json({ error: { code: "invalid_cwd", message: "no" } }, { status: 400 });
          return Response.json({ path, parent: null, home: "/home/a", directories: [...(hidden && path === "/w" ? [".git"] : []), ...found.directories], files: found.files.map((name) => ({ name, size: 1 })), truncated: false });
        }
        if (url.pathname === "/api/pane/files") return Response.json({ files: findable.filter((file) => file.toLowerCase().includes((url.searchParams.get("q") ?? "").toLowerCase())) });
        if (url.pathname === "/api/pane/docs") return Response.json({ root: "/w", documents: [{ path: "docs/guide/start.md", size: 1, modified: "2026-12-01T00:00:00Z" }, { path: "README.md", size: 1, modified: "2026-12-01T00:00:00Z" }], truncated: false });
        if (url.pathname === "/api/workspace/diff/files") return Response.json({
          repository: { root: "/w", branch: "topic", head: "a".repeat(40), detached: false, unborn: false }, scope: "workspace", base: null, head: null, comparison: null, truncated: false, total: 2, limits: {},
          files: [{ path: "README.md", old_path: null, status: "modified", additions: 1, deletions: 0, binary: false }, { path: "src/App.tsx", old_path: null, status: "untracked", additions: null, deletions: null, binary: null }],
        });
        if (url.pathname === "/api/fs/stat") await waits.stat;
        if (url.pathname === "/api/fs/stat") return Response.json({ path, name: path.split("/").at(-1), size: 1, modified: "2026-12-01T00:00:00Z", mime: "", kind: path.endsWith(".png") ? "image" : "text" });
        return Response.json({ error: { code: "not_found", message: "no such thing" } }, { status: 404 });
      },
      resourceUrl: async (path) => path,
    });
  });

  afterEach(async () => {
    await act(async () => { docPanels.close(machine, P1); panelLists.show(machine, P1, null); });
    delete TREE["/w/src/new"];
    TREE["/w"]!.directories = ["docs", "src"];
    TREE["/w/src"]!.directories = ["lib"];
    await page.close();
    setTransport(nativeTransport);
    restoreGlobals();
  });

  const flush = async (check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 2_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for condition; drawn: ${drawn().join(" | ")}`);
      await act(async () => { await Promise.resolve(); });
    }
  };
  function Probe() {
    useSyncExternalStore(docPanels.subscribe, docPanels.snapshot);
    useSyncExternalStore(panelLists.subscribe, panelLists.snapshot);
    const panel = docPanels.of(machine, pane), list = panelLists.of(machine, pane);
    return createElement("section", { className: "doc-panel" }, createElement(DocPanel, {
      pane, panel, list, shown: true, editable: false, watching, reachable: true, machineName: "pc", onPopup: () => {},
      onOpenFile: (path: string, text?: boolean) => { opened.push([path, text]); if (!path.endsWith(".png")) docPanels.open(machine, pane, { kind: "file", path }); },
    }));
  }
  const draw = () => page.render(createElement(SettingsProvider, null, createElement(MachineContext.Provider, { value: machine }, createElement(Probe))));
  const show = async (): Promise<void> => {
    await act(async () => { panelLists.show(machine, P1, "files"); });
    await draw();
    await flush(() => drawn().includes("README.md"));
  };
  const tree = () => page.container.querySelector<HTMLElement>('[role="tree"]')!;
  const drawn = (): string[] => [...page.container.querySelectorAll<HTMLElement>(".file-tree-row")].map((row) => row.textContent ?? "");
  const row = (name: string) => [...page.container.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) => item.textContent === name)!;
  const press = (name: string) => act(async () => { row(name).click(); });
  const button = (label: string) => page.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const key = (target: Element, name: string, init: { isComposing?: boolean } = {}) => act(async () => { target.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }) as unknown as KeyboardEvent); });
  const type = (field: HTMLInputElement, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(page.window.HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new page.window.Event("input", { bubbles: true }) as unknown as Event);
  });
  const find = () => page.container.querySelector<HTMLInputElement>('input[aria-label="Find a file"]')!;
  const activeRow = (): string | undefined => page.window.document.getElementById(tree().getAttribute("aria-activedescendant") ?? "")?.textContent ?? undefined;

  it("reads a folder when it is opened, in its place, and not before", async () => {
    await show();
    expect(drawn()).toEqual(["docs", "src", "LICENSE", "README.md", "logo.png"]);
    expect(listed).toEqual(["/w"]);
    await press("src");
    await flush(() => drawn().includes("App.tsx"));
    expect(drawn()).toEqual(["docs", "src", "lib", "App.tsx", "LICENSE", "README.md", "logo.png"]);
    expect(listed).toEqual(["/w", "/w/src"]);
    expect(row("App.tsx").getAttribute("aria-level")).toBe("2");
    await press("src");
    expect(drawn()).toEqual(["docs", "src", "LICENSE", "README.md", "logo.png"]);
  });

  it("gives each file pressed a tab, marks the one in front, and asks what a name without a word for it is", async () => {
    await show();
    await press("README.md");
    await press("LICENSE");
    await flush(() => opened.length === 2);
    expect(opened).toEqual([["/w/README.md", false], ["/w/LICENSE", true]]);
    expect(docPanels.of("local", P1)!.tabs.map((tab) => tab.doc.kind === "file" && tab.doc.path)).toEqual(["/w/README.md", "/w/LICENSE"]);
    await press("logo.png");
    await flush(() => opened.length === 3);
    expect(opened[2]).toEqual(["/w/logo.png", false]);
    // the page of the test has no width, so the list lay over the document and went with the press that opened one
    expect(panelLists.of("local", P1)).toBeNull();
    await act(async () => { panelLists.show("local", P1, "files"); });
    expect(page.container.querySelector('[aria-selected="true"].file-tree-row')?.textContent).toBe("LICENSE");
    expect(row("README.md").classList.contains("is-held")).toBe(true);
  });

  it("marks the files git calls changed and new", async () => {
    await show();
    await press("src");
    await flush(() => drawn().includes("App.tsx") && row("README.md").querySelector(".file-tree-dot") !== null);
    expect(row("README.md").querySelector(".file-tree-dot")!.getAttribute("aria-label")).toBe("Changed since the last commit");
    expect(row("App.tsx").querySelector(".file-tree-dot")!.getAttribute("aria-label")).toBe("New file");
    expect(row("LICENSE").querySelector(".file-tree-dot")).toBeNull();
  });

  it("finds files in folders never opened, under those folders, and leaves hidden ones out until they are shown", async () => {
    await show();
    await type(find(), "button");
    await flush(() => drawn().includes("Button.tsx"));
    expect(drawn()).toEqual(["src/lib/deep", "Button.tsx"]);
    await act(async () => { button("Show hidden").click(); });
    expect(drawn()).toEqual([".github", "button.yml", "src/lib/deep", "Button.tsx"]);
    await key(find(), "Escape");
    await flush(() => drawn().includes(".git"));
    expect(listed.at(-1)).toBe("/w +hidden");
    expect(find().value).toBe("");
  });

  it("opens the first match on Enter, but not on the Enter or Escape that ends Hangul being composed", async () => {
    await show();
    await type(find(), "readme");
    await key(find(), "Enter", { isComposing: true });
    await key(find(), "Escape", { isComposing: true });
    expect(opened).toEqual([]);
    expect(find().value).toBe("readme");
    await key(find(), "Enter");
    await flush(() => opened.length === 1);
    expect(opened).toEqual([["/w/README.md", false]]);
  });

  it("shows only the documents, as a tree, and filters those", async () => {
    await show();
    const only = [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Documents only")!;
    await act(async () => { only.click(); });
    await flush(() => drawn().includes("start.md"));
    expect(only.getAttribute("aria-pressed")).toBe("true");
    expect(drawn()).toEqual(["docs/guide", "start.md", "README.md"]);
    await type(find(), "start");
    expect(drawn()).toEqual(["docs/guide", "start.md"]);
    await type(find(), "nothing like it");
    expect(drawn()).toEqual(["No matching documents"]);
  });

  it("is walked with the keys alone", async () => {
    await show();
    await key(find(), "ArrowDown");
    expect(page.window.document.activeElement === (tree() as unknown)).toBe(true);
    expect(activeRow()).toBe("docs");
    await key(tree(), "ArrowDown");
    await key(tree(), "ArrowRight");
    await flush(() => drawn().includes("App.tsx"));
    await key(tree(), "ArrowRight");
    expect(activeRow()).toBe("lib");
    await key(tree(), "ArrowDown");
    await key(tree(), "Enter");
    await flush(() => opened.length === 1);
    expect(opened).toEqual([["/w/src/App.tsx", false]]);
  });

  it("makes a folder in the folder the keys are on, and says why the PC refused one", async () => {
    await show();
    await press("src");
    await flush(() => drawn().includes("App.tsx"));
    await act(async () => { button("New folder").click(); });
    refusal = "folder_exists";
    await type(field(), "new");
    await key(field(), "Enter");
    await flush(() => page.container.querySelector('[role="alert"]') !== null);
    expect(page.container.querySelector('[role="alert"]')!.textContent).toBe("Something with that name is already here.");
    refusal = null;
    await key(field(), "Enter");
    await flush(() => drawn().includes("new"));
    expect(made).toEqual([["/w/src", "new"]]);
    expect(field()).toBeNull();
    expect(activeRow()).toBe("new");
    expect(page.window.document.activeElement === (tree() as unknown)).toBe(true);
  });

  const field = () => page.container.querySelector<HTMLInputElement>('input[aria-label="New folder name"]')!;

  it("leaves a name being typed alone when a folder asked for before it is made or refused", async () => {
    for (const refused of [null, "folder_exists"]) {
      if (refused === null) await show();
      const { promise, resolve } = Promise.withResolvers<void>();
      waits.POST = promise;
      refusal = refused;
      const already = made.length;
      await act(async () => { button("New folder").click(); });
      await type(field(), "new");
      await key(field(), "Enter");
      await key(field(), "Escape");
      expect(field()).toBeNull();
      await act(async () => { button("New folder").click(); });
      await type(field(), "second");
      await act(async () => { resolve(); await promise; });
      await act(async () => { for (let turn = 0; turn < 8; turn++) await Promise.resolve(); });
      expect(made.length).toBe(refused === null ? already + 1 : already);
      expect(field().value).toBe("second");
      expect(page.container.querySelector('[role="alert"]')).toBeNull();
      expect(page.window.document.activeElement === (field() as unknown)).toBe(true);
      await key(field(), "Escape");
    }
  });

  it("puts the keys on the folder made on a PC that writes its paths with backslashes", async () => {
    windows = true;
    await show();
    await press("src");
    await flush(() => drawn().includes("App.tsx"));
    await act(async () => { button("New folder").click(); });
    await type(field(), "new");
    await key(field(), "Enter");
    await flush(() => drawn().includes("new"));
    expect(activeRow()).toBe("new");
  });

  it("searches again on Refresh, for files made or gone in folders never opened", async () => {
    await show();
    await type(find(), "button");
    await flush(() => drawn().includes("Button.tsx"));
    findable = ["src/lib/deep/ButtonRow.tsx"];
    await act(async () => { button("Refresh files").click(); });
    await flush(() => drawn().includes("ButtonRow.tsx"));
    expect(drawn()).toEqual(["src/lib/deep", "ButtonRow.tsx"]);
  });

  it("reads the open folders inside one again when it opens, with what is hidden now", async () => {
    await show();
    await press("src");
    await flush(() => drawn().includes("lib"));
    await press("lib");
    await flush(() => drawn().includes("a.ts"));
    await press("src");
    await act(async () => { button("Show hidden").click(); });
    listed = [];
    await press("src");
    await flush(() => listed.length === 2);
    expect(listed).toEqual(["/w/src +hidden", "/w/src/lib +hidden"]);
  });

  it("opens nothing for a file the PC was still asked about when the panel closed or another file was pressed", async () => {
    await show();
    const { promise, resolve } = Promise.withResolvers<void>();
    waits.stat = promise;
    await press("LICENSE");
    await press("README.md");
    await act(async () => { panelLists.show("local", P1, "files"); });
    await press("LICENSE");
    await act(async () => { button("Close documents").click(); });
    await act(async () => { resolve(); await promise; });
    await act(async () => { for (let turn = 0; turn < 8; turn++) await Promise.resolve(); });
    expect(opened).toEqual([["/w/README.md", false]]);
    expect(docPanels.of("local", P1)).toBeNull();
  });

  it("sends the keyboard to the file's tab after a press with the keys, also where the list stays beside it", async () => {
    Object.defineProperty(page.window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 700 });
    await show();
    await type(find(), "readme");
    await key(find(), "Enter");
    await flush(() => opened.length === 1);
    expect(panelLists.of("local", P1)).toBe("files");
    expect(page.window.document.activeElement?.textContent).toBe("README.md");
    expect(page.window.document.activeElement?.getAttribute("role")).toBe("tab");
    await type(find(), "");
    await press("LICENSE");
    await flush(() => opened.length === 2);
    expect(page.window.document.activeElement?.textContent).not.toBe("LICENSE");
  });

  it("offers no new folder to a device that only watches", async () => {
    watching = true;
    await show();
    expect(button("New folder")).toBeNull();
  });

  it("stays at its folder while the pane goes deeper, and follows it elsewhere", async () => {
    await show();
    pane = { ...P1, foreground_cwd: "/w/src" };
    await draw();
    expect(drawn()).toContain("README.md");
    pane = { ...P1, foreground_cwd: "/other" };
    await draw();
    await flush(() => drawn().includes("else.ts"));
    expect(drawn()).toEqual(["else.ts"]);
  });

  it("reads its open folders again when the agent stops working and when the window comes back", async () => {
    await show();
    await press("src");
    await flush(() => drawn().includes("App.tsx"));
    listed = [];
    pane = { ...P1, agent_status: "working" };
    await draw();
    await flush(() => listed.length === 2);
    expect(listed).toEqual(["/w", "/w/src"]);
    await act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });
    await flush(() => listed.length === 4);
    expect(drawn()).toContain("App.tsx");
  });

  it("asks the pane's own PC for everything it lists, finds, makes and opens", async () => {
    machine = "pc-2";
    await show();
    await press("src");
    await flush(() => drawn().includes("App.tsx"));
    await type(find(), "button");
    await flush(() => drawn().includes("Button.tsx"));
    await type(find(), "");
    const only = [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Documents only")!;
    await act(async () => { only.click(); });
    await flush(() => drawn().includes("start.md"));
    await act(async () => { only.click(); });
    await flush(() => drawn().includes("LICENSE"));
    await press("LICENSE");
    await flush(() => opened.length === 1);
    expect(opened).toEqual([["/w/LICENSE", true]]);
    expect(docPanels.of("pc-2", P1)!.tabs).toHaveLength(1);
    expect(docPanels.of("local", P1)).toBeNull();
    expect([...asked]).toEqual(["pc-2"]);
  });

  it("closes on Escape, and on the panel's own close, with every document", async () => {
    await show();
    await key(tree(), "Escape");
    expect(panelLists.of("local", P1)).toBeNull();
    await act(async () => { panelLists.show("local", P1, "files"); });
    expect(page.container.querySelector(".doc-panel-title")!.textContent).toBe("Files");
    await act(async () => { button("Close files").click(); });
    expect(panelLists.of("local", P1)).toBeNull();
  });
});
