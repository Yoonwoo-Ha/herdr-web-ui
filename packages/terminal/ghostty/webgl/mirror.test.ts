import { expect, jest, test } from "bun:test";
import { openPage } from "../../../../apps/web/bridge/lib/page.fixture.ts";
import type { GlHost } from "./host.ts";
import { createGlRows } from "./rows.ts";

test("an unfocused split's text mirror catches up during continuous output and after quiet", async () => {
  const page = openPage();
  jest.useFakeTimers();
  // Exercise the shared timer fallback without waiting for a browser animation frame.
  page.setGlobals({ requestAnimationFrame: undefined });
  const text = document.createElement("div");
  page.container.append(text);
  const host = {
    counts: { mirrorWrites: 0 }, addPane: () => () => {}, onRepaint: () => () => {},
    show() {}, layoutChanged() {}, freePane() {},
  } as unknown as GlHost;
  const unexpected = (): never => { throw new Error("unexpected GPU work"); };
  const layer = createGlRows(text, host, unexpected, unexpected, unexpected);
  const update = (step: number) => layer.paint((visit) => {
    const cells = String(step).split("").map((char) => ({ text: char, wide: false }));
    visit(0, [{ x: 0, fg: null, bg: null, flags: 0, cells }]);
    return true;
  }, () => null);
  try {
    layer.fit({ cols: 10, rows: 2, cellW: 8, cellH: 16 }, false);
    for (let step = 0; step < 60; step++) {
      if (step === 30) layer.fit({ cols: 11, rows: 3, cellW: 8, cellH: 16 }, false);
      update(step);
      jest.advanceTimersByTime(100);
      if (step === 48) expect(host.counts.mirrorWrites).toBe(0);
      if (step === 53) expect(Number(text.textContent)).toBeGreaterThanOrEqual(49);
    }
    expect(text.textContent).not.toBe("59");
    jest.advanceTimersByTime(650);
    expect(text.textContent).toBe("59");
    update(60);
    page.container.dispatchEvent(new page.window.Event("pointerdown") as unknown as Event);
    expect(text.textContent).toBe("60");
  } finally {
    layer.dispose();
    jest.useRealTimers();
    await page.close();
  }
});
