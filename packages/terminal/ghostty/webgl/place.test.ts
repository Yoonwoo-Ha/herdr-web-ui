import { expect, test } from "bun:test";
import { openPage } from "../../../../apps/web/bridge/lib/page.fixture.ts";
import type { GlHost } from "./host.ts";
import { PanePlace } from "./place.ts";

test("a terminal is placed anew once its grid is no longer larger than its pane", async () => {
  const page = openPage();
  try {
    page.setGlobals({ MutationObserver: page.window.MutationObserver });
    page.container.innerHTML = '<div class="pane-terminal" data-larger-grid><div></div></div>';
    const terminal = page.one(".pane-terminal"), layer = terminal.firstElementChild as HTMLElement;
    let top = 8;
    const { promise: told, resolve: layoutChanged } = Promise.withResolvers<void>();
    layer.getBoundingClientRect = () => ({ left: 0, top, right: 80, bottom: top + 16 }) as DOMRect;
    terminal.getBoundingClientRect = () => ({ left: 0, top: 0 }) as DOMRect;
    for (const [side, size] of [["clientWidth", 80], ["clientHeight", 100]] as const) Object.defineProperty(terminal, side, { value: size });
    const place = new PanePlace(layer, { size: { width: 80, height: 100 }, backdropBox: () => ({ left: 0, top: 0 }), layoutChanged } as unknown as GlHost);
    expect(place.read(1)?.y).toBe(8);
    // it has whole rows again, and what is left over is shared above and below them (terminal.css)
    top = 15;
    terminal.removeAttribute("data-larger-grid");
    await told;
    expect(place.read(1)?.y).toBe(15);
    place.dispose();
  } finally { await page.close(); }
});
