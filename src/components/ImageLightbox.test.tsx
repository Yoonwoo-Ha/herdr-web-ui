import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { ImageLightbox } from "./ImageLightbox.tsx";
import * as settingsModule from "../lib/settings.ts";
import type { GalleryImage } from "../lib/imageViewer.ts";

const domGlobals = ["ResizeObserver", "HTMLElement", "Element", "Node"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
let page: Page;

beforeEach(() => {
  page = openPage("https://ovis.test/");
  for (const [key, value] of Object.entries({ languages: ["en"], userAgent: "test", maxTouchPoints: 0 })) {
    Object.defineProperty(page.window.navigator, key, { configurable: true, value });
  }
  for (const key of domGlobals) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: page.window.ResizeObserver });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, writable: true, value: page.window.HTMLElement });
  Object.defineProperty(globalThis, "Element", { configurable: true, writable: true, value: page.window.Element });
  Object.defineProperty(globalThis, "Node", { configurable: true, writable: true, value: page.window.Node });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({
    settings: settingsModule.DEFAULT_SETTINGS,
    resolvedLanguage: "en",
  }) as ReturnType<typeof settingsModule.useSettings>);
});

afterEach(async () => {
  await page.close();
  mock.restore();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved.clear();
});

const gallery = (names: string[]): GalleryImage[] =>
  names.map((name, i) => ({ src: `blob:https://ovis.test/image-${i}`, name, file: name }));

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Image viewer"]')!;

function pointer(target: EventTarget, type: string, { x = 100, y = 100, pointerId = 1, button = 0 } = {}): void {
  target.dispatchEvent(new page.window.PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    pointerId,
    button,
    buttons: type === "pointerup" ? 0 : 1,
    pointerType: "mouse",
  }) as unknown as Event);
}

it("closes on stage backdrop click while keeping image clicks, drags, and double-click zoom open", async () => {
  let closed = 0;
  await page.render(<ImageLightbox images={gallery(["single.png"])} index={0} onClose={() => { closed += 1; }} />);

  const root = dialog();
  expect(root.querySelector(".image-lightbox-strip")).toBeNull();
  const stage = root.querySelector<HTMLElement>(".image-lightbox-stage")!;
  const canvas = root.querySelector<HTMLElement>(".image-lightbox-canvas")!;
  const img = root.querySelector<HTMLImageElement>(".image-lightbox-canvas img")!;

  // Clicking directly on the image (even when pointer capture retargets click to stage) must not close.
  await act(async () => {
    pointer(img, "pointerdown", { x: 200, y: 200 });
    pointer(stage, "pointerup", { x: 200, y: 200 });
    stage.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event);
  });
  expect(closed).toBe(0);

  // Bare click on the image must not close either.
  await act(async () => { img.click(); });
  expect(closed).toBe(0);

  // Double-clicking the image zooms without closing.
  await act(async () => {
    img.dispatchEvent(new page.window.MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }) as unknown as Event);
  });
  expect(closed).toBe(0);
  expect(canvas.style.transform).not.toContain("scale(1)");

  // Dragging across the backdrop pans without closing.
  await act(async () => {
    pointer(stage, "pointerdown", { x: 40, y: 40 });
    pointer(stage, "pointermove", { x: 75, y: 55 });
    pointer(stage, "pointerup", { x: 75, y: 55 });
    stage.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event);
  });
  expect(closed).toBe(0);

  // Clicking on the backdrop outside the image (no drag) closes the lightbox.
  await act(async () => {
    pointer(canvas, "pointerdown", { x: 20, y: 20 });
    pointer(stage, "pointerup", { x: 20, y: 20 });
    stage.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event);
  });
  expect(closed).toBe(1);

  // Synthetic click on the backdrop outside the image also closes.
  await act(async () => { canvas.click(); });
  expect(closed).toBe(2);
});

it("renders a multi-image filmstrip that switches the active image and resets zoom", async () => {
  let closed = 0;
  await page.render(<ImageLightbox images={gallery(["first.png", "second.png", "third.png"])} index={0} onClose={() => { closed += 1; }} />);

  const root = dialog();
  expect(root.classList.contains("has-strip")).toBe(true);
  const thumbs = () => [...root.querySelectorAll<HTMLButtonElement>(".image-lightbox-thumb")];
  expect(thumbs()).toHaveLength(3);
  expect(thumbs().map((button) => button.classList.contains("is-active"))).toEqual([true, false, false]);
  expect(thumbs()[0]!.getAttribute("aria-current")).toBe("true");
  expect(thumbs()[1]!.getAttribute("aria-current")).toBeNull();
  expect(root.querySelector(".image-lightbox-name")?.textContent).toBe("first.png");
  expect(root.querySelector(".image-lightbox-count")?.textContent).toBe("1 of 3");

  // Zoom in first so we verify switching images resets the view to fit.
  await act(async () => { root.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!.click(); });
  expect(root.querySelector<HTMLElement>(".image-lightbox-canvas")!.style.transform).not.toContain("scale(1)");

  // Click the third thumbnail.
  await act(async () => { thumbs()[2]!.click(); });
  expect(closed).toBe(0);
  expect(root.querySelector(".image-lightbox-name")?.textContent).toBe("third.png");
  expect(root.querySelector(".image-lightbox-count")?.textContent).toBe("3 of 3");
  expect(thumbs().map((button) => button.classList.contains("is-active"))).toEqual([false, false, true]);
  expect(thumbs()[2]!.getAttribute("aria-current")).toBe("true");
  expect(root.querySelector<HTMLElement>(".image-lightbox-canvas")!.style.transform).toContain("scale(1)");

  // Keyboard ArrowLeft steps back to the second image and updates the active filmstrip ring.
  await act(async () => {
    window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }) as unknown as Event);
  });
  expect(root.querySelector(".image-lightbox-name")?.textContent).toBe("second.png");
  expect(root.querySelector(".image-lightbox-count")?.textContent).toBe("2 of 3");
  expect(thumbs().map((button) => button.classList.contains("is-active"))).toEqual([false, true, false]);
});

it("reads a thumbnail's picture only once the thumbnail comes into the strip's view", async () => {
  const watched = new Map<Element, (shown: boolean) => void>();
  class StripObserver {
    constructor(private readonly report: IntersectionObserverCallback) {}
    observe(node: Element): void {
      watched.set(node, (shown) => this.report([{ isIntersecting: shown, target: node } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
    disconnect(): void {}
  }
  saved.set("IntersectionObserver", Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver"));
  Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, writable: true, value: StripObserver });
  await page.render(<ImageLightbox images={gallery(["first.png", "second.png", "third.png"])} index={0} onClose={() => {}} />);

  const thumbs = [...dialog().querySelectorAll<HTMLButtonElement>(".image-lightbox-thumb")];
  const read = () => thumbs.map((thumb) => thumb.querySelector("img")!.getAttribute("src"));
  expect(read()).toEqual([null, null, null]);

  await act(async () => { watched.get(thumbs[1]!)!(false); });
  expect(read()).toEqual([null, null, null]);

  await act(async () => { watched.get(thumbs[1]!)!(true); });
  expect(read()).toEqual([null, "blob:https://ovis.test/image-1", null]);
  expect(dialog().querySelector<HTMLImageElement>(".image-lightbox-canvas img")!.getAttribute("src")).toBe("blob:https://ovis.test/image-0");
});
