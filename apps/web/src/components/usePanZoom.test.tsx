import { afterEach, beforeEach, expect, it } from "bun:test";
import { act, useState } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { usePanZoom, zoomAt } from "./usePanZoom.ts";

let page: Page;

beforeEach(() => { page = openPage(); });
afterEach(async () => { await page.close(); });

function PanZoomProbe() {
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const { view, dragging, onPointerDown, onPointerMove, onPointerUp, onPointerCancel } = usePanZoom(stage);
  return <div
    ref={setStage}
    className="pan-zoom-stage"
    data-dragging={dragging}
    style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
    onPointerDown={onPointerDown}
    onPointerMove={onPointerMove}
    onPointerUp={onPointerUp}
    onPointerCancel={onPointerCancel}
  />;
}

function pointer(target: EventTarget, type: string, { x = 100, y = 100, pointerId = 1 } = {}): void {
  target.dispatchEvent(new page.window.PointerEvent(type, {
    bubbles: true,
    clientX: x,
    clientY: y,
    pointerId,
    pointerType: "touch",
  }) as unknown as Event);
}

it("zooms around the requested point and clamps to the supported range", () => {
  expect(zoomAt({ scale: 2, x: 10, y: 20 }, 2, 100, 80)).toEqual({ scale: 4, x: -80, y: -40 });
  expect(zoomAt({ scale: 16, x: 0, y: 0 }, 2, 100, 100)).toEqual({ scale: 16, x: 0, y: 0 });
  expect(zoomAt({ scale: 1, x: 0, y: 0 }, 0.1, 100, 100)).toEqual({ scale: 0.5, x: 50, y: 50 });
});

it("uses a non-passive wheel zoom anchored to the pointer position", async () => {
  await page.render(<PanZoomProbe />);
  const stage = page.one<HTMLElement>(".pan-zoom-stage");
  stage.getBoundingClientRect = () => ({ left: 10, top: 20, right: 310, bottom: 220, width: 300, height: 200, x: 10, y: 20, toJSON: () => ({}) });
  // happy-dom's WheelEvent lacks the inherited MouseEvent coordinates and modifiers.
  const wheelAtPointer = (deltaY: number, ctrlKey: boolean) => Object.assign(
    new page.window.WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY }),
    { clientX: 110, clientY: 120, ctrlKey },
  );
  const wheel = wheelAtPointer(-100, false);

  await act(async () => { stage.dispatchEvent(wheel as unknown as Event); });

  expect(wheel.defaultPrevented).toBe(true);
  const afterWheel = zoomAt({ scale: 1, x: 0, y: 0 }, Math.exp(0.15), 100, 100);
  expect(stage.style.transform).toBe(`translate(${afterWheel.x}px, ${afterWheel.y}px) scale(${afterWheel.scale})`);

  const pinch = wheelAtPointer(-10, true);
  await act(async () => { stage.dispatchEvent(pinch as unknown as Event); });
  expect(pinch.defaultPrevented).toBe(true);
  const afterPinch = zoomAt(afterWheel, Math.exp(0.1), 100, 100);
  expect(stage.style.transform).toBe(`translate(${afterPinch.x}px, ${afterPinch.y}px) scale(${afterPinch.scale})`);
});

it("pans one pointer and pinches with two pointers while tracking the dragging state", async () => {
  await page.render(<PanZoomProbe />);
  const stage = page.one<HTMLElement>(".pan-zoom-stage");
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200, x: 0, y: 0, toJSON: () => ({}) });

  await act(async () => {
    pointer(stage, "pointerdown", { x: 20, y: 30 });
    pointer(stage, "pointermove", { x: 32, y: 47 });
    pointer(stage, "pointerup", { x: 32, y: 47 });
  });
  expect(stage.style.transform).toBe("translate(12px, 17px) scale(1)");
  expect(stage.dataset.dragging).toBe("false");

  await act(async () => {
    pointer(stage, "pointerdown", { x: 20, y: 30, pointerId: 1 });
    pointer(stage, "pointerdown", { x: 60, y: 30, pointerId: 2 });
    pointer(stage, "pointermove", { x: 80, y: 30, pointerId: 2 });
  });
  // The stationary finger at (20, 30) stays on the same content point (8, 13).
  expect(stage.style.transform).toBe("translate(8px, 10.5px) scale(1.5)");
  expect(stage.dataset.dragging).toBe("true");

  await act(async () => { pointer(stage, "pointercancel", { x: 80, y: 30, pointerId: 2 }); });
  expect(stage.dataset.dragging).toBe("true");
  await act(async () => { pointer(stage, "pointerup", { x: 20, y: 30, pointerId: 1 }); });
  expect(stage.dataset.dragging).toBe("false");
});
