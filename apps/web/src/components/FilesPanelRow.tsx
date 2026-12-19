import { PanelRight } from "lucide-react";

import { useSettingsSelector, useSettingsStore } from "../lib/settingsSelectors.ts";
import { useT } from "../lib/i18n.ts";
import { SettingsRow, Toggle } from "./SettingsControls.tsx";

export function FilesPanelRow() {
  const filesPanel = useSettingsSelector((settings) => settings.filesPanel);
  const { update } = useSettingsStore();
  const t = useT();
  return (
    <SettingsRow icon={PanelRight} label={t("Files beside the pane")} description={t("On a wide window, Browse files opens as a panel to the right of the pane and not as a popup. With Open files on Beside the pane, a file opened from the list takes its place, and closing the file brings the list back.")}>
      <Toggle label={t("Files beside the pane")} checked={filesPanel} onChange={(next) => update({ filesPanel: next })} />
    </SettingsRow>
  );
}

