import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { FoldVertical, Hand, Keyboard, MessageSquareText, Paperclip, Vibrate } from "lucide-react";

import "./KeyBarSettings.css";

import { KEY_BAR_LAYOUT_ITEMS, keyBarFloats, keyBarItemId, keyBarItemLabel, keyBarLayoutOf, type KeyBarItem, type KeyBarLayout } from "../lib/keyBar.ts";
import { editKeyBar, keyBarEditRefusal, type KeyBarEdit } from "../lib/keyBarEdit.ts";
import { storedSettings, useSettings } from "../lib/settings.ts";
import { useT } from "../lib/i18n.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { KeyBarEditor } from "./KeyBarEditor.tsx";
import { CONTROL_ICON, PANEL_ICON } from "./KeyBarPalette.tsx";
import { Segmented, SettingsBare, SettingsGroup, SettingsRow, Toggle } from "./SettingsControls.tsx";

function PhonePreview({ keyboard, bar }: { keyboard: boolean; bar: "keys" | "folded" }) {
  return (
    <span className="key-bar-phone" data-keyboard={keyboard ? "up" : "down"} data-bar={bar}>
      <span className="key-bar-phone-screen" />
      <span className="key-bar-phone-bar" />
      <span className="key-bar-phone-keyboard" />
    </span>
  );
}


/** a layout on a tiny phone: a terminal, the bar as the phone draws it (Lean floats as one rounded row, the others
 *  sit flat and run off the edge where they scroll, the keyboard key pinned at the end), and the keyboard under it */
function LayoutPreview({ items, floating }: { items: readonly KeyBarItem[]; floating: boolean }) {
  // the row slides like the phone's: a finger scrolls it natively, a mouse drags it
  const drag = useRef<{ x: number; left: number } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (event.pointerType !== "mouse") return;
    drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (drag.current !== null) event.currentTarget.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
  };
  const stop = (): void => { drag.current = null; };
  return (
    <span className="key-bar-mock" data-floating={floating ? "" : undefined} aria-hidden="true">
      <span className="key-bar-mock-screen">
        <span className="key-bar-mock-line" /><span className="key-bar-mock-line" /><span className="key-bar-mock-line" />
      </span>
      <span className="key-bar-mock-bar">
        <span className="key-bar-mock-row" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={stop} onPointerCancel={stop}>
          {items.map((item) => {
            const Icon = item.type === "panel" ? PANEL_ICON[item.panel] : item.type === "control" ? CONTROL_ICON[item.control] : null;
            return <span className="key-bar-mock-cap" key={keyBarItemId(item)}>{Icon === null ? keyBarItemLabel(item) : <Icon />}</span>;
          })}
        </span>
        <span className="key-bar-mock-cap"><Keyboard /></span>
      </span>
      <span className="key-bar-mock-keyboard" />
    </span>
  );
}

/**
 * Chooses a key bar layout against what storage holds now, preserving own keys from both the active
 * bar and any displaced custom bar into My keys, or refusing with a status line when My keys is full.
 */
export function useKeyBarLayoutChooser(onEdit: () => void): { choose: (layout: KeyBarLayout) => void; note: string | null } {
  const t = useT();
  const { settings, own, update } = useSettings();
  const [note, setNote] = useState<string | null>(null);
  const refused = useRef<{ edit: KeyBarEdit; note: string } | null>(null);

  useEffect(() => {
    const asked = refused.current;
    if (asked === null || keyBarEditRefusal(settings, asked.edit) !== null) return;
    refused.current = null;
    setNote((currentNote) => currentNote === asked.note ? null : currentNote);
  }, [settings.keyBarItems, settings.keyBarCustomItems, settings.keyBarOwnKeys, settings.keyBarRevision]);

  const choose = (layout: KeyBarLayout): void => {
    // from what is stored now: another tab may have saved a custom bar or filled My keys since this one rendered
    const before = storedSettings(own());
    if (layout === "custom" && keyBarLayoutOf(before.keyBarItems) !== "custom" && before.keyBarCustomItems === null) {
      refused.current = null;
      setNote(null);
      onEdit();
      return;
    }
    const edit: KeyBarEdit = { type: "layout", layout };
    const after = editKeyBar(before, edit);
    const refusal = keyBarEditRefusal(before, edit);
    const said = refusal === "my-keys" ? t("My keys is full. Delete one first.") : null;
    refused.current = said === null ? null : { edit, note: said };
    setNote(said);
    if (after === before) return;
    update(() => ({ keyBarItems: after.keyBarItems, keyBarCustomItems: after.keyBarCustomItems, keyBarOwnKeys: after.keyBarOwnKeys }));
  };

  return { choose, note };
}

/** Settings → Terminal's key bar layouts: Lean, Basic, or the custom bar the editor holds */
export function KeyBarLayouts({ choose }: { choose: (layout: KeyBarLayout) => void }) {
  const t = useT();
  const { settings } = useSettings();
  const current = keyBarLayoutOf(settings.keyBarItems);
  return <Segmented<KeyBarLayout> label={t("Key bar layout")} value={current} onChange={choose} options={[
    { value: "lean", label: t("Lean|key bar layout") },
    { value: "full", label: t("Basic|key bar layout") },
    { value: "custom", label: t("Custom|key bar layout") },
  ]} />;
}

/** the chosen layout on the bottom of a phone, near its real size, under Settings → Terminal's layout row */
export function KeyBarLayoutPreview() {
  const { settings } = useSettings();
  const current = keyBarLayoutOf(settings.keyBarItems);
  const items = current === "custom" ? settings.keyBarItems : KEY_BAR_LAYOUT_ITEMS[current];
  // Attach files shows on the bar only while its setting is on and typing goes straight in (PaneTerminal.tsx)
  const shown = settings.terminalAttachButton && settings.terminalInputMode !== "line" ? items : items.filter((item) => !(item.type === "control" && item.control === "attach"));
  return (
    <div className="key-bar-preview">
      <LayoutPreview items={shown} floating={keyBarFloats(settings.keyBarItems, settings.keyBarCustomStyle)} />
    </div>
  );
}

export function KeyBarToggles({ section = "key-bar" }: { section?: string } = {}) {
  const t = useT();
  const { settings, update } = useSettings();
  const touch = useMediaQuery("(pointer: coarse)");
  if (!touch) return null;
  // iOS has no vibration for a web page: the row is offered where it can work
  const vibrates = typeof navigator.vibrate === "function";
  return (
    <SettingsBare.Provider value={true}>
      <SettingsGroup section={section}>
        <SettingsRow label={t("Don't open the keyboard when tapping the terminal")} description={t("On this device, a tap on the terminal no longer brings up the keyboard; the key bar's keyboard key shows and hides it.")} icon={Keyboard} preview={<PhonePreview keyboard={!settings.terminalKeyboardOnRequest} bar="keys" />} reset={["terminalKeyboardOnRequest"]} keywords={t("Keyboard only from the key bar")}>
          <Toggle label={t("Don't open the keyboard when tapping the terminal")} checked={settings.terminalKeyboardOnRequest} onChange={(terminalKeyboardOnRequest) => update({ terminalKeyboardOnRequest })} />
        </SettingsRow>
        <SettingsRow label={t("Hide the key bar in the input line")} description={t("On this device, with Input line chosen, the key bar stays folded under the line until its Terminal keys button opens it.")} icon={FoldVertical} preview={<PhonePreview keyboard bar={settings.terminalFoldKeyBar ? "folded" : "keys"} />} reset={["terminalFoldKeyBar"]} keywords={t("Fold the key bar")}>
          <Toggle label={t("Hide the key bar in the input line")} checked={settings.terminalFoldKeyBar} onChange={(terminalFoldKeyBar) => update({ terminalFoldKeyBar })} />
        </SettingsRow>
        <SettingsRow label={t("Attach files button")} description={t("Adds a button that picks files on this device, uploads them to the PC and puts their paths in the terminal. It sits in the input line, or in the key bar while you type directly.")} icon={Paperclip} reset={["terminalAttachButton"]}>
          <Toggle label={t("Attach files button")} checked={settings.terminalAttachButton} onChange={(terminalAttachButton) => update({ terminalAttachButton })} />
        </SettingsRow>
        <SettingsRow label={t("Keys over the keyboard in Chat")} description={t("While you type in Chat, a row of Esc, Tab, arrows and Enter sits over the keyboard, to pick from an agent's menu or stop it without going to the terminal.")} icon={MessageSquareText} reset={["chatKeyRow"]}>
          <Toggle label={t("Keys over the keyboard in Chat")} checked={settings.chatKeyRow} onChange={(chatKeyRow) => update({ chatKeyRow })} />
        </SettingsRow>
        <SettingsRow label={t("Double-tap the terminal to paste")} description={t("Two quick taps anywhere on the terminal paste, like the key bar's Paste key.")} icon={Hand} reset={["terminalDoubleTapPaste"]}>
          <Toggle label={t("Double-tap the terminal to paste")} checked={settings.terminalDoubleTapPaste} onChange={(terminalDoubleTapPaste) => update({ terminalDoubleTapPaste })} />
        </SettingsRow>
        {vibrates && <SettingsRow label={t("Vibrate on key press")} description={t("A short buzz on each key bar key.")} icon={Vibrate} reset={["keyBarHaptics"]}>
          <Toggle label={t("Vibrate on key press")} checked={settings.keyBarHaptics} onChange={(keyBarHaptics) => update({ keyBarHaptics })} />
        </SettingsRow>}
      </SettingsGroup>
    </SettingsBare.Provider>
  );
}

export function KeyBarSettings() {
  return <KeyBarEditor><KeyBarToggles /></KeyBarEditor>;
}
