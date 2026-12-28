import { later, useStands } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { language, t } from "../words.ts";
import { OverScreen } from "./over.tsx";

const useSettings = later(async () => {
  const [{ SettingsDialog }, { words }] = await Promise.all([
    import("../settings-dialog.tsx"),
    language === "ko" ? import("../words/settings/ko.ts") : language === "ja" ? import("../words/settings/ja.ts") : language === "zh" ? import("../words/settings/zh.ts") : import("../words/settings/en.ts"),
  ]);
  return { SettingsDialog, words };
}, "first");

/** App settings over the screen, loaded when opened. */
export function SettingsScreen(props: ScreenProps & { open: boolean }) {
  // whoever leaves them before they are here wants what lies under them
  useStands(!props.open);
  return <OverScreen part={useSettings} open={props.open} label={t.settings}>{({ SettingsDialog, words }) => <SettingsDialog {...props} w={words} />}</OverScreen>;
}
