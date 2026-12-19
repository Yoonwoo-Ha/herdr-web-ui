import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { act, createElement, Fragment, useLayoutEffect, type ComponentProps } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import * as i18n from "../lib/i18n.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { readChatPosition } from "../lib/chatScrollMemory.ts";
import type { ConversationDeltaFrame } from "../lib/conversationStream.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ChatView } from "./ChatView.tsx";
import type { ChatTimelineProps, ChatTimelineRow } from "./ChatTimeline.tsx";
import * as timelineLoader from "./chatTimelineLoader.ts";
const { loadChatTimeline } = timelineLoader;

/** while set, each scrollTop change with where it came from: what moved the view under a held stroke (once in a loaded full fast run) */
let heldWrites: string[] | null = null;
/** each scrollBy on the chat's scroller: the list's ScrollAdjust moves the view this way to hold rows in place, the chat never does */
let scrolledBy: number[] = [];
class Scroller {
  clientHeight = 758;
  clientWidth = 600;
  /** the transcript's height as drawn; the list's ScrollAdjust spacer adds its own (room) */
  scrollHeight = 2000;
  top = 0;
  /** the room the list's ScrollAdjust spacer adds past the transcript's end for a frame, which the browser scrolls into */
  get room(): number {
    const spacer = page.container.querySelector<HTMLElement>(".chat-transcript-virtual > [data-legend-scroll-adjust-spacer]");
    return parseFloat(spacer?.style.height ?? "") || 0;
  }
  get scrollTop(): number { return this.top; }
  set scrollTop(value: number) {
    const next = Math.max(0, Math.min(value, this.scrollHeight + this.room - this.clientHeight));
    if (heldWrites && next !== this.top) heldWrites.push(`${this.top} -> ${next} at ${new Error().stack?.split("\n").slice(3, 10).map((line) => line.trim()).join(" < ")}`);
    this.top = next;
  }
}

/** The page's animation frames, run only when a test runs them: the list lands and ends its scrolls in them. */
const frames = new Map<number, FrameRequestCallback>();
let lastFrame = 0;
const requestFrame = (callback: FrameRequestCallback): number => { frames.set(++lastFrame, callback); return lastFrame; };
const cancelFrame = (id: number) => { frames.delete(id); };
/** Runs the frames due now; those they ask for wait for the next round. */
const runFrameRound = () => act(async () => {
  const due = [...frames.values()];
  frames.clear();
  for (const run of due) run(performance.now());
});
/** Runs the frames due, then those they asked for, as the browser's next frames would (bounded: a list settles in a few). */
const runFrames = async () => {
  for (let round = 0; round < 6 && frames.size > 0; round++) await runFrameRound();
};
/** Runs frames until one moves the view (a scroll the list started), and no further: true if one did. */
const runFramesUntilMoved = async () => {
  for (let round = 0; round < 6 && frames.size > 0; round++) {
    const before = scroller.scrollTop;
    await runFrameRound();
    if (scroller.scrollTop !== before) return true;
  }
  return false;
};

const descriptors = new Map<string, PropertyDescriptor | undefined>();
let page: Page;
let scroller: Scroller;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let translationSpy: ReturnType<typeof spyOn<typeof i18n, "useT">>;
const translateEnglish: i18n.Translate = (key, vars) => i18n.translate("en", key, vars);
const observers = new Set<TestResizeObserver>();
class TestResizeObserver {
  readonly targets = new Set<Element>();
  constructor(readonly callback: (entries: readonly ResizeObserverEntry[]) => void) {}
  observe(target: Element) { this.targets.add(target); observers.add(this); }
  unobserve(target: Element) {
    this.targets.delete(target);
    if (this.targets.size === 0) observers.delete(this);
  }
  disconnect() { this.targets.clear(); observers.delete(this); }
}
/**
 * Each element's height as a resize gave it, and each chat row's: its box reads it back, as the list reads a
 * row's layout box when told it changed. A row keeps its height in whichever container the list draws it.
 */
let laidOut = new WeakMap<Element, number>();
let rowHeights = new Map<string, number>();
const drawnRow = (element: Element) => element.firstElementChild?.getAttribute("data-chat-row") ?? null;
const resize = (target: Element, height: number) => {
  laidOut.set(target, height);
  const row = drawnRow(target);
  if (row !== null) rowHeights.set(row, height);
  const contentRect = new DOMRect(0, 0, 600, height);
  const size = [{ blockSize: height, inlineSize: 600 }];
  const entries = [{ target, contentRect, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size }];
  for (const observer of observers) {
    if (observer.targets.has(target)) observer.callback(entries);
  }
};
const box = () => page.one<HTMLDivElement>(".chat-view");
const scroll = () => {
  box().dispatchEvent(new page.window.Event("scroll") as unknown as Event);
  box().dispatchEvent(new page.window.Event("scrollend") as unknown as Event);
};
const jumps = () => page.container.querySelectorAll('[aria-label="Jump to latest"]');
const measure = (height: number) => {
  const row = page.one("[data-chat-row]");
  const targets = new Set([...observers].flatMap((observer) => [...observer.targets]));
  let target = row.parentElement;
  while (target !== null && target !== box() && !targets.has(target)) target = target.parentElement;
  if (!target || target === box()) throw new Error("The list did not observe its item");
  resize(target, height);
};

beforeEach(() => {
  page = openPage();
  // Keep the translator stable across renders, even after suites that mock useT.
  translationSpy = spyOn(i18n, "useT").mockReturnValue(translateEnglish);
  scroller = new Scroller();
  laidOut = new WeakMap();
  rowHeights = new Map();
  heldWrites = null;
  scrolledBy = [];
  const proto = page.window.HTMLElement.prototype;
  const bounds = proto.getBoundingClientRect;
  const query = proto.querySelector;
  const isScroller = (element: HTMLElement) => element.classList.contains("chat-view");
  const px = (dimension: "clientHeight" | "clientWidth" | "scrollHeight") => ({
    configurable: true, get(this: HTMLElement) {
      if (dimension === "scrollHeight" && (isScroller(this) || this.classList.contains("chat-transcript-virtual"))) return scroller.scrollHeight + scroller.room;
      return isScroller(this) ? scroller[dimension] : 0;
    },
  });
  const nativeScrollTo = proto.scrollTo;
  Object.defineProperties(proto, {
    scrollBy: { configurable: true, value(this: HTMLElement, options: ScrollToOptions) {
      if (isScroller(this)) scrolledBy.push(options.top ?? 0);
      this.scrollTop += options.top ?? 0;
      this.scrollLeft += options.left ?? 0;
    } },
    scrollTo: { configurable: true, value(this: HTMLElement, options: ScrollToOptions) {
      if (!isScroller(this)) return nativeScrollTo.call(this, options.left ?? this.scrollLeft, options.top ?? this.scrollTop);
      // The fixture supplies browser/list offsets explicitly; only pane paging moves the viewport here.
      if (options.behavior === "instant" && options.top !== undefined) this.scrollTop = options.top;
    } },
    onscrollend: { configurable: true, value: null },
    clientHeight: px("clientHeight"), clientWidth: px("clientWidth"), scrollHeight: px("scrollHeight"),
    scrollTop: { configurable: true, get(this: HTMLElement) { return isScroller(this) ? scroller.scrollTop : 0; }, set(this: HTMLElement, top: number) { if (isScroller(this)) scroller.scrollTop = top; } },
    getBoundingClientRect: { configurable: true, value(this: HTMLElement) {
      if (isScroller(this)) return new page.window.DOMRect(0, 0, scroller.clientWidth, scroller.clientHeight);
      const row = drawnRow(this);
      const height = row === null ? laidOut.get(this) : rowHeights.get(row);
      if (height !== undefined) return new page.window.DOMRect(0, 0, scroller.clientWidth, height);
      // The list reads where the drawn transcript ends from the boxes of its content's children
      // (scrollableMaxOffset, patches/@legendapp%2Flist@3.9.4.patch): with no layout here, each ends at the
      // simulated end, with no height of its own, so the sizes the list measures stay the ones a test feeds it.
      const content = this.parentElement;
      if (content?.classList.contains("chat-transcript-virtual") && content.parentElement !== null && isScroller(content.parentElement)) {
        return new page.window.DOMRect(0, scroller.scrollHeight - scroller.scrollTop, scroller.clientWidth, 0);
      }
      return bounds.call(this);
    } },
    querySelector: { configurable: true, value(this: HTMLElement, selector: string) {
      const escaped = /^\[data-chat-row="(.*)"\]$/.exec(selector)?.[1];
      if (escaped === undefined) return query.call(this, selector);
      const key = escaped.replace(/\\(.)/g, "$1");
      return [...this.querySelectorAll("[data-chat-row]")].find((node) => node.getAttribute("data-chat-row") === key) ?? null;
    } },
  });
  page.window.innerWidth = 1440;
  frames.clear();
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: requestFrame });
  Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: cancelFrame });
  const values = {
    Node: page.window.Node, Element: page.window.Element, HTMLElement: page.window.HTMLElement, HTMLDivElement: page.window.HTMLDivElement,
    DOMRect: page.window.DOMRect, CSS: page.window.CSS,
    requestAnimationFrame: requestFrame, cancelAnimationFrame: cancelFrame,
    WheelEvent: page.window.WheelEvent, KeyboardEvent: page.window.KeyboardEvent, PointerEvent: page.window.PointerEvent, TouchEvent: page.window.TouchEvent,
    ResizeObserver: TestResizeObserver, MutationObserver: page.window.MutationObserver,
    getSelection: page.window.getSelection.bind(page.window),
  };
  for (const [key, value] of Object.entries(values)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () =>
    Response.json({ source: "scrollback", scrollback: "A transcript to read", messages: [], truncated: false }),
  { preconnect: globalThis.fetch.preconnect }));
});

/** restores what a test changed even when it timed out, before the next test renders */
const undo: (() => void)[] = [];

afterEach(async () => {
  // a test's own clock ends before the page closes, which waits on real timers
  jest.useRealTimers();
  try {
    await page.close();
  } finally {
    for (const restore of undo.splice(0)) restore();
    fetchSpy.mockRestore();
    translationSpy.mockRestore();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  }
});

test.each(["wheel", "touch", "key", "scrollbar", "scrollbar track click", "layout", "returned"] as const)(
  "%s during a shrink keeps the reader's scroll; layout alone follows",
  async (input) => {
    await page.render(createElement(SettingsProvider, null, createElement(ChatView, {
        paneId: `shrink-${input}`, refreshKey: 0, connected: true, ended: false, agent: null, agentStatus: "idle",
    })));
    await act(async () => { scroll(); });
    expect(scroller.scrollTop).toBe(1242);

    await act(async () => {
      const wheel = () => box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -190, bubbles: true }) as unknown as Event);
      const touch = (type: string, y: number) => box().dispatchEvent(new page.window.TouchEvent(type, { bubbles: true, touches: [new page.window.Touch({ identifier: 0, target: box() as never, clientY: y })] }) as unknown as Event);
      switch (input) {
        case "wheel": wheel(); break;
        case "touch": touch("touchstart", 200); touch("touchmove", 390); break;
        case "key": box().dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "PageUp", keyCode: 33, bubbles: true }) as unknown as Event); break;
        case "scrollbar": pointer("pointerdown", 600); pointer("pointermove", 410); break;
        case "scrollbar track click": pointer("pointerdown", 20); pointer("pointerup", 20); break;
        case "layout": break;
        case "returned": wheel(); scroller.scrollTop -= 190; scroll(); scroller.scrollTop += 190; scroll(); break;
        default: input satisfies never;
      }
      scroller.clientHeight = 627;
      resize(box(), scroller.clientHeight);
      expect(scroller.scrollTop).toBe(1373);
      scroller.scrollTop -= input === "scrollbar track click" ? 20 : 190;
      scroll();
    });

    const follows = input === "layout" || input === "returned";
    expect(scroller.scrollTop).toBe(follows ? 1373 : input === "scrollbar track click" ? 1353 : 1183);
    expect(jumps()).toHaveLength(follows ? 0 : 1);
  },
);

test("a far input-less scroll up leaves the end though the rows it reaches are measured shorter before the chat hears it", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("far-up-measured");
  await act(async () => { scroll(); });
  await runFrames();
  expect(scroller.scrollTop).toBe(1242);

  // The list handles the scroll event before the chat does: it mounts the rows at the new place and measures
  // them 68 px shorter than it guessed (as @legendapp/list 3.9 does), so the chat finds the transcript shorter.
  box().addEventListener("scroll", () => { scroller.scrollHeight -= 68; }, { capture: true, once: true });
  await act(async () => { scroller.scrollTop = 0; scroll(); });
  await runFrames();
  expect(scroller.scrollTop).toBe(0);
  expect(jumps()).toHaveLength(1);
});

test("a mounted Chat withdraws its card watch during Terminal peek and restores it on return", async () => {
  const changes: boolean[] = [];
  const watch = (_id: string, enabled: boolean) => { changes.push(enabled); };
  const render = (covered: boolean) => page.render(createElement(SettingsProvider, null, createElement(ChatView, {
    paneId: "peek-watch", refreshKey: 0, connected: true, ended: false, agent: null, agentStatus: "idle", covered, onConversationWatch: watch,
  })));
  await render(false);
  await render(true);
  expect(changes).toEqual([true, false]);
  await render(false);
  expect(changes).toEqual([true, false, true]);
});

const requestUrl = (input: RequestInfo | URL) => typeof input === "string" ? input : "url" in input ? input.url : input.href;

test("Codex shows recent messages without a thread ID, then replaces them with its transcript", async () => {
  drawAllRows();
  let recorded = false, opened = false;
  const reads: string[] = [];
  const preview = Promise.withResolvers<Response>();
  fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const url = requestUrl(input);
    if (url.includes("pane/conversation?")) return Response.json(recorded
      ? { source: "codex-transcript", history_id: "found", turns: NEWEST_PAGE }
      : { source: "scrollback", turns: [], unavailable: "not_found" });
    if (url.includes("pane/read?")) {
      reads.push(url);
      return preview.promise;
    }
    return Response.json({ commands: [], prompt: null });
  }, { preconnect: globalThis.fetch.preconnect }));
  const render = () => page.render(<SettingsProvider><ChatView paneId="unconfirmed-codex" refreshKey={Number(recorded)} connected ended={false}
    agent="codex" agentStatus="idle" onOpenTerminal={() => { opened = true; }} /></SettingsProvider>);
  await render();
  scroller.scrollHeight += 400;
  await act(async () => preview.resolve(Response.json({ read: {
    text: "› 이번 변경은?\n\n• [changes](file:///tmp/report)\n\n› Ask Codex to do anything\n  ? for shortcuts",
  } })));
  expect(page.one(".chat-turn-user").textContent).toBe("이번 변경은?");
  expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
  expect(page.one(".chat-turn-agent").textContent).toBe("[changes](file:///tmp/report)");
  expect(page.container.querySelector(".chat-turn-agent a, [data-pane-content]")).toBeNull();
  expect(page.one(".chat-unavailable-reason").textContent).toContain("Check Terminal before sending");
  await act(async () => page.one<HTMLButtonElement>(".chat-unavailable-reason button").click());
  expect(opened).toBe(true);
  expect(reads).toHaveLength(1);
  recorded = true;
  await render();
  expect(page.container.textContent).toContain("Newest answer");
  expect(page.container.textContent).not.toContain("이번 변경은?");
  expect(page.container.querySelector(".chat-terminal-fallback")).toBeNull();
});

test("Codex discards terminal messages and pending reads when the session changes", async () => {
  const pending = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  let step = 0;
  const recent = (question: string) => Response.json({ read: { text: `› ${question}\n\n• Answer\n\n› Ask Codex to do anything` } });
  fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.includes("pane/conversation?")) return Response.json({ source: "scrollback", turns: [], unavailable: "not_found" });
    if (url.includes("pane/read?")) {
      if (++step === 1) return recent("First session");
      if (step === 2) { signal = init?.signal; return pending.promise; }
      return recent("Current session");
    }
    return Response.json({ commands: [], prompt: null });
  }, { preconnect: globalThis.fetch.preconnect }));
  const render = (session: string) => page.render(<SettingsProvider><ChatView paneId="codex-session-swap" agentSession={session}
    refreshKey={0} connected ended={false} agent="codex" agentStatus="idle" /></SettingsProvider>);
  await render("first");
  expect(page.one(".chat-turn-user").textContent).toBe("First session");
  await render("second");
  expect(page.container.textContent).not.toContain("First session");
  await render("third");
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve(recent("Late session")));
  expect(page.one(".chat-turn-user").textContent).toBe("Current session");
  expect(page.container.textContent).not.toContain("Late session");
});

test("the open terminal preview follows the end when only the background wait line appears, where no composer says the wait", async () => {
  fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("pane/conversation?")) return Response.json({ source: "scrollback", turns: [], unavailable: "unreadable" });
    if (url.includes("pane/read?")) return Response.json({ read: { text: "Terminal output" } });
    return Response.json({ commands: [], prompt: null });
  }, { preconnect: globalThis.fetch.preconnect }));
  const render = (backgroundWait: boolean) => page.render(createElement(SettingsProvider, null, createElement(ChatView, {
    paneId: "fallback-background-wait", refreshKey: 0, connected: true, ended: false, agent: "claude", agentStatus: "idle", backgroundWait, backgroundWaitLine: true,
  })));
  await render(false);
  await act(async () => {
    const details = page.one<HTMLDetailsElement>(".chat-terminal-fallback");
    details.open = true;
    const toggle = details.ownerDocument.createEvent("Event");
    toggle.initEvent("toggle");
    details.dispatchEvent(toggle);
  });
  expect(page.one(".chat-terminal-fallback pre").textContent).toBe("Terminal output");

  const node = box();
  // The simulated browser gives the line one line of height only when it's rendered.
  Object.defineProperties(node, {
    scrollHeight: { get: () => scroller.scrollHeight + (node.querySelector(".chat-activity-line") === null ? 0 : 24) },
    scrollTop: {
      get: () => scroller.top,
      set: (top: number) => { scroller.top = Math.max(0, Math.min(top, node.scrollHeight - node.clientHeight)); },
    },
  });
  const gap = () => node.scrollHeight - node.clientHeight - node.scrollTop;
  await act(async () => { node.scrollTop = node.scrollHeight; scroll(); });
  expect(gap()).toBe(0);

  await render(true);
  expect(page.one(".chat-activity-line").textContent).toBe("Waiting for background tasks…");
  expect(gap()).toBe(0);
});

async function mountVirtualChat(paneId: string, pageScroll?: ComponentProps<typeof ChatView>["pageScroll"]) {
  await loadChatTimeline();
  fetchSpy.mockImplementation(Object.assign(async () => Response.json({ source: "grok-transcript", turns: [{ role: "assistant", parts: [{ kind: "text", text: "A transcript to read" }] }] }),
    { preconnect: globalThis.fetch.preconnect }));
  await page.render(createElement(SettingsProvider, null, createElement(ChatView, {
    paneId, ...(pageScroll === undefined ? {} : { pageScroll }), refreshKey: 0, connected: true, ended: false, agent: null, agentStatus: "idle",
  })));
  box().style.lineHeight = "20px";
  // the list's first layout settles in the frames after mount, before any input can come
  await runFrames();
}

const pointer = (type: string, clientY: number, clientX = 601) => box().dispatchEvent(new page.window.PointerEvent(type, { bubbles: true, clientY, clientX, buttons: 1, button: 0, pointerType: "mouse" }) as unknown as Event);

test("a first-open list scroll clamped at the old height catches up to the end", async () => {
  scroller.scrollHeight = 1200;
  await mountVirtualChat("first-open");

  await act(async () => {
    scroller.scrollHeight = scroller.clientHeight;
    scroller.scrollTop = 0;
    scroll();
    scroller.scrollHeight = 1200;
    scroller.scrollTop = scroller.scrollHeight; // clamped at the old end, 442 px
    scroller.scrollHeight = 2000;
    scroll();
  });

  expect(scroller.scrollTop).toBe(1242);
  expect(jumps()).toHaveLength(0);
});

test("a downward scrollbar track click stops where the browser scrolled after pointerup", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("scrollbar-track-down");
  await act(async () => { scroll(); });

  await act(async () => {
    scroller.scrollHeight += 600; // the thumb is no longer at the bottom
    // This press is on the browser's scrollbar track, not in the transcript's selectable contents.
    for (const type of ["pointerdown", "pointerup"]) {
      const event = new page.window.PointerEvent(type, { clientX: 601, clientY: scroller.clientHeight - 1, button: 0, buttons: type === "pointerdown" ? 1 : 0, pointerType: "mouse" });
      Object.defineProperty(event, "target", { get: () => box() });
      page.window.document.dispatchEvent(event);
    }
    scroller.scrollTop += 100;
    scroll();
  });

  expect(scroller.scrollTop).toBe(1342);
  expect(jumps()).toHaveLength(0);
});

test("releasing an upward thumb drag preserves the place through layout before its scroll event", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("thumb-release-before-scroll");
  await act(async () => { resize(box(), scroller.clientHeight); scroll(); });
  expect(scroller.scrollTop).toBe(1242);

  await act(async () => {
    pointer("pointerdown", 600);
    scroller.scrollTop -= 200;
    pointer("pointerup", 400);
    // The browser has moved the thumb, but has not delivered its scroll. Layout comes first: a narrower view rewraps,
    // which keeps a reader still following at the end, as the Working line's layout did in the browser.
    scroller.clientWidth -= 1;
    scroller.scrollHeight += 28;
    resize(box(), scroller.clientHeight);
  });
  expect(scroller.scrollTop).toBe(1042);

  // the scroll the drag made, delivered late, leaves the place where the release read it
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1042);
  expect(jumps()).toHaveLength(1);
});

test("a one-pixel browser trim does not stop following during selection", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("selection-trim");
  await act(async () => {
    pointer("pointerdown", 20, 10);
    scroller.scrollHeight += 61; // the selection holds the view while the last row grows
    scroll();
  });

  await act(async () => {
    scroller.scrollHeight -= 1;
    scroller.scrollTop -= 1;
    scroll();
  });

  expect(scroller.scrollTop).toBe(1241);
  expect(jumps()).toHaveLength(0);
});

test("a pixel the view gave back without input, heard after the transcript grew below it, keeps following", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("pixel-back-under-growth");
  await act(async () => { scroll(); });
  await runFrames();
  expect(scroller.scrollTop).toBe(1242);

  // The view grew a pixel at the end (the browser keeps it inside the range, one pixel up), and before
  // the scroll event came a box the list never measures grew the transcript 52 px below it: the reader
  // moved nothing, so the 53 px to the end are not theirs: the chat follows the end that grew.
  await act(async () => {
    scroller.scrollTop -= 1;
    scroller.scrollHeight += 52;
    scroll();
  });
  await runFrames();
  expect(jumps()).toHaveLength(0);
  expect(scroller.scrollTop).toBe(1242 + 52);
});

test("a reader's small input-less scroll up while the transcript grows below leaves the end", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("small-up-under-growth");
  await act(async () => { scroll(); });
  await runFrames();
  expect(scroller.scrollTop).toBe(1242);

  // 30 px up, its input not delivered, while output grew 52 px below: more than a clamp's pixel from the end the
  // chat last heard, so it is the reader's way up, 82 px from the new end
  await act(async () => {
    scroller.scrollTop -= 30;
    scroller.scrollHeight += 52;
    scroll();
  });
  await runFrames();
  expect(scroller.scrollTop).toBe(1212);
  expect(jumps()).toHaveLength(1);
});

test("an upward wheel still scrolling past its input window leaves the end though a pixel up comes with growth below", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("held-wheel-under-growth");
  await act(async () => { scroll(); });
  await runFrames();
  expect(scroller.scrollTop).toBe(1242);

  await act(async () => { box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -120, bubbles: true }) as unknown as Event); });
  // a slow renderer: the wheel's smooth scroll is still under way a second later, a pixel at a time (no scrollend yet)
  const later = performance.now() + 1_000;
  const clock = spyOn(performance, "now").mockImplementation(() => later);
  try {
    await act(async () => {
      scroller.scrollTop -= 1;
      scroller.scrollHeight += 52;
      box().dispatchEvent(new page.window.Event("scroll") as unknown as Event);
    });
    await runFrames();
  } finally { clock.mockRestore(); }
  expect(scroller.scrollTop).toBe(1241);
  expect(jumps()).toHaveLength(1);
});

test("an upward wheel whose scrollend comes before the list hands over its last scroll still leaves the end", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("wheel-scrollend-first");
  await act(async () => { scroll(); });
  await runFrames();
  expect(scroller.scrollTop).toBe(1242);

  await act(async () => { box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -120, bubbles: true }) as unknown as Event); });
  // a slow renderer: the wheel's last pixel comes a second later with growth below, and its scrollend at once,
  // before the list hands that scroll to the chat in its next frame
  const later = performance.now() + 1_000;
  const clock = spyOn(performance, "now").mockImplementation(() => later);
  try {
    await act(async () => {
      scroller.scrollTop -= 1;
      scroller.scrollHeight += 52;
      scroll();
    });
    await runFrames();
  } finally { clock.mockRestore(); }
  expect(scroller.scrollTop).toBe(1241);
  expect(jumps()).toHaveLength(1);
});

test("a scroll up in the plain view after it followed new output to the end is measured from that end", async () => {
  const render = (agentStatus: "idle" | "working") => page.render(createElement(SettingsProvider, null, createElement(ChatView, {
    paneId: "plain-follow-then-up", refreshKey: 0, connected: true, ended: false, agent: null, agentStatus,
  })));
  await render("idle");
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);

  // output grows 65 px and the view follows it to the end at once, with no scroll event heard yet
  scroller.scrollHeight += 65;
  await render("working");
  expect(scroller.scrollTop).toBe(1307);
  // the reader moves 66 px up before that move's event: one pixel above the end heard before, nothing resized
  await act(async () => { scroller.scrollTop -= 66; scroll(); });
  expect(scroller.scrollTop).toBe(1241);
  expect(jumps()).toHaveLength(1);
});

test("a scroll up heard after the chat followed a grown row is measured from that row's end", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("up-after-follow");
  await act(async () => { scroll(); });
  await runFrames();
  expect(scroller.scrollTop).toBe(1242);

  // the newest row grows 65 px and the chat follows it to the new end before any scroll event says so
  await act(async () => { scroller.scrollHeight += 65; measure(185); });
  expect(scroller.scrollTop).toBe(1307);
  // the reader moves 60 px up before that move's event is handled: 60 px from the end the chat moved to
  await act(async () => { scroller.scrollTop -= 60; scroll(); });
  await runFrames();
  expect(scroller.scrollTop).toBe(1247);
  expect(jumps()).toHaveLength(1);
});

test.each(["wheel", "input-less"] as const)(
  "a late virtual list correction keeps following, but %s scrolling leaves the end",
  async (input) => {
    const chat = await mountLaidOutChat(`late-list-correction-${input}`, 8);
    try {
      scroller.scrollHeight = 16 * 120;
      scroller.scrollTop = scroller.scrollHeight;
      await chat.render(0);
      await runFrames();
      await act(async () => {
        resize(box(), scroller.clientHeight);
        for (const row of page.container.querySelectorAll("[data-chat-row]")) resize(chat.rowBox(row), 120);
      });
      await act(async () => { scroll(); });
      await runFrames();
      expect(scroller.scrollTop).toBe(1162);

      // A row above the view is measured shorter, late: the list moves the view up by as much to keep the rows
      // on screen in place, the transcript's end moving up with it. That move is the list's, and the chat keeps following.
      const first = page.container.querySelector("[data-chat-row]")!;
      scrolledBy = [];
      await act(async () => { scroller.scrollHeight -= 61; resize(chat.rowBox(first), 120 - 61); });
      await runFrames();
      expect(scrolledBy).toEqual([-61]);
      expect(scroller.scrollTop).toBe(1162 - 61);
      expect(jumps()).toHaveLength(0);

      // the same 61 px up made by the reader leaves the end
      if (input === "wheel") {
        await act(async () => {
          box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -190, bubbles: true }) as unknown as Event);
          scroller.scrollTop -= 61;
          scroll();
        });
      } else {
        await act(async () => { scroller.scrollTop -= 30; scroll(); });
        expect(jumps()).toHaveLength(0);
        await act(async () => { scroller.scrollTop -= 31; scroll(); });
      }
      expect(jumps()).toHaveLength(1);
      expect(scroller.scrollTop).toBe(1162 - 61 - 61);
    } finally { chat.restore(); }
  },
);

test.each(["touch", "wheel", "layout"] as const)(
  "a newest row growing under an upward %s that has not scrolled yet",
  async (input) => {
    scroller.scrollTop = scroller.scrollHeight;
    await mountVirtualChat(`grows-under-${input}`);
    await act(async () => { scroll(); });
    expect(scroller.scrollTop).toBe(1242);

    // The gesture is marked; the browser has not delivered the scroll it makes when the newest row grows.
    await act(async () => {
      const touch = (type: string, y: number) => box().dispatchEvent(new page.window.TouchEvent(type, { bubbles: true, touches: [new page.window.Touch({ identifier: 0, target: box() as never, clientY: y })] }) as unknown as Event);
      if (input === "touch") { touch("touchstart", 200); touch("touchmove", 390); }
      if (input === "wheel") box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -190, bubbles: true }) as unknown as Event);
      scroller.scrollHeight += 300;
      measure(400);
    });
    // a reader at the end who is not scrolling stays pinned to it as the row streams in
    expect(scroller.scrollTop).toBe(input === "layout" ? 1542 : 1242);
    if (input === "layout") return;

    await act(async () => { scroller.scrollTop -= 190; scroll(); });
    expect(scroller.scrollTop).toBe(1052);
    expect(jumps()).toHaveLength(1);
  },
);

const touchBox = (type: string, y: number) => box().dispatchEvent(new page.window.TouchEvent(type, { bubbles: true, touches: [new page.window.Touch({ identifier: 0, target: box() as never, clientY: y })] }) as unknown as Event);

test("a footer growing under an upward touch that has not scrolled yet leaves the view where it was", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("footer-under-touch");
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);

  const footer = page.one<HTMLDivElement>(".chat-virtual-footer");
  let footerHeight = 0;
  Object.defineProperty(footer, "offsetHeight", { configurable: true, get: () => footerHeight });
  await act(async () => {
    touchBox("touchstart", 200);
    touchBox("touchmove", 390);
    footerHeight = 300;
    scroller.scrollHeight += 300;
    resize(footer, footerHeight);
  });
  expect(scroller.scrollTop).toBe(1242);
});

test("a stroke whose scroll comes late holds a growing newest row while the finger is down and its glide goes on", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("late-stroke-scroll");
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);

  await act(async () => { touchBox("touchstart", 200); touchBox("touchmove", 390); });
  // a slow renderer: the stroke's scroll has not come a second later
  const later = performance.now() + 1_000;
  const clock = spyOn(performance, "now").mockImplementation(() => later);
  try {
    await act(async () => { scroller.scrollHeight += 300; measure(400); });
    expect(scroller.scrollTop).toBe(1242);
    await act(async () => { box().dispatchEvent(new page.window.TouchEvent("touchend", { bubbles: true, touches: [] }) as unknown as Event); });
    await act(async () => { scroller.scrollHeight += 300; measure(700); });
    expect(scroller.scrollTop).toBe(1242);
    await act(async () => { scroller.scrollTop -= 190; scroll(); });
  } finally { clock.mockRestore(); }
  expect(scroller.scrollTop).toBe(1052);
  expect(jumps()).toHaveLength(1);
});

test("a tap holds a growing newest row only while the finger is down, then follows to the end", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("tap-while-growing");
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);

  await act(async () => {
    touchBox("touchstart", 200);
    touchBox("touchmove", 205); // inside the touch slop: a tap, which scrolls nothing
    scroller.scrollHeight += 300;
    measure(400);
  });
  expect(scroller.scrollTop).toBe(1242);

  await act(async () => { box().dispatchEvent(new page.window.TouchEvent("touchend", { bubbles: true, touches: [] }) as unknown as Event); });
  expect(scroller.scrollTop).toBe(1542);
  expect(jumps()).toHaveLength(0);
});

const fingers = (type: string, ys: readonly number[]) => box().dispatchEvent(new page.window.TouchEvent(type, { bubbles: true,
  touches: ys.map((clientY, identifier) => new page.window.Touch({ identifier, target: box() as never, clientY })) }) as unknown as Event);

test.each(["two fingers", "a cancelled touch"] as const)("%s hold a growing newest row until the stroke's last finger is up", async (input) => {
  // The list ends its scroll to the end in a frame after it starts it (platformScrollCompletion). A loaded
  // runner gets there after the row grew under the fingers; this test always does.
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat(`fingers-${input}`);
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);
  expect(frames.size).toBeGreaterThan(0);

  await act(async () => {
    heldWrites = [];
    fingers("touchstart", [200]);
    if (input === "two fingers") fingers("touchstart", [200, 300]);
    scroller.scrollHeight += 300;
    measure(400);
  });
  await runFrames();
  // the first finger up, the second still down: the stroke goes on
  if (input === "two fingers") await act(async () => { fingers("touchend", [300]); });
  // nothing moved the view while a finger was down, not even away and back
  expect(heldWrites ?? []).toEqual([]);
  heldWrites = null;
  expect(scroller.scrollTop).toBe(1242);
  await act(async () => { fingers(input === "two fingers" ? "touchend" : "touchcancel", []); });
  expect(scroller.scrollTop).toBe(1542);
  expect(jumps()).toHaveLength(0);
});

test("a list nudge down under a held finger, after the newest row grew, is left there until the finger is up", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("nudge-under-finger");
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);

  await act(async () => { fingers("touchstart", [200]); scroller.scrollHeight += 300; measure(400); });
  expect(scroller.scrollTop).toBe(1242);
  // a row above measured again: the list moves the view down a little to keep the rows in place
  await act(async () => { scroller.scrollTop += 20; scroll(); });
  expect(scroller.scrollTop).toBe(1262);
  await act(async () => { fingers("touchend", []); });
  expect(scroller.scrollTop).toBe(1542);
  expect(jumps()).toHaveLength(0);
});

test("a minimap row jump still waiting for the list to settle lands on its row after a tap that came before it", async () => {
  const measureAll = (height: number) => {
    const targets = new Set([...observers].flatMap((observer) => [...observer.targets]));
    for (const row of page.container.querySelectorAll<HTMLElement>("[data-chat-row]")) {
      let target = row.parentElement;
      while (target !== null && target !== box() && !targets.has(target)) target = target.parentElement;
      if (target && target !== box()) resize(target, height);
    }
  };
  const turnsOf = (count: number) => Array.from({ length: count }, (_, n) => [
    { role: "user", parts: [{ kind: "text", text: `Question ${n}` }] },
    { role: "assistant", parts: [{ kind: "text", text: `Answer ${n}` }] },
  ]).flat();
  // the list's timers run only when the test runs them, as its frames do: a slow runner runs whichever came due
  // at the end of the step it is in
  jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  let count = 8;
  await loadChatTimeline();
  fetchSpy.mockImplementation(Object.assign(async () => Response.json({ source: "grok-transcript", turns: turnsOf(count) }), { preconnect: globalThis.fetch.preconnect }));
  const render = (refreshKey: number) => page.render(createElement(SettingsProvider, null, createElement(ChatView, {
    paneId: "minimap-jump-tap", refreshKey, connected: true, ended: false, agent: null, agentStatus: "idle",
  })));
  // the mount's own scroll to the end, ended in the list's next frame (platformScrollCompletion)
  scroller.scrollTop = scroller.scrollHeight;
  await render(0);
  await act(async () => { resize(box(), scroller.clientHeight); measureAll(120); });
  await act(async () => { scroll(); });
  await runFrames();
  await act(async () => {
    box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -600, bubbles: true }) as unknown as Event);
    scroller.scrollTop -= 600;
    scroll();
  });
  await runFrames();
  // what that large scroll left for later (the list drawing its full distance again, which recalculates the rows in
  // view) is done before the answer grows: the jump below waits on the answer's rows alone
  await act(async () => { jest.runOnlyPendingTimers(); });
  expect(scroller.scrollTop).toBe(642);
  // the browser applies the list's own scroll writes from here on
  Object.defineProperty(page.window.HTMLElement.prototype, "scrollTo", { configurable: true, value(this: HTMLElement, options: ScrollToOptions) {
    if (this.classList.contains("chat-view") && options.top !== undefined) this.scrollTop = options.top;
  } });
  // the reader's answer grows: the list settles its rows over the next frames, and a jump asked for meanwhile
  // waits for them, still waiting when the tap comes
  count = 9;
  await render(1);
  await act(async () => {
    measureAll(150);
    page.one<HTMLButtonElement>('[aria-label="Go to turn 1"]').click();
    jest.runOnlyPendingTimers();
  });
  expect(scroller.scrollTop).toBe(642);
  await act(async () => { fingers("touchstart", [200]); });
  await act(async () => { fingers("touchend", []); });
  await runFrames();
  expect(scroller.scrollTop).toBe(0);
});

/** Runs a test's step inside the list's commit, before the list's own layout effects run (it is drawn in the list's footer). */
function DuringListCommit({ step }: { step: { run: (() => void) | null } }) {
  useLayoutEffect(() => {
    const run = step.run;
    step.run = null;
    run?.();
  });
  return null;
}

/** Chat with the list laid out (every row measured, frames run by hand), its list ref, and a step to run inside the list's next commit. */
async function mountLaidOutChat(paneId: string, turnCount: number) {
  const Timeline = await loadChatTimeline();
  const listRef: { current: ChatTimelineProps<ChatTimelineRow>["listRef"] | null } = { current: null };
  const duringCommit: { run: (() => void) | null } = { run: null };
  function captureList<Row extends ChatTimelineRow>(props: ChatTimelineProps<Row>) {
    listRef.current = props.listRef;
    return <Timeline {...props} footer={<>{props.footer}<DuringListCommit step={duringCommit} /></>} />;
  }
  const loader = spyOn(timelineLoader, "useChatTimeline").mockReturnValue(captureList);
  const turns = { count: turnCount };
  fetchSpy.mockImplementation(Object.assign(async () => Response.json({ source: "grok-transcript", turns: Array.from({ length: turns.count }, (_, n) => [
    { role: "user", parts: [{ kind: "text", text: `Question ${n}` }] },
    { role: "assistant", parts: [{ kind: "text", text: `Answer ${n}` }] },
  ]).flat() }), { preconnect: globalThis.fetch.preconnect }));
  const render = (refreshKey: number) => page.render(<SettingsProvider><ChatView paneId={paneId} refreshKey={refreshKey} connected ended={false} agent={null} agentStatus="idle" /></SettingsProvider>);
  const rowBox = (row: Element) => {
    const targets = new Set([...observers].flatMap((observer) => [...observer.targets]));
    let target = row.parentElement;
    while (target !== null && target !== box() && !targets.has(target)) target = target.parentElement;
    if (!target || target === box()) throw new Error("The list did not observe its item");
    return target;
  };
  const list = () => {
    const ref = listRef.current?.current;
    if (!ref) throw new Error("The list did not mount");
    return ref;
  };
  const rowAt = (index: number) => {
    const row = [...page.container.querySelectorAll<HTMLElement>("[data-chat-row]")].find((element) => list().getState().indexByKey(element.dataset.chatRow ?? "") === index);
    if (!row) throw new Error(`The list did not draw row ${index}`);
    return rowBox(row);
  };
  return { list, turns, render, rowBox, rowAt, duringCommit, restore: () => { loader.mockRestore(); } };
}

test("a minimap jump still waiting for the list to settle a new answer lands on its row after a touch under the list's scroll to the end", async () => {
  const chat = await mountLaidOutChat("minimap-pending-touch", 8);
  try {
    scroller.scrollHeight = 16 * 120;
    scroller.scrollTop = scroller.scrollHeight;
    await chat.render(0);
    await runFrames();
    await act(async () => {
      resize(box(), scroller.clientHeight);
      for (const row of page.container.querySelectorAll("[data-chat-row]")) resize(chat.rowBox(row), 120);
    });
    await act(async () => { scroll(); });
    await runFrames();
    // the reader reads up, then asks for the end: that scroll is under way (its end is a frame away)
    await act(async () => {
      box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -600, bubbles: true }) as unknown as Event);
      scroller.scrollTop -= 600;
      scroll();
    });
    await act(async () => { void chat.list().scrollToEnd({ animated: false }); });
    expect(frames.size).toBeGreaterThan(0);
    // the next answer comes, and the minimap jump is asked for in the commit that draws it, while the list
    // still settles it: the jump waits for the list's next frames
    let asked = false;
    chat.duringCommit.run = () => { page.one<HTMLButtonElement>('[aria-label="Go to turn 1"]').click(); asked = true; };
    chat.turns.count += 1;
    await chat.render(1);
    expect(asked).toBe(true);
    const waiting = scroller.scrollTop;
    expect(waiting).toBeGreaterThan(0);
    // a finger lands and lifts before those frames: it ends the list's scroll to the end, not the waiting jump
    await act(async () => { fingers("touchstart", [200]); });
    await act(async () => { fingers("touchend", []); });
    expect(scroller.scrollTop).toBe(waiting);
    // the list settles: the jump starts and lands on its row
    await runFrames();
    expect(scroller.scrollTop).toBe(0);
  } finally { chat.restore(); }
});

test("a scroll to the end still waiting when the first finger landed ends when the second finger lands", async () => {
  const chat = await mountLaidOutChat("waiting-end-second-finger", 1);
  try {
    scroller.scrollTop = scroller.scrollHeight;
    await chat.render(0);
    await act(async () => { scroll(); });
    const rows = chat.list().getState().data.length;
    await act(async () => { for (let index = 0; index < rows; index++) resize(chat.rowAt(index), 120); });
    await runFrames();
    expect(scroller.scrollTop).toBe(1242);
    // a follow asked for just before the finger lands starts at the list's next commit, under the finger
    await act(async () => { void chat.list().scrollToEnd({ animated: false }); fingers("touchstart", [200]); });
    expect(frames.size).toBeGreaterThan(0);
    heldWrites = [];
    await act(async () => { fingers("touchstart", [200, 300]); });
    // the newest row grows, then the scroll's timer: a scroll to the end still under way would follow it
    await act(async () => { scroller.scrollHeight += 300; resize(chat.rowAt(rows - 1), 400); });
    await runFrames();
    expect(heldWrites ?? []).toEqual([]);
    heldWrites = null;
    expect(scroller.scrollTop).toBe(1242);
  } finally { chat.restore(); }
});

test("a touch that ends the list's running scroll to the end leaves a waiting row jump's promise to that jump", async () => {
  const chat = await mountLaidOutChat("jump-promise-touch", 3);
  try {
    scroller.scrollTop = scroller.scrollHeight;
    await chat.render(0);
    await act(async () => { scroll(); });
    // the mount's scroll to the end is under way; a jump to a row still on its way waits for that row
    expect(frames.size).toBeGreaterThan(0);
    let landed = false;
    await act(async () => { void chat.list().scrollToIndex({ index: chat.list().getState().data.length, animated: false, viewPosition: 0 }).then(() => { landed = true; }); });
    expect(landed).toBe(false);
    const oldTarget = chat.list().getState().data.length - 1;
    heldWrites = [];
    await act(async () => { fingers("touchstart", [200]); });
    expect(landed).toBe(false);
    // the old scroll to the end is over: its target row growing, then its timer, move nothing and settle nothing
    await act(async () => { resize(chat.rowAt(oldTarget), 400); });
    await runFrames();
    expect(heldWrites ?? []).toEqual([]);
    heldWrites = null;
    expect(landed).toBe(false);
    // the row arrives: the jump starts, and is over when its own scroll ends
    chat.turns.count += 1;
    await chat.render(1);
    expect(await runFramesUntilMoved()).toBe(true);
    expect(landed).toBe(false);
    expect(frames.size).toBeGreaterThan(0);
    await runFrames();
    expect(landed).toBe(true);
  } finally { chat.restore(); }
});

test("a touch ends a scroll to the end under way even after a row came below its target, and leaves the waiting jump's promise to that jump", async () => {
  const chat = await mountLaidOutChat("end-scroll-row-appended", 3);
  try {
    scroller.scrollTop = scroller.scrollHeight;
    await chat.render(0);
    await act(async () => { scroll(); });
    await runFrames();
    // the reader reads up: the chat stops following, so the rows that come next are not followed
    await act(async () => {
      box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -600, bubbles: true }) as unknown as Event);
      scroller.scrollTop -= 600;
      scroll();
    });
    expect(jumps()).toHaveLength(1);
    // a scroll to the end under way, and a jump to a row still on its way waiting for that row
    await act(async () => { void chat.list().scrollToEnd({ animated: false }); });
    expect(frames.size).toBeGreaterThan(0);
    const oldTarget = chat.list().getState().data.length - 1;
    let landed = false;
    await act(async () => { void chat.list().scrollToIndex({ index: oldTarget + 3, animated: false, viewPosition: 0 }).then(() => { landed = true; }); });
    // a turn comes: the scroll's target is no longer the last row, and the jump's row is not there yet
    chat.turns.count += 1;
    await chat.render(1);
    expect(chat.list().getState().data.length - 1).toBeGreaterThan(oldTarget);
    heldWrites = [];
    await act(async () => { fingers("touchstart", [200]); });
    // the old scroll is over: a row above its target growing, then its timer, move nothing and settle nothing
    await act(async () => { resize(chat.rowAt(0), 400); });
    await runFrames();
    expect(heldWrites ?? []).toEqual([]);
    heldWrites = null;
    expect(landed).toBe(false);
    await act(async () => { fingers("touchend", []); });
    // the jump's row comes: the jump starts, and is over when its own scroll ends
    chat.turns.count += 1;
    await chat.render(2);
    expect(await runFramesUntilMoved()).toBe(true);
    expect(landed).toBe(false);
    expect(frames.size).toBeGreaterThan(0);
    await runFrames();
    expect(landed).toBe(true);
  } finally { chat.restore(); }
});

test("a drag that lands with a measurement under a held finger still counts as the reader's when the stroke lets go", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("drag-with-measurement");
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);
  const realTimeout = globalThis.setTimeout;
  const settles: (() => void)[] = [];
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, wait?: number, ...rest: unknown[]) => {
    if (wait === 1_000) { settles.push(callback); return 0; }
    return realTimeout(callback, wait, ...rest);
  }) as unknown as typeof setTimeout);
  let clock: ReturnType<typeof spyOn<Performance, "now">> | null = null;
  try {
    await act(async () => { fingers("touchstart", [200]); fingers("touchmove", [240]); });
    // a slow renderer: the stroke's scroll is handled after the input window
    const later = performance.now() + 1_000;
    clock = spyOn(performance, "now").mockImplementation(() => later);
    await act(async () => {
      // the newest row grows: its measurement reports before the list applies it, so a move after it
      // is taken for the list's; the finger's 40 px land in that same frame
      scroller.scrollHeight += 300;
      measure(400);
      scroller.scrollTop -= 40;
    });
    expect(scroller.scrollTop).toBe(1202);
    // the finger lifts after its drag; no scrollend comes, so the stroke lets go after a while
    await act(async () => { fingers("touchend", []); });
    expect(settles.length).toBeGreaterThan(0);
    await act(async () => { settles.at(-1)?.(); });
  } finally { timers.mockRestore(); clock?.mockRestore(); }
  expect(scroller.scrollTop).toBe(1202);
});

test("a list correction under a held finger, after the newest row grew, is left where the list put it until the finger is up", async () => {
  const chat = await mountLaidOutChat("correction-under-finger", 8);
  try {
    scroller.scrollHeight = 16 * 120;
    scroller.scrollTop = scroller.scrollHeight;
    await chat.render(0);
    // the list mounts its rows in the frames after its first paint; the browser lays them out
    await runFrames();
    await act(async () => {
      resize(box(), scroller.clientHeight);
      for (const row of page.container.querySelectorAll("[data-chat-row]")) resize(chat.rowBox(row), 120);
    });
    await act(async () => { scroll(); });
    await runFrames();
    await runFrames();
    await runFrames();
    expect(scroller.scrollTop).toBe(1162);
    const rows = [...page.container.querySelectorAll("[data-chat-row]")];
    await act(async () => { fingers("touchstart", [200]); scroller.scrollHeight += 300; resize(chat.rowBox(rows.at(-1)!), 420); });
    expect(scroller.scrollTop).toBe(1162);
    // the first row measured again, taller: the list moves the view to hold the rows on screen in place
    heldWrites = [];
    await act(async () => { scroller.scrollHeight += 100; resize(chat.rowBox(rows[0]!), 220); });
    const moves = heldWrites;
    heldWrites = null;
    expect(moves).toHaveLength(1);
    // the row grew 100 px above the view: the rows on screen stay where they were
    expect(scroller.scrollTop).toBe(1162 + 100);
    await act(async () => { fingers("touchend", []); });
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
  } finally { chat.restore(); }
});

test("a stroke that scrolled nothing lets go after a while without a scroll, and follows the end that grew", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("stroke-no-scroll");
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);

  const realTimeout = globalThis.setTimeout;
  const settles: (() => void)[] = [];
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, wait?: number, ...rest: unknown[]) => {
    if (wait === 1_000) { settles.push(callback); return 0; }
    return realTimeout(callback, wait, ...rest);
  }) as unknown as typeof setTimeout);
  try {
    // past the slop, but another element took the stroke: the chat sees no scroll and no scrollend
    await act(async () => { fingers("touchstart", [200]); fingers("touchmove", [390]); fingers("touchend", []); });
    await act(async () => { scroller.scrollHeight += 300; measure(400); });
    expect(scroller.scrollTop).toBe(1242);
    expect(settles.length).toBeGreaterThan(0);
    await act(async () => { settles.at(-1)?.(); });
  } finally { timers.mockRestore(); }
  expect(scroller.scrollTop).toBe(1542);
  expect(jumps()).toHaveLength(0);
});

test.each(["from the bottom", "clamped at the history start"] as const)(
  "pane PageUp %s leaves the reader away through a list measurement",
  async (start) => {
    const pageScroll: { current: ((direction: -1 | 1) => void) | null } = { current: null };
    scroller.scrollTop = scroller.scrollHeight;
    await mountVirtualChat(`page-up-${start}`, pageScroll);
    if (pageScroll.current === null) throw new Error("Chat paging did not mount");
    await act(async () => { scroll(); });
    expect(scroller.scrollTop).toBe(1242);

    await act(async () => {
      // PageUp can arrive at the top before the browser delivers the scroll that got there.
      if (start === "clamped at the history start") scroller.scrollTop = 0;
      pageScroll.current?.(-1);
    });
    const paged = start === "from the bottom" ? 504 : 0;
    expect(scroller.scrollTop).toBe(paged);
    expect(jumps()).toHaveLength(1);

    await act(async () => { measure(121); });
    expect(scroller.scrollTop).toBe(paged);
    expect(jumps()).toHaveLength(1);
  },
);

test("scrolling away captures reading position synchronously before immediate unmount", async () => {
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat("sync-remember-unmount");
  Object.defineProperty(box(), "getBoundingClientRect", { configurable: true, value: () => new DOMRect(0, 0, 600, 758) });
  const rows = [...box().querySelectorAll<HTMLElement>("[data-chat-row]")];
  rows.forEach((row, idx) => { Object.defineProperty(row, "getBoundingClientRect", { configurable: true, value: () => new DOMRect(0, idx * 120 - 26, 600, 100) }); });
  await act(async () => { scroll(); });
  await act(async () => {
    box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -200, bubbles: true }) as unknown as Event);
    scroller.scrollTop = 200;
    scroll();
  });
  await page.render(null);
  const saved = readChatPosition(paneStorageId("local", "sync-remember-unmount"));
  expect(saved).toBeDefined();
  expect(saved?.atEnd).toBe(false);
  expect(saved?.offset).toBe(-26);
});

test("the newest answer can change in place until the transcript adds or corrects another row", async () => {
  const chat = await mountLaidOutChat("published-answer", 1);
  const turns = [
    { role: "user", ts: null, parts: [{ kind: "text", text: "First question" }] },
    { role: "assistant", ts: null, parts: [{ kind: "text", text: "Reading" }] },
  ];
  fetchSpy.mockImplementation(Object.assign(async () => Response.json({ source: "grok-transcript", turns }),
    { preconnect: globalThis.fetch.preconnect }));
  try {
    await chat.render(0);
    await runFrames();
    const initial = chat.list().getState().data;
    expect(page.container.textContent).toContain("Reading");
    turns[1]!.parts[0]!.text = "Reading the file";
    await chat.render(1);
    expect(page.container.textContent).toContain("Reading the file");
    expect(chat.list().getState().data).toBe(initial);
    turns[0]!.parts[0]!.text = "Edited question";
    turns[1]!.parts[0]!.text = "New answer";
    await chat.render(2);
    expect(page.container.textContent).toContain("Edited question");
    expect(page.container.textContent).toContain("New answer");
    expect(page.container.textContent).not.toContain("Reading the file");
    turns[1]!.parts[0]!.text = "Completed answer";
    await chat.render(3);
    turns.push({ role: "user", ts: null, parts: [{ kind: "text", text: "Next question" }] });
    await chat.render(4);
    expect(page.container.textContent).toContain("Completed answer");
    expect(page.container.textContent).toContain("Next question");
  } finally { chat.restore(); }
});

test.each(["extend", "append"] as const)("a streaming delta can %s the live reply without changing the timeline data", async (mode) => {
  let timelineData: readonly ChatTimelineRow[] = [];
  function observeTimeline<Row extends ChatTimelineRow>(props: ChatTimelineProps<Row>) {
    timelineData = props.rows;
    // Mount the actual chat row renderers without relying on virtual measurements in happy-dom.
    return <>{props.rows.map((row, index) => <Fragment key={row.key}>{props.renderRow(row, index)}</Fragment>)}</>;
  }
  const loader = spyOn(timelineLoader, "useChatTimeline").mockReturnValue(observeTimeline);
  let deltaListener: ((frame: ConversationDeltaFrame) => void) | null = null;
  const onConversationDelta = (listener: typeof deltaListener) => { deltaListener = listener; };
  const paneId = `stable-live-row-${mode}`;
  fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    if (!String(input).includes("pane/conversation?")) return Response.json({ commands: [], prompt: null, outcomes: [] });
    return Response.json({ source: "codex-transcript", history_id: paneId, turns: [
      { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Earlier question" }] },
      { role: "assistant", ts: "2026-01-01T00:00:01Z", parts: [{ kind: "text", phase: "final_answer", text: "Earlier answer" }] },
      { role: "user", ts: "2026-01-01T00:00:02Z", parts: [{ kind: "text", text: "Another question" }] },
      ...(mode === "extend" ? [{ role: "assistant", ts: "2026-01-01T00:00:03Z", parts: [{ kind: "text", text: "Live reply" }] }] : []),
    ] });
  }, { preconnect: globalThis.fetch.preconnect }));
  const stream = (delta: string) => act(async () => {
    deltaListener?.({ type: "conversation-delta", pane_id: paneId, kind: "text", delta });
  });
  try {
    await page.render(<SettingsProvider><ChatView paneId={paneId} refreshKey={0} connected ended={false}
      agent="codex" agentStatus="working" onConversationDelta={onConversationDelta} /></SettingsProvider>);
    const beforeStream = timelineData;
    expect(beforeStream).toHaveLength(mode === "extend" ? 4 : 3);
    await stream("Live reply");
    expect(page.container.textContent).toContain("Live reply");
    const before = timelineData;
    expect(before).toHaveLength(4);
    await stream(" keeps growing");
    expect(page.container.textContent).toContain("Live reply keeps growing");
    expect(timelineData).toBe(before);
    for (const [index, row] of beforeStream.entries()) expect(timelineData[index]).toBe(row);
    if (mode === "append") {
      const removedKey = before.at(-1)?.key;
      await act(async () => { deltaListener?.({ type: "conversation-delta", pane_id: paneId, reset: true, resync: true }); });
      expect(timelineData).toHaveLength(3);
      await act(async () => { deltaListener?.({ type: "conversation-delta", pane_id: paneId, reset: true }); });
      await stream("A new reply");
      expect(timelineData).toHaveLength(4);
      expect(timelineData.at(-1)?.key).not.toBe(removedKey);
    }
  } finally {
    loader.mockRestore();
  }
});

function drawRows<Row extends ChatTimelineRow>(props: ChatTimelineProps<Row>) {
  return <>{props.rows.map((row, index) => <Fragment key={row.key}>{props.renderRow(row, index)}</Fragment>)}</>;
}

test("after a socket reconnect Chat waits for Codex's missing prefix and ignores a replaced reply", async () => {
  const loader = spyOn(timelineLoader, "useChatTimeline").mockReturnValue(drawRows);
  const paneId = "reconnect-codex";
  let history = "first";
  let listener: ((frame: ConversationDeltaFrame) => void) | null = null;
  const listen = (cb: typeof listener) => { listener = cb; };
  const stream = (item_id: string, delta: string) => act(async () => {
    listener?.({ type: "conversation-delta", pane_id: paneId, kind: "text", item_id, delta });
  });
  const turns = [{ role: "user", ts: "1", parts: [{ kind: "text", text: "Check" }] }];
  fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL) =>
    (typeof input === "string" ? input : input instanceof URL ? input.href : input.url).includes("pane/conversation?")
      ? Response.json({ source: "codex-transcript", history_id: history, turns })
      : Response.json({ commands: [], prompt: null, outcomes: [] }), { preconnect: globalThis.fetch.preconnect }));
  const render = (connected: boolean, refreshKey = 0) => page.render(<SettingsProvider>
    <ChatView paneId={paneId} refreshKey={refreshKey} connected={connected} ended={false}
      agent="codex" agentStatus="working" onConversationDelta={listen} />
  </SettingsProvider>);
  try {
    await render(true);
    await stream("a", "Old reply");
    await stream("b", "Current");
    expect(page.container.textContent).toContain("Current");
    await render(false);
    await render(true);
    await stream("b", " suffix");
    expect(page.container.textContent).not.toContain("suffix");
    await stream("a", "discarded");
    expect(page.container.textContent).not.toContain("discarded");
    turns.push({ role: "assistant", ts: "2", parts: [{ kind: "text", text: "Current missing suffix" }] });
    await render(true, 1);
    await stream("b", "!");
    expect(page.container.textContent).toContain("Current missing suffix!");
    expect(page.container.querySelectorAll(".chat-turn-agent")).toHaveLength(1);

    await render(false, 1);
    history = "other";
    turns.pop();
    await render(true, 2);
    await stream("a", "Other answer");
    expect(page.container.textContent).toContain("Other answer");
    expect(page.container.textContent).not.toContain("Current");
  } finally { loader.mockRestore(); }
});

test("an answer is marked as arriving only when it lands after the chat was opened", async () => {
  const loader = spyOn(timelineLoader, "useChatTimeline").mockReturnValue(drawRows);
  const paneId = "arriving-answer";
  const turns = [
    { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Earlier question" }] },
    { role: "assistant", ts: "2026-01-01T00:00:01Z", parts: [{ kind: "text", phase: "final_answer", text: "Earlier answer" }] },
  ];
  fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    if (!String(input).includes("pane/conversation?")) return Response.json({ commands: [], prompt: null, outcomes: [] });
    return Response.json({ source: "codex-transcript", history_id: paneId, turns });
  }, { preconnect: globalThis.fetch.preconnect }));
  const landed = Promise.withResolvers<void>();
  const view = (refreshKey: number) => page.render(<SettingsProvider><ChatView paneId={paneId} refreshKey={refreshKey} connected ended={false}
    agent="codex" agentStatus="idle" onRead={(_pane, read) => { if (read?.turns === 4) landed.resolve(); }} /></SettingsProvider>);
  const marked = () => [...page.container.querySelectorAll(".chat-turn-agent")].map((node) => node.getAttribute("data-fresh"));
  try {
    await view(0);
    expect(page.container.textContent).toContain("Earlier answer");
    expect(marked()).toEqual([null]);
    turns.push(
      { role: "user", ts: "2026-01-01T00:00:02Z", parts: [{ kind: "text", text: "Another question" }] },
      { role: "assistant", ts: "2026-01-01T00:00:03Z", parts: [{ kind: "text", phase: "final_answer", text: "New answer" }] },
    );
    await view(1);
    await landed.promise;
    await act(async () => {});
    expect(page.container.textContent).toContain("New answer");
    expect(marked().at(-1)).toBe("true");
    expect(marked().slice(0, -1)).toEqual([null]);
  } finally {
    loader.mockRestore();
  }
});

test("hiding ChatView discards an active live-stream overlay so a missed final reset never leaves stale text below the final answer", async () => {
  await loadChatTimeline();
  const prevWindowRaf = page.window.requestAnimationFrame;
  const prevGlobalRaf = globalThis.requestAnimationFrame;
  const runRaf = (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 0);
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: runRaf });
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, writable: true, value: runRaf });
  try {
    let phase: "running" | "done" = "running";
    let deltaListener: ((frame: ConversationDeltaFrame) => void) | null = null;
    const onConversationDelta = (listener: typeof deltaListener) => { deltaListener = listener; };

    let doneFetches = 0;
    fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("pane/conversation")) return Response.json({ commands: [], prompt: null, outcomes: [] });
      if (phase === "done") doneFetches += 1;
      return Response.json(
        phase === "running"
          ? { source: "codex-transcript", history_id: "h-hide", turns: [{ role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Check" }] }] }
          : {
            source: "codex-transcript",
            history_id: "h-hide",
            turns: [
              { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Check" }] },
              { role: "assistant", ts: "2026-01-01T00:00:01Z", end_ts: "2026-01-01T00:00:02Z", parts: [{ kind: "text", phase: "final_answer", text: "Done." }] },
            ],
          },
      );
    }, { preconnect: globalThis.fetch.preconnect }));

    let readTurns = 0;
    const finalRead = Promise.withResolvers<void>();
    const onRead = (_pane: string, info: { turns: number } | null) => {
      if (info) readTurns = info.turns;
      if (info?.turns === 2) finalRead.resolve();
    };
    const renderView = async (visible: boolean, agentStatus: "working" | "idle", refreshKey = 0) => {
      await page.render(createElement(SettingsProvider, null, createElement(ChatView, {
        paneId: "hide-overlay-pane",
        visible,
        refreshKey,
        connected: true,
        ended: false,
        agent: "codex",
        agentStatus,
        onConversationDelta,
        onRead,
      })));
    };

    await renderView(true, "working", 0);
    expect(deltaListener).not.toBeNull();
    await act(async () => {
      deltaListener?.({ type: "conversation-delta", pane_id: "hide-overlay-pane", kind: "text", delta: "Checking" });
    });
    expect(page.container.textContent).toContain("Checking");

    // Hide the tab while Codex finishes without delivering a final reset frame.
    await renderView(false, "working", 0);
    expect(deltaListener).toBeNull();
    phase = "done";

    // Return to the tab: final answer appears and stale "Checking" commentary is gone.
    await renderView(true, "idle", 1);
    await finalRead.promise;
    await act(async () => {});
    expect(doneFetches).toBeGreaterThanOrEqual(1);
    expect(readTurns).toBe(2);
    expect(page.container.textContent).toContain("Done.");
    expect(page.container.textContent).not.toContain("Checking");
  } finally {
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: prevWindowRaf });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, writable: true, value: prevGlobalRaf });
  }
});

test("draws an OMP reply before its first transcript exists and hands that mounted row to the record", async () => {
  await loadChatTimeline();
  const raf = (cb: FrameRequestCallback) => { cb(0); return 1; };
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: raf });
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, writable: true, value: raf });
  const paneId = "omp-first-reply";
  let deliver: ((frame: ConversationDeltaFrame) => void) | null = null;
  const listen = (cb: typeof deliver) => { deliver = cb; };
  let recorded = false;
  fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    if (!String(input).includes("pane/conversation")) return Response.json({ commands: [], prompt: null, outcomes: [] });
    return Response.json(recorded ? { source: "omp-transcript", history_id: "first-session", turns: [
      { role: "user", ts: "1", parts: [{ kind: "text", text: "Check" }] },
      { role: "assistant", ts: "2", parts: [{ kind: "text", phase: "final_answer", text: "Answer on disk" }] },
    ] } : { source: "scrollback", turns: [], unavailable: "not_found" });
  }, { preconnect: globalThis.fetch.preconnect }));
  const render = (refreshKey: number) => page.render(createElement(SettingsProvider, null, createElement(ChatView, {
    paneId, refreshKey, connected: true, ended: false, agent: "omp", agentStatus: "working", onConversationDelta: listen,
  })));
  await render(0);
  const chunk = (delta: string) => act(async () => { deliver?.({ type: "conversation-delta", pane_id: paneId, kind: "text", item_id: "m1:t", delta }); });
  await chunk("Ans");
  const answer = () => page.container.querySelector(".chat-turn-agent")?.closest("[data-chat-row]");
  expect(answer()?.textContent).toContain("Ans");
  const first = answer();
  await chunk("wer");
  expect(first?.textContent).toContain("Answer");
  await act(async () => { deliver?.({ type: "conversation-delta", pane_id: paneId, reset: true, final: true }); });
  recorded = true;
  await render(1);
  expect(answer() === first).toBe(true);
  expect(first?.textContent).toContain("Answer on disk");
  expect(page.container.querySelectorAll(".chat-turn-agent")).toHaveLength(1);
});

test("retires a settling pre-tool overlay even when the authoritative HTTP snapshot landed before final reset and follow-up returns 304", async () => {
  const prevWindowRaf = page.window.requestAnimationFrame;
  const prevGlobalRaf = globalThis.requestAnimationFrame;
  const runRaf = (cb: FrameRequestCallback) => { cb(0); return 1; };
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: runRaf });
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, writable: true, value: runRaf });
  try {
    let phase: "user" | "tool" = "user";
    let deltaListener: ((frame: ConversationDeltaFrame) => void) | null = null;
    const onConversationDelta = (listener: typeof deltaListener) => { deltaListener = listener; };
    const toolRead = Promise.withResolvers<void>();

    fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes("pane/conversation")) return Response.json({ commands: [], prompt: null, outcomes: [] });
      if (phase === "user") {
        return new Response(JSON.stringify({
          source: "pi-transcript",
          history_id: "h-304",
          turns: [{ role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Check" }] }],
        }), { status: 200, headers: { "content-type": "application/json", etag: "\"v1\"" } });
      }
      const inm = new Headers(init?.headers).get("if-none-match");
      if (inm === "\"v2\"") return new Response(null, { status: 304, headers: { etag: "\"v2\"" } });
      return new Response(JSON.stringify({
        source: "pi-transcript",
        history_id: "h-304",
        turns: [
          { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Check" }] },
          {
            role: "assistant",
            ts: "2026-01-01T00:00:01Z",
            parts: [
              { kind: "text", text: "Checking now." },
              { kind: "tool", name: "bash", summary: "git status", input: "git status", output: "" },
            ],
          },
        ],
      }), { status: 200, headers: { "content-type": "application/json", etag: "\"v2\"" } });
    }, { preconnect: globalThis.fetch.preconnect }));

    const onRead = (_pane: string, info: { turns: number } | null) => {
      if (info?.turns === 2) toolRead.resolve();
    };
    const renderView = async (refreshKey: number) => {
      await page.render(createElement(SettingsProvider, null, createElement(ChatView, {
        paneId: "pi-304-pane",
        visible: true,
        refreshKey,
        connected: true,
        ended: false,
        agent: "pi",
        agentStatus: "working",
        onConversationDelta,
        onRead,
      })));
    };

    await renderView(0);
    await act(async () => {
      deltaListener?.({ type: "conversation-delta", pane_id: "pi-304-pane", kind: "text", delta: "Checking now.", item_id: "m1:t" });
    });

    // HTTP snapshot lands with [text, tool] BEFORE the coalesced final reset arrives.
    phase = "tool";
    await renderView(1);
    await toolRead.promise;
    await act(async () => {});

    // Now final reset arrives; even with 304 on re-fetch, "Checking now." must appear exactly once.
    await act(async () => {
      deltaListener?.({ type: "conversation-delta", pane_id: "pi-304-pane", reset: true, final: true });
    });
    const text = page.container.textContent ?? "";
    expect(text.split("Checking now.").length - 1).toBe(1);
  } finally {
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: prevWindowRaf });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, writable: true, value: prevGlobalRaf });
  }
});

test("a PageUp typed in a text field is no reader input: a shrink and the scroll after it still follow", async () => {
  await page.render(createElement(SettingsProvider, null, createElement(ChatView, {
    paneId: "shrink-typed-key", refreshKey: 0, connected: true, ended: false, agent: null, agentStatus: "idle",
  })));
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);
  const field = page.window.document.createElement("textarea");
  page.container.append(field as unknown as Node);

  await act(async () => {
    field.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "PageUp", keyCode: 33, bubbles: true }));
    scroller.clientHeight = 627;
    resize(box(), scroller.clientHeight);
    scroller.scrollTop -= 190;
    scroll();
  });

  expect(scroller.scrollTop).toBe(1373);
  expect(jumps()).toHaveLength(0);
});

// Older turns: a conversation whose newest page says where the earlier one starts (its cursor).
const NEWEST_PAGE = [
  { role: "user", ts: "2026-01-01T00:00:10Z", parts: [{ kind: "text", text: "Newest question" }] },
  { role: "assistant", ts: "2026-01-01T00:00:11Z", parts: [{ kind: "text", phase: "final_answer", text: "Newest answer" }] },
];
const OLDEST_PAGE = [
  { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Oldest question" }] },
  { role: "assistant", ts: "2026-01-01T00:00:01Z", parts: [{ kind: "text", phase: "final_answer", text: "Oldest answer" }] },
];
/** Answers the newest page with cursor `c1`, and a page before `c1` with `older`; resolves `asked` when that page is asked for. */
function serveOlder(paneId: string, older: { cursor: string | null; turns: typeof OLDEST_PAGE }) {
  const asked = Promise.withResolvers<URL>();
  fetchSpy.mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost/");
    if (!url.pathname.endsWith("pane/conversation")) return Response.json({ commands: [], prompt: null, outcomes: [] });
    if (url.searchParams.get("before") === "c1") {
      asked.resolve(url);
      return Response.json({ source: "codex-transcript", history_id: paneId, cursor: older.cursor, turns: older.turns });
    }
    return Response.json({ source: "codex-transcript", history_id: paneId, cursor: "c1", turns: NEWEST_PAGE });
  }, { preconnect: globalThis.fetch.preconnect }));
  return asked.promise;
}
/** Draws the header, every row and the footer in the chat's scroller, without the list's virtual measurements. */
function drawAll<Row extends ChatTimelineRow>(props: ChatTimelineProps<Row>) {
  return <div className="chat-view" ref={props.scroller}>{props.header}{props.rows.map((row, index) => <Fragment key={row.key}>{props.renderRow(row, index)}</Fragment>)}{props.footer}</div>;
}
const drawAllRows = () => { const loader = spyOn(timelineLoader, "useChatTimeline").mockReturnValue(drawAll); undo.push(() => loader.mockRestore()); };
/** Resolves at the first DOM change after which `check` holds (at once if it already does). */
const drawn = (check: () => boolean) => new Promise<void>((resolve) => {
  if (check()) { resolve(); return; }
  const observer = new MutationObserver(() => { if (check()) { observer.disconnect(); resolve(); } });
  observer.observe(page.container as unknown as Node, { subtree: true, childList: true, characterData: true });
});
const olderButton = () => page.container.querySelector<HTMLButtonElement>(".chat-older");

test("the last older page goes above the newest turns and the transcript then says it begins there", async () => {
  drawAllRows();
  const paneId = "older-last-page";
  const asked = serveOlder(paneId, { cursor: null, turns: OLDEST_PAGE });
  const newest = Promise.withResolvers<void>(), all = Promise.withResolvers<void>();
  const onRead = (_pane: string, read: { turns: number } | null) => {
    if (read?.turns === 2) newest.resolve();
    if (read?.turns === 4) all.resolve();
  };
  await page.render(<SettingsProvider><ChatView paneId={paneId} refreshKey={0} connected ended={false} agent="codex" agentStatus="idle" onRead={onRead} /></SettingsProvider>);
  await newest.promise;
  await act(async () => {});
  expect(olderButton()?.textContent).toBe("Earlier messages");
  expect(page.container.textContent).not.toContain("beginning of conversation");

  await act(async () => { olderButton()?.click(); });
  expect((await asked).searchParams.get("prompts")).toBe("10");
  await all.promise;
  await act(async () => {});

  const text = page.container.textContent ?? "";
  expect(text.indexOf("Oldest answer")).toBeGreaterThanOrEqual(0);
  expect(text.indexOf("Oldest answer")).toBeLessThan(text.indexOf("Newest question"));
  expect(olderButton()).toBeNull();
  expect(text).toContain("beginning of conversation");
});

test("an older page that leaves the cursor where it was offers a retry", async () => {
  drawAllRows();
  const paneId = "older-stuck-cursor";
  const asked = serveOlder(paneId, { cursor: "c1", turns: [] });
  const newest = Promise.withResolvers<void>();
  const onRead = (_pane: string, read: { turns: number } | null) => { if (read?.turns === 2) newest.resolve(); };
  await page.render(<SettingsProvider><ChatView paneId={paneId} refreshKey={0} connected ended={false} agent="codex" agentStatus="idle" onRead={onRead} /></SettingsProvider>);
  await newest.promise;
  await act(async () => {});
  await act(async () => { olderButton()?.click(); });
  await asked;
  await drawn(() => olderButton()?.textContent === "Couldn't load earlier messages — retry");
  await act(async () => {});
  expect(olderButton()?.disabled).toBe(false);
  expect(page.container.textContent).not.toContain("beginning of conversation");
});

test("reading up to near the start of the loaded turns asks for the page before them", async () => {
  await loadChatTimeline();
  const paneId = "older-near-top";
  const asked = serveOlder(paneId, { cursor: null, turns: OLDEST_PAGE });
  const newest = Promise.withResolvers<void>();
  const onRead = (_pane: string, read: { turns: number } | null) => { if (read?.turns === 2) newest.resolve(); };
  scroller.scrollTop = scroller.scrollHeight;
  await page.render(createElement(SettingsProvider, null, createElement(ChatView, {
    paneId, refreshKey: 0, connected: true, ended: false, agent: "codex", agentStatus: "idle", onRead,
  })));
  await newest.promise;
  await act(async () => { scroll(); });

  await act(async () => {
    box().dispatchEvent(new page.window.WheelEvent("wheel", { deltaY: -1000, bubbles: true }) as unknown as Event);
    scroller.scrollTop = 120;
    scroll();
  });

  expect((await asked).searchParams.get("before")).toBe("c1");
});
