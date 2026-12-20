import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

let page: Page;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
// the confirm dialog's focus trap reads these as globals, as a browser has them
function open(): void {
  page = openPage();
  const { Event, KeyboardEvent, MouseEvent } = page.window;
  page.setGlobals({ Event, KeyboardEvent, MouseEvent });
}
beforeEach(() => {
  open();
  // no bridge health and no move plan: the rows come from the facts given
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 503 }), { preconnect: () => {} }));
});
afterEach(async () => {
  try { await page.close(); }
  finally { fetchSpy.mockRestore(); }
});

const facts: HerdrRuntimeFacts = { serving: "herdr-core", source: "detected", tui: { installed: false, running: false }, app_installed: true, switch_to: null, locked: "desktop" };
const REFUSED = "Another Ovis already serves this herdr-core (/run/user/1000/herdr-core/default.sock): an Ovis server (pid 4242, state folder /home/me/.config/ovis), open at http://127.0.0.1:7317. Close it to serve the core from this one, or open that one";

/** the desktop app's session bridge (apps/desktop/src/preload.ts ovisSession) answering `state` and `answer`, and the switches asked of it */
async function shown(state: { offer: "shared" | "own" | null; note?: "running" | "back" | null; refusal: string | null }, answer: { switched: boolean; refusal?: string } = { switched: true }) {
  const asked: string[] = [];
  const read = Promise.resolve(state);
  Object.defineProperty(page.window, "ovisSession", { configurable: true, value: {
    state: () => read,
    switch: async () => { asked.push("switch"); return answer; },
  } });
  await page.render(
    <SettingsProvider>
      <RuntimeFacts version="0.1.23" runtime="herdr-core" core={{ version: "0.1.23", session: "ovis", running: true }} facts={facts} bootId={null} onOpenPane={() => {}} />
    </SettingsProvider>,
  );
  await act(async () => { await read; });
  return asked;
}

const dialog = () => page.container.ownerDocument.querySelector<HTMLElement>('[role="alertdialog"]');
async function click(element: { click(): void } | null): Promise<void> {
  expect(element).not.toBeNull();
  await act(async () => { element!.click(); });
}

test("offers an install on the app's own session the shared one, and switches only once confirmed", async () => {
  const asked = await shown({ offer: "shared", refusal: null });
  await click(page.container.querySelector<HTMLElement>("button[data-shared-session]"));
  expect({ dialog: dialog() !== null, asked }).toEqual({ dialog: true, asked: [] });
  await click(dialog()!.querySelector<HTMLElement>(".btn-danger, .btn-primary"));
  expect(asked).toEqual(["switch"]);
});

test("offers nothing where there is nothing to switch to", async () => {
  await shown({ offer: null, refusal: null });
  expect(page.container.querySelector("[data-shared-session], [data-own-session]")).toBeNull();
});

test("shows the refusal of an Ovis that already serves the shared session, now or from the last try", async () => {
  await shown({ offer: "shared", refusal: null }, { switched: false, refusal: REFUSED });
  expect(page.container.querySelector("[data-session-refused]")).toBeNull();
  await click(page.container.querySelector<HTMLElement>("button[data-shared-session]"));
  await click(dialog()!.querySelector<HTMLElement>(".btn-danger, .btn-primary"));
  expect(page.container.querySelector("[data-session-refused]")?.textContent).toContain(REFUSED);
  await page.close();
  open();
  await shown({ offer: "shared", refusal: REFUSED });
  expect(page.container.querySelector("[data-session-refused]")?.textContent).toContain(REFUSED);
});

test("on the shared session, says the terminals of the app's own session still run where that core is the app's, and switches back at once", async () => {
  const asked = await shown({ offer: "own", note: "running", refusal: null });
  expect({ running: page.container.querySelector("[data-own-session-note]") !== null, back: page.container.querySelector("[data-own-session-back]") !== null }).toEqual({ running: true, back: false });
  await click(page.container.querySelector<HTMLElement>("button[data-own-session]"));
  expect({ dialog: dialog() !== null, asked }).toEqual({ dialog: false, asked: ["switch"] });
});

test("offers the way back where the app's own core cannot be told for its own, saying only that switching back shows its terminals", async () => {
  const asked = await shown({ offer: "own", note: "back", refusal: null });
  expect({ running: page.container.querySelector("[data-own-session-note]") !== null, back: page.container.querySelector("[data-own-session-back]") !== null }).toEqual({ running: false, back: true });
  await click(page.container.querySelector<HTMLElement>("button[data-own-session]"));
  expect(asked).toEqual(["switch"]);
});

test("offers the way back with no note where no core is there", async () => {
  await shown({ offer: "own", note: null, refusal: null });
  expect({ button: page.container.querySelector("button[data-own-session]") !== null, notes: page.container.querySelector("[data-own-session-note], [data-own-session-back]") }).toEqual({ button: true, notes: null });
});
