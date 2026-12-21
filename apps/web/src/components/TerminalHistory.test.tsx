import { describe, expect, it, spyOn } from "bun:test";
import { act, useState } from "react";
import { openPage } from "../lib/page.fixture.ts";
import { TerminalHistorySnapshot } from "./TerminalSelectOverlay.tsx";
import { PANE, terminalMountHarness } from "../lib/useTerminalMount.fixture.ts";
import { ViewportIntentGate } from "../lib/viewportIntent.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { FindBar } from "./FindBar.tsx";
import { TerminalViewportTools, type TerminalSearchState } from "./TerminalViewportTools.tsx";

describe("a viewer with terminal-history", () => {
  const { page, mountTerminal, flushRaf } = terminalMountHarness();

  it.each([true, false])("finds, selects and pages through replayed output without moving herdr (touch %s)", async (touch) => {
    const { term, receivePty, ws, renderWith } = await mountTerminal({
      terminalHistory: true, narrow: touch, coarse: touch, cols: 40, rows: 10, mirrorWrap: false,
      hostBox: { clientWidth: 390, clientHeight: 160, scrollWidth: 390, scrollHeight: 160 },
    });
    await receivePty("이전 기록\r\n" + "line\r\n".repeat(25) + "마지막 기록");
    Object.defineProperty(term.element!, "getClientRects", { configurable: true, value: () => [new DOMRect(0, 0, 320, 160)] });
    const gate = new ViewportIntentGate();
    const pageScroll = { current: null as ((direction: 1 | -1) => void) | null };
    const lineScroll = { current: null as ((lines: number) => void) | null };
    const calls = spyOn(globalThis, "fetch");
    const search = spyOn(term, "search");
    const inputs = () => ws.sent.filter(item => item.type === "input").length;
    const before = inputs();
    const Tools = () => {
      const [result, setResult] = useState<TerminalSearchState | null>(null);
      return <>
        <FindBar paneId={PANE} localTerminal={term} viewportIntent={gate} onResult={setResult} focusRequest={0} disabled={false} onClose={() => {}} />
        <TerminalViewportTools viewportIntent={gate} terminal={term} paneId={PANE} localHistory enabled interactive
          pageScroll={pageScroll} lineScroll={lineScroll} search={result} onError={() => {}} />
      </>;
    };
    await renderWith(<SettingsProvider><Tools /></SettingsProvider>);
    const input = page().one<HTMLInputElement>(".find-bar-input");
    expect(input.title).toContain("Only your view moves");
    await page().type(input, "기록");
    const previous = () => act(async () => { page().one<HTMLButtonElement>('[aria-label="Previous match"]').click(); flushRaf(); });
    await previous();
    expect(page().one(".find-bar-count").textContent).toBe("2 of 2");
    await previous();
    expect(page().one(".find-bar-count").textContent).toBe("1 of 2");
    expect(term.buffer.active.viewportY).toBe(0);
    expect(page().one(".terminal-find-hit.is-current")).toBeDefined();
    await act(async () => { term.select(0, 0, 9); flushRaf(); });
    expect(term.getSelection()).toBe("이전 기록");
    await act(async () => { pageScroll.current!(1); flushRaf(); });
    expect(term.buffer.active.viewportY).toBe(9);
    expect(page().container.querySelector(".terminal-find-hit")).toBeNull();
    await act(async () => { lineScroll.current!(2); flushRaf(); });
    expect(term.buffer.active.viewportY).toBe(7);
    await act(async () => { page().one<HTMLButtonElement>(".terminal-jump-bottom").click(); flushRaf(); });
    expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY);
    expect(search).toHaveBeenCalledTimes(1);
    expect(inputs()).toBe(before);
    expect(calls.mock.calls.filter(([url]) => /pane\/(find|scroll|selection)/.test(typeof url === "string" ? url : url instanceof URL ? url.href : url.url))).toEqual([]);
    search.mockRestore();
  });
});

it("searches a passive TUI copy locally and drops a refresh from a different pane", async () => {
  const page = openPage();
  try {
    const reads: string[] = [];
    page.setGlobals({ fetch: async (url: string, init: RequestInit) => {
      reads.push(`${init.method} ${url}`);
      return Response.json({ read: { pane_id: reads.length === 1 ? PANE : "other", text: "one.one" } });
    } });
    await page.render(<SettingsProvider><TerminalHistorySnapshot paneId={PANE} onClose={() => {}} /></SettingsProvider>);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain("GET ");
    expect(reads[0]).toContain("source=recent_unwrapped");
    expect(reads[0]).toContain("lines=2000");
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    await page.type(input, "one");
    expect(document.querySelector("mark")?.textContent).toBe("one");
    const enter = async (code: number) => {
      const event = new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      Object.defineProperty(event, "keyCode", { value: code });
      await act(async () => { input.dispatchEvent(event as unknown as Event); });
      return event.defaultPrevented;
    };
    expect(await enter(229)).toBe(false);
    expect(document.querySelector("mark")?.previousSibling).toBeNull();
    expect(await enter(13)).toBe(true);
    expect(document.querySelector("mark")?.previousSibling?.textContent).toBe("one.");
    expect(reads).toHaveLength(1);
    await act(async () => { [...document.querySelectorAll("button")].find(b => b.textContent === "Refresh")!.click(); });
    expect(reads).toHaveLength(2);
    expect(document.querySelector("pre")).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeTruthy();
  } finally { await page.close(); }
});
