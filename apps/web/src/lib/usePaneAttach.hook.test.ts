import { SocketListeners } from "./socketListeners.fixture.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createElement, type RefObject } from "react";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import { fontSettled } from "./fontFamily.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { usePaneAttach, type PaneAttachDeps } from "./usePaneAttach.ts";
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

const BEFORE = "w1:p1";
const AFTER = "w1:p2";
const COLORS = {} as TerminalRefitsDeps["colors"];

describe("usePaneAttach", () => {
  let savedSocket: PropertyDescriptor | undefined;
  let page: Page;
  let client: HerdrSocket;
  let socket: FakeSocket;
  const termRef: RefObject<GhosttyTerminal | null> = { current: null };
  const paneRef: RefObject<string | null> = { current: BEFORE };
  const releasedRef: RefObject<boolean> = { current: false };
  const cachedRef: RefObject<boolean> = { current: false };
  let presentations = 0;
  const presentationRef: RefObject<() => void> = { current: () => { presentations += 1; } };
  const scrollbackBytesRef: RefObject<number> = { current: 10_000_000 };

  beforeEach(() => {
    releasedRef.current = false;
    cachedRef.current = false;
    presentations = 0;
    page = openPage();
    savedSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: FakeSocket });
    // the page in use: an attach sizes the pty unless it says keep_size
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
    termRef.current = null;
    client = new HerdrSocket("ws://test/ws");
    client.connect();
    socket = FakeSocket.last;
    socket.open();
    client.attach(BEFORE, 100, 30);
  });

  afterEach(async () => {
    await page.render(null);
    client.close();
    await page.close();
    if (savedSocket) Object.defineProperty(globalThis, "WebSocket", savedSocket);
    else Reflect.deleteProperty(globalThis, "WebSocket");
  });

  const ref = <T,>(current: T): RefObject<T> => ({ current });
  const nothing = (): void => {};
  const settled = fontSettled();
  settled.settle();
  function Probe({ paneId, mirrored = false, presented = false, cached = false, keepWidth = false }: { paneId: string; mirrored?: boolean | null; presented?: boolean; cached?: boolean; keepWidth?: boolean }) {
    paneRef.current = paneId;
    const keepWidthRef = ref(keepWidth);
    const shared = { activeRef: ref(false), autoSelected: false, coarseRef: ref(false), findOpenRef: ref(false), fitRef: ref(null), fittedRef: ref(nothing), fixedGridRef: ref(false), followCursorRef: ref(nothing), keyboardHoldsRef: ref(() => false), observeRef: ref(false), sharedGridRef: ref(null), socketRef: ref(client), termRef, chatViewRef: ref(false), fontSettledRef: ref(settled) };
    useTerminalRefits({
      ...shared, baseFontRef: ref(13), pinchingRef: ref(false), chatView: false, follow: false, keepWidth, keepWidthRef,
      colors: COLORS, paneRef, peekRef: ref(null), shown: true, sizesPty: () => !keepWidthRef.current, terminalFontFamily: "", terminalFontSize: 13,
    });
    const attach: PaneAttachDeps = {
      ...shared, cached, watched: false, deferAttachRef: ref(() => false), draftPaneRef: ref(null), frameGateRef: ref({ reset: nothing }),
      hyperlinksRef: ref({ reset: nothing }), hostRef: ref(null), machineId: "local", mirrored, modifyOtherKeysRef: ref(0), paneId, pending: [], presented,
      presentationRef, releaseRef: ref(nothing), releasedRef, retireOutputRef: ref(nothing), secretRef: ref(null), setDraft: nothing,
      setComposing: nothing, setEnded: nothing, setHeld: nothing, setInputError: nothing, setInputReady: nothing, setOutputError: nothing, setOutputReady: nothing,
      setReleased: nothing, setSecret: nothing, setUnsupported: nothing, setWatching: nothing, stalledRef: ref(false), terminalId: null, cancelLeaveRef: ref(nothing),
      cachedRef, watchingRef: ref(false), followRef: ref(false), keepWidthRef, leaveRef: ref(nothing), shownRef: ref(true), typeAheadRef: ref(nothing), scrollbackBytesRef,
    };
    usePaneAttach(attach);
    return null;
  }
  const draw = async (props: { paneId: string; mirrored?: boolean | null; presented?: boolean; cached?: boolean; keepWidth?: boolean }): Promise<void> => {
    await page.render(createElement(Probe, props));
  };
  const sizing = (from: number) => socket.sent.slice(from).filter((frame) => ["attach", "resize", "release-size"].includes(frame.type));
  const layOut = (): void => { termRef.current = { cols: 100, rows: 30, options: {}, reset: nothing } as unknown as GhosttyTerminal; };

  it("attaches a pane that comes to the slot sizing the pty", async () => {
    await draw({ paneId: BEFORE });
    layOut();
    const from = socket.sent.length;
    await draw({ paneId: AFTER });
    expect(sizing(from)).toEqual([{ type: "attach", pane_id: AFTER, cols: 100, rows: 30, flow_control: "ack", compress: "zstd", receipt_resume_id: expect.any(String), windows_fit: true }]);
  });

  it("attaches with keep_size when keeping the PC's original terminal width", async () => {
    await draw({ paneId: BEFORE, keepWidth: true });
    layOut();
    const from = socket.sent.length;
    await draw({ paneId: AFTER, keepWidth: true });
    expect(sizing(from)).toEqual([{ type: "attach", pane_id: AFTER, cols: 100, rows: 30, flow_control: "ack", compress: "zstd", keep_size: true, receipt_resume_id: expect.any(String), windows_fit: true }]);
  });

  it("gives a pane that comes to the slot this device's scrollback as it is now, and none to a terminal that keeps none", async () => {
    await draw({ paneId: BEFORE });
    termRef.current = { cols: 100, rows: 30, options: { scrollback: 10_000_000 }, reset: nothing } as unknown as GhosttyTerminal;
    scrollbackBytesRef.current = 2_000_000;
    await draw({ paneId: AFTER });
    const kept = termRef.current.options.scrollback;
    termRef.current = { cols: 100, rows: 30, options: { scrollback: 0 }, reset: nothing } as unknown as GhosttyTerminal;
    await draw({ paneId: BEFORE });
    expect([kept, termRef.current.options.scrollback]).toEqual([2_000_000, 0]);
    scrollbackBytesRef.current = 10_000_000;
  });

  describe("how the pane is presented", () => {
    const shown = { paneId: BEFORE, presented: true };

    it("is not decided again for a pane in use that only learns whether herdr can attach", async () => {
      await draw({ ...shown, mirrored: null });
      expect(presentations).toBe(1);
      await draw({ ...shown, mirrored: false });
      await draw({ ...shown, mirrored: true });
      expect(presentations).toBe(1);
    });

    it("is decided again when a pane that let go of its size, or a cached one, learns it", async () => {
      await draw({ ...shown, mirrored: null });
      releasedRef.current = true;
      await draw({ ...shown, mirrored: false });
      expect(presentations).toBe(2);
      releasedRef.current = false;
      cachedRef.current = true;
      await draw({ ...shown, mirrored: true });
      expect(presentations).toBe(3);
    });

    it("is decided once when the pane is presented, put in the cache or taken out, with or without that answer in the same render", async () => {
      await draw({ paneId: BEFORE, presented: false, mirrored: null });
      await draw({ ...shown, mirrored: false });
      expect(presentations).toBe(2);
      await draw({ ...shown, mirrored: false, cached: true });
      expect(presentations).toBe(3);
      await draw({ ...shown, mirrored: null, cached: false });
      expect(presentations).toBe(4);
      await draw({ ...shown, mirrored: null, cached: false });
      expect(presentations).toBe(4);
    });
  });
});
