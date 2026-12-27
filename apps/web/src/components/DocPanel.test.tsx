import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement, useContext, useSyncExternalStore } from "react";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { writeDiffTargetDraft } from "../lib/diffNoteDrafts.ts";
import { docPanels, type DiffDocument, type WebDocument } from "../lib/docPanels.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { stubGlobals } from "../lib/test-helpers.ts";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import { DocPanel } from "./DocPanel.tsx";
import { WebPanelTabContext } from "./WebPanel.tsx";

const COMPARISON = { repository_root: "/r", head_oid: "a".repeat(40), base_oid: "b".repeat(40), merge_base_oid: "c".repeat(40) };
const P1 = { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "p1:term", revision: 1, focused: true, agent_status: "idle", label: "p1", agent: "codex" } as HerdrPane;
const PAGE = "http://localhost:5173/app";

/** What the app would put in a page's tab: it shows what the panel hands it. */
function PageProbe({ url, close }: { url: string; close: () => void }) {
  const place = useContext(WebPanelTabContext);
  return createElement("button", { type: "button", className: "page-probe", "data-reloads": place?.reloads, onClick: close }, `page ${url}`);
}

describe("a pane's document panel", () => {
  let page: Page;
  let restoreGlobals: () => void;
  let stats: string[];
  let gone: Set<string>;
  let refused: Set<string>;
  /** how many of the next requests for a file never reach the PC */
  let lost: number;
  let opened: string[];
  let popups: string[];
  let pages: string[];
  /** the panels the layout knew the pages by when they were drawn */
  let panelIds: (string | undefined)[];
  /** an address the app cannot frame has nothing put in its place */
  let framed: boolean;
  let diffs: number;
  let editable: boolean;

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    restoreGlobals = stubGlobals({ MutationObserver: page.window.MutationObserver, ResizeObserver: page.window.ResizeObserver, CSS: page.window.CSS });
    Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    stats = [];
    gone = new Set();
    refused = new Set();
    lost = 0;
    opened = [];
    popups = [];
    pages = [];
    panelIds = [];
    framed = true;
    diffs = 0;
    editable = false;
    setTransport({
      ...nativeTransport,
      fetch: async (input) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost:7317");
        const path = url.searchParams.get("path") ?? "";
        const name = path.split("/").at(-1) ?? "";
        if (url.pathname === "/api/fs/stat") {
          stats.push(path);
          if (lost > 0) { lost -= 1; throw new TypeError("Failed to fetch"); }
          if (gone.has(name) || name.startsWith("folder")) return Response.json({ error: { code: "not_found", message: "no readable file at that path" } }, { status: 404 });
          if (refused.has(name)) return Response.json({ error: { code: "open_refused", message: "Target could not be opened safely." } }, { status: 403 });
          const picture = name.startsWith("picture");
          return Response.json({ path: `/w/${path.replace(/^\/w\//, "")}`, name, size: 20, modified: "2026-12-01T00:00:00Z", mime: picture ? "image/png" : name.endsWith(".html") ? "text/html" : "text/markdown; charset=utf-8", kind: picture ? "image" : "text" });
        }
        if (url.pathname === "/api/workspace/diff/file") {
          diffs += 1;
          // a binary change: the viewer says so in a line, and loads no diff drawing
          return Response.json({
            repository: { root: "/r", branch: "topic", head: "a".repeat(40), detached: false, unborn: false }, scope: "branch", base: "main", head: null, comparison: COMPARISON,
            file: { path: "art/logo.png", old_path: null, status: "modified", additions: null, deletions: null, binary: true },
            patch: null, unavailable: "binary", truncated: false, limits: { max_patch_bytes: 1_048_576, context_lines: 3 },
          });
        }
        if (url.pathname === "/api/workspace/directories" && name.startsWith("folder")) return Response.json({ path, parent: null, home: "/home/a", directories: [], files: [], truncated: false });
        if (url.pathname === "/api/fs/text") return Response.json({ path, text: `# ${name}\n`, revision: "1", line_endings: "lf", size: 20, modified: "2026-12-01T00:00:00Z" });
        if (url.pathname === "/api/fs/file") return new Response(`# ${name}\n\nBody of ${name}. See [the next page](./next.md).\n`, { headers: { "content-type": "text/markdown" } });
        return Response.json({ error: { code: "not_found", message: "no such thing" } }, { status: 404 });
      },
      resourceUrl: async (path) => path,
    });
  });

  afterEach(async () => {
    await act(async () => { docPanels.close("local", P1); });
    await page.close();
    setTransport(nativeTransport);
    restoreGlobals();
  });

  const flush = async (check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 2_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
      await act(async () => { await Promise.resolve(); });
    }
  };
  const settle = () => act(async () => { for (let turn = 0; turn < 8; turn++) await Promise.resolve(); });

  function Probe() {
    useSyncExternalStore(docPanels.subscribe, docPanels.snapshot);
    const panel = docPanels.of("local", P1);
    return panel === null ? null : createElement("section", { className: "doc-panel" },
      createElement(DocPanel, {
        pane: P1, panel, shown: true, editable, watching: false, reachable: true, machineName: "pc", onOpenFile: (path: string) => { opened.push(path); }, onPopup: (path: string) => { popups.push(path); },
        renderPage: ({ url, panelId }: WebDocument, close: () => void) => {
          if (!framed) return null;
          if (!pages.includes(url)) pages.push(url);
          if (panelIds.at(-1) !== panelId || panelIds.length === 0) panelIds.push(panelId);
          return createElement(PageProbe, { url, close });
        },
      }));
  }
  const draw = () => page.render(createElement(SettingsProvider, null, createElement(Probe)));
  const open = (path: string) => act(async () => { docPanels.open("local", P1, { kind: "file", path }); });
  const tabs = (): string[] => [...page.container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent ?? "");
  const button = (label: string) => page.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const shownBody = (): string => [...page.container.querySelectorAll<HTMLElement>('[role="tabpanel"]')].filter((view) => !view.hidden).map((view) => view.textContent ?? "").join("|");
  const pathOf = (index: number): string | undefined => {
    const doc = docPanels.of("local", P1)!.tabs[index]!.doc;
    return doc.kind === "web" ? undefined : doc.path;
  };

  const options = (): HTMLElement[] => [...page.window.document.querySelectorAll('[role^="menuitem"]')] as unknown as HTMLElement[];
  /** the menu of what is in front, and what is pressed in it */
  const choose = async (label: string): Promise<void> => {
    await act(async () => { page.one<HTMLButtonElement>('[role="tabpanel"]:not([hidden]) button[aria-label="More"], .doc-panel-head button[aria-label="More"]').click(); });
    await flush(() => options().some((item) => item.textContent === label));
    await act(async () => { options().find((item) => item.textContent === label)!.click(); });
  };

  it("draws a tab for each document, each with a close of its own, and closes them all from the document's menu", async () => {
    await open("docs/a.md");
    await draw();
    expect(tabs()).toEqual(["a.md"]);
    expect(button("Close a.md")).not.toBeNull();

    await open("docs/b.md");
    expect(tabs()).toEqual(["a.md", "b.md"]);
    await act(async () => { button("Close b.md")!.click(); });
    expect(tabs()).toEqual(["a.md"]);
    await open("docs/c.md");
    await choose("Close all");
    expect(page.container.querySelector(".doc-panel")).toBeNull();
    expect(docPanels.of("local", P1)).toBeNull();
  });

  it("keeps Reload file and Close all, and nothing to open or save, in the menu of a file that is gone", async () => {
    gone.add("a.md");
    await open("docs/a.md");
    await draw();
    await flush(() => page.container.querySelector(".file-viewer-gone") !== null);
    await act(async () => { page.one<HTMLButtonElement>('button[aria-label="More"]').click(); });
    await flush(() => options().length > 0);
    expect(options().map((item) => item.textContent)).toEqual(["Reload file", "Close all"]);
    await act(async () => { options()[1]!.click(); });
    expect(docPanels.of("local", P1)).toBeNull();
  });

  it("reads a tab's file when it first comes to the front, once, and keeps it while another tab is in front", async () => {
    await open("docs/a.md");
    await open("docs/b.md");
    await draw();
    await flush(() => shownBody().includes("Body of b.md."));
    // the PC named the full path, which the tab now keeps and hands back: the mounted viewer must not take that for another file
    await flush(() => pathOf(1) === "/w/docs/b.md");
    await settle();
    expect(stats).toEqual(["docs/b.md"]);

    await act(async () => { page.container.querySelectorAll<HTMLElement>('[role="tab"]')[0]!.click(); });
    await flush(() => shownBody().includes("Body of a.md."));
    await act(async () => { page.container.querySelectorAll<HTMLElement>('[role="tab"]')[1]!.click(); });
    expect(shownBody()).toContain("Body of b.md.");
    await settle();
    expect(stats).toEqual(["docs/b.md", "docs/a.md"]);
  });

  describe("with text typed in a file's editor", () => {
    const field = () => page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label^="Text of a."]');
    const typeInto = async (text: string, name = "a.md"): Promise<void> => {
      editable = true;
      page.window.localStorage.setItem("ovis:settings", JSON.stringify({ editTextFiles: true }));
      await open(`docs/${name}`);
      await draw();
      await flush(() => pathOf(0) === `/w/docs/${name}`);
      if (name.endsWith(".html")) await act(async () => { word("Source")!.click(); });
      await choose("Edit file");
      await flush(() => field() !== null);
      expect(page.window.document.activeElement as unknown).toBe(field());
      await act(async () => {
        Object.getOwnPropertyDescriptor(page.window.HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
        field()!.dispatchEvent(new page.window.Event("input", { bubbles: true }) as unknown as Event);
      });
      expect(field()!.value).toBe(text);
    };
    const word = (text: string) => [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text);
    const cancel = () => act(async () => { [...page.container.querySelectorAll<HTMLButtonElement>(".file-editor button")].find((item) => item.textContent === "Cancel")!.click(); });

    it("keeps the tab and the text through a ninth file, and lets it go once the text is given up", async () => {
      await typeInto("mine");
      await act(async () => { for (let index = 1; index <= 8; index++) docPanels.open("local", P1, { kind: "file", path: `docs/f${index}.md` }); });
      expect(tabs()).toEqual(["a.md", ...Array.from({ length: 7 }, (_, index) => `f${index + 2}.md`)]);
      expect(field()!.value).toBe("mine");
      await cancel();
      await open("docs/f9.md");
      expect(tabs()).toEqual(Array.from({ length: 8 }, (_, index) => `f${index + 2}.md`));
    });

    it("keeps the text in view when the same file is pressed again, at a line or by its first name", async () => {
      await typeInto("mine");
      await open("/w/docs/a.md:12");
      await settle();
      expect(field()!.value).toBe("mine");
      await open("docs/a.md");
      await flush(() => tabs().length === 1);
      expect(field()!.value).toBe("mine");
      await cancel();
    });

    it.each(["a.md", "a.html"])("shows the text again when the closed tab of %s is opened again by its short path", async (name) => {
      await typeInto("mine", name);
      expect(word("Page")).toBeUndefined();
      await act(async () => { button(`Close ${name}`)!.click(); });
      await open(`docs/${name}`);
      await flush(() => pathOf(0) === `/w/docs/${name}`);
      await settle();
      expect(field()?.value).toBe("mine");
      await cancel();
    });
  });

  it("reads the file in front again on Reload", async () => {
    await open("docs/a.md");
    await draw();
    await flush(() => shownBody().includes("Body of a.md.") && pathOf(0) === "/w/docs/a.md");
    await choose("Reload file");
    await flush(() => stats.length === 2);
    expect(stats).toEqual(["docs/a.md", "/w/docs/a.md"]);
  });

  it("asks the PC about its file when the window comes back, and reads it again only when the answer turned", async () => {
    await open("docs/a.md");
    await draw();
    await flush(() => shownBody().includes("Body of a.md."));
    const back = () => act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });

    await back();
    await flush(() => stats.length === 2);
    await settle();
    expect(stats).toHaveLength(2);
    expect(page.container.querySelector(".file-viewer-gone")).toBeNull();

    gone.add("a.md");
    await back();
    await flush(() => page.container.querySelector(".file-viewer-gone") !== null);
    const asked = stats.length;
    await back();
    await flush(() => stats.length === asked + 1);
    await settle();
    expect(stats).toHaveLength(asked + 1);

    gone.delete("a.md");
    await back();
    await flush(() => shownBody().includes("Body of a.md."));
    expect(page.container.querySelector(".file-viewer-gone")).toBeNull();
  });

  it("reads its file again when the PC's reason for not reading it changes", async () => {
    gone.add("a.md");
    await open("docs/a.md");
    await draw();
    const state = () => page.container.querySelector<HTMLElement>(".file-viewer-gone")?.dataset["failure"];
    await flush(() => state() === "missing");
    gone.delete("a.md");
    refused.add("a.md");
    await act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });
    await flush(() => state() === "forbidden");
  });

  it("asks again by itself for a file whose request was lost while the PC stayed connected", async () => {
    lost = 2;
    await open("docs/a.md");
    await draw();
    const state = () => page.container.querySelector<HTMLElement>(".file-viewer-gone")?.dataset["failure"];
    await flush(() => state() === "offline");
    const deadline = Date.now() + 9_000;
    while (!shownBody().includes("Body of a.md.") && Date.now() < deadline) await act(async () => { await Bun.sleep(50); });
    expect(shownBody()).toContain("Body of a.md.");
    expect(state()).toBeUndefined();
    // the first read, one question that was lost too, one that was answered, and the read after it
    expect(stats).toHaveLength(4);
  }, 12_000);

  it("asks no more by itself once Check again brought the file back", async () => {
    const waits: (() => void)[] = [], timeout = page.window.setTimeout.bind(page.window);
    // its first wait to ask again (LOST_ASK_MS), held here
    Object.defineProperty(page.window, "setTimeout", { configurable: true, value: (run: () => void, ms?: number) => ms === 2_000 ? waits.push(run) : timeout(run, ms) });
    lost = 1;
    await open("docs/a.md");
    await draw();
    await flush(() => page.container.querySelector(".file-viewer-gone") !== null && waits.length === 1);
    await act(async () => { [...page.container.querySelectorAll<HTMLButtonElement>(".file-viewer-gone button")].find((item) => item.textContent === "Check again")!.click(); });
    await flush(() => shownBody().includes("Body of a.md."));
    const asked = stats.length;
    // the next request would be lost too, and take the file away again
    lost = 1;
    await act(async () => { waits[0]!(); });
    expect(stats).toHaveLength(asked);
    expect(shownBody()).toContain("Body of a.md.");
  });

  it("keeps a picture in a tab of its own, drawn as a picture", async () => {
    await open("docs/a.md");
    await open("docs/picture.png");
    await draw();
    await flush(() => page.container.querySelector("img.file-viewer-media") !== null);
    expect(tabs()).toEqual(["a.md", "picture.png"]);
    expect(popups).toEqual([]);
  });

  it("hands a folder named like a file to a popup and leaves the tab of the file before it", async () => {
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "docs/a.md" }); });
    await draw();
    await flush(() => shownBody().includes("Body of a.md."));
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "/w/docs/folder.md" }); });
    await flush(() => popups.length > 0);
    expect(popups).toEqual(["/w/docs/folder.md"]);
    expect(tabs()).toEqual(["a.md"]);
  });

  it("keeps the viewer of a file asked for again at another line, and draws a new one for another file", async () => {
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "/w/docs/a.md" }); });
    await draw();
    await flush(() => shownBody().includes("Body of a.md."));
    const viewer = () => page.container.querySelector("section.file-viewer-pane")!;
    const first = viewer();
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "/w/docs/a.md:3" }); });
    await settle();
    expect(viewer()).toBe(first);
    expect(stats).toEqual(["/w/docs/a.md"]);
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "/w/docs/b.md" }); });
    await flush(() => shownBody().includes("Body of b.md."));
    expect(viewer()).toBe(first);
    expect(tabs()).toEqual(["a.md", "b.md"]);
  });

  it("does not fetch a change again when its record is only read again, as after another window's write", async () => {
    await act(async () => { docPanels.open("local", P1, { kind: "diff", directory: "/r", scope: "branch", base: "main", head: null, comparison: { ...COMPARISON }, path: "art/logo.png", oldPath: null }); });
    await draw();
    await flush(() => diffs === 1);
    await act(async () => { docPanels.invalidate(); });
    await settle();
    expect(tabs()).toEqual(["logo.png"]);
    expect(diffs).toBe(1);
    await choose("Refresh changes");
    await flush(() => diffs === 2);
  });

  it("shows a change that came from a closed pane with that pane's note, blocked, and leaves the keyboard where it is", async () => {
    const doc: DiffDocument = { kind: "diff", directory: "/r", scope: "branch", base: "main", head: null, comparison: COMPARISON, path: "art/logo.png", oldPath: null };
    const closed = { ...P1, pane_id: "p0", terminal_id: "p0:term" };
    const writing = { line: { side: "new" as const, line: 1, kind: "addition" as const, oldLine: null, newLine: 1, text: "x" }, quote: "q" };
    writeDiffTargetDraft({ ...doc, machineId: "local", paneId: "p0" }, { writing, text: "why this?", open: true });
    await act(async () => { docPanels.open("local", closed, doc); });
    await draw();
    const composer = page.window.document.createElement("textarea");
    page.window.document.body.appendChild(composer);
    composer.focus();
    await act(async () => { docPanels.observe([{ id: "local", state: "connected", snapshot: { panes: [P1], layouts: [] } as unknown as SessionSnapshot }]); });
    await flush(() => page.container.querySelector(".repo-diff-line-note-field") !== null);
    expect(page.one<HTMLTextAreaElement>(".repo-diff-line-note-field").value).toBe("why this?");
    expect(page.one<HTMLElement>(".repo-diff-line-note-error").textContent).toBe("The pane this diff came from has closed, so a note has nowhere to go.");
    expect(page.one<HTMLButtonElement>('.repo-diff-line-note-actions button[type="submit"]').disabled).toBe(true);
    expect(page.window.document.activeElement === composer).toBe(true);
    await act(async () => { docPanels.open("local", P1, doc); });
    await flush(() => diffs === 2);
    expect(tabs()).toEqual(["logo.png", "logo.png"]);
    expect(page.container.querySelector('[role="tabpanel"]:not([hidden]) .repo-diff-line-note-field')).toBeNull();
    writeDiffTargetDraft({ ...doc, machineId: "local", paneId: "p0" }, null);
  });

  it("draws a page as a tab named by its address, holding what the app puts in a page's place, and closes it as any tab", async () => {
    await open("docs/a.md");
    await act(async () => { docPanels.open("local", P1, { kind: "web", url: PAGE }); });
    await draw();
    expect(tabs()).toEqual(["a.md", "localhost:5173/app"]);
    expect(shownBody()).toBe(`page ${PAGE}`);
    expect(button("Close localhost:5173/app")).not.toBeNull();
    await act(async () => { page.one<HTMLButtonElement>("button.page-probe").click(); });
    expect(tabs()).toEqual(["a.md"]);
    expect(docPanels.of("local", P1)!.tabs.map((tab) => tab.doc.kind)).toEqual(["file"]);
  });

  it("puts nothing in the place of a page that was never in front, and reaches the one in front with the panel's own Reload", async () => {
    await act(async () => { docPanels.open("local", P1, { kind: "web", url: PAGE }); });
    await open("docs/a.md");
    await draw();
    await flush(() => shownBody().includes("Body of a.md."));
    expect(pages).toEqual([]);
    expect(page.container.querySelector('.doc-panel-head button[aria-label="More"]')).toBeNull();

    await act(async () => { page.container.querySelectorAll<HTMLElement>('[role="tab"]')[0]!.click(); });
    expect(pages).toEqual([PAGE]);
    const reloads = () => page.one<HTMLElement>("button.page-probe").dataset["reloads"];
    expect(reloads()).toBe("0");
    await choose("Reload page");
    expect(reloads()).toBe("1");
    expect(stats).toEqual(["docs/a.md"]);
  });

  it("hands a page's tab the panel the layout knows the page as, once the server keeps it", async () => {
    await act(async () => { docPanels.open("local", P1, { kind: "web", url: PAGE }); });
    await draw();
    await act(async () => { docPanels.kept("local", "p1", "t1", PAGE, "bp_page"); });
    expect(panelIds).toEqual([undefined, "bp_page"]);
  });

  it("says so in the tab of a page there is nothing to frame of, and still closes it as any tab", async () => {
    framed = false;
    await open("docs/a.md");
    await act(async () => { docPanels.open("local", P1, { kind: "web", url: PAGE }); });
    await draw();
    expect(page.one<HTMLElement>('[role="tabpanel"]:not([hidden]) .web-panel-notice').dataset["failure"]).toBe("browser_not_web");
    await act(async () => { button("Close localhost:5173/app")!.click(); });
    expect(tabs()).toEqual(["a.md"]);
  });

  it("sends a link inside a document to its owner, which decides where that file goes", async () => {
    await open("docs/a.md");
    await draw();
    await flush(() => shownBody().includes("Body of a.md."));
    const link = [...page.container.querySelectorAll<HTMLElement>(".file-viewer-markdown a, .file-viewer-markdown button, .file-viewer-markdown [role='button']")].find((node) => node.textContent === "the next page");
    await act(async () => { link!.click(); });
    expect(opened).toEqual(["/w/docs/next.md"]);
    expect(tabs()).toEqual(["a.md"]);
  });
});
