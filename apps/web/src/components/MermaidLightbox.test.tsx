import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import * as settingsModule from "../lib/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import { MermaidLightbox } from "./MermaidLightbox.tsx";

let page: Page;

beforeEach(() => {
  page = openPage("https://ovis.test/");
  page.setGlobals({ MutationObserver: page.window.MutationObserver });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({
    settings: DEFAULT_SETTINGS,
    resolvedLanguage: "en",
  }) as ReturnType<typeof settingsModule.useSettings>);
});

afterEach(async () => {
  try {
    await page.close();
  } finally {
    mock.restore();
  }
});

describe("MermaidLightbox UiDialog controls", () => {
  it("supports keyboard zoom/pan, wheel zoom on portal-mounted stage, and Escape dismissal", async () => {
    let closed = 0;
    await page.render(
      <MermaidLightbox
        svg='<svg viewBox="0 0 100 50"><rect width="100" height="50" /></svg>'
        onClose={() => { closed += 1; }}
      />,
    );

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Diagram"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.getAttribute("aria-modal")).toBe("true");
    const zoom = dialog!.querySelector<HTMLElement>(".mermaid-lightbox-zoom")!;
    const stage = dialog!.querySelector<HTMLElement>(".mermaid-lightbox-stage")!;
    const canvas = dialog!.querySelector<HTMLElement>(".mermaid-lightbox-canvas")!;
    expect(zoom.textContent).toBe("100%");

    // Keyboard '+' zooms in and '0' resets to fit.
    await act(async () => {
      window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(zoom.textContent).toBe("125%");
    expect(canvas.style.transform).toContain("scale(1.25)");

    await act(async () => {
      window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(zoom.textContent).toBe("100%");

    // Wheel zoom attaches even when stage mounts inside Base UI's portal.
    await act(async () => {
      const wheel = new page.window.WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true });
      Object.defineProperties(wheel, { clientX: { value: 100 }, clientY: { value: 100 } });
      stage.dispatchEvent(wheel as unknown as Event);
    });
    expect(zoom.textContent).not.toBe("100%");

    // Arrow key pans.
    const beforePan = canvas.style.transform;
    await act(async () => {
      window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(canvas.style.transform).not.toBe(beforePan);

    // Escape closes via UiDialog.
    await act(async () => {
      document.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(closed).toBe(1);
  });

  /** A phone's viewer: the canvas is 360 by 700, and a chart in it is drawn as wide or as high as that lets it be. */
  const phone = (): void => {
    const sizes = { offsetWidth: 360, offsetHeight: 700 };
    for (const [name, value] of Object.entries(sizes)) Object.defineProperty(page.window.HTMLElement.prototype, name, { configurable: true, get: () => value });
  };
  const shown = () => {
    const canvas = document.body.querySelector<HTMLElement>(".mermaid-lightbox-canvas")!;
    const [, x, y, scale] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(canvas.style.transform)!;
    return { x: Number(x), y: Number(y), scale: Number(scale) };
  };

  it("opens a chart that fits only with tiny words at its own size, around the spot tapped", async () => {
    phone();
    // 900 by 700 fits a 360 wide canvas at 0.4, 280 high and 210 from its top
    await page.render(<MermaidLightbox svg='<svg viewBox="0 0 900 700"><text>a</text></svg>' at={{ x: 0.5, y: 0.5 }} onClose={() => {}} />);
    const view = shown();
    expect(view.scale).toBeCloseTo(2.5, 5);
    // the chart's middle is the canvas's middle
    expect(view.x + 180 * view.scale).toBeCloseTo(180, 5);
    expect(view.y + 350 * view.scale).toBeCloseTo(350, 5);
    // Fit to screen still shows all of it
    await act(async () => { document.body.querySelector<HTMLButtonElement>('button[aria-label="Fit to screen"]')!.click(); });
    expect(shown()).toEqual({ x: 0, y: 0, scale: 1 });
  });

  it("starts at the chart's top when it was opened by its button, and never past the chart's edge", async () => {
    phone();
    await page.render(<MermaidLightbox svg='<svg viewBox="0 0 900 2100"><text>a</text></svg>' onClose={() => {}} />);
    // fits at 1/3: 300 wide, 30 from the left, the canvas's whole height
    expect(shown().scale).toBeCloseTo(3, 5);
    expect(shown().y).toBeCloseTo(0, 5);
    expect(shown().x + 180 * 3).toBeCloseTo(180, 5);
  });

  it("opens and zooms a very tall chart to its own size, past the usual limit", async () => {
    phone();
    // fits at 1/30: its words are readable at 30 times that, and the usual limit is 16
    await page.render(<MermaidLightbox svg='<svg viewBox="0 0 900 21000"><text>a</text></svg>' onClose={() => {}} />);
    expect(shown().scale).toBeCloseTo(30, 5);
    const press = async (label: string, times = 1): Promise<void> => {
      for (let count = 0; count < times; count++) await act(async () => { document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(); });
    };
    await press("Zoom in");
    expect(shown().scale).toBeGreaterThan(30);
    await press("Fit to screen");
    expect(shown()).toEqual({ x: 0, y: 0, scale: 1 });
    // and back to it by hand: button, key, wheel
    await press("Zoom in", 15);
    await act(async () => { window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }) as unknown as Event); });
    expect(shown().scale).toBeGreaterThan(30);
    await press("Fit to screen");
    const wheel = new page.window.WheelEvent("wheel", { deltaY: -2400, bubbles: true, cancelable: true });
    Object.defineProperties(wheel, { clientX: { value: 180 }, clientY: { value: 350 } });
    await act(async () => { document.body.querySelector(".mermaid-lightbox-stage")!.dispatchEvent(wheel as unknown as Event); });
    expect(shown().scale).toBeGreaterThan(30);
    // it still ends, at twice the chart's own size
    await press("Zoom in", 10);
    expect(shown().scale).toBe(60);
    expect(document.body.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!.disabled).toBe(true);
  });

  it("keeps a chart that is readable as it fits", async () => {
    phone();
    await page.render(<MermaidLightbox svg='<svg viewBox="0 0 400 300"><text>a</text></svg>' at={{ x: 0, y: 0 }} onClose={() => {}} />);
    expect(shown()).toEqual({ x: 0, y: 0, scale: 1 });
  });
});
