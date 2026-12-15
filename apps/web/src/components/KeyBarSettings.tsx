import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { CornerDownLeft, FoldVertical, Hand, Keyboard, MessageSquareText, Paperclip, Vibrate } from "lucide-react";

import { KEY_BAR_LAYOUT_ITEMS, keyBarFloats, keyBarItemId, keyBarItemLabel, keyBarLayoutOf, type KeyBarItem, type KeyBarLayout } from "../lib/keyBar.ts";
import { editKeyBar, keyBarEditRefusal, type KeyBarEdit } from "../lib/keyBarEdit.ts";
import { storedSettings, useSettings } from "../lib/settings.ts";
import { useT } from "../lib/i18n.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { KeyBarEditor } from "./KeyBarEditor.tsx";
import { CONTROL_ICON, PANEL_ICON } from "./KeyBarPalette.tsx";
import { Segmented, SettingsBare, SettingsGroup, SettingsRow, Toggle } from "./SettingsControls.tsx";

const MOCK_KEYBOARD_BG =
  "repeating-linear-gradient(to right, transparent 0 var(--space-1), var(--bg-hover) var(--space-1) var(--space-8)) top var(--space-2) left 0 / 100% var(--space-4) no-repeat, "
  + "repeating-linear-gradient(to right, transparent 0 var(--space-1), var(--bg-hover) var(--space-1) var(--space-8)) top calc(var(--space-2) + var(--space-6)) left var(--space-3) / 100% var(--space-4) no-repeat, "
  + "repeating-linear-gradient(to right, transparent 0 var(--space-1), var(--bg-hover) var(--space-1) var(--space-8)) top calc(var(--space-2) + 2 * var(--space-6)) left var(--space-6) / 100% var(--space-4) no-repeat, "
  + "var(--bg-panel)";

function PhonePreview({ keyboard, bar }: { keyboard: boolean; bar: "keys" | "folded" }) {
  return (
    <span className="key-bar-phone inline-flex flex-col gap-[var(--hairline)] w-[var(--mark-size)] h-[calc(var(--control-h)+var(--space-half))] p-[var(--space-half)] border border-text-dim rounded-xs" data-keyboard={keyboard ? "up" : "down"} data-bar={bar}>
      <span className="key-bar-phone-screen flex-auto rounded-[var(--hairline)] bg-hover" />
      <span className={`key-bar-phone-bar flex-none rounded-[var(--hairline)] bg-accent ${bar === "folded" ? "h-[var(--hairline)]" : "h-1"}`} />
      <span className={`key-bar-phone-keyboard flex-none h-3 rounded-[var(--hairline)] bg-text-dim opacity-55 ${keyboard ? "" : "hidden"}`} />
    </span>
  );
}


/** a layout on a tiny phone: a terminal, the bar as the phone draws it (Lean floats as one rounded row, the others
 *  sit flat and run off the edge where they scroll, the keyboard key pinned at the start and a trailing Send pinned at the end), and the keyboard under it */
function LayoutPreview({ items, floating, trailingSend }: { items: readonly KeyBarItem[]; floating: boolean; trailingSend: boolean }) {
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
  const capClass = `key-bar-mock-cap inline-flex flex-none items-center justify-center min-w-[2.4em] h-[2.2em] px-1 border text-text font-mono text-xs leading-none [&_svg]:w-[1.1em] [&_svg]:h-[1.1em] ${floating ? "border-transparent rounded-pill bg-hover" : "border-border rounded-xs"}`;
  const iconCapClass = `key-bar-mock-cap inline-flex flex-none items-center justify-center w-[2.2em] h-[2.2em] border text-text font-mono text-xs leading-none [&_svg]:w-[1.1em] [&_svg]:h-[1.1em] ${floating ? "border-transparent rounded-pill bg-hover" : "border-border rounded-xs"}`;
  const sendCapClass = "key-bar-mock-cap inline-flex flex-none items-center justify-center w-[2.2em] h-[2.2em] text-xs leading-none";
  const sendFaceClass = "inline-flex items-center justify-center w-[1.7em] h-[1.7em] rounded-pill bg-primary text-primary-text [&_svg]:w-[0.95em] [&_svg]:h-[0.95em]";
  const rowItems = trailingSend ? items.filter((item) => !(item.type === "control" && item.control === "send")) : items;
  return (
    <span className="key-bar-mock flex flex-col gap-[var(--space-1-5)] w-full max-w-[22.5rem] pt-2 px-2 pb-0 border border-border border-b-0 rounded-t-lg bg-elevated overflow-hidden" data-floating={floating ? "" : undefined} aria-hidden="true">
      <span className="key-bar-mock-screen flex flex-col gap-1 py-1 px-[var(--space-half)]">
        <span className="key-bar-mock-line h-1 w-[45%] rounded-[var(--hairline)] bg-hover" />
        <span className="key-bar-mock-line h-1 w-[80%] rounded-[var(--hairline)] bg-hover" />
        <span className="key-bar-mock-line h-1 w-[60%] rounded-[var(--hairline)] bg-hover" />
      </span>
      <span className={`key-bar-mock-bar flex items-center gap-[var(--space-half)] bg-panel ${floating ? "mx-0 p-[var(--space-half)] border border-border rounded-pill" : "-mx-2 py-1 px-2 border-t border-border"}`}>
        <span className={iconCapClass}><Keyboard /></span>
        <span className="key-bar-mock-row flex flex-auto gap-[var(--space-half)] min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden cursor-grab select-none" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={stop} onPointerCancel={stop}>
          {rowItems.map((item) => {
            if (item.type === "control" && item.control === "send") {
              return <span className={sendCapClass} key={keyBarItemId(item)}><span className={sendFaceClass}><CornerDownLeft /></span></span>;
            }
            const Icon = item.type === "panel" ? PANEL_ICON[item.panel] : item.type === "control" ? CONTROL_ICON[item.control] : null;
            return <span className={capClass} key={keyBarItemId(item)}>{Icon === null ? keyBarItemLabel(item) : <Icon />}</span>;
          })}
        </span>
        {trailingSend && <span className={sendCapClass}><span className={sendFaceClass}><CornerDownLeft /></span></span>}
      </span>
      <span className="key-bar-mock-keyboard h-[calc(3*var(--space-6))] -mx-2" style={{ background: MOCK_KEYBOARD_BG }} />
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
  const direct = settings.terminalInputMode !== "line";
  const last = items.at(-1);
  const trailingSend = direct && last?.type === "control" && last.control === "send";
  // Attach files shows on the bar only while its setting is on and typing goes straight in; Send hides while the input line has its own (PaneTerminal.tsx)
  const shown = items.filter((item) => {
    if (item.type !== "control") return true;
    if (item.control === "attach") return settings.terminalAttachButton && direct;
    if (item.control === "send") return direct;
    return true;
  });
  return (
    <div className="key-bar-preview flex justify-center pt-2 px-3 pb-3">
      <LayoutPreview items={shown} floating={keyBarFloats(settings.keyBarItems, settings.keyBarCustomStyle)} trailingSend={trailingSend} />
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
