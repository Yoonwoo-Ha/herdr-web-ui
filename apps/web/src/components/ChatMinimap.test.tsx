import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement, useRef } from "react";

import type { MinimapRow } from "../lib/chatMinimap.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ChatMinimap } from "./ChatMinimap.tsx";

let page: Page;
const descriptors = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  page = openPage();
  const values = {
    requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; },
    cancelAnimationFrame() {},
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  };
  for (const [key, value] of Object.entries(values)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
});

afterEach(async () => {
  await page.close();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  descriptors.clear();
});

function Harness({ rows, onJump }: { rows: readonly MinimapRow[]; onJump: (row: number) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  return createElement(SettingsProvider, null,
    createElement("div", {
      ref: (el: HTMLDivElement | null) => {
        scroller.current = el;
        if (el) {
          el.getBoundingClientRect = () => new page.window.DOMRect(0, 0, 1200, 800);
          const col = el.querySelector<HTMLElement>(".chat-transcript");
          if (col) col.getBoundingClientRect = () => new page.window.DOMRect(200, 0, 720, 800);
        }
      },
    },
      createElement("div", { className: "chat-transcript" }),
    ),
    createElement(ChatMinimap, {
      rows,
      positions: new Map(rows.map((_, index) => [`row:${index}`, index])),
      scroller,
      onJump,
    }),
  );
}

describe("ChatMinimap accessibility", () => {
  it("preserves each tick's preview text as aria-description without a native title tooltip", async () => {
    const user = (text: string): MinimapRow => ({ turn: { role: "user", ts: null, parts: [{ kind: "text", text }] } });
    const rows = [user("Fix the failing unit test"), { turn: null }, user("Check clipboard behavior"), user(""), user("Summarize the diff")];
    const jumps: number[] = [];
    const onJump = (index: number) => { jumps.push(index); };
    await act(async () => {
      await page.render(createElement(Harness, { rows, onJump }));
    });
    const ticks = [...page.container.querySelectorAll<HTMLButtonElement>(".chat-minimap-tick")];
    expect(ticks).toHaveLength(4);
    expect(ticks.map((tick) => tick.getAttribute("aria-label"))).toEqual([
      "Go to turn 1",
      "Go to turn 2",
      "Go to turn 3",
      "Go to turn 4",
    ]);
    expect(ticks.map((tick) => tick.getAttribute("aria-description"))).toEqual([
      "Fix the failing unit test",
      "Check clipboard behavior",
      null,
      "Summarize the diff",
    ]);
    expect(ticks.every((tick) => tick.getAttribute("title") === null)).toBe(true);
    await act(async () => { ticks[1]!.click(); });
    expect(jumps).toEqual([2]);

    const edited = rows.slice();
    edited[2] = user("Edited clipboard request");
    await act(async () => { await page.render(createElement(Harness, { rows: edited, onJump })); });
    expect(page.container.querySelectorAll(".chat-minimap-tick")[1]?.getAttribute("aria-description")).toBe("Edited clipboard request");
  });
});
