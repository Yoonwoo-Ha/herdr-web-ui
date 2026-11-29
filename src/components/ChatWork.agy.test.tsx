import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { ConversationTurn } from "../../shared/protocol.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import { Turn } from "./ChatTurn.tsx";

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

    await renderWithOpen(turn, []);
    const collapsedImg = page.container.querySelector<HTMLImageElement>("img");
    expect(collapsedImg).not.toBeNull();
    expect(collapsedImg?.getAttribute("src")).toContain(encodeURIComponent(ref));

    const groupToggle = page.container.querySelector<HTMLButtonElement>(".work-block-summary");
    expect(groupToggle).not.toBeNull();
    await act(async () => { groupToggle!.click(); });

    const rowToggle = page.container.querySelector<HTMLButtonElement>(".work-row-head");
    expect(rowToggle).not.toBeNull();
    await act(async () => { rowToggle!.click(); });

    const detailImgs = [...page.container.querySelectorAll<HTMLImageElement>(".work-row-detail img")];
    expect(detailImgs.length).toBeGreaterThan(0);
    expect(detailImgs[0]?.getAttribute("src")).toContain(encodeURIComponent(ref));
  });
});
