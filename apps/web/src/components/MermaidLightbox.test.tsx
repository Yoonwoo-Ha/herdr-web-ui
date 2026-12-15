import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import * as settingsModule from "../lib/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import { MermaidLightbox } from "./MermaidLightbox.tsx";

let savedMutationObserver: PropertyDescriptor | undefined;
let page: Page;

beforeEach(() => {
  page = openPage("https://ovis.test/");
  savedMutationObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, writable: true, value: page.window.MutationObserver });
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
    if (savedMutationObserver) Object.defineProperty(globalThis, "MutationObserver", savedMutationObserver);
    else Reflect.deleteProperty(globalThis, "MutationObserver");
    savedMutationObserver = undefined;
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
});
