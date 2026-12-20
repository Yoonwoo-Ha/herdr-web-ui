import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";

import { KEY_BAR_LEAN_ITEMS, type KeyBarItem } from "../lib/keyBar.ts";
import { NO_STICKY_MODIFIERS } from "../lib/keys.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { KeyBar, type KeyBarProps } from "./KeyBar.tsx";

describe("KeyBar pinned slots and customizable Send", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage();
    page.setGlobals({ ResizeObserver: page.window.ResizeObserver });
  });

  afterEach(() => page.close());

  const renderBar = (overrides: Partial<KeyBarProps> = {}) => page.render(
    <SettingsProvider>
      <KeyBar items={KEY_BAR_LEAN_ITEMS} modifiers={NO_STICKY_MODIFIERS} onKey={() => {}} onToggleModifier={() => {}}
        onToggleKeyboard={() => {}} {...overrides} />
    </SettingsProvider>,
  );

  it("pins the keyboard toggle at the start and a trailing Send button at the end, outside the scrollable row", async () => {
    const onToggleKeyboard = mock(() => {});
    const onSend = mock(() => {});
    await renderBar({ onToggleKeyboard, onSend, floating: true });

    const bar = page.one(".key-bar");
    const children = [...bar.children].map((child) => [...child.classList]);
    expect(children[0]).toContain("key-bar-pinned-start");
    expect(children[1]).toContain("key-bar-row");
    expect(children[2]).toContain("key-bar-pinned-end");

    const keyboard = page.one<HTMLButtonElement>('.key-bar-pinned-start [data-key="keyboard"]');
    const send = page.one<HTMLButtonElement>('.key-bar-pinned-end [data-key="send"]');
    expect(bar.querySelector('.key-bar-row [data-key="keyboard"], .key-bar-row [data-key="send"]')).toBeNull();
    expect(send.getAttribute("aria-label")).toBe("Send");

    await act(async () => {
      keyboard.click();
      send.click();
    });
    expect(onToggleKeyboard).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("renders Send inline in the scrollable row when moved away from the end, and omits it when removed", async () => {
    const onSend = mock(() => {});
    const moved: KeyBarItem[] = [
      { type: "modifier", modifier: "ctrl" },
      { type: "control", control: "send" },
      { type: "key", key: "Escape" },
    ];
    await renderBar({ items: moved, onSend, floating: true });
    expect(page.container.querySelector(".key-bar-pinned-end")).toBeNull();
    const rowKeys = [...page.container.querySelectorAll<HTMLElement>(".key-bar-row > .key")].map((el) => el.dataset["key"]);
    expect(rowKeys).toEqual(["Control", "send", "Escape"]);
    await act(async () => page.one<HTMLButtonElement>('.key-bar-row [data-key="send"]').click());
    expect(onSend).toHaveBeenCalledTimes(1);

    const removed: KeyBarItem[] = [{ type: "key", key: "Escape" }];
    await renderBar({ items: removed, onSend, floating: true });
    expect(page.container.querySelector('[data-key="send"]')).toBeNull();
  });

  it("keeps a trailing Send inside the row when pinTrailingSend is false (editor mode)", async () => {
    await renderBar({ onSend: () => {}, pinTrailingSend: false, floating: true });
    expect(page.container.querySelector(".key-bar-pinned-end")).toBeNull();
    expect(page.one('.key-bar-row [data-key="send"]')).toBeDefined();
  });

  it("hides Send when onSend is omitted and disables it with the bar", async () => {
    const onSend = mock(() => {});
    await renderBar();
    expect(page.container.querySelector('[data-key="send"]')).toBeNull();
    expect(page.container.querySelector(".key-bar-pinned-end")).toBeNull();

    await renderBar({ disabled: true, onSend });
    const send = page.one<HTMLButtonElement>('[data-key="send"]');
    expect(send.disabled).toBe(true);
    await act(async () => send.click());
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps the key bar stacked above the terminal and gives the floating pill top clearance", async () => {
    await renderBar({ floating: true });
    const floatingBar = page.one(".key-bar");
    expect(floatingBar.className).toContain("relative");
    expect(floatingBar.className).toContain("z-[1]");
    expect(floatingBar.className).toContain("mt-[var(--space-1)]");

    await renderBar();
    const dockedBar = page.one(".key-bar");
    expect(dockedBar.className).toContain("relative");
    expect(dockedBar.className).toContain("z-[1]");
  });
});
