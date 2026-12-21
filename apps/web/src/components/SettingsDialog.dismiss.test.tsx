import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, useState } from "react";

import type { AppActions } from "../lib/actions.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import type { UpdatesModel } from "../lib/updates.ts";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { UiDialog } from "./ui/Dialog.tsx";

const noop = (): void => {};
const UPDATES = {
  status: null, error: null, busy: false, needsReload: false, reload: null, notes: null, installed: null,
  request: async () => undefined, failure: null, offered: null,
} as unknown as UpdatesModel;

describe("what closes Settings", () => {
  let page: Page;
  let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
  let logged: ReturnType<typeof spyOn<typeof console, "error">>;
  let closes: number;

  const start = (url = "http://localhost/"): void => {
    page = openPage(url);
    page.setGlobals({
      ResizeObserver: page.window.ResizeObserver, MutationObserver: page.window.MutationObserver,
      CSS: page.window.CSS, __HERDR_TEST_HOOKS__: true, __APP_VERSION__: "0.5.18",
    });
    Object.defineProperty(page.window.HTMLElement.prototype, "getClientRects", {
      configurable: true, value: () => [new page.window.DOMRect(0, 0, 100, 30)],
    });
  };
  beforeEach(() => {
    closes = 0;
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) =>
      new URL(input instanceof Request ? input.url : String(input), "http://localhost").pathname.endsWith("/agent-catalog")
        ? Response.json({ platform: "linux", agents: [] }) : new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
    logged = spyOn(console, "error");
  });
  afterEach(async () => {
    try { await page.close(); } finally { fetch.mockRestore(); logged.mockRestore(); }
  });

  function Harness({ overPreview = false, linkPage = null }: { overPreview?: boolean; linkPage?: string | null }) {
    const [open, setOpen] = useState(false);
    return <SettingsProvider>
      <button type="button" data-id="opener" onClick={() => setOpen(true)}>Open settings</button>
      <SettingsDialog open={open} overPreview={overPreview} linkPage={linkPage} onClose={() => { closes += 1; setOpen(false); }} onUsageLogin={noop} onOpenPane={noop}
        actions={{} as AppActions} updates={UPDATES} auth={null} herdrVersion={null} security={{} as SecurityFacts}
        onEnableNotifications={async () => ({ ok: true }) as never} saveError={null} savePaused={false} saveRetrying={false} onRetrySave={noop} />
    </SettingsProvider>;
  }
  const opener = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('[data-id="opener"]')!;
  const settings = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Settings"], [role="dialog"][aria-label="Key bar"]');
  const search = (): HTMLInputElement => settings()!.querySelector<HTMLInputElement>('input[type="search"]')!;
  const openSettings = async (props: Parameters<typeof Harness>[0] = {}): Promise<void> => {
    await page.render(<Harness {...props} />);
    await act(async () => { opener().focus(); opener().click(); });
    expect(settings()).not.toBeNull();
  };
  const escape = async (over: { isComposing?: boolean; keyCode?: number } = {}): Promise<void> => {
    const event = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    for (const [key, value] of Object.entries(over)) Object.defineProperty(event, key, { value });
    await act(async () => { (document.activeElement ?? document.body).dispatchEvent(event); });
  };
  const press = async (target: Element): Promise<void> => {
    await act(async () => { target.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })); });
  };

  it("Escape empties a search first, and closes only then", async () => {
    start();
    await openSettings();
    await page.type(search(), "font");
    await escape();
    expect(search().value).toBe("");
    expect(document.activeElement === search()).toBe(true);
    expect(closes).toBe(0);
    await escape();
    expect(closes).toBe(1);
    expect(settings()).toBeNull();
    expect(document.activeElement === opener()).toBe(true);
  });

  it("an Escape that ends a Korean, Japanese or Chinese composition is the input method's", async () => {
    start();
    await openSettings();
    await page.type(search(), "\uae00\uaf34");
    await act(async () => { search().focus(); });
    await escape({ isComposing: true });
    await escape({ keyCode: 229 });
    expect(search().value).toBe("\uae00\uaf34");
    expect(closes).toBe(0);
  });

  it("Escape leaves the key bar's page before it closes Settings", async () => {
    start();
    await openSettings({ linkPage: "terminal" });
    const edit = [...settings()!.querySelectorAll("button")].find((button) => button.textContent === "Edit key bar")!;
    await act(async () => { edit.click(); });
    expect(settings()!.getAttribute("aria-label")).toBe("Key bar");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Back to settings");
    await escape();
    expect(settings()!.getAttribute("aria-label")).toBe("Settings");
    expect(document.activeElement === edit).toBe(true);
    expect(closes).toBe(0);
    await escape();
    expect(closes).toBe(1);
  });

  it("a press on the backdrop closes it, and one inside does not", async () => {
    start();
    await openSettings();
    await press(settings()!);
    expect(closes).toBe(0);
    await press(settings()!.closest(".modal-scrim")!);
    expect(closes).toBe(1);
    expect(settings()).toBeNull();
  });

  it("over an open file preview, Escape closes Settings alone, though the focus is still in the preview", async () => {
    start();
    let previewCloses = 0;
    function OverPreview() {
      const [open, setOpen] = useState(true);
      return <><UiDialog open paused={open} aria-label="Preview" onClose={() => { previewCloses += 1; }}><button type="button" data-id="in-preview">File</button></UiDialog>
        <SettingsProvider><SettingsDialog open={open} overPreview onClose={() => { closes += 1; setOpen(false); }} onUsageLogin={noop} onOpenPane={noop}
          actions={{} as AppActions} updates={UPDATES} auth={null} herdrVersion={null} security={{} as SecurityFacts}
          onEnableNotifications={async () => ({ ok: true }) as never} saveError={null} savePaused={false} saveRetrying={false} onRetrySave={noop} /></SettingsProvider></>;
    }
    await page.render(<OverPreview />);
    expect(settings()).not.toBeNull();
    await act(async () => { document.querySelector<HTMLElement>('[data-id="in-preview"]')!.focus(); });
    await escape();
    expect([closes, previewCloses]).toEqual([1, 0]);
  });

  it("the notice of a Settings that could not be drawn is a dialog too: the focus on Close, and back when it goes", async () => {
    start("http://localhost/?crash=settings");
    logged.mockImplementation(() => {});
    for (const leave of [() => escape(), () => press(settings()!.closest(".modal-scrim")!)]) {
      const before = closes;
      await openSettings();
      const notice = settings()!;
      expect(notice.querySelector('[role="alert"]')).not.toBeNull();
      expect(page.container.contains(notice)).toBe(true);
      expect(document.activeElement?.textContent).toBe("Close");
      await press(notice);
      await escape({ isComposing: true });
      expect(closes).toBe(before);
      await leave();
      expect(closes).toBe(before + 1);
      expect(settings()).toBeNull();
      expect(document.activeElement === opener()).toBe(true);
    }
  });
});
