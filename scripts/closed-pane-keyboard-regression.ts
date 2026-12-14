import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { herdrRpc, paneClose, paneSplit, sessionSnapshot, tabClose } from "../apps/host/herdr/client.ts";

/**
 * The keyboard in a pane that closes, whoever closes it (its Close button, the command palette, herdr alone):
 * the pane shown in its place takes the keyboard, in the same tab or in the tab that opens when the closed
 * pane was its tab's last, and Back gets no entry for the closed pane. A focus outside the closed pane stays.
 */
export async function checkClosedPaneKeyboard(page: Page): Promise<void> {
  const until = async (check: () => Promise<boolean>, label: string): Promise<void> => {
    const deadline = Date.now() + 10_000;
    while (!(await check())) {
      assert.ok(Date.now() < deadline, `Timed out: ${label}`);
      await page.waitForTimeout(50);
    }
  };
  const selectedPaneId = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("ovis:selection") ?? "null")?.pane_id as string | undefined);
  const frame = (paneId: string) => page.locator(`.pane-frame:not(.is-hidden)[data-layout-pane="${paneId}"]`);
  // in the pane the page shows as the current one: a cached tab's frame stays mounted, hidden and inert, and a
  // keyboard there would type out of view
  const keyboardIn = (paneId: string) => page.evaluate((paneId) => {
    const active = document.activeElement;
    const shown = active instanceof HTMLElement && active.matches(".xterm-helper-textarea, .terminal-input-text")
      ? active.closest<HTMLElement>(".pane-frame.is-current:not(.is-hidden)") : null;
    return shown !== null && shown.getAttribute("data-layout-pane") === paneId && shown.getClientRects().length > 0;
  }, paneId);
  const settled = () => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)))));
  const before = await selectedPaneId();
  // the tab strip lists the open pane's workspace
  const workspaceId = (await sessionSnapshot()).panes.find((pane) => pane.pane_id === before)?.workspace_id;
  assert.ok(workspaceId, "a pane is selected before the check");
  const tab = await herdrRpc<{ tab: { tab_id: string }; root_pane: { pane_id: string } }>(
    "tab.create", { workspace_id: workspaceId, label: "closed pane keyboard", focus: false });
  const kept = tab.root_pane.pane_id;
  const tabs = [tab.tab.tab_id];
  const closeByPalette = async (): Promise<void> => {
    await page.keyboard.press("ControlOrMeta+Shift+k");
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await palette.getByRole("searchbox", { name: "Search panes and actions", exact: true }).fill("Close pane");
    await palette.getByRole("option", { name: "Close pane", exact: true }).click();
  };
  try {
    await page.locator(".tab-strip").getByRole("tab", { name: "closed pane keyboard", exact: true }).click();
    await until(async () => await selectedPaneId() === kept && await keyboardIn(kept), "the new tab's pane is open with the keyboard in it");
    const typeIn = async (paneId: string): Promise<void> => {
      await frame(paneId).locator(".pane-frame-body").click();
      await until(async () => await selectedPaneId() === paneId && await keyboardIn(paneId), `the keyboard is in the pressed pane ${paneId}`);
    };

    const byButton = (await paneSplit(kept, "right", false)).pane_id;
    await typeIn(byButton);
    const entries = await page.evaluate(() => window.history.length);
    await frame(byButton).getByRole("button", { name: "Close pane", exact: true }).click();
    await until(async () => await selectedPaneId() === kept, "the pane beside the one its Close button closed is open");
    await until(() => keyboardIn(kept), "the keyboard is in the pane that took the closed one's place");
    assert.equal(await page.evaluate(() => window.history.length), entries, "a closed pane leaves no entry for Back");

    const byPalette = (await paneSplit(kept, "right", false)).pane_id;
    await typeIn(byPalette);
    await closeByPalette();
    await until(async () => await selectedPaneId() === kept, "the pane beside the one the palette closed is open");
    await until(() => keyboardIn(kept), "the keyboard is in the pane left after the palette's Close pane");

    // the tab's last pane: the tab closes with it, and the keyboard goes to the pane of the tab that opens
    const lone = await herdrRpc<{ tab: { tab_id: string }; root_pane: { pane_id: string } }>(
      "tab.create", { workspace_id: workspaceId, label: "closed pane keyboard lone", focus: false });
    tabs.push(lone.tab.tab_id);
    await page.locator(".tab-strip").getByRole("tab", { name: "closed pane keyboard lone", exact: true }).click();
    await until(async () => await selectedPaneId() === lone.root_pane.pane_id && await keyboardIn(lone.root_pane.pane_id), "the lone pane's tab is open with the keyboard in it");
    await closeByPalette();
    await until(async () => await selectedPaneId() === kept, "the tab before the closed one is open");
    await until(() => keyboardIn(kept), "the keyboard is in the shown pane of the tab that opened, not in a hidden tab's");

    const byHerdr = (await paneSplit(kept, "right", false)).pane_id;
    await typeIn(byHerdr);
    await paneClose(byHerdr);
    await until(async () => await selectedPaneId() === kept, "the pane beside the one herdr closed is open");
    await until(() => keyboardIn(kept), "the keyboard is in the pane left after a close this page did not ask for");

    const elsewhere = (await paneSplit(kept, "right", false)).pane_id;
    await typeIn(elsewhere);
    // another workspace's row in the sidebar: the closing pane's own row and its tab are redrawn
    const focusedRow = () => page.evaluate(() => document.activeElement?.matches(".pane-item:not(.is-selected) .pane-select") === true);
    await page.evaluate(() => document.querySelector<HTMLElement>(".pane-item:not(.is-selected) .pane-select")?.focus());
    assert.equal(await focusedRow(), true, "the focus is in the sidebar before the pane closes");
    await paneClose(elsewhere);
    await until(async () => await selectedPaneId() === kept, "the pane beside the closed one is open while the focus is elsewhere");
    await settled();
    assert.equal(await focusedRow(), true, "a focus outside the closed pane stays where it is");

    // closing a background tab when the keyboard was not in it must not grab keyboard focus on the shown pane
    const bg = await herdrRpc<{ tab: { tab_id: string }; root_pane: { pane_id: string } }>(
      "tab.create", { workspace_id: workspaceId, label: "closed pane keyboard bg", focus: false });
    tabs.push(bg.tab.tab_id);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabClose(bg.tab.tab_id);
    await until(async () => !(await sessionSnapshot()).panes.some((pane) => pane.pane_id === bg.root_pane.pane_id), "the background tab is gone");
    await settled();
    assert.equal(await keyboardIn(kept), false, "closing a background tab without keyboard ownership does not steal focus");
    console.log("PASS a pane that closes, from this page or by herdr, hands the keyboard to the pane shown in its place, in its tab or the tab that opens, with no entry for Back, and leaves a focus that is elsewhere");
  } finally {
    for (const id of tabs) await tabClose(id).catch(() => undefined);
    await until(async () => (await selectedPaneId()) !== kept, "the selection left the closed tab").catch(() => undefined);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  }
}
