import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import type { FileInfo } from "../../../../packages/protocol/files.ts";
import { FileViewer } from "./FileViewer.tsx";
import { FilesDialog } from "./FilesDialog.tsx";

describe("FileViewer and FilesDialog UiDialog & UiMenu behavior", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    page.setGlobals({ MutationObserver: page.window.MutationObserver });
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
  });

  afterEach(async () => {
    await page.close();
    setTransport(nativeTransport);
  });

  const flush = async (check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 2_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
      await act(async () => { await Promise.resolve(); });
    }
  };

  const dispatchKey = async (key: string, target: EventTarget = document.activeElement ?? document.body): Promise<void> => {
    await act(async () => {
      target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  };

  it("mounts FileViewer modal with elevated zIndex, body initialFocus, paused Escape, and in-dialog More menu", async () => {
    const info: FileInfo = {
      path: "/w/guide.md",
      name: "guide.md",
      size: 12,
      modified: "2026-12-01T00:00:00Z",
      mime: "text/markdown; charset=utf-8",
      kind: "text",
    };
    setTransport({
      ...nativeTransport,
      fetch: async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/fs/stat")) return Response.json(info);
        return new Response("# Guide\n\nok\n", { headers: { "content-type": "text/markdown" } });
      },
      resourceUrl: async (path) => path,
    });

    let closes = 0;
    const renderViewer = (keyboardActive: boolean) =>
      page.render(createElement(SettingsProvider, null, createElement(FileViewer, {
        path: info.path,
        paneId: null,
        keyboardActive,
        onClose: () => { closes += 1; },
      })));

    await renderViewer(false);
    await flush(() => document.querySelector("section.modal.file-viewer .file-viewer-size") !== null);

    const scrim = document.querySelector<HTMLElement>(".modal-scrim.file-viewer-scrim")!;
    const dialog = document.querySelector<HTMLElement>("section.modal.file-viewer")!;
    expect(scrim).not.toBeNull();
    expect(scrim.style.zIndex).toBe("calc(var(--z-modal) + 1)");
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");

    // Paused while Settings is above it: Escape must not close FileViewer.
    await dispatchKey("Escape", dialog);
    expect(closes).toBe(0);

    // Unpausing focuses .file-viewer-body synchronously.
    await renderViewer(true);
    const body = dialog.querySelector<HTMLElement>(".file-viewer-body")!;
    expect(document.activeElement).toBe(body);

    // Opening More menu renders inside dialog so scoped queries find it, and Escape closes only the menu.
    const moreBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="More"]')!;
    await act(async () => { moreBtn.click(); });
    await flush(() => dialog.querySelector('[role="menu"]') !== null);
    const menu = dialog.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    const items = [...dialog.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((item) => item.textContent?.trim())).toEqual(["Open in a new tab", "Open raw file", "Download"]);
    expect(document.activeElement).toBe(items[0]!);

    await dispatchKey("ArrowDown", items[0]!);
    expect(document.activeElement).toBe(items[1]!);

    await dispatchKey("Escape", items[1]!);
    expect(dialog.querySelector('[role="menu"]')).toBeNull();
    expect(closes).toBe(0);

    // Next Escape closes FileViewer itself.
    await dispatchKey("Escape", document.activeElement ?? dialog);
    expect(closes).toBe(1);

    // Direct scrim mousedown closes when active and does not double-close from inside clicks.
    await act(async () => { dialog.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true })); });
    expect(closes).toBe(1);
    await act(async () => { scrim.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true })); });
    expect(closes).toBe(2);
  });

  it("goes round the More menu with the keyboard and gives the focus back to its button", async () => {
    const info: FileInfo = { path: "/w/guide.md", name: "guide.md", size: 12, modified: "2026-12-01T00:00:00Z", mime: "text/markdown; charset=utf-8", kind: "text" };
    setTransport({
      ...nativeTransport,
      fetch: async (input) => String(input instanceof Request ? input.url : input).includes("/api/fs/stat")
        ? Response.json(info) : new Response("# Guide\n", { headers: { "content-type": "text/markdown" } }),
      resourceUrl: async (path) => path,
    });
    let closes = 0;
    await page.render(createElement(SettingsProvider, null, createElement(FileViewer, { path: info.path, paneId: null, keyboardActive: true, onClose: () => { closes += 1; } })));
    await flush(() => document.querySelector(".file-viewer .file-viewer-size") !== null);
    const button = document.querySelector<HTMLButtonElement>('.file-viewer button[aria-label="More"]')!;
    const items = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const open = async (): Promise<void> => {
      await act(async () => { button.focus(); button.click(); });
      await flush(() => items().length > 0 && document.activeElement === items()[0]);
    };
    const at = (): number => items().indexOf(document.activeElement as HTMLElement);

    await open();
    const walked: Array<[string, number]> = [];
    for (const key of ["ArrowUp", "ArrowDown", "End", "Home", "ArrowDown", "ArrowDown", "ArrowDown"]) {
      await dispatchKey(key);
      walked.push([key, at()]);
    }
    expect(walked).toEqual([["ArrowUp", 2], ["ArrowDown", 0], ["End", 2], ["Home", 0], ["ArrowDown", 1], ["ArrowDown", 2], ["ArrowDown", 0]]);

    await dispatchKey("Escape");
    await flush(() => items().length === 0 && document.activeElement === button);

    // the link is followed by the browser; the menu closes behind it
    await open();
    const download = items()[2]!;
    download.addEventListener("click", (event) => event.preventDefault());
    await act(async () => { download.click(); });
    await flush(() => items().length === 0 && document.activeElement === button);
    expect(closes).toBe(0);
  });

  it("mounts FilesDialog in UiDialog and pauses Escape while viewing a nested preview", async () => {
    setTransport({
      ...nativeTransport,
      fetch: async () => Response.json({ path: "/w", home: "/home/u", parent: "/", directories: ["sub"], files: [], truncated: false }),
    });

    let closes = 0;
    const renderFiles = (viewing: boolean) =>
      page.render(createElement(SettingsProvider, null, createElement(FilesDialog, {
        start: "/w",
        paneId: "pane-1",
        viewing,
        phoneBackOwned: true,
        onOpenFile: () => {},
        onOpenDiff: () => {},
        onBrowseFolders: () => {},
        onClose: () => { closes += 1; },
      })));

    await renderFiles(true);
    const dialog = document.querySelector<HTMLElement>("section.modal.files-dialog")!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");

    // While viewing=true, Escape is paused for the nested FileViewer/RepoDiffViewer.
    await dispatchKey("Escape", dialog);
    expect(closes).toBe(0);

    // Once viewing=false, Escape closes FilesDialog.
    await renderFiles(false);
    await dispatchKey("Escape", document.activeElement ?? dialog);
    expect(closes).toBe(1);
  });
  it("offers the Pull request tab only while Show pull requests is on, and leaves it for Browse when turned off", async () => {
    setTransport({
      ...nativeTransport,
      fetch: async (input) => String(input instanceof Request ? input.url : input).includes("/workspace/pr")
        ? Response.json({ error: "gh_missing" }, { status: 409 })
        : Response.json({ path: "/w", home: "/home/u", parent: "/", directories: [], files: [], truncated: false }),
    });
    const renderFiles = (pullRequestTab: boolean) =>
      page.render(createElement(SettingsProvider, null, createElement(FilesDialog, {
        start: "/w",
        paneId: "pane-1",
        viewing: false,
        phoneBackOwned: true,
        pullRequestTab,
        onOpenFile: () => {},
        onOpenDiff: () => {},
        onBrowseFolders: () => {},
        onClose: () => {},
      })));

    await renderFiles(true);
    const prTab = document.querySelector<HTMLButtonElement>("#files-dialog-tab-pr")!;
    expect(prTab).not.toBeNull();
    await act(async () => { prTab.click(); });
    expect(document.querySelector("#files-dialog-tab-pr")?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector("#files-dialog-panel-pr")).not.toBeNull();

    await renderFiles(false);
    expect(document.querySelector("#files-dialog-tab-pr")).toBeNull();
    expect(document.querySelector("#files-dialog-panel-pr")).toBeNull();
    expect(document.querySelector("#files-dialog-tab-browse")?.getAttribute("aria-pressed")).toBe("true");
  });
  it("shows Changes on every ask for it, also after another tab was picked", async () => {
    setTransport({
      ...nativeTransport,
      fetch: async () => Response.json({ path: "/w", home: "/home/u", parent: "/", directories: [], files: [], truncated: false }),
    });
    const renderFiles = (asked: number) =>
      page.render(createElement(SettingsProvider, null, createElement(FilesDialog, {
        start: "/w",
        paneId: "pane-1",
        first: "changes",
        asked,
        viewing: false,
        phoneBackOwned: true,
        onOpenFile: () => {},
        onOpenDiff: () => {},
        onBrowseFolders: () => {},
        onClose: () => {},
      })));
    const pressed = (tab: string) => document.querySelector(`#files-dialog-tab-${tab}`)?.getAttribute("aria-pressed");

    await renderFiles(1);
    expect(pressed("changes")).toBe("true");
    await act(async () => { document.querySelector<HTMLButtonElement>("#files-dialog-tab-browse")!.click(); });
    await renderFiles(1);
    expect(pressed("browse")).toBe("true");
    await renderFiles(2);
    expect(pressed("changes")).toBe("true");
  });
});
