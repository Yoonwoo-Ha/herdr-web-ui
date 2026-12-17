import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import type { PaneModelState } from "../../../../packages/protocol/pane-model.ts";
import type { SlashCommand } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { Composer } from "./Composer.tsx";
import * as settingsModule from "../lib/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import * as commandsModule from "../lib/usePaneCommands.ts";
import * as usageModule from "../lib/usage.ts";
import * as facesModule from "../lib/fontFaces.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";

const LISTED: PaneModelState = {
  via: "claude",
  models: [{ id: "claude-opus-5-5", label: "Opus 5.5" }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5" }],
  efforts: [],
  current: { model: null, effort: null },
};
/** an Antigravity pane's rows: Chat picks the argument of the two that name a part of the model switch */
const COMMANDS: SlashCommand[] = [
  { name: "model", description: "Set a model", source: "builtin", forms: [{ match: "other", interaction: "unknown" }], picker: "model" },
  { name: "effort", description: "Set the reasoning effort", source: "builtin", forms: [{ match: "other", interaction: "unknown" }], picker: "effort" },
];
const LEVELLED: PaneModelState = {
  via: "agy",
  models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }, { id: "gemini-4-carbon", label: "Gemini 4 Carbon" }],
  efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }],
  current: { model: "gemini-4-neon", effort: "high" },
};
let listed: PaneModelState;
/** a change is answered once this settles; null answers it at once */
let changeHolds: Promise<void> | null;
const DRAFT = "ovis:composer-draft:pill-pane";
const frameGlobals = ["requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
let page: Page;

beforeEach(() => {
  listed = LISTED;
  changeHolds = null;
  page = openPage("https://ovis.test/");
  for (const key of frameGlobals) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  const data = new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  composerDrafts.set(DRAFT, "", "replace");
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({ settings: { ...DEFAULT_SETTINGS, showUsage: false }, resolvedLanguage: "en" }) as ReturnType<typeof settingsModule.useSettings>);
  spyOn(commandsModule, "usePaneCommands").mockReturnValue([]);
  spyOn(usageModule, "useUsage").mockReturnValue({ report: null } as ReturnType<typeof usageModule.useUsage>);
  spyOn(facesModule, "useFacesArrived").mockReturnValue(0);
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://localhost/");
    if (pathname !== "/api/pane/model") return new Response(null, { status: 404 });
    if (init?.method !== "POST") return Response.json(listed);
    await changeHolds;
    return Response.json({ ...listed, applied: true });
  }, { preconnect: globalThis.fetch.preconnect }));
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(DRAFT, "", "replace");
  mock.restore();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved.clear();
});

/** Renders the composer and waits for its model button, which is drawn once the agent's lists were read. */
async function composerWithSwitch(agent: string, sent: unknown[] = []): Promise<void> {
  const drawn = Promise.withResolvers<void>();
  const Observer = page.window.MutationObserver as unknown as typeof MutationObserver;
  const watch = new Observer(() => { if (page.container.querySelector(".composer-model-switch")) drawn.resolve(); });
  watch.observe(page.container, { childList: true, subtree: true });
  const deadline = setTimeout(() => drawn.reject(new Error("no model button was drawn")), 2_000);
  await page.render(<Composer paneId="pill-pane" agent={agent} agentStatus="idle" connected autoFocus={false}
    metadata={{ model: null, reasoning_effort: null }} onSend={(text) => { sent.push(text); return true; }} onAbort={() => {}} onUploadImage={async () => ""} />);
  try {
    await act(async () => { await drawn.promise; });
  } finally {
    clearTimeout(deadline);
    watch.disconnect();
  }
}

it("draws the model button where the agent lists models to pick from, though its conversation names none yet", async () => {
  await composerWithSwitch("claude");
  expect(page.container.querySelectorAll(".composer-model-switch").length).toBe(1);
});

const box = () => page.one<HTMLTextAreaElement>("textarea.composer-text");
/** Types a command's name, takes its row from the menu and sends it: the two Enters a person presses. */
async function sendAlone(command: string): Promise<void> {
  await page.type(box(), command);
  for (let press = 0; press < 2; press++) {
    await act(async () => {
      box().dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, keyCode: 13 }) as unknown as Event);
    });
  }
}
const panel = () => document.querySelector<HTMLElement>(".composer-model-menu");

it.each([
  ["/model", "Gemini 4 Neon"],
  ["/effort", "high"],
])("opens the model switch for %s sent alone, at the part that command picks, and sends nothing", async (command, focused) => {
  listed = LEVELLED;
  spyOn(commandsModule, "usePaneCommands").mockReturnValue(COMMANDS);
  const sent: unknown[] = [];
  await composerWithSwitch("agy", sent);
  await sendAlone(command);
  expect([panel() !== null, document.activeElement?.textContent, sent, box().value]).toEqual([true, focused, [], ""]);
  // Antigravity keeps a pick as its default: its lists carry the one note that says so
  expect(panel()!.querySelectorAll(".composer-model-foot").length).toBe(1);
});

it("keeps the command in the box while a change is still out, sending nothing beside it", async () => {
  listed = LEVELLED;
  const answered = Promise.withResolvers<void>();
  changeHolds = answered.promise;
  spyOn(commandsModule, "usePaneCommands").mockReturnValue(COMMANDS);
  const sent: unknown[] = [];
  await composerWithSwitch("agy", sent);
  const button = page.one<HTMLElement>(".composer-model-switch");
  await act(async () => { button.click(); });
  await act(async () => { [...panel()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((row) => row.textContent === "Gemini 4 Carbon")!.click(); });
  expect(button.getAttribute("aria-busy")).toBe("true");
  await sendAlone("/model");
  expect([panel(), sent, box().value.trim()]).toEqual([null, [], "/model"]);
  await act(async () => { answered.resolve(); await answered.promise; });
});

it("sends the command as typed where the switch has nothing to choose for it, or the row names no part of the switch", async () => {
  // a model with one level: nothing to pick for /effort, though there are models to pick
  listed = { ...LEVELLED, efforts: [{ id: "high", label: "high" }] };
  spyOn(commandsModule, "usePaneCommands").mockReturnValue([...COMMANDS, { name: "compact", description: "Compact", source: "builtin" }]);
  const sent: unknown[] = [];
  await composerWithSwitch("agy", sent);
  await sendAlone("/effort");
  await sendAlone("/compact");
  expect([panel(), sent.map((text) => String(text).trim())]).toEqual([null, ["/effort", "/compact"]]);
});
