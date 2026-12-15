import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement, type RefObject } from "react";
import { EMPTY_DRAFT } from "./draft.ts";
import { proposeGrid } from "./ghostty/cellMetrics.ts";
import type { GhosttyFit, GhosttyTerminal } from "./ghostty/terminal.ts";
import { FrameGate } from "./inputRow.ts";
import { keyboardUp } from "./keyboard.ts";
import { keyboardControl } from "./keyboardControl.ts";
import { NO_STICKY_MODIFIERS } from "./keys.ts";
import { MachineSessionRegistry } from "./machineSession.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { RESIZE_SETTLE_MS } from "./paneTerminalShared.ts";
import { hyperlinkFilter } from "./terminalFileLinks.ts";
import { viewRows } from "./terminalScreen.ts";
import { attachBox, attachScreenMetrics, FakeSocket, PANE, type LayoutBox } from "./useTerminalMount.fixture.ts";
import { useTerminalMount, type TerminalMountDeps } from "./useTerminalMount.ts";

const COLORS = { background: "#000000", foreground: "#ffffff", cursor: "#ffffff", selectionBackground: "#333333" };

interface NativeImeWindow extends Window {
  __ovisNativeIme?: number;
}

describe("late Android native IME signals re-run the terminal resize path (#3328, #3329)", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;
  let sessions: MachineSessionRegistry;
  let fetchSpy: { mockRestore(): void } | null = null;
  let rafQueue: FrameRequestCallback[] = [];
  let resizeObservers: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];
  let pendingResizeTimers = new Map<number, () => void>();
  let nextTimerId = 10_000;
  let vv: { width: number; height: number; dispatchEvent(event: Event): boolean };

  const flushRaf = (): void => {
    const callbacks = rafQueue.splice(0);
    for (const cb of callbacks) cb(performance.now());
  };

  const triggerResize = (target: Element): void => {
    for (const observer of resizeObservers) {
      if (observer.targets.has(target)) observer.callback([] as ResizeObserverEntry[], observer as unknown as ResizeObserver);
    }
  };

  const flushResizeTimers = (): void => {
    const callbacks = [...pendingResizeTimers.values()];
    pendingResizeTimers.clear();
    for (const cb of callbacks) cb();
  };

  const sendNativeIme = (dp: number): void => {
    (window as NativeImeWindow).__ovisNativeIme = dp;
    window.dispatchEvent(new CustomEvent("ovis-native-ime", { detail: dp }));
  };

  beforeAll(async () => {
    page = openPage();
    const raf = (cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length; };
    const caf = () => {};
    class TrackedResizeObserver {
      readonly targets = new Set<Element>();
      constructor(readonly callback: ResizeObserverCallback) { resizeObservers.push(this); }
      observe(target: Element): void { this.targets.add(target); }
      unobserve(target: Element): void { this.targets.delete(target); }
      disconnect(): void { this.targets.clear(); }
    }
    class MockOffscreenCanvas {
      getContext() {
        return {
          measureText: () => ({ width: 8, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
        };
      }
    }

    const origSetTimeout = page.window.setTimeout.bind(page.window) as unknown as (handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => number;
    const origClearTimeout = page.window.clearTimeout.bind(page.window) as unknown as (id?: number) => void;
    Object.defineProperty(page.window, "setTimeout", {
      configurable: true,
      value: (handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
        if (typeof handler === "function" && delay === RESIZE_SETTLE_MS) {
          const id = nextTimerId++;
          pendingResizeTimers.set(id, () => handler(...args));
          return id;
        }
        return origSetTimeout(handler, delay, ...args);
      },
    });
    Object.defineProperty(page.window, "clearTimeout", {
      configurable: true,
      value: (id?: number) => {
        if (typeof id === "number" && pendingResizeTimers.delete(id)) return;
        origClearTimeout(id);
      },
    });

    vv = Object.assign(new page.window.EventTarget(), { width: 412, height: 866 }) as unknown as typeof vv;
    Object.defineProperties(page.window, {
      visualViewport: { value: vv, configurable: true },
      innerHeight: { get: () => Math.round(vv.height), configurable: true },
      innerWidth: { value: 412, configurable: true },
      matchMedia: {
        configurable: true,
        value: (query: string) => Object.assign(new page.window.EventTarget(), {
          matches: query.includes("coarse") || query.includes("max-width: 768px"),
          media: query,
        }),
      },
      requestAnimationFrame: { configurable: true, value: raf },
      cancelAnimationFrame: { configurable: true, value: caf },
    });
    Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
    Object.defineProperty(page.window.document.documentElement, "clientWidth", { value: 412, configurable: true });

    const root = page.window.document.documentElement;
    const origAppend = root.append.bind(root) as (...nodes: unknown[]) => void;
    let largeRulerAttached = false;
    Object.defineProperty(root, "append", {
      configurable: true,
      value: (...nodes: unknown[]) => {
        if (!largeRulerAttached && nodes[0] && typeof nodes[0] !== "string") {
          largeRulerAttached = true;
          const ruler = nodes[0] as { getBoundingClientRect: () => unknown };
          ruler.getBoundingClientRect = () => new page.window.DOMRect(0, 0, 0, vv.height);
        }
        origAppend(...nodes);
      },
    });

    for (const [key, value] of Object.entries({
      WebSocket: FakeSocket,
      OffscreenCanvas: MockOffscreenCanvas,
      MutationObserver: page.window.MutationObserver,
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
      ResizeObserver: TrackedResizeObserver,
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

    (window as NativeImeWindow).__ovisNativeIme = 0;
    await import("./viewport.ts");
  });

  beforeEach(() => {
    FakeSocket.all = [];
    rafQueue = [];
    resizeObservers = [];
    pendingResizeTimers.clear();
    sessions = new MachineSessionRegistry();
    vv.height = 866;
    sendNativeIme(0);
    vv.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
  });

  afterEach(async () => {
    await page.render(null);
    sessions.closeAll();
    page.container.replaceChildren();
    pendingResizeTimers.clear();
  });

  afterAll(async () => {
    vv.height = 866;
    sendNativeIme(0);
    await page.close();
    fetchSpy?.mockRestore();
    fetchSpy = null;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    saved.clear();
  });

  async function mountDirectTerminal() {
    const ref = <T,>(current: T): RefObject<T> => ({ current });
    const noop = (): void => {};
    const cols = 48;
    const rows = 40;
    const host = document.createElement("div");
    host.className = "pane-terminal";
    host.style.width = "390px";
    host.style.height = "648px";
    host.setAttribute("data-direct-typing", "");
    const box: LayoutBox = {
      clientWidth: 390,
      clientHeight: 648,
      scrollWidth: 390,
      scrollHeight: 648,
      scrollTop: 0,
      scrollLeft: 0,
    };
    attachBox(host, box);
    page.container.appendChild(host);

    const termRef = ref<GhosttyTerminal | null>(null);
    const fitRef = ref<GhosttyFit | null>(null);
    const fittedRef = ref<() => void>(noop);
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
      coarseRef: ref(true),
      commitPendingText: noop,
      composingRef: ref(false),
      compositionCommitPendingRef: ref(false),
      deferAttachRef: ref(() => false),
      draftHeldForRef: ref(null),
      draftPaneRef: ref(null),
      endedRef: ref(false),
      findOpenRef: ref(false),
      fitRef,
      fittedRef,
      fixedGridRef: ref(false),
      followCursorRef: ref(noop),
      followRef: ref(false),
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
      mirroredRef: ref(false),
      mirrorWrapRef: ref(false),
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
      sizesPty: () => true,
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
    };

    function Harness() {
      useTerminalMount(deps);
      return null;
    }

    await page.render(createElement(Harness));
    if (!host.isConnected) document.body.append(host);
    const term = termRef.current!;
    const ws = FakeSocket.all.at(-1)!;
    term.element!.style.paddingTop = "8px";
    const screen = term.element!.querySelector<HTMLElement>(".xterm-screen")!;
    attachScreenMetrics(screen, { offsetLeft: 0, offsetTop: 8, offsetWidth: cols * 8, offsetHeight: rows * 16 });

    await act(async () => {
      ws.open();
      ws.receive({ type: "features", features: ["input-receipt"] });
      socketRef.current!.attach(PANE, cols, rows);
      ws.receive({ type: "input-ready", pane_id: PANE, ready: true });
      term.resize(cols, rows);
    });
    await new Promise<void>((resolve) => term.write("", resolve));
    const priv = term as unknown as {
      dims: { cell: { width: number; height: number }; device: { width: number; height: number }; grid: { width: number; height: number } } | null;
      fitEngine(): void;
    };
    if (!priv.dims) {
      priv.dims = {
        cell: { width: 8, height: 16 },
        device: { width: 8, height: 16 },
        grid: { width: cols * 8, height: rows * 16 },
      };
      priv.fitEngine();
      term.onResize(() => priv.fitEngine());
    }
    flushRaf();
    fittedRef.current();

    await act(async () => {
      ws.receive({ type: "pty-data", pane_id: PANE, data: "\x1b[40;1H$ " });
    });
    await new Promise<void>((resolve) => term.write("", resolve));
    flushRaf();

    const textarea = term.textarea!;
    textarea.focus();
    expect(document.activeElement).toBe(textarea);

    let fits = 0;
    const fit = fitRef.current!;
    fit.fit = () => {
      fits++;
      const grid = proposeGrid(term.element!, { width: 8, height: 16 }, 0);
      if (grid) term.resize(grid.cols, grid.rows);
    };

    const resizeViewport = (viewportHeight: number): void => {
      vv.height = viewportHeight;
      box.clientHeight = Math.round(viewportHeight) - 218;
      host.style.height = `${box.clientHeight}px`;
      vv.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));
      triggerResize(host);
    };

    const cursorBottom = (): number =>
      screen.offsetTop + (viewRows(term).cursorY + 1) * screen.offsetHeight / term.rows - host.scrollTop;

    const sentResizes = () => ws.sent.filter((frame) => frame.type === "resize");

    return { host, term, resizeViewport, cursorBottom, sentResizes, fitCount: () => fits };
  }

  it("refits the terminal when native IME=0 arrives after the host already grew back (lateClose)", async () => {
    const { host, term, resizeViewport, sentResizes, fitCount } = await mountDirectTerminal();

    // Keyboard opens and shrinks host -> grid is held at 40 rows with cursor scrolled into view.
    sendNativeIme(288);
    resizeViewport(578);
    expect(keyboardUp()).toBe(true);
    expect(host.scrollTop).toBe(288);
    expect(term.rows).toBe(40);
    expect(fitCount()).toBe(0);

    // Host grows to split-screen height BEFORE native IME=0 arrives -> still held while IME inset is stale.
    resizeViewport(720);
    expect(keyboardUp()).toBe(true);
    expect(host.scrollTop).toBe(146);
    expect(fitCount()).toBe(0);

    // Native IME=0 arrives after the last host resize: updates flag, button, AND triggers the terminal fit path.
    sendNativeIme(0);
    expect(keyboardUp()).toBe(false);
    expect(keyboardControl.view(PANE).direction).toBe("show");
    flushResizeTimers();

    expect(fitCount()).toBe(1);
    expect(term.rows).toBe(30);
    expect(host.scrollTop).toBe(0);
    expect(sentResizes()).toEqual([{ type: "resize", pane_id: PANE, cols: 48, rows: 30 }]);
  });

  it("refits a split-screen host when native IME=0 arrives after an initial heuristic hold (missingSplit)", async () => {
    const { host, term, resizeViewport, sentResizes, fitCount } = await mountDirectTerminal();

    // Native bridge has not injected __ovisNativeIme yet when the split-screen resize happens.
    delete (window as NativeImeWindow).__ovisNativeIme;
    resizeViewport(578);
    expect(keyboardUp()).toBe(true);
    expect(host.scrollTop).toBe(288);
    expect(term.rows).toBe(40);
    expect(fitCount()).toBe(0);

    // Native IME=0 arrives once the WebView callback runs -> clears the hold and refits to split height.
    sendNativeIme(0);
    expect(keyboardUp()).toBe(false);
    expect(keyboardControl.view(PANE).direction).toBe("show");
    flushResizeTimers();

    expect(fitCount()).toBe(1);
    expect(term.rows).toBe(22);
    expect(host.scrollTop).toBe(0);
    expect(sentResizes()).toEqual([{ type: "resize", pane_id: PANE, cols: 48, rows: 22 }]);
  });

  it("immediately holds the grid and reveals the cursor when native IME>0 arrives after the host shrank (lateOpen)", async () => {
    const { host, term, resizeViewport, cursorBottom, sentResizes, fitCount } = await mountDirectTerminal();

    // Host shrinks BEFORE native IME>0 arrives: resize settle timer is armed, cursor is still below viewport.
    resizeViewport(578);
    expect(keyboardUp()).toBe(false);
    expect(host.scrollTop).toBe(0);
    expect(cursorBottom()).toBe(648);

    // Native IME>0 arrives before settle: immediately holds grid, scrolls cursor into view, and cancels the shrink fit.
    sendNativeIme(288);
    expect(keyboardUp()).toBe(true);
    expect(keyboardControl.view(PANE).direction).toBe("hide");
    expect(host.scrollTop).toBe(288);
    expect(cursorBottom()).toBe(360);

    flushResizeTimers();
    expect(fitCount()).toBe(0);
    expect(term.rows).toBe(40);
    expect(sentResizes()).toEqual([]);
  });

  it("ignores repeated native IME=0 signals when the keyboard is already closed", async () => {
    const { sentResizes, fitCount } = await mountDirectTerminal();

    sendNativeIme(0);
    flushResizeTimers();

    expect(keyboardUp()).toBe(false);
    expect(fitCount()).toBe(0);
    expect(sentResizes()).toEqual([]);
  });
});
