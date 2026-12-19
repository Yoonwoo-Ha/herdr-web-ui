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
  function Probe({ chatView = false, keepWidth = false }: { chatView?: boolean; keepWidth?: boolean }) {
    const keepWidthRef = ref(keepWidth);
    const deps: TerminalRefitsDeps = {
      activeRef: ref(false), autoSelected: false, baseFontRef: ref(13), pinchingRef: ref(false), fontSettledRef: ref(fontSettled()),
      chatView, chatViewRef: ref(chatView), coarseRef: ref(false), findOpenRef: ref(false),
      fitRef: ref({ fit: () => { fits += 1; }, proposeDimensions: () => undefined } as unknown as NonNullable<TerminalRefitsDeps["fitRef"]["current"]>),
      fittedRef: ref(() => {}),
      fixedGridRef: ref(false), follow: false, keepWidth, keepWidthRef, reattachRef: ref(() => { reattaches += 1; }), retireOutputRef: ref(() => {}),
      followCursorRef: ref(() => {}), keyboardHoldsRef: ref(() => false),
      observeRef: ref(false), colors: COLORS, paneRef: ref(PANE), peekRef: ref(null),
      sharedGridRef: ref(null), shown: true, sizesPty: () => !keepWidthRef.current, socketRef: ref(client), termRef, terminalFontFamily: "", terminalFontSize: 13,
    };
    useTerminalRefits(deps);
    return null;
  }
  const draw = async (chatView = false, keepWidth = false): Promise<void> => {
    await page.render(createElement(Probe, { chatView, keepWidth }));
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
});
