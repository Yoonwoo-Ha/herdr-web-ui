import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import type { PaneModelState } from "../../shared/pane-model.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { Composer } from "./Composer.tsx";
import * as settingsModule from "../lib/settings.ts";
import * as commandsModule from "../lib/usePaneCommands.ts";
import * as usageModule from "../lib/usage.ts";
import * as facesModule from "../lib/fontFaces.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";

const LISTED: PaneModelState = {
  via: "claude",
  models: [{ id: "claude-opus-5-5", label: "Opus 5.5" }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5" }],
  efforts: [],
  current: { model: null, effort: null },
};
const frameGlobals = ["requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
let page: Page;

beforeEach(() => {
  page = openPage("https://ovis.test/");
  for (const key of frameGlobals) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  spyOn(paneLifetimes.paneStorage, "getItem").mockReturnValue(null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation(() => {});
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({ settings: { ...settingsModule.DEFAULT_SETTINGS, showUsage: false }, resolvedLanguage: "en" }) as ReturnType<typeof settingsModule.useSettings>);
  spyOn(commandsModule, "usePaneCommands").mockReturnValue([]);
  spyOn(usageModule, "useUsage").mockReturnValue({ report: null } as ReturnType<typeof usageModule.useUsage>);
  spyOn(facesModule, "useFacesArrived").mockReturnValue(0);
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://localhost/");
    return pathname === "/api/pane/model" ? Response.json(LISTED) : new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
});

afterEach(async () => {
  await page.close();
  mock.restore();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved.clear();
});

it("draws the model button where the agent lists models to pick from, though its conversation names none yet", async () => {
  const drawn = Promise.withResolvers<void>();
  const Observer = page.window.MutationObserver as unknown as typeof MutationObserver;
  const watch = new Observer(() => { if (page.container.querySelector(".composer-model-switch")) drawn.resolve(); });
  watch.observe(page.container, { childList: true, subtree: true });
  const deadline = setTimeout(() => drawn.reject(new Error("no model button was drawn")), 2_000);
  await page.render(<Composer paneId="pill-pane" agent="claude" agentStatus="idle" connected autoFocus={false}
    metadata={{ model: null, reasoning_effort: null }} onSend={() => true} onAbort={() => {}} onUploadImage={async () => ""} />);
  try {
    await act(async () => { await drawn.promise; });
  } finally {
    clearTimeout(deadline);
    watch.disconnect();
  }
  expect(page.container.querySelectorAll(".composer-model-switch").length).toBe(1);
});
