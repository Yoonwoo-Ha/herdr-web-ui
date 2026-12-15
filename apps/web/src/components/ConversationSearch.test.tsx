import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ConversationSearch } from "./ConversationSearch.tsx";

describe("ConversationSearch", () => {
  let page: Page;
  let savedMutationObserver: PropertyDescriptor | undefined;

  beforeEach(() => {
    savedMutationObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
    page = openPage("http://localhost:7317/");
    Object.defineProperty(globalThis, "MutationObserver", {
      configurable: true,
      writable: true,
      value: page.window.MutationObserver,
    });
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
  });

  afterEach(async () => {
    await page.close();
    if (savedMutationObserver) Object.defineProperty(globalThis, "MutationObserver", savedMutationObserver);
    else Reflect.deleteProperty(globalThis, "MutationObserver");
  });

  it("mounts as a palette-stacked UiDialog, guards IME Escape, and dismisses on normal Escape", async () => {
    const fetched = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(async () => Response.json({ matches: [], cursor: null, history_id: "h1" }), globalThis.fetch),
    );
    let closed = 0;
    try {
      await page.render(
        <SettingsProvider>
          <ConversationSearch
            paneId="p1"
            agent="claude"
            historyId="h1"
            title="Release"
            onClose={() => { closed += 1; }}
            onPick={async () => "shown"}
          />
        </SettingsProvider>,
      );

      const scrim = document.querySelector<HTMLElement>(".modal-scrim.palette-scrim");
      const dialog = document.querySelector<HTMLElement>('.conversation-search[role="dialog"]');
      const input = document.querySelector<HTMLInputElement>('.conversation-search input[type="search"]');
      expect(scrim).not.toBeNull();
      expect(scrim!.style.zIndex).toBe("var(--z-palette)");
      expect(dialog).not.toBeNull();
      expect(input).not.toBeNull();
      expect(document.activeElement).toBe(input);

      // IME composition Escape must not dismiss the dialog
      const imeEvent = new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      Object.defineProperty(imeEvent, "isComposing", { value: true });
      await act(async () => { input!.dispatchEvent(imeEvent as unknown as Event); });
      expect(closed).toBe(0);

      const keyCode229 = new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      Object.defineProperty(keyCode229, "keyCode", { value: 229 });
      await act(async () => { input!.dispatchEvent(keyCode229 as unknown as Event); });
      expect(closed).toBe(0);

      // Normal Escape dismisses the dialog
      await act(async () => {
        input!.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
      });
      expect(closed).toBe(1);

      // Capture-phase Escape intercepts even when an outside terminal element steals focus and stops bubble propagation
      const terminal = document.body.appendChild(document.createElement("textarea"));
      let terminalSawEscape = false;
      terminal.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          terminalSawEscape = true;
          event.stopPropagation();
        }
      });
      terminal.focus();
      await act(async () => {
        terminal.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
      });
      terminal.remove();
      expect(terminalSawEscape).toBe(false);
      expect(closed).toBe(2);
    } finally {
      fetched.mockRestore();
    }
  });
});
