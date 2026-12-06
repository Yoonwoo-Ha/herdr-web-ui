import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { AnimatedHeight } from "./AnimatedHeight.tsx";

class FakeResizeObserver {
  static readonly arrivals = new Map<Element, () => void>();
  private readonly observed = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element): void {
    this.observed.add(target);
    FakeResizeObserver.arrivals.set(target, () => {
      this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
    });
  }
  unobserve(target: Element): void {
    this.observed.delete(target);
    FakeResizeObserver.arrivals.delete(target);
  }
  disconnect(): void {
    for (const target of this.observed) this.unobserve(target);
  }
}

describe("AnimatedHeight", () => {
  let page: Page;
  let savedRO: PropertyDescriptor | undefined;

  beforeEach(() => {
    FakeResizeObserver.arrivals.clear();
    page = openPage();
    savedRO = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: FakeResizeObserver,
    });
  });

  afterEach(async () => {
    await page.close();
    if (savedRO) Object.defineProperty(globalThis, "ResizeObserver", savedRO);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  });

  it("follows content growth independently and keeps a closed disclosure collapsed", async () => {
    const render = (open: boolean) => page.render(createElement("div", null,
      createElement(AnimatedHeight, { open, children: createElement("p", null, "one") }),
      createElement(AnimatedHeight, { open: true, children: createElement("p", null, "two") }),
    ));
    await render(true);
    const [first, second] = [...page.container.querySelectorAll<HTMLElement>(".animated-height-content")];
    if (!first || !second) throw new Error("Expected two disclosure bodies");
    const grow = (target: HTMLElement, height: number) => {
      target.getBoundingClientRect = () => new page.window.DOMRect(0, 0, 200, height);
      FakeResizeObserver.arrivals.get(target)?.();
    };

    await act(async () => { grow(first, 42); grow(second, 86); });
    expect(first.parentElement?.style.height).toBe("42px");
    expect(second.parentElement?.style.height).toBe("86px");

    await render(false);
    await act(async () => { grow(first, 70); grow(second, 120); });
    expect(first.parentElement?.style.height).toBe("0px");
    expect(first.textContent).toBe("");
    expect(second.parentElement?.style.height).toBe("120px");
  });
});
