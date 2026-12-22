import { expect, spyOn } from "bun:test";
import { act, createElement, type ComponentProps } from "react";

import type { MovePlan, MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

type Rows = Pick<ComponentProps<typeof RuntimeFacts>, "version" | "runtime" | "core" | "facts">;

/** herdr serves this PC and herdr-core is installed: the herdr-core row offers the move */
const ON_HERDR: Rows = {
  version: "0.48.0",
  runtime: "herdr",
  core: { version: "0.1.23", session: "default", running: false },
  facts: { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null },
};
export const EMPTY_PLAN: MovePlan = { workspaces: [], panes: [], ready: true, revision: "r" };

interface MovePageOptions {
  /** what GET /api/runtime/move answers, asked on every read */
  answer: () => MovePlanResponse;
  /** the runtime the rows show; herdr with a move to herdr-core when left out */
  rows?: Rows;
  /** the test's own answer to another request, which gets a 503 without one */
  respond?: (path: string, init?: RequestInit) => Response | undefined;
}

/** Settings' runtime rows and the move dialog they open, over a fake bridge. No repeating timer fires: a test runs its own. */
export function openMovePage({ answer, rows = ON_HERDR, respond }: MovePageOptions) {
  const page = openPage();
  // the dialog's focus trap asks for the window's own classes and animations, as in a browser
  page.setGlobals({ Event: page.window.Event, matchMedia: page.window.matchMedia.bind(page.window) });
  Object.defineProperty(page.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(input instanceof Request ? input.url : input, "http://localhost").pathname;
    if (path === "/api/health") return Response.json({ herdr_runtime: rows.facts, web_ui: { boot_id: "boot-1" } });
    if (path === "/api/runtime/move") return Response.json(answer());
    return respond?.(path, init) ?? new Response(null, { status: 503 });
  }, { preconnect: () => {} }));
  const intervals = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as unknown as typeof setInterval);

  const render = () => page.render(createElement(SettingsProvider, null, createElement(RuntimeFacts, { ...rows, bootId: "boot-1", onOpenPane: () => {} })));
  return {
    page, fetch, intervals, render,
    /** Renders the rows and opens the dialog with the row's button `label`. */
    async open(label: string): Promise<void> {
      await render();
      await until(() => button(label) !== null);
      await act(async () => { button(label)!.click(); });
      await until(() => dialog() !== null);
    },
    async close(): Promise<void> {
      try { await page.close(); } finally {
        fetch.mockRestore();
        intervals.mockRestore();
      }
    },
  };
}
export type MovePage = ReturnType<typeof openMovePage>;

/** Lets the answers the page asked for arrive, a bounded number of turns, until `shown` holds. */
export async function until(shown: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100 && !shown(); turn++) await act(async () => { await Promise.resolve(); });
  expect(shown()).toBe(true);
}
export const buttons = () => [...document.body.querySelectorAll<HTMLButtonElement>("button")];
export const button = (label: string) => buttons().find((element) => element.textContent === label) ?? null;
export const dialog = () => document.body.querySelector<HTMLElement>(".runtime-move[role=dialog]");
export const text = (): string => document.body.textContent ?? "";
