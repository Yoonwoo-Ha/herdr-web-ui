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

/** Runs `change`, then waits until the hook's observer (registered earlier, so called earlier) has seen it. */
async function mutate(change: () => void): Promise<void> {
  await act(async () => {
    const seen = new Promise<void>((resolve) => {
      const after = new page.window.MutationObserver(() => { after.disconnect(); resolve(); });
      after.observe(page.window.document.body, { childList: true, subtree: true, attributes: true });
    });
    change();
    await seen;
  });
}

it("rescans the page only for mutations that can change coverage, not for a streamed reply's nodes", async () => {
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
  scans.mockClear();
  await mutate(() => { dialog.remove(); });
  expect(scans).toHaveBeenCalled();
});
