import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement, type RefObject } from "react";
import { EMPTY_DRAFT } from "./draft.ts";
import type { GhosttyFit, GhosttyTerminal } from "./ghostty/terminal.ts";
import { FrameGate } from "./inputRow.ts";
import { NO_STICKY_MODIFIERS } from "./keys.ts";
import { MachineSessionRegistry } from "./machineSession.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { hyperlinkFilter } from "./terminalFileLinks.ts";
import { viewRows } from "./terminalScreen.ts";
import { useTerminalMount, type TerminalMountDeps } from "./useTerminalMount.ts";

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  readonly sent: { type: string; [key: string]: unknown }[] = [];
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.readyState = FakeSocket.CLOSED; }
  open(): void {
    this.readyState = FakeSocket.OPEN;
    for (const listener of this.listeners.get("open") ?? []) listener({});
  }
  receive(message: unknown): void {
    const data = JSON.stringify(message);
    for (const listener of this.listeners.get("message") ?? []) listener({ data });
  }
}

const PANE = "w1:p1";
const COLORS = { background: "#000000", foreground: "#ffffff", cursor: "#ffffff", selectionBackground: "#333333" };

interface LayoutBox {
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  scrollTop: number;
  scrollLeft: number;
}

function attachBox(el: HTMLElement, box: LayoutBox): void {
  Object.defineProperties(el, {
    clientWidth: { configurable: true, get: () => box.clientWidth },
    clientHeight: { configurable: true, get: () => box.clientHeight },
    scrollWidth: { configurable: true, get: () => box.scrollWidth },
    scrollHeight: { configurable: true, get: () => box.scrollHeight },
    scrollTop: {
      configurable: true,
      get: () => box.scrollTop,
      set: (value: number) => {
        const max = Math.max(0, box.scrollHeight - box.clientHeight);
        box.scrollTop = Math.max(0, Math.min(max, Number(value) || 0));
      },
    },
    scrollLeft: {
      configurable: true,
      get: () => box.scrollLeft,
      set: (value: number) => {
        const max = Math.max(0, box.scrollWidth - box.clientWidth);
        box.scrollLeft = Math.max(0, Math.min(max, Number(value) || 0));
      },
    },
  });
  Object.defineProperty(el, "scrollBy", {
    configurable: true,
    value: (x: number | ScrollToOptions, y = 0) => {
      const dx = typeof x === "number" ? x : (x.left ?? 0);
      const dy = typeof x === "number" ? y : (x.top ?? 0);
      el.scrollLeft = box.scrollLeft + dx;
      el.scrollTop = box.scrollTop + dy;
    },
  });
  Object.defineProperty(el, "scrollTo", {
    configurable: true,
    value: (x: number | ScrollToOptions, y?: number) => {
      if (typeof x === "number") {
        el.scrollLeft = x;
        if (y !== undefined) el.scrollTop = y;
      } else {
        if (x.left !== undefined) el.scrollLeft = x.left;
        if (x.top !== undefined) el.scrollTop = x.top;
      }
    },
  });
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: box.clientWidth, bottom: box.clientHeight, width: box.clientWidth, height: box.clientHeight, x: 0, y: 0, toJSON: () => ({}) }),
  });
}

function attachScreenMetrics(screen: HTMLElement, dims: { offsetLeft: number; offsetTop: number; offsetWidth: number; offsetHeight: number }): void {
  Object.defineProperties(screen, {
    offsetLeft: { configurable: true, get: () => dims.offsetLeft },
    offsetTop: { configurable: true, get: () => dims.offsetTop },
    offsetWidth: { configurable: true, get: () => dims.offsetWidth },
    offsetHeight: { configurable: true, get: () => dims.offsetHeight },
  });
  Object.defineProperty(screen, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: dims.offsetLeft, top: dims.offsetTop, right: dims.offsetLeft + dims.offsetWidth, bottom: dims.offsetTop + dims.offsetHeight, width: dims.offsetWidth, height: dims.offsetHeight, x: dims.offsetLeft, y: dims.offsetTop, toJSON: () => ({}) }),
  });
}

function dispatchTouch(target: EventTarget, type: "touchstart" | "touchmove" | "touchend", clientX: number, clientY: number, timeStamp = 100): void {
  const touch = { identifier: 1, clientX, clientY, target };
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    touches: typeof touch[];
    changedTouches: typeof touch[];
    timeStamp: number;
  };
  Object.defineProperties(event, {
    touches: { value: type === "touchend" ? [] : [touch] },
    changedTouches: { value: [touch] },
    timeStamp: { value: timeStamp },
  });
  target.dispatchEvent(event);
}

describe("useTerminalMount follow-cursor typing re-engagement (#3329)", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;
  let sessions: MachineSessionRegistry;
  let fetchSpy: ReturnType<typeof spyOn> | null = null;
  let rafQueue: FrameRequestCallback[] = [];
  let narrowViewport = false;

  const flushRaf = (): void => {
    const callbacks = rafQueue.splice(0);
    for (const cb of callbacks) cb(performance.now());
  };

  beforeEach(() => {
    FakeSocket.all = [];
    rafQueue = [];
    narrowViewport = false;
    page = openPage();
    sessions = new MachineSessionRegistry();
    const raf = (cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length; };
    const caf = () => {};
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: narrowViewport && query.includes("max-width: 768px"),
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: raf });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: caf });
    Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
    for (const [key, value] of Object.entries({
      WebSocket: FakeSocket,
      requestAnimationFrame: raf,
      cancelAnimationFrame: caf,
      localStorage: page.window.localStorage,
      sessionStorage: page.window.sessionStorage,
      HTMLElement: page.window.HTMLElement,
      HTMLDivElement: page.window.HTMLDivElement,
      HTMLInputElement: page.window.HTMLInputElement,
      HTMLTextAreaElement: page.window.HTMLTextAreaElement,
      Element: page.window.Element,
      Node: page.window.Node,
      Event: page.window.Event,
      CustomEvent: page.window.CustomEvent,
      KeyboardEvent: page.window.KeyboardEvent,
      MouseEvent: page.window.MouseEvent,
      PointerEvent: page.window.PointerEvent,
      WheelEvent: page.window.WheelEvent,
      InputEvent: page.window.InputEvent,
      CompositionEvent: page.window.CompositionEvent,
      ResizeObserver: page.window.ResizeObserver,
    })) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    const realFetch = globalThis.fetch;
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("file:")) return realFetch(input, init);
      return Promise.resolve(new Response(JSON.stringify({ commands: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    }) as typeof fetch);
  });

  afterEach(async () => {
    await page.render(null);
    sessions.closeAll();
    await page.close();
    fetchSpy?.mockRestore();
    fetchSpy = null;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    saved.clear();
  });

  const ref = <T,>(current: T): RefObject<T> => ({ current });
  const noop = (): void => {};

  async function mountTerminal(options: {
    fixed?: boolean;
    follow?: boolean;
    mirrorWrap?: boolean;
    coarse?: boolean;
    narrow?: boolean;
    terminalHistory?: boolean;
    cols?: number;
    rows?: number;
    hostBox?: Partial<LayoutBox>;
    screenOffsetLeft?: number;
    screenOffsetTop?: number;
  } = {}) {
    narrowViewport = options.narrow ?? false;
    const cols = options.cols ?? 120;
    const rows = options.rows ?? 30;
    const cellW = 8;
    const cellH = 16;
    const screenOffsetLeft = options.screenOffsetLeft ?? 8;
    const screenOffsetTop = options.screenOffsetTop ?? 8;
    const screenWidth = cols * cellW;
    const screenHeight = rows * cellH;
    const host = document.createElement("div");
    host.className = "pane-terminal";
    const box: LayoutBox = {
      clientWidth: options.hostBox?.clientWidth ?? 390,
      clientHeight: options.hostBox?.clientHeight ?? 320,
      scrollWidth: options.hostBox?.scrollWidth ?? (screenOffsetLeft + screenWidth + screenOffsetLeft),
      scrollHeight: options.hostBox?.scrollHeight ?? (screenOffsetTop + screenHeight),
      scrollTop: options.hostBox?.scrollTop ?? 0,
      scrollLeft: options.hostBox?.scrollLeft ?? 0,
    };
    attachBox(host, box);
    page.container.appendChild(host);

    const termRef = ref<GhosttyTerminal | null>(null);
    const followCursorRef = ref<() => void>(noop);
    const fixedGridRef = ref(options.fixed ?? false);
    const followRef = ref(options.follow ?? false);
    const mirrorWrapRef = ref(options.mirrorWrap ?? false);
    const coarseRef = ref(options.coarse ?? false);
    const socketRef = ref<TerminalMountDeps["socketRef"]["current"]>(null);

    function Harness() {
      const deps: TerminalMountDeps = {
        activeRef: ref(true),
        agentRef: ref(null),
        barKeyRef: ref(null),
        baseFontRef: ref(13),
        pinchingRef: ref(false),
        cachedRef: ref(false),
        watchedRef: ref(false),
        cachedReleaseRef: ref(false),
        cancelLeaveRef: ref(noop),
        cancelTouchRef: ref(noop),
        chatMountedRef: ref(false),
        chatOutputRef: ref(null),
        chatDeltaRef: ref(null),
        chatViewRef: ref(false),
        clearModifiers: noop,
        consumeModifiers: noop,
        clipboardTimerRef: ref(null),
        coarseRef,
        commitPendingText: noop,
        composingRef: ref(false),
        compositionCommitPendingRef: ref(false),
        deferAttachRef: ref(() => false),
        draftHeldForRef: ref(null),
        draftPaneRef: ref(null),
        endedRef: ref(false),
        findOpenRef: ref(false),
        fitRef: ref<GhosttyFit | null>(null),
        fittedRef: ref(noop),
        fixedGridRef,
        followCursorRef,
        followRef,
        frameGateRef: ref(new FrameGate()),
        heldRef: ref(false),
        hostRef: ref(host),
        hyperlinksRef: ref(hyperlinkFilter()),
        keyboardHoldsRef: ref(() => false),
        keyboardToggleFocusRef: ref(false),
        leaveRef: ref(noop),
        typeAheadRef: ref(noop),
        lineScroll: ref(null),
        machineId: "local",
        machineSessions: sessions,
        mirroredRef: ref(options.fixed ?? false),
        mirrorWrapRef,
        modifiersRef: ref(NO_STICKY_MODIFIERS),
        modifyOtherKeysRef: ref(0),
        noteClipboard: noop,
        observeRef: ref(false),
        onChatSuggestion: noop,
        onInputRowFrameRef: ref(noop),
        onRoleAckRef: ref(undefined),
        onServerMessageRef: ref(undefined),
        openFileRef: ref(null),
        openWebRef: ref(() => false),
        reuseExternalLinkTabRef: ref(false),
        osc52AllowedRef: ref(false),
        codexDragRef: ref(false),
        setTerminalHistory: noop,
        outputTargetRef: ref(JSON.stringify([PANE, null])),
        colors: COLORS,
        paneRef: ref(PANE),
        pendingEpochRef: ref(0),
        pendingScopeRef: ref(null),
        pendingSubmissionsRef: ref(new Set()),
        pinchBadgeRef: ref(null),
        pinchStatusRef: ref(null),
        presentationRef: ref(noop),
        presentedRef: ref(true),
        reassertIfStaleRef: ref(noop),
        reattachRef: ref(noop),
        redrawGreeting: noop,
        releaseAwayRef: ref(false),
        idleReleaseRef: ref(false),
        setIdleView: noop,
        releaseRef: ref(noop),
        releasedRef: ref(false),
        retireOutputRef: ref(noop),
        secretRef: ref(null),
        secretNowRef: ref(() => null),
        sessionRef: ref(null),
        setChatInvalidation: noop,
        setChatRefresh: noop,
        setChatSent: noop,
        setComposing: noop,
        setConnected: noop,
        setConnectedBefore: noop,
        setConversationPushes: noop,
        setDraft: () => EMPTY_DRAFT,
        setEnded: noop,
        setHeld: noop,
        setInputError: noop,
        setInputReady: noop,
        setObserving: noop,
        setOutputError: noop,
        setOutputReady: noop,
        setParsedTarget: noop,
        setReleased: noop,
        setSecret: noop,
        setSelectionQuote: noop,
        setTouchHandles: noop,
        touchHandleDragRef: ref(null),
        captureNativeSelectTextRef: ref(null),
        setTerminal: noop,
        setUnsupported: noop,
        setWatching: noop,
        setViewHeld: noop,
        sharedGridRef: ref({ cols, rows }),
        shortcutSettings: ref({}),
        shownRef: ref(true),
        sizesPty: () => !options.fixed && !options.follow,
        socketRef,
        stackRef: ref(null),
        stalledRef: ref(false),
        stopKeyRef: ref(null),
        submitRetention: null,
        syncNativeScrollRef: ref(noop),
        t: (text) => text,
        tRef: ref((text: string) => text),
        termRef,
        terminalFontSize: 13,
        updateSettings: noop,
        uploadFileRef: ref(async () => ""),
        attachFilesRef: ref(noop),
        gridPasteRef: ref(() => false),
        watchingRef: ref(false),
        wheelStateRef: ref({ speed: 1, omoQuestion: false }),
      };
      useTerminalMount(deps);
      return null;
    }

    await page.render(createElement(Harness));
    const term = termRef.current!;
    const ws = FakeSocket.all.at(-1)!;
    term.element!.style.paddingLeft = `${screenOffsetLeft}px`;
    term.element!.style.paddingRight = `${screenOffsetLeft}px`;
    const screen = term.element!.querySelector<HTMLElement>(".xterm-screen")!;
    attachScreenMetrics(screen, { offsetLeft: screenOffsetLeft, offsetTop: screenOffsetTop, offsetWidth: screenWidth, offsetHeight: screenHeight });

    await act(async () => {
      ws.open();
      if (options.terminalHistory) {
        ws.receive({ type: "features", features: ["terminal-history", "input-receipt"] });
      } else {
        ws.receive({ type: "features", features: ["input-receipt"] });
      }
      socketRef.current!.attach(PANE, cols, rows);
      ws.receive({ type: "input-ready", pane_id: PANE, ready: true });
      if (options.fixed) {
        ws.receive({ type: "pane-geometry", pane_id: PANE, cols, rows, fixed: true });
      } else {
        term.resize(cols, rows);
      }
    });

    // Wait for GhosttyVt WASM startup and ensure cell dimensions are populated in happy-dom (no canvas).
    await new Promise<void>((resolve) => term.write("", resolve));
    const priv = term as unknown as {
      dims: { cell: { width: number; height: number }; device: { width: number; height: number }; grid: { width: number; height: number } } | null;
      fitEngine(): void;
    };
    if (!priv.dims) {
      priv.dims = {
        cell: { width: cellW, height: cellH },
        device: { width: cellW, height: cellH },
        grid: { width: screenWidth, height: screenHeight },
      };
      priv.fitEngine();
    }
    flushRaf();

    const receivePty = async (data: string): Promise<void> => {
      await act(async () => {
        ws.receive({ type: "pty-data", pane_id: PANE, data });
      });
      await new Promise<void>((resolve) => term.write("", resolve));
      flushRaf();
    };

    return { host, box, screen, term, ws, followCursorRef, receivePty, cellW, cellH, screenOffsetLeft };
  }

  it("preserves manual horizontal scrollLeft during typing and IME composition while re-engaging vertical scrollTop (#1534)", async () => {
    const { host, term, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 30 });

    // Place cursor off-right on row 25 (col 100) so host.scrollTop > 0 and cursorX is past the 390px viewport.
    await receivePty("\x1b[26;1H" + "P".repeat(100));
    expect(viewRows(term).cursorX).toBe(100);
    const trackedTop = host.scrollTop;
    expect(trackedTop).toBeGreaterThan(0);
    expect(host.scrollLeft).toBe(0);

    // Typing at any manual horizontal pan preserves host.scrollLeft (matching windows-terminal-browser-qa.ts).
    for (const left of [0, 70, 200, 0]) {
      host.scrollLeft = left;
      term.input("x");
      expect(host.scrollLeft).toBe(left);
      await receivePty("x");
      expect(host.scrollLeft).toBe(left);
    }

    // Pan vertically up while holding a manual horizontal pan of 70px.
    host.scrollLeft = 70;
    dispatchTouch(host, "touchstart", 200, 200, 100);
    dispatchTouch(host, "touchmove", 200, 500, 120);
    dispatchTouch(host, "touchend", 200, 500, 140);
    expect(host.scrollTop).toBe(0);
    expect(host.scrollLeft).toBe(70);

    // Typing snaps vertical scrollTop back to the cursor row while leaving horizontal scrollLeft untouched.
    term.input("y");
    expect(host.scrollTop).toBe(trackedTop);
    expect(host.scrollLeft).toBe(70);

    // Pan vertically up again; IME compositionstart also re-engages vertical scrollTop and preserves scrollLeft.
    dispatchTouch(host, "touchstart", 200, 200, 200);
    dispatchTouch(host, "touchmove", 200, 500, 220);
    dispatchTouch(host, "touchend", 200, 500, 240);
    expect(host.scrollTop).toBe(0);
    expect(host.scrollLeft).toBe(70);

    term.textarea!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(host.scrollTop).toBe(trackedTop);
    expect(host.scrollLeft).toBe(70);
  });

  it("re-engages vertical follow-cursor on genuine typing after manual pan, while leaving mouse, focus and automatic reply sequences untouched", async () => {
    const { host, term, ws, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 50 });

    // Place cursor near the bottom on row 25 so host.scrollTop > 0.
    await receivePty("\x1b[26;1H$ ");
    expect(host.scrollTop).toBeGreaterThan(0);
    const trackedTop = host.scrollTop;

    // Manually pan up to row 0 via touch drag (sets panned = true).
    dispatchTouch(host, "touchstart", 200, 200, 100);
    dispatchTouch(host, "touchmove", 200, 500, 120);
    dispatchTouch(host, "touchend", 200, 500, 140);
    expect(host.scrollTop).toBe(0);

    // Output while panned must NOT snap the view back.
    await receivePty("y");
    expect(host.scrollTop).toBe(0);

    // Focus reports (\x1b[I / \x1b[O) must NOT reset panned.
    await receivePty("\x1b[?1004h");
    term.textarea!.dispatchEvent(new Event("focus"));
    term.textarea!.dispatchEvent(new Event("blur"));
    term.input("\x1b[I");
    term.input("\x1b[O");
    expect(host.scrollTop).toBe(0);

    // SGR and X10 mouse reports (wheel, click) must NOT reset panned.
    await receivePty("\x1b[?1000;1006h");
    term.element!.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -1, deltaMode: 1, clientX: 40, clientY: 40 }));
    term.element!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 40, clientY: 40 }));
    term.input("\x1b[<64;5;5M");
    term.input("\x1b[M !#");
    expect(host.scrollTop).toBe(0);

    // Automatic terminal reply (DA1 query \x1b[c answered via reply()) must NOT reset panned.
    await receivePty("\x1b[c");
    expect(host.scrollTop).toBe(0);

    // Genuine typed input MUST clear panned and immediately snap scrollTop back to the cursor.
    const sentBefore = ws.sent.length;
    term.input("z");
    expect(ws.sent.slice(sentBefore).some((frame) => frame.type === "input" && frame.text === "z")).toBe(true);
    expect(host.scrollTop).toBe(trackedTop);

    // Subsequent echoed output moving cursor down to row 28 continues following vertically (panned stayed false).
    await receivePty("\r\n\r\n\r\nnext");
    expect(host.scrollTop).toBeGreaterThan(trackedTop);
  });

  it("re-engages vertical follow-cursor when IME composition starts after a manual pan", async () => {
    const { host, term, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 30 });

    await receivePty("\x1b[26;1H$ ");
    const trackedTop = host.scrollTop;
    expect(trackedTop).toBeGreaterThan(0);

    dispatchTouch(host, "touchstart", 200, 200, 100);
    dispatchTouch(host, "touchmove", 200, 500, 120);
    dispatchTouch(host, "touchend", 200, 500, 140);
    expect(host.scrollTop).toBe(0);

    // Starting IME composition (e.g. Gboard predictive word or Korean syllable) immediately returns to the cursor row.
    term.textarea!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(host.scrollTop).toBe(trackedTop);
  });

  it("re-engages folded view follow-cursor on typing after panning, while ignoring focus reports", async () => {
    const { host, box, term, followCursorRef, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: true, cols: 120, rows: 20 });

    // Enable folded layout and assign vertical offsets to the folded rows so cursorBottom > clientHeight.
    followCursorRef.current();
    const foldView = host.querySelector<HTMLElement>(".terminal-fold");
    expect(foldView).not.toBeNull();
    Object.defineProperty(foldView!, "offsetTop", { configurable: true, get: () => 0 });
    const foldRows = [...foldView!.querySelectorAll<HTMLElement>(".terminal-fold-row")];
    expect(foldRows.length).toBe(20);
    for (const [index, rowEl] of foldRows.entries()) {
      Object.defineProperties(rowEl, {
        offsetTop: { configurable: true, get: () => index * 32 },
        offsetHeight: { configurable: true, get: () => 32 },
      });
    }
    box.scrollHeight = 20 * 32;

    await receivePty("\x1b[19;1Hprompt$ ");
    const expectedTop = 19 * 32 - host.clientHeight;
    expect(host.scrollTop).toBe(expectedTop);

    // Pan up to row 0 (panned = true).
    dispatchTouch(host, "touchstart", 100, 100, 100);
    dispatchTouch(host, "touchmove", 100, 500, 120);
    dispatchTouch(host, "touchend", 100, 500, 140);
    expect(host.scrollTop).toBe(0);

    // Focus report leaves folded view panned at top.
    term.input("\x1b[I");
    expect(host.scrollTop).toBe(0);

    // Genuine typed key returns folded view straight to the cursor row.
    term.input("a");
    expect(host.scrollTop).toBe(expectedTop);
  });

  it("scrolls the native mobile scroller back to bottom on typing and IME composition while leaving focus and DA replies scrolled up", async () => {
    const { term, receivePty } = await mountTerminal({
      fixed: false,
      mirrorWrap: false,
      coarse: true,
      narrow: true,
      terminalHistory: true,
      cols: 40,
      rows: 10,
      hostBox: { clientWidth: 390, clientHeight: 160, scrollWidth: 390, scrollHeight: 160 },
      screenOffsetLeft: 0,
      screenOffsetTop: 0,
    });

    expect(term.nativeScrollActive).toBe(true);
    const scroller = term.element!.querySelector<HTMLElement>(".ghostty-text")!;
    const scrollerBox: LayoutBox = { clientWidth: 320, clientHeight: 160, scrollWidth: 320, scrollHeight: 160, scrollTop: 0, scrollLeft: 0 };
    Object.defineProperties(scroller, {
      clientWidth: { configurable: true, get: () => scrollerBox.clientWidth },
      clientHeight: { configurable: true, get: () => scrollerBox.clientHeight },
      scrollWidth: { configurable: true, get: () => scrollerBox.scrollWidth },
      scrollHeight: {
        configurable: true,
        get: () => {
          const spacer = scroller.querySelector<HTMLElement>(".ghostty-scroll-spacer");
          return Math.max(scrollerBox.clientHeight, Number.parseFloat(spacer?.style.height || "0") || scrollerBox.scrollHeight);
        },
      },
      scrollTop: {
        configurable: true,
        get: () => scrollerBox.scrollTop,
        set: (value: number) => {
          const max = Math.max(0, scroller.scrollHeight - scrollerBox.clientHeight);
          scrollerBox.scrollTop = Math.max(0, Math.min(max, Number(value) || 0));
        },
      },
    });
    Object.defineProperty(scroller, "scrollTo", {
      configurable: true,
      value: (opts: ScrollToOptions | number, y?: number) => {
        scroller.scrollTop = typeof opts === "number" ? (y ?? 0) : (opts.top ?? scroller.scrollTop);
      },
    });

    // Write 50 lines so scrollback accumulates and native scroller pins at bottom.
    await receivePty(Array.from({ length: 50 }, (_, i) => `line-${i}`).join("\r\n"));
    const maxScrollTop = scroller.scrollHeight - scroller.clientHeight;
    expect(maxScrollTop).toBeGreaterThan(300);
    expect(scroller.scrollTop).toBe(maxScrollTop);

    // User scrolls up into history in native scroller.
    scroller.scrollTop = 100;
    scroller.dispatchEvent(new Event("scroll"));
    expect(viewRows(term).viewportY).toBeLessThan(viewRows(term).baseY);

    // Focus report and DA query must NOT pull the native scroller back to bottom.
    await receivePty("\x1b[?1004h");
    term.textarea!.dispatchEvent(new Event("focus"));
    term.textarea!.dispatchEvent(new Event("blur"));
    await receivePty("\x1b[c");
    expect(viewRows(term).viewportY).toBeLessThan(viewRows(term).baseY);
    expect(scroller.scrollTop).toBeLessThan(maxScrollTop);

    // Genuine typing snaps native scroller straight back to bottom.
    term.input("a");
    flushRaf();
    flushRaf();
    expect(viewRows(term).viewportY).toBe(viewRows(term).baseY);
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);

    // Scroll up again and verify IME compositionstart also returns native scroller to bottom.
    scroller.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    scroller.scrollTop = 100;
    scroller.dispatchEvent(new Event("scroll"));
    expect(viewRows(term).viewportY).toBeLessThan(viewRows(term).baseY);
    term.textarea!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    flushRaf();
    flushRaf();
    expect(viewRows(term).viewportY).toBe(viewRows(term).baseY);
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
  });
});
