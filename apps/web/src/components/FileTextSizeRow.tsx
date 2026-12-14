import { FileText } from "lucide-react";
import { chatFontSize, fileFontSize, uiFontSize, useSettings } from "../lib/settings.ts";
import type { FileFontBase } from "../lib/settings-model.ts";
import { CHAT_FONT_MAX, CHAT_FONT_MIN } from "../lib/settings-sanitize.ts";
import { useT } from "../lib/i18n.ts";
import { SettingsRow, Stepper } from "./SettingsControls.tsx";
import { Button } from "./ui/Button.tsx";

export function FileTextSizeRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const size = fileFontSize(settings);
  const base = settings.fileFontSize !== null && settings.fileFontBase?.size === settings.fileFontSize ? settings.fileFontBase : null;
  const choose = (next: number): FileFontBase => ({ size: next, chat: base?.chat ?? chatFontSize(settings), ui: base?.ui ?? uiFontSize(settings) });
  return (
    <SettingsRow icon={FileText} label={t("File text size")} description={t("The text size of a file you open, in its preview and its source. It follows the chat font size until you set one here.")} wide>
      <span className="settings-file-size inline-flex items-center gap-2">
        {settings.fileFontSize !== null && <Button variant="ghost" className="pointer-coarse:[&.btn]:min-h-[var(--touch-target)]" onClick={() => update({ fileFontSize: null, fileFontBase: null })}>{t("Reset")}</Button>}
        <Stepper label={t("File text size")} value={size} text={`${size}px`} min={CHAT_FONT_MIN} max={CHAT_FONT_MAX} decreaseLabel={t("Decrease file text size")} increaseLabel={t("Increase file text size")} onChange={(next) => update({ fileFontSize: next, fileFontBase: choose(next) })} />
      </span>
    </SettingsRow>
  );
}
