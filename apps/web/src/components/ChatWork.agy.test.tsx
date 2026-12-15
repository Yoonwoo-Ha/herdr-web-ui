import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import type { GalleryImage } from "../lib/imageViewer.ts";
import { Turn } from "./ChatTurn.tsx";
import { ImageViewerContext } from "./ChatWork.tsx";

const turnProps = (turn: ConversationTurn) => ({ paneId: "p1", turn, rowKey: "row", live: false, waiting: false, showThinking: false });

describe("Antigravity tool inputs and media thumbnails in ChatWork", () => {
  let page: Page;
  let resizeObserver: PropertyDescriptor | undefined;

  beforeEach(() => {
    page = openPage();
    resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  });

  afterEach(async () => {
    await page.close();
    if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  });

  const renderWithOpen = async (turn: ConversationTurn, opened: string[]) => {
    await page.render(
      <SettingsProvider>
        <OpenFileContext.Provider value={(path) => opened.push(path)}>
          <Turn {...turnProps(turn)} />
        </OpenFileContext.Provider>
      </SettingsProvider>,
    );
  };

  it("renders clickable file links, line ranges, diffs, and command paths for Antigravity PascalCase tool arguments", async () => {
    const opened: string[] = [];
    const turn: ConversationTurn = {
      role: "assistant",
      ts: null,
      parts: [
        {
          kind: "tool",
          name: "read_file",
          summary: "/repo/src/app.ts",
          input: JSON.stringify({ Path: "/repo/src/app.ts", StartLine: 10, EndLine: 25 }),
          output: "",
        },
        {
          kind: "tool",
          name: "write_file",
          summary: "/repo/src/new.ts",
          input: JSON.stringify({ AbsolutePath: "/repo/src/new.ts", Content: "export const ok = true;\n" }),
          output: "",
        },
        {
          kind: "tool",
          name: "edit_file",
          summary: "/repo/src/app.ts",
          input: JSON.stringify({ TargetFile: "/repo/src/app.ts", Target: "const a = 1;", Replacement: "const a = 2;" }),
          output: "",
        },
        {
          kind: "tool",
          name: "run_command",
          summary: "cat /repo/README.md",
          input: JSON.stringify({ CommandLine: "cat /repo/README.md", toolSummary: "Read README" }),
          output: "",
        },
      ],
    };

    await renderWithOpen(turn, opened);
    // Open the collapsed work group first, then expand each tool row.
    const groupToggle = page.container.querySelector<HTMLButtonElement>(".work-block-summary");
    expect(groupToggle).not.toBeNull();
    await act(async () => { groupToggle!.click(); });

    const rowButtons = [...page.container.querySelectorAll<HTMLButtonElement>(".work-row-head")];
    expect(rowButtons.length).toBe(4);
    for (const btn of rowButtons) {
      await act(async () => { btn.click(); });
    }

    const fileRows = [...page.container.querySelectorAll<HTMLElement>(".chat-tool-file")];
    expect(fileRows.map((el) => el.textContent)).toEqual([
      "/repo/src/app.ts:10-25",
      "/repo/src/new.ts",
      "/repo/src/app.ts",
    ]);
    const fileButtons = [...page.container.querySelectorAll<HTMLButtonElement>(".chat-tool-file-link")];
    expect(fileButtons.length).toBe(3);
    for (const btn of fileButtons) {
      await act(async () => { btn.click(); });
    }

    const inlineLinks = [...page.container.querySelectorAll<HTMLButtonElement>(".markdown-file")];
    expect(inlineLinks.map((el) => el.textContent)).toContain("/repo/README.md");
    await act(async () => { inlineLinks[0]!.click(); });

    expect(opened).toEqual([
      "/repo/src/app.ts",
      "/repo/src/new.ts",
      "/repo/src/app.ts",
      "/repo/README.md",
    ]);
    expect(page.container.textContent).toContain("const a = 1;");
    expect(page.container.textContent).toContain("const a = 2;");
    expect(page.container.textContent).toContain("Read README");
  });

  it("displays agy-media thumbnails on the collapsed work row and inside the expanded tool row", async () => {
    const ref = "agy-media:2:0:0123456789abcdef";
    const turn: ConversationTurn = {
      role: "assistant",
      ts: null,
      parts: [
        {
          kind: "tool",
          name: "read_file",
          summary: "/repo/shot.png",
          input: JSON.stringify({ Path: "/repo/shot.png" }),
          output: "",
          images: [{ media_type: "image/png", ref }],
        },
      ],
    };

    const openedImages: [GalleryImage[], number][] = [];
    await page.render(
      <SettingsProvider>
        <ImageViewerContext.Provider value={(images, index) => openedImages.push([images, index])}>
          <Turn {...turnProps(turn)} />
        </ImageViewerContext.Provider>
      </SettingsProvider>,
    );
    const strip = page.container.querySelector(".work-images.is-strip");
    expect(strip).not.toBeNull();
    expect(strip?.closest(".work-block-line")).toBeNull();
    const collapsedImg = strip?.querySelector<HTMLImageElement>("img");
    expect(collapsedImg).not.toBeNull();
    expect(collapsedImg?.getAttribute("src")).toContain(encodeURIComponent(ref));
    // the tile keeps a picture's place until the picture arrives
    const tile = strip!.querySelector<HTMLButtonElement>(".work-image")!;
    expect(tile.classList.contains("is-loading")).toBe(true);
    await act(async () => { Reflect.apply(collapsedImg!.dispatchEvent, collapsedImg, [new page.window.Event("load")]); });
    expect(tile.classList.contains("is-loading")).toBe(false);
    await act(async () => { tile.click(); });
    expect(openedImages).toHaveLength(1);
    expect(openedImages[0]![1]).toBe(0);

    const groupToggle = page.container.querySelector<HTMLButtonElement>(".work-block-summary");
    expect(groupToggle).not.toBeNull();
    await act(async () => { groupToggle!.click(); });
    expect(page.container.querySelector(".work-images.is-strip")).toBeNull();

    const rowToggle = page.container.querySelector<HTMLButtonElement>(".work-row-head");
    expect(rowToggle).not.toBeNull();
    await act(async () => { rowToggle!.click(); });

    const detailImgs = [...page.container.querySelectorAll<HTMLImageElement>(".work-row-detail img")];
    expect(detailImgs.length).toBeGreaterThan(0);
    expect(detailImgs[0]?.getAttribute("src")).toContain(encodeURIComponent(ref));
  });

  const stripOf = async (pictures: number) => {
    const turn: ConversationTurn = {
      role: "assistant",
      ts: null,
      parts: [{
        kind: "tool", name: "read_file", summary: "/repo/shots", input: JSON.stringify({ Path: "/repo/shots" }), output: "",
        images: Array.from({ length: pictures }, (_, n) => ({ media_type: "image/png", ref: `agy-media:2:${n}:0123456789abcdef` })),
      }],
    };
    await page.render(<SettingsProvider><Turn {...turnProps(turn)} /></SettingsProvider>);
    const strip = page.container.querySelector(".work-images.is-strip")!;
    return { count: strip.getAttribute("data-count"), pictures: strip.querySelectorAll(".work-image:not(.is-more)").length, more: strip.querySelector(".is-more")?.textContent ?? null };
  };

  it("shows the one picture a +1 tile would stand for", async () => {
    expect(await stripOf(5)).toEqual({ count: "many", pictures: 5, more: null });
  });

  it("keeps two or more pictures past the strip's four behind a +N tile", async () => {
    expect(await stripOf(6)).toEqual({ count: "many", pictures: 4, more: "+2" });
  });

  it("keeps long OMP edit scripts unwrapped and multi-image tool placeholders at half width", async () => {
    const turn: ConversationTurn = {
      role: "assistant",
      ts: null,
      parts: [
        { kind: "tool", name: "edit", summary: "edit", input: JSON.stringify({ input: "+added line\n-removed line" }), output: "" },
        {
          kind: "tool", name: "read_file", summary: "/repo/shots", input: JSON.stringify({ Path: "/repo/shots" }), output: "",
          images: [
            { media_type: "image/png", ref: "agy-media:3:0:0123456789abcdef" },
            { media_type: "image/png", ref: "agy-media:3:1:0123456789abcdef" },
          ],
        },
        {
          kind: "tool", name: "read_file", summary: "/repo/one.png", input: JSON.stringify({ Path: "/repo/one.png" }), output: "",
          images: [{ media_type: "image/png", ref: "agy-media:4:0:0123456789abcdef" }],
        },
      ],
    };
    await page.render(<SettingsProvider><Turn {...turnProps(turn)} /></SettingsProvider>);
    const groupToggle = page.container.querySelector<HTMLButtonElement>(".work-block-summary")!;
    await act(async () => { groupToggle.click(); });
    for (const rowToggle of [...page.container.querySelectorAll<HTMLButtonElement>(".work-row-head")]) {
      await act(async () => { rowToggle.click(); });
    }
    const diffPre = page.container.querySelector<HTMLPreElement>("pre.chat-tool-io.chat-diff");
    expect(diffPre).not.toBeNull();
    expect(diffPre!.classList.contains("whitespace-pre")).toBe(true);
    expect(diffPre!.classList.contains("whitespace-pre-wrap")).toBe(false);

    const galleries = [...page.container.querySelectorAll<HTMLElement>(".chat-tool-images")];
    expect(galleries).toHaveLength(2);
    const multiThumbs = [...galleries[0]!.querySelectorAll<HTMLButtonElement>(".chat-user-image")];
    expect(multiThumbs).toHaveLength(2);
    for (const thumb of multiThumbs) {
      expect(thumb.classList.contains("[&:has(>.image-slot.is-loading,>.image-slot.is-failed)]:w-[calc((100%-var(--space-2))/2)]")).toBe(true);
      expect(thumb.classList.contains("[&:has(>.image-slot.is-loading,>.image-slot.is-failed)]:w-full")).toBe(false);
    }
    const singleThumb = galleries[1]!.querySelector<HTMLButtonElement>(".chat-user-image")!;
    expect(singleThumb.classList.contains("[&:has(>.image-slot.is-loading,>.image-slot.is-failed)]:w-full")).toBe(true);
  });
});
