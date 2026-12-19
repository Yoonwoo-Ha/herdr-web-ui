import { useContext, type RefObject } from "react";
import { AppWindow, ClipboardCopy, Cpu, History, Image as ImageIcon, Keyboard, LockKeyhole, Mouse, MoveHorizontal, PanelBottom, TextCursorInput } from "lucide-react";
import { RENDERER_CHOICES } from "../lib/ghostty/rendererPick.ts";

import { secretFieldOn, terminalScrollbackBytes, useSettings } from "../lib/settings.ts";
import type { TerminalDisplayMode } from "../lib/settings-model.ts";
import { TERMINAL_SCROLLBACK_MB_CHOICES, TERMINAL_WHEEL_SPEED_MAX, TERMINAL_WHEEL_SPEED_MIN } from "../lib/settings-sanitize.ts";
import { useT } from "../lib/i18n.ts";
import { PredictiveEchoSetting } from "./PredictiveEchoSetting.tsx";
import { GhosttyConfigImport } from "./GhosttyConfigImport.tsx";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { KeyBarLayoutPreview, KeyBarLayouts, KeyBarToggles, useKeyBarLayoutChooser } from "./KeyBarSettings.tsx";
import { SettingsBare, Segmented, SettingsFold, SettingsGroup, SettingsQuery, SettingsRow, SettingsSelect, Stepper, Toggle, useTouchPhone } from "./SettingsControls.tsx";
import { HERDR_WINDOW_CHOICES, type HerdrWindowChoice } from "../lib/herdrWindow.ts";
import { DEFAULT_KEY_BAR_LAYOUT, keyBarLayoutOf } from "../lib/keyBar.ts";

/** `picturesArrive`: a PC Ovis reaches runs herdr-core, the one runtime that passes a pane's pictures on (herdr's TUI redraws
 *  a pane from its own grid, which keeps none), so only then is there a picture switch to show */
export function TerminalPage({ keyBarButtonRef, onEditKeyBar, picturesByDefault, picturesArrive, herdrTui }: { keyBarButtonRef: RefObject<HTMLButtonElement | null>; onEditKeyBar: () => void; picturesByDefault: boolean; picturesArrive: boolean; herdrTui: boolean }) {
  const { settings, update } = useSettings();
  const t = useT();
  const searching = useContext(SettingsQuery).length > 0;
  const touch = useMediaQuery("(pointer: coarse)");
  const phone = useTouchPhone();
  const herdrWindow: HerdrWindowChoice = settings.followHerdrFocus ? "follow" : settings.releasePaneAway ? "alongside" : "separate";
  const keyBarLayout = useKeyBarLayoutChooser(onEditKeyBar);
  return (
    <SettingsBare.Provider value={true}>
    <SettingsGroup section="terminal">
      <SettingsRow label={t("Terminal input mode")} description={t("How you type into a terminal pane on this device: Direct typing sends each key straight to the terminal, and Input line puts a text box under it, where a line is written first and then sent.")} icon={TextCursorInput} htmlFor="terminal-input-mode" reset={["terminalInputMode"]}>
        {/* "auto", the stored default, types straight into the grid on every device: it reads as Direct typing */}
        <SettingsSelect id="terminal-input-mode" value={settings.terminalInputMode === "line" ? "line" : "direct"} onChange={(event) => update({ terminalInputMode: event.target.value as "line" | "direct" })}>
          <option value="direct">{t("Direct typing")}</option><option value="line">{t("Input line")}</option>
        </SettingsSelect>
      </SettingsRow>
      <SettingsRow label={t("Terminal display mode")} description={t("How a terminal pane fits this screen: Fit to screen resizes the terminal to this screen's width, Wrap to screen keeps the PC's width and wraps long lines to fit, and Original width keeps the PC's width to pan sideways.")} icon={MoveHorizontal} wide reset={["terminalDisplayMode"]}>
        <Segmented<TerminalDisplayMode> label={t("Terminal display mode")} value={settings.terminalDisplayMode} onChange={(terminalDisplayMode) => update({ terminalDisplayMode })} options={[{ value: "fit", label: t("Fit to screen") }, { value: "wrap", label: t("Wrap to screen") }, { value: "original", label: t("Original width") }]} />
      </SettingsRow>
      <SettingsRow label={t("Password field")} description={t("When a terminal asks for a password, type it in a masked field instead of the terminal, so a phone keyboard does not learn it. On by default on a touch screen; Input line always uses it.")} icon={LockKeyhole} reset={["terminalSecretField"]}>
        <Toggle label={t("Password field")} checked={secretFieldOn(settings, touch)} onChange={(terminalSecretField) => update({ terminalSecretField })} />
      </SettingsRow>
      {!phone && <SettingsRow label={t("Wheel scroll speed")} description={t("How far one turn of the mouse wheel scrolls a terminal pane on this device: 1× is the terminal's own step, and a higher number scrolls that many times as far.")} icon={Mouse} reset={["terminalWheelSpeed"]}>
        <Stepper label={t("Wheel scroll speed")} value={settings.terminalWheelSpeed} text={`${settings.terminalWheelSpeed}×`} min={TERMINAL_WHEEL_SPEED_MIN} max={TERMINAL_WHEEL_SPEED_MAX} decreaseLabel={t("Slower wheel scrolling")} increaseLabel={t("Faster wheel scrolling")} onChange={(terminalWheelSpeed) => update({ terminalWheelSpeed })} />
      </SettingsRow>}
      {/* herdr's TUI keeps a pane's history itself: the browser keeps one only for herdr-core's panes */}
      {picturesArrive && <SettingsRow label={t("Scrollback")} description={t("How much of a terminal's past output this device keeps to scroll back through. The PC keeps up to 10 MB for each terminal; this device keeps up to the size chosen here. A terminal opened after a change takes the new size.")} icon={History} htmlFor="terminal-scrollback" reset={["terminalScrollbackMb"]}>
        <SettingsSelect id="terminal-scrollback" value={String(terminalScrollbackBytes(settings) / 1_000_000)} onChange={(event) => update({ terminalScrollbackMb: Number(event.target.value) })}>
          {TERMINAL_SCROLLBACK_MB_CHOICES.map((mb) => <option key={mb} value={String(mb)}>{t("{n} MB", { n: mb })}</option>)}
        </SettingsSelect>
      </SettingsRow>}
      <PredictiveEchoSetting />
      <SettingsRow label={t("Terminal drawing")} description={t("What draws a terminal's text on this device. Auto draws on the GPU (WebGL2) on a computer with a real graphics chip, and with the page's own text on a phone, a tablet or a software GPU; if the GPU keeps failing, it goes back to the page's text until this tab is closed. A terminal opened after a change takes it.")} icon={Cpu} htmlFor="terminal-renderer" reset={["terminalRenderer"]}>
        <SettingsSelect id="terminal-renderer" value={settings.terminalRenderer} onChange={(event) => update({ terminalRenderer: RENDERER_CHOICES.find((choice) => choice === event.target.value) ?? "auto" })}>
          <option value="auto">{t("Auto")}</option><option value="webgl2">{t("GPU (WebGL2)")}</option><option value="dom">{t("Page text (DOM)")}</option>
        </SettingsSelect>
      </SettingsRow>
      <SettingsRow label={t("Key bar layout")} description={t("Choose a key bar layout for this device. Lean floats above the keyboard with Quick replies and Paste. Tap Input line next to Esc to edit before sending. Basic fills the screen width. Choose Custom to return to a layout you edited.")} icon={PanelBottom} wide condition={keyBarLayout.note === null ? undefined : <span className="settings-condition" role="status">{keyBarLayout.note}</span>} resetAlso={{ changed: keyBarLayoutOf(settings.keyBarItems) !== DEFAULT_KEY_BAR_LAYOUT, restore: () => keyBarLayout.choose(DEFAULT_KEY_BAR_LAYOUT) }}>
        <KeyBarLayouts choose={keyBarLayout.choose} />
      </SettingsRow>
      {!searching && <KeyBarLayoutPreview />}
      <SettingsRow label={t("Key bar")} description={t("The row of terminal keys (Esc, Tab, Ctrl, arrows) shown with a terminal pane on a touch screen or a narrow window. Edit key bar chooses its keys and their order, for this device.")} icon={Keyboard} reset={["terminalKeyboardOnRequest", "terminalFoldKeyBar", "terminalAttachButton", "chatKeyRow", "terminalDoubleTapPaste", "keyBarHaptics"]}>
        <button type="button" ref={keyBarButtonRef} className="btn" onClick={onEditKeyBar}>{t("Edit key bar")}</button>
      </SettingsRow>
      {/* the three choices fold two settings (G-095) */}
      {/* herdr's own window is herdr TUI's: herdr-core runs with none */}
      {herdrTui && <SettingsRow label={t("herdr window")} description={t("For when you also use herdr's own window on this PC. Separate keeps a pane attached to Ovis, at its size here, when you leave Ovis; Use alongside gives a pane you are not using back to herdr after a short delay; Follow its focus does that and also shows in Ovis the pane you select in herdr.")} icon={AppWindow} wide reset={["releasePaneAway", "followHerdrFocus"]} keywords={`${t("Use alongside herdr's own window")} ${t("Follow herdr's focus")}`}>
        <Segmented<HerdrWindowChoice> label={t("herdr window")} value={herdrWindow} onChange={(choice) => {
          if (choice !== herdrWindow) {
            const { releasePaneAway, followHerdrFocus } = HERDR_WINDOW_CHOICES[choice];
            update({ releasePaneAway, followHerdrFocus });
          }
        }} options={[{ value: "separate", label: t("Separate") }, { value: "alongside", label: t("Use alongside") }, { value: "follow", label: t("Follow its focus") }]} />
      </SettingsRow>}
      <GhosttyConfigImport keepsHistory={picturesArrive} />
    </SettingsGroup>
    {/* the key bar's own rows live in its editor; a search here still finds them */}
    {searching && <KeyBarToggles section="terminal" />}
    <SettingsFold kind="more" keys={["paneClipboard", "terminalImages"]}>
      <SettingsGroup section="terminal-more">
        <SettingsRow label={t("Clipboard from a pane")} description={t("Lets a program in a pane put text on this device's clipboard, which is how vim, tmux and Claude Code copy; when off, such a copy does not arrive. Any program in a pane can use it, so turn it off before running something you do not trust.")} icon={ClipboardCopy} reset={["paneClipboard"]}>
          <Toggle label={t("Clipboard from a pane")} checked={settings.paneClipboard} onChange={(paneClipboard) => update({ paneClipboard })} />
        </SettingsRow>
        {picturesArrive && <SettingsRow label={t("Show pictures in the terminal")} description={t("Draws the pictures a program prints in a terminal pane on this device, as imgcat or yazi do. They only arrive where this PC's terminals come from herdr-core, the Herdr app's core: herdr's TUI does not pass them on.")} icon={ImageIcon} reset={["terminalImages"]}>
          <Toggle label={t("Show pictures in the terminal")} checked={settings.terminalImages ?? picturesByDefault} onChange={(terminalImages) => update({ terminalImages })} />
        </SettingsRow>}
      </SettingsGroup>
    </SettingsFold>
    </SettingsBare.Provider>
  );
}