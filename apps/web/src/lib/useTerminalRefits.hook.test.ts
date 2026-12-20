import { SocketListeners } from "./socketListeners.fixture.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createElement, type RefObject } from "react";
import { openPage, type Page } from "./page.fixture.ts";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import { fontSettled } from "./fontFamily.ts";
import { useTerminalRefits, type TerminalRefitsDeps } from "./useTerminalRefits.ts";
import { HerdrSocket } from "./ws.ts";

class FakeSocket extends SocketListeners {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static last: FakeSocket;
  readyState = FakeSocket.CONNECTING;
  readonly sent: { type: string; [key: string]: unknown }[] = [];
  constructor(readonly url: string) { super(); FakeSocket.last = this; }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.readyState = 3; }
  open(): void { this.readyState = FakeSocket.OPEN; for (const listener of this.listeners.get("open") ?? []) listener({}); }
}

const PANE = "w1:p1";
const COLORS = {} as TerminalRefitsDeps["colors"];

describe("useTerminalRefits", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;
  let client: HerdrSocket;
  let socket: FakeSocket;
  const termRef: RefObject<GhosttyTerminal | null> = { current: null };

  beforeEach(() => {
    page = openPage();
    saved.set("WebSocket", Object.getOwnPropertyDescriptor(globalThis, "WebSocket"));
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: FakeSocket });
    Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
    termRef.current = null;
    client = new HerdrSocket("ws://test/ws");
    client.connect();
    socket = FakeSocket.last;
    socket.open();
    client.attach(PANE, 100, 30);
  });

  afterEach(async () => {
    await page.render(null);
    client.close();
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    saved.clear();
  });

  const ref = <T,>(current: T): RefObject<T> => ({ current });
  let reattaches = 0;
  let fits = 0;
  function Probe({ chatView = false, keepWidth = false, terminalLineHeight = 1.1 }: { chatView?: boolean; keepWidth?: boolean; terminalLineHeight?: number }) {
    const keepWidthRef = ref(keepWidth);
    const deps: TerminalRefitsDeps = {
      activeRef: ref(false), autoSelected: false, baseFontRef: ref(13), pinchingRef: ref(false), fontSettledRef: ref(fontSettled()),
      chatView, chatViewRef: ref(chatView), coarseRef: ref(false), findOpenRef: ref(false),
      fitRef: ref({ fit: () => { fits += 1; }, proposeDimensions: () => undefined } as unknown as NonNullable<TerminalRefitsDeps["fitRef"]["current"]>),
      fittedRef: ref(() => {}),
      fixedGridRef: ref(false), follow: false, keepWidth, keepWidthRef, reattachRef: ref(() => { reattaches += 1; }), retireOutputRef: ref(() => {}),
      followCursorRef: ref(() => {}), keyboardHoldsRef: ref(() => false),
      observeRef: ref(false), colors: COLORS, paneRef: ref(PANE), peekRef: ref(null),
      sharedGridRef: ref(null), shown: true, sizesPty: () => !keepWidthRef.current, socketRef: ref(client), termRef, terminalFontFamily: "", terminalFontSize: 13, terminalLineHeight,
    };
    useTerminalRefits(deps);
    return null;
  }
  const draw = async (chatView = false, keepWidth = false, terminalLineHeight = 1.1): Promise<void> => {
    await page.render(createElement(Probe, { chatView, keepWidth, terminalLineHeight }));
  };

  it("takes the history the browser keeps to its newest rows once as the chat stops covering the grid, and not under a selection", async () => {
    let bottoms = 0;
    let selecting = false;
    await draw(true);
    termRef.current = { cols: 100, rows: 30, hasSelection: () => selecting, scrollToBottom: () => { bottoms += 1; } } as unknown as GhosttyTerminal;
    expect(bottoms).toBe(0);
    await draw(false);
    expect(bottoms).toBe(1);
    await draw(false);
    expect(bottoms).toBe(1);
    selecting = true;
    await draw(true);
    await draw(false);
    expect(bottoms).toBe(1);
  });

  it("releases size and reattaches when switching to original width, then refits and resizes when returning to fit", async () => {
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
    reattaches = 0;
    fits = 0;
    termRef.current = { cols: 45, rows: 30, options: {}, hasSelection: () => false, scrollToBottom: () => {} } as unknown as GhosttyTerminal;
    await draw(false, false);
    const from = FakeSocket.last.sent.length;
    await draw(false, true);
    expect(reattaches).toBe(1);
    expect(FakeSocket.last.sent.slice(from).map((frame) => frame.type)).toEqual(["release-size", "detach"]);
    client.attach(PANE, 120, 30, true, true);
    const fitsBeforeReturn = fits;
    const beforeFit = FakeSocket.last.sent.length;
    await draw(false, false);
    expect(fits - fitsBeforeReturn).toBe(1);
    expect(FakeSocket.last.sent.slice(beforeFit)).toEqual([{ type: "resize", pane_id: PANE, cols: 45, rows: 30 }]);
  });

  it("refits and resizes the terminal live when terminalLineHeight changes without refitting when unchanged", async () => {
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
    fits = 0;
    const options = { fontSize: 13, fontFamily: "monospace", lineHeight: 1.1 };
    termRef.current = { cols: 80, rows: 24, options, hasSelection: () => false, scrollToBottom: () => {} } as unknown as GhosttyTerminal;
    await draw(false, false, 1.1);
    // Initial font family settled to stack, now stabilize and check subsequent line-height changes
    const fitsAt11 = fits;
    const sentAt11 = FakeSocket.last.sent.length;
    await draw(false, false, 1.1);
    expect(fits).toBe(fitsAt11);
    expect(FakeSocket.last.sent.length).toBe(sentAt11);

    await draw(false, false, 1.3);
    expect(options.lineHeight).toBe(1.3);
    expect(fits).toBe(fitsAt11 + 1);
    expect(FakeSocket.last.sent.slice(sentAt11)).toEqual([{ type: "resize", pane_id: PANE, cols: 80, rows: 24 }]);

    const sentAt13 = FakeSocket.last.sent.length;
    await draw(false, false, 1.0);
    expect(options.lineHeight).toBe(1);
    expect(fits).toBe(fitsAt11 + 2);
    expect(FakeSocket.last.sent.slice(sentAt13)).toEqual([{ type: "resize", pane_id: PANE, cols: 80, rows: 24 }]);
  });
});
