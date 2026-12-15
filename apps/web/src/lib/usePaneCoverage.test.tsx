import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act, createElement } from "react";

import { openPage, type Page } from "./page.fixture.ts";
import { usePaneCoverage } from "./usePaneCoverage.ts";

let page: Page;
let restoreGlobals: () => void;
let coverage: ReturnType<typeof usePaneCoverage>;

function Harness({ contentKey }: { contentKey: string }) {
  coverage = usePaneCoverage({ contentKey });
  return null;
}

beforeEach(() => {
  page = openPage();
  const saved = { MutationObserver: globalThis.MutationObserver, Element: globalThis.Element };
  Object.assign(globalThis, { MutationObserver: page.window.MutationObserver, Element: page.window.Element });
  restoreGlobals = () => Object.assign(globalThis, saved);
});

afterEach(async () => {
  mock.restore();
  try {
    await page.close();
  } finally {
    restoreGlobals();
  }
});

/** Runs `change`, then waits until the hook's observer and its coalesced animation frame have run. */
async function mutate(change: () => void): Promise<void> {
  await act(async () => {
    const seen = new Promise<void>((resolve) => {
      const after = new page.window.MutationObserver(() => { after.disconnect(); resolve(); });
      after.observe(page.window.document.body, { childList: true, subtree: true, attributes: true });
    });
    change();
    await seen;
    await new Promise<void>((resolve) => { page.window.requestAnimationFrame(() => resolve()); });
  });
}

it("rescans the page only for mutations that can change coverage, not for a streamed reply's nodes or unrelated class toggles", async () => {
  const document = page.window.document;
  const row = document.createElement("div");
  row.setAttribute("data-chat-row", "live");
  document.body.appendChild(row);
  await page.render(createElement(Harness, { contentKey: "pane" }));
  expect(coverage).toEqual({ dialogCover: false, webDialogCover: false, contentReady: false });

  const scans = spyOn(document, "querySelectorAll");
  for (let chunk = 0; chunk < 5; chunk++) {
    await mutate(() => {
      const strong = document.createElement("strong");
      strong.textContent = `chunk ${chunk}`;
      row.appendChild(strong);
      row.firstElementChild?.remove();
    });
  }
  expect(scans).not.toHaveBeenCalled();

  // Unrelated class toggles (e.g. sidebar selection/hover) must not force document-wide coverage reflows.
  const sidebarRow = document.createElement("div");
  sidebarRow.className = "sidebar-row";
  document.body.appendChild(sidebarRow);
  await mutate(() => {
    sidebarRow.classList.add("is-selected");
    sidebarRow.classList.remove("is-selected");
  });
  expect(scans).not.toHaveBeenCalled();

  await mutate(() => {
    const content = document.createElement("div");
    content.setAttribute("data-pane-content", "pane");
    row.appendChild(content);
  });
  expect(coverage.contentReady).toBe(true);

  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  scans.mockClear();
  await mutate(() => { document.body.appendChild(dialog); });
  expect(scans).toHaveBeenCalled();
  // Attribute toggles on a coverage node itself still trigger a scan.
  scans.mockClear();
  await mutate(() => { dialog.classList.add("is-open"); });
  expect(scans).toHaveBeenCalled();
  scans.mockClear();
  await mutate(() => { dialog.remove(); });
  expect(scans).toHaveBeenCalled();
});

it("coalesces multiple coverage mutations in the same animation frame into one scan batch", async () => {
  const document = page.window.document;
  await page.render(createElement(Harness, { contentKey: "pane" }));
  const frames: FrameRequestCallback[] = [];
  const origRaf = Reflect.get(page.window, "requestAnimationFrame") as typeof page.window.requestAnimationFrame;
  const origCaf = Reflect.get(page.window, "cancelAnimationFrame") as typeof page.window.cancelAnimationFrame;
  Object.defineProperty(page.window, "requestAnimationFrame", {
    configurable: true,
    value: (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; },
  });
  Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
  const scans = spyOn(document, "querySelectorAll");
  try {
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        const seen = new Promise<void>((resolve) => {
          const after = new page.window.MutationObserver(() => { after.disconnect(); resolve(); });
          after.observe(document.body, { childList: true, subtree: true, attributes: true });
        });
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        document.body.appendChild(dialog);
        await seen;
      });
    }
    expect(frames).toHaveLength(1);
    expect(scans).not.toHaveBeenCalled();
    await act(async () => { frames.shift()!(performance.now()); });
    expect(frames).toHaveLength(0);
    // One update() pass scans document.querySelectorAll once per check (3 calls total; 3 uncoalesced mutations would be 9+).
    const calls = scans.mock.calls.filter(([selector]) => selector === "[data-pane-content]");
    expect(calls).toHaveLength(1);
  } finally {
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: origRaf });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: origCaf });
  }
});
