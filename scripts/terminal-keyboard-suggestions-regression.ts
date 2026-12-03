/**
 * The terminal's inputs ask a phone keyboard for no word suggestions: the input line and xterm's
 * helper textarea say autocomplete="off" (with autocorrect, autocapitalize and spellcheck off), the
 * attribute Chrome on Android turns into TYPE_TEXT_FLAG_NO_SUGGESTIONS.
 */
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { workspaceClose, workspaceCreate } from "../server/herdr/client.ts";
import { withBrowserPage } from "./browser-page.ts";
import { openLens } from "./header-lens.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";

export async function checkTerminalKeyboardSuggestions(browser: Browser, origin: string): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-suggestions-")));
  let workspaceId: string | null = null;
  try {
    const created = await workspaceCreate({ cwd: root, label: "ovis-test-suggestions" });
    workspaceId = created.workspace.workspace_id;
    await withBrowserPage(browser, {
      viewport: { width: 412, height: 915 },
      contextOptions: { isMobile: true, hasTouch: true },
      settings: { language: "en", terminalInputMode: "line" },
      url: `${origin}/?pane=${encodeURIComponent(created.root_pane.pane_id)}`,
    }, async ({ page }) => {
      const line = page.locator(".terminal-input-text");
      await line.waitFor();
      for (const [name, field] of [["the input line", line], ["xterm's helper textarea", page.locator(".xterm-helper-textarea")]] as const) {
        await field.waitFor({ state: "attached" });
        const attributes = await field.evaluate((node) => Object.fromEntries(["autocomplete", "autocorrect", "autocapitalize", "spellcheck"].map((name) => [name, node.getAttribute(name)])));
        assert.deepEqual(attributes, { autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false" }, `${name} asks the keyboard for no suggestions`);
      }
      await openLens(page, "chat");
      const composer = page.getByRole("textbox", { name: "Message", exact: true });
      await composer.waitFor();
      assert.notEqual(await composer.getAttribute("autocomplete"), "off", "the chat composer keeps its suggestions");
      console.log("PASS the terminal's input line and xterm's textarea ask the keyboard for no suggestions (autocomplete=off); the chat composer keeps them");
    });
  } finally {
    if (workspaceId) await workspaceClose(workspaceId).catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await withLiveBrowser({ tempPrefix: "ovis-suggestions-state-" }, ({ browser, origin }) => checkTerminalKeyboardSuggestions(browser, origin));
}
