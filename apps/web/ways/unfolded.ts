import type { Page } from "playwright-core";

/** The settings as of somebody who has every fold of theirs open, also one that comes later: for a walk that is about what stands there, and not about the way to it. */
export const unfolded = (page: Page): Promise<unknown> => page.addInitScript(() => {
  const open = (): void => { for (const fold of document.querySelectorAll<HTMLDetailsElement>("[role=dialog] details:not([open], [data-met])")) { fold.dataset["met"] = ""; fold.open = true; } };
  new MutationObserver(open).observe(document, { childList: true, subtree: true });
});
