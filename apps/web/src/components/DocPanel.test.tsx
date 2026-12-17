import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement, useSyncExternalStore } from "react";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { docPanels } from "../lib/docPanels.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { stubGlobals } from "../lib/test-helpers.ts";
import { nativeTransport, setTransport } from "../lib/transport.ts";
import { DocPanel } from "./DocPanel.tsx";

const COMPARISON = { repository_root: "/r", head_oid: "a".repeat(40), base_oid: "b".repeat(40), merge_base_oid: "c".repeat(40) };
const P1 = { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "p1:term", revision: 1, focused: true, agent_status: "idle", label: "p1", agent: "codex" } as HerdrPane;

describe("a pane's document panel", () => {
  let page: Page;
  let restoreGlobals: () => void;
  let stats: string[];
  let gone: Set<string>;
  let refused: Set<string>;
  let opened: string[];
  let popups: string[];
  let diffs: number;

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    restoreGlobals = stubGlobals({ MutationObserver: page.window.MutationObserver, ResizeObserver: page.window.ResizeObserver, CSS: page.window.CSS });
    Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    stats = [];
    gone = new Set();
    refused = new Set();
    opened = [];
    popups = [];
    diffs = 0;
    setTransport({
      ...nativeTransport,
      fetch: async (input) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost:7317");
        const path = url.searchParams.get("path") ?? "";
        const name = path.split("/").at(-1) ?? "";
        if (url.pathname === "/api/fs/stat") {
          stats.push(path);
          if (gone.has(name)) return Response.json({ error: { code: "not_found", message: "no readable file at that path" } }, { status: 404 });
          if (refused.has(name)) return Response.json({ error: { code: "open_refused", message: "Target could not be opened safely." } }, { status: 403 });
          const picture = name.startsWith("picture");
          return Response.json({ path: `/w/${path.replace(/^\/w\//, "")}`, name, size: 20, modified: "2026-12-01T00:00:00Z", mime: picture ? "image/png" : "text/markdown; charset=utf-8", kind: picture ? "image" : "text" });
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
      createElement(DocPanel, { pane: P1, panel, shown: true, editable: false, watching: false, reachable: true, machineName: "pc", onOpenFile: (path: string) => { opened.push(path); }, onPopup: (path: string) => { popups.push(path); } }));
  }
  const draw = () => page.render(createElement(SettingsProvider, null, createElement(Probe)));
  const open = (path: string) => act(async () => { docPanels.open("local", P1, { kind: "file", path }, false); });
  const tabs = (): string[] => [...page.container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent ?? "");
  const button = (label: string) => page.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const shownBody = (): string => [...page.container.querySelectorAll<HTMLElement>('[role="tabpanel"]')].filter((view) => !view.hidden).map((view) => view.textContent ?? "").join("|");

  it("draws a tab for each document, with a close of its own once there are several", async () => {
    await open("docs/a.md");
    await draw();
    expect(tabs()).toEqual(["a.md"]);
    expect(button("Close a.md")).toBeNull();
    expect(button("Close documents")).not.toBeNull();

    await open("docs/b.md");
    expect(tabs()).toEqual(["a.md", "b.md"]);
    await act(async () => { button("Close b.md")!.click(); });
    expect(tabs()).toEqual(["a.md"]);
    await act(async () => { button("Close documents")!.click(); });
    expect(page.container.querySelector(".doc-panel")).toBeNull();
    expect(docPanels.of("local", P1)).toBeNull();
  });

  it("reads a tab's file when it first comes to the front, once, and keeps it while another tab is in front", async () => {
    await open("docs/a.md");
    await open("docs/b.md");
    await draw();
    await flush(() => shownBody().includes("Body of b.md."));
    // the PC named the full path, which the tab now keeps and hands back: the mounted viewer must not take that for another file
    await flush(() => docPanels.of("local", P1)!.tabs[1]!.doc.path === "/w/docs/b.md");
    await settle();
    expect(stats).toEqual(["docs/b.md"]);

    await act(async () => { page.container.querySelectorAll<HTMLElement>('[role="tab"]')[0]!.click(); });
    await flush(() => shownBody().includes("Body of a.md."));
    await act(async () => { page.container.querySelectorAll<HTMLElement>('[role="tab"]')[1]!.click(); });
    expect(shownBody()).toContain("Body of b.md.");
    await settle();
    expect(stats).toEqual(["docs/b.md", "docs/a.md"]);
  });

  it("reads the file in front again on Reload", async () => {
    await open("docs/a.md");
    await draw();
    await flush(() => shownBody().includes("Body of a.md.") && docPanels.of("local", P1)!.tabs[0]!.doc.path === "/w/docs/a.md");
    await act(async () => { button("Reload file")!.click(); });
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

  it("hands a file that is no text after all to a popup, and closes its tab", async () => {
    await open("docs/a.md");
    await open("docs/picture.md");
    await draw();
    await flush(() => popups.length > 0);
    expect(popups).toEqual(["docs/picture.md"]);
    expect(tabs()).toEqual(["a.md"]);
  });

  it("hands a file that is no text to a popup when it took the tab of a file that was text", async () => {
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "docs/a.md" }, true); });
    await draw();
    await flush(() => shownBody().includes("Body of a.md."));
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "docs/picture.md" }, true); });
    await flush(() => popups.length > 0);
    expect(popups).toEqual(["docs/picture.md"]);
    expect(docPanels.of("local", P1)).toBeNull();
  });

  it("keeps the viewer of a file asked for again at another line, and draws a new one for another file in the same tab", async () => {
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "/w/docs/a.md" }, true); });
    await draw();
    await flush(() => shownBody().includes("Body of a.md."));
    const viewer = () => page.one("section.file-viewer-pane");
    const first = viewer();
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "/w/docs/a.md:3" }, true); });
    await settle();
    expect(viewer()).toBe(first);
    expect(stats).toEqual(["/w/docs/a.md"]);
    await act(async () => { docPanels.open("local", P1, { kind: "file", path: "/w/docs/b.md" }, true); });
    await flush(() => shownBody().includes("Body of b.md."));
    expect(viewer()).not.toBe(first);
    expect(tabs()).toEqual(["b.md"]);
  });

  it("does not fetch a change again when its record is only read again, as after another window's write", async () => {
    await act(async () => { docPanels.open("local", P1, { kind: "diff", directory: "/r", scope: "branch", base: "main", head: null, comparison: { ...COMPARISON }, path: "art/logo.png", oldPath: null }, false); });
    await draw();
    await flush(() => diffs === 1);
    await act(async () => { docPanels.invalidate(); });
    await settle();
    expect(tabs()).toEqual(["logo.png"]);
    expect(diffs).toBe(1);
    await act(async () => { button("Refresh changes")!.click(); });
    await flush(() => diffs === 2);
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
