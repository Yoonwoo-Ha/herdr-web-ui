import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import * as settingsModule from "../lib/settings.ts";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings-model.ts";
import * as commandsModule from "../lib/usePaneCommands.ts";
import * as usageModule from "../lib/usage.ts";
import * as voiceModule from "./VoiceInput.tsx";
import * as facesModule from "../lib/fontFaces.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";

let page: Page;
const frameGlobals = ["requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
let copySelectionAsShown = false;
let patches: Partial<Settings>[] = [];

beforeEach(() => {
  copySelectionAsShown = false;
  patches = [];
  page = openPage("https://ovis.test/");
  for (const key of frameGlobals) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  const data = new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({
    settings: { ...DEFAULT_SETTINGS, showUsage: false, copySelectionAsShown },
    resolvedLanguage: "en",
    update: (patch: Partial<Settings>) => { patches.push(patch); },
  }) as unknown as ReturnType<typeof settingsModule.useSettings>);
  spyOn(commandsModule, "usePaneCommands").mockReturnValue([]);
  spyOn(usageModule, "useUsage").mockReturnValue({ report: null } as ReturnType<typeof usageModule.useUsage>);
  spyOn(facesModule, "useFacesArrived").mockReturnValue(0);
  spyOn(voiceModule, "useDictation").mockReturnValue({ shown: false, voice: { state: "idle" }, forget() {} } as unknown as ReturnType<typeof voiceModule.useDictation>);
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

const props = (): ComposerProps => ({
  paneId: "copy-shown-pane", agent: "codex", agentStatus: "idle", connected: true, autoFocus: false,
  onSend: () => true, onAbort() {}, onUploadImage: async () => "",
});
const toggle = () => page.container.querySelector<HTMLButtonElement>('button[aria-label="Copy selection as shown"]');

it("shows Settings' Copy selection as shown as a toggle just left of the model, in the state the setting has", async () => {
  await page.render(<Composer {...props()} />);
  const button = toggle();
  expect(button?.getAttribute("aria-pressed")).toBe("false");
  // in the status row, the model's pill comes right after it
  expect(button?.closest(".composer-status")).not.toBeNull();
  expect(button?.nextElementSibling?.classList.contains("composer-pill")).toBe(true);
  copySelectionAsShown = true;
  await page.render(<Composer {...props()} />);
  expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
});

it("turns the setting on and off through the same update Settings uses", async () => {
  await page.render(<Composer {...props()} />);
  await act(async () => { toggle()!.click(); });
  copySelectionAsShown = true;
  await page.render(<Composer {...props()} />);
  await act(async () => { toggle()!.click(); });
  expect(patches).toEqual([{ copySelectionAsShown: true }, { copySelectionAsShown: false }]);
});
