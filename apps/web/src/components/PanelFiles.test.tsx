import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement, useSyncExternalStore } from "react";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { docPanels } from "../lib/docPanels.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { panelLists } from "../lib/panelLists.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { stubGlobals } from "../lib/test-helpers.ts";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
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
  /** what the PC finds by name, and what the answer to a folder being made waits for */
  let findable: string[];
  let waits: { POST?: Promise<void> };
  /** the PC names what it made as Windows does */
  let windows: boolean;
  /** the pane's tab is the one in front */
  let shown: boolean;
  /** changes pressed, times the PC listed them, and Settings → GitHub → Show pull requests */
  let diffs: string[];
  let listings: number;
  let pullRequests: boolean;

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
    shown = true;
    diffs = [];
    listings = 0;
    pullRequests = false;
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
        if (url.pathname === "/api/workspace/diff/files") listings += 1;
        if (url.pathname === "/api/workspace/diff/files") return Response.json({
          repository: { root: "/w", branch: "topic", head: "a".repeat(40), detached: false, unborn: false }, scope: "workspace", base: null, head: null, comparison: null, truncated: false, total: 2, limits: {},
          files: [{ path: "README.md", old_path: null, status: "modified", additions: 1, deletions: 0, binary: false }, { path: "src/App.tsx", old_path: null, status: "untracked", additions: null, deletions: null, binary: null }],
        });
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
      pane, panel, list, shown, editable: false, watching, reachable: true, machineName: "pc", onPopup: () => {}, pullRequests,
      onOpenDiff: (comparison, file) => { diffs.push(file.path); docPanels.open(machine, pane, { kind: "diff", directory: "/w", ...comparison, path: file.path, oldPath: file.old_path }); },
      onOpenFile: (path: string, listed?: boolean) => { opened.push([path, listed]); docPanels.open(machine, pane, { kind: "file", path }); },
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
  const options = (): HTMLElement[] => [...page.window.document.querySelectorAll('[role^="menuitem"]')] as unknown as HTMLElement[];
  /** the list's menu, and what is pressed in it */
  const choose = async (label: string): Promise<void> => {
    await act(async () => { button("List options").click(); });
    await flush(() => options().length > 0);
    await act(async () => { options().find((item) => item.textContent === label)!.click(); });
    await flush(() => options().length === 0);
  };
  const key = (target: Element, name: string, init: { isComposing?: boolean } = {}) => act(async () => { target.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }) as unknown as KeyboardEvent); });
  const type = (field: HTMLInputElement, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(page.window.HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new page.window.Event("input", { bubbles: true }) as unknown as Event);
  });
  const find = () => page.container.querySelector<HTMLInputElement>('input[aria-label="Find a file"]')!;
  const chip = () => [...page.container.querySelectorAll<HTMLButtonElement>(".panel-files button")].find((item) => item.textContent === "Documents only");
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

  it("gives each file pressed a tab, marks the one in front, and says the PC listed it as a file", async () => {
    await show();
    await press("README.md");
    await press("LICENSE");
    await flush(() => opened.length === 2);
    expect(opened).toEqual([["/w/README.md", true], ["/w/LICENSE", true]]);
    expect(docPanels.of("local", P1)!.tabs.map((tab) => tab.doc.kind === "file" && tab.doc.path)).toEqual(["/w/README.md", "/w/LICENSE"]);
    // the list has done its work with the press that opened a file
    expect(panelLists.of("local", P1)).toBeNull();
    await act(async () => { panelLists.show("local", P1, "files"); });
    expect(page.container.querySelector('[aria-selected="true"].file-tree-row')?.textContent).toBe("LICENSE");
    expect(row("README.md").classList.contains("is-held")).toBe(true);
    await press("logo.png");
    await flush(() => opened.length === 3);
    expect(opened[2]).toEqual(["/w/logo.png", true]);
    expect(docPanels.of("local", P1)!.tabs).toHaveLength(3);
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
    await choose("Show hidden");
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
    expect(opened).toEqual([["/w/README.md", true]]);
  });

  it("shows only the documents, as a tree, and filters those", async () => {
    await show();
    await choose("Documents only");
    await flush(() => drawn().includes("start.md"));
    expect(drawn()).toEqual(["docs/guide", "start.md", "README.md"]);
    await type(find(), "start");
    expect(drawn()).toEqual(["docs/guide", "start.md"]);
    await type(find(), "nothing like it");
    expect(drawn()).toEqual(["No matching documents"]);
    // what narrows the list says so in it, and goes with a press
    await type(find(), "");
    await act(async () => { chip()!.click(); });
    await flush(() => drawn().includes("LICENSE"));
    expect(chip()).toBeUndefined();
    expect(page.window.document.activeElement as unknown).toBe(find());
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
    expect(opened).toEqual([["/w/src/App.tsx", true]]);
  });

  it("makes a folder in the folder the keys are on, and says why the PC refused one", async () => {
    await show();
    await press("src");
    await flush(() => drawn().includes("App.tsx"));
    await choose("New folder");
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
      await choose("New folder");
      await type(field(), "new");
      await key(field(), "Enter");
      await key(field(), "Escape");
      expect(field()).toBeNull();
      await choose("New folder");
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
    await choose("New folder");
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
    await choose("Refresh files");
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
    await choose("Show hidden");
    listed = [];
    await press("src");
    await flush(() => listed.length === 2);
    expect(listed).toEqual(["/w/src +hidden", "/w/src/lib +hidden"]);
  });

  it("sends the keyboard to the file's tab after a press with the keys", async () => {
    await show();
    await type(find(), "readme");
    await key(find(), "Enter");
    await flush(() => opened.length === 1);
    expect(panelLists.of("local", P1)).toBeNull();
    await act(async () => { await new Promise((done) => page.window.requestAnimationFrame(() => done(undefined))); });
    expect(page.window.document.activeElement?.textContent).toBe("README.md");
    expect(page.window.document.activeElement?.getAttribute("role")).toBe("tab");
  });

  it("gives the keyboard back to the pane after a press on the document's text, once the press ended", async () => {
    await show();
    await press("README.md");
    const canvas = page.container.querySelector<HTMLElement>(".doc-panel")!.parentElement!;
    canvas.classList.add("pane-canvas");
    const frame = canvas.appendChild(page.window.document.createElement("div") as unknown as HTMLElement);
    frame.innerHTML = '<textarea class="xterm-helper-textarea"></textarea>';
    frame.className = "pane-frame";
    frame.dataset["layoutPane"] = P1.pane_id;
    await act(async () => { panelLists.show("local", P1, "files"); });
    const now = () => page.window.document.activeElement as unknown;
    expect(now()).toBe(find());
    const pointer = (type: string) => act(async () => { page.container.querySelector(".doc-panel-content")!.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true }) as unknown as Event); });
    const frameDrawn = () => act(async () => { await new Promise((done) => page.window.requestAnimationFrame(() => done(undefined))); });
    await pointer("pointerdown");
    (page.window.document.activeElement as unknown as HTMLElement).blur();
    await frameDrawn();
    expect(now()).toBe(page.window.document.body);
    await pointer("pointerup");
    await frameDrawn();
    expect(now()).toBe(frame.querySelector("textarea"));
    frame.remove();
  });

  it("leaves the second press of a double-click on a file out of the document that opened under it", async () => {
    await show();
    await press("README.md");
    await flush(() => opened.length === 1);
    const under = page.container.querySelector<HTMLElement>(".doc-panel-content")!;
    let pressed = 0;
    under.addEventListener("click", () => { pressed += 1; });
    /** whether the browser goes on with it: a mousedown it goes on with selects the word of a double-click */
    const mouse = (type: string, detail: number): boolean => under.dispatchEvent(new page.window.MouseEvent(type, { bubbles: true, cancelable: true, detail }) as unknown as Event);
    expect(mouse("mousedown", 2)).toBe(false);
    mouse("click", 2);
    expect(pressed).toBe(0);
    // a press of its own, and a double-click made in the document, are the document's
    expect(mouse("mousedown", 1)).toBe(true);
    mouse("click", 1);
    expect(pressed).toBe(1);
    expect(mouse("mousedown", 2)).toBe(true);
    mouse("click", 2);
    expect(pressed).toBe(2);
  });

  it("goes with a press on the file already in front, with a press elsewhere and with Escape, and stays for its own menu", async () => {
    const openNow = () => panelLists.of("local", P1) !== null;
    const pointer = (target: EventTarget) => act(async () => { target.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, cancelable: true }) as unknown as Event); });
    const again = () => act(async () => { panelLists.show("local", P1, "files"); });
    await show();
    // alone it is a panel of its own, which a press elsewhere leaves open
    await pointer(page.window.document.body as unknown as EventTarget);
    expect(openNow()).toBe(true);
    await press("README.md");
    await again();
    await press("README.md");
    expect(openNow()).toBe(false);
    await again();
    await pointer(row("LICENSE"));
    expect(openNow()).toBe(true);
    await act(async () => { button("List options").click(); });
    await flush(() => options().length > 0);
    await pointer(options()[0]!);
    expect(openNow()).toBe(true);
    await act(async () => { options()[0]!.click(); });
    await pointer(page.container.querySelector(".doc-panel-content")!);
    expect(openNow()).toBe(false);
    // the header's button shuts the list of the selected pane itself, and this one is another pane's
    const files = page.window.document.createElement("button");
    page.window.document.body.append(files);
    files.className = "header-files-button";
    for (const [listOf, stays] of [[P1.pane_id, true], ["another", false], ["", false]] as const) {
      await again();
      files.dataset["listOf"] = listOf;
      await pointer(files as unknown as EventTarget);
      expect(openNow()).toBe(stays);
    }
    files.remove();
    await again();
    await key(find(), "Escape");
    expect(openNow()).toBe(false);
  });

  it("shows the pane's changes behind the switch, opens one pressed, and reads them again as they come back", async () => {
    await show();
    const lists = () => [...page.container.querySelectorAll<HTMLButtonElement>(".doc-panel-lists button")];
    expect(lists().map((item) => item.textContent)).toEqual(["Files", "Changes"]);
    await act(async () => { lists()[1]!.click(); });
    const changed = () => [...page.container.querySelectorAll<HTMLButtonElement>("button.repo-change")];
    await flush(() => changed().length === 2);
    const reads = listings;
    expect(page.container.querySelector('button[aria-label="List options"]')).toBeNull();
    await act(async () => { changed()[0]!.click(); });
    expect(diffs).toEqual(["README.md"]);
    expect(panelLists.of("local", P1)).toBeNull();
    expect(listings).toBe(reads);
    await act(async () => { panelLists.show("local", P1, "changes"); });
    await flush(() => listings === reads + 1);
    pullRequests = true;
    await draw();
    expect(lists().map((item) => item.textContent)).toEqual(["Files", "Changes", "Pull request"]);
  });

  it("offers no new folder to a device that only watches", async () => {
    watching = true;
    await show();
    await act(async () => { button("List options").click(); });
    await flush(() => options().length > 0);
    expect(options().map((item) => item.textContent)).toEqual(["Documents only", "Show hidden", "Refresh files"]);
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
    await choose("Documents only");
    await flush(() => drawn().includes("start.md"));
    await act(async () => { chip()!.click(); });
    await flush(() => drawn().includes("LICENSE"));
    await press("LICENSE");
    await flush(() => opened.length === 1);
    expect(opened).toEqual([["/w/LICENSE", true]]);
    expect(docPanels.of("pc-2", P1)!.tabs).toHaveLength(1);
    expect(docPanels.of("local", P1)).toBeNull();
    expect([...asked]).toEqual(["pc-2"]);
  });

  it("takes the keyboard when it is opened, and not when its tab only comes back into view", async () => {
    await show();
    expect(page.window.document.activeElement as unknown).toBe(find());
    find().blur();
    shown = false;
    await draw();
    shown = true;
    await draw();
    expect(page.window.document.activeElement as unknown).not.toBe(find());
    await act(async () => { panelLists.show("local", P1, null); });
    await act(async () => { panelLists.show("local", P1, "files"); });
    expect(page.window.document.activeElement as unknown).toBe(find());
  });

  it("alone in its panel, closes on Escape and on its own close", async () => {
    await show();
    await key(tree(), "Escape");
    expect(panelLists.of("local", P1)).toBeNull();
    await act(async () => { panelLists.show("local", P1, "files"); });
    expect(page.container.querySelector<HTMLElement>(".doc-panel-head")!.hidden).toBe(true);
    await act(async () => { button("Close files").click(); });
    expect(panelLists.of("local", P1)).toBeNull();
  });
});
