import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";

import type { OmpBtwTopic } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import * as settingsModule from "../lib/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import { OmpBtw } from "./OmpBtw.tsx";

const TOPIC: OmpBtwTopic = {
  id: "btw-1",
  at: "2026-12-14T12:00:00.000Z",
  title: "Port lookup",
  question: "Where is the port set?",
  answer: "In vite.config.ts.",
  status: "complete",
  error: null,
  follow_ups: [],
};

let page: Page;
let savedMutationObserver: PropertyDescriptor | undefined;

beforeEach(() => {
  savedMutationObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  page = openPage("https://ovis.test/");
  Object.defineProperty(globalThis, "MutationObserver", {
    configurable: true,
    writable: true,
    value: page.window.MutationObserver,
  });
  spyOn(settingsModule, "useSettings").mockReturnValue({
    settings: { ...DEFAULT_SETTINGS, composerBtw: true },
    resolvedLanguage: "en",
  } as ReturnType<typeof settingsModule.useSettings>);
});

afterEach(async () => {
  await page.close();
  mock.restore();
  if (savedMutationObserver) Object.defineProperty(globalThis, "MutationObserver", savedMutationObserver);
  else Reflect.deleteProperty(globalThis, "MutationObserver");
});

it("opens side conversations in a Base UI popover and closes immediately when PaneShownContext hides its pane", async () => {
  let first = Promise.withResolvers<Response>();
  let called = 0;
  spyOn(globalThis, "fetch").mockImplementation(Object.assign((input: string | URL | Request) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://localhost/");
    if (pathname === "/api/pane/btw") {
      called += 1;
      return called === 1 ? first.promise : Promise.resolve(Response.json({ topics: [TOPIC], more: false }));
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  }, { preconnect: globalThis.fetch.preconnect }));

  await page.render(
    <PaneShownContext.Provider value={true}>
      <OmpBtw paneId="w1:p1" />
    </PaneShownContext.Provider>,
  );
  await act(async () => {
    first.resolve(Response.json({ topics: [TOPIC], more: false }));
    await first.promise;
  });

  const toggle = page.one<HTMLButtonElement>(".bg-tasks-toggle");
  await act(async () => { toggle.click(); });
  expect(document.querySelector(".btw-menu")?.textContent).toContain("Port lookup");

  await page.render(
    <PaneShownContext.Provider value={false}>
      <OmpBtw paneId="w1:p1" />
    </PaneShownContext.Provider>,
  );
  expect(document.querySelector(".btw-menu")).toBeNull();
});
