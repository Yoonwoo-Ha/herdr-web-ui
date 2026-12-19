import { FoldVertical } from "lucide-react";
import { useT } from "../lib/i18n.ts";
import { useSettingsSelector, useSettingsStore } from "../lib/settingsSelectors.ts";
import { SettingsRow, Toggle } from "./SettingsControls.tsx";

export function FoldHelpersRow() {
  const foldHelpers = useSettingsSelector((settings) => settings.foldHelpers);
  const { update } = useSettingsStore();
  const t = useT();
  return (
    <SettingsRow icon={FoldVertical} label={t("Fold helpers under their agent")} description={t("On this device, an agent's helpers fold into one line under it in the Agents list, with their count. A helper that needs you and the one you selected stay in sight.")}>
      <Toggle label={t("Fold helpers under their agent")} checked={foldHelpers} onChange={(next) => update({ foldHelpers: next })} />
    </SettingsRow>
  );
}
