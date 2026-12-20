import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { cancelPulseSelection, COPY_PULSE_CLASS, pulseSelection } from "./copyPulse.ts";
import { openPage, type Page } from "./page.fixture.ts";

describe("pulseSelection", () => {
  let page: Page;

  beforeEach(() => { page = openPage(); });
  afterEach(async () => { await page.close(); });

  function buildHost(): { host: HTMLDivElement; screen: HTMLDivElement; selection: HTMLDivElement } {
    const doc = document;
    const host = doc.createElement("div");
    const screen = doc.createElement("div");
    screen.className = "xterm-screen";
    const selection = doc.createElement("div");
    selection.className = "xterm-selection";
    const box = doc.createElement("div");
    box.style.cssText = "position:absolute;top:16px;left:8px;width:40px;height:16px;background-color:rgba(80, 140, 255, 0.3);";
    selection.appendChild(box);
    screen.appendChild(selection);
    host.appendChild(screen);
    doc.body.appendChild(host);
    return { host, screen, selection };
  }

  it("clones selection boxes into a compositor pulse layer and removes it on finish", () => {
    const { host, screen } = buildHost();
    const listeners = new Map<string, () => void>();
    let cancelled = 0;
    const origCreateElement = document.createElement.bind(document);
    document.createElement = ((tag: string) => {
      const el = origCreateElement(tag);
      (el as unknown as { animate: unknown }).animate = () => ({
        cancel: () => { cancelled += 1; listeners.get("cancel")?.(); },
        addEventListener: (event: string, fn: () => void) => { listeners.set(event, fn); },
      });
      return el;
    }) as typeof document.createElement;

    pulseSelection(host);
    const layer = screen.querySelector<HTMLElement>(`:scope > .${COPY_PULSE_CLASS}`);
    expect(layer).not.toBeNull();
    expect(layer!.children.length).toBe(1);
    expect((layer!.children[0] as HTMLElement).style.width).toBe("40px");

    // A second copy replaces the running pulse cleanly
    pulseSelection(host);
    expect(cancelled).toBe(1);
    expect(screen.querySelectorAll(`:scope > .${COPY_PULSE_CLASS}`).length).toBe(1);

    // Clearing selection immediately cancels and removes the pulse layer
    cancelPulseSelection(host);
    expect(cancelled).toBe(2);
    expect(screen.querySelector(`:scope > .${COPY_PULSE_CLASS}`)).toBeNull();
  });

  it("skips animation when prefers-reduced-motion is active", () => {
    const { host, screen } = buildHost();
    const spy = spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
    }) as MediaQueryList);
    try {
      pulseSelection(host);
      expect(screen.querySelector(`:scope > .${COPY_PULSE_CLASS}`)).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});
