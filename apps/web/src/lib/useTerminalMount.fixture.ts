/**
 * A mounted pane terminal for the useTerminalMount tests: the hook on a happy-dom page, its PC connection on a fake
 * WebSocket, and the layout boxes happy-dom does not compute. Call terminalMountHarness() inside a describe: it opens
 * and closes the page around each test.
 */
import { TestClock } from "../../../../packages/protocol/time.test-helpers.ts";
import { SocketListeners } from "./socketListeners.fixture.ts";
import { afterEach, beforeEach, spyOn } from "bun:test";
import { act, createElement, type ReactNode, type RefObject } from "react";
import { EMPTY_DRAFT } from "./draft.ts";
import type { GhosttyFit, GhosttyTerminal } from "./ghostty/terminal.ts";
import { FrameGate } from "./inputRow.ts";
import { NO_STICKY_MODIFIERS } from "./keys.ts";
import { MachineSessionRegistry } from "./machineSession.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { hyperlinkFilter } from "./terminalFileLinks.ts";
import { useTerminalMount, type TerminalMountDeps } from "./useTerminalMount.ts";

export class FakeSocket extends SocketListeners {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  readonly sent: { type: string; [key: string]: unknown }[] = [];
  constructor(readonly url: string) { super(); FakeSocket.all.push(this); }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.readyState = FakeSocket.CLOSED; }
  /** the connection lost under the page: closed, with the close event the browser gives */
  lose(): void {
    this.readyState = FakeSocket.CLOSED;
    for (const listener of this.listeners.get("close") ?? []) listener({ code: 1006 });
  }
  open(): void {
    this.readyState = FakeSocket.OPEN;
    for (const listener of this.listeners.get("open") ?? []) listener({});
  }
  receive(message: unknown): void {
    const data = JSON.stringify(message);
    for (const listener of this.listeners.get("message") ?? []) listener({ data });
  }
}

export const PANE = "w1:p1";
const COLORS = { background: "#000000", foreground: "#ffffff", cursor: "#ffffff", selectionBackground: "#333333" };

export interface LayoutBox {
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  scrollTop: number;
  scrollLeft: number;
}

export function attachBox(el: HTMLElement, box: LayoutBox): void {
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

export function attachScreenMetrics(screen: HTMLElement, dims: { offsetLeft: number; offsetTop: number; offsetWidth: number; offsetHeight: number }): void {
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

export function dispatchTouch(target: EventTarget, type: "touchstart" | "touchmove" | "touchend", clientX: number, clientY: number, timeStamp = 100): void {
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

export function terminalMountHarness() {
  let page: Page;
  let sessions: MachineSessionRegistry;
  let fetchSpy: ReturnType<typeof spyOn> | null = null;
  let rafQueue: FrameRequestCallback[] = [];
  let narrowViewport = false;
  let resizeObservers: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];

  // Only the selected page timers follow this clock. Ghostty's own write queue runs on real tasks.
  function holdTimers(held: (delay: number) => boolean, start = 0) {
    const clock = new TestClock(start);
    const { window } = page;
    const schedule = window.setTimeout.bind(window);
    const cancel = window.clearTimeout.bind(window);
    Object.defineProperties(window, {
      setTimeout: { configurable: true, writable: true, value: (run: () => void, ms?: number) =>
        ms !== undefined && held(ms) ? -clock.timers.setTimeout(run, ms) : schedule(run, ms) },
      clearTimeout: { configurable: true, writable: true, value: (id: Parameters<typeof cancel>[0]) => {
        if (typeof id === "number" && id < 0 && clock.tasks.delete(-id)) return;
        cancel(id);
      } },
    });
    return clock;
  }

  const flushRaf = (): void => {
    const callbacks = rafQueue.splice(0);
    for (const cb of callbacks) cb(performance.now());
  };

  const triggerResize = (target: Element): void => {
    for (const observer of resizeObservers) {
      if (observer.targets.has(target)) observer.callback([] as ResizeObserverEntry[], observer as unknown as ResizeObserver);
    }
  };

  beforeEach(() => {
    FakeSocket.all = [];
    rafQueue = [];
    narrowViewport = false;
    resizeObservers = [];
    page = openPage();
    sessions = new MachineSessionRegistry();
    const raf = (cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length; };
    const caf = () => {};
    class TrackedResizeObserver {
      readonly targets = new Set<Element>();
      constructor(readonly callback: ResizeObserverCallback) { resizeObservers.push(this); }
      observe(target: Element): void { this.targets.add(target); }
      unobserve(target: Element): void { this.targets.delete(target); }
      disconnect(): void { this.targets.clear(); }
    }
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
    page.setGlobals({
      WebSocket: FakeSocket,
      requestAnimationFrame: raf,
      cancelAnimationFrame: caf,
      localStorage: page.window.localStorage,
      sessionStorage: page.window.sessionStorage,
      HTMLDivElement: page.window.HTMLDivElement,
      HTMLInputElement: page.window.HTMLInputElement,
      HTMLTextAreaElement: page.window.HTMLTextAreaElement,
      Event: page.window.Event,
      CustomEvent: page.window.CustomEvent,
      KeyboardEvent: page.window.KeyboardEvent,
      MouseEvent: page.window.MouseEvent,
      PointerEvent: page.window.PointerEvent,
      WheelEvent: page.window.WheelEvent,
      InputEvent: page.window.InputEvent,
      CompositionEvent: page.window.CompositionEvent,
      ResizeObserver: TrackedResizeObserver,
    });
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
  });

  const ref = <T,>(current: T): RefObject<T> => ({ current });
  const noop = (): void => {};

  async function mountTerminal(options: {
    fixed?: boolean;
    follow?: boolean;
    keepWidth?: boolean;
    mirrorWrap?: boolean;
    coarse?: boolean;
    narrow?: boolean;
    terminalHistory?: boolean;
    cols?: number;
    rows?: number;
    hostBox?: Partial<LayoutBox>;
    screenOffsetLeft?: number;
    screenOffsetTop?: number;
    /** what a test reads or drives in place of the defaults (setters to record, refs to set) */
    deps?: Partial<TerminalMountDeps>;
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
    const keepWidthRef = ref(options.keepWidth ?? false);
    const mirrorWrapRef = ref(options.mirrorWrap ?? false);
    const coarseRef = ref(options.coarse ?? false);
    const socketRef = ref<TerminalMountDeps["socketRef"]["current"]>(null);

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
      keepWidthRef,
      frameGateRef: ref(new FrameGate()),
      heldRef: ref(false),
      hostRef: ref(host),
      hyperlinksRef: ref(hyperlinkFilter()),
      keyboardHoldsRef: ref(() => false),
      keyboardToggleFocusRef: ref(false),
      leaveRef: ref(noop),
      typeAheadRef: ref(noop),
      emptyHistoryRef: ref(false),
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
      setResumeHeld: noop,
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
      scrollbackBytesRef: ref(10_000_000),
      predictiveEchoRef: ref({ mode: "off", underline: true }),
      shownRef: ref(true),
      sizesPty: () => !options.fixed && !options.follow && !keepWidthRef.current,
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
      reviewPaste: noop,
      watchingRef: ref(false),
      wheelStateRef: ref({ speed: 1, omoQuestion: false }),
      ...options.deps,
    };

    function Harness({ children }: { children?: ReactNode }) {
      useTerminalMount(deps);
      return children ?? null;
    }

    const renderWith = (children: ReactNode) => page.render(createElement(Harness, null, children));
    await renderWith(null);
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
      term.onResize(() => priv.fitEngine());
    }
    flushRaf();

    const receivePty = async (data: string): Promise<void> => {
      await act(async () => {
        ws.receive({ type: "pty-data", pane_id: PANE, data });
      });
      await new Promise<void>((resolve) => term.write("", resolve));
      flushRaf();
    };

    return { host, box, screen, term, ws, deps, followCursorRef, receivePty, cellW, cellH, screenOffsetLeft, renderWith };
  }

  return { mountTerminal, flushRaf, triggerResize, holdTimers, page: (): Page => page };
}
