import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { ConversationPart, ConversationTurn } from "../../shared/protocol.ts";
import { SettingsProvider } from "../lib/settings.ts";
import * as clipboard from "../lib/clipboard.ts";
import { Turn } from "./ChatTurn.tsx";

const ARRIVING = "Read **the guide";
const turn = (parts: ConversationPart[]): ConversationTurn => ({ role: "assistant", ts: null, parts });

describe("an answer still streaming", () => {
  let page: Page;
  let copyTextSpy: ReturnType<typeof spyOn>;
  let resizeObserver: PropertyDescriptor | undefined;

  beforeEach(() => {
    page = openPage();
    // a tool's work block measures its rows
    resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
    Object.defineProperty(page.window, "setTimeout", { configurable: true, value: () => 0 });
    copyTextSpy = spyOn(clipboard, "copyText").mockImplementation(() => Promise.resolve(true)); // the clipboard write is observed, not performed
  });

  afterEach(async () => {
    await page.close();
    copyTextSpy.mockRestore();
    if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  });

  const render = (parts: ConversationPart[], live: boolean) =>
    page.render(<SettingsProvider><Turn paneId="p1" turn={turn(parts)} rowKey="row" live={live} waiting={false} showThinking={false} /></SettingsProvider>);

  it("draws a running turn's last words with their marks closed, and copies them as they arrived", async () => {
    await render([{ kind: "text", text: ARRIVING }], true);
    expect(page.one(".markdown strong").textContent).toBe("the guide");
    expect(page.one(".markdown").textContent).toBe("Read the guide");
    await act(async () => { page.one('button[aria-label="Copy as markdown"]').click(); });
    expect(copyTextSpy).toHaveBeenCalledWith(ARRIVING);
  });

  it("draws an ended turn, or words a tool came after, as written", async () => {
    await render([{ kind: "text", text: ARRIVING }], false);
    expect(page.container.querySelector(".markdown strong")).toBeNull();
    expect(page.one(".markdown").textContent).toBe(ARRIVING);
    await render([{ kind: "text", text: ARRIVING }, { kind: "tool", name: "bash", summary: "ls", input: "{}", output: "" }], true);
    expect(page.container.querySelector(".markdown strong")).toBeNull();
    expect(page.one(".markdown").textContent).toBe(ARRIVING);
  });
});
