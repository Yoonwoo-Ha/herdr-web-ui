import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act, createElement, Fragment, type ComponentProps } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import * as i18n from "../lib/i18n.ts";
import { paneStorageId } from "../../shared/machines.ts";
import { readChatPosition } from "../lib/chatScrollMemory.ts";
import type { ConversationDeltaFrame } from "../lib/conversationStream.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ChatView } from "./ChatView.tsx";
import type { ChatTimelineProps, ChatTimelineRow } from "./ChatTimeline.tsx";
import * as timelineLoader from "./chatTimelineLoader.ts";
const { loadChatTimeline } = timelineLoader;

/** while set, each scrollTop change with where it came from: what moved the view under a held stroke (once in a loaded full fast run) */
let heldWrites: string[] | null = null;
class Scroller {
  clientHeight = 758;
  clientWidth = 600;
  scrollHeight = 2000;
  top = 0;
  get scrollTop(): number { return this.top; }
  set scrollTop(value: number) {
    const next = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));
    if (heldWrites && next !== this.top) heldWrites.push(`${this.top} -> ${next} at ${new Error().stack?.split("\n").slice(3, 10).map((line) => line.trim()).join(" < ")}`);
    this.top = next;
  }
}

const descriptors = new Map<string, PropertyDescriptor | undefined>();
let page: Page;
let scroller: Scroller;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let translationSpy: ReturnType<typeof spyOn<typeof i18n, "useT">>;
const translateEnglish: i18n.Translate = (key, vars) => i18n.translate("en", key, vars);
const observers = new Set<TestResizeObserver>();
const listResize = Symbol.for("ovis.test.legendListResize");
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
const resize = (target: Element, height: number) => {
  const contentRect = new DOMRect(0, 0, 600, height);
  const size = [{ blockSize: height, inlineSize: 600 }];
  const entries = [{ target, contentRect, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size }];
  for (const observer of observers) {
    if (observer.targets.has(target)) observer.callback(entries);
  }
  const notify: unknown = Object.getOwnPropertyDescriptor(target, listResize)?.value;
  if (typeof notify === "function") notify(entries);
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
  while (target !== null && target !== box() && !targets.has(target) && !Object.hasOwn(target, listResize)) target = target.parentElement;
  if (!target || target === box()) throw new Error("The list did not observe its item");
  resize(target, height);
};

beforeEach(() => {
  page = openPage();
  // Keep the translator stable across renders, even after suites that mock useT.
  translationSpy = spyOn(i18n, "useT").mockReturnValue(translateEnglish);
  scroller = new Scroller();
  heldWrites = null;
  const proto = page.window.HTMLElement.prototype;
  const bounds = proto.getBoundingClientRect;
  const query = proto.querySelector;
  const isScroller = (element: HTMLElement) => element.classList.contains("chat-view");
  const px = (dimension: "clientHeight" | "clientWidth" | "scrollHeight") => ({
    configurable: true, get(this: HTMLElement) { return isScroller(this) || (dimension === "scrollHeight" && this.classList.contains("chat-transcript-virtual")) ? scroller[dimension] : 0; },
  });
  const nativeScrollTo = proto.scrollTo;
  Object.defineProperties(proto, {
    scrollTo: { configurable: true, value(this: HTMLElement, options: ScrollToOptions) {
      if (!isScroller(this)) return nativeScrollTo.call(this, options.left ?? this.scrollLeft, options.top ?? this.scrollTop);
      // The fixture supplies browser/list offsets explicitly; only pane paging moves the viewport here.
      if (options.behavior === "instant" && options.top !== undefined) this.scrollTop = options.top;
    } },
    onscrollend: { configurable: true, value: null },
    clientHeight: px("clientHeight"), clientWidth: px("clientWidth"), scrollHeight: px("scrollHeight"),
    scrollTop: { configurable: true, get(this: HTMLElement) { return isScroller(this) ? scroller.scrollTop : 0; }, set(this: HTMLElement, top: number) { if (isScroller(this)) scroller.scrollTop = top; } },
    getBoundingClientRect: { configurable: true, value(this: HTMLElement) {
      return isScroller(this) ? new page.window.DOMRect(0, 0, scroller.clientWidth, scroller.clientHeight) : bounds.call(this);
    } },
    querySelector: { configurable: true, value(this: HTMLElement, selector: string) {
      const escaped = /^\[data-chat-row="(.*)"\]$/.exec(selector)?.[1];
      if (escaped === undefined) return query.call(this, selector);
      const key = escaped.replace(/\\(.)/g, "$1");
      return [...this.querySelectorAll("[data-chat-row]")].find((node) => node.getAttribute("data-chat-row") === key) ?? null;
    } },
  });
  page.window.innerWidth = 1440;
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
  page.window.cancelAnimationFrame = () => {};
  const values = {
    Node: page.window.Node, Element: page.window.Element, HTMLElement: page.window.HTMLElement, HTMLDivElement: page.window.HTMLDivElement,
    DOMRect: page.window.DOMRect, CSS: page.window.CSS,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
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

afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
  translationSpy.mockRestore();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  descriptors.clear();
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
    paneId, pageScroll, refreshKey: 0, connected: true, ended: false, agent: null, agentStatus: "idle",
  })));
  box().style.lineHeight = "20px";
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

test.each(["wheel", "input-less"] as const)(
  "a late virtual list correction keeps following, but %s scrolling leaves the end",
  async (input) => {
    scroller.scrollTop = scroller.scrollHeight;
    await mountVirtualChat(`late-list-correction-${input}`);
    await act(async () => { scroll(); });
    expect(scroller.scrollTop).toBe(1242);

    // The virtual list re-anchors after measuring, with no net change in scroll height.
    await act(async () => { measure(121); scroller.scrollTop -= 61; });
    expect(jumps()).toHaveLength(0);
    expect(scroller.scrollTop).toBe(1242);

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
    expect(scroller.scrollTop).toBe(1181);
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
  scroller.scrollTop = scroller.scrollHeight;
  await mountVirtualChat(`fingers-${input}`);
  await act(async () => { scroll(); });
  expect(scroller.scrollTop).toBe(1242);

  await act(async () => {
    heldWrites = [];
    fingers("touchstart", [200]);
    if (input === "two fingers") fingers("touchstart", [200, 300]);
    scroller.scrollHeight += 300;
    measure(400);
  });
  const moves = heldWrites ?? [];
  heldWrites = null;
  if (scroller.scrollTop !== 1242) throw new Error(`the held stroke let the view move to ${scroller.scrollTop}: ${moves.join(" || ")}`);
  expect(scroller.scrollTop).toBe(1242);
  if (input === "two fingers") {
    // the first finger up, the second still down: the stroke goes on
    await act(async () => { fingers("touchend", [300]); });
    expect(scroller.scrollTop).toBe(1242);
  }
  await act(async () => { fingers(input === "two fingers" ? "touchend" : "touchcancel", []); });
  expect(scroller.scrollTop).toBe(1542);
  expect(jumps()).toHaveLength(0);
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

test("an answer is marked as arriving only when it lands after the chat was opened", async () => {
  function drawRows<Row extends ChatTimelineRow>(props: ChatTimelineProps<Row>) {
    return <>{props.rows.map((row, index) => <Fragment key={row.key}>{props.renderRow(row, index)}</Fragment>)}</>;
  }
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
