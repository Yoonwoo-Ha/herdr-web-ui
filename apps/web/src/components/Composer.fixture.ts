import { spyOn } from "bun:test";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings-model.ts";
import * as settingsModule from "../lib/settings.ts";
import * as commandsModule from "../lib/usePaneCommands.ts";
import * as usageModule from "../lib/usage.ts";
import * as facesModule from "../lib/fontFaces.ts";
import * as voiceModule from "./VoiceInput.tsx";

interface ComposerOptions {
  settings?: () => Settings;
  commands?: ReturnType<typeof commandsModule.usePaneCommands>;
  dictation?: "real";
  frames?: "immediate";
  globals?: ("Event" | "CustomEvent" | "MutationObserver")[];
  storage?: Map<string, string>;
  onRead?: (key: string) => void;
}

/** Each test owns its page and draft storage. Tests restore their spies after closing the page and clearing drafts. */
export function openComposerPage(options: ComposerOptions = {}): Page {
  const page = openPage("https://ovis.test/");
  page.setGlobals({
    ResizeObserver: page.window.ResizeObserver,
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      if (options.frames === "immediate") callback(0);
      return 1;
    },
    cancelAnimationFrame: () => {},
  });
  for (const key of options.globals ?? []) page.setGlobals({ [key]: page.window[key] });

  const data = options.storage ?? new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => {
    const value = data.get(key) ?? null;
    options.onRead?.(key);
    return value;
  });
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({
    settings: options.settings?.() ?? { ...DEFAULT_SETTINGS, showUsage: false },
    resolvedLanguage: "en",
  }) as ReturnType<typeof settingsModule.useSettings>);
  spyOn(commandsModule, "usePaneCommands").mockReturnValue(options.commands ?? []);
  spyOn(usageModule, "useUsage").mockReturnValue({ report: null, sourceStatus: { kind: "local" } } as ReturnType<typeof usageModule.useUsage>);
  spyOn(facesModule, "useFacesArrived").mockReturnValue(0);
  if (options.dictation !== "real") {
    spyOn(voiceModule, "useDictation").mockReturnValue({ shown: false, voice: { state: "idle" }, forget() {} } as unknown as ReturnType<typeof voiceModule.useDictation>);
  }
  return page;
}
