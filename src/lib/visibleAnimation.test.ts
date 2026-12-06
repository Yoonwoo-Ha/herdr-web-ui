import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { StatusMark } from "../components/StatusMark.tsx";
import { openPage, type Page } from "./page.fixture.ts";
import { observeVisibleAnimation, VISIBLE_ANIMATION_VAR } from "./visibleAnimation.ts";

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  readonly observed = new Set<Element>();
  disconnected = false;
  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeIntersectionObserver.instances.push(this);
  }
  observe(target: Element): void { this.observed.add(target); }
  unobserve(target: Element): void { this.observed.delete(target); }
  disconnect(): void { this.disconnected = true; this.observed.clear(); }
  emit(updates: Array<{ target: Element; isIntersecting: boolean }>): void {
    const entries = updates.map(({ target, isIntersecting }) => ({
      target,
      isIntersecting,
    }) as IntersectionObserverEntry);
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}

describe("visibleAnimation", () => {
  let page: Page;
  let visibilityState: DocumentVisibilityState;
  let savedIO: PropertyDescriptor | undefined;

  beforeEach(() => {
    FakeIntersectionObserver.instances = [];
    page = openPage();
    visibilityState = "visible";
    savedIO = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");

    Object.defineProperty(page.window.document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
    Object.defineProperty(globalThis, "IntersectionObserver", {
      configurable: true,
      writable: true,
      value: FakeIntersectionObserver,
    });
  });

  afterEach(async () => {
    await page.close();
    if (savedIO) Object.defineProperty(globalThis, "IntersectionObserver", savedIO);
    else Reflect.deleteProperty(globalThis, "IntersectionObserver");
  });

  const makeEl = () => {
    const el = page.window.document.createElement("span") as unknown as HTMLElement;
    page.container.appendChild(el as unknown as Node);
    return el;
  };

  it.each([true, false])("realigns the breathing dot after it becomes visible (mounted offscreen: %s)", async (offscreen) => {
    await page.render(createElement(StatusMark, { status: "working", indicators: "classic" }));
    const dot = page.one<HTMLSpanElement>(".sidebar-status-dot");
    const breathing = { animationName: "sidebar-breathe", startTime: 150 };
    Object.defineProperty(dot, "getAnimations", { value: () => [breathing] });
    const io = FakeIntersectionObserver.instances[0]!;
    const start = async () => {
      const event = new page.window.Event("animationstart", { bubbles: true });
      Object.defineProperty(event, "animationName", { value: "sidebar-breathe" });
      await act(async () => { dot.dispatchEvent(event as unknown as Event); });
    };
    if (!offscreen) {
      await start();
      expect(breathing.startTime).toBe(0);
    }
    io.emit([{ target: dot, isIntersecting: false }]);
    expect(dot.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("paused");
    if (offscreen) {
      await start();
      expect(breathing.startTime).toBe(150);
    }
    // The same CSSAnimation resumed at its own saved offset, without a second animationstart.
    breathing.startTime = 400;
    io.emit([{ target: dot, isIntersecting: true }]);
    expect(dot.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("running");
    expect(breathing.startTime).toBe(0);
  });

  it("shares a single IntersectionObserver across elements and toggles paused/running on intersection", () => {
    const a = makeEl();
    const b = makeEl();
    const stopA = observeVisibleAnimation(a);
    const stopB = observeVisibleAnimation(b);

    expect(FakeIntersectionObserver.instances).toHaveLength(1);
    const io = FakeIntersectionObserver.instances[0]!;
    expect(io.observed.size).toBe(2);
    expect(a.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("running");
    expect(b.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("running");

    io.emit([{ target: a, isIntersecting: false }]);
    expect(a.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("paused");
    expect(b.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("running");

    io.emit([{ target: a, isIntersecting: true }]);
    expect(a.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("running");

    stopA();
    expect(a.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("");
    expect(io.observed.has(a)).toBe(false);
    expect(io.disconnected).toBe(false);

    stopB();
    expect(b.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("");
    expect(io.disconnected).toBe(true);
  });

  it("pauses all registered elements while the document is hidden and resumes only intersecting ones", () => {
    const a = makeEl();
    const b = makeEl();
    const stopA = observeVisibleAnimation(a);
    const stopB = observeVisibleAnimation(b);
    const io = FakeIntersectionObserver.instances[0]!;
    io.emit([{ target: b, isIntersecting: false }]);

    visibilityState = "hidden";
    page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
    expect(a.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("paused");
    expect(b.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("paused");

    visibilityState = "visible";
    page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
    expect(a.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("running");
    expect(b.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("paused");

    stopA();
    stopB();
  });

  it("degrades gracefully when IntersectionObserver is unavailable while still tracking visibility", () => {
    Reflect.deleteProperty(globalThis, "IntersectionObserver");
    Object.defineProperty(page.window, "IntersectionObserver", { configurable: true, value: undefined });

    const el = makeEl();
    const stop = observeVisibleAnimation(el);
    expect(el.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("running");

    visibilityState = "hidden";
    page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
    expect(el.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("paused");

    visibilityState = "visible";
    page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
    expect(el.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("running");

    stop();
    expect(el.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("");
  });
});
