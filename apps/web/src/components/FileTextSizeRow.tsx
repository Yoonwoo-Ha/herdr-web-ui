import { FileText } from "lucide-react";
import { chatFontSize, fileFontSize, uiFontSize } from "../lib/settings.ts";
import { shallowEqual, useSettingsSelector, useSettingsStore } from "../lib/settingsSelectors.ts";
import type { FileFontBase } from "../lib/settings-model.ts";
import { CHAT_FONT_MAX, CHAT_FONT_MIN } from "../lib/settings-sanitize.ts";
import { useT } from "../lib/i18n.ts";
import { SettingsRow, Stepper } from "./SettingsControls.tsx";
import { Button } from "./ui/Button.tsx";

export function FileTextSizeRow() {
  const { size, customSize, base, chat, ui } = useSettingsSelector(
    (s) => ({
      size: fileFontSize(s),
      customSize: s.fileFontSize,
      base: s.fileFontSize !== null && s.fileFontBase?.size === s.fileFontSize ? s.fileFontBase : null,
      chat: chatFontSize(s),
      ui: uiFontSize(s),
    }),
    shallowEqual,
  );
  const { update } = useSettingsStore();
  const t = useT();
  const choose = (next: number): FileFontBase => ({ size: next, chat: base?.chat ?? chat, ui: base?.ui ?? ui });
  return (
    <SettingsRow icon={FileText} label={t("File text size")} description={t("The text size of a file you open, in its preview and its source. It follows the chat font size until you set one here.")} wide>
      <span className="settings-file-size inline-flex items-center gap-2">
        {customSize !== null && <Button variant="ghost" className="pointer-coarse:[&.btn]:min-h-[var(--touch-target)]" onClick={() => update({ fileFontSize: null, fileFontBase: null })}>{t("Reset")}</Button>}
        <Stepper label={t("File text size")} value={size} text={`${size}px`} min={CHAT_FONT_MIN} max={CHAT_FONT_MAX} decreaseLabel={t("Decrease file text size")} increaseLabel={t("Increase file text size")} onChange={(next) => update({ fileFontSize: next, fileFontBase: choose(next) })} />
      </span>
    </SettingsRow>
  );
}
