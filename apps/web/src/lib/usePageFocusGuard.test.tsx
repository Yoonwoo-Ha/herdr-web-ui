import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { act, createElement, useRef } from "react";

import { openPage, type Page } from "./page.fixture.ts";
import { usePageFocusGuard } from "./usePageFocusGuard.ts";

let page: Page;
let grabs = 0;
let shield = false;
let asked = true;

function Guard() {
  const ref = useRef<HTMLIFrameElement>(null);
  shield = usePageFocusGuard(ref, true, () => { grabs += 1; }, asked).shield;
  return [
    createElement("input", { key: "field" }),
    createElement("button", { key: "other" }, "Other control"),
    createElement("iframe", { key: "frame", ref }),
  ];
}

beforeEach(async () => {
  page = openPage();
  Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
  grabs = 0;
  asked = true;
  jest.useFakeTimers();
  await page.render(createElement(Guard));
  await focusField();
});

afterEach(async () => {
  await page.render(null);
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
  await page.close();
});

const field = () => page.one<HTMLInputElement>("input");
const focusField = () => act(async () => { field().focus(); });
/** The frame has the focus and the window lost it: what a browser reports when the focus goes into a page. */
const intoPage = () => act(async () => {
  page.one<HTMLIFrameElement>("iframe").focus();
  page.window.dispatchEvent(new page.window.Event("blur"));
});
const tab = (handled = false) => act(async () => {
  const event = new page.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  if (handled) event.preventDefault();
  page.window.dispatchEvent(event);
});

test("a page that takes the focus by itself loses its scripts, and the focus goes back", async () => {
  expect(shield).toBe(true);
  await intoPage();
  expect(grabs).toBe(1);
  expect(document.activeElement).toBe(field());
});

test("a Tab the terminal kept for itself does not let the page take the focus", async () => {
  await act(async () => {
    const input = page.window.document.querySelector("input");
    if (!input) throw new Error("Expected input");
    input.addEventListener("keydown", (event) => event.stopPropagation(), { once: true });
    input.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  });
  await intoPage();
  expect(grabs).toBe(1);
});

test("a Tab the app handled does not let the page take the focus", async () => {
  await tab(true);
  await intoPage();
  expect(grabs).toBe(1);
});

test("a Tab that moved the focus inside the app does not let the page take it next", async () => {
  await tab();
  await act(async () => { page.one<HTMLButtonElement>("button").focus(); });
  await intoPage();
  expect(grabs).toBe(1);
});

test("a Tab from the preceding control lets the page take focus only once", async () => {
  await tab();
  await intoPage();
  expect(grabs).toBe(0);
  expect(shield).toBe(false);
  await focusField();
  await intoPage();
  expect(grabs).toBe(1);
});

test.each([[true, 0], [false, 1]] as const)("a page whose scripts start (asked for just now: %p) while the terminal has the focus", async (by, taken) => {
  await page.render(null);
  await page.render(createElement("input", { key: "before" }));
  const terminal = page.window.document.createElement("textarea");
  page.window.document.body.append(terminal);
  terminal.focus();
  asked = by;
  await page.render(createElement(Guard));
  expect(shield).toBe(!by);
  await intoPage();
  expect(grabs).toBe(taken);
  if (!by) expect(document.activeElement).toBe(terminal as unknown as Element);
  terminal.remove();
});
