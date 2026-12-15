import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";

import { KEY_BAR_LEAN_ITEMS, type KeyBarItem } from "../lib/keyBar.ts";
import { NO_STICKY_MODIFIERS } from "../lib/keys.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { KeyBar } from "./KeyBar.tsx";

describe("KeyBar pinned slots and customizable Send", () => {
  const BAR_GLOBALS = ["ResizeObserver", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  let page: Page;
  let kept: Map<string, PropertyDescriptor | undefined>;

  beforeEach(() => {
    page = openPage();
    kept = new Map(BAR_GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: page.window.requestAnimationFrame.bind(page.window) });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: page.window.cancelAnimationFrame.bind(page.window) });
  });

  afterEach(async () => {
    try {
      for (const [name, descriptor] of kept) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    } finally {
      await page.close();
    }
  });

  it("pins the keyboard toggle at the start and a trailing Send button at the end, outside the scrollable row", async () => {
    const onToggleKeyboard = mock(() => {});
    const onSend = mock(() => {});
    await page.render(
      <SettingsProvider>
        <KeyBar
          items={KEY_BAR_LEAN_ITEMS}
          modifiers={NO_STICKY_MODIFIERS}
          onKey={() => {}}
          onToggleModifier={() => {}}
          onToggleKeyboard={onToggleKeyboard}
          onSend={onSend}
          floating
        />
      </SettingsProvider>,
    );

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
    await page.render(
      <SettingsProvider>
        <KeyBar
          items={moved}
          modifiers={NO_STICKY_MODIFIERS}
          onKey={() => {}}
          onToggleModifier={() => {}}
          onToggleKeyboard={() => {}}
          onSend={onSend}
          floating
        />
      </SettingsProvider>,
    );
    expect(page.container.querySelector(".key-bar-pinned-end")).toBeNull();
    const rowKeys = [...page.container.querySelectorAll<HTMLElement>(".key-bar-row > .key")].map((el) => el.dataset["key"]);
    expect(rowKeys).toEqual(["Control", "send", "Escape"]);
    await act(async () => page.one<HTMLButtonElement>('.key-bar-row [data-key="send"]').click());
    expect(onSend).toHaveBeenCalledTimes(1);

    const removed: KeyBarItem[] = [{ type: "key", key: "Escape" }];
    await page.render(
      <SettingsProvider>
        <KeyBar
          items={removed}
          modifiers={NO_STICKY_MODIFIERS}
          onKey={() => {}}
          onToggleModifier={() => {}}
          onToggleKeyboard={() => {}}
          onSend={onSend}
          floating
        />
      </SettingsProvider>,
    );
    expect(page.container.querySelector('[data-key="send"]')).toBeNull();
  });

  it("keeps a trailing Send inside the row when pinTrailingSend is false (editor mode)", async () => {
    await page.render(
      <SettingsProvider>
        <KeyBar
          items={KEY_BAR_LEAN_ITEMS}
          modifiers={NO_STICKY_MODIFIERS}
          onKey={() => {}}
          onToggleModifier={() => {}}
          onToggleKeyboard={() => {}}
          onSend={() => {}}
          pinTrailingSend={false}
          floating
        />
      </SettingsProvider>,
    );
    expect(page.container.querySelector(".key-bar-pinned-end")).toBeNull();
    expect(page.one('.key-bar-row [data-key="send"]')).toBeDefined();
  });

  it("hides Send when onSend is omitted and disables it with the bar", async () => {
    const onSend = mock(() => {});
    await page.render(
      <SettingsProvider>
        <KeyBar
          items={KEY_BAR_LEAN_ITEMS}
          modifiers={NO_STICKY_MODIFIERS}
          onKey={() => {}}
          onToggleModifier={() => {}}
          onToggleKeyboard={() => {}}
        />
      </SettingsProvider>,
    );
    expect(page.container.querySelector('[data-key="send"]')).toBeNull();
    expect(page.container.querySelector(".key-bar-pinned-end")).toBeNull();

    await page.render(
      <SettingsProvider>
        <KeyBar
          disabled
          items={KEY_BAR_LEAN_ITEMS}
          modifiers={NO_STICKY_MODIFIERS}
          onKey={() => {}}
          onToggleModifier={() => {}}
          onToggleKeyboard={() => {}}
          onSend={onSend}
        />
      </SettingsProvider>,
    );
    const send = page.one<HTMLButtonElement>('[data-key="send"]');
    expect(send.disabled).toBe(true);
    await act(async () => send.click());
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps the key bar stacked above the terminal and gives the floating pill top clearance", async () => {
    await page.render(
      <SettingsProvider>
        <KeyBar
          items={KEY_BAR_LEAN_ITEMS}
          modifiers={NO_STICKY_MODIFIERS}
          onKey={() => {}}
          onToggleModifier={() => {}}
          onToggleKeyboard={() => {}}
          floating
        />
      </SettingsProvider>,
    );
    const floatingBar = page.one(".key-bar");
    expect(floatingBar.className).toContain("relative");
    expect(floatingBar.className).toContain("z-[1]");
    expect(floatingBar.className).toContain("mt-[var(--space-1)]");

    await page.render(
      <SettingsProvider>
        <KeyBar
          items={KEY_BAR_LEAN_ITEMS}
          modifiers={NO_STICKY_MODIFIERS}
          onKey={() => {}}
          onToggleModifier={() => {}}
          onToggleKeyboard={() => {}}
        />
      </SettingsProvider>,
    );
    const dockedBar = page.one(".key-bar");
    expect(dockedBar.className).toContain("relative");
    expect(dockedBar.className).toContain("z-[1]");
  });
});
