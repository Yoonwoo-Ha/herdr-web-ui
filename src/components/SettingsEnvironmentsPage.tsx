import type { ComponentProps } from "react";

import { useT } from "../lib/i18n.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";
import { SettingsBare } from "./SettingsControls.tsx";

/**
 * Settings → Runtime, as T3 Code's "This app": this PC's two terminal runtimes, herdr-core (the default) and herdr TUI,
 * one row each with the one in use, the switch where both are installed, and the move to herdr-core.
 */
export function ThisPcRuntime(facts: ComponentProps<typeof RuntimeFacts>) {
  const t = useT();
  return <SettingsBare.Provider value="rows"><RuntimeFacts {...facts} title={t("This PC")} /></SettingsBare.Provider>;
}
