import type { Locator } from "playwright-core";

/** Closes every tab of a pane's document panel, each by its own close; the panel goes with the last. */
export async function closeDocuments(panel: Locator, press: (close: Locator) => Promise<void> = (close) => close.click()): Promise<void> {
  const tabs = panel.getByRole("tab");
  for (let left = await tabs.count(); left > 0; left = await tabs.count()) await press(panel.locator(".doc-panel-item.is-active .doc-panel-tab-close"));
  await panel.waitFor({ state: "detached" });
}
