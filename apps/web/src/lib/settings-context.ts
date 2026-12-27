import { createContext } from "react";
import type { Language } from "../../../../next/bridge/lib/i18n/language.ts";
import type { Settings } from "./settings-model.ts";

export interface SettingsStore {
  /** this tab's settings as of now, a change React has not drawn yet included: what runs outside a render (a document from the server, a save's answer) judges against this, never against the last render */
  readonly own: () => Settings;
  /** `changed` is called at once after each change to this tab's settings, before React draws it; the result stops it */
  readonly watch: (changed: () => void) => () => void;
  /** a function is handed what is stored now (another tab's saved change included) */
  readonly update: (patch: Partial<Settings> | ((current: Settings) => Partial<Settings>)) => void;
}

export const SettingsStoreContext = createContext<SettingsStore | null>(null);
export const ResolvedLanguageContext = createContext<Language | null>(null);
