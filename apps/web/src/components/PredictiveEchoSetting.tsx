/** Settings > Terminal > Predictive echo, an experiment Off unless chosen (lib/terminalInput/predict.ts), with why the pane in use draws none now. */
import { Underline, Zap } from "lucide-react";
import { shallowEqual, useSettingsSelector, useSettingsStore } from "../lib/settingsSelectors.ts";
import { useT } from "../lib/i18n.ts";
import { usePredictionStatus } from "../lib/predictionStatus.ts";
import { PREDICTIVE_ECHO_CHOICES, type PredictiveEcho, type PredictStatus } from "../lib/terminalInput/predict.ts";
import { SettingsRow, SettingsSelect, Toggle } from "./SettingsControls.tsx";

export function PredictiveEchoSetting() {
  const { predictiveEcho, predictiveEchoUnderline } = useSettingsSelector(
    (s) => ({ predictiveEcho: s.predictiveEcho, predictiveEchoUnderline: s.predictiveEchoUnderline }),
    shallowEqual,
  );
  const { update } = useSettingsStore();
  const t = useT();
  const status = usePredictionStatus();
  const paused: Record<PredictStatus, string | null> = {
    viewer: t("Paused: another device is viewing this pane."),
    editor: t("Paused: the program in this terminal is not a shell line editor with bracketed paste on."),
    fast: t("Paused: the link to this PC is fast enough without it."),
    active: null,
    off: null,
  };
  const note = predictiveEcho === "off" || status === null ? null : paused[status];
  return (
    <>
      <SettingsRow label={t("Predictive echo (experimental)")} description={t("Draws the letters you type at a shell prompt before the PC sends them back, so typing over a slow link shows at once. Auto does this only while the link is slow. Typing is shown early only while a shell's line editor reads a line (bash 5.1 or later, zsh, fish), never at a password prompt outside it, and only while this page seems to be the only one typing. If another Ovis device, a script or program on the PC, or herdr's own window types into the same terminal at nearly the same moment, one of your keys could show for a moment before the PC answers, so leave it Off if that matters.")} icon={Zap} htmlFor="terminal-predictive-echo" reset={["predictiveEcho"]} condition={note === null ? undefined : <span className="settings-condition" role="status">{note}</span>}>
        <SettingsSelect id="terminal-predictive-echo" value={predictiveEcho} onChange={(event) => update({ predictiveEcho: PREDICTIVE_ECHO_CHOICES.find((choice) => choice === event.target.value) ?? "auto" })}>
          <option value={"off" satisfies PredictiveEcho}>{t("Off")}</option><option value={"auto" satisfies PredictiveEcho}>{t("Auto, on a slow link")}</option><option value={"always" satisfies PredictiveEcho}>{t("Always")}</option>
        </SettingsSelect>
      </SettingsRow>
      {predictiveEcho !== "off" && <SettingsRow label={t("Underline early typing")} description={t("A faint underline under letters drawn before the PC sent them back. It goes once the PC answers.")} icon={Underline} reset={["predictiveEchoUnderline"]}>
        <Toggle label={t("Underline early typing")} checked={predictiveEchoUnderline} onChange={(next) => update({ predictiveEchoUnderline: next })} />
      </SettingsRow>}
    </>
  );
}
